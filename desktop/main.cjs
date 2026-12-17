const {
  app,
  Tray,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  Menu,
  session,
  Notification,
  nativeTheme,
  protocol,
  powerSaveBlocker,
  clipboard,
} = require("electron");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL, fileURLToPath } = require("node:url");
const { findRelativeFile } = require("./resolve-path.cjs");
const win32 = process.platform === "win32";
const root = path.join(__dirname, "..");
const page = pathToFileURL(path.join(root, "build", "index.html")).href;
let win,
  host,
  engineKind = "native",
  distro = "",
  awake = null,
  worker,
  closing = false,
  seq = 0;
const pending = new Map();
const emit = (event, data, runId) => {
  if (win && !win.isDestroyed())
    win.webContents.send("pi:event", { event, data, runId });
};
function shutdown() {
  const proc = worker;
  worker = undefined;
  if (proc) {
    proc.stdin.end();
    setTimeout(() => {
      if (proc.exitCode === null) proc.kill();
    }, 3500).unref();
  }
  for (const call of pending.values())
    call.reject(Error("Engine disconnected"));
  pending.clear();
}
const jsonLine = (value) =>
  JSON.stringify(value)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029") + "\n";
function onJsonLines(stream, onLine) {
  let buf = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, i).replace(/\r$/, "");
      buf = buf.slice(i + 1);
      if (line) onLine(line);
    }
  });
  stream.on("end", () => {
    const line = buf.replace(/\r$/, "");
    buf = "";
    if (line) onLine(line);
  });
}
function launch(backend) {
  shutdown();
  engineKind = backend;
  host.changeEngine(backend);
  const script = path.join(__dirname, "engine.mjs");
  const options = {
    windowsHide: true,
    cwd: app.getPath("home"),
    stdio: "pipe",
  };
  let child;
  if (win32 && backend === "wsl") {
    const command =
      'export PATH="$HOME/.local/share/pi-node/current/bin:$HOME/.pi/agent/bin:$HOME/.local/bin:$PATH"; exec node "$(wslpath -u "$1")" --wsl';
    child = spawn(
      path.join(process.env.SystemRoot, "System32", "wsl.exe"),
      ["--cd", "~", "--exec", "/bin/sh", "-c", command, "pi-desktop", script],
      options,
    );
  } else {
    child = spawn(process.execPath, [script], {
      ...options,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    });
  }
  worker = child;
  let diagnostic = "";
  child.stderr.setEncoding("utf8").on("data", (s) => {
    diagnostic = (diagnostic + s).slice(-1600);
  });
  onJsonLines(child.stdout, (line) => {
    if (worker !== child) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.host) {
      const reply = (data, error) => {
        if (worker === child)
          child.stdin.write(
            jsonLine({ hostReply: true, id: msg.id, data, error }),
          );
      };
      host.tool(msg).then(
        (r) => reply(r),
        (e) => reply(null, e.message),
      );
      return;
    }
    if (msg.event) {
      emit(msg.event, msg.data, msg.runId);
      return;
    }
    const item = pending.get(msg.id);
    if (!item) return;
    pending.delete(msg.id);
    if (msg.error) item.reject(Error(msg.error));
    else item.resolve(msg.result);
  });
  function fail(err) {
    if (worker !== child) return;
    const reason =
      err?.message ||
      diagnostic.trim() ||
      (backend === "wsl"
        ? "WSL engine unavailable. Check your default distro, Pi and Node."
        : "Engine exited unexpectedly");
    for (const item of pending.values()) item.reject(Error(reason));
    pending.clear();
    worker = undefined;
    emit("offline", reason);
  }
  child.on("error", fail);
  child.on("exit", () => fail());
  child.stdin.on("error", fail);
}
function request(method, params) {
  if (!worker) throw Error("Connect to the engine first");
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, method });
    worker.stdin.write(jsonLine({ method, params, id }));
  });
}
const running = () =>
  [...pending.values()].some(
    (p) => p.method === "run" || p.method === "signIn",
  );
let tray,
  quitting = false,
  updating = false;
