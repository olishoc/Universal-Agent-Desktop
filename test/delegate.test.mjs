import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import {
  parseTarget,
  delegateTasks,
  delegateTool,
  delegateHint,
} from "../desktop/delegate.mjs";
import { locate } from "../desktop/review.mjs";

test("parseTarget resolves CLI aliases, explicit models, local, and Pi SDK models", () => {
  assert.deepEqual(parseTarget("local"), { kind: "local", key: "local" });
  assert.deepEqual(parseTarget("claude"), {
    kind: "cli",
    cli: "claude",
    key: "claude",
  });
  assert.deepEqual(parseTarget("claude-code/opus"), {
    kind: "cli",
    cli: "claude",
    model: "opus",
    key: "claude-code/opus",
  });
  assert.deepEqual(parseTarget("claude/haiku"), {
    kind: "cli",
    cli: "claude",
    model: "haiku",
    key: "claude-code/haiku",
  });
  assert.deepEqual(parseTarget("antigravity/gemini-4-carbon-high"), {
    kind: "cli",
    cli: "agy",
    model: "gemini-4-carbon-high",
    key: "antigravity/gemini-4-carbon-high",
  });
  assert.deepEqual(parseTarget("openai/gpt-6.3-astra"), {
    kind: "pi",
    provider: "openai",
    id: "gpt-6.3-astra",
    key: "openai/gpt-6.3-astra",
  });
  assert.deepEqual(parseTarget("swift/muse-glimmer"), {
    kind: "pi",
    provider: "swift",
    id: "muse-glimmer",
    key: "swift/muse-glimmer",
  });
  assert.throws(() => parseTarget("bad target with spaces"), /Unsupported/);
  assert.throws(() => parseTarget("claude-code/../../etc"), /Invalid/);
  assert.match(delegateHint(), /delegate\.mjs/);
});

test("locate finds claude in pi-node fallback when PATH omits it", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "uad-home-"));
  const { PATH, HOME, USERPROFILE } = process.env;
  t.after(async () => {
    for (const [key, value] of Object.entries({ PATH, HOME, USERPROFILE }))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    await rm(home, { recursive: true, force: true });
  });
  const bin = join(home, ".local", "share", "pi-node", "current", "bin");
  const file = join(
    bin,
    process.platform === "win32" ? "claude.exe" : "claude",
  );
  await mkdir(bin, { recursive: true });
  await writeFile(file, "");
  Object.assign(process.env, {
    PATH: "/nonexistent",
    HOME: home,
    USERPROFILE: home,
  });
  assert.deepEqual(locate("claude"), [file]);
});

test("delegateTasks runs cloud targets in parallel and serializes single-slot swift models", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "uad-delegate-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const avail = new Map([
    [
      "openai/gpt-6.3-astra",
      { provider: "openai", id: "gpt-6.3-astra", name: "GPT" },
    ],
    [
      "swift/muse-glimmer",
      { provider: "swift", id: "muse-glimmer", name: "Muse" },
    ],
  ]);

  let swiftActive = 0,
    swiftPeak = 0;
  let totalActive = 0,
    totalPeak = 0;
  const seenModels = [];

  const out = await delegateTasks({
    cwd: dir,
    mode: "review",
    available: avail,
    cliLocator: () => ["/bin/true"],
    cliRunner: async (
      cli,
      task,
      _cwd,
      _sig,
      _to,
      _edit,
      _lean,
      _tier,
      modelOverride,
    ) => {
      totalActive++;
      totalPeak = Math.max(totalPeak, totalActive);
      seenModels.push([cli, modelOverride]);
      await new Promise((r) => setTimeout(r, 40));
      totalActive--;
      return `CLI_OK:${cli}:${modelOverride}`;
    },
    modelRunner: async ({ model }) => {
      totalActive++;
      totalPeak = Math.max(totalPeak, totalActive);
      if (model.provider === "swift") {
        swiftActive++;
        swiftPeak = Math.max(swiftPeak, swiftActive);
      }
      await new Promise((r) => setTimeout(r, 40));
      if (model.provider === "swift") swiftActive--;
      totalActive--;
      return `PI_OK:${model.provider}/${model.id}`;
    },
    tasks: [
      { target: "claude-code/opus", task: "Check A" },
      { target: "openai/gpt-6.3-astra", task: "Check B" },
      { target: "swift/muse-glimmer", task: "Check C1" },
      { target: "swift/muse-glimmer", task: "Check C2" },
    ],
  });

  assert.equal(out.results.length, 4);
  assert.ok(out.results.every((r) => r.ok));
  assert.ok(
    totalPeak >= 3,
    `expected cloud + 1 swift to overlap, got peak=${totalPeak}`,
  );
  assert.equal(swiftPeak, 1, "single-slot swift calls must serialize");
  assert.deepEqual(seenModels, [["claude", "opus"]]);
});

