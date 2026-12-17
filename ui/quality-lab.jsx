// Inspectable Quality Lab Run Cards UI (Settings -> Quality Lab).
// Supports Open output, Compare, Recheck (offline verifier), Stop after current, and Replay failed.
import { useEffect, useState } from "react";
import {
  RefreshCw,
  FolderOpen,
  GitCompare,
  Check,
  AlertTriangle,
  ExternalLink,
  LoaderCircle,
  Square,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import { api, openLocal } from "./components";

const fmt = (v, suffix = "") =>
  v == null || !Number.isFinite(v) ? "—" : `${v}${suffix}`;
const fmtTok = (v) =>
  v == null || !Number.isFinite(v)
    ? "—"
    : Math.abs(v) >= 10000
      ? `${(v / 1000).toFixed(1)}k`
      : String(Math.round(v));
const shortModel = (m) =>
  typeof m === "string" && m.includes("/")
    ? m.split("/").slice(1).join("/")
    : m || "—";
const fmtMs = (v) =>
  v == null || !Number.isFinite(v)
    ? "—"
    : v >= 1000
      ? `${(v / 1000).toFixed(1)}s`
      : `${Math.round(v)}ms`;
const fmtDelta = (v, suffix = "") =>
  v == null || !Number.isFinite(v) ? "—" : `${v > 0 ? "+" : ""}${v}${suffix}`;

const VERDICT_LABEL = {
  accepted_efficiency_gain: "Accepted gain",
  rejected_quality_regression: "Rejected (regression)",
  inconclusive_extend_to_5: "Inconclusive (extend to 5)",
  insufficient_samples: "Needs n ≥ 3 pairs",
};

export function QualityLabPanel() {
  const [runs, setRuns] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busyKey, setBusyKey] = useState("");
  const [compareOpen, setCompareOpen] = useState({});
  const [jobsOpen, setJobsOpen] = useState({});
  const [rechecks, setRechecks] = useState({});

  async function refresh() {
    setError("");
    try {
      const list = await api("labRuns", { limit: 20 });
      setRuns(Array.isArray(list) ? list : []);
    } catch (e) {
      setError(e.message || "Could not load Quality Lab runs");
      setRuns([]);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  async function runAction(key, payload, successMsg) {
    setBusyKey(key);
    setError("");
    setNotice("");
    try {
      const res = await api("labAction", payload);
      if (payload.action === "recheck") {
        setRechecks((prev) => ({
          ...prev,
          [`${payload.runId}:${payload.jobKey}`]: res,
        }));
      }
      if (successMsg)
        setNotice(
          typeof successMsg === "function" ? successMsg(res) : successMsg,
        );
      await refresh();
    } catch (e) {
      setError(e.message || "Quality Lab action failed");
    } finally {
      setBusyKey("");
    }
  }

  return (
    <div className="qlab">
      <div className="row between">
        <div>
          <div className="sectionLabel">Quality Lab Runs</div>
          <p className="qlabSub">
            Sequential paired experiments with independent verifiers. Subjective
            visual criteria stay unscored; model errors and evaluator errors are
            archived separately.
          </p>
        </div>
        <button className="secondary" disabled={!!busyKey} onClick={refresh}>
          <RefreshCw className={runs === null ? "spin" : ""} /> Refresh
        </button>
      </div>

      {error && <div className="error">{error}</div>}
      {notice && (
        <div className="hint">
          <ShieldCheck /> {notice}
        </div>
      )}

      {runs === null && (
        <div className="qlabEmpty">
          <LoaderCircle className="spin" /> Loading runs…
        </div>
      )}

      {runs && runs.length === 0 && (
        <div className="inset qlabEmpty">
          <p>
            No Quality Lab runs recorded in <code>lab/runs/</code> yet.
          </p>
          <p className="qlabSub">
            Run a counterbalanced baseline via CLI:
            <br />
            <code>
              node lab/runner.mjs --models
              claude-code/haiku,antigravity/gemini-4-hydrogen-low --tasks
              code-repair --pairs 3
            </code>
          </p>
        </div>
      )}

      {runs &&
        runs.map((run) => {
          const showCompare = !!compareOpen[run.runId];
          const showJobs = !!jobsOpen[run.runId];
          const comps = run.summary?.comparisons || [];
          const rows = run.summary?.taskRows || [];
          const evalErrs = run.summary?.evaluatorErrors || 0;
          const modelErrs = run.summary?.modelErrors || 0;

          return (
            <section className="qlabCard" key={run.runId}>
              <div className="qlabHead">
                <div>
                  <div className="qlabTitleRow">
                    <strong>{run.runId}</strong>
                    <span className={`qlabBadge st-${run.status}`}>
                      {run.status}
                    </span>
                    <span className="qlabBadge">{run.split}</span>
                    {run.engineRevision && (
                      <span className="qlabBadge">
                        rev {run.engineRevision}
                      </span>
                    )}
                  </div>
                  <div className="qlabMeta">
                    {run.completedCount}/{run.totalPlanned} jobs ·{" "}
                    {run.models.length} model(s) · {run.tasks.length} task(s)
                    {modelErrs > 0 && (
                      <span className="qlabWarn">
                        {" "}
                        · {modelErrs} model error(s)
                      </span>
                    )}
                    {evalErrs > 0 && (
                      <span className="qlabErr">
                        {" "}
                        · {evalErrs} evaluator error(s)
                      </span>
                    )}
                    {run.stopReason && <span> · {run.stopReason}</span>}
                  </div>
                </div>
                <div className="row wrap qlabActions">
                  <button
                    className="secondary"
                    onClick={() =>
                      openLocal(
                        run.reportPath || run.dir,
                        run.reportPath ? "open" : "reveal",
                      )
                    }
                  >
                    <ExternalLink /> Open output
                  </button>
                  <button
                    className="secondary"
                    onClick={() => openLocal(run.dir, "reveal")}
                    title="Reveal run folder"
                  >
                    <FolderOpen /> Folder
                  </button>
                  <button
                    className={"secondary " + (showCompare ? "active" : "")}
                    disabled={!comps.length}
                    onClick={() =>
                      setCompareOpen((p) => ({
                        ...p,
                        [run.runId]: !p[run.runId],
                      }))
                    }
                  >
                    <GitCompare /> Compare ({comps.length})
                  </button>
                  {run.status === "running" && (
                    <button
                      className="secondary"
                      disabled={busyKey === `stop:${run.runId}`}
                      onClick={() =>
                        runAction(
                          `stop:${run.runId}`,
                          {
                            action: "stop",
                            runId: run.runId,
                            clear: run.stopRequested,
                          },
                          run.stopRequested
                            ? "Cleared stop-after-current flag."
                            : "Will stop cleanly after the current job finishes.",
                        )
                      }
                    >
                      <Square />{" "}
                      {run.stopRequested
                        ? "Resume stop flag"
                        : "Stop after current"}
                    </button>
                  )}
                  {run.failedCount > 0 && (
                    <button
                      className="secondary"
                      disabled={busyKey === `replay:${run.runId}`}
                      onClick={() =>
                        runAction(
                          `replay:${run.runId}`,
                          { action: "replay_failed", runId: run.runId },
                          (r) =>
                            `Started replay for failed jobs (PID ${r.pid || "detached"}). Log: ${r.logPath}`,
                        )
                      }
                    >
                      <RotateCcw /> Replay failed ({run.failedCount})
                    </button>
                  )}
                </div>
              </div>

              {showCompare && comps.length > 0 && (
                <div className="qlabCompare">
                  <div className="sectionLabel">Paired AB/BA Comparison</div>
                  <div className="qlabTableWrap">
                    <table className="qlabTable">
                      <thead>
                        <tr>
                          <th>Model</th>
                          <th>Task</th>
                          <th className="num">n</th>
                          <th>AB/BA</th>
                          <th>Pass</th>
                          <th className="num">ΔScore</th>
                          <th className="num">ΔFresh</th>
                          <th className="num">ΔCacheWr</th>
                          <th className="num">ΔLatency</th>
                          <th>Verdict</th>
                        </tr>
                      </thead>
                      <tbody>
                        {comps.map((c) => (
                          <tr key={`${c.model}:${c.taskId}:${c.candidate}`}>
                            <td title={c.model}>{shortModel(c.model)}</td>
                            <td>{c.taskId}</td>
                            <td className="num">{c.pairs}</td>
                            <td>{c.counterbalanced ? "yes" : "no"}</td>
                            <td>
                              {c.basePasses}/{c.pairs} → {c.candPasses}/
                              {c.pairs}
                            </td>
                            <td className="num">{fmtDelta(c.scoreDelta)}</td>
                            <td className="num">
                              {fmtDelta(c.freshDeltaPct, "%")}
                            </td>
                            <td className="num">
                              {fmtDelta(c.cacheWriteDeltaPct, "%")}
                            </td>
                            <td className="num">
                              {fmtDelta(c.latencyDeltaPct, "%")}
                            </td>
                            <td>
                              <span className={`qlabBadge vd-${c.verdict}`}>
                                {VERDICT_LABEL[c.verdict] || c.verdict}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {rows.length > 0 && (
                <div className="qlabTableWrap">
                  <table className="qlabTable">
                    <thead>
                      <tr>
                        <th>Model</th>
                        <th>Task</th>
                        <th>Config</th>
                        <th className="num">n</th>
                        <th>Pass</th>
                        <th className="num">Score</th>
                        <th className="num">Fresh</th>
                        <th className="num">CacheRd</th>
                        <th className="num">CacheWr</th>
                        <th className="num">Out</th>
                        <th className="num">Calls</th>
                        <th className="num">Latency</th>
                        <th className="num">Q/1k</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={`${r.model}:${r.taskId}:${r.config}`}>
                          <td title={r.model}>{shortModel(r.model)}</td>
                          <td>{r.taskId}</td>
                          <td>{r.config}</td>
                          <td className="num">{r.n}</td>
                          <td>
                            {r.passes}/{r.n}
                          </td>
                          <td className="num">{fmt(r.meanScore)}</td>
                          <td className="num" title={fmt(r.fresh)}>
                            {fmtTok(r.fresh)}
                          </td>
                          <td className="num" title={fmt(r.cacheRead)}>
                            {fmtTok(r.cacheRead)}
                          </td>
                          <td className="num" title={fmt(r.cacheWrite)}>
                            {fmtTok(r.cacheWrite)}
                          </td>
                          <td className="num" title={fmt(r.output)}>
                            {fmtTok(r.output)}
                          </td>
                          <td className="num">{fmt(r.internalCalls)}</td>
                          <td
                            className="num"
                            title={`warm ${fmtMs(r.warmMs)} · cold ${fmtMs(r.coldMs)} · mean ${fmtMs(r.meanMs)}`}
                          >
                            {r.warmMs != null && r.coldMs != null
                              ? `${fmtMs(r.warmMs)} / ${fmtMs(r.coldMs)}`
                              : fmtMs(r.meanMs ?? r.coldMs ?? r.warmMs)}
                          </td>
                          <td className="num">{fmt(r.qualityPer1kFresh)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="qlabFooter">
                <button
                  className="secondary"
                  onClick={() =>
                    setJobsOpen((p) => ({ ...p, [run.runId]: !p[run.runId] }))
                  }
                >
                  {showJobs ? "Hide" : "Inspect"} individual jobs & Recheck (
                  {run.jobs.length})
                </button>
              </div>

              {showJobs && (
                <div className="qlabJobs">
                  {run.jobs.map((j) => {
                    const rk = `${run.runId}:${j.jobKey}`;
                    const rc = rechecks[rk];
                    return (
                      <div
                        className="qlabJobRow"
                        key={`${j.jobKey}:${j.attempt}`}
                      >
                        <div className="qlabJobInfo">
                          <div className="qlabTitleRow">
                            {j.pass ? (
                              <Check className="qlabOk" />
                            ) : (
                              <AlertTriangle className="qlabErr" />
                            )}
                            <code>{j.jobKey}</code>
                            <span>score {j.score}/100</span>
                            <span>{j.pairOrder}</span>
                            <span>{j.warmState || "cold"}</span>
                            <span>{fmtMs(j.durationMs)}</span>
                          </div>
                          {j.modelError && (
                            <div className="qlabWarn">
                              Model error: {j.modelError}
                            </div>
                          )}
                          {j.evaluatorError && (
                            <div className="qlabErr">
                              Evaluator error: {j.evaluatorError}
                            </div>
                          )}
                          {j.criticalReason && !j.modelError && (
                            <div className="qlabErr">
                              Critical gate: {j.criticalReason}
                            </div>
                          )}
                          {j.unscored?.length > 0 && (
                            <div className="qlabMeta">
                              Unscored subjective criteria:{" "}
                              {j.unscored.map((u) => u.criterion).join(", ")}
                            </div>
                          )}
                          {rc && (
                            <div className="qlabRecheck">
                              Recheck: {rc.pass ? "PASS" : "FAIL"} ({rc.score}
                              /100, original {rc.originalScore}/100)
                              {rc.criticalReason
                                ? ` · ${rc.criticalReason}`
                                : ""}
                            </div>
                          )}
                        </div>
                        <div className="row wrap">
                          {j.artifactDir && (
                            <button
                              className="secondary"
                              onClick={() => openLocal(j.artifactDir, "reveal")}
                            >
                              <FolderOpen /> Artifacts
                            </button>
                          )}
                          <button
                            className="secondary"
                            disabled={
                              busyKey === `recheck:${rk}` || !j.artifactDir
                            }
                            onClick={() =>
                              runAction(
                                `recheck:${rk}`,
                                {
                                  action: "recheck",
                                  runId: run.runId,
                                  jobKey: j.jobKey,
                                },
                                (res) =>
                                  `Rechecked ${j.jobKey}: ${res.pass ? "PASS" : "FAIL"} (${res.score}/100, 0 model tokens).`,
                              )
                            }
                          >
                            <ShieldCheck /> Recheck
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
    </div>
  );
}
