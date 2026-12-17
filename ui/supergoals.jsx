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
  verdict,
  plan,
  stopReason,
  LIMIT,
  protocol,
  modelFor,
  describe,
  when,
  MINUTE,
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

  // One filesystem notification per job. The ordinary deadline remains the
  // fallback when WSL, a network volume or a restarted engine loses an event.
  useEffect(() => {
    if (!ready || owner.current !== backend) return;
    const watches = goals.filter(
      (g) =>
        g.state === "sleeping" &&
        g.last?.marker &&
        g.cwd &&
        g.wakeAt > Date.now(),
    );
    let disposed = false;
    const ids = watches.map((g) => {
      const id = crypto.randomUUID();
      api("watchReady", {
        id,
        cwd: g.cwd,
        marker: g.last.marker,
        until: g.wakeAt,
      })
        .then((found) => {
          const current = live.current.find((item) => item.key === g.key);
          if (
            !found ||
            disposed ||
            current?.state !== "sleeping" ||
            current.wakeAt !== g.wakeAt ||
            current.last?.marker !== g.last.marker
          )
            return;
          patch(g.key, {
            state: "ready",
            wakeAt: Date.now(),
            log: log(current, "Completion signal received · verify job result"),
          });
        })
        .catch(() => {});
      return id;
    });
    return () => {
      disposed = true;
      for (const id of ids)
        api("watchReady", { id, cancel: true }).catch(() => {});
    };
  }, [goals, backend, ready]);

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
        wakeAt: Date.now() + 2 * MINUTE,
        note: "Waiting for a free slot",
      });
      return;
    }
    // A rejected launch can still carry the previous round’s snapshot. Never replay its verdict.
    const outcome = out?.cancelled
      ? { kind: "stopped" }
      : out?.error
        ? { kind: LIMIT.test(out.error) ? "limit" : "error", note: out.error }
        : verdict(out?.snapshot?.rows?.at(-1));
    const next = plan({ ...g, round: number }, outcome, Date.now());
    const id = out?.snapshot?.id || g.id;
    const fields = {
      ...next,
      id,
      cwd: out?.snapshot?.cwd || g.cwd,
      last: outcome,
      log: log(
        g,
        `Round ${number} · ${model.split("/").pop()} · ${outcome.kind}${outcome.note ? " — " + outcome.note : ""}`,
      ),
    };
    // A successful round on the main model clears the fallback window.
    if (outcome.kind !== "limit" && model === g.model) fields.primaryAt = null;
    patch(g.key, fields);
    if (next.state === "done" || next.state === "blocked")
      notify(
        next.state === "done" ? "Supergoal finished" : "Supergoal needs you",
        next.note || g.goal.slice(0, 120),
      );
  }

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
  }, [backend, ready, goals]);
  const active = ready && goals.some((g) => ACTIVE.has(g.state));
  const anyRunning =
    ready && goals.some((g) => g.state === "running" || g.state === "ready");
  useEffect(() => {
    // Overnight runs: keep the computer awake, but allow renderer throttling while merely sleeping between rounds.
    api("keepAwake", { on: active, unthrottle: anyRunning }).catch(() => {});
  }, [active, anyRunning]);

  return {
    goals,
    start(config) {
      const goal = {
        key: crypto.randomUUID(),
        // A start time in the future waits like any other pause, with its own note.
        state: config.resumeAt > Date.now() ? "sleeping" : "ready",
        note: config.resumeAt > Date.now() ? "Scheduled start" : "",
        wakeAt: config.resumeAt || Date.now(),
        round: 0,
        created: Date.now(),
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
          note: "Goal updated",
          log: log(g, "Goal updated"),
        });
    },
    pause(id, stopRun) {
      patch(id, { state: "paused", note: "Paused" });
      stopRun?.();
    },
    resume(id) {
      patch(id, { state: "ready", wakeAt: Date.now(), errors: 0, note: "" });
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
      if (goal?.jobLog)
        api("cancelBackground", { marker: goal.last?.marker }).catch(() => {});
      stopRun?.();
      save(live.current.filter((g) => g.key !== id));
    },
  };
}

