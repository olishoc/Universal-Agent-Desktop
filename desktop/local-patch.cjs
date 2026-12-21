const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { newer } = require("./updates.cjs");

const PATCH_DIRS = ["build", "desktop"];
const REQUIRED_FILES = ["build/app.js", "build/app.css", "desktop/main.cjs"];
const VERIFY_FILES = [
  "build/app.js",
  "build/app.css",
  "desktop/main.cjs",
  "desktop/local-patch.cjs",
];

// Self-contained PowerShell script: reads local-patch-job.json right next to itself ($PSScriptRoot),
// so it needs zero environment-variable inheritance and touches only fast local NTFS (no WSL/UNC).
const PATCH_SCRIPT = `$ErrorActionPreference = 'Stop'
$jobFile = Join-Path $PSScriptRoot 'local-patch-job.json'
$fallbackLog = Join-Path $env:TEMP 'uad-local-patch.log'
$log = $fallbackLog
$job = $null
function Write-Log([string]$msg) {
  $line = (Get-Date -Format 's') + '  ' + $msg
  try { Add-Content -LiteralPath $log -Value $line -Encoding UTF8 } catch {
    try { Add-Content -LiteralPath $fallbackLog -Value $line -Encoding UTF8 } catch {}
  }
}
function Copy-Tree([string]$srcDir, [string]$dstDir) {
  New-Item -ItemType Directory -Path $dstDir -Force | Out-Null
  Get-ChildItem -LiteralPath $srcDir -Force | ForEach-Object {
    $target = Join-Path $dstDir $_.Name
    if ($_.PSIsContainer) {
      Copy-Tree $_.FullName $target
    } else {
      Copy-Item -LiteralPath $_.FullName -Destination $target -Force
    }
  }
}
function Get-Sha256([string]$file) {
  return (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
}
function Stop-AppProcesses([int]$mainPid, [string]$exePath) {
  if ($mainPid -gt 0) {
    $p = Get-Process -Id $mainPid -ErrorAction SilentlyContinue
    if ($p) {
      $p.WaitForExit(12000) | Out-Null
    }
  }
  $targetNorm = if ($exePath) { [IO.Path]::GetFullPath($exePath).ToLowerInvariant() } else { '' }
  $deadline = (Get-Date).AddSeconds(20)
  while ((Get-Date) -lt $deadline) {
    $left = @(Get-Process | Where-Object {
      try {
        if ($_.Id -eq $PID) { return $false }
        if ($targetNorm -and $_.Path) { return ([IO.Path]::GetFullPath($_.Path).ToLowerInvariant() -eq $targetNorm) }
        return $false
      } catch { return $false }
    })
    if ($left.Count -eq 0) { return }
    foreach ($proc in $left) {
      Write-Log ('Stopping lingering process: ' + $proc.ProcessName + ' (' + $proc.Id + ')')
      Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 400
  }
  throw 'Pi Desktop processes did not exit within 20 seconds.'
}
function Swap-Dirs([string]$srcRoot, [string]$dstRoot, [string[]]$dirs) {
  foreach ($d in $dirs) {
    $srcDir = Join-Path $srcRoot $d
    $dstDir = Join-Path $dstRoot $d
    if (-not (Test-Path -LiteralPath $srcDir)) { continue }
    $replaced = $false
    $lastErr = $null
    for ($try = 1; $try -le 12; $try++) {
      try {
        if (Test-Path -LiteralPath $dstDir) {
          Remove-Item -LiteralPath $dstDir -Recurse -Force
        }
        Move-Item -LiteralPath $srcDir -Destination $dstDir
        $replaced = $true
        break
      } catch {
        $lastErr = $_.Exception.Message
        try {
          Copy-Tree $srcDir $dstDir
          $replaced = $true
          break
        } catch {
          $lastErr = $_.Exception.Message
          Start-Sleep -Milliseconds 400
        }
      }
    }
    if (-not $replaced) {
      throw ('Failed updating ' + $d + ' after 12 attempts: ' + $lastErr)
    }
  }
}
$backedUp = $false
try {
  if (-not (Test-Path -LiteralPath $jobFile)) {
    throw ('Missing job file: ' + $jobFile)
  }
  $job = Get-Content -LiteralPath $jobFile -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($job.log) { $log = [string]$job.log }
  if ($job.ready) {
    Set-Content -LiteralPath ([string]$job.ready) -Value ([string]$PID) -Encoding ASCII
  }
  Write-Log ('Starting local runtime patch (pid=' + $PID + ', waiting=' + $job.pid + ', files=' + $job.count + ')')
  foreach ($rel in $job.required) {
    if (-not (Test-Path -LiteralPath (Join-Path ([string]$job.staging) ([string]$rel)))) {
      throw ('Staging missing required file: ' + $rel)
    }
  }
  Stop-AppProcesses ([int]$job.pid) ([string]$job.exe)
  Start-Sleep -Milliseconds 300
  Write-Log ('Backing up to ' + $job.backup)
  New-Item -ItemType Directory -Path ([string]$job.backup) -Force | Out-Null
  foreach ($d in $job.dirs) {
    $dstDir = Join-Path ([string]$job.appDir) ([string]$d)
    if (Test-Path -LiteralPath $dstDir) {
      Copy-Tree $dstDir (Join-Path ([string]$job.backup) ([string]$d))
    }
  }
  $backedUp = $true
  Swap-Dirs ([string]$job.staging) ([string]$job.appDir) ([string[]]$job.dirs)
  if ($job.verify) {
    foreach ($prop in $job.verify.PSObject.Properties) {
      $dstFile = Join-Path ([string]$job.appDir) $prop.Name
      if (-not (Test-Path -LiteralPath $dstFile)) {
        throw ('Verification missing file: ' + $prop.Name)
      }
      $actual = Get-Sha256 $dstFile
      $expected = ([string]$prop.Value).ToLowerInvariant()
      if ($actual -ne $expected) {
        throw ('Verification hash mismatch for ' + $prop.Name)
      }
    }
  }
  if (Test-Path -LiteralPath ([string]$job.staging)) {
    Remove-Item -LiteralPath ([string]$job.staging) -Recurse -Force -ErrorAction SilentlyContinue
  }
  Write-Log ('Local runtime patch complete. Backup: ' + $job.backup)
} catch {
  $err = $_.Exception.Message
  Write-Log ('Local runtime patch FAILED: ' + $err)
  if ($backedUp -and $job -and (Test-Path -LiteralPath ([string]$job.backup))) {
    try {
      Write-Log 'Rolling back from backup...'
      foreach ($d in $job.dirs) {
        $bakDir = Join-Path ([string]$job.backup) ([string]$d)
        $dstDir = Join-Path ([string]$job.appDir) ([string]$d)
        if (Test-Path -LiteralPath $bakDir) {
          if (Test-Path -LiteralPath $dstDir) { Remove-Item -LiteralPath $dstDir -Recurse -Force -ErrorAction SilentlyContinue }
          Copy-Tree $bakDir $dstDir
        }
      }
      Write-Log 'Rollback complete.'
    } catch {
      Write-Log ('Rollback FAILED: ' + $_.Exception.Message)
    }
  }
} finally {
  if ($job -and $job.ready) {
    Remove-Item -LiteralPath ([string]$job.ready) -Force -ErrorAction SilentlyContinue
  }
  if ($job -and $job.exe -and (Test-Path -LiteralPath ([string]$job.exe)) -and (-not $job.noRelaunch)) {
    Write-Log ('Relaunching ' + $job.exe)
    Start-Process -FilePath ([string]$job.exe)
  }
}
`;

