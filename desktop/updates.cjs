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
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(180000),
  });
  if (!response.ok) throw Error("Update server: " + response.status);
  return Readable.fromWeb(response.body);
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
  async function check() {
    if (working) return state;
    working = true;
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
      if (!newer(meta.version, app.getVersion())) return notify("Up to date");
      await fs.promises.mkdir(staging, { recursive: true, mode: 0o700 });
      const file = join(staging, meta.file);
      if (!fs.existsSync(file) || (await hashFile(file)) !== meta.sha256) {
        const tmp = join(staging, randomUUID() + ".part");
        let count = 0;
        const h = createHash("sha256");
        try {
          notify("Downloading " + meta.version);
          const meter = new Transform({
            transform(chunk, enc, done) {
              count += chunk.length;
              if (count > meta.bytes) return done(Error("Unexpected size"));
              h.update(chunk);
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
          (settings.auto && process.platform === "win32"
            ? " · installs on quit"
            : ""),
        { ready: true },
      );
    } catch (e) {
      return notify(e.code === "ENOENT" ? "No local release found" : e.message);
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
    }, 6 * 3600000).unref();
  }
  function install() {
    if (
      !pending ||
      !settings.auto ||
      process.platform !== "win32" ||
      !app.isPackaged
    )
      return;
    const { file, meta } = pending;
    if (
      createHash("sha256").update(fs.readFileSync(file)).digest("hex") !==
      meta.sha256
    )
      throw Error("Staged installer was modified");
    // Wait for application exit before updating locked binaries. Only a verified path is passed via environment.
    const command =
      "Wait-Process -Id " +
      process.pid +
      ' -ErrorAction SilentlyContinue; if((Get-FileHash -LiteralPath $env:DESKTOP_RELEASE).Hash -eq $env:DESKTOP_HASH){Start-Process -FilePath $env:DESKTOP_RELEASE -ArgumentList "/S" -Wait}';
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
        },
        detached: true,
        windowsHide: true,
        stdio: "ignore",
      },
    ).unref();
  }
  return { check, configure, start, install, status: () => state, staging };
}
module.exports = { updates, newer, parseSigned, hashFile };
