import {
  readFile,
  writeFile,
  rm,
  mkdir,
  rename,
  cp,
  chmod,
  readdir,
  stat,
} from "node:fs/promises";
import { join, resolve, basename } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { downloadArtifact } from "@electron/get";
import { extract } from "@electron-internal/extract-zip";
import { NtExecutable, NtExecutableResource, Data, Resource } from "resedit";
const platform = process.argv[2];
if (!["win32", "linux"].includes(platform))
  throw Error("Choose win32 or linux");
const win = platform === "win32";
const {
  version,
  productName,
  main,
  name,
  description,
  devDependencies,
  dependencies,
} = JSON.parse(await readFile("package.json", "utf8"));
const versionTag = `Pi-Desktop-${version}`;
const release = resolve(
    process.argv.includes("--preview") ? "release/preview-build" : "release",
  ),
  stage = join(release, win ? "win-unpacked" : "linux-package");
const dest = win ? stage : join(stage, "opt", "pi-desktop");
const out = join(
  release,
  win ? `${versionTag}-Setup-x64.exe` : `${versionTag}-amd64.deb`,
);
const app = join(dest, "resources", "app");
await rm(stage, { recursive: true, force: true });
await mkdir(dest, { recursive: true });
const archive = await downloadArtifact({
  version: devDependencies.electron,
  artifactName: "electron",
  platform,
  arch: "x64",
});
const expected = JSON.parse(
  await readFile("node_modules/electron/checksums.json", "utf8"),
)[basename(archive)];
if (
  !expected ||
  createHash("sha256")
    .update(await readFile(archive))
    .digest("hex") !== expected
)
  throw Error("Electron checksum mismatch");
await extract(archive, { dir: dest });
await rm(join(dest, "resources", "default_app.asar"), { force: true });
await mkdir(app, { recursive: true });
await cp("LICENSE", join(app, "LICENSE"));
for (const f of ["update-when-closed.ps1", "install-unpacked.ps1"])
  await cp(join("scripts", f), join(app, "updater", f));
// Explicit allowlist: never recursively package a working tree or copy user state.
for (const folder of ["build", "desktop", "assets"])
  await cp(folder, join(app, folder), { recursive: true });
await mkdir(join(app, "lab"), { recursive: true });
for (const f of [
  "scoring.mjs",
  "fixtures.mjs",
  "verifiers.mjs",
  "report.mjs",
  "runner.mjs",
  "manage.mjs",
])
  await cp(join("lab", f), join(app, "lab", f));
