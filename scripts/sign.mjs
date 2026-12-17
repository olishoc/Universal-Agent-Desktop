import { sign } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import releases from "../desktop/updates.cjs";
const { version } = JSON.parse(await readFile("package.json", "utf8"));
const key = await readFile(
  process.env.DESKTOP_SIGNING_KEY ||
    join(homedir(), ".local/share/desktop-signing/release.pem"),
);
for (const platform of ["win32", "linux"]) {
  const file =
    `Pi-Desktop-${version}-` +
    (platform === "win32" ? "Setup-x64.exe" : "amd64.deb");
  const path = join("release", file);
  const payload = JSON.stringify({
    product: "dev.pi.desktop",
    version,
    platform,
    arch: "x64",
    file,
    bytes: (await stat(path)).size,
    sha256: await releases.hashFile(path),
  });
  const envelope = {
    payload,
    signature: sign(null, Buffer.from(payload), key).toString("base64"),
  };
  releases.parseSigned(envelope, platform);
  await writeFile(
    `release/latest-${platform}-x64.json`,
    JSON.stringify(envelope, null, 2) + "\n",
  );
  console.log("Signed:", file);
}