// A newer unpacked build staged as Documents\UAD-<version>\UAD (Windows only).
function stagedUpdate() {
  if (process.platform !== "win32") return null;
  const docs = app.getPath("documents"),
    cur = app.getVersion().split(".").map(Number);
  const gt = (a, b) => {
    for (let i = 0; i < 3; i++)
      if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
    return false;
  };
  let best = null;
  for (const name of (fs.existsSync(docs) ? fs.readdirSync(docs) : []).filter(
    (n) => /^UAD-\d+\.\d+\.\d+$/.test(n),
  )) {
    const dir = path.join(docs, name, "UAD");
    try {
      const version = JSON.parse(
        fs.readFileSync(
          path.join(dir, "resources", "app", "package.json"),
          "utf8",
        ),
      ).version;
      const v = version.split(".").map(Number);
      if (gt(v, best ? best.v : cur)) best = { version, path: dir, v };
    } catch {}
  }
  return best && { version: best.version, path: best.path };
}
app.on("before-quit", () => {
  quitting = true;
});
function restoreWindow() {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
const engineMethods = [
  "watchReady",
  "list",
  "search",
  "load",
  "shape",
  "rename",
  "fork",
  "folder",
  "models",
  "memory",
  "usage",
  "worktrees",
  "worktreeAction",
  "labRuns",
  "labAction",
  "guard",
  "discover",
  "localPower",
  "hibernate",
  "changes",
  "apiKey",
  "signIn",
  "loginAnswer",
  "run",
  "approve",
  "stop",
];
ipcMain.handle("pi:call", async (e, method, params = {}) => {
  if (
    e.sender !== win.webContents ||
    e.senderFrame !== win.webContents.mainFrame ||
    e.senderFrame.url !== page
  )
    throw Error("Untrusted frame");
  if (Object.hasOwn(host.calls, method)) return host.calls[method](params);
  if (engineMethods.includes(method)) return request(method, params);
  switch (method) {
    case "stagedUpdate":
      return stagedUpdate();
    case "updateNow": {
      const staged = stagedUpdate();
      if (!staged) throw Error("No newer build is staged");
      const script = path.join(
        __dirname,
        "..",
        "updater",
        "update-when-closed.ps1",
      );
      if (!fs.existsSync(script))
        throw Error("Updater script missing from this install");
      if (updating) throw Error("Update already starting");
      updating = true;
      try {
        const choice = await dialog.showMessageBox(win, {
          message: `Install ${staged.version} and restart?`,
          detail: running()
            ? "This stops active tasks. Saved sessions are kept."
            : "Saved sessions are kept.",
          buttons: ["Cancel", "Install and restart"],
          cancelId: 0,
          defaultId: 0,
        });
        if (!choice.response) {
          updating = false;
          return null;
        }
        // Copy the script out of the install folder: it gets replaced during the update.
        const tmp = path.join(os.tmpdir(), "uad-updater");
        fs.mkdirSync(tmp, { recursive: true });
        for (const f of ["update-when-closed.ps1", "install-unpacked.ps1"])
          fs.copyFileSync(
            path.join(path.dirname(script), f),
            path.join(tmp, f),
          );
        const ready = path.join(
          tmp,
          require("node:crypto").randomUUID() + ".ready",
        );
        // Start-Process gives the waiter its own lifetime outside Electron's console.
        const child = spawn(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            `$ErrorActionPreference='Stop'; Start-Process powershell.exe -WindowStyle Hidden -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -File "' + $env:UAD_SCRIPT + '" -Source "' + $env:UAD_SOURCE + '" -TimeoutHours 1 -ReadyFile "' + $env:UAD_READY + '"')`,
          ],
          {
            cwd: tmp,
            stdio: "ignore",
            windowsHide: true,
            env: {
              ...process.env,
              UAD_SCRIPT: path.join(tmp, "update-when-closed.ps1"),
              UAD_SOURCE: staged.path,
              UAD_READY: ready,
            },
          },
        );
        await new Promise((resolve, reject) => {
          const deadline = Date.now() + 15000;
          const timer = setInterval(() => {
            if (fs.existsSync(ready)) {
              clearInterval(timer);
              fs.unlink(ready, () => {});
              resolve();
            } else if (Date.now() > deadline) {
              clearInterval(timer);
              child.kill();
              reject(Error("Updater did not start: " + tmp));
            }
          }, 150);
          child.once("error", (e) => {
            clearTimeout(timer);
            reject(e);
          });
          child.once("exit", (code) => {
            if (code !== 0) {
              clearInterval(timer);
              reject(Error(`Updater exited (${code}): ${tmp}`));
            }
          });
        });
        child.unref();
        closing = quitting = true;
        setTimeout(() => app.quit(), 300);
        return staged;
      } catch (error) {
        updating = false;
        dialog.showErrorBox("Update could not start", error.message);
        throw error;
      }
    }
    case "system":
      return {
        windows: win32,
        version: app.getVersion(),
        dark: nativeTheme.shouldUseDarkColors,
      };
    case "connect": {
      if (running())
        throw Error("Stop the active operation before switching engines");
      launch(params.backend);
      const init = request("init").then((r) => ((distro = r?.wsl || ""), r));
      let timer;
      try {
        return await Promise.race([
          init,
          new Promise((_, reject) => {
            timer = setTimeout(
              () =>
                reject(
                  Error("Engine startup timed out. Check your installation."),
                ),
              30000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
    case "pick":
      return (
        await dialog.showOpenDialog(win, {
          title: "Choose a project",
          properties: ["openDirectory", "createDirectory"],
        })
      ).filePaths[0];
    case "export": {
      const { filePath } = await dialog.showSaveDialog(win, {
        title: "Export conversation",
        defaultPath: "Pi session.md",
        filters: [{ name: "Markdown", extensions: ["md"] }],
      });
      if (filePath)
        await fs.promises.writeFile(filePath, params.markdown, { mode: 0o600 });
      return !!filePath;
    }
    case "link": {
      const url = new URL(params.url);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        params.url.length > 8192
      )
        throw Error("Only HTTPS links can be opened");
      if (url.hostname !== "auth.openai.com") {
        const choice = await dialog.showMessageBox(win, {
          type: "question",
          message: "Open in your browser?",
          detail: url.href,
          buttons: ["Cancel", "Open"],
          defaultId: 0,
          cancelId: 0,
        });
        if (!choice.response) return;
      }
      await shell.openExternal(url.href);
      return;
    }
    case "notify":
      if ((params.always || !win.isFocused()) && Notification.isSupported()) {
        const n = new Notification({
          title:
            typeof params.title === "string"
              ? params.title.slice(0, 80)
              : "Workspace",
          body:
            typeof params.body === "string"
              ? params.body.slice(0, 240)
              : "Your response is ready.",
        });
        n.on("click", () => {
          win.show();
          win.focus();
        });
        n.show();
      }
      return;
    case "copy":
      // navigator.clipboard is refused by the deny-all permission handler; write through Electron instead.
      if (typeof params.text !== "string" || params.text.length > 5e6)
        throw Error("Nothing to copy");
      // Another program can hold the Windows clipboard for a moment: retry briefly, then say so.
      for (let tries = 0; tries < 8; tries++) {
        clipboard.writeText(params.text);
        if (clipboard.readText() === params.text) return;
        await new Promise((done) => setTimeout(done, 60));
      }
      throw Error("The clipboard is busy in another program. Try again.");
    case "clipboardImage": {
      const img = clipboard.readImage();
      if (!img || img.isEmpty()) return null;
      const png = img.toPNG();
      if (!png.length || png.length > 5 * 1024 * 1024)
        throw Error("Clipboard image exceeds 5 MiB");
      const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, "");
      return {
        name: `screenshot-${stamp}.png`,
        mimeType: "image/png",
        data: png.toString("base64"),
      };
    }
    case "openPath":
      return openLocal(params);
    case "backgroundMode": {
      if (params.enabled && !tray) {
        const icon = new Tray(path.join(root, "build", "pi.png"));
        icon.setToolTip("Universal Agent Desktop");
        icon.on("click", restoreWindow);
        icon.setContextMenu(
          Menu.buildFromTemplate([
            { label: "Open Universal Agent Desktop", click: restoreWindow },
            { label: "Quit", click: () => app.quit() },
          ]),
        );
        tray = icon;
      } else if (!params.enabled && tray) {
        tray.destroy();
        tray = null;
      }
      return !!tray;
    }
    case "keepAwake":
      // Supergoals run overnight: keep the system from sleeping, but only disable renderer throttling while actively running.
      if (params.on && awake === null)
        awake = powerSaveBlocker.start("prevent-app-suspension");
      if (!params.on && awake !== null) {
        powerSaveBlocker.stop(awake);
        awake = null;
      }
      awakeUnthrottle = !!(params.on && params.unthrottle !== false);
      syncThrottling();
      return awake !== null;
    case "liveBackground":
      live = !!params.on;
      syncThrottling();
      return;
    case "zoom":
      win.webContents.setZoomFactor(
        Math.max(0.8, Math.min(1.4, Number(params.value) || 1)),
      );
      return;
    case "theme":
      if (process.platform !== "darwin")
        win.setTitleBarOverlay({
          height: 50,
          color: "#00000000",
          symbolColor: params.dark ? "#bdb5a8" : "#3b352d",
        });
      return;
    default:
      throw Error("Unknown operation");
  }
});
// Chat paths: Windows paths, WSL paths from the Linux engine, file: URLs, or paths relative to the session folder.
let live = false,
  awakeUnthrottle = false;
function syncThrottling() {
  if (win && !win.isDestroyed())
    win.webContents.setBackgroundThrottling(!(live || awakeUnthrottle));
}
function nativePath(p) {
  if (/^file:\/\//i.test(p))
    p =
      win32 &&
      engineKind === "wsl" &&
      !/^file:\/\/\/[a-z]:/i.test(p) &&
      /^file:\/\/\//i.test(p)
        ? decodeURIComponent(new URL(p).pathname)
        : fileURLToPath(p);
  if (win32 && engineKind === "wsl" && p.startsWith("/")) {
    const drive = p.match(/^\/mnt\/([a-z])(?:\/(.*))?$/i);
    if (drive)
      return (
        drive[1].toUpperCase() + ":\\" + (drive[2] || "").replace(/\//g, "\\")
      );
    if (!distro) throw Error("Connect the WSL engine first");
    return "\\\\wsl.localhost\\" + distro + p.replace(/\//g, "\\");
  }
  return p;
}
function localPath(target, cwd) {
  if (
    typeof target !== "string" ||
    !target.trim() ||
    target.length > 4096 ||
    /\0/.test(target)
  )
    throw Error("Invalid path");
  let p = target.trim().replace(/^<|>$/g, "");
  if (p.startsWith("~/") || p === "~") {
    if (win32 && engineKind === "wsl" && typeof cwd === "string") {
      const home = cwd.match(/^\/home\/[^/]+/);
      if (!home) throw Error("Unknown home folder");
      p = home[0] + p.slice(1);
    } else p = path.join(os.homedir(), p.slice(1));
  }
  p = nativePath(p);
  if (!path.isAbsolute(p)) {
    if (typeof cwd !== "string" || !cwd)
      throw Error("Relative path without a project folder");
    p = path.resolve(nativePath(cwd), p);
  }
  return path.normalize(p);
}
const runnable =
  /\.(exe|bat|cmd|com|ps1|psm1|psd1|vbs|vbe|js|jse|mjs|cjs|wsf|wsh|msi|msp|msix|appx|lnk|url|scr|hta|cpl|reg|sh|bash|jar|appref-ms|scf|pif|gadget|application|msc|inf|py|pyw|rb|pl)$/i;
const viewable = /\.(html?|svg|pdf)$/i;
async function openLocal({ path: target, cwd, how = "open" }) {
  let p = localPath(target, cwd);
  let stat = await fs.promises.stat(p).catch(() => null);
  // "src/app.jsx:42" or "file.py:10:5": drop the line reference when that is what makes the path miss.
  if (!stat && /:\d+(?::\d+)?$/.test(p)) {
    p = p.replace(/:\d+(?::\d+)?$/, "");
    stat = await fs.promises.stat(p).catch(() => null);
  }
  // Bare filename (`review.mjs`) or partial subpath while cwd is a parent folder: search bounded subfolders.
  if (
    !stat &&
    typeof target === "string" &&
    cwd &&
    !path.isAbsolute(nativePath(target.trim().replace(/^<|>$/g, "")))
  ) {
    const found = await findRelativeFile(nativePath(cwd), target).catch(
      () => null,
    );
    if (found) {
      p = found;
      stat = await fs.promises.stat(p).catch(() => null);
    }
  }
  if (!stat) throw Error("Not found: " + p);
  if (how === "reveal") {
    shell.showItemInFolder(p);
    return { path: p, done: "revealed" };
  }
  if (stat.isDirectory()) {
    const err = await shell.openPath(p);
    if (err) throw Error(err);
    return { path: p, done: "opened" };
  }
  // Pages, drawings and PDFs open inside Workspace's sandboxed browser, never with scripts from the chat.
  if (viewable.test(p) && how !== "external") {
    host.allowFile(path.dirname(p));
    return { path: p, internal: pathToFileURL(p).href };
  }
  // Programs and scripts named in a chat are shown in Explorer, never run.
  if (runnable.test(p)) {
    shell.showItemInFolder(p);
    return { path: p, done: "revealed" };
  }
  const err = await shell.openPath(p);
  if (err) throw Error(err);
  return { path: p, done: "opened" };
}
const images = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  avif: "image/avif",
  svg: "image/svg+xml",
};
async function servePicture(request) {
  try {
    const url = new URL(request.url);
    const p = localPath(
      url.searchParams.get("p"),
      url.searchParams.get("cwd") || "",
    );
    const type = images[path.extname(p).slice(1).toLowerCase()];
    if (!type) return new Response("Not an image", { status: 415 });
    const stat = await fs.promises.stat(p);
    if (!stat.isFile() || stat.size > 40e6)
      return new Response("Too large", { status: 413 });
    return new Response(await fs.promises.readFile(p), {
      headers: {
        "content-type": type,
        "cache-control": "no-store",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'",
      },
    });
  } catch (e) {
    return new Response(String(e.message || e), { status: 404 });
  }
}
function createWindow() {
  win = new BrowserWindow({
    width: 1370,
    height: 900,
    minWidth: 880,
    minHeight: 620,
    title: "Workspace",
    icon: path.join(root, "build", "pi.png"),
    show: false,
    autoHideMenuBar: true,
    backgroundColor: "#100f0d",
    titleBarStyle: "hidden",
    ...(process.platform === "darwin"
      ? {}
      : {
          titleBarOverlay: {
            height: 50,
            color: "#00000000",
            symbolColor: "#bdb5a8",
          },
        }),
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      preload: path.join(__dirname, "preload.cjs"),
    },
  });
  host = require("./host.cjs").host(() => win, emit, request);
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.on("will-attach-webview", (e) => e.preventDefault());
  win.webContents.on("render-process-gone", shutdown);
  win.on("blur", syncThrottling);
  win.once("ready-to-show", () => win.show());
  win.on("close", (e) => {
    if (tray && !quitting) {
      e.preventDefault();
      win.hide();
      return;
    }
    if (!closing && running()) {
      e.preventDefault();
      dialog
        .showMessageBox(win, {
          message: "Stop the current task and quit?",
          buttons: ["Keep working", "Stop and quit"],
          cancelId: 0,
        })
        .then(({ response }) => {
          if (response) {
            closing = true;
            win.close();
          } else quitting = false;
        });
    }
  });
  win.on("closed", () => {
    host.close();
    shutdown();
    try {
      host.install();
    } catch (e) {
      console.error(e.message);
    }
    app.quit();
  });
  win.loadURL(page);
}
app.setName("Pi Desktop");
protocol.registerSchemesAsPrivileged([
  {
    scheme: "pi-file",
    privileges: { standard: true, secure: true, stream: true },
  },
]);
if (win32) app.setAppUserModelId("dev.pi.desktop");
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    if (win) {
      win.restore();
      win.show();
      win.focus();
    }
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    nativeTheme.on("updated", () =>
      emit("theme", nativeTheme.shouldUseDarkColors),
    );
    session.defaultSession.setPermissionRequestHandler(
      (_wc, _permission, done) => done(false),
    );
    session.defaultSession.setPermissionCheckHandler(() => false);
    session.defaultSession.on("will-download", (e) => e.preventDefault());
    protocol.handle("pi-file", servePicture);
    createWindow();
  });
}
