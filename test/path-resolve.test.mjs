import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { findRelativeFile } = require("../desktop/resolve-path.cjs");

test("findRelativeFile resolves bare filenames and subpaths inside nested project folders and skips node_modules", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "uad-res-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "pi-desktop", "desktop"), { recursive: true });
  await mkdir(join(root, "node_modules", "pkg"), { recursive: true });
  await writeFile(
    join(root, "pi-desktop", "desktop", "review.mjs"),
    "// real\n",
  );
  await writeFile(
    join(root, "node_modules", "pkg", "review.mjs"),
    "// ignored\n",
  );

  const hit1 = await findRelativeFile(root, "review.mjs");
  assert.equal(hit1, join(root, "pi-desktop", "desktop", "review.mjs"));

  const hit2 = await findRelativeFile(root, "desktop/review.mjs:47");
  assert.equal(hit2, join(root, "pi-desktop", "desktop", "review.mjs"));

  assert.equal(await findRelativeFile(root, "../escape.mjs"), null);
  assert.equal(await findRelativeFile(root, "nonexistent.mjs"), null);
});
