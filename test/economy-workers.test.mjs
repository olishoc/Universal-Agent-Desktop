import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { implementationTool, listWorktrees } from "../desktop/worktrees.mjs";
import { reviewerTool } from "../desktop/review.mjs";

test(
  "economy: one approval, shared brief, exact duplicate assignment removed, matching reviews attributed once, fast tier flags passed",
  { skip: process.platform === "win32" },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "uad-team-")),
      old = process.env.HOME;
    process.env.HOME = root;
    t.after(async () => {
      process.env.HOME = old;
      await rm(root, { recursive: true, force: true });
    });
    const bin = join(root, ".local/bin");
    await mkdir(bin, { recursive: true });
    for (const dir of ["a", "b"]) await mkdir(join(root, dir));
    for (const cmd of ["claude", "gemini"])
      await writeFile(
        join(bin, cmd),
        '#!/bin/sh\nprintf "%s\\n" "$*" > argv\ncat >> brief\necho "review finding"\n',
        { mode: 0o755 },
      );
    const approved = [];
    const args = [
      ["claude", "gemini"],
      root,
      async (_, info) => approved.push(info),
      () => {},
      true,
    ];
    const task = { folder: "a", agent: "claude", task: "fix" };
    const report = await implementationTool(...args).execute("id", {
      shared: "check output",
      tasks: [task, task, { ...task, folder: "b" }],
    });
    assert.equal(approved.length, 1);
    assert.equal(approved[0].tasks.length, 2);
    assert.equal(report.details.reports.length, 2);
    for (const dir of ["a", "b"]) {
      const brief = await readFile(join(root, dir, "brief"), "utf8");
      assert.equal(brief.split("check output").length, 2);
      assert.match(brief, /6 short bullets/);
    }
    const argv = await readFile(join(root, "a", "argv"), "utf8");
    assert.match(argv, /--model haiku/);
    assert.match(argv, /--disable-slash-commands/);
    assert.match(argv, /--exclude-dynamic-system-prompt-sections/);
    const review = await reviewerTool(...args).execute("r", {
      agent: "both",
      task: "review",
    });
    assert.equal(review.content[0].text, "claude + gemini:\nreview finding");
  },
);

test(
  "git worktrees return inline diff on change and auto-prune empty worktrees",
  { skip: process.platform === "win32" },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "uad-wt-diff-")),
      repo = join(dir, "repo"),
      old = process.env.HOME;
    process.env.HOME = dir;
    t.after(async () => {
      process.env.HOME = old;
      await rm(dir, { recursive: true, force: true });
    });
    const bin = join(dir, ".local/bin");
    await mkdir(bin, { recursive: true });
    await mkdir(repo, { recursive: true });
    const g = (...a) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@e.invalid", ...a],
        { cwd: repo },
      );
    g("init", "-q");
    await writeFile(join(repo, "app.txt"), "hello\n");
    g("add", ".");
    g("commit", "-qm", "init");
    await writeFile(
      join(bin, "claude"),
      '#!/bin/sh\nbody=$(cat)\ncase "$body" in *MODIFY*) printf "world\\n" >> app.txt; printf "newfile\\n" > added.txt; echo "changed";; *) echo "nothing";; esac\n',
      { mode: 0o755 },
    );
    const res = await implementationTool(
      ["claude"],
      repo,
      async () => {},
      () => {},
      true,
    ).execute("id", {
      tasks: [
        { agent: "claude", task: "MODIFY file" },
        { agent: "claude", task: "NOOP check" },
      ],
    });
    const reports = res.details.reports;
    const mod = reports.find((r) => r.status === "changed"),
      noop = reports.find((r) => r.status === "no changes");
    assert.ok(mod?.diff, "changed worker returns inline diff");
    assert.match(mod.diff, /\+world/);
    assert.match(mod.diff, /added\.txt/);
    assert.equal(noop?.cleaned, true, "empty worktree auto-pruned");
    const remaining = await listWorktrees(repo);
    assert.equal(remaining.length, 1, "only the changed worktree remains");
  },
);
