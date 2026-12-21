import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  backgroundTool,
  experimentQueueTool,
  getSessionSlots,
  drainSlotNotice,
  setSlotListener,
  cancelSessionBackground,
  activeSimulations,
  simulationRunning,
  simulationContext,
} from "../desktop/background.mjs";
import { watchReady } from "../desktop/wake.mjs";
import { plan, overlapOutcome } from "../ui/supergoal.mjs";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
const labPath = fileURLToPath(new URL("../desktop/lab.py", import.meta.url));
// The simulation sandbox is an optional Linux install.
const sandbox = join(homedir(), ".local/share/desktop-lab/bin/python");
const noSandbox = !existsSync(sandbox) && "simulation sandbox not installed";

test("experiment_queue keeps 4 slots saturated with zero-gap auto-refill and avoids stale wake loops", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "exp-queue-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const job = { id: "sess-queue-1" };
  const events = [];
  setSlotListener((e) => events.push(e));
  t.after(() => setSlotListener(null));
  const shell = {
    execute: async (_, args, sig) => {
      await new Promise((res, rej) => {
        const tm = setTimeout(res, 35);
        sig?.addEventListener(
          "abort",
          () => {
            clearTimeout(tm);
            rej(Error("aborted"));
          },
          { once: true },
        );
      });
      return { content: [{ text: `ran:${args.command}` }] };
    },
  };
  const qtool = experimentQueueTool(cwd, job, shell, async () => {});
  const jobs = Array.from({ length: 12 }, (_, i) => ({
    label: `e${i}`,
    command: `cmd-${i}`,
    seconds: 10,
    priority: i === 11 ? 5 : 0,
  }));
  const enq = await qtool.execute(
    "q1",
    { action: "enqueue", jobs },
    new AbortController().signal,
  );
  assert.equal(enq.details.started, 4);
  assert.equal(enq.details.queued, 8);
  // Wait for all 12 jobs (~3 waves x 35ms) to auto-drain without a single model turn!
  const deadline = Date.now() + 4000;
  let st;
  while (Date.now() < deadline) {
    st = (
      await qtool.execute(
        "st",
        { action: "status" },
        new AbortController().signal,
      )
    ).details;
    if (st.stats.completed === 12) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(st.stats.completed, 12);
  assert.equal(st.stats.refills, 8);
  assert.ok(
    st.stats.avgGapMs < 25,
    `expected fast refill gap, got ${st.stats.avgGapMs}ms`,
  );
  assert.ok(
    st.stats.utilization > 2.5,
    `expected high 4-slot utilization, got ${st.stats.utilization}x`,
  );
  assert.ok(events.length >= 12);
  const notice = drainSlotNotice(job.id);
  assert.match(notice, /SLOT EVENT:/);
  assert.equal(drainSlotNotice(job.id), "");
  // Harvest marks finished entries harvested so overlapOutcome lets DONE complete cleanly.
  const h = await qtool.execute(
    "hv",
    { action: "harvest" },
    new AbortController().signal,
  );
  assert.equal(h.details.harvested.length, 12);
  assert.equal(
    overlapOutcome({ kind: "done", note: "ok" }, getSessionSlots(job.id).all)
      .kind,
    "done",
  );
  assert.equal(
    overlapOutcome(
      { kind: "done", note: "ok" },
      h.details.harvested.map((x) => ({
        marker: x.marker,
        log: x.log,
        state: "finished",
        harvested: true,
      })),
    ).kind,
    "done",
  );
  // Cancel queued work across a session cleanly.
  await qtool.execute(
    "q2",
    {
      action: "enqueue",
      jobs: Array.from({ length: 6 }, (_, i) => ({
        label: `c${i}`,
        command: `c-${i}`,
        seconds: 10,
      })),
    },
    new AbortController().signal,
  );
  assert.equal(cancelSessionBackground(job.id), 6);
  await new Promise((r) => setTimeout(r, 20));
});

