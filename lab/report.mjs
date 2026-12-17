// Quality Lab paired experiment reporter (docs/QUALITY-LAB.md).
// Never picks a winner from n < 3 pairs, never estimates subscription %, separates evaluator vs model errors,
// and reports quality points per 1k fresh tokens alongside absolute token buckets and warm/cold latency.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const mean = (xs) =>
  xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const round = (v, d = 1) =>
  v == null || !Number.isFinite(v) ? null : Number(v.toFixed(d));

export function loadRecords(jsonlPath) {
  const raw = readFileSync(jsonlPath, "utf8");
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    try {
      out.push(JSON.parse(s));
    } catch {}
  }
  return out;
}

function summarizeGroup(rows) {
  const valid = rows.filter((r) => !r.evaluatorError);
  const evalErrors = rows.length - valid.length;
  const modelErrors = valid.filter((r) => !!r.modelError).length;
  const passes = valid.filter((r) => r.pass).length;
  const criticalFails = valid.filter((r) => r.criticalFail).length;

  const numField = (fn) =>
    valid.map(fn).filter((v) => typeof v === "number" && Number.isFinite(v));
  const freshVals = numField((r) => r.tokens?.fresh);
  const cacheReadVals = numField((r) => r.tokens?.cacheRead);
  const cacheWriteVals = numField((r) => r.tokens?.cacheWrite);
  const outputVals = numField((r) => r.tokens?.output);
  const reasoningVals = numField((r) => r.tokens?.reasoning);
  const callVals = numField((r) => r.tokens?.internalCalls);
  const scoreVals = numField((r) => r.score);
  const coldMs = valid
    .filter((r) => r.warmState === "cold" && Number.isFinite(r.durationMs))
    .map((r) => r.durationMs);
  const warmMs = valid
    .filter((r) => r.warmState === "warm" && Number.isFinite(r.durationMs))
    .map((r) => r.durationMs);
  const allMs = valid
    .filter((r) => Number.isFinite(r.durationMs))
    .map((r) => r.durationMs);
  const retries = numField((r) => r.toolRetries);
  const interventions = numField((r) => r.interventions);

  const avgScore = mean(scoreVals);
  const avgFresh = mean(freshVals);
  const qualityPer1kFresh =
    avgScore != null && avgFresh != null && avgFresh > 0
      ? round((avgScore / avgFresh) * 1000, 2)
      : null;

  return {
    n: valid.length,
    totalRows: rows.length,
    passes,
    passRate: valid.length ? round((100 * passes) / valid.length, 1) : null,
    criticalFails,
    modelErrors,
    evaluatorErrors: evalErrors,
    meanScore: round(avgScore, 1),
    fresh: round(avgFresh, 0),
    cacheRead: round(mean(cacheReadVals), 0),
    cacheWrite: round(mean(cacheWriteVals), 0),
    output: round(mean(outputVals), 0),
    reasoning: reasoningVals.length ? round(mean(reasoningVals), 0) : null,
    internalCalls: callVals.length ? round(mean(callVals), 1) : null,
    coldMs: round(mean(coldMs), 0),
    warmMs: round(mean(warmMs), 0),
    meanMs: round(mean(allMs), 0),
    toolRetries: round(mean(retries), 2),
    interventions: round(mean(interventions), 2),
    qualityPer1kFresh,
  };
}

