const { verify, createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const { join } = require("node:path");
const { spawn } = require("node:child_process");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const releaseKey = fs.readFileSync(join(__dirname, "release-public.pem"));
function newer(a, b) {
  const x = a.split(".").map(Number),
    y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}
function parseSigned({ payload, signature }, platform, key = releaseKey) {
  if (
    typeof payload !== "string" ||
    !verify(
      null,
      Buffer.from(payload),
      key,
      Buffer.from(signature || "", "base64"),
    )
  )
    throw Error("Release signature rejected");
  const m = JSON.parse(payload);
  if (
    m.product !== "dev.pi.desktop" ||
    m.platform !== platform ||
    m.arch !== "x64" ||
    !/^\d+\.\d+\.\d+$/.test(m.version) ||
    !/^[\da-f]{64}$/.test(m.sha256) ||
    !Number.isSafeInteger(m.bytes) ||
    m.bytes <= 0 ||
    m.bytes > 600000000 ||
    !/^[-.\w]+$/.test(m.file) ||
    !m.file.endsWith(platform === "win32" ? ".exe" : ".deb")
  )
    throw Error("Invalid release manifest");
  return m;
}
async function readStream(url) {
  url = new URL(url);
  const signal = AbortSignal.timeout(180000);
  for (let n = 0; n <= 4; n++) {
    const response = await fetch(url, { redirect: "manual", signal });
    if (response.ok) return Readable.fromWeb(response.body);
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location || ![301, 302, 303, 307, 308].includes(response.status))
      throw Error("Update server: " + response.status);
    const next = new URL(location, url);
    const asset =
      url.origin === "https://github.com" &&
      [
        "https://release-assets.githubusercontent.com",
        "https://objects.githubusercontent.com",
      ].includes(next.origin);
    if (
      next.username ||
      next.password ||
      next.protocol !== "https:" ||
      (!asset && next.origin !== url.origin)
    )
      throw Error("Untrusted update redirect");
    url = next;
  }
  throw Error("Too many update redirects");
}
async function hashFile(file) {
  const h = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) h.update(chunk);
  return h.digest("hex");
}
function updates(app, emit) {
  const config = join(app.getPath("userData"), "release-feed.json");
  const staging = join(app.getPath("userData"), "verified-releases");
  let downloads;
  try {
    downloads = app.getPath("downloads");
  } catch {
    downloads = join(app.getPath("home"), "Downloads");
  }
  const local = join(downloads, "Workspace Updates");
  let pending,
    working = false,
    lastCheckAt = 0,
    settings = { feed: "", auto: true },
    state = { status: "Idle" };
  try {
    settings = JSON.parse(fs.readFileSync(config, "utf8"));
  } catch {}
  function notify(status, extra = {}) {
    state = { ...settings, local, status, ...extra };
    emit("update", state);
    return state;
  }
  async function check({ retryOnTransient = true } = {}) {
    if (working) return state;
    working = true;
    lastCheckAt = Date.now();
    notify("Checking signature…");
    try {
      const name = `latest-${process.platform}-x64.json`;
      const source = async (file) =>
        settings.feed
          ? readStream(new URL(file, settings.feed))
          : fs.createReadStream(join(local, file));
      let raw = "";
      for await (const part of await source(name)) {
        raw += part;
        if (raw.length > 16000) throw Error("Update manifest too large");
      }
      const meta = parseSigned(JSON.parse(raw), process.platform);
      if (!newer(meta.version, app.getVersion()))
        return notify("Up to date", { ready: false, version: null });
      await fs.promises.mkdir(staging, { recursive: true, mode: 0o700 });
      const file = join(staging, meta.file);
      if (!fs.existsSync(file) || (await hashFile(file)) !== meta.sha256) {
        const tmp = join(staging, randomUUID() + ".part");
        let count = 0;
        const h = createHash("sha256");
        try {
          notify("Downloading " + meta.version, {
            progress: 0,
            version: meta.version,
          });
          let lastEmit = 0;
          const meter = new Transform({
            transform(chunk, enc, done) {
              count += chunk.length;
              if (count > meta.bytes) return done(Error("Unexpected size"));
              h.update(chunk);
              const now = Date.now();
              if (now - lastEmit > 250) {
                lastEmit = now;
                notify("Downloading " + meta.version, {
                  progress: Math.min(
                    99,
                    Math.round((count / meta.bytes) * 100),
                  ),
                  version: meta.version,
                });
              }
              done(null, chunk);
            },
          });
          await pipeline(
            await source(meta.file),
            meter,
            fs.createWriteStream(tmp, { flags: "wx", mode: 0o600 }),
          );
          if (count !== meta.bytes || h.digest("hex") !== meta.sha256)
            throw Error("Update hash mismatch");
          await fs.promises.rename(tmp, file);
        } finally {
          await fs.promises.rm(tmp, { force: true });
        }
      }
      pending = { meta, file };
      return notify(
        "Verified " +
          meta.version +
          (!installed()
            ? " · manual installation only"
            : settings.auto
              ? " · installs on quit"
              : ""),
        { ready: true, version: meta.version, progress: 100 },
      );
    } catch (e) {
      if (
        retryOnTransient &&
        settings.feed &&
        e.code !== "ENOENT" &&
        /fetch|timeout|network|ECONN|50\d/i.test(String(e.message || e))
      ) {
        setTimeout(() => {
          if (settings.auto && !working) check({ retryOnTransient: false });
        }, 15000).unref();
      }
      return notify(
        e.code === "ENOENT" ? "No local release found" : e.message,
        { progress: undefined },
      );
    } finally {
      working = false;
    }
  }
  function configure({ feed, auto }) {
    if (working) throw Error("Wait for the active check");
    if (feed) {
      const u = new URL(feed);
      if (
        u.protocol !== "https:" ||
        u.search ||
        u.hash ||
        u.username ||
        u.password
      )
        throw Error("Enter a public HTTPS directory");
      feed = u.href.replace(/\/?$/, "/");
    }
    pending = null;
    settings = { feed: feed || "", auto: !!auto };
    fs.writeFileSync(config, JSON.stringify(settings));
    return check();
  }
  function start() {
    notify("Ready to check");
    if (settings.auto) setTimeout(check, 8000).unref();
    setInterval(() => {
      if (settings.auto) check();
    }, 2 * 3600000).unref();
  }
  function maybeCheck() {
    if (settings.auto && !working && Date.now() - lastCheckAt > 3600000)
      check();
  }
  // Only check() may create pending, after verifying the release signature and bytes.
  let armed;
  function installed() {
    return (
      process.platform === "win32" &&
      app.isPackaged &&
      !!process.env.LOCALAPPDATA &&
      require("node:path").relative(
        join(process.env.LOCALAPPDATA, "Programs", "Pi Desktop", "runtime"),
        require("node:path").dirname(process.execPath),
      ) === ""
    );
  }
  function stagedUpdate() {
    return pending && installed() ? { version: pending.meta.version } : null;
  }
  function armUpdate(version) {
    if (!pending || stagedUpdate()?.version !== version)
      throw Error("Verified update changed. Check again.");
    if (
      createHash("sha256")
        .update(fs.readFileSync(pending.file))
        .digest("hex") !== pending.meta.sha256
    )
      throw Error("Staged installer was modified");
    armed = pending;
  }
  function install() {
    if (armed) pending = armed;
    if (!pending || (!armed && !settings.auto) || !installed()) return;
    const { file, meta } = pending;
    if (
      createHash("sha256").update(fs.readFileSync(file)).digest("hex") !==
      meta.sha256
    )
      throw Error("Staged installer was modified");
    // Wait for application exit before updating locked binaries. Only a verified path is passed via environment.
    // Relaunch cleanly only when the user explicitly clicked Update (armed) and the installer exited 0.
    const relaunch = armed
      ? "; if($p.ExitCode -eq 0 -and (Test-Path -LiteralPath $env:DESKTOP_APP)){Start-Process -FilePath $env:DESKTOP_APP}"
      : "";
    const command =
      "Wait-Process -Id " +
      process.pid +
      ' -ErrorAction SilentlyContinue; if((Get-FileHash -LiteralPath $env:DESKTOP_RELEASE).Hash -eq $env:DESKTOP_HASH){$p=Start-Process -FilePath $env:DESKTOP_RELEASE -ArgumentList "/S" -Wait -PassThru' +
      relaunch +
      "}";
    spawn(
      join(
        process.env.SystemRoot,
        "System32/WindowsPowerShell/v1.0/powershell.exe",
      ),
      ["-NoProfile", "-NonInteractive", "-Command", command],
      {
        env: {
          ...process.env,
          DESKTOP_RELEASE: file,
          DESKTOP_HASH: meta.sha256,
          DESKTOP_APP: process.execPath,
        },
        detached: true,
        windowsHide: true,
        stdio: "ignore",
      },
    ).unref();
  }
  return {
    check,
    configure,
    start,
    maybeCheck,
    install,
    stagedUpdate,
    armUpdate,
    status: () => state,
    staging,
  };
}
module.exports = { updates, newer, parseSigned, hashFile };
