import { useState } from "react";
import {
  Gauge,
  Zap,
  Cpu,
  Copy,
  Check,
  RefreshCw,
  Brain,
  Activity,
  Play,
} from "lucide-react";
import { Dialog, Toggle, api, number, pretty } from "./components";
import { percentLabel } from "./usage.mjs";

export function ContextRing({
  percent,
  estimated = false,
  size = 18,
  stroke = 2.4,
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
  const offset = percent == null ? c : c - (clamped / 100) * c;
  const tone = clamped >= 88 ? "hot" : clamped >= 70 ? "warn" : "ok";
  return (
    <svg
      className={`ctxRing ${tone}${estimated ? " est" : ""}`}
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden="true"
    >
      <circle
        className="ctxTrack"
        cx={size / 2}
        cy={size / 2}
        r={r}
        strokeWidth={stroke}
      />
      <circle
        className="ctxFill"
        cx={size / 2}
        cy={size / 2}
        r={r}
        strokeWidth={stroke}
        strokeDasharray={c}
        strokeDashoffset={offset}
        strokeLinecap="round"
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  );
}

export function latestSpeedFrom(activeJob, rows = []) {
  if (activeJob?.speed?.tps != null) return activeJob.speed;
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r.role !== "assistant") continue;
    if (r.inference?.speed?.tps != null)
      return { ...r.inference.speed, live: false };
    const out = r.meter?.output;
    const ms = r.inference?.ms;
    if (out > 0 && ms >= 80) {
      return {
        live: false,
        tps: Number((out / (ms / 1000)).toFixed(1)),
        ttftMs: null,
        genMs: ms,
        totalMs: ms,
        outputTokens: out,
        estimated: false,
        model: r.model,
        provider: r.provider,
        level: r.inference?.level,
      };
    }
  }
  return null;
}