function sha256File(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function isValidSource(dir) {
  if (!dir || typeof dir !== "string") return false;
  try {
    return REQUIRED_FILES.every((rel) =>
      fs.statSync(path.join(dir, rel)).isFile(),
    );
  } catch {
    return false;
  }
}

function listFiles(root, dir) {
  const out = [];
  const base = path.join(root, dir);
  if (!fs.existsSync(base)) return out;
  const walk = (cur) => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "__pycache__") walk(full);
      } else if (entry.isFile())
        out.push(path.relative(root, full).replaceAll("\\", "/"));
    }
  };
  walk(base);
  return out;
}

function diffLocalPatch(srcDir, appDir, dirs = PATCH_DIRS) {
  if (!isValidSource(srcDir))
    throw Error(
      "Local source needs build/app.js, build/app.css and desktop/main.cjs",
    );
  const changed = [];
  const added = [];
  let total = 0;
  for (const dir of dirs) {
    for (const rel of listFiles(srcDir, dir)) {
      total++;
      const sFile = path.join(srcDir, rel);
      const aFile = path.join(appDir, rel);
      let aStat;
      try {
        aStat = fs.statSync(aFile);
      } catch {}
      if (!aStat || !aStat.isFile()) {
        added.push(rel);
        changed.push(rel);
        continue;
      }
      const sStat = fs.statSync(sFile);
      if (sStat.size !== aStat.size || sha256File(sFile) !== sha256File(aFile))
        changed.push(rel);
    }
  }
  changed.sort();
  return {
    changed,
    added,
    count: changed.length,
    total,
    sample: changed.slice(0, 8),
  };
}

