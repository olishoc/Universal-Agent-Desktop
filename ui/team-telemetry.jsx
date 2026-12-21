import { useEffect, useMemo, useState } from "react";
import {
  Users,
  RefreshCw,
  FolderOpen,
  AlertTriangle,
  MessageSquare,
  CheckCircle2,
  XCircle,
  ArrowRightLeft,
  ExternalLink,
  Send,
  CornerDownRight,
  Activity,
} from "lucide-react";
import { api, openLocal, baseName } from "./components";

const COUNCIL_ROLES = new Set(["advisor", "king", "supervisor", "synthesizer"]);
const DIRECT_ROLES = [
  ["captain", "Captain"],
  ["advisor", "Advisor"],
  ["king", "King"],
  ["research", "Research"],
  ["worker", "Worker"],
];
const fmtTime = (ms) => {
  if (!ms) return "";
  try {
    return new Date(ms).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "";
  }
};
const shortModel = (m) => (m ? String(m).split("/").pop() : "—");
const badgeFor = (r) => {
  const txt = String(r.report || r.message || "");
  const kv = txt.match(/\bVERDICT\s*:\s*(ON_COURSE|ADJUST|RESET)\b/i);
  if (kv)
    return {
      label: kv[1].toUpperCase(),
      tone:
        kv[1].toUpperCase() === "ON_COURSE"
          ? "ok"
          : kv[1].toUpperCase() === "ADJUST"
            ? "warn"
            : "bad",
    };
  const av = txt.slice(0, 80).match(/\b(PASS|WARN|FAIL)\b/i);
  if (av && r.role === "auditor")
    return {
      label: av[1].toUpperCase(),
      tone:
        av[1].toUpperCase() === "PASS"
          ? "ok"
          : av[1].toUpperCase() === "WARN"
            ? "warn"
            : "bad",
    };
  return null;
};

function Elapsed({ start }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, (now - (start || now)) / 1000);
  return <span className="ttElapsed">{s.toFixed(0)}s</span>;
}