export function SupergoalStrip({
  goals,
  actions,
  open,
  stopRun,
  now,
  session,
  activeKey,
}) {
  const [details, setDetails] = useState(false);
  const [editing, setEditing] = useState(null);
  const shown = goals.filter(
    (g) =>
      g.state !== "done" ||
      g.id === session ||
      now - (g.startedAt || g.created) < 12 * 3600000,
  );
  const primary =
    shown.find((g) => g.key === activeKey) ||
    shown.find((g) => session && g.id === session) ||
    shown[0];
  if (!shown.length) return null;
  return (
    <div className="supergoals" aria-label="Supergoals">
      {details && (
        <Dialog title="Supergoal history" close={() => setDetails(false)}>
          <div className="goalHistory">
            {shown.map((g) => (
              <section key={g.key}>
                <strong>{g.goal}</strong>
                <p>
                  {describe(g, now)} · Round {g.round}
                  {g.persistent && !g.maxRounds
                    ? " · ∞ explorer"
                    : ` of ${g.maxRounds}`}
                  {g.persistent && g.maxRounds ? " · explorer" : ""} ·{" "}
                  {(g.lastModel || g.model).split("/").pop()}
                </p>
                <div className="row">
                  {g.id && (
                    <button
                      className="secondary"
                      onClick={() => {
                        setDetails(false);
                        open(g);
                      }}
                    >
                      Open session
                    </button>
                  )}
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
                    <button className="primary" disabled={!editing.text.trim()}>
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
            ))}
          </div>
        </Dialog>
      )}
      {[primary].map((g) => (
        <div key={g.key} className={"supergoal " + g.state} data-glass="10">
          <Target size={15} className="glyph" />
          <button
            className="what"
            title={`${g.goal}\n${describe(g, now)}`}
            disabled={!g.id && g.state !== "running"}
            onClick={() => open(g)}
          >
            <b>{g.goal.split("\n")[0].slice(0, 70)}</b>
            <span>{describe(g, now)}</span>
          </button>
          <button
            className="round"
            aria-label="Supergoal history"
            title="Round history and goal controls"
            onClick={() => {
              setEditing(null);
              setDetails(true);
            }}
          >
            R{g.round || 0}/
            {g.persistent && !g.maxRounds ? "∞" : g.maxRounds || 40}
            {shown.length > 1 ? ` · +${shown.length - 1}` : ""}
          </button>
          {["sleeping", "limited"].includes(g.state) && (
            <button
              className="chip"
              title="Run the next round now"
              onClick={() => actions.now(g.key)}
            >
              Try now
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
      ))}
    </div>
  );
}

const levelsOf = (m) => (m?.reasoning ? ["auto", ...m.levels] : []);
export function SupergoalDialog({
  initial,
  initialPersistent = false,
  models,
  selected,
  effort,
  supervisor,
  occupied,
  orchestration,
  agents,
  ask,
  cwd,
  session,
  close,
  start,
}) {
  const [here, setHere] = useState(!!session && !occupied);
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
  const [orch, setOrch] = useState(!!orchestration && agents.length > 0);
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
            orchestration: orch && !chosen.cli,
            supervisor:
              !orch && !chosen.cli && supervisor !== model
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
          {supervisor && !orch && !chosen?.cli && supervisor !== model
            ? ` Supervisor: ${supervisor.split("/").pop()}.`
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
        {agents.length > 0 && !chosen?.cli && (
          <div className="stat">
            <span>
              Delegate to parallel workers
              {agents.length ? " (" + agents.join(", ") + ")" : ""}
              <small>
                {agents.length
                  ? "Uses those CLIs' own quotas. Without Git, each worker owns one subfolder."
                  : "Enable Claude Code or Gemini in Agents first."}
              </small>
            </span>
            <Toggle
              label="Parallel workers"
              value={orch && !chosen?.cli}
              disabled={!agents.length || chosen?.cli}
              onChange={setOrch}
            />
          </div>
        )}
        {occupied && (
          <small>
            This session already has a goal. Starting in a new session.
          </small>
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
          <button className="primary" disabled={!goal.trim()}>
            <Target size={14} /> Start supergoal
          </button>
        </footer>
      </form>
    </Dialog>
  );
}
