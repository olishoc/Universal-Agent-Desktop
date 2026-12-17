import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { watchReady } from "../desktop/wake.mjs";
import { verdict } from "../ui/supergoal.mjs";

test("goal wakes on job signal, not arbitrary paths, stale watches, or directories", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "uad-marker-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const marker = ".uad-ready-build789";
  const result = verdict({
    role: "assistant",
    body: `SUPERGOAL: WAIT 15 — ready=${marker} build.log`,
  });
  assert.equal(result.marker, marker);
  assert.equal(result.minutes, 15);
  const opts = { cwd, id: "watch1", marker, until: Date.now() + 3000 };
  const watch = watchReady(opts);
  await writeFile(join(cwd, marker), "");
  assert.equal(await watch, true);
  assert.equal(await watchReady(opts), true);
  assert.equal(await watchReady({ ...opts, marker: "../foo" }), false);
  const waiting = watchReady({ ...opts, marker: marker + "2" });
  watchReady({ id: opts.id, cancel: true });
  assert.equal(await waiting, false);
  await mkdir(join(cwd, marker + "3"));
  assert.equal(
    await watchReady({ ...opts, marker: marker + "3", until: Date.now() + 30 }),
    false,
  );
});