// Sends a message to one crew member while everything else keeps running.
function useTalk({ initialRole, runId, sessionId, crew, model, cwd }) {
  const [talkRole, setTalkRole] = useState(initialRole);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState("");
  async function sendIntervention(e, overrideRole, overrideMsg) {
    e?.preventDefault?.();
    const role = overrideRole || talkRole;
    const msg = String(overrideMsg ?? draft).trim();
    if (!msg || sending) return;
    setSending(true);
    setNotice("");
    try {
      if (role === "captain") {
        const res = await api("teamSteer", {
          runId,
          id: sessionId,
          role: "captain",
          message: msg,
        });
        setNotice(
          res?.status === "delivered"
            ? "Steered Captain live (sims kept running)"
            : "Queued directive for Captain",
        );
      } else {
        const targetModel =
          crew?.[role] || crew?.advisor || crew?.king || model?.key;
        const res = await api("teamAsk", {
          runId,
          id: sessionId,
          role,
          model: targetModel,
          message: msg,
          cwd,
        });
        setNotice(
          res?.ok
            ? `${role} replied live (nothing stopped)`
            : `${role} failed: ${res?.entry?.message || ""}`,
        );
      }
      if (overrideMsg === undefined) setDraft("");
    } catch (err) {
      setNotice(err.message || String(err));
    } finally {
      setSending(false);
    }
  }

  return {
    talkRole,
    setTalkRole,
    draft,
    setDraft,
    sending,
    notice,
    setNotice,
    sendIntervention,
  };
}
function TalkForm({
  talkRole,
  setTalkRole,
  draft,
  setDraft,
  sending,
  notice,
  sendIntervention,
}) {
  return (
    <form className="ttTalk" onSubmit={sendIntervention}>
      <div className="ttTalkRoles">
        {DIRECT_ROLES.map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={talkRole === id}
            onClick={() => setTalkRole(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="ttTalkRow">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={
            talkRole === "captain"
              ? "Steer Captain live (sims & workers keep running)…"
              : `Talk to ${talkRole} directly without stopping anything…`
          }
        />
        <button
          type="submit"
          className="primary ttSendBtn"
          disabled={!draft.trim() || sending}
          title="Send without stopping active work"
        >
          <Send size={12} />
        </button>
      </div>
      {notice && <small className="ttNotice">{notice}</small>}
    </form>
  );
}
export function TeamTelemetry({
  reports = [],
  swaps = [],
  interventions = [],
  liveAgents = [],
  reviews = {},
  crew = {},
  model,
  orchestration,
  busy,
  cwd,
  sessionId,
  runId,
  activeSims = [],
  openTeam,
  compact = false,
  initialRole = "advisor",
}) {
  const [filter, setFilter] = useState("all");
  const [chronOrder, setChronOrder] = useState("desc");
  const talk = useTalk({ initialRole, runId, sessionId, crew, model, cwd });
  const { talkRole, setTalkRole, setNotice, sendIntervention } = talk;

  const popOut = (role) => {
    api("openPopout", {
      role,
      sessionId,
      runId,
      cwd,
      title: cwd ? baseName(cwd) : "",
    }).catch((e) => setNotice(e.message || String(e)));
  };

  const events = useMemo(() => {
    const out = [];
    for (let i = 0; i < reports.length; i++) {
      const r = reports[i];
      out.push({
        kind: COUNCIL_ROLES.has(r.role) ? "council" : "worker",
        key: `r-${i}-${r.id || r.role}-${r.at || 0}`,
        at: r.at || 0,
        order: i,
        r,
      });
    }
    for (let i = 0; i < interventions.length; i++) {
      const iv = interventions[i];
      out.push({
        kind: "direct",
        key: `iv-${iv.id || i}`,
        at: iv.at || 0,
        order: reports.length + i,
        iv,
      });
    }
    for (let i = 0; i < swaps.length; i++) {
      const s = swaps[i];
      out.push({
        kind: "swap",
        key: `s-${i}-${s.role}-${s.at || 0}`,
        at: s.at || 0,
        order: reports.length + interventions.length + i,
        s,
      });
    }
    out.sort((a, b) => a.at - b.at || a.order - b.order);
    return chronOrder === "desc" ? out.reverse() : out;
  }, [reports, swaps, interventions, chronOrder]);

  const filtered = useMemo(() => {
    if (filter === "all") return events;
    if (filter === "council")
      return events.filter((e) => e.kind === "council" || e.kind === "direct");
    if (filter === "workers") return events.filter((e) => e.kind === "worker");
    if (filter === "direct") return events.filter((e) => e.kind === "direct");
    if (filter === "swaps") return events.filter((e) => e.kind === "swap");
    if (filter === "issues")
      return events.filter(
        (e) =>
          e.kind !== "swap" &&
          (e.kind === "direct"
            ? e.iv.status === "failed"
            : !e.r.ok || e.r.slop?.length),
      );
    return events;
  }, [events, filter]);

  const stats = useMemo(() => {
    let ok = 0,
      tokens = 0,
      cached = 0,
      slop = 0;
    for (const r of reports) {
      if (r.ok) ok++;
      if (r.slop?.length) slop++;
      const m = r.metrics || {};
      tokens += (m.input || 0) + (m.output || 0);
      cached += m.cacheRead || 0;
    }
    const simActive = activeSims.filter(
      (s) =>
        s && !s.harvested && s.state !== "finished" && s.state !== "queued",
    ).length;
    const simQueued = activeSims.filter((s) => s?.state === "queued").length;
    return {
      ok,
      total: reports.length,
      tokens,
      cached,
      slop,
      simActive,
      simQueued,
    };
  }, [reports, activeSims]);

  const inFlight = useMemo(() => {
    if (liveAgents.length) return liveAgents;
    return Object.entries(reviews || {})
      .filter(([, st]) => st === "running")
      .map(([name]) => ({
        name,
        role: name.split("·")[0].trim(),
        status: "running",
      }));
  }, [liveAgents, reviews]);

  return (
    <div className={`ttDeck ${compact ? "ttCompact" : ""}`}>
      {!compact && (
        <div className="ttHeader">
          <div>
            <strong className="ttTitle">
              Ship · {orchestration ? "Auto" : "Off"}
            </strong>
            <small className="ttSub">
              {cwd ? (
                <button
                  type="button"
                  className="ttPath"
                  title={"Open " + cwd}
                  onClick={() => openLocal(cwd)}
                >
                  <FolderOpen size={11} /> {baseName(cwd)}
                </button>
              ) : (
                "No folder"
              )}
              {sessionId ? ` · #${String(sessionId).slice(0, 8)}` : ""}
            </small>
          </div>
          <div className="ttHeaderBtns">
            <button
              type="button"
              className="secondary ttSwapBtn"
              title="Pop out Team telemetry onto another screen"
              onClick={() => popOut("team")}
            >
              <ExternalLink size={12} /> Pop out
            </button>
            <button
              type="button"
              className="secondary ttSwapBtn"
              disabled={!model}
              onClick={openTeam}
            >
              {busy ? <RefreshCw size={12} /> : <Users size={12} />}{" "}
              {busy ? "Swap live" : "Configure"}
            </button>
          </div>
        </div>
      )}

      <div className="ttKpis">
        <div>
          <b>
            {stats.ok}/{stats.total}
          </b>
          <small>runs ok</small>
        </div>
        <div>
          <b>
            {stats.simActive}/4{stats.simQueued ? `+${stats.simQueued}q` : ""}
          </b>
          <small>sim slots</small>
        </div>
        <div>
          <b>{stats.tokens ? `${(stats.tokens / 1000).toFixed(1)}k` : "—"}</b>
          <small>tokens</small>
        </div>
        <div>
          <b>{stats.cached ? `${(stats.cached / 1000).toFixed(1)}k` : "—"}</b>
          <small>cached</small>
        </div>
        <div className={stats.slop ? "warn" : ""}>
          <b>{stats.slop}</b>
          <small>slop</small>
        </div>
      </div>

      <div className="ttRoutes">
        {[
          ["captain", "Lead", model?.key],
          ["advisor", "Adv", crew.advisor],
          ["king", "King", crew.king || crew.advisor],
          ["worker", "Work", crew.worker],
          ["research", "Res", crew.research],
        ].map(([role, label, key]) => (
          <button
            key={role}
            type="button"
            className={`ttRouteChip ${talkRole === role ? "active" : ""}`}
            title={`Click to talk to ${label} · double-click to pop out window`}
            onClick={() => setTalkRole(role)}
            onDoubleClick={() => popOut(role)}
          >
            <em>{label}</em>
            {shortModel(key)}
          </button>
        ))}
      </div>

      {!compact && (
        <div className="ttPopRow">
          <span>Windows:</span>
          {[
            ["captain", "Captain"],
            ["advisor", "Advisor"],
            ["king", "King"],
            ["worker", "Workers"],
            ["research", "Research"],
          ].map(([r, l]) => (
            <button
              key={r}
              type="button"
              onClick={() => popOut(r)}
              title={`Open ${l} in a separate window`}
            >
              <ExternalLink size={10} /> {l}
            </button>
          ))}
        </div>
      )}

      {inFlight.length > 0 && (
        <div className="ttLiveCard">
          <div className="ttLiveHead">
            <Activity size={11} /> Live right now ({inFlight.length})
          </div>
          {inFlight.map((a) => (
            <div key={a.name} className="ttLiveRow">
              <span className="ttPulse">●</span>
              <b>{a.role || a.name}</b>
              <span className="ttModel">{shortModel(a.target)}</span>
              {a.startedAt && <Elapsed start={a.startedAt} />}
              {a.task && <small className="ellipsis">{a.task}</small>}
            </div>
          ))}
        </div>
      )}

      {activeSims.length > 0 && (
        <div className="ttSims">
          {activeSims.slice(0, 6).map((s, i) => (
            <div
              key={s.marker || i}
              className={`ttSim ${s.state || "running"}`}
            >
              <span className="ttSimDot" />
              <b className="ellipsis">{s.label || `Slot ${i + 1}`}</b>
              <small>{s.state || "running"}</small>
            </div>
          ))}
        </div>
      )}

      <TalkForm {...talk} />

      <div className="ttFilters">
        {[
          ["all", "All"],
          ["council", "Council"],
          ["workers", "Workers"],
          ["direct", "Direct"],
          ["swaps", "Swaps"],
          ["issues", "Issues"],
        ].map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={filter === id}
            onClick={() => setFilter(id)}
          >
            {label}
          </button>
        ))}
        <button
          type="button"
          className="ttOrder"
          title="Toggle chronological order"
          onClick={() => setChronOrder((o) => (o === "desc" ? "asc" : "desc"))}
        >
          {chronOrder === "desc" ? "Newest ↓" : "Oldest ↑"}
        </button>
      </div>

      <div className="ttStream">
        {!filtered.length && (
          <div className="ttEmpty">
            <MessageSquare size={18} />
            <p>
              {events.length
                ? "No entries match this filter."
                : "Council talks, live interventions, subagent runs, file paths and hot-swaps appear here chronologically."}
            </p>
          </div>
        )}
        {filtered.map((item) => {
          if (item.kind === "swap") {
            const s = item.s;
            return (
              <article key={item.key} className="ttItem ttSwap">
                <div className="ttMeta">
                  <ArrowRightLeft size={12} />
                  <b>hot-swap · {s.role}</b>
                  <span className="ttTime">{fmtTime(item.at)}</span>
                </div>
                <div className="ttSwapText">
                  <code>
                    {Array.isArray(s.from)
                      ? s.from.map(shortModel).join(",")
                      : shortModel(s.from)}
                  </code>
                  {" → "}
                  <code>
                    {Array.isArray(s.to)
                      ? s.to.map(shortModel).join(",")
                      : shortModel(s.to)}
                  </code>
                  <small>sims kept running</small>
                </div>
              </article>
            );
          }
          if (item.kind === "direct") {
            const iv = item.iv;
            const badge = badgeFor(iv);
            return (
              <article
                key={item.key}
                className={`ttItem ttDirect ${iv.direction === "from_agent" ? "ttCouncil" : ""} ${iv.status === "failed" ? "ttFail" : ""}`}
              >
                <div className="ttMeta">
                  <MessageSquare size={12} className="ttOk" />
                  <b>
                    {iv.direction === "from_agent"
                      ? `${iv.role} → you`
                      : `you → ${iv.role}`}
                  </b>
                  {iv.target && (
                    <span className="ttModel">{shortModel(iv.target)}</span>
                  )}
                  {badge && (
                    <span className={`ttBadge ${badge.tone}`}>
                      {badge.label}
                    </span>
                  )}
                  {iv.status && (
                    <span className="ttTime">
                      {iv.status} · {fmtTime(item.at)}
                    </span>
                  )}
                </div>
                <p className="ttBody">{iv.message}</p>
                {iv.direction === "from_agent" &&
                  iv.role !== "captain" &&
                  iv.ok && (
                    <button
                      type="button"
                      className="ttForward"
                      onClick={(e) =>
                        sendIntervention(
                          e,
                          "captain",
                          `From ${iv.role} (${shortModel(iv.target)}): ${iv.message.slice(0, 600)}`,
                        )
                      }
                    >
                      <CornerDownRight size={11} /> Forward to Captain
                    </button>
                  )}
              </article>
            );
          }
          const r = item.r;
          const badge = badgeFor(r);
          const isCouncil = item.kind === "council";
          const m = r.metrics || {};
          const workCwd = r.cwd || cwd;
          return (
            <article
              key={item.key}
              className={`ttItem ${isCouncil ? "ttCouncil" : "ttWorker"} ${!r.ok ? "ttFail" : ""}`}
            >
              <div className="ttMeta">
                {r.ok ? (
                  <CheckCircle2 size={12} className="ttOk" />
                ) : (
                  <XCircle size={12} className="ttBad" />
                )}
                <b>{r.role}</b>
                <span className="ttModel">{shortModel(r.target)}</span>
                {badge && (
                  <span className={`ttBadge ${badge.tone}`}>{badge.label}</span>
                )}
                <span className="ttTime">{fmtTime(item.at)}</span>
              </div>
              <div className="ttStatsLine">
                <span>{((r.ms || 0) / 1000).toFixed(1)}s</span>
                {m.output != null && (
                  <span>
                    {m.input ?? 0} in / {m.output} out
                    {m.cacheRead ? ` / ${m.cacheRead} cached` : ""}
                  </span>
                )}
                {r.slop?.length > 0 && (
                  <span className="ttSlop" title="Quality/efficiency flags">
                    <AlertTriangle size={11} /> {r.slop.join(", ")}
                  </span>
                )}
              </div>
              <details open={isCouncil}>
                <summary>
                  {String(r.report || "")
                    .split("\n")[0]
                    .slice(0, 96) || (r.ok ? "Report" : "Failed")}
                </summary>
                <p className="ttBody">{r.report}</p>
              </details>
              {isCouncil && r.ok && (
                <button
                  type="button"
                  className="ttForward"
                  onClick={(e) =>
                    sendIntervention(
                      e,
                      "captain",
                      `From ${r.role} (${shortModel(r.target)}): ${String(r.report || "").slice(0, 600)}`,
                    )
                  }
                >
                  <CornerDownRight size={11} /> Forward to Captain
                </button>
              )}
              {Array.isArray(r.files) && r.files.length > 0 && (
                <div className="ttFiles">
                  {r.files.slice(0, 6).map((fp) => {
                    const cleanPath = fp.replace(/:\d+(?:-\d+)?$/, "");
                    const abs = cleanPath.startsWith("/")
                      ? cleanPath
                      : workCwd
                        ? `${workCwd.replace(/\/$/, "")}/${cleanPath}`
                        : cleanPath;
                    return (
                      <button
                        key={fp}
                        type="button"
                        className="ttFileChip"
                        title={`Open ${abs}`}
                        onClick={() => openLocal(abs)}
                      >
                        {fp}
                      </button>
                    );
                  })}
                </div>
              )}
              {(r.sessionId || r.cwd) && (
                <div className="ttFoot">
                  {r.cwd && <span>{baseName(r.cwd)}</span>}
                  {r.sessionId && (
                    <span>#{String(r.sessionId).slice(0, 8)}</span>
                  )}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}
