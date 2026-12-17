// Quality Lab run management helpers backing UAD's inspectable run cards:
// list runs, compare paired results, recheck archived artifacts offline, stop after current, and replay failed jobs.
import { spawn } from "node:child_process";
import { existsSync, openSync, closeSync } from "node:fs";
import { readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { TASKS } from "./fixtures.mjs";
import { loadRecords, summarizeRun } from "./report.mjs";
import { runVerifier } from "./verifiers.mjs";

const RUN_ID_RE = /^[a-zA-Z0-9._-]{1,96}$/;

function resolveRunDir(runsRoot, runId) {
  if (!RUN_ID_RE.test(String(runId || "")))
    throw Error("Invalid Quality Lab run id");
  const base = resolve(runsRoot);
  const dir = resolve(base, runId);
  if (!dir.startsWith(base + "/") && !dir.startsWith(base + "\\"))
    throw Error("Invalid run path");
  return dir;
}

export async function listLabRuns(runsRoot, limit = 20) {
  const root = resolve(runsRoot);
  if (!existsSync(root)) return [];
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const runs = [];
  for (const e of entries) {
    if (!e.isDirectory() || !RUN_ID_RE.test(e.name)) continue;
    const dir = join(root, e.name);
    const statePath = join(dir, "state.json");
    const resultsPath = join(dir, "results.jsonl");
    const reportPath = join(dir, "report.md");
    const stopPath = join(dir, "STOP_AFTER_CURRENT");
    let state = null;
    try {
      state = JSON.parse(await readFile(statePath, "utf8"));
    } catch {}
    const records = existsSync(resultsPath) ? loadRecords(resultsPath) : [];
    const summary = summarizeRun(records);
    const s = await stat(existsSync(statePath) ? statePath : dir).catch(
      () => null,
    );
    const models = [...new Set(records.map((r) => r.model).filter(Boolean))];
    const tasks = [...new Set(records.map((r) => r.taskId).filter(Boolean))];
    const configs = [...new Set(records.map((r) => r.config).filter(Boolean))];
    const failedCount = records.filter(
      (r) => !r.pass || r.modelError || r.evaluatorError,
    ).length;
    runs.push({
      runId: e.name,
      dir,
      reportPath: existsSync(reportPath) ? reportPath : null,
      stopRequested: existsSync(stopPath),
      modified: s?.mtimeMs || 0,
      status: state?.status || (records.length ? "completed" : "empty"),
      stopReason: state?.stopReason || null,
      engineRevision:
        state?.engineRevision || records[0]?.engineRevision || null,
      split: state?.split || records[0]?.split || "dev",
      startedAt: state?.startedAt || records[0]?.startedAt || null,
      updatedAt: state?.updatedAt || records.at(-1)?.finishedAt || null,
      completedCount: state?.completedCount ?? records.length,
      totalPlanned: state?.totalPlanned ?? records.length,
      models,
      tasks,
      configs,
      failedCount,
      summary,
      jobs: records.slice(-120).map((r) => ({
        jobKey: r.jobKey,
        taskId: r.taskId,
        family: r.family,
        model: r.model,
        config: r.config,
        pairIndex: r.pairIndex,
        pairOrder: r.pairOrder,
        attempt: r.attempt,
        warmState: r.warmState,
        pass: r.pass,
        score: r.score,
        criticalFail: r.criticalFail,
        criticalReason: r.criticalReason,
        breakdown: r.breakdown,
        criteria: r.criteria || [],
        unscored: r.unscored || [],
        tokens: r.tokens,
        durationMs: r.durationMs,
        toolRetries: r.toolRetries,
        interventions: r.interventions,
        artifactDir: r.artifactDir || null,
        artifacts: r.artifacts || [],
        modelError: r.modelError,
        evaluatorError: r.evaluatorError,
      })),
    });
  }
  return runs.sort((a, b) => b.modified - a.modified).slice(0, limit);
}

export async function stopAfterCurrent(runsRoot, runId, clear = false) {
  const dir = resolveRunDir(runsRoot, runId);
  if (!existsSync(dir)) throw Error("Run directory not found");
  const sentinel = join(dir, "STOP_AFTER_CURRENT");
  if (clear) {
    await unlink(sentinel).catch(() => {});
    return { runId, stopRequested: false };
  }
  await writeFile(
    sentinel,
    `Requested at ${new Date().toISOString()}\n`,
    "utf8",
  );
  return { runId, stopRequested: true };
}

export async function recheckJob(runsRoot, runId, jobKey) {
  const dir = resolveRunDir(runsRoot, runId);
  const resultsPath = join(dir, "results.jsonl");
  if (!existsSync(resultsPath)) throw Error("No results.jsonl in run");
  const records = loadRecords(resultsPath);
  const rec = records.findLast((r) => r.jobKey === jobKey);
  if (!rec) throw Error(`Job not found: ${jobKey}`);
  const task = TASKS.find((t) => t.id === rec.taskId);
  if (!task) throw Error(`Unknown task: ${rec.taskId}`);
  const artDir =
    rec.artifactDir ||
    (rec.artifacts?.[0] ? resolve(rec.artifacts[0], "..") : "");
  if (!artDir || !existsSync(artDir))
    throw Error("Archived artifacts directory unavailable for recheck");
  const metaPath = join(artDir, "recheck-meta.json");
  let meta = { setupMeta: {}, replies: [] };
  if (existsSync(metaPath)) {
    try {
      meta = JSON.parse(await readFile(metaPath, "utf8"));
    } catch {}
  }
  const res = await runVerifier(
    task,
    artDir,
    meta.setupMeta || {},
    meta.replies || [],
    artDir,
  );
  return {
    jobKey,
    taskId: rec.taskId,
    checkedAt: new Date().toISOString(),
    originalScore: rec.score,
    originalPass: rec.pass,
    ...res,
  };
}

export async function replayFailedRun({
  repoRoot,
  runsRoot,
  runId,
  spawnFn = spawn,
}) {
  const dir = resolveRunDir(runsRoot, runId);
  const resultsPath = join(dir, "results.jsonl");
  if (!existsSync(resultsPath)) throw Error("No results.jsonl to replay");
  const records = loadRecords(resultsPath);
  if (!records.length) throw Error("Run has no recorded jobs");
  const models = [...new Set(records.map((r) => r.model).filter(Boolean))];
  const tasks = [...new Set(records.map((r) => r.taskId).filter(Boolean))];
  const configs = [...new Set(records.map((r) => r.config).filter(Boolean))];
  const split = records[0]?.split || "dev";
  const maxPair = Math.max(0, ...records.map((r) => Number(r.pairIndex) || 0));
  const pairs = maxPair + 1;

  // Clear stale stop sentinel before replaying
  await unlink(join(dir, "STOP_AFTER_CURRENT")).catch(() => {});

  const runnerScript = join(resolve(repoRoot), "lab", "runner.mjs");
  const logPath = join(dir, "replay.log");
  const fd = openSync(logPath, "a");
  try {
    const args = [
      runnerScript,
      "--models",
      models.join(","),
      "--tasks",
      tasks.join(","),
      "--split",
      split,
      "--configs",
      configs.join(","),
      "--pairs",
      String(pairs),
      "--run-dir",
      dir,
      "--resume",
      "--replay-failed",
    ];
    const child = spawnFn(process.execPath, args, {
      cwd: resolve(repoRoot),
      detached: true,
      stdio: ["ignore", fd, fd],
      windowsHide: true,
    });
    child.unref?.();
    return { runId: basename(dir), pid: child.pid || null, logPath, args };
  } finally {
    closeSync(fd);
  }
}
