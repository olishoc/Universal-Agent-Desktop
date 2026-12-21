import { useEffect, useRef, useState } from "react";
import {
  Target,
  Pause,
  Play,
  Square,
  ArrowUpRight,
  MoonStar,
} from "lucide-react";
import { Dialog, Toggle, api, pretty } from "./components";
import {
  checkpoint,
  checkpointSummary,
  parseCheckpoints,
  overlapOutcome,
  verdict,
  plan,
  stopReason,
  LIMIT,
  protocol,
  modelFor,
  describe,
  when,
} from "./supergoal.mjs";
import { nextWakeDelay } from "./hibernate.mjs";

const ACTIVE = new Set(["running", "ready", "sleeping", "limited"]);
const key = (backend) => "supergoals:" + backend;
function load(backend) {
  try {
    return JSON.parse(localStorage.getItem(key(backend)) || "[]");
  } catch {
    return [];
  }
}

// Supergoals live in this window: a ticker wakes each one when its time comes and runs one round.
// runRound(goal, prompt, modelKey) → { snapshot, cancelled, error, busy } from jobs.launch.
function restoreGoals(backend) {
  return load(backend).map((g) =>
    g.state === "running" ? { ...g, state: "ready", wakeAt: Date.now() } : g,
  );
}

// What a finished round changes on its goal: outcome, next state, checkpoints and simulation slots.
function afterRound(g, out, number, model, log) {
  // A rejected launch can still carry the previous round’s snapshot. Never replay its verdict.
  const raw = out?.cancelled
    ? { kind: "stopped" }
    : out?.error
      ? { kind: LIMIT.test(out.error) ? "limit" : "error", note: out.error }
      : verdict(out?.snapshot?.rows?.at(-1));
  const lastBody = out?.snapshot?.rows?.at(-1)?.body;
  const simulation =
    out?.simulation === undefined ? g.simulation : out.simulation;
  const simulations =
    out?.simulations === undefined
      ? out?.error
        ? (g.simulations || []).filter(
            (s) =>
              s &&
              !s.harvested &&
              s.state !== "finished" &&
              s.marker !== g.last?.marker,
          )
        : g.simulations || (simulation ? [simulation] : [])
      : out.simulations;
  const slotStats = out?.slotStats === undefined ? g.slotStats : out.slotStats;
  const parsedCp = parseCheckpoints(lastBody);
  const checkpoints = parsedCp.length ? parsedCp : g.checkpoints || [];
  const progress = checkpoint(g, raw, lastBody);
  const outcome = overlapOutcome(
    progress.outcome,
    simulations.length ? simulations : simulation,
  );
  const next = plan({ ...g, round: number }, outcome, Date.now());
  const id = out?.snapshot?.id || g.id;
  const cpMeta = checkpointSummary(checkpoints);
  const cpTag = cpMeta.total
    ? `${cpMeta.done}/${cpMeta.total} cp`
    : `step ${number}`;
  const fields = {
    ...next,
    trail: progress.trail,
    stalls: progress.stalls,
    simulation,
    simulations,
    slotStats,
    checkpoints,
    id,
    cwd: out?.snapshot?.cwd || g.cwd,
    last: outcome,
    log: log(
      g,
      `${cpTag} · ${model.split("/").pop()} · ${outcome.kind}${outcome.note ? " — " + outcome.note : ""}`,
    ),
  };
  // A successful round on the main model clears the fallback window.
  if (outcome.kind !== "limit" && model === g.model) fields.primaryAt = null;
  return fields;
}
// Controls for one goal, shared by the strip, the composer and the crew dialog.
function goalActions({ live, save, patch, log, round }) {
  return {
    start(config) {
      const goal = {
        key: crypto.randomUUID(),
        // A start time in the future waits like any other pause, with its own note.
        state: config.resumeAt > Date.now() ? "sleeping" : "ready",
        note: config.resumeAt > Date.now() ? "Scheduled start" : "",
        wakeAt: config.resumeAt || Date.now(),
        round: 0,
        created: Date.now(),
        northStar: config.northStar || config.goal,
        log: [],
        ...config,
      };
      save([
        goal,
        ...live.current.filter(
          (g) => !(g.id && g.id === goal.id && !ACTIVE.has(g.state)),
        ),
      ]);
      if (goal.state === "ready") round(goal);
      return goal;
    },
    revise(id, goal) {
      const g = live.current.find((x) => x.key === id);
      if (g && goal.trim() && ["paused", "blocked"].includes(g.state))
        patch(id, {
          goal: goal.trim(),
          last: null,
          stalls: 0,
          trail: [],
          note: "Goal updated",
          log: log(g, "Goal updated"),
        });
    },
    swap(id, changes = {}) {
      const g = live.current.find((x) => x.key === id);
      if (!g) return;
      const fields = {};
      const notes = [];
      if (changes.model && changes.model !== g.model) {
        fields.model = changes.model;
        notes.push(`captain→${changes.model.split("/").pop()}`);
      }
      if (changes.fallback !== undefined && changes.fallback !== g.fallback) {
        fields.fallback = changes.fallback || null;
        notes.push(
          `fallback→${changes.fallback ? changes.fallback.split("/").pop() : "none"}`,
        );
      }
      if (
        changes.supervisor !== undefined &&
        changes.supervisor !== g.supervisor
      ) {
        fields.supervisor = changes.supervisor || undefined;
      }
      if (changes.crew) {
        fields.crew = { ...(g.crew || {}), ...changes.crew };
        notes.push("crew updated");
        api("updateCrew", { id: g.id, patch: changes.crew }).catch(() => {});
      }
      if (!Object.keys(fields).length) return;
      patch(id, {
        ...fields,
        log: log(g, `Hot-swap (sims running): ${notes.join(", ")}`),
      });
    },
    pause(id, stopRun) {
      patch(id, { state: "paused", note: "Paused" });
      stopRun?.();
    },
    resume(id) {
      patch(id, {
        state: "ready",
        wakeAt: Date.now(),
        errors: 0,
        stalls: 0,
        note: "",
      });
      const g = live.current.find((x) => x.key === id);
      if (g) round(g);
    },
    // "Try now": skip a limit or wait and run the next round immediately.
    now(id) {
      patch(id, { wakeAt: Date.now() });
      setTimeout(() => {
        const g = live.current.find((x) => x.key === id);
        if (g && ["ready", "sleeping", "limited"].includes(g.state)) round(g);
      }, 50);
    },
    remove(id, stopRun) {
      const goal = live.current.find((g) => g.key === id);
      const markers = new Set(
        [...(goal?.simulations || []), goal?.simulation]
          .map((s) => s?.marker)
          .concat(goal?.jobLog ? goal.last?.marker : null)
          .filter(Boolean),
      );
      for (const marker of markers)
        api("cancelBackground", { marker }).catch(() => {});
      stopRun?.();
      save(live.current.filter((g) => g.key !== id));
    },
  };
}