test("delegateTasks enforces non-overlapping folders in non-Git edit mode and supports Git worktrees", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "uad-dlg-edit-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "a"));
  await mkdir(join(dir, "a", "nested"));
  await mkdir(join(dir, "b"));

  await assert.rejects(
    delegateTasks({
      cwd: dir,
      mode: "edit",
      cliLocator: () => ["/bin/true"],
      tasks: [
        { target: "claude-code/sonnet", folder: "a", task: "edit a" },
        { target: "claude-code/haiku", folder: "a/nested", task: "overlap" },
      ],
    }),
    /overlap/,
  );

  const inPlace = await delegateTasks({
    cwd: dir,
    mode: "edit",
    cliLocator: () => ["/bin/true"],
    cliRunner: async (_cli, _task, wtDir) => {
      await writeFile(join(wtDir, "done.txt"), "ok");
      return "wrote";
    },
    tasks: [
      { target: "claude-code/sonnet", folder: "a", task: "edit a" },
      { target: "claude-code/haiku", folder: "b", task: "edit b" },
    ],
  });
  assert.equal(inPlace.inPlace, true);
  assert.equal(await readFile(join(dir, "a", "done.txt"), "utf8"), "ok");
  assert.equal(await readFile(join(dir, "b", "done.txt"), "utf8"), "ok");

  // Git worktree mode
  const repo = join(dir, "repo");
  await mkdir(repo);
  const g = (...a) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@e.invalid", ...a],
      { cwd: repo },
    );
  g("init", "-q");
  await writeFile(join(repo, "README.md"), "init\n");
  g("add", ".");
  g("commit", "-qm", "init");

  const wt = await delegateTasks({
    cwd: repo,
    mode: "edit",
    cliLocator: () => ["/bin/true"],
    cliRunner: async (_cli, _task, wtDir) => {
      await writeFile(join(wtDir, "feature.txt"), "branch");
      return "branched";
    },
    tasks: [{ target: "claude-code/opus", task: "add feature" }],
  });
  assert.equal(wt.inPlace, false);
  assert.equal(wt.results[0].ok, true);
  assert.match(wt.results[0].branch, /^workspace\/dlg-/);
  assert.deepEqual(wt.results[0].files, ["?? feature.txt"]);
});

test("delegateTool gates execution behind confirm and disables edit in plan mode", async () => {
  const seen = [];
  const tool = delegateTool({
    cwd: process.cwd(),
    mode: "plan",
    available: new Map(),
    cliAvailable: new Map(),
    confirm: async (name, args) => {
      seen.push({ name, args });
      throw Error("denied");
    },
  });
  assert.deepEqual(tool.parameters.properties.mode.enum, ["review"]);
  await assert.rejects(
    tool.execute("id", {
      mode: "edit",
      tasks: [{ target: "claude-code/opus", task: "audit" }],
    }),
    /denied/,
  );
  assert.equal(seen[0].name, "delegate_agent");
  assert.equal(seen[0].args.mode, "review");
});
