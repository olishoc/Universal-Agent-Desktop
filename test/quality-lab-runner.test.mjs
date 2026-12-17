import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { selectTasks } from "../lab/fixtures.mjs";
import { formatReport, loadRecords, summarizeRun } from "../lab/report.mjs";
import { buildJobPlan, runCampaign } from "../lab/runner.mjs";

test("buildJobPlan counterbalances AB/BA order across pairs", () => {
  const tasks = selectTasks({ split: "dev", ids: ["code-repair-dev"] });
  const plan = buildJobPlan({
    models: ["mock/m1"],
    tasks,
    configs: ["baseline", "economy"],
    pairs: 3,
  });
  assert.equal(plan.length, 6);
  assert.deepEqual(
    plan.map((j) => [j.pairIndex, j.pairOrder, j.config]),
    [
      [0, "AB", "baseline"],
      [0, "AB", "economy"],
      [1, "BA", "economy"],
      [1, "BA", "baseline"],
      [2, "AB", "baseline"],
      [2, "AB", "economy"],
    ],
  );
});

function createMockEngineFactory({ onRun, hibernateCalls }) {
  return async () => {
    const sessions = new Map();
    return {
      async call(method, params) {
        if (method === "init") return { models: [] };
        if (method === "hibernate") {
          hibernateCalls.push(params);
          return { ok: true };
        }
        if (method === "stop") return { ok: true };
        if (method === "run") {
          const sid = params.id || `s-${sessions.size + 1}`;
          const prev = sessions.get(sid) || { rows: [], turn: 0 };
          const outcome = await onRun(params, prev.turn);
          const userRow = { role: "user", body: params.prompt };
          const extra = outcome.extraRows || [];
          const replyRow = {
            role: "assistant",
            body: outcome.body ?? "Done.",
            error: outcome.error,
            meter: outcome.meter ?? {
              input: params.lean ? 1200 : 2400,
              output: 150,
              cacheRead: 800,
              cacheWrite: 0,
              calls: 2,
              warm: prev.turn > 0,
            },
          };
          const rows = [...prev.rows, userRow, ...extra, replyRow];
          sessions.set(sid, { rows, turn: prev.turn + 1 });
          return { id: sid, rows };
        }
        throw Error(`Unknown mock method: ${method}`);
      },
      async close() {},
    };
  };
}

