const { join, resolve, delimiter, basename, sep } = require("node:path");
const { fileURLToPath } = require("node:url");
const { homedir } = require("node:os");
const { existsSync, promises: fs } = require("node:fs");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const windows = process.platform === "win32";
const electron = require("electron");
const { app, session, WebContentsView, BrowserWindow, desktopCapturer, shell } =
  electron;
const { google } = require("./google.cjs");
const { updates } = require("./updates.cjs");
const textResult = (text) => ({
  content: [{ type: "text", text: String(text) }],
  details: {},
});
function validURL(value) {
  const u = new URL(value);
  if (
    u.username ||
    u.password ||
    u.href.length > 8192 ||
    !(
      u.protocol === "https:" ||
      (u.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))
    )
  )
    throw Error("Use HTTPS or an HTTP localhost development URL");
  return u.href;
}
// Local pages the user opened from a chat link: their folder may be read by that page, nothing else.
const fileRoots = new Set();
function inRoots(url) {
  try {
    const p = fileURLToPath(url);
    return [...fileRoots].some(
      (r) => p === r || p.startsWith(r.endsWith(sep) ? r : r + sep),
    );
  } catch {
    return false;
  }
}
function pageURL(value) {
  if (/^file:/i.test(value)) {
    if (inRoots(value)) return new URL(value).href;
    throw Error("Open local pages from a link in the chat");
  }
  return validURL(value);
}
function browserSession() {
  const partition = "desk-" + randomUUID(),
    s = session.fromPartition(partition, { cache: false });
  s.setPermissionRequestHandler((_c, _p, done) => done(false));
  s.setPermissionCheckHandler(() => false);
  s.on("will-download", (e) => e.preventDefault());
  s.webRequest.onBeforeRequest((d, done) => {
    try {
      if (["mainFrame", "subFrame"].includes(d.resourceType)) pageURL(d.url);
      else if (
        !/^(https?|wss?|data|blob):/.test(d.url) &&
        !(/^file:/i.test(d.url) && inRoots(d.url))
      )
        throw Error();
      done({});
    } catch {
      done({ cancel: true });
    }
  });
  return {
    partition,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: true,
    webviewTag: false,
  };
}
function guard(w) {
  w.setWindowOpenHandler(() => ({ action: "deny" }));
  w.on("will-navigate", (e, url) => {
    try {
      pageURL(url);
    } catch {
      e.preventDefault();
    }
  });
}
const screenshot = async (w) => {
  const image = await w.capturePage();
  if (image.isEmpty()) throw Error("No pixels available");
  return image
    .resize({ width: Math.min(1400, image.getSize().width) })
    .toJPEG(86)
    .toString("base64");
};
const visibleText = async (w) =>
  w.executeJavaScript('document.body?.innerText.slice(0,30000) || ""');