function stageLocalPatch(srcDir, stagingDir, dirs = PATCH_DIRS) {
  if (!isValidSource(srcDir))
    throw Error(
      "Local source needs build/app.js, build/app.css and desktop/main.cjs",
    );
  fs.rmSync(stagingDir, { recursive: true, force: true });
  fs.mkdirSync(stagingDir, { recursive: true });
  const verify = {};
  let files = 0;
  try {
    for (const dir of dirs) {
      for (const rel of listFiles(srcDir, dir)) {
        const srcFile = path.join(srcDir, rel);
        const dstFile = path.join(stagingDir, rel);
        fs.mkdirSync(path.dirname(dstFile), { recursive: true });
        const srcHash = sha256File(srcFile);
        fs.copyFileSync(srcFile, dstFile);
        const dstHash = sha256File(dstFile);
        if (srcHash !== dstHash)
          throw Error(`Staging hash mismatch for ${rel}`);
        if (VERIFY_FILES.includes(rel)) verify[rel] = srcHash;
        files++;
      }
    }
    return { files, verify };
  } catch (e) {
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {}
    throw e;
  }
}

async function sha256FileAsync(file) {
  const buf = await fs.promises.readFile(file);
  return createHash("sha256").update(buf).digest("hex");
}

async function listFilesAsync(root, dir) {
  const out = [];
  const base = path.join(root, dir);
  const walk = async (cur) => {
    let entries;
    try {
      entries = await fs.promises.readdir(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "__pycache__") await walk(full);
      } else if (entry.isFile())
        out.push(path.relative(root, full).replaceAll("\\", "/"));
    }
  };
  await walk(base);
  return out;
}

async function isValidSourceAsync(dir) {
  if (!dir || typeof dir !== "string") return false;
  try {
    const stats = await Promise.all(
      REQUIRED_FILES.map((rel) => fs.promises.stat(path.join(dir, rel))),
    );
    return stats.every((st) => st.isFile());
  } catch {
    return false;
  }
}

async function versionOf(dir) {
  try {
    const file = path.join(dir, "package.json");
    return JSON.parse(await fs.promises.readFile(file, "utf8")).version || "";
  } catch {
    return "";
  }
}

// A source folder left behind by a release would put old code back under the new version number.
async function olderSource(srcDir, appDir) {
  const [source, running] = await Promise.all([
    versionOf(srcDir),
    versionOf(appDir),
  ]);
  return source && running && newer(running, source)
    ? `Local build ${source} is older than the installed ${running}`
    : "";
}

async function diffLocalPatchAsync(
  srcDir,
  appDir,
  dirs = PATCH_DIRS,
  cache = new Map(),
) {
  if (!(await isValidSourceAsync(srcDir)))
    throw Error(
      "Local source needs build/app.js, build/app.css and desktop/main.cjs",
    );
  const changed = [];
  const added = [];
  let total = 0;
  const relLists = await Promise.all(
    dirs.map((dir) => listFilesAsync(srcDir, dir)),
  );
  const rels = relLists.flat();
  total = rels.length;
  const CONCURRENCY = 6;
  for (let i = 0; i < rels.length; i += CONCURRENCY) {
    const batch = rels.slice(i, i + CONCURRENCY);
    await Promise.all(
      batch.map(async (rel) => {
        const sFile = path.join(srcDir, rel);
        const aFile = path.join(appDir, rel);
        const [sStat, aStat] = await Promise.all([
          fs.promises.stat(sFile).catch(() => null),
          fs.promises.stat(aFile).catch(() => null),
        ]);
        if (!sStat || !sStat.isFile()) return;
        if (!aStat || !aStat.isFile()) {
          added.push(rel);
          changed.push(rel);
          cache.delete(rel);
          return;
        }
        if (sStat.size !== aStat.size) {
          changed.push(rel);
          cache.delete(rel);
          return;
        }
        const stampKey = `${sStat.mtimeMs}:${sStat.size}|${aStat.mtimeMs}:${aStat.size}`;
        const hit = cache.get(rel);
        if (hit && hit.key === stampKey) {
          if (hit.diff) changed.push(rel);
          return;
        }
        const [sHash, aHash] = await Promise.all([
          sha256FileAsync(sFile),
          sha256FileAsync(aFile),
        ]);
        const diff = sHash !== aHash;
        cache.set(rel, { key: stampKey, diff });
        if (diff) changed.push(rel);
      }),
    );
  }
  changed.sort();
  added.sort();
  return {
    changed,
    added,
    count: changed.length,
    total,
    sample: changed.slice(0, 8),
  };
}

