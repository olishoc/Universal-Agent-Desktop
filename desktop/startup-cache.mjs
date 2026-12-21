// Slow startup probes (vendor CLI model lists, installed engineering tools) are remembered between
// launches, then checked again in the background.
import { promises as fs } from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const labModule = fileURLToPath(new URL("./lab.mjs", import.meta.url));

export async function readStartup(file) {
  try {
    const saved = JSON.parse(await fs.readFile(file, "utf8"));
    return {
      agy: Array.isArray(saved.agy)
        ? saved.agy.filter((m) => m?.id && m?.name)
        : [],
      tools:
        saved.tools && typeof saved.tools === "object" ? saved.tools : null,
    };
  } catch {
    return { agy: [], tools: null };
  }
}

export async function writeStartup(file, data) {
  try {
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data), { mode: 0o600 });
    await fs.rename(tmp, file);
  } catch {}
}

// The tool scan walks Windows folders over /mnt/c and blocks for seconds: run it in its own process.
export function probeTools() {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [labModule, "--inventory"],
      {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        timeout: 60000,
        maxBuffer: 1e6,
        windowsHide: true,
      },
      (error, stdout) => {
        try {
          resolve(error ? null : JSON.parse(stdout));
        } catch {
          resolve(null);
        }
      },
    );
  });
}