export function useSupergoals({ backend, ready, runRound, notify }) {
  const [goals, setGoals] = useState(() => restoreGoals(backend));
  const owner = useRef(backend);
  const live = useRef(goals),
    running = useRef(new Set()),
    runner = useRef(runRound);
  runner.current = runRound;
  live.current = goals;
  const save = (next) => {
    live.current = next;
    setGoals(next);
    localStorage.setItem(key(backend), JSON.stringify(next.slice(0, 20)));
  };
  const patch = (id, fields) =>
    save(live.current.map((g) => (g.key === id ? { ...g, ...fields } : g)));
  const log = (g, text) =>
    [{ at: Date.now(), text }, ...(g.log || [])].slice(0, 60);

  // Watch EVERY active simulation marker (up to 4 staggered slots) plus any manual ready marker.
  // The moment ANY single slot completes, wake the session immediately so it harvests that result,
  // consults advisor/workers, refills that freed slot, and keeps cycling while the others run.
  const markersOf = (g) => {
    const out = [];
    const seen = new Set();
    const simMarkers = [...(g.simulations || []), g.simulation]
      .filter((s) => s?.marker && !s.harvested && s.state !== "finished")
      .map((s) => s.marker);
    for (const m of [...simMarkers, g.last?.marker]) {
      if (m && !seen.has(m)) {
        seen.add(m);
        out.push(m);
      }
    }
    return out;
  };
  // Instant zero-latency push wake from engine.mjs when a background slot completes (bypasses fs.watch lag).
  useEffect(() => {
    if (
      !ready ||
      owner.current !== backend ||
      typeof window === "undefined" ||
      !window.desktop?.listen
    )
      return;
    return window.desktop.listen(({ event, data }) => {
      if (event !== "slotDone" || !data?.marker) return;
      const g = live.current.find(
        (item) =>
          (data.scopeKey && item.id === data.scopeKey) ||
          markersOf(item).includes(data.marker),
      );
      if (!g || g.state !== "sleeping") return;
      const label = data.label || data.log || data.marker;
      const refill = data.refilled
        ? ` · auto-refilled ${data.refilled} (${data.gapMs ?? 0}ms)`
        : "";
      patch(g.key, {
        state: "ready",
        wakeAt: Date.now(),
        log: log(
          g,
          `Slot finished (${label}) ${data.ok ? "OK" : "FAIL"} ${(data.elapsedMs / 1000).toFixed(1)}s${refill}`,
        ),
      });
    });
  }, [backend, ready]);
  const watchSig = goals
    .filter(
      (g) =>
        g.state === "sleeping" &&
        g.cwd &&
        g.wakeAt > Date.now() &&
        markersOf(g).length > 0,
    )
    .map((g) => `${g.key}:${g.wakeAt}:${g.cwd}:${markersOf(g).join(",")}`)
    .join("|");
  useEffect(() => {
    if (!ready || owner.current !== backend || !watchSig) return;
    const watches = live.current.filter(
      (g) =>
        g.state === "sleeping" &&
        g.cwd &&
        g.wakeAt > Date.now() &&
        markersOf(g).length > 0,
    );
    let disposed = false;
    const ids = [];
    for (const g of watches) {
      for (const marker of markersOf(g)) {
        const id = crypto.randomUUID();
        ids.push(id);
        api("watchReady", { id, cwd: g.cwd, marker, until: g.wakeAt })
          .then((found) => {
            const current = live.current.find((item) => item.key === g.key);
            if (
              !found ||
              disposed ||
              current?.state !== "sleeping" ||
              current.wakeAt !== g.wakeAt ||
              !markersOf(current).includes(marker)
            )
              return;
            const finishedSim = (current.simulations || []).find(
              (s) => s?.marker === marker,
            );
            const label = finishedSim?.label || finishedSim?.log || marker;
            patch(g.key, {
              state: "ready",
              wakeAt: Date.now(),
              log: log(
                current,
                `Slot finished (${label}) · harvesting & cycling next`,
              ),
            });
          })
          .catch(() => {});
      }
    }
    return () => {
      disposed = true;
      for (const id of ids)
        api("watchReady", { id, cancel: true }).catch(() => {});
    };
  }, [watchSig, backend, ready]);

  async function round(goal) {
    if (!ready || owner.current !== backend || running.current.has(goal.key))
      return;
    const now = Date.now();
    const reason = stopReason(goal, now);
    if (reason) {
      patch(goal.key, { state: "done", wakeAt: undefined, note: reason });
      notify("Supergoal stopped", reason);
      return;
    }
    running.current.add(goal.key);
    const number = (goal.round || 0) + 1;
    const model = modelFor(goal, now);
    const prompt = goal.oneShot
      ? `Scheduled check (one turn). A timer or file signal is not evidence of success. Verify before reporting. Do not schedule further turns.\n${goal.goal}`
      : protocol(goal, number, goal.last);
    patch(goal.key, {
      state: "running",
      round: number,
      lastModel: model,
      startedAt: now,
    });
    let out;
    try {
      const canLaunch = () =>
        owner.current === backend &&
        live.current.some((g) => g.key === goal.key && g.state === "running");
      out = await runner.current(
        { ...goal, round: number },
        prompt,
        model,
        canLaunch,
      );
    } catch (e) {
      out = { error: e.message };
    } finally {
      running.current.delete(goal.key);
    }
    const g = live.current.find((x) => x.key === goal.key);
    if (!g || owner.current !== backend) return;
    if (g.state !== "running") {
      // Even a cancelled first turn can have acquired a session ID.
      if (!g.id && out?.snapshot?.id) patch(g.key, { id: out.snapshot.id });
      return;
    }
    if (out?.busy) {
      // Four sessions already running: try again shortly without counting a failed round.
      patch(g.key, {
        state: "sleeping",
        round: number - 1,
        wakeAt: Date.now() + 5000,
        note: "Waiting for a free slot",
      });
      return;
    }
    const fields = afterRound(g, out, number, model, log);
    patch(g.key, fields);
    if (fields.state === "done" || fields.state === "blocked")
      notify(
        fields.state === "done" ? "Supergoal finished" : "Supergoal needs you",
        fields.note || g.goal.slice(0, 120),
      );
  }

  const scheduleSig = goals
    .filter((g) => ["ready", "sleeping", "limited"].includes(g.state))
    .map((g) => `${g.key}:${g.state}:${g.wakeAt || 0}`)
    .join("|");
  useEffect(() => {
    if (owner.current !== backend) {
      owner.current = backend;
      live.current = restoreGoals(backend);
      setGoals(live.current);
    }
    if (!ready) return;
    let timer = null,
      disposed = false;
    const arm = () => {
      if (disposed) return;
      clearTimeout(timer);
      timer = null;
      const now = Date.now();
      for (const g of live.current)
        if (
          ["ready", "sleeping", "limited"].includes(g.state) &&
          (g.wakeAt || 0) <= now &&
          !running.current.has(g.key)
        )
          round(g);
      const delay = nextWakeDelay(live.current, Date.now());
      if (delay !== null) timer = setTimeout(arm, Math.max(250, delay));
    };
    arm();
    const wake = () => {
      if (!document.hidden) arm();
    };
    document.addEventListener("visibilitychange", wake);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [backend, ready, scheduleSig]);
  const active = ready && goals.some((g) => ACTIVE.has(g.state));
  const anyRunning =
    ready && goals.some((g) => g.state === "running" || g.state === "ready");
  useEffect(() => {
    // Overnight runs: keep the computer awake, but allow renderer throttling while merely sleeping between rounds.
    api("keepAwake", { on: active, unthrottle: anyRunning }).catch(() => {});
  }, [active, anyRunning]);

  return { goals, ...goalActions({ live, save, patch, log, round }) };
}

export function SupergoalStrip({
  goals,
  actions,
  open,
  stopRun,
  onSwap,
  now,
  session,
  activeKey,
  cwd,
}) {
  const [details, setDetails] = useState(false);
  const [editing, setEditing] = useState(null);
  // Strictly scoped to the current session — never superpose another session's supergoal here.
  const shown = goals.filter(
    (g) =>
      (session && g.id === session) ||
      (activeKey && g.key === activeKey) ||
      (!session && !g.id && cwd && g.cwd === cwd && g.state !== "done"),
  );
  const primary =
    shown.find((g) => g.key === activeKey) ||
    shown.find((g) => g.state !== "done") ||
    shown[0];
  if (!primary) return null;
  const cp = checkpointSummary(primary.checkpoints);
  const activeSims = (
    Array.isArray(primary.simulations)
      ? primary.simulations
      : primary.simulation
        ? [primary.simulation]
        : []
  ).filter((s) => s && !s.harvested && s.state !== "finished");
  const simCount = activeSims.filter((s) => s.state !== "queued").length;
  const queuedCount = activeSims.filter((s) => s.state === "queued").length;
  const utilBadge =
    primary.slotStats?.wallSec > 0 && primary.slotStats?.completed
      ? ` · ${primary.slotStats.utilization}x`
      : "";
  return (
    <div className="supergoals" aria-label="Supergoals">
      {details && (
        <Dialog title="Session supergoal" close={() => setDetails(false)}>
          <div className="goalHistory">
            {shown.map((g) => {
              const gcp = checkpointSummary(g.checkpoints);
              const gsims = Array.isArray(g.simulations)
                ? g.simulations
                : g.simulation
                  ? [g.simulation]
                  : [];
              return (
                <section key={g.key}>
                  <strong>{g.goal}</strong>
                  <p>
                    {describe(g, now)} ·{" "}
                    {gcp.total
                      ? `${gcp.done}/${gcp.total} checkpoints`
                      : `Step ${g.round}`}
                    {g.persistent && !g.maxRounds
                      ? " · ∞ explorer"
                      : ` (limit ${g.maxRounds || 40})`}{" "}
                    · {(g.lastModel || g.model).split("/").pop()}
                  </p>
                  {gcp.total > 0 && (
                    <ul className="cpList">
                      {g.checkpoints.map((c, i) => (
                        <li key={i} className={"cp-" + c.state}>
                          {c.state === "done"
                            ? "[x]"
                            : c.state === "active"
                              ? "[>]"
                              : c.state === "blocked"
                                ? "[!]"
                                : "[ ]"}{" "}
                          {c.text}
                        </li>
                      ))}
                    </ul>
                  )}
                  {gsims.length > 0 && (
                    <p>
                      Sim pool (
                      {
                        gsims.filter(
                          (s) =>
                            !s.harvested &&
                            s.state !== "queued" &&
                            s.state !== "finished",
                        ).length
                      }
                      /4 active,{" "}
                      {gsims.filter((s) => s.state === "queued").length} queued
                      {g.slotStats?.wallSec > 0
                        ? ` · util ${g.slotStats.utilization}x, avg refill gap ${g.slotStats.avgGapMs}ms, ${g.slotStats.completed} done`
                        : ""}
                      ):{" "}
                      {gsims
                        .map(
                          (s) =>
                            `${s.label || s.log}${s.state ? ` [${s.state}]` : ""}`,
                        )
                        .join(", ")}
                    </p>
                  )}
                  <div className="row">
                    {ACTIVE.has(g.state) ? (
                      <button
                        className="secondary"
                        onClick={() => actions.pause(g.key, () => stopRun(g))}
                      >
                        Pause
                      </button>
                    ) : (
                      g.state !== "done" && (
                        <>
                          <button
                            className="secondary"
                            onClick={() =>
                              setEditing({ key: g.key, text: g.goal })
                            }
                          >
                            Edit goal
                          </button>
                          <button
                            className="secondary"
                            disabled={editing?.key === g.key}
                            onClick={() => actions.resume(g.key)}
                          >
                            Resume
                          </button>
                        </>
                      )
                    )}
                    <button
                      className="secondary"
                      onClick={() => actions.remove(g.key, () => stopRun(g))}
                    >
                      {g.state === "done" ? "Dismiss" : "End"}
                    </button>
                  </div>
                  {editing?.key === g.key && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        actions.revise(g.key, editing.text);
                        setEditing(null);
                      }}
                    >
                      <textarea
                        className="field"
                        rows={4}
                        aria-label="Updated goal"
                        value={editing.text}
                        maxLength={8000}
                        onChange={(e) =>
                          setEditing({ ...editing, text: e.target.value })
                        }
                      />
                      <button
                        className="primary"
                        disabled={!editing.text.trim()}
                      >
                        Save goal
                      </button>
                    </form>
                  )}
                  {g.log?.map((entry, i) => (
                    <p key={i}>
                      <time>{new Date(entry.at).toLocaleTimeString()}</time>{" "}
                      {entry.text}
                    </p>
                  ))}
                </section>
              );
            })}
          </div>
        </Dialog>
      )}
      {[primary].map((g) => {
        const wakeArmed =
          ["sleeping", "limited"].includes(g.state) && g.wakeAt > now;
        const wakeLabel = simCount
          ? `${simCount}/4 sim slot${simCount > 1 ? "s" : ""} watched`
          : g.last?.marker
            ? "watching file + timer"
            : "timer armed";
        const badge = cp.total
          ? `CP ${cp.done}/${cp.total}`
          : `S${g.round || 0}/${g.persistent && !g.maxRounds ? "∞" : g.maxRounds || 40}`;
        return (
          <div key={g.key} className={"supergoal " + g.state} data-glass="10">
            <Target size={15} className="glyph" />
            <button
              className="what"
              title={`${g.goal}\n${describe(g, now)}${wakeArmed ? `\nWake: ${wakeLabel}` : ""}\nCycle ${g.round || 0}`}
              disabled={!g.id && g.state !== "running"}
              onClick={() => open(g)}
            >
              <b>{g.goal.split("\n")[0].slice(0, 70)}</b>
              <span>
                {describe(g, now)}
                {wakeArmed ? ` · ${wakeLabel}` : ""}
              </span>
            </button>
            <button
              className="round"
              aria-label="Supergoal checkpoints"
              title="Checkpoints, active simulation slots, and goal controls"
              onClick={() => {
                setEditing(null);
                setDetails(true);
              }}
            >
              {badge}
              {simCount || queuedCount
                ? ` · ${simCount}/4${queuedCount ? `+${queuedCount}q` : ""}`
                : ""}
              {utilBadge}
            </button>
            {onSwap && primary.orchestration && (
              <button
                className="chip"
                title="Hot-swap Captain, worker, researcher, advisor or King live without stopping simulations"
                onClick={() => onSwap(primary)}
              >
                Swap
              </button>
            )}
            {["sleeping", "limited"].includes(g.state) && (
              <button
                className="chip"
                title="Advance the next checkpoint now"
                onClick={() => actions.now(g.key)}
              >
                Wake now
              </button>
            )}
            {ACTIVE.has(g.state) ? (
              <button
                className="icon"
                title="Pause"
                aria-label="Pause supergoal"
                onClick={() => actions.pause(g.key, () => stopRun(g))}
              >
                <Pause size={14} />
              </button>
            ) : g.state !== "done" ? (
              <button
                className="icon"
                title="Resume"
                aria-label="Resume supergoal"
                onClick={() => actions.resume(g.key)}
              >
                <Play size={14} />
              </button>
            ) : null}
            {(g.id || g.state === "running") && (
              <button
                className="icon"
                title="Open session"
                aria-label="Open session"
                onClick={() => open(g)}
              >
                <ArrowUpRight size={14} />
              </button>
            )}
            <button
              className="icon"
              title="End and remove"
              aria-label="End supergoal"
              onClick={() => actions.remove(g.key, () => stopRun(g))}
            >
              <Square size={13} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

const levelsOf = (m) => (m?.reasoning ? ["auto", ...m.levels] : []);
import { CrewFields } from "./crew";
export function SupergoalDialog({
  crew,
  autoSupervisor,
  initial,
  initialPersistent = false,
  models,
  selected,
  effort,
  supervisor,
  occupied,
  folderGoal,
  orchestration,
  agents,
  ask,
  cwd,
  session,
  close,
  start,
}) {
  const [here, setHere] = useState(!!session && !occupied);
  const [allowDuplicate, setAllowDuplicate] = useState(false);
  const primary = models.filter((m) => !m.cli);
  const clis = models.filter((m) => m.cli);
  const [goal, setGoal] = useState(initial || "");
  const [persistent, setPersistent] = useState(!!initialPersistent);
  const [model, setModel] = useState(selected || models[0]?.key || "");
  const chosen = models.find((m) => m.key === model);
  const [level, setLevel] = useState(
    levelsOf(chosen).includes(effort)
      ? effort
      : levelsOf(chosen).includes("medium")
        ? "medium"
        : levelsOf(chosen)[0] || "off",
  );
  const [fallback, setFallback] = useState("");
  const [resumeAt, setResumeAt] = useState("");
  const [stopAt, setStopAt] = useState("");
  const [pause, setPause] = useState(0);
  const [retry, setRetry] = useState(20);
  const [maxRounds, setMaxRounds] = useState(initialPersistent ? 0 : 40);
  const [orch, setOrch] = useState(!!orchestration);
  const [routes, setRoutes] = useState(crew);
  const soloTeamPair = {
    "swift/muse-glimmer": "swift/muse-glimmer-team",
    "swift/qwen4-local": "swift/qwen4-team",
    "swift/qwen4-gufo": "swift/qwen4-team",
  };
  const teamTarget =
    orch &&
    soloTeamPair[model] &&
    [routes?.worker, routes?.research, routes?.advisor].includes(
      soloTeamPair[model],
    ) &&
    models.some((m) => m.key === soloTeamPair[model])
      ? soloTeamPair[model]
      : "";
  const [error, setError] = useState("");
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const resumeTime = when(resumeAt),
    stopTime = when(stopAt);
  const fmt = (t) =>
    new Date(t).toLocaleString([], {
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  const night = () => {
    // Overnight preset: lower effort, a pause between rounds, stop by morning.
    setScheduleOpen(true);
    setPause(10);
    if (levelsOf(chosen).includes("low")) setLevel("low");
    if (!stopAt) setStopAt("8:00");
  };
  return (
    <Dialog title="Supergoal" close={close} wide>
      <form
        className="supergoalForm"
        onSubmit={(e) => {
          e.preventDefault();
          if (!goal.trim()) return setError("Describe the goal.");
          if (!chosen) return setError("Choose a model.");
          if (resumeAt && !resumeTime)
            return setError(
              "Start time: use 16:47, 4:47 pm, tomorrow 16:47, 4h or 90m.",
            );
          if (stopAt && !stopTime)
            return setError("Stop time: use 8:00, tomorrow 16:47 or 10h.");
          if (stopTime && resumeTime && stopTime <= resumeTime)
            return setError("Stop time must be later than start time.");
          start({
            goal: goal.trim(),
            id: here && session ? session.id : undefined,
            cwd: here && session ? session.cwd || cwd : cwd,
            model,
            level,
            fallback: fallback || null,
            resumeAt: resumeTime || null,
            stopAt: stopTime || null,
            pause: Number(pause) || 0,
            retry: Number(retry) || 20,
            persistent,
            maxRounds:
              persistent && Number(maxRounds) === 0
                ? 0
                : Number(maxRounds) || 40,
            orchestration: orch,
            crew: orch ? routes : undefined,
            autoSupervisor,
            supervisor:
              (!chosen.cli || autoSupervisor) && supervisor !== model
                ? supervisor
                : undefined,
            mode: "code",
          });
          close();
        }}
      >
        <p className="hint">
          <Target />
          {persistent
            ? "Persistent Explorer · Never stops on DONE — keeps inventing new plans, visual/vision checks and experiments until paused, stopped, or stop time."
            : "Normal Goal · Code mode. Stops when verified DONE, blocked, or at the round limit."}
          {supervisor &&
          (!chosen?.cli || autoSupervisor) &&
          supervisor !== model
            ? ` Supervisor: ${supervisor.split("/").pop()} (${autoSupervisor ? "every round" : "on demand"}).`
            : ""}
        </p>
        <div className="roundPresets" role="group" aria-label="Goal mode">
          Mode
          <button
            type="button"
            aria-pressed={!persistent}
            onClick={() => {
              setPersistent(false);
              if (!maxRounds) setMaxRounds(40);
            }}
          >
            Normal goal
          </button>
          <button
            type="button"
            aria-pressed={persistent}
            onClick={() => {
              setPersistent(true);
              setMaxRounds(0);
            }}
          >
            Persistent explorer ∞
          </button>
        </div>
        <textarea
          data-focus
          className="field"
          rows={3}
          maxLength={8000}
          aria-label="Goal"
          placeholder="What should be finished, and how should it be verified?"
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
              e.preventDefault();
              e.currentTarget.form.requestSubmit();
            }
          }}
        />
        <div className="grid2">
          <label>
            <span>Model</span>
            <select
              value={model}
              onChange={(e) => {
                const key = e.target.value;
                setModel(key);
                if (key === fallback) setFallback("");
                const levels = levelsOf(models.find((m) => m.key === key));
                setLevel(
                  levels.includes(level)
                    ? level
                    : levels.includes("medium")
                      ? "medium"
                      : levels[0] || "off",
                );
              }}
            >
              {[...primary, ...clis].map((m) => (
                <option key={m.key} value={m.key}>
                  {pretty(m)}
                  {m.cli ? " (subscription CLI)" : ""}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Effort</span>
            <select
              value={level}
              onChange={(e) => setLevel(e.target.value)}
              disabled={!levelsOf(chosen).length}
            >
              {(levelsOf(chosen).length ? levelsOf(chosen) : ["off"]).map(
                (l) => (
                  <option key={l}>{l}</option>
                ),
              )}
            </select>
          </label>
        </div>
        <div className="roundPresets">
          Round limit{" "}
          {[...(persistent ? [0] : []), 3, 10, 40].map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={maxRounds === n}
              onClick={() => setMaxRounds(n)}
            >
              {n === 0 ? "∞" : n}
            </button>
          ))}
        </div>
        {teamTarget && (
          <p className="hint" role="alert">
            <span>
              Solo <code>{model.split("/").pop()}</code> cannot run alongside
              Team workers (<code>{teamTarget.split("/").pop()}</code>) on the
              local server.
            </span>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setModel(teamTarget);
                const lv = levelsOf(models.find((m) => m.key === teamTarget));
                if (lv.length && !lv.includes(level))
                  setLevel(lv.includes("medium") ? "medium" : lv[0]);
              }}
            >
              Switch lead to Team
            </button>
          </p>
        )}
        <details
          className="schedule"
          open={scheduleOpen}
          onToggle={(e) => setScheduleOpen(e.currentTarget.open)}
        >
          <summary>
            Schedule &amp; limits ·{" "}
            {persistent && !maxRounds ? "∞ rounds" : `${maxRounds} rounds`}
            {stopTime ? ` · stop by ${fmt(stopTime)}` : ""}
            {fallback ? " · fallback enabled" : ""}
          </summary>
          <small>Stop time blocks new rounds, not running jobs.</small>
          <div className="grid2">
            <label>
              <span>While it's limited, continue with</span>
              <select
                value={fallback}
                onChange={(e) => setFallback(e.target.value)}
              >
                <option value="">Nothing: wait for the reset</option>
                {models
                  .filter((m) => m.key !== model)
                  .map((m) => (
                    <option key={m.key} value={m.key}>
                      {pretty(m)}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              <span>Retry a limited model every</span>
              <select value={retry} onChange={(e) => setRetry(e.target.value)}>
                {[10, 20, 30, 60, 120].map((n) => (
                  <option key={n} value={n}>
                    {n < 60 ? n + " min" : n / 60 + " h"}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>
                Start {resumeTime ? "· " + fmt(resumeTime) : "now, or at"}
              </span>
              <input
                className="field"
                placeholder="now · 4h · 16:47 · tomorrow 16:47"
                value={resumeAt}
                onChange={(e) => setResumeAt(e.target.value)}
              />
            </label>
            <label>
              <span>
                Stop by {stopTime ? "· " + fmt(stopTime) : "(optional)"}
              </span>
              <input
                className="field"
                placeholder="8:00 · tomorrow 16:47 · 10h"
                value={stopAt}
                onChange={(e) => setStopAt(e.target.value)}
              />
            </label>
            <label>
              <span>
                Pause between rounds · {pause ? pause + " min" : "none"}
              </span>
              <input
                type="range"
                min="0"
                max="60"
                step="5"
                value={pause}
                onChange={(e) => setPause(Number(e.target.value))}
              />
            </label>
            <label>
              <span>
                {persistent && !maxRounds
                  ? "Unlimited rounds (stop manually or via stop time)"
                  : `At most ${maxRounds} rounds`}
              </span>
              <input
                type="range"
                min={persistent ? "0" : "1"}
                max="200"
                step="1"
                value={maxRounds}
                onChange={(e) => setMaxRounds(Number(e.target.value))}
              />
            </label>
          </div>
        </details>
        <div className="stat">
          <span>
            Orchestrate · workers &amp; experiment lab
            <small>
              Workers use provider quotas. Only lab Python runs are isolated (4
              CPUs, 4 GiB total). CLI leads require shell access.
            </small>
          </span>
          <Toggle label="Parallel workers" value={orch} onChange={setOrch} />
        </div>
        {orch && (
          <CrewFields models={models} value={routes} change={setRoutes} />
        )}
        {occupied && (
          <div className="warning">
            This session already has an active supergoal. End or pause it first
            — or toggle below to deliberately open a separate session.
            <div className="stat">
              <span>Start a separate session instead</span>
              <Toggle
                label="Start a separate session"
                value={allowDuplicate}
                onChange={setAllowDuplicate}
              />
            </div>
          </div>
        )}
        {!occupied && folderGoal && (
          <p className="warning">
            Another session already has an active supergoal in{" "}
            <code>{cwd}</code> ({folderGoal.goal.split("\n")[0].slice(0, 60)}).
            Running two writers on the same folder can collide.
          </p>
        )}
        {session && !occupied && (
          <div className="stat">
            <span>
              Continue in this session
              <small>
                {here
                  ? "Keeps its history: " +
                    String(session.title || "").slice(0, 60)
                  : "Starts a new session in " + cwd}
              </small>
            </span>
            <Toggle
              label="Continue in this session"
              value={here}
              onChange={setHere}
            />
          </div>
        )}
        <p className="warning">
          {ask
            ? "Approvals are on. Rounds wait for you to review tool requests."
            : "Full access is on. Code can edit files and run commands without asking."}
        </p>
        {error && <p className="warning">{error}</p>}
        <footer className="modalFoot">
          <button
            type="button"
            className="secondary"
            onClick={night}
            title="Lower effort, 10 min between rounds, stop at 8:00"
          >
            <MoonStar size={14} /> Overnight pace
          </button>
          <span className="spacer" />
          <button type="button" className="secondary" onClick={close}>
            Cancel
          </button>
          <button
            className="primary"
            disabled={!goal.trim() || (occupied && !allowDuplicate)}
          >
            <Target size={14} /> Start supergoal
          </button>
        </footer>
      </form>
    </Dialog>
  );
}