function findDefaultSource({
  distro = "",
  env = process.env,
  platform = process.platform,
} = {}) {
  if (env.UAD_LOCAL_SOURCE && isValidSource(env.UAD_LOCAL_SOURCE))
    return env.UAD_LOCAL_SOURCE;
  if (platform !== "win32") return "";
  const distros = [...new Set([distro, "Ubuntu"].filter(Boolean))];
  for (const prefix of ["\\\\wsl.localhost", "\\\\wsl$"]) {
    for (const d of distros) {
      const homeRoot = `${prefix}\\${d}\\home`;
      try {
        for (const ent of fs.readdirSync(homeRoot, { withFileTypes: true })) {
          if (!ent.isDirectory()) continue;
          const cand = path.join(homeRoot, ent.name, "pi-desktop");
          if (isValidSource(cand)) return cand;
        }
      } catch {}
    }
  }
  return "";
}

// Same search without blocking: \\\\wsl.localhost can take seconds to answer while WSL is busy, and
// this runs in the process that draws the window.
async function findDefaultSourceAsync({
  distro = "",
  env = process.env,
  platform = process.platform,
} = {}) {
  if (env.UAD_LOCAL_SOURCE && (await isValidSourceAsync(env.UAD_LOCAL_SOURCE)))
    return env.UAD_LOCAL_SOURCE;
  if (platform !== "win32") return "";
  for (const prefix of ["\\\\wsl.localhost", "\\\\wsl$"]) {
    for (const d of new Set([distro, "Ubuntu"].filter(Boolean))) {
      const homeRoot = `${prefix}\\${d}\\home`;
      const people = await fs.promises
        .readdir(homeRoot, { withFileTypes: true })
        .catch(() => []);
      for (const ent of people) {
        const cand = path.join(homeRoot, ent.name, "pi-desktop");
        if (ent.isDirectory() && (await isValidSourceAsync(cand))) return cand;
      }
    }
  }
  return "";
}

// Each update leaves a copy to roll back to. Keep the newest few and drop the rest.
const KEEP = {
  "patch-backup-": 2,
  "runtime-backup-": 1,
  "patch-staging-": 0,
  "patch-launch-": 0,
};
async function pruneBackups(root, { now = Date.now(), minAge = 3600000 } = {}) {
  const names = await fs.promises.readdir(root).catch(() => []);
  const removed = [];
  for (const [prefix, keep] of Object.entries(KEEP)) {
    const old = names
      .filter(
        (n) =>
          n.startsWith(prefix) &&
          /^\d{8}-\d{6}(?:\.ps1)?$/.test(n.slice(prefix.length)),
      )
      .sort()
      .reverse()
      .slice(keep);
    for (const name of old) {
      const full = path.join(root, name);
      const stat = await fs.promises.lstat(full).catch(() => null);
      if (!stat || stat.isSymbolicLink() || now - stat.mtimeMs < minAge)
        continue;
      try {
        await fs.promises.rm(full, { recursive: true, force: true });
        removed.push(name);
      } catch {}
    }
  }
  return removed;
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function writePatchScript(userData) {
  fs.mkdirSync(userData, { recursive: true });
  const file = path.join(userData, "local-patch-run.ps1");
  fs.writeFileSync(file, PATCH_SCRIPT, "utf8");
  return file;
}

function writePatchJob(userData, job) {
  fs.mkdirSync(userData, { recursive: true });
  const file = path.join(userData, "local-patch-job.json");
  fs.writeFileSync(file, JSON.stringify(job, null, 2), "utf8");
  return file;
}

function waitForReady(readyFile, child, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let errText = "";
    child.stderr?.on("data", (chunk) => {
      if (errText.length < 1000) errText += String(chunk);
    });
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(timer);
      fn(val);
    };
    child.once("error", (err) =>
      done(reject, Error(`Could not start updater: ${err.message}`)),
    );
    child.once("exit", (code) => {
      if (fs.existsSync(readyFile)) return done(resolve);
      // When launched via Start-Process, exit code 0 means the independent updater was spawned.
      if (code === 0) return;
      const detail = errText.trim();
      done(
        reject,
        Error(
          `Updater exited early (code ${code ?? "unknown"}) before starting${detail ? ": " + detail : ""}`,
        ),
      );
    });
    const poll = setInterval(() => {
      try {
        if (fs.readFileSync(readyFile, "utf8").trim()) done(resolve);
      } catch {}
    }, 50);
    const timer = setTimeout(
      () => done(reject, Error("Updater did not confirm startup in time")),
      timeoutMs,
    );
  });
}