// The backend imports these at runtime, outside the bundled frontend. Windows
// packages also run the engine in WSL, where PDF.js needs the Linux canvas ABI.
for (const asset of [
  "playwright-core",
  "@napi-rs/canvas",
  "@napi-rs/canvas-linux-x64-gnu",
  "pdfjs-dist/package.json",
  "pdfjs-dist/LICENSE",
  "pdfjs-dist/legacy/build/pdf.mjs",
  "pdfjs-dist/legacy/build/pdf.worker.mjs",
]) {
  const dir = join("node_modules", asset);
  await cp(dir, join(app, dir), { recursive: true });
}
// Terminal: node-pty ships N-API prebuilds; copy only the target platform's binaries.
{
  const pty = "node_modules/node-pty";
  for (const part of ["package.json", "LICENSE", "lib"])
    await cp(join(pty, part), join(app, pty, part), { recursive: true });
  if (win)
    await cp(
      join(pty, "prebuilds/win32-x64"),
      join(app, pty, "prebuilds/win32-x64"),
      { recursive: true },
    );
  else
    await cp(join(pty, "build/Release"), join(app, pty, "build/Release"), {
      recursive: true,
    }).catch(() =>
      console.warn(
        "node-pty has no Linux build; the terminal panel will be unavailable",
      ),
    );
}
await writeFile(
  join(app, "package.json"),
  JSON.stringify({
    name,
    productName,
    version,
    main,
    description,
    dependencies,
  }),
);
const { packages } = JSON.parse(await readFile("package-lock.json", "utf8"));
let notices = "Bundled third-party components\n\n";
for (const [dir, p] of Object.entries(packages)) {
  if (!dir) continue;
  if (!p.dev) {
    // Pi's published Node bundle avoids opening thousands of JS files on cold start.
    // Keep its package metadata, themes, and the external Photon WASM image codec.
    if (dir === "node_modules/@earendil-works/pi-coding-agent") {
      for (const asset of [
        "package.json",
        "dist/bundle",
        "dist/modes/interactive/theme/dark.json",
        "dist/modes/interactive/theme/light.json",
      ]) {
        await cp(join(dir, asset), join(app, dir, asset), { recursive: true });
      }
    }
    if (dir === "node_modules/@silvia-odwyer/photon-node")
      await cp(dir, join(app, dir), { recursive: true });
  }
  if (
    p.dev &&
    !/^(@xterm\/.*|react(-dom|-markdown)?|lucide-react|scheduler|@fontsource-variable\/.*|remark-.*|rehype-.*|micromark.*|mdast-.*|hast-.*|unified|unist-.*|bail|ccount|character-.*|comma-.*|decode-.*|devlop|escape-.*|estree-.*|html-.*|is-.*|longest-.*|markdown-.*|property-.*|space-.*|stringify-.*|trim-.*|trough|vfile.*|zwitch|style-.*|inline-.*)$/i.test(
      dir.slice(13),
    )
  )
    continue;
  const license = (await readdir(dir)).find((file) =>
    /^licen[sc]e(\.(md|txt))?$/i.test(file),
  );
  notices +=
    `${dir.slice(13)} ${p.version} — ${p.license || "see package"}\n` +
    (license ? await readFile(join(dir, license), "utf8") : "") +
    "\n\n";
}
await writeFile(join(app, "THIRD-PARTY-NOTICES.txt"), notices);
if (win) {
  const input = join(dest, "electron.exe");
  const exe = NtExecutable.from(await readFile(input), { ignoreCert: true });
  const res = NtExecutableResource.from(exe);
  const icon = Data.IconFile.from(await readFile("build/pi.ico"));
  const group = Resource.IconGroupEntry.fromEntries(res.entries)[0];
  Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    group.id,
    group.lang,
    icon.icons.map((i) => i.data),
  );
  for (const vi of Resource.VersionInfo.fromEntries(res.entries)) {
    const [a, b, c] = version.split(".").map(Number);
    vi.setFileVersion(a, b, c, 0, 1033);
    vi.setProductVersion(a, b, c, 0, 1033);
    vi.setStringValues(
      { lang: 1033, codepage: 1200 },
      {
        FileDescription: productName,
        ProductName: productName,
        InternalName: name,
        OriginalFilename: "Pi Desktop.exe",
        CompanyName: "Pi Desktop contributors",
      },
    );
    vi.outputToResourceEntries(res.entries);
  }
  res.outputResource(exe);
  await writeFile(join(dest, "Pi Desktop.exe"), Buffer.from(exe.generate()));
  await rm(input);
  const nsis = process.env.MAKENSIS || "makensis";
  try {
    execFileSync(nsis, ["-VERSION"], { stdio: "ignore" });
  } catch {
    console.log(
      `makensis not found. Unpacked app ready at ${stage}. Install NSIS (or set MAKENSIS) to build ${basename(out)}.`,
    );
    process.exit(0);
  }
  execFileSync(
    nsis,
    [
      "-V2",
      `-DAPP_VERSION=${version}`,
      `-DOUTPUT=${out}`,
      `-DSTAGE=${stage}`,
      resolve("scripts/installer.nsi"),
    ],
    { stdio: "inherit" },
  );
} else {
  await rename(join(dest, "electron"), join(dest, name));
  await chmod(join(dest, name), 0o755);
  await chmod(join(dest, "chrome-sandbox"), 0o4755);
  await mkdir(join(stage, "DEBIAN"));
  await mkdir(join(stage, "usr/share/applications"), { recursive: true });
  await mkdir(join(stage, "usr/share/icons/hicolor/512x512/apps"), {
    recursive: true,
  });
  await cp(
    "build/pi.png",
    join(stage, "usr/share/icons/hicolor/512x512/apps/pi-desktop.png"),
  );
  await writeFile(
    join(stage, "usr/share/applications/pi-desktop.desktop"),
    `[Desktop Entry]\nName=Pi Desktop\nComment=${description}\nExec=/opt/pi-desktop/pi-desktop\nType=Application\nIcon=pi-desktop\nTerminal=false\nCategories=Development;Utility;\nStartupWMClass=Pi Desktop\n`,
  );
  await writeFile(
    join(stage, "DEBIAN/control"),
    `Package: pi-desktop\nVersion: ${version}\nArchitecture: amd64\nSection: devel\nPriority: optional\nMaintainer: Pi Desktop contributors\nDepends: libgtk-3-0 | libgtk-3-0t64, libnss3, libasound2 | libasound2t64, libxss1, libgbm1, libxkbcommon0, libx11-xcb1, libdrm2\nDescription: ${description}\n`,
  );
  execFileSync(
    "dpkg-deb",
    ["--root-owner-group", "-Zxz", "-z3", "--build", stage, out],
    {
      stdio: "inherit",
    },
  );
}
const hash = createHash("sha256")
  .update(await readFile(out))
  .digest("hex");
await writeFile(out + ".sha256", hash + "  " + basename(out) + "\n");
console.log(out, Math.round((await stat(out)).size / 1048576) + " MiB", hash);