test(
  "lab.py warm fork-isolated pool isolates globals, enforces timeouts, and survives job errors",
  { skip: noSandbox },
  async () => {
    const batch = JSON.stringify([
      {
        name: "set_global",
        code: "LEAK=99; import numpy as np; print(int(np.arange(5).sum()))",
        units: 1,
        seconds: 10,
      },
      {
        name: "check_global",
        code: 'print("LEAK" in globals())',
        units: 1,
        seconds: 10,
      },
      {
        name: "boom",
        code: 'raise RuntimeError("expected")',
        units: 1,
        seconds: 10,
      },
      {
        name: "timeout_job",
        code: "import time; time.sleep(5)",
        units: 1,
        seconds: 1,
      },
    ]);
    const runLab = () =>
      new Promise((resolve) => {
        const p = execFile(
          "/usr/bin/python3",
          ["-I", labPath],
          { timeout: 15000 },
          (_err, stdout) => resolve(stdout),
        );
        p.stdin.end(batch);
      });
    const out = await runLab();
    const rows = out
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
    assert.equal(byName.set_global.ok, true);
    assert.equal(byName.set_global.output.trim(), "10");
    assert.equal(byName.check_global.ok, true);
    assert.equal(byName.check_global.output.trim(), "False");
    assert.equal(byName.boom.ok, false);
    assert.equal(byName.timeout_job.exit, 124);
    assert.equal(byName.set_global.mode, "warm");
  },
);

test("overlap mode supports 4 staggered simulation slots and reports per-slot state", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "overlap-pool-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const resolvers = [];
  const job = {};
  const tool = backgroundTool(
    cwd,
    job,
    {
      execute: async () => {
        await new Promise((resolve) => resolvers.push(resolve));
        return { content: [{ text: "slot done" }] };
      },
    },
    async () => {},
    true,
  );
  await tool.execute(
    "s1",
    { command: "sim1", minutes: 2, label: "seed-1" },
    new AbortController().signal,
  );
  await tool.execute(
    "s2",
    { command: "sim2", minutes: 5, label: "seed-2" },
    new AbortController().signal,
  );
  assert.equal(job.backgrounds.length, 2);
  assert.equal(activeSimulations(job.backgrounds).length, 2);
  assert.match(simulationContext(job.backgrounds), /RUNNING \[seed-1\]/);
  assert.match(simulationContext(job.backgrounds), /RUNNING \[seed-2\]/);
  // Earliest finishing slot drives overlapOutcome wake target.
  const earliest = overlapOutcome(
    { kind: "wait", minutes: 20 },
    job.backgrounds,
    Date.now(),
  );
  assert.equal(earliest.marker, job.backgrounds[0].marker);
  assert.match(earliest.note, /2 active \(next: seed-1\)/);
  // Finish only slot 1; slot 2 stays running while slot 1 is marked FINISHED.
  while (resolvers.length < 2)
    await new Promise((resolve) => setTimeout(resolve, 5));
  resolvers[0]();
  await new Promise((resolve) => setTimeout(resolve, 40));
  const ctx = simulationContext(job.backgrounds);
  assert.match(ctx, /FINISHED \[seed-1\]/);
  assert.match(ctx, /RUNNING \[seed-2\]/);
  assert.equal(activeSimulations(job.backgrounds).length, 1);
  resolvers[1]();
  await new Promise((resolve) => setTimeout(resolve, 40));
});

test("ongoing simulation permits independent rounds; dependent round wakes and verifies log", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "overlap-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  let release;
  const work = new Promise((resolve) => {
    release = resolve;
  });
  t.after(release);
  const job = {};
  const tool = backgroundTool(
    cwd,
    job,
    {
      execute: async () => {
        await work;
        return { content: [{ text: "finished" }] };
      },
    },
    async () => {},
    true,
  );
  const result = await tool.execute(
    "id",
    { command: "solver", minutes: 1 },
    new AbortController().signal,
  );
  const sim = job.background;
  assert.match(result.content[0].text, /independent/);
  assert.match(simulationContext(sim), /Simulation running/);
  await writeFile(join(cwd, "analysis"), "independent work");
  assert.equal(simulationRunning(sim), true);
  const go = overlapOutcome({ kind: "continue" }, sim);
  assert.equal(plan({}, go).state, "ready");
  assert.equal(overlapOutcome({ kind: "stopped" }, sim).kind, "stopped");
  const wait = overlapOutcome({ kind: "done" }, sim);
  assert.equal(plan({}, wait).state, "sleeping");
  const ready = watchReady({
    id: "overlap",
    cwd,
    marker: wait.marker,
    until: Date.now() + 2000,
  });
  release();
  assert.equal(await ready, true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(simulationContext(sim), /Inspect/);
  assert.match(await readFile(join(cwd, sim.log), "utf8"), /EXIT OK\nfinished/);
});

test("persistent goals recover from outages without retrying permanent errors forever", () => {
  const goal = { persistent: true, errors: 8 };
  assert.equal(
    plan(goal, { kind: "error", note: "ECONNRESET" }, 100).wakeAt,
    300100,
  );
  assert.equal(
    plan(goal, { kind: "error", note: "authorization denied" }, 100).state,
    "blocked",
  );
  assert.equal(plan(goal, { kind: "stopped" }, 100).state, "paused");
});
