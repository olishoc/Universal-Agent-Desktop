// Sequential, crash-safe Quality Lab experiment runner (docs/QUALITY-LAB.md).
// Runs outside the model loop, one job at a time, with AB/BA counterbalancing, isolated temp workspaces,
// atomic JSONL/state persistence, circuit breakers, idle hibernation, and .uad-ready-<nonce> signaling.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import {
  appendFile,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { selectTasks } from "./fixtures.mjs";
import { formatReport, loadRecords, summarizeRun } from "./report.mjs";
import { runVerifier } from "./verifiers.mjs";

const localProfile = (level, adaptive = false) => ({
  lean: true,
  optimize: true,
  adaptive,
  level,
  web: false,
  autoMemory: false,
  orchestration: false,
});
export const CONFIG_PRESETS = Object.freeze({
  "gufo-greedy": localProfile("minimal"),
  "gufo-sampled": localProfile("low"),
  "gufo-auto": localProfile("low", true),
  baseline: {
    lean: false,
    optimize: false,
    adaptive: false,
    level: "medium",
    web: false,
    autoMemory: false,
    orchestration: false,
  },
  economy: {
    lean: true,
    optimize: true,
    adaptive: true,
    level: "medium",
    web: false,
    autoMemory: false,
    orchestration: false,
  },
  "adaptive-only": {
    lean: false,
    optimize: true,
    adaptive: true,
    level: "medium",
    web: false,
    autoMemory: false,
    orchestration: false,
  },
  "economy-memory": {
    lean: true,
    optimize: true,
    adaptive: true,
    level: "medium",
    web: false,
    autoMemory: true,
    orchestration: false,
  },
});

const QUOTA_AUTH_RE =
  /\b(?:quota|rate[\s_-]?limit|too many requests|429|unauthorized|unauthenticated|auth(?:entication)?|sign[\s-]?in|usage limit|credit|billing|forbidden|401|403)\b/i;

function gitRevision(repoRoot) {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "unknown";
  }
}

async function atomicWriteJson(filePath, data) {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  await rename(tmp, filePath);
}

const safeName = (s) =>
  String(s || "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .slice(0, 96);

export function buildJobPlan({
  models,
  tasks,
  configs = ["baseline", "economy"],
  pairs = 3,
}) {
  const plan = [];
  for (const task of tasks) {
    for (const model of models) {
      for (let pairIndex = 0; pairIndex < pairs; pairIndex++) {
        const reversed = configs.length === 2 && pairIndex % 2 === 1;
        const ordered = reversed ? [configs[1], configs[0]] : [...configs];
        const pairOrder =
          configs.length === 2 ? (reversed ? "BA" : "AB") : "single";
        for (const config of ordered) {
          const base = CONFIG_PRESETS[config];
          if (!base) throw Error(`Unknown config preset: ${config}`);
          if (config.startsWith("gufo-") && model !== "swift/qwen4-gufo")
            throw Error("Gufo experiments require swift/qwen4-gufo");
          const settings =
            task.family === "browser-research" ? { ...base, web: true } : base;
          const jobKey = `${model}::${task.id}::p${pairIndex}::${config}`;
          plan.push({
            jobKey,
            model,
            provider: model.includes("/") ? model.split("/")[0] : "unknown",
            task,
            taskId: task.id,
            split: task.split,
            config,
            settings,
            pairIndex,
            pairOrder,
          });
        }
      }
    }
  }
  return plan;
}

export function createEngineClient({ repoRoot, sessionDir }) {
  const env = { ...process.env, PI_CODING_AGENT_SESSION_DIR: sessionDir };
  // Never allow silent paid API fallback via ambient API keys (docs/QUALITY-LAB.md).
  for (const k of [
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "OPENROUTER_API_KEY",
  ])
    delete env[k];
  const child = spawn(
    process.execPath,
    [join(repoRoot, "desktop/engine.mjs")],
    {
      cwd: repoRoot,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  let stderrTail = "";
  child.stderr.setEncoding("utf8").on("data", (s) => {
    stderrTail = (stderrTail + s).slice(-2000);
  });
  const pending = new Map();
  let seq = 0;
  createInterface({ input: child.stdout }).on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.event) return;
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.error) p.rej(Error(msg.error));
    else p.res(msg.result);
  });
  child.once("close", (code) => {
    for (const [, p] of pending)
      p.rej(Error(`Engine exited (${code}): ${stderrTail.slice(-300)}`));
    pending.clear();
  });

  const call = (method, params = {}) =>
    new Promise((res, rej) => {
      if (child.exitCode !== null) return rej(Error("Engine already closed"));
      const id = ++seq;
      pending.set(id, { res, rej });
      child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });

  return {
    call,
    async close() {
      try {
        child.stdin.end();
      } catch {}
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {}
      }, 4000);
      await once(child, "close").catch(() => {});
      clearTimeout(timer);
    },
  };
}

