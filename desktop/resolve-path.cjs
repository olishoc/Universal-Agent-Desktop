const fs = require("node:fs");
const path = require("node:path");

const SKIP = new Set([
  ".git",
  "node_modules",
  "build",
  "dist",
  ".venv",
  "venv",
  "__pycache__",
  ".cache",
  ".desktop-worktrees",
  "preview-build",
  "AppData",
]);

// Bounded BFS fallback when a chat link names a bare filename (e.g. `review.mjs`)
// or partial subpath (e.g. `desktop/review.mjs`) while cwd is a parent directory like /home/user.
async function findRelativeFile(
  baseDir,
  relTarget,
  { maxDepth = 4, maxEntries = 2000 } = {},
) {
  const clean = String(relTarget || "")
    .trim()
    .replace(/:\d+(?::\d+)?$/, "")
    .replace(/^[./\\]+/, "")
    .replace(/\\/g, "/");
  if (!clean || clean.includes("..")) return null;
  const suffix = "/" + clean.toLowerCase();
  const exact = clean.toLowerCase();
  const queue = [{ dir: baseDir, rel: "", depth: 0 }];
  let seen = 0;
  while (queue.length && seen < maxEntries) {
    const { dir, rel, depth } = queue.shift();
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      seen++;
      if (seen > maxEntries) break;
      const name = e.name;
      if (SKIP.has(name)) continue;
      if (depth === 0 && name.startsWith(".")) continue;
      const childRel = rel ? `${rel}/${name}` : name;
      const low = childRel.toLowerCase();
      if (low === exact || low.endsWith(suffix)) {
        return path.join(dir, name);
      }
      if (e.isDirectory() && depth < maxDepth) {
        queue.push({
          dir: path.join(dir, name),
          rel: childRel,
          depth: depth + 1,
        });
      }
    }
  }
  return null;
}

module.exports = { findRelativeFile };