export function summarizeRun(records) {
  const byCell = new Map();
  for (const r of records) {
    const key = `${r.model}||${r.taskId}||${r.config}`;
    if (!byCell.has(key))
      byCell.set(key, {
        model: r.model,
        taskId: r.taskId,
        config: r.config,
        rows: [],
      });
    byCell.get(key).rows.push(r);
  }

  const taskRows = [...byCell.values()]
    .sort(
      (a, b) =>
        a.model.localeCompare(b.model) ||
        a.taskId.localeCompare(b.taskId) ||
        a.config.localeCompare(b.config),
    )
    .map((cell) => ({
      model: cell.model,
      taskId: cell.taskId,
      config: cell.config,
      ...summarizeGroup(cell.rows),
    }));

  // Build paired comparisons per (model, taskId) between baseline and candidate configs
  const byPairBucket = new Map();
  for (const r of records) {
    if (r.evaluatorError || r.pairIndex == null) continue;
    const key = `${r.model}||${r.taskId}||${r.pairIndex}`;
    if (!byPairBucket.has(key))
      byPairBucket.set(key, {
        model: r.model,
        taskId: r.taskId,
        pairIndex: r.pairIndex,
        configs: {},
      });
    byPairBucket.get(key).configs[r.config] = r;
  }

  const byModelTask = new Map();
  for (const p of byPairBucket.values()) {
    const names = Object.keys(p.configs).sort();
    if (names.length < 2) continue;
    const baseName = names.includes("baseline") ? "baseline" : names[0];
    for (const candName of names) {
      if (candName === baseName) continue;
      const k = `${p.model}||${p.taskId}||${baseName}_vs_${candName}`;
      if (!byModelTask.has(k)) {
        byModelTask.set(k, {
          model: p.model,
          taskId: p.taskId,
          baseline: baseName,
          candidate: candName,
          pairs: [],
        });
      }
      byModelTask
        .get(k)
        .pairs.push({ a: p.configs[baseName], b: p.configs[candName] });
    }
  }

  const comparisons = [...byModelTask.values()].map((g) => {
    const n = g.pairs.length;
    const orders = new Set(g.pairs.map((p) => p.a.pairOrder).filter(Boolean));
    let basePasses = 0,
      candPasses = 0,
      bothPass = 0,
      baseOnly = 0,
      candOnly = 0;
    const scoreDiffs = [],
      freshDeltasPct = [],
      writeDeltasPct = [],
      msDeltasPct = [];

    for (const { a, b } of g.pairs) {
      if (a.pass) basePasses++;
      if (b.pass) candPasses++;
      if (a.pass && b.pass) bothPass++;
      else if (a.pass) baseOnly++;
      else if (b.pass) candOnly++;
      if (Number.isFinite(a.score) && Number.isFinite(b.score))
        scoreDiffs.push(b.score - a.score);
      if (a.tokens?.fresh > 0 && Number.isFinite(b.tokens?.fresh))
        freshDeltasPct.push(
          ((b.tokens.fresh - a.tokens.fresh) / a.tokens.fresh) * 100,
        );
      if (a.tokens?.cacheWrite > 0 && Number.isFinite(b.tokens?.cacheWrite))
        writeDeltasPct.push(
          ((b.tokens.cacheWrite - a.tokens.cacheWrite) / a.tokens.cacheWrite) *
            100,
        );
      if (a.durationMs > 0 && Number.isFinite(b.durationMs))
        msDeltasPct.push(((b.durationMs - a.durationMs) / a.durationMs) * 100);
    }

    const avgScoreDelta = round(mean(scoreDiffs), 1);
    const avgFreshDeltaPct = round(mean(freshDeltasPct), 1);
    const avgWriteDeltaPct = round(mean(writeDeltasPct), 1);
    const avgMsDeltaPct = round(mean(msDeltasPct), 1);

    let verdict = "insufficient_samples";
    if (n >= 3) {
      if (
        candPasses < basePasses ||
        (avgScoreDelta != null && avgScoreDelta < -3)
      )
        verdict = "rejected_quality_regression";
      else if (
        candPasses >= basePasses &&
        ((avgFreshDeltaPct != null && avgFreshDeltaPct <= -10) ||
          (avgWriteDeltaPct != null && avgWriteDeltaPct <= -15))
      )
        verdict = "accepted_efficiency_gain";
      else verdict = "inconclusive_extend_to_5";
    }

    return {
      model: g.model,
      taskId: g.taskId,
      baseline: g.baseline,
      candidate: g.candidate,
      pairs: n,
      counterbalanced: orders.has("AB") && orders.has("BA"),
      basePasses,
      candPasses,
      bothPass,
      baseOnly,
      candOnly,
      scoreDelta: avgScoreDelta,
      freshDeltaPct: avgFreshDeltaPct,
      cacheWriteDeltaPct: avgWriteDeltaPct,
      latencyDeltaPct: avgMsDeltaPct,
      verdict,
    };
  });

  return {
    totalRecords: records.length,
    evaluatorErrors: records.filter((r) => !!r.evaluatorError).length,
    modelErrors: records.filter((r) => !r.evaluatorError && !!r.modelError)
      .length,
    taskRows,
    comparisons,
  };
}

export function formatReport(summary) {
  const lines = [
    `# Quality Lab Report (${summary.totalRecords} jobs · model errors: ${summary.modelErrors} · evaluator errors: ${summary.evaluatorErrors})`,
    "",
    "## Individual Task Rows",
    "| Model | Task | Config | n | Pass | Score | Fresh | CacheRd | CacheWr | Out | Calls | Mean ms | Warm ms | Cold ms | Q/1kFresh |",
    "|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
  ];
  const cell = (v) => (v == null ? "—" : String(v));
  for (const r of summary.taskRows) {
    lines.push(
      `| ${r.model} | ${r.taskId} | ${r.config} | ${r.n} | ${r.passes}/${r.n} | ${cell(r.meanScore)} | ${cell(r.fresh)} | ${cell(r.cacheRead)} | ${cell(r.cacheWrite)} | ${cell(r.output)} | ${cell(r.internalCalls)} | ${cell(r.meanMs)} | ${cell(r.warmMs)} | ${cell(r.coldMs)} | ${cell(r.qualityPer1kFresh)} |`,
    );
  }
  if (summary.comparisons.length) {
    lines.push(
      "",
      "## Paired Comparisons (AB/BA Counterbalanced)",
      "| Model | Task | Pair | n | AB/BA | Pass (base→cand) | ΔScore | ΔFresh% | ΔCacheWr% | ΔLatency% | Verdict |",
      "|---|---|---|---:|:---:|---|---:|---:|---:|---:|---|",
    );
    for (const c of summary.comparisons) {
      lines.push(
        `| ${c.model} | ${c.taskId} | ${c.baseline}→${c.candidate} | ${c.pairs} | ${c.counterbalanced ? "yes" : "no"} | ${c.basePasses}/${c.pairs}→${c.candPasses}/${c.pairs} | ${cell(c.scoreDelta)} | ${cell(c.freshDeltaPct)} | ${cell(c.cacheWriteDeltaPct)} | ${cell(c.latencyDeltaPct)} | ${c.verdict} |`,
      );
    }
  }
  return lines.join("\n");
}

if (import.meta.url === `file://${resolve(process.argv[1] || "")}`) {
  const target = process.argv[2];
  if (!target) {
    console.error("Usage: node lab/report.mjs <results.jsonl> [--json]");
    process.exit(2);
  }
  const summary = summarizeRun(loadRecords(target));
  if (process.argv.includes("--json"))
    console.log(JSON.stringify(summary, null, 2));
  else console.log(formatReport(summary));
}