export function ModelTunerDialog({
  model,
  speed,
  recentSpeeds = [],
  usage,
  totals,
  rows = [],
  level,
  setLevel,
  prefs,
  changePrefs,
  info,
  busy,
  canCompact,
  onCompact,
  onBenchmark,
  toastMsg,
  close,
}) {
  const [copied, setCopied] = useState(false);
  const [powerBusy, setPowerBusy] = useState("");
  const traceRows = rows
    .filter((r) => r.role === "assistant" && r.inference)
    .slice(-12)
    .reverse();
  const isSwiftLocal =
    info?.wsl &&
    model?.key &&
    [
      "swift/muse-glimmer",
      "swift/muse-glimmer-team",
      "swift/qwen4-team",
      "swift/swift-local",
      "swift/qwen4-local",
      "swift/qwen4-gufo",
    ].includes(model.key);

  const avgTps = recentSpeeds.length
    ? (
        recentSpeeds.reduce((s, x) => s + (x.tps || 0), 0) / recentSpeeds.length
      ).toFixed(1)
    : null;
  const ctxPct =
    usage?.percent != null ? Math.max(0, Math.min(100, usage.percent)) : null;
  const cacheDen = totals.input + totals.hit + totals.write;
  const cachePct =
    cacheDen > 0 ? Math.round((totals.hit / cacheDen) * 100) : null;

  const copyTelemetry = async () => {
    const payload = {
      model: model?.key,
      provider: model?.provider,
      window: model?.window,
      maxTokens: model?.maxTokens,
      level,
      lean: prefs.lean !== false,
      speed,
      avgTps: avgTps ? Number(avgTps) : null,
      usage,
      totals,
      trace: traceRows.map((r) => r.inference),
    };
    try {
      await api("copy", { text: JSON.stringify(payload, null, 2) });
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch (e) {
      toastMsg?.(e.message);
    }
  };

  const localAction = async (action) => {
    setPowerBusy(action);
    try {
      toastMsg?.(await api("localPower", { key: model.key, action }));
    } catch (e) {
      toastMsg?.(e.message);
    } finally {
      setPowerBusy("");
    }
  };

  return (
    <Dialog title="Model telemetry & tuner" close={close} wide>
      <div className="tuner">
        <div className="tunerHead">
          <div className="tunerHero">
            <ContextRing
              percent={ctxPct}
              estimated={!!usage?.estimated}
              size={56}
              stroke={4.5}
            />
            <div>
              <strong>{pretty(model) || "No model selected"}</strong>
              <small>
                {model?.key || "—"} ·{" "}
                {model?.window ? `${number(model.window)} ctx` : "unknown ctx"}
                {model?.maxTokens
                  ? ` · ${number(model.maxTokens)} max out`
                  : ""}
                {model?.local
                  ? " · local GPU"
                  : model?.cli
                    ? " · subscription CLI"
                    : " · API"}
              </small>
            </div>
          </div>
          <div className="tunerHeadActions">
            <button type="button" className="secondary" onClick={copyTelemetry}>
              {copied ? <Check size={13} /> : <Copy size={13} />}{" "}
              {copied ? "Copied" : "Copy JSON"}
            </button>
            {onBenchmark && (
              <button
                type="button"
                className="primary"
                disabled={busy || !model}
                title="Send a short deterministic speed benchmark turn to this model"
                onClick={() => {
                  close();
                  onBenchmark();
                }}
              >
                <Play size={13} /> Benchmark
              </button>
            )}
          </div>
        </div>

        <div className="tunerGrid">
          <div className="tunerStat">
            <span className="label">
              <Gauge size={12} /> Decode speed
            </span>
            <strong className={speed?.live ? "live" : ""}>
              {speed?.tps != null
                ? `${speed.estimated ? "~" : ""}${speed.tps.toFixed(1)}`
                : "—"}
              <small> tok/s</small>
            </strong>
            <small>
              {avgTps
                ? `session avg ${avgTps} tok/s`
                : speed?.live
                  ? "streaming…"
                  : "run a turn to measure"}
            </small>
          </div>
          <div className="tunerStat">
            <span className="label">
              <Zap size={12} /> TTFT
            </span>
            <strong>
              {speed?.ttftMs != null ? `${speed.ttftMs}` : "—"}
              <small>{speed?.ttftMs != null ? " ms" : ""}</small>
            </strong>
            <small>
              {speed?.totalMs
                ? `total ${(speed.totalMs / 1000).toFixed(2)}s`
                : "first token latency"}
            </small>
          </div>
          <div className="tunerStat">
            <span className="label">
              <Activity size={12} /> Context used
            </span>
            <strong>
              {ctxPct != null
                ? `${usage?.estimated ? "~" : ""}${percentLabel(ctxPct)}`
                : "—"}
            </strong>
            <small>
              {usage?.tokens != null
                ? `${number(usage.tokens)} / ${number(usage.contextWindow)}`
                : "unmeasured"}
            </small>
          </div>
          <div className="tunerStat">
            <span className="label">
              <Cpu size={12} /> Prompt cache
            </span>
            <strong>{cachePct != null ? `${cachePct}%` : "—"}</strong>
            <small>
              {number(totals.hit)} read · {number(totals.output)} out
            </small>
          </div>
        </div>

        <div className="tunerControls">
          <div className="tunerRow">
            <span className="label">
              <Brain size={13} /> Reasoning effort
            </span>
            <div className="tunerPills">
              {(model?.reasoning ? ["auto", ...model.levels] : ["off"]).map(
                (lv) => (
                  <button
                    key={lv}
                    type="button"
                    className={level === lv ? "active" : ""}
                    disabled={busy}
                    onClick={() => setLevel(lv)}
                  >
                    {lv}
                  </button>
                ),
              )}
            </div>
          </div>
          <div className="stat">
            <span>
              Economy mode (lean prompts & archive)
              <small>
                Keeps context tidy on long runs. Large 1M windows still hold
                320K before compacting.
              </small>
            </span>
            <Toggle
              label="Economy mode"
              value={prefs.lean !== false}
              onChange={(lean) => changePrefs({ lean })}
            />
          </div>
          <div className="tunerRow">
            {canCompact && (
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => {
                  close();
                  onCompact();
                }}
              >
                <RefreshCw size={13} /> Compact now
              </button>
            )}
            {isSwiftLocal &&
              ["load", "unload"].map((action) => (
                <button
                  key={action}
                  type="button"
                  className="secondary capitalize"
                  disabled={busy || !!powerBusy}
                  onClick={() => localAction(action)}
                >
                  {powerBusy === action
                    ? `${action}ing…`
                    : `${action} GPU model`}
                </button>
              ))}
          </div>
        </div>

        {traceRows.length > 0 && (
          <div className="tunerTrace">
            <div className="sectionLabel">Recent inference steps</div>
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Effort</th>
                  <th>Reason</th>
                  <th>tok/s</th>
                  <th>TTFT</th>
                  <th>Time</th>
                  <th>Stop</th>
                </tr>
              </thead>
              <tbody>
                {traceRows.map((r, i) => {
                  const inf = r.inference;
                  const sp = inf.speed;
                  return (
                    <tr key={r.id || i}>
                      <td>{inf.step ?? "—"}</td>
                      <td>{inf.level ?? "—"}</td>
                      <td className="ellipsis">{inf.reason ?? "—"}</td>
                      <td>
                        {sp?.tps != null
                          ? `${sp.estimated ? "~" : ""}${sp.tps.toFixed(1)}`
                          : "—"}
                      </td>
                      <td>{sp?.ttftMs != null ? `${sp.ttftMs}ms` : "—"}</td>
                      <td>
                        {inf.ms != null
                          ? `${(inf.ms / 1000).toFixed(2)}s`
                          : "—"}
                      </td>
                      <td>{inf.stop ?? "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Dialog>
  );
}