test("Quality Lab runner: paired AB/BA run, hibernate, artifacts, report & .uad-ready signal", async () => {
  const root = await mkdtemp(join(tmpdir(), "uad-qlab-run-test-"));
  const runDir = join(root, "run-1");
  const readyName = ".uad-ready-test99a1";
  const task = selectTasks({ split: "dev", ids: ["code-repair-dev"] })[0];
  const hibernateCalls = [];
  let cachedReplies = null;

  try {
    const res = await runCampaign({
      repoRoot: root,
      models: ["mock/cheap"],
      taskIds: ["code-repair-dev"],
      split: "dev",
      configs: ["baseline", "economy"],
      pairs: 3,
      runDir,
      readyFile: readyName,
      hibernateBetweenJobs: true,
      engineFactory: createMockEngineFactory({
        hibernateCalls,
        async onRun(params, turnIdx) {
          if (turnIdx === 0)
            cachedReplies = await task.referenceSolution(params.cwd, {});
          return {
            body: cachedReplies[turnIdx] || "Done.",
            extraRows:
              turnIdx === 0 && !params.lean
                ? [{ role: "toolResult", failed: true, body: "retry" }]
                : [],
            meter: {
              input: params.lean ? 1000 : 2500,
              output: params.lean ? 120 : 240,
              cacheRead: 600,
              cacheWrite: params.lean ? 100 : 400,
              reasoning: params.lean ? 40 : 120,
              calls: params.lean ? 2 : 3,
              warm: turnIdx > 0,
            },
          };
        },
      }),
    });

    assert.equal(res.state.status, "completed");
    assert.equal(res.state.completedCount, 6);
    assert.ok(
      hibernateCalls.length >= 7,
      "hibernate invoked between jobs and at shutdown",
    );
    assert.equal(
      hibernateCalls.at(-1).unloadLocal,
      true,
      "final hibernate unloads local model",
    );

    // Verify ready file written atomically
    const readyPath = join(root, readyName);
    assert.ok(existsSync(readyPath), ".uad-ready signal created");
    const readyData = JSON.parse(await readFile(readyPath, "utf8"));
    assert.equal(readyData.status, "completed");
    assert.equal(readyData.completedCount, 6);

    // Verify JSONL & report metrics
    const records = loadRecords(res.resultsPath);
    assert.equal(records.length, 6);
    assert.ok(
      records.every(
        (r) =>
          r.pass &&
          r.score === 100 &&
          r.evaluatorError === null &&
          r.modelError === null,
      ),
    );
    assert.ok(
      records.every((r) => r.artifacts.some((a) => a.endsWith("metrics.mjs"))),
    );

    const summary = summarizeRun(records);
    assert.equal(summary.comparisons.length, 1);
    const cmp = summary.comparisons[0];
    assert.equal(cmp.pairs, 3);
    assert.equal(cmp.counterbalanced, true);
    assert.equal(cmp.verdict, "accepted_efficiency_gain");
    assert.ok(
      cmp.freshDeltaPct < -50,
      `expected strong fresh token reduction, got ${cmp.freshDeltaPct}`,
    );

    const md = formatReport(summary);
    assert.match(md, /Quality Lab Report/);
    assert.match(md, /accepted_efficiency_gain/);
    assert.ok(existsSync(join(runDir, "report.md")));
    assert.ok(existsSync(join(runDir, "summary.json")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Quality Lab runner: STOP_AFTER_CURRENT, crash-safe resume & replay-failed", async () => {
  const root = await mkdtemp(join(tmpdir(), "uad-qlab-resume-"));
  const runDir = join(root, "run-res");
  const task = selectTasks({ split: "dev", ids: ["long-recall-dev"] })[0];
  let runCalls = 0;

  try {
    // Pass 1: stop cleanly after the 1st job finishes
    const r1 = await runCampaign({
      repoRoot: root,
      models: ["mock/m1"],
      taskIds: ["long-recall-dev"],
      split: "dev",
      configs: ["baseline", "economy"],
      pairs: 1,
      runDir,
      hibernateBetweenJobs: false,
      onProgress: async () => {
        await writeFile(join(runDir, "STOP_AFTER_CURRENT"), "stop\n");
      },
      engineFactory: createMockEngineFactory({
        hibernateCalls: [],
        async onRun(params, turnIdx) {
          runCalls++;
          // Deliberately fail job 1 so we can also test --replay-failed later
          if (turnIdx === 0)
            return { body: "", error: "Transient empty reply" };
          return { body: "ok" };
        },
      }),
    });
    assert.equal(r1.state.status, "stopped");
    assert.equal(loadRecords(r1.resultsPath).length, 1);
    assert.equal(runCalls, 1);

    // Remove sentinel and resume: should skip job 1 and run ONLY job 2
    await unlink(join(runDir, "STOP_AFTER_CURRENT"));
    let replies2 = null;
    const r2 = await runCampaign({
      repoRoot: root,
      models: ["mock/m1"],
      taskIds: ["long-recall-dev"],
      split: "dev",
      configs: ["baseline", "economy"],
      pairs: 1,
      runDir,
      resume: true,
      hibernateBetweenJobs: false,
      engineFactory: createMockEngineFactory({
        hibernateCalls: [],
        async onRun(params, turnIdx) {
          runCalls++;
          if (turnIdx === 0)
            replies2 = await task.referenceSolution(params.cwd, {});
          return { body: replies2[turnIdx] };
        },
      }),
    });
    assert.equal(r2.state.status, "completed");
    assert.equal(
      loadRecords(r2.resultsPath).length,
      2,
      "resumed run appended only the 1 remaining job",
    );
    assert.equal(runCalls, 4, "1 failed turn + 3 turns of resumed job 2");

    // Now replayFailed: should re-run ONLY the failed job 1 (attempt=2) and keep passing job 2
    let replies3 = null;
    const r3 = await runCampaign({
      repoRoot: root,
      models: ["mock/m1"],
      taskIds: ["long-recall-dev"],
      split: "dev",
      configs: ["baseline", "economy"],
      pairs: 1,
      runDir,
      resume: true,
      replayFailed: true,
      hibernateBetweenJobs: false,
      engineFactory: createMockEngineFactory({
        hibernateCalls: [],
        async onRun(params, turnIdx) {
          runCalls++;
          if (turnIdx === 0)
            replies3 = await task.referenceSolution(params.cwd, {});
          return { body: replies3[turnIdx] };
        },
      }),
    });
    const recs = loadRecords(r3.resultsPath);
    assert.equal(recs.length, 3);
    assert.equal(recs.at(-1).attempt, 2);
    assert.equal(recs.at(-1).pass, true);
    assert.equal(runCalls, 7, "only replayed the single failed job (3 turns)");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Quality Lab runner: aborts model immediately on quota/auth error and still writes ready file", async () => {
  const root = await mkdtemp(join(tmpdir(), "uad-qlab-cb-"));
  const runDir = join(root, "run-cb");
  const readyName = ".uad-ready-cb1234";
  let invocations = 0;

  try {
    const res = await runCampaign({
      repoRoot: root,
      models: ["mock/limited"],
      taskIds: ["code-repair-dev"],
      split: "dev",
      configs: ["baseline", "economy"],
      pairs: 3,
      runDir,
      readyFile: readyName,
      hibernateBetweenJobs: false,
      engineFactory: createMockEngineFactory({
        hibernateCalls: [],
        async onRun() {
          invocations++;
          throw Error("HTTP 429 rate limit / quota exceeded");
        },
      }),
    });
    assert.equal(
      invocations,
      1,
      "circuit breaker stops after first quota/auth failure instead of burning 6 jobs",
    );
    assert.equal(res.state.status, "aborted");
    assert.match(res.state.abortedModels["mock/limited"], /Quota\/auth/);
    assert.ok(
      existsSync(join(root, readyName)),
      "ready signal written even on abort",
    );
    const ready = JSON.parse(await readFile(join(root, readyName), "utf8"));
    assert.equal(ready.status, "aborted");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Quality Lab reporter never declares a winner from n < 3 and catches quality regressions", () => {
  const singlePair = summarizeRun([
    {
      model: "m",
      taskId: "t",
      config: "baseline",
      pairIndex: 0,
      pairOrder: "AB",
      pass: true,
      score: 100,
      tokens: { fresh: 5000 },
      durationMs: 2000,
    },
    {
      model: "m",
      taskId: "t",
      config: "economy",
      pairIndex: 0,
      pairOrder: "AB",
      pass: true,
      score: 100,
      tokens: { fresh: 1000 },
      durationMs: 1000,
    },
  ]);
  assert.equal(singlePair.comparisons[0].verdict, "insufficient_samples");

  const regressed = summarizeRun([
    ...[0, 1, 2].flatMap((p) => [
      {
        model: "m",
        taskId: "t",
        config: "baseline",
        pairIndex: p,
        pairOrder: p % 2 ? "BA" : "AB",
        pass: true,
        score: 100,
        tokens: { fresh: 4000 },
        durationMs: 2000,
      },
      {
        model: "m",
        taskId: "t",
        config: "economy",
        pairIndex: p,
        pairOrder: p % 2 ? "BA" : "AB",
        pass: p < 2,
        score: p < 2 ? 100 : 0,
        tokens: { fresh: 1000 },
        durationMs: 1000,
      },
    ]),
  ]);
  assert.equal(regressed.comparisons[0].verdict, "rejected_quality_regression");
});

test("Quality Lab runner enables local web_browse fairly on browser-research and records per-turn turnStats", async () => {
  const brTasks = selectTasks({ split: "dev", ids: ["browser-research-dev"] });
  const plan = buildJobPlan({
    models: ["mock/m1"],
    tasks: brTasks,
    configs: ["baseline", "economy"],
    pairs: 1,
  });
  assert.equal(plan.length, 2);
  assert.equal(plan[0].settings.web, true);
  assert.equal(plan[1].settings.web, true);

  const crTasks = selectTasks({ split: "dev", ids: ["code-repair-dev"] });
  const crPlan = buildJobPlan({
    models: ["mock/m1"],
    tasks: crTasks,
    configs: ["baseline", "economy"],
    pairs: 1,
  });
  assert.equal(crPlan[0].settings.web, false);
  assert.equal(crPlan[1].settings.web, false);

  const root = await mkdtemp(join(tmpdir(), "uad-qlab-tstats-"));
  const runDir = join(root, "run-ts");
  try {
    const task = selectTasks({ split: "dev", ids: ["long-recall-dev"] })[0];
    let replies = null;
    const res = await runCampaign({
      repoRoot: root,
      models: ["mock/m1"],
      taskIds: ["long-recall-dev"],
      split: "dev",
      configs: ["baseline"],
      pairs: 1,
      runDir,
      hibernateBetweenJobs: false,
      engineFactory: async () => ({
        async call(method, params) {
          if (method === "init") return {};
          if (method === "run") {
            const turnIdx = replies
              ? params.id
                ? Number(params.id.split(":")[1])
                : 0
              : 0;
            if (!replies)
              replies = await task.referenceSolution(params.cwd, {});
            return {
              id: `sess:${turnIdx + 1}`,
              rows: [
                { role: "user", body: params.prompt },
                {
                  role: "assistant",
                  body: replies[turnIdx],
                  calls: [{ id: "c1", name: turnIdx === 0 ? "read" : "write" }],
                  meter: {
                    input: 500,
                    cacheRead: 2000,
                    cacheWrite: 0,
                    output: 100,
                    calls: 2,
                    warm: turnIdx > 0,
                  },
                },
              ],
            };
          }
          return {};
        },
        async close() {},
      }),
    });
    const recs = loadRecords(res.resultsPath);
    assert.equal(recs.length, 1);
    assert.equal(recs[0].turnStats.length, 3);
    assert.deepEqual(recs[0].turnStats[0].tools, ["read"]);
    assert.deepEqual(recs[0].turnStats[1].tools, ["write"]);
    assert.equal(recs[0].turnStats[0].warm, false);
    assert.equal(recs[0].turnStats[1].warm, true);
    assert.equal(recs[0].turnStats[0].calls, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