async function listWorkspaceFiles(cwd) {
  const out = [];
  const entries = await readdir(cwd, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (e.name === ".git" || e.name === "node_modules") continue;
    const full = join(cwd, e.name);
    if (e.isFile()) {
      const s = await stat(full).catch(() => null);
      out.push({ name: e.name, bytes: s?.size ?? 0 });
    }
  }
  return out;
}

async function archiveArtifacts(cwd, expectedNames, artifactDir, recheckMeta) {
  const saved = [];
  await mkdir(artifactDir, { recursive: true });
  const extras = [
    "starter.test.mjs",
    "data.json",
    "ledger.csv",
    "state.md",
    "solve_heat.mjs",
    "solve_heat.py",
  ];
  for (const name of [...new Set([...(expectedNames || []), ...extras])]) {
    const src = join(cwd, name);
    if (!existsSync(src)) continue;
    const dst = join(artifactDir, basename(name));
    await copyFile(src, dst).catch(() => {});
    if ((expectedNames || []).includes(name)) saved.push(dst);
  }
  if (recheckMeta) {
    await atomicWriteJson(
      join(artifactDir, "recheck-meta.json"),
      recheckMeta,
    ).catch(() => {});
  }
  return saved;
}

// biome-ignore lint/complexity/noExcessiveLinesPerFunction: grandfathered, to be split
// biome-ignore lint/nursery/noExcessiveStatementsPerFunction: grandfathered, to be split
export async function runCampaign({
  repoRoot = process.cwd(),
  models = [],
  taskIds = [],
  split = "dev",
  configs = ["baseline", "economy"],
  pairs = 3,
  runDir,
  resume = false,
  replayFailed = false,
  turnTimeoutMs = 240000,
  taskTimeoutMs = 600000,
  hibernateBetweenJobs = true,
  readyFile = "",
  engineFactory = null,
  onProgress = null,
} = {}) {
  const tasks = selectTasks({ split, ids: taskIds });
  if (!tasks.length)
    throw Error(`No tasks matched (split=${split}, ids=${taskIds.join(",")})`);
  if (!models.length) throw Error("Specify at least one model (--models)");

  const runId = basename(
    runDir ||
      `run-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`,
  );
  const outDir = resolve(runDir || join(repoRoot, "lab", "runs", runId));
  await mkdir(outDir, { recursive: true });
  const resultsPath = join(outDir, "results.jsonl");
  const statePath = join(outDir, "state.json");
  const stopSentinel = join(outDir, "STOP_AFTER_CURRENT");

  const existingRecords =
    resume && existsSync(resultsPath) ? loadRecords(resultsPath) : [];
  const latestByKey = new Map();
  for (const r of existingRecords) latestByKey.set(r.jobKey, r);

  const completedKeys = new Set();
  for (const [k, r] of latestByKey) {
    if (replayFailed && (!r.pass || r.evaluatorError || r.modelError)) continue;
    if (!r.evaluatorError) completedKeys.add(k);
  }

  const plan = buildJobPlan({ models, tasks, configs, pairs });
  const rev = gitRevision(repoRoot);
  const startedAt = new Date().toISOString();

  const state = {
    runId,
    split,
    engineRevision: rev,
    startedAt,
    updatedAt: startedAt,
    status: "running",
    stopReason: null,
    totalPlanned: plan.length,
    completedCount: completedKeys.size,
    abortedModels: {},
  };
  await atomicWriteJson(statePath, state);

  const tempRoot = await mkdtemp(join(tmpdir(), "uad-qlab-run-"));
  const sessionDir = join(tempRoot, "sessions");
  await mkdir(sessionDir, { recursive: true });

  const engine = engineFactory
    ? await engineFactory({ repoRoot, sessionDir })
    : createEngineClient({ repoRoot, sessionDir });
  const failureStreak = new Map(); // model -> { count, lastErr, timeouts }

  try {
    await engine.call("init");

    for (const job of plan) {
      if (completedKeys.has(job.jobKey)) continue;
      if (existsSync(stopSentinel)) {
        state.status = "stopped";
        state.stopReason = "STOP_AFTER_CURRENT sentinel detected";
        break;
      }
      if (state.abortedModels[job.model]) continue;

      const attempt =
        existingRecords.filter((r) => r.jobKey === job.jobKey).length + 1;
      const jobWork = join(tempRoot, safeName(`${job.jobKey}-a${attempt}`));
      const artifactDir = join(
        outDir,
        "artifacts",
        safeName(`${job.jobKey}-a${attempt}`),
      );
      await mkdir(jobWork, { recursive: true });

      let setupInfo;
      try {
        setupInfo = await job.task.setup(jobWork);
      } catch (e) {
        const rec = {
          jobKey: job.jobKey,
          runId,
          taskId: job.taskId,
          family: job.task.family,
          split: job.split,
          fixtureHash: null,
          engineRevision: rev,
          provider: job.provider,
          model: job.model,
          config: job.config,
          pairIndex: job.pairIndex,
          pairOrder: job.pairOrder,
          warmState: null,
          settings: job.settings,
          attempt,
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          durationMs: 0,
          tokens: null,
          toolRetries: 0,
          interventions: 0,
          files: [],
          artifacts: [],
          pass: false,
          score: 0,
          criticalFail: true,
          criticalReason: "setup_failed",
          breakdown: null,
          unscored: [],
          modelError: null,
          evaluatorError: e.stack || e.message || String(e),
        };
        await appendFile(resultsPath, JSON.stringify(rec) + "\n", "utf8");
        continue;
      }

      const jobStart = Date.now();
      const jobStartedIso = new Date(jobStart).toISOString();
      const turns = job.task.turns(setupInfo.setupMeta || {});
      let sid;
      let modelError = null;
      let timedOut = false;
      const replies = [];
      const turnDurations = [];
      const turnStats = [];
      let sawWarm = false;
      let sawCold = false;
      let reasoningSeen = false;
      let toolRetries = 0;
      let interventions = 0;

      const tokens = {
        fresh: 0,
        cacheRead: 0,
        cacheWrite: 0,
        output: 0,
        reasoning: 0,
        internalCalls: 0,
        maxContext: 0,
      };

      try {
        for (let tIdx = 0; tIdx < turns.length; tIdx++) {
          if (Date.now() - jobStart > taskTimeoutMs) {
            timedOut = true;
            modelError = `Task timeout exceeded (${taskTimeoutMs}ms)`;
            break;
          }
          const turnStart = Date.now();
          const runIdTurn = `qlab-${Date.now()}-${tIdx}`;
          let turnTimedOut = false;
          const timer = setTimeout(() => {
            turnTimedOut = true;
            engine.call("stop", { runId: runIdTurn }).catch(() => {});
          }, turnTimeoutMs);

          try {
            const res = await engine.call("run", {
              model: job.model,
              cwd: jobWork,
              runId: runIdTurn,
              id: sid,
              mode: job.task.mode || "code",
              prompt: turns[tIdx],
              agents: [],
              ...job.settings,
            });
            sid = res.id || sid;
            const rows = Array.isArray(res.rows) ? res.rows : [];
            const lastUserIdx = rows.findLastIndex((x) => x.role === "user");
            const turnRows =
              lastUserIdx >= 0 ? rows.slice(lastUserIdx + 1) : rows;
            const tStat = {
              turn: tIdx + 1,
              ms: 0,
              fresh: 0,
              cacheRead: 0,
              cacheWrite: 0,
              output: 0,
              reasoning: null,
              calls: 0,
              warm: null,
              tools: [],
            };
            let tReasSeen = false;
            for (const row of turnRows) {
              if (row.role === "toolResult" && row.failed) toolRetries++;
              if (Array.isArray(row.calls)) {
                for (const c of row.calls)
                  if (c?.name && tStat.tools.length < 32)
                    tStat.tools.push(c.name);
              }
              if (row.meter) {
                const inp = row.meter.input || 0,
                  cr = row.meter.cacheRead || 0,
                  cw = row.meter.cacheWrite || 0,
                  out = row.meter.output || 0,
                  calls = row.meter.calls || 1;
                tokens.fresh += inp;
                tokens.cacheRead += cr;
                tokens.cacheWrite += cw;
                tokens.output += out;
                tokens.internalCalls += calls;
                tStat.fresh += inp;
                tStat.cacheRead += cr;
                tStat.cacheWrite += cw;
                tStat.output += out;
                tStat.calls += calls;
                if (typeof row.meter.reasoning === "number") {
                  reasoningSeen = true;
                  tokens.reasoning += row.meter.reasoning;
                  tReasSeen = true;
                  tStat.reasoning =
                    (tStat.reasoning || 0) + row.meter.reasoning;
                }
                if (row.meter.warm === true) {
                  sawWarm = true;
                  tStat.warm = true;
                } else if (row.meter.warm === false) {
                  sawCold = true;
                  if (tStat.warm === null) tStat.warm = false;
                }
                const ctx = row.meter.context || inp + cr + cw;
                if (ctx > tokens.maxContext) tokens.maxContext = ctx;
              }
            }
            if (!tReasSeen) tStat.reasoning = null;
            tStat.ms = Date.now() - turnStart;
            turnStats.push(tStat);
            const last = turnRows.at(-1);
            if (turnTimedOut) {
              timedOut = true;
              modelError = `Turn ${tIdx + 1} timed out (${turnTimeoutMs}ms)`;
              break;
            }
            if (
              last?.error ||
              last?.role !== "assistant" ||
              last.incomplete ||
              !String(last.body || "").trim()
            ) {
              modelError =
                last?.error ||
                last?.incomplete ||
                `Missing final assistant reply on turn ${tIdx + 1}`;
              break;
            }
            replies.push(last.body);
          } catch (e) {
            modelError = turnTimedOut
              ? `Turn ${tIdx + 1} timed out (${turnTimeoutMs}ms)`
              : String(e.message || e).slice(0, 300);
            if (turnTimedOut) timedOut = true;
            break;
          } finally {
            clearTimeout(timer);
            turnDurations.push(Date.now() - turnStart);
          }
        }

        const evalRes = await runVerifier(
          job.task,
          jobWork,
          setupInfo.setupMeta || {},
          replies,
          artifactDir,
        );
        const archivedFiles = await archiveArtifacts(
          jobWork,
          job.task.expectedArtifacts,
          artifactDir,
          {
            taskId: job.taskId,
            setupMeta: setupInfo.setupMeta || {},
            replies,
          },
        );
        const allArtifacts = [
          ...new Set([...archivedFiles, ...(evalRes.artifacts || [])]),
        ];
        const files = await listWorkspaceFiles(jobWork);

        // Strict gating (docs/QUALITY-LAB.md): reject missing replies, timeouts, errors even if partial files exist
        const strictPass =
          !modelError &&
          !evalRes.evaluatorError &&
          replies.length === turns.length &&
          evalRes.pass;
        const strictScore = modelError ? 0 : evalRes.score;
        const warmState =
          sawWarm && !sawCold
            ? "warm"
            : sawCold && !sawWarm
              ? "cold"
              : sawWarm
                ? "mixed"
                : "cold";

        const record = {
          jobKey: job.jobKey,
          runId,
          taskId: job.taskId,
          family: job.task.family,
          split: job.split,
          fixtureHash: setupInfo.fixtureHash,
          engineRevision: rev,
          provider: job.provider,
          model: job.model,
          config: job.config,
          pairIndex: job.pairIndex,
          pairOrder: job.pairOrder,
          warmState,
          settings: job.settings,
          attempt,
          startedAt: jobStartedIso,
          finishedAt: new Date().toISOString(),
          durationMs: Date.now() - jobStart,
          turnDurationsMs: turnDurations,
          turnStats,
          turnsCompleted: replies.length,
          turnsTotal: turns.length,
          tokens: {
            ...tokens,
            reasoning: reasoningSeen ? tokens.reasoning : null,
          },
          toolRetries,
          interventions,
          files,
          artifactDir,
          artifacts: allArtifacts,
          pass: strictPass,
          score: strictScore,
          rawScore: evalRes.rawScore,
          criticalFail: Boolean(modelError || evalRes.criticalFail),
          criticalReason: modelError
            ? `model_error: ${modelError}`
            : evalRes.criticalReason,
          breakdown: evalRes.breakdown,
          criteria: evalRes.criteria,
          unscored: evalRes.unscored,
          modelError,
          evaluatorError: evalRes.evaluatorError,
        };

        await appendFile(resultsPath, JSON.stringify(record) + "\n", "utf8");
        if (!evalRes.evaluatorError) completedKeys.add(job.jobKey);
        onProgress?.(record);

        // Circuit breakers: stop on quota/auth errors, repeated timeouts, or repeated identical failures
        const streak = failureStreak.get(job.model) || {
          count: 0,
          lastErr: "",
          timeouts: 0,
        };
        if (modelError) {
          if (QUOTA_AUTH_RE.test(modelError)) {
            state.abortedModels[job.model] = `Quota/auth error: ${modelError}`;
          } else if (timedOut) {
            streak.timeouts++;
            if (streak.timeouts >= 2)
              state.abortedModels[job.model] =
                `Repeated timeouts (${streak.timeouts}): ${modelError}`;
          } else if (streak.lastErr === modelError) {
            streak.count++;
            if (streak.count >= 2)
              state.abortedModels[job.model] =
                `Repeated identical failure: ${modelError}`;
          } else {
            streak.lastErr = modelError;
            streak.count = 1;
          }
        } else {
          streak.count = 0;
          streak.lastErr = "";
          streak.timeouts = 0;
        }
        failureStreak.set(job.model, streak);
      } finally {
        await setupInfo.cleanup?.();
        await rm(jobWork, { recursive: true, force: true }).catch(() => {});
      }

      if (hibernateBetweenJobs) {
        await engine
          .call("hibernate", { closeCli: true, unloadLocal: false })
          .catch(() => {});
      }

      state.updatedAt = new Date().toISOString();
      state.completedCount = completedKeys.size;
      await atomicWriteJson(statePath, state);
    }

    if (state.status === "running") {
      const allAborted = models.every((m) => !!state.abortedModels[m]);
      state.status = allAborted
        ? "aborted"
        : Object.keys(state.abortedModels).length
          ? "partial"
          : "completed";
      if (allAborted)
        state.stopReason = Object.values(state.abortedModels).join("; ");
    }
  } catch (e) {
    state.status = "aborted";
    state.stopReason = e.message || String(e);
    throw e;
  } finally {
    if (hibernateBetweenJobs) {
      await engine
        .call("hibernate", { closeCli: true, unloadLocal: true })
        .catch(() => {});
    }
    await engine.close().catch(() => {});
    await rm(tempRoot, { recursive: true, force: true }).catch(() => {});

    const allRecords = existsSync(resultsPath) ? loadRecords(resultsPath) : [];
    const summary = summarizeRun(allRecords);
    state.updatedAt = new Date().toISOString();
    state.completedCount = completedKeys.size;
    state.summary = {
      totalRecords: summary.totalRecords,
      modelErrors: summary.modelErrors,
      evaluatorErrors: summary.evaluatorErrors,
    };
    await atomicWriteJson(statePath, state).catch(() => {});
    await atomicWriteJson(join(outDir, "summary.json"), summary).catch(
      () => {},
    );
    await writeFile(
      join(outDir, "report.md"),
      formatReport(summary) + "\n",
      "utf8",
    ).catch(() => {});

    if (readyFile) {
      const target = resolve(repoRoot, readyFile);
      const tmp = `${target}.${process.pid}.tmp`;
      const payload =
        JSON.stringify({
          runId,
          status: state.status,
          stopReason: state.stopReason,
          outDir,
          completedCount: state.completedCount,
          totalPlanned: state.totalPlanned,
        }) + "\n";
      await writeFile(tmp, payload, "utf8").catch(() => {});
      await rename(tmp, target).catch(() => {});
    }
  }

  return { runId, outDir, resultsPath, statePath, state };
}