function spawnDetachedPatchScript(
  script,
  userData,
  readyFile,
  timeoutMs = 12000,
) {
  const ps = path.join(
    process.env.SystemRoot || "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  // Launch via short-lived PS calling Start-Process without Node detached:true
  // (DETACHED_PROCESS hangs PS 5.1 startup on Windows).
  const launcher =
    "$arg = @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',('\"' + $env:PATCH_SCRIPT + '\"')); Start-Process -FilePath $env:PATCH_PS -ArgumentList $arg -WindowStyle Hidden | Out-Null";
  const child = spawn(
    ps,
    ["-NoProfile", "-NonInteractive", "-Command", launcher],
    {
      cwd: userData,
      env: { ...process.env, PATCH_PS: ps, PATCH_SCRIPT: script },
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  return waitForReady(readyFile, child, timeoutMs).then(() => {
    child.unref();
  });
}

function localPatch(app, emit, getDistro = () => "") {
  const userData = app.getPath("userData");
  const configPath = path.join(userData, "local-patch.json");
  let settings = { source: "" };
  try {
    settings = {
      ...settings,
      ...JSON.parse(fs.readFileSync(configPath, "utf8")),
    };
  } catch {}

  const installed = () =>
    process.platform === "win32" &&
    app.isPackaged &&
    !!process.env.LOCALAPPDATA &&
    path.relative(
      path.join(process.env.LOCALAPPDATA, "Programs", "Pi Desktop", "runtime"),
      path.dirname(process.execPath),
    ) === "";
  const appDir = () =>
    path.join(path.dirname(process.execPath), "resources", "app");
  const installRoot = () => path.dirname(path.dirname(process.execPath));

  let state = {
    installed: installed(),
    source: settings.source || "",
    detected: "",
    ready: false,
    count: 0,
    changed: [],
    sample: [],
    status: installed()
      ? "Not checked yet"
      : "Available in installed Windows app",
  };
  let checking = false;
  const diffCache = new Map();

  function signature(s) {
    return JSON.stringify([
      s.installed,
      s.source,
      s.detected,
      s.ready,
      s.count,
      s.changed,
      s.status,
    ]);
  }

  function notify(patch, force = true) {
    const next = { ...state, ...patch, installed: installed() };
    const same = signature(state) === signature(next);
    state = next;
    if (force || !same) emit("localPatch", state);
    return state;
  }

  async function check({ quiet = false } = {}) {
    if (checking) return state;
    if (!installed())
      return notify(
        {
          ready: false,
          count: 0,
          changed: [],
          sample: [],
          status: "Available in installed Windows app",
        },
        !quiet,
      );
    checking = true;
    if (!quiet) notify({ status: "Checking local build…" });
    try {
      const src =
        settings.source ||
        (state.detected && (await isValidSourceAsync(state.detected))
          ? state.detected
          : await findDefaultSourceAsync({ distro: getDistro?.() || "" }));
      if (!src)
        return notify(
          {
            detected: "",
            ready: false,
            count: 0,
            changed: [],
            sample: [],
            status: "No local pi-desktop build found (set source folder below)",
          },
          !quiet,
        );
      if (!(await isValidSourceAsync(src)))
        return notify(
          {
            detected: src,
            ready: false,
            count: 0,
            changed: [],
            sample: [],
            status:
              "Source missing build/app.js, build/app.css or desktop/main.cjs",
          },
          !quiet,
        );
      const older = await olderSource(src, appDir());
      if (older)
        return notify(
          {
            detected: src,
            ready: false,
            count: 0,
            changed: [],
            sample: [],
            status: older,
          },
          !quiet,
        );
      const diff = await diffLocalPatchAsync(
        src,
        appDir(),
        PATCH_DIRS,
        diffCache,
      );
      if (!diff.count)
        return notify(
          {
            detected: src,
            ready: false,
            count: 0,
            changed: [],
            sample: [],
            total: diff.total,
            status: "Up to date with local build",
          },
          !quiet,
        );
      return notify(
        {
          detected: src,
          ready: true,
          count: diff.count,
          changed: diff.changed,
          sample: diff.sample,
          total: diff.total,
          status: `${diff.count} file${diff.count === 1 ? "" : "s"} changed in local build`,
        },
        !quiet,
      );
    } catch (e) {
      return notify(
        { ready: false, count: 0, changed: [], sample: [], status: e.message },
        !quiet,
      );
    } finally {
      checking = false;
    }
  }

  function configure({ source } = {}) {
    const clean = String(source || "").trim();
    settings = { source: clean };
    fs.mkdirSync(userData, { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify(settings, null, 2));
    state = { ...state, source: clean };
    return check();
  }

  async function prepare() {
    if (!installed())
      throw Error(
        "Local runtime patch is only available in the installed Windows app",
      );
    const src =
      settings.source ||
      state.detected ||
      (await findDefaultSourceAsync({ distro: getDistro?.() || "" }));
    if (!(await isValidSourceAsync(src)))
      throw Error(
        "Local source needs build/app.js, build/app.css and desktop/main.cjs",
      );
    const older = await olderSource(src, appDir());
    if (older) throw Error(older);
    const diff = await diffLocalPatchAsync(
      src,
      appDir(),
      PATCH_DIRS,
      diffCache,
    );
    if (!diff.count)
      throw Error("Installed runtime already matches the local build");
    return { src, diff, appDir: appDir(), installRoot: installRoot() };
  }

  async function apply() {
    const { src, diff, appDir: dst, installRoot: root } = await prepare();
    const id = stamp();
    const staging = path.join(root, "patch-staging-" + id);
    const backup = path.join(root, "patch-backup-" + id);
    const log = path.join(root, "update-patch.log");
    const readyFile = path.join(userData, "local-patch.ready");
    // Stage and hash-verify everything onto fast local NTFS BEFORE closing the app.
    const staged = stageLocalPatch(src, staging, PATCH_DIRS);
    try {
      fs.rmSync(readyFile, { force: true });
    } catch {}
    const script = writePatchScript(userData);
    writePatchJob(userData, {
      pid: process.pid,
      staging,
      appDir: dst,
      backup,
      exe: process.execPath,
      log,
      ready: readyFile,
      dirs: PATCH_DIRS,
      required: REQUIRED_FILES,
      verify: staged.verify,
      count: diff.count,
      files: staged.files,
    });
    try {
      await spawnDetachedPatchScript(script, userData, readyFile);
    } catch (e) {
      try {
        fs.rmSync(staging, { recursive: true, force: true });
      } catch {}
      throw e;
    }
    return {
      count: diff.count,
      backup,
      source: src,
      log,
      stagedFiles: staged.files,
    };
  }

  if (installed())
    setTimeout(
      () => pruneBackups(installRoot()).catch(() => {}),
      90000,
    ).unref();

  return {
    check,
    configure,
    prepare,
    apply,
    status: () => ({ ...state, installed: installed() }),
  };
}

module.exports = {
  PATCH_DIRS,
  REQUIRED_FILES,
  VERIFY_FILES,
  PATCH_SCRIPT,
  isValidSource,
  diffLocalPatch,
  diffLocalPatchAsync,
  olderSource,
  stageLocalPatch,
  findDefaultSource,
  findDefaultSourceAsync,
  pruneBackups,
  writePatchScript,
  writePatchJob,
  spawnDetachedPatchScript,
  localPatch,
};
