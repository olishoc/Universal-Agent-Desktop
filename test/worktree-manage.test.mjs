import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  listWorktrees,
  inspectWorktree,
  applyWorktree,
  removeWorktree,
  applyAllWorktrees,
  removeAllWorktrees,
  worktreeTool,
} from "../desktop/worktrees.mjs";

test("worktree diff, safe apply (tracked + untracked), conflict guard and discard", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "uad-wt-mgr-"));
  const repo = join(dir, "repo");
  const area = join(dir, ".desktop-worktrees");
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(repo, { recursive: true });
  await mkdir(area, { recursive: true });
  const g = (...a) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@e.invalid", ...a],
      { cwd: repo },
    );
  g("init", "-q");
  g("config", "core.autocrlf", "false");
  await writeFile(join(repo, "a.txt"), "line1\nline2\n");
  g("add", ".");
  g("commit", "-qm", "init");

  const committed = join(area, "worker-é");
  g("worktree", "add", "-q", "-b", "workspace/committed", committed, "HEAD");
  await writeFile(join(committed, "committed.txt"), "submitted\n");
  g("-C", committed, "add", ".");
  g("-C", committed, "commit", "-qm", "worker");
  const binary = Buffer.from([0, 255, 1, 0, 9, 10]);
  await writeFile(join(committed, "résumé.bin"), binary);
  await writeFile(join(committed, "big.txt"), "x".repeat(4200000));
  await assert.rejects(applyWorktree(repo, committed, true), /maxBuffer/i);
  assert.equal((await readFile(join(committed, "big.txt"))).length, 4200000);
  await rm(join(committed, "big.txt"));
  const outcome = await applyWorktree(repo, committed, true);
  assert.ok(outcome.applied && outcome.removed);
  assert.deepEqual(await readFile(join(repo, "résumé.bin")), binary);
  assert.equal(
    (await readFile(join(repo, "committed.txt"), "utf8")).trim(),
    "submitted",
  );
  g("add", ".");
  g("commit", "-qm", "applied worker");

  // Worker 1: tracked edit + untracked file
  const wt1 = join(area, "claude-1");
  g("worktree", "add", "-q", "-b", "workspace/claude-1", wt1, "HEAD");
  await writeFile(join(wt1, "a.txt"), "line1\nline2-edited\n");
  await writeFile(join(wt1, "sub.txt"), "brand new\n");

  // Worker 2: to discard
  const wt2 = join(area, "agy-2");
  g("worktree", "add", "-q", "-b", "workspace/agy-2", wt2, "HEAD");
  await writeFile(join(wt2, "a.txt"), "conflict\n");

  assert.equal((await listWorktrees(repo)).length, 2);
  const inspected = await inspectWorktree(repo, "workspace/claude-1");
  assert.match(inspected.diff, /\+line2-edited/);
  assert.match(inspected.diff, /sub\.txt/);

  // Apply worker 1 -> updates main checkout and removes worktree 1
  const applied = await applyWorktree(repo, wt1, { remove: true });
  assert.equal(applied.applied, true);
  assert.equal(applied.removed, true);
  assert.equal(
    await readFile(join(repo, "a.txt"), "utf8"),
    "line1\nline2-edited\n",
  );
  assert.equal(await readFile(join(repo, "sub.txt"), "utf8"), "brand new\n");
  assert.equal((await listWorktrees(repo)).length, 1);

  // Worker 2 conflicts with main checkout -> apply refuses without corrupting main
  await assert.rejects(() => applyWorktree(repo, wt2, { remove: true }));
  assert.equal(
    await readFile(join(repo, "a.txt"), "utf8"),
    "line1\nline2-edited\n",
  );

  // Discard worker 2 via tool -> removes worktree & branch cleanly
  const tool = worktreeTool(repo, async () => {});
  const res = await tool.execute("id", {
    action: "discard",
    worktree: "workspace/agy-2",
  });
  assert.equal(res.details.removed, true);
  assert.equal((await listWorktrees(repo)).length, 0);

  // Batch apply_all & discard_all: clean branches apply and release, conflicting branch stays reported
  const wtA = join(area, "w-a"),
    wtB = join(area, "w-b"),
    wtC = join(area, "w-c");
  g("worktree", "add", "-q", "-b", "workspace/w-a", wtA, "HEAD");
  g("worktree", "add", "-q", "-b", "workspace/w-b", wtB, "HEAD");
  g("worktree", "add", "-q", "-b", "workspace/w-c", wtC, "HEAD");
  await writeFile(join(wtA, "new-a.txt"), "A\n");
  await writeFile(join(wtB, "new-b.txt"), "B\n");
  await writeFile(join(wtC, "a.txt"), "conflicting edit\n");
  const batch = await applyAllWorktrees(repo);
  assert.equal(batch.applied.length, 2);
  assert.equal(batch.failed.length, 1);
  assert.equal(await readFile(join(repo, "new-a.txt"), "utf8"), "A\n");
  assert.equal(await readFile(join(repo, "new-b.txt"), "utf8"), "B\n");
  assert.equal((await listWorktrees(repo)).length, 1);
  const dropped = await removeAllWorktrees(repo);
  assert.equal(dropped.count, 1);
  assert.equal((await listWorktrees(repo)).length, 0);
});
