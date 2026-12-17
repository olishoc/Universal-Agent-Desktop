import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { selectTasks } from "../lab/fixtures.mjs";
import {
  listLabRuns,
  recheckJob,
  replayFailedRun,
  stopAfterCurrent,
} from "../lab/manage.mjs";
import { runCampaign } from "../lab/runner.mjs";

test("Quality Lab management: listRuns, offline Recheck, Stop after current, and Replay failed", async () => {
  const root = await mkdtemp(join(tmpdir(), "uad-qlab-mgr-"));
  const runsRoot = join(root, "lab", "runs");
  const runDir = join(runsRoot, "demo-run-01");
  const task = selectTasks({ split: "dev", ids: ["code-repair-dev"] })[0];
  let replies;

  try {
    await runCampaign({
      repoRoot: root,
      models: ["mock/a"],
      taskIds: ["code-repair-dev"],
      split: "dev",
      configs: ["baseline", "economy"],
      pairs: 1,
      runDir,
      hibernateBetweenJobs: false,
      engineFactory: async () => {
        const s = new Map();
        return {
          async call(method, params) {
            if (method === "init") return { models: [] };
            if (method === "run") {
              const sid = params.id || `s-${s.size + 1}`;
              const prev = s.get(sid) || { rows: [], turn: 0 };
              if (prev.turn === 0)
                replies = await task.referenceSolution(params.cwd, {});
              // Fail economy turn 1 so failedCount === 1
              const replyRow = params.lean
                ? { role: "assistant", body: "", error: "Simulated failure" }
                : {
                    role: "assistant",
                    body: replies[prev.turn],
                    meter: {
                      input: 900,
                      output: 100,
                      cacheRead: 200,
                      cacheWrite: 0,
                      calls: 1,
                      warm: false,
                    },
                  };
              const rows = [
                ...prev.rows,
                { role: "user", body: params.prompt },
                replyRow,
              ];
              s.set(sid, { rows, turn: prev.turn + 1 });
              return { id: sid, rows };
            }
            return {};
          },
          async close() {},
        };
      },
    });

    // 1. listLabRuns discovers run, summary, jobs, failedCount, reportPath
    const runs = await listLabRuns(runsRoot);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].runId, "demo-run-01");
    assert.equal(runs[0].failedCount, 1);
    assert.equal(runs[0].jobs.length, 2);
    assert.ok(runs[0].reportPath && existsSync(runs[0].reportPath));

    // 2. Offline Recheck re-verifies archived artifacts with zero model calls
    const passJob = runs[0].jobs.find((j) => j.pass);
    assert.ok(passJob && passJob.artifactDir);
    const rechecked = await recheckJob(runsRoot, "demo-run-01", passJob.jobKey);
    assert.equal(rechecked.pass, true);
    assert.equal(rechecked.score, 100);
    assert.equal(rechecked.evaluatorError, null);

    // 3. Stop after current creates and clears sentinel cleanly
    const stopped = await stopAfterCurrent(runsRoot, "demo-run-01", false);
    assert.equal(stopped.stopRequested, true);
    assert.ok(existsSync(join(runDir, "STOP_AFTER_CURRENT")));

    // 4. Replay failed clears stale sentinel and spawns runner with --resume --replay-failed
    let spawned = null;
    const replay = await replayFailedRun({
      repoRoot: root,
      runsRoot,
      runId: "demo-run-01",
      spawnFn: (cmd, args, opts) => {
        spawned = { cmd, args, opts };
        return { pid: 42424, unref() {} };
      },
    });
    assert.equal(replay.pid, 42424);
    assert.equal(existsSync(join(runDir, "STOP_AFTER_CURRENT")), false);
    assert.ok(
      spawned.args.includes("--resume") &&
        spawned.args.includes("--replay-failed"),
    );
    assert.ok(spawned.args.includes("mock/a"));

    // 5. Rejects traversal run IDs
    await assert.rejects(
      () => stopAfterCurrent(runsRoot, "../escape"),
      /Invalid Quality Lab run id/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