async function webRead({ url, query }) {
  const view = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: browserSession(),
  });
  guard(view.webContents);
  const timer = setTimeout(() => {
    if (!view.isDestroyed()) view.destroy();
  }, 25000);
  try {
    const target = query
      ? "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query)
      : validURL(url);
    await view.loadURL(target);
    const contents = view.webContents;
    const links = await contents.executeJavaScript(
      'Array.from(document.links).filter(a=>a.innerText.trim() && a.href.startsWith("https://")).slice(0,35).map(a=>[a.innerText.slice(0,140),a.href])',
    );
    return textResult(
      JSON.stringify({
        source: contents.getURL(),
        text: await visibleText(contents),
        links,
      }),
    );
  } finally {
    clearTimeout(timer);
    if (!view.isDestroyed()) view.destroy();
  }
}
function releaseControls({ stagedUpdate, armUpdate, install }) {
  return { stagedUpdate, armUpdate, install };
}
function host(win, emit, request) {
  const account = google(electron, win),
    channel = updates(app, emit);
  channel.start();
  let docs;
  try {
    docs = app.getPath("documents");
  } catch {
    docs = join(homedir(), "Documents");
  }
  const local = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
  const programs = join(local, "Programs"),
    pf = process.env.ProgramFiles || "C:\\Program Files";
  const sun =
    [
      join(docs, "LectureRecorderData", "sessions"),
      join(homedir(), "Documents/LectureRecorderData/sessions"),
    ].find(existsSync) || join(docs, "LectureRecorderData", "sessions");
  // Catalog by path pattern plus Start Menu shortcuts (desktop/apps.cjs); refreshed on each Connections visit.
  let apps = {},
    appGroups = {};
  const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  function refreshApps() {
    if (!windows) return;
    try {
      ({ apps, groups: appGroups } = require("./apps.cjs").discoverApps({
        pf,
        pf86,
        local,
        programs,
        home: homedir(),
      }));
    } catch (e) {
      console.error(e.message);
    }
  }
  refreshApps();
  const projects = {
    Sunflower:
      process.env.UAD_SUNFLOWER_PROJECT || join(docs, "lecture-recorder"),
    ComfyUI: join(homedir(), "ComfyUI_windows_portable/ComfyUI"),
  };
  if (windows && existsSync("C:\\Projects"))
    for (const f of require("node:fs").readdirSync("C:\\Projects", {
      withFileTypes: true,
    }))
      if (f.isDirectory() && !f.name.startsWith("."))
        projects[f.name] = join("C:\\Projects", f.name);
  const lectures = new Map();
  let sharedWindow = null,
    terminal,
    view,
    backend = "native";
  async function launch(name) {
    if (!Object.hasOwn(apps, name)) throw Error("Application unavailable");
    const err = await shell.openPath(apps[name]);
    if (err) throw Error(err);
    return "Opened " + name;
  }
  async function scanSun() {
    const folders = await fs
      .readdir(sun, { withFileTypes: true })
      .catch(() => []);
    const results = [];
    for (let i = 0; i < folders.length; i += 16)
      await Promise.all(
        folders
          .slice(i, i + 16)
          .filter((d) => d.isDirectory())
          .map(async (d) => {
            try {
              const dir = join(sun, d.name),
                file = join(dir, "transcript", "cleaned.md");
              const [meta, stat] = await Promise.all([
                fs.readFile(join(dir, "metadata.json"), "utf8"),
                fs.stat(file),
              ]);
              const m = JSON.parse(meta);
              if (!stat.size || m.archived || !m.session_id) return;
              const id = m.session_id;
              lectures.set(id, file);
              results.push({
                id,
                title: m.user_title || m.auto_title || m.title || d.name,
                time: m.created_at,
                course: m.category || "",
                duration: m.total_duration,
              });
            } catch {}
          }),
      );
    return results.sort((a, b) => String(b.time).localeCompare(String(a.time)));
  }
  function ptyClose() {
    const old = terminal;
    terminal = null;
    try {
      old?.kill();
    } catch {}
  }
  async function ptyStart({ cwd, login }) {
    const dir = await request("folder", { cwd });
    ptyClose();
    const pty = require("node-pty");
    const env = {
      ...process.env,
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
    };
    delete env.ELECTRON_RUN_AS_NODE;
    let exe = windows ? "powershell.exe" : "/bin/bash",
      args = windows ? ["-NoLogo"] : ["-i"],
      start = dir;
    if (backend === "wsl") {
      exe = join(process.env.SystemRoot, "System32/wsl.exe");
      start = homedir();
      args = [
        "--cd",
        dir,
        "--exec",
        "/bin/bash",
        "-c",
        'export PATH="$HOME/.local/share/desktop-lab/bin:$HOME/.local/share/pi-node/current/bin:$HOME/.pi/agent/bin:$HOME/.local/bin:$PATH"; export LD_LIBRARY_PATH="$HOME/.local/share/desktop-lab/lib:${LD_LIBRARY_PATH:-}"; exec /bin/bash -i',
      ];
    } else if (!windows) {
      env.PATH =
        join(homedir(), ".local/share/desktop-lab/bin") + delimiter + env.PATH;
      env.LD_LIBRARY_PATH =
        join(homedir(), ".local/share/desktop-lab/lib") +
        delimiter +
        (env.LD_LIBRARY_PATH || "");
    }
    const t = pty.spawn(exe, args, {
      cwd: start,
      env,
      cols: 92,
      rows: 18,
      name: "xterm-256color",
      useConpty: true,
    });
    terminal = t;
    t.onData((s) => {
      if (terminal === t) emit("pty", s);
    });
    t.onExit(({ exitCode }) => {
      if (terminal === t) {
        terminal = null;
        emit("ptyExit", exitCode);
      }
    });
    const commands = {
      agy: "agy login --no-browser",
      claude: "claude auth login",
      gemini: "gemini",
      gh: "gh auth login --web",
    };
    if (Object.hasOwn(commands, login))
      setTimeout(() => {
        if (terminal === t) t.write(commands[login] + "\r");
      }, 550);
    return dir;
  }
  function closeView() {
    if (!view) return;
    const v = view;
    view = undefined;
    if (!win().isDestroyed()) win().contentView.removeChildView(v);
    if (!v.webContents.isDestroyed()) v.webContents.close();
  }
  function browser() {
    if (view) return view;
    view = new WebContentsView({ webPreferences: browserSession() });
    const w = view.webContents;
    guard(w);
    win().contentView.addChildView(view);
    w.on("before-input-event", (_, input) => {
      if (input.type === "keyDown" && input.key === "Escape")
        emit("browserEscape", {});
    });
    const changed = () =>
      emit("location", {
        url: w.getURL(),
        title: w.getTitle(),
        loading: w.isLoading(),
      });
    for (const name of [
      "did-navigate",
      "did-navigate-in-page",
      "did-stop-loading",
      "page-title-updated",
    ])
      w.on(name, changed);
    return view;
  }
  async function navigate({ action, url }) {
    if (action === "close") {
      closeView();
      return;
    }
    const w = browser().webContents;
    if (action === "back") w.navigationHistory.goBack();
    else if (action === "forward") w.navigationHistory.goForward();
    else if (action === "reload") w.reload();
    else if (action === "capture") return screenshot(w);
    else if (action === "text") return visibleText(w);
    else await w.loadURL(pageURL(url));
  }
  async function windowsList(size = 0) {
    return desktopCapturer.getSources({
      types: ["window"],
      thumbnailSize: { width: size, height: size ? 950 : 0 },
    });
  }
  async function capture() {
    const item = (await windowsList(1440)).find((s) => s.id === sharedWindow);
    if (!item || item.thumbnail.isEmpty()) {
      sharedWindow = null;
      throw Error("No shared window. Select one in Connections.");
    }
    return item.thumbnail.toJPEG(84).toString("base64");
  }
  const github = require("./github.cjs");
  const calls = {
    "host.github": github,
    "host.info": async () => {
      refreshApps();
      return {
        apps: appGroups,
        projects: Object.fromEntries(
          Object.entries(projects).filter(([, p]) => existsSync(p)),
        ),
        sun: existsSync(sun),
        google: await account.status(),
        update: channel.status(),
        shared: sharedWindow,
      };
    },
    "host.launch": (p) => launch(p.name),
    "host.lectures": scanSun,
    "host.lecture": async ({ id }) => {
      if (!lectures.has(id)) throw Error("Refresh Sunflower first");
      return (await fs.readFile(lectures.get(id), "utf8")).slice(0, 130000);
    },
    "host.windows": async () =>
      (await windowsList()).map(({ id, name }) => ({ id, name })),
    "host.share": ({ id }) => {
      sharedWindow = id || null;
      return sharedWindow;
    },
    "host.capture": capture,
    "pty.start": ptyStart,
    "pty.input": ({ data }) => terminal?.write(data),
    "pty.stop": ptyClose,
    "pty.resize": ({ cols, rows }) => {
      if (terminal && cols > 1 && rows > 1 && cols <= 1000 && rows <= 500)
        terminal.resize(cols, rows);
    },
    "browser.go": navigate,
    "browser.bounds": ({ x, y, width, height, hidden, expanded }) => {
      if (hidden) {
        view?.setVisible(false);
        return;
      }
      const v = browser();
      if (expanded) {
        const area = win().getContentBounds();
        x = 0;
        width = area.width;
        height = Math.max(0, area.height - y);
      }
      v.setBounds({ x, y, width, height });
      v.setVisible(true);
    },
    "google.login": account.login,
    "google.search": account.search,
    "google.disconnect": account.disconnect,
    "google.cancel": account.cancel,
    "update.configure": channel.configure,
    "update.check": channel.check,
    "update.reveal": () => shell.openPath(channel.staging),
  };
  const imageResult = (data) => ({
    content: [{ type: "image", mimeType: "image/jpeg", data }],
    details: {},
  });
  async function tool({ name, args }) {
    switch (name) {
      case "web_read":
        return webRead(args);
      case "applications":
        return textResult(
          args.name ? await launch(args.name) : Object.keys(apps).join(", "),
        );
      case "google_read":
        return textResult(
          JSON.stringify(await account.search(args)).slice(0, 30000),
        );
      case "window_view":
        return imageResult(await capture());
      case "browser_view": {
        if (!view || !view.getVisible())
          throw Error("Open the embedded browser first");
        const w = view.webContents;
        if (args.action === "screenshot")
          return imageResult(await screenshot(w));
        if (args.action === "click") {
          const { x, y } = args;
          const bounds = view.getBounds();
          if (
            !Number.isInteger(x) ||
            !Number.isInteger(y) ||
            x < 0 ||
            y < 0 ||
            x >= bounds.width ||
            y >= bounds.height
          )
            throw Error("Point outside browser");
          for (const type of ["mouseDown", "mouseUp"])
            w.sendInputEvent({ type, x, y, button: "left", clickCount: 1 });
        } else if (args.action === "type")
          await w.insertText(String(args.text || "").slice(0, 4096));
        else if (args.action === "open") await navigate({ url: args.url });
        return textResult(
          JSON.stringify({
            url: w.getURL(),
            bounds: view.getBounds(),
            text: await visibleText(w),
          }),
        );
      }
      default:
        throw Error("Unknown host tool");
    }
  }
  return {
    calls,
    tool,
    allowFile(dir) {
      if (fileRoots.size > 40)
        fileRoots.delete(fileRoots.values().next().value);
      fileRoots.add(resolve(dir));
    },
    changeEngine(next) {
      ptyClose();
      sharedWindow = null;
      closeView();
      backend = next;
    },
    close() {
      ptyClose();
      closeView();
      account.cancel();
    },
    ...releaseControls(channel),
  };
}
module.exports = { host, validURL };
