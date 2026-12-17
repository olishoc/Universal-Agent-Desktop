import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

// Probe once per engine, not per turn. No downloads, elevation or sandbox overrides.
let cached;
export function previewHint() {
  if (cached !== undefined) return cached;
  cached = "";
  if (process.platform !== "linux") return cached;
  const base = join(homedir(), ".cache/ms-playwright");
  const lib = join(
    homedir(),
    ".local/lib/chrome-deps/usr/lib/x86_64-linux-gnu",
  );
  const quote = (s) => `'${s.replaceAll("'", "'\\''")}'`;
  try {
    const versions = readdirSync(base)
      .filter((v) => /^chromium_headless_shell-\d+$/.test(v))
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
    for (const v of versions) {
      const bin = join(
        base,
        v,
        "chrome-headless-shell-linux64/chrome-headless-shell",
      );
      if (!existsSync(bin)) continue;
      const deps = existsSync(lib)
        ? [lib, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":")
        : "";
      try {
        execFileSync(bin, ["--version"], {
          timeout: 1800,
          stdio: "ignore",
          env: deps ? { ...process.env, LD_LIBRARY_PATH: deps } : process.env,
        });
        cached = `For local HTML screenshots use this installed Chromium directly (no discovery, sudo or installs): ${deps ? "LD_LIBRARY_PATH=" + quote(deps) + " " : ""}${quote(bin)} --headless --disable-gpu --window-size=960,540 --virtual-time-budget=1500 --screenshot=preview.png "file://$PWD/index.html". Adapt file/time, verify output and show ![Preview](preview.png).`;
        break;
      } catch {}
    }
  } catch {}
  return cached;
}