function parseCli(argv) {
  const get = (flag, fallback = "") => {
    const i = argv.indexOf(flag);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
  };
  const csv = (v) =>
    String(v || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  return {
    models: csv(get("--models")),
    taskIds: csv(get("--tasks")),
    split: get("--split", "dev"),
    configs: csv(get("--configs", "baseline,economy")),
    pairs: Math.max(1, Number(get("--pairs", "3")) || 3),
    runDir: get("--run-dir", ""),
    resume: argv.includes("--resume"),
    replayFailed: argv.includes("--replay-failed"),
    hibernateBetweenJobs: !argv.includes("--no-hibernate"),
    readyFile: get("--ready-file", ""),
    turnTimeoutMs: Math.max(
      10000,
      Number(get("--turn-timeout-ms", "240000")) || 240000,
    ),
    taskTimeoutMs: Math.max(
      30000,
      Number(get("--task-timeout-ms", "600000")) || 600000,
    ),
    dryRun: argv.includes("--dry-run"),
  };
}

import { pathToFileURL } from "node:url";
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const opts = parseCli(process.argv.slice(2));
  if (!opts.models.length) {
    console.error(
      "Usage: node lab/runner.mjs --models <m1,m2> [--tasks code-repair,dashboard] [--split dev] [--configs baseline,economy] [--pairs 3] [--run-dir lab/runs/x] [--resume] [--replay-failed] [--ready-file .uad-ready-xxxx] [--dry-run]",
    );
    process.exit(2);
  }
  if (opts.dryRun) {
    const tasks = selectTasks({ split: opts.split, ids: opts.taskIds });
    const plan = buildJobPlan({
      models: opts.models,
      tasks,
      configs: opts.configs,
      pairs: opts.pairs,
    });
    console.log(
      JSON.stringify(
        {
          totalJobs: plan.length,
          plan: plan.map((j) => ({ jobKey: j.jobKey, pairOrder: j.pairOrder })),
        },
        null,
        2,
      ),
    );
    process.exit(0);
  }
  runCampaign({
    ...opts,
    onProgress: (r) =>
      console.log(
        JSON.stringify({
          jobKey: r.jobKey,
          pass: r.pass,
          score: r.score,
          fresh: r.tokens?.fresh,
          cacheRead: r.tokens?.cacheRead,
          cacheWrite: r.tokens?.cacheWrite,
          output: r.tokens?.output,
          calls: r.tokens?.internalCalls,
          ms: r.durationMs,
          ...(r.modelError ? { modelError: r.modelError } : {}),
          ...(r.evaluatorError ? { evaluatorError: r.evaluatorError } : {}),
        }),
      ),
  })
    .then(({ outDir, state }) => {
      console.log(`Quality Lab finished (${state.status}): ${outDir}`);
      process.exit(state.status === "aborted" ? 1 : 0);
    })
    .catch((e) => {
      console.error(e.stack || e.message);
      process.exit(1);
    });
}
