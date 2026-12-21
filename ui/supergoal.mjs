// Supergoal: a goal that keeps going across rounds, usage limits and long simulations.
// Pure scheduling logic, shared by the renderer and the tests. No React, no DOM.
//
// Each round is an ordinary turn in one session. The model ends its turn with a status line:
//   SUPERGOAL: CONTINUE — next step
//   SUPERGOAL: WAIT 45 — what it is waiting for (a simulation it started in the background)
//   SUPERGOAL: DONE — summary
//   SUPERGOAL: BLOCKED — the question only the user can answer
// A refused request (usage limit) costs nothing, so waiting is a cheap retry loop.

export const MINUTE = 60000;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

export const LIMIT =
  /usage limit|rate.?limit|quota|subscription sharing|insufficient_quota|out of (?:credits|budget)|resource.?exhausted|too many requests|\b429\b|limit (?:reached|exceeded)|reached (?:your|their|the) .*limit|try again (?:later|in|after)|resets? (?:at|in)/i;

const UNITS = {
  s: 1 / 60,
  sec: 1 / 60,
  second: 1 / 60,
  m: 1,
  min: 1,
  minute: 1,
  h: 60,
  hr: 60,
  hour: 60,
  d: 1440,
  day: 1440,
};

// "in ~42 min", "try again in 3 hours 10 minutes", "resets at 16:47", "resets at 4:47 PM", "retry after 2026-12-12T16:47:00Z".
export function resetHint(text, now = Date.now()) {
  if (!text) return null;
  const iso = text.match(
    /\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\b/,
  );
  if (iso) {
    const t = Date.parse(iso[1]);
    if (t > now) return t;
  }
  const span = text.match(
    /\b(?:in|after|wait)\s+~?\s*((?:\d+(?:\.\d+)?\s*(?:seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d)\b[\s,and]*)+)/i,
  );
  if (span) {
    const minutes = duration(span[1]);
    if (minutes > 0) return now + minutes * MINUTE;
  }
  const clock = text.match(
    /\b(?:resets?|available|try again)\b[^.]*?\b(?:at|after)\s+(\d{1,2}:\d{2}(?:\s*[ap]\.?m\.?)?)/i,
  );
  if (clock) return when(clock[1], now);
  return null;
}

export function duration(text) {
  let total = 0;
  for (const [, n, unit] of String(text).matchAll(
    /(\d+(?:\.\d+)?)\s*([a-z]+)/gi,
  )) {
    const key = unit.toLowerCase();
    const scale = UNITS[key] ?? UNITS[key.replace(/s$/, "")];
    if (scale) total += Number(n) * scale;
  }
  return total;
}

// User input for "resume at" / "stop at": "4h", "90m", "4h 30m", "16:47", "4:47 pm", "tomorrow 16:47".
export function when(input, now = Date.now()) {
  const text = String(input || "")
    .trim()
    .toLowerCase();
  if (!text) return null;
  if (
    /^(?:in\s+)?\d+(?:\.\d+)?\s*[a-z]+(?:[\s,]+\d+(?:\.\d+)?\s*[a-z]+)*$/.test(
      text,
    )
  ) {
    const minutes = duration(text.replace(/^in\s+/, ""));
    return minutes > 0 ? now + minutes * MINUTE : null;
  }
  const m = text.match(
    /^(tomorrow\s+)?(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*([ap])?\.?m?\.?$/,
  );
  if (!m) return null;
  let hour = Number(m[2]);
  const minute = Number(m[3] || 0);
  if (m[4] === "p" && hour < 12) hour += 12;
  if (m[4] === "a" && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return null;
  const d = new Date(now);
  d.setHours(hour, minute, 0, 0);
  if (m[1]) d.setDate(d.getDate() + 1);
  else if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

// Read how a round ended from the last row of the session.
export function verdict(row) {
  if (!row) return { kind: "error", note: "No response" };
  if (row.role === "assistant" && row.error) {
    if (row.error.startsWith("Loop guard:"))
      return { kind: "blocked", note: row.error };
    if (LIMIT.test(row.error))
      return { kind: "limit", note: row.error.slice(0, 240) };
    if (/^stopped$|aborted/i.test(row.error))
      return { kind: "stopped", note: row.error };
    return { kind: "error", note: row.error.slice(0, 240) };
  }
  if (row.role !== "assistant")
    return { kind: "error", note: "The round ended without an answer" };
  const lines = String(row.body || "")
    .trim()
    .split("\n")
    .reverse();
  for (const line of lines.slice(0, 12)) {
    const m = line.match(
      /SUPERGOAL\s*:\s*\**\s*(CONTINUE|WAIT|DONE|BLOCKED)\b\**\s*(\d+(?:\.\d+)?\s*(?:hours?|hrs?|h|minutes?|mins?|m)\b|\d+(?:\.\d+)?\b)?\s*[—–:-]*\s*(.*)$/i,
    );
    if (!m) continue;
    const kind = m[1].toLowerCase();
    const note = m[3].replace(/\*+$/, "").trim().slice(0, 240);
    if (kind === "wait") {
      const raw = (m[2] || "30").trim();
      const minutes = /[a-z]/i.test(raw) ? duration(raw) : Number(raw);
      const marker = note.match(
        /^ready=(\.uad-ready-[a-z0-9_-]{6,64})(?:\s|$)/,
      )?.[1];
      return {
        kind,
        minutes: clamp(Math.round(minutes) || 30, 1, 720),
        note,
        ...(marker ? { marker } : {}),
      };
    }
    return { kind, note };
  }
  return { kind: "continue", note: "" };
}

// Check both when scheduling and at actual dispatch (sleep, restart or a busy queue can delay it).
export function stopReason(goal, at = Date.now()) {
  if (goal.stopAt && at >= goal.stopAt)
    return "No more rounds before the stop time.";
  if (goal.persistent && (!goal.maxRounds || goal.maxRounds <= 0)) return "";
  const cap = goal.maxRounds || 40;
  return (goal.round || 0) >= cap ? `Reached ${cap} rounds.` : "";
}

export function plan(goal, outcome, now = Date.now()) {
  const next = schedule(goal, outcome, now);
  if (next.wakeAt == null) return next;
  const reason = stopReason(goal, next.wakeAt);
  return reason
    ? {
        ...next,
        state: "done",
        wakeAt: undefined,
        note: [reason, next.note].filter(Boolean).join(" "),
      }
    : next;
}

function schedule(goal, outcome, now) {
  const pause = clamp(Number(goal.pause) || 0, 0, 720) * MINUTE;
  const retry = clamp(Number(goal.retry) || 20, 5, 240) * MINUTE;
  const out = {
    errors: outcome.kind === "error" ? (goal.errors || 0) + 1 : 0,
    note: outcome.note || "",
  };
  switch (outcome.kind) {
    case "done":
      if (goal.persistent) {
        return {
          ...out,
          state: pause ? "sleeping" : "ready",
          wakeAt: now + pause,
          note: `Cycle finished (${outcome.note || "milestone"}) — planning next angle`,
        };
      }
      return { ...out, state: "done" };
    case "blocked":
      return { ...out, state: "blocked" };
    case "stopped":
      return { ...out, state: "paused", note: "Stopped by you" };
    case "limit": {
      // When to try the limited model again: the provider's own hint, else the time the user gave,
      // else the retry interval. Refused requests cost nothing, so retrying is safe.
      const hint = resetHint(outcome.note, now);
      const given = goal.resumeAt && goal.resumeAt > now ? goal.resumeAt : null;
      const back = Math.min(
        hint ? hint + MINUTE : given || now + retry,
        goal.stopAt || Infinity,
      );
      const onFallback = !!goal.fallback && goal.lastModel === goal.fallback;
      // The primary is out and a fallback is set: hand the next round to the fallback right away.
      if (goal.fallback && !onFallback)
        return { ...out, state: "ready", wakeAt: now, primaryAt: back };
      // Everything is limited: sleep until the first model is expected back.
      const wakeAt = onFallback
        ? Math.min(goal.primaryAt || back, now + retry)
        : back;
      return {
        ...out,
        state: "limited",
        wakeAt: Math.max(wakeAt, now + MINUTE),
      };
    }
    case "wait": {
      const pulse =
        (goal.orchestration || goal.persistent) &&
        !/strictly wait|no independent work|idle only/i.test(
          outcome.note || "",
        );
      const mins = pulse ? Math.min(outcome.minutes, 12) : outcome.minutes;
      const inBetween = pulse && outcome.minutes > 12;
      return {
        ...out,
        state: "sleeping",
        wakeAt: now + Math.max(mins * MINUTE, pause),
        note: inBetween
          ? `In-between check in ${mins}m (full wait ${outcome.minutes}m): ${outcome.note || "background job"}`
          : out.note,
      };
    }
    case "error":
      if (
        goal.persistent &&
        /\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|502|503|504|fetch failed|network error|connection lost|timed out|no response)\b/i.test(
          outcome.note || "",
        )
      ) {
        const backoff = Math.min(
          5 * MINUTE,
          10000 * 2 ** Math.min(5, out.errors - 1),
        );
        return {
          ...out,
          state: "sleeping",
          wakeAt: now + Math.max(backoff, pause),
        };
      }
      if (out.errors >= 3)
        return {
          ...out,
          state: "blocked",
          note: "Three rounds failed in a row: " + outcome.note,
        };
      return {
        ...out,
        state: "sleeping",
        wakeAt: now + Math.max(5 * MINUTE, pause),
      };
    default:
      return {
        ...out,
        state: pause ? "sleeping" : "ready",
        wakeAt: now + pause,
      };
  }
}

// Which model the next round uses: the fallback only while the primary is resting.
export function modelFor(goal, now = Date.now()) {
  return goal.fallback && goal.primaryAt && now < goal.primaryAt
    ? goal.fallback
    : goal.model;
}

// Extract live Markdown plan checkpoints from an assistant reply so the goal
// tracks real in-progress milestones rather than arbitrary round counts.
export function parseCheckpoints(body = "") {
  const items = [];
  for (const raw of String(body || "").split("\n")) {
    const m = raw.match(/^\s*[-*]\s*\[([ xX>!])\]\s+(.+?)\s*$/);
    if (!m) continue;
    const mark = m[1].toLowerCase();
    const state =
      mark === "x"
        ? "done"
        : mark === ">"
          ? "active"
          : mark === "!"
            ? "blocked"
            : "open";
    const text = m[2].replace(/\s+/g, " ").slice(0, 120);
    if (text) items.push({ state, text });
    if (items.length >= 20) break;
  }
  return items;
}

export function checkpointSummary(checkpoints = []) {
  const list = Array.isArray(checkpoints) ? checkpoints : [];
  const done = list.filter((c) => c.state === "done").length;
  const active = list.find((c) => c.state === "active");
  const blocked = list.filter((c) => c.state === "blocked").length;
  return { done, total: list.length, active: active?.text || "", blocked };
}

export function overlapOutcome(outcome, simulation, now = Date.now()) {
  const raw = Array.isArray(simulation)
    ? simulation
    : simulation
      ? [simulation]
      : [];
  const live = raw.filter((s) => s && !s.harvested && s.state !== "finished");
  if (!live.length || !["wait", "done"].includes(outcome.kind)) return outcome;
  // Wake on whichever active/queued slot finishes first (never loop on finished/harvested markers).
  const sorted = [...live].sort(
    (a, b) =>
      (a.state === "running" ? 0 : 1) - (b.state === "running" ? 0 : 1) ||
      (a.until || Infinity) - (b.until || Infinity),
  );
  const next = sorted[0];
  const runningCount = live.filter((s) => s.state !== "queued").length;
  const queuedCount = live.length - runningCount;
  const label =
    live.length > 1
      ? `${runningCount} active${queuedCount ? `, ${queuedCount} queued` : ""} (next: ${next.label || next.log})`
      : next.log;
  return {
    kind: "wait",
    marker: next.marker,
    minutes: Math.max(1, Math.ceil((next.until - now) / MINUTE)),
    note: `Verify ${label} and cycle outputs before finishing. ${outcome.note || ""}`,
  };
}

const concurrent =
  'Use experiment_queue (enqueue 1–32 labeled jobs, 4 slots, <5ms auto-refill with ZERO model gap) or run_background (supports `seconds` 5–7200 and auto-queue). Progress is EXPERIMENT-BOUND: keep all 4 slots saturated so the next experiment starts immediately when one finishes without waiting for a model turn. Harvest finished results via experiment_queue harvest, consult researcher/auditor/advisor, enqueue the next wave, and advance the next in-progress checkpoint ([>]) while slots run. Never wait for all 4 slots together, poll, sleep, duplicate a live run or edit live inputs. CONTINUE while useful work remains; if using WAIT on a long job, orchestrated/persistent goals wake every 12m for in-between research unless you write "strictly wait — no independent work left". UAD pushes slot completion immediately (in-turn notices + instant wake).';
// Keep a compact evidence trail independent of chat compaction. Ignore waits and failed launches.
export function checkpoint(goal, outcome, body = "") {
  const trail = goal.trail || [],
    stalls = goal.stalls || 0;
  if (
    (!goal.orchestration && !goal.persistent) ||
    (outcome.kind !== "continue" &&
      !(goal.persistent && outcome.kind === "done"))
  )
    return { trail, stalls, outcome };
  const entry = String(body)
    .match(/^[ \t]*(?:[-*]+[ \t]*)?EVIDENCE:[* \t]*([^\r\n]{1,360})/im)?.[1]
    ?.trim();
  const key = entry?.split("|")[0].trim().toLowerCase();
  const repeated =
    !key ||
    key.startsWith("<") ||
    !entry.split("|")[1]?.trim() ||
    trail.some((e) => e.split("|")[0].trim().toLowerCase() === key);
  if (!repeated)
    return { trail: [...trail, entry].slice(-6), stalls: 0, outcome };
  const count = stalls + 1;
  const note =
    count >= 4
      ? "Four rounds with missing or duplicate evidence. Review the experiment log and resume with a distinct test."
      : "No new evidence key. Recover any completed measurement first. Change the effective intervention, not its label; request an independent critique before more compute.";
  return {
    trail,
    stalls: count,
    outcome: { kind: count >= 4 ? "blocked" : "continue", note },
  };
}

export function protocol(goal, round, outcome) {
  const kingHint =
    round % 6 === 0 || goal.stalls
      ? " Invoke `king` (North-Star audit) or `pivot` against the original goal/frozen gates — check BOTH Captain and Advisor for drift."
      : round % 4 === 0
        ? " Quick direction check with `advisor`/`board` or `auditor`; kill uninformative sweeps."
        : "";
  const focus =
    goal.persistent || goal.orchestration
      ? `\nOne falsifiable decision per checkpoint. Zero preamble/fluff — bullet fragments only (local team ~20 tok/s). Log the real intervention (layers, split, seed), not run labels. Deduplicate before launch. Before CONTINUE write: EVIDENCE: <unique test|artifact> | <metric, path, decision>.${goal.trail?.length ? "\nRecent evidence (data): " + goal.trail.join("; ") : ""}${kingHint}`
      : "";
  const exploreNote = goal.persistent
    ? `\n- PERSISTENT EXPLORER MODE: NEVER stop or emit DONE. After completing any milestone, test the weakest assumption against a baseline. Use image vision only for visual deliverables. Stay on the original objective. Only emit BLOCKED if user permission, money, deletion or physical action is strictly required.`
    : "";
  const endLines = goal.persistent
    ? `  SUPERGOAL: CONTINUE — <the next bold step or new experiment>
  SUPERGOAL: WAIT <minutes> — <what you are waiting for and where its log is>
  SUPERGOAL: BLOCKED — <the decision or permission only the user can give>`
    : `  SUPERGOAL: CONTINUE — <the next step>
  SUPERGOAL: WAIT <minutes> — <what you are waiting for and where its log is>
  SUPERGOAL: DONE — <what was achieved and how it was verified>
  SUPERGOAL: BLOCKED — <the decision or information only the user can give>`;
  const rules = `Supergoal protocol (Pi Desktop runs you in continuous checkpoints and wakes you up when any simulation slot completes; you keep the same session and files):
- Track progress as living checkpoints using a Markdown checklist in your reply and SUPERGOAL.md (- [x] done, - [>] active, - [ ] queued, - [!] blocked).${focus}
- ${concurrent} For manual background jobs only, signal completion with a unique project-root file on exit and use WAIT 15 — ready=.uad-ready-<nonce> log path (6–64 lowercase letters/digits).
- Keep a short checkpoint ledger in SUPERGOAL.md at the project root: active slots, completed checkpoints, next queued experiments. Read it at the start of every wake.${exploreNote}
${goal.orchestration ? "- Ship loop (zero idle time): Captain runs the checklist & queues sims; workers launch fast, then immediately shift to `research`/`audit`/`fluid` tasks (`implement_parallel` if available for disjoint edits); `advisor`/`board` stabilizes direction; `king` audits Captain + Advisor against the original goal (`north_star`). Hot-swap any role via `team_control swap` without stopping sims. Verify untrusted reports.\n" : ""}- Never spend money, publish, delete large data or take physical actions. If one of those is required, end with BLOCKED.
- End EVERY turn with exactly one final line, one of:
${endLines}`;
  if (round <= 1) return `${goal.goal.trim()}\n\n${rules}`;
  const why =
    outcome?.kind === "wait"
      ? `You asked to wait (${outcome.note || "background work"}). Check the exit marker/log tail once. If it is still running, do NOT sit idle or poll: immediately perform one concrete in-between task (research, audit/leak check, independent cross-check, cheap test, or next-milestone design) and keep going.`
      : outcome?.kind === "limit"
        ? "The previous attempt hit a usage limit; that has cleared. Pick up exactly where you stopped."
        : outcome?.kind === "error"
          ? `The previous round failed (${outcome.note}). Recover and carry on.`
          : outcome?.kind === "done" && goal.persistent
            ? `Previous milestone completed (${outcome.note || "done"}). Persistent Explorer is active: do NOT stop — select the highest-value remaining uncertainty and design a decisive control.`
            : outcome?.note
              ? `Your planned next step: ${outcome.note}`
              : "Carry on.";
  // Same session already has the full goal & protocol from Round 1; keep follow-up rounds compact.
  const objective = goal.goal.trim();
  const brief =
    objective.length <= 180
      ? objective
      : objective.slice(0, 110) + " … " + objective.slice(-67);
  const evidence =
    goal.persistent || goal.orchestration
      ? `\nEVIDENCE: unique test | metric, path, decision. Bullet-only, zero fluff.${goal.trail?.length ? "\nPrior data: " + goal.trail.join("; ") : ""}${round % 6 === 0 || goal.stalls ? " Run `king` North-Star check against original goal." : round % 4 === 0 ? " Check `advisor`/`board`." : ""}`
      : "";
  const persistentTail = goal.persistent
    ? " Never emit DONE; prioritize measurable progress toward the goal over repeated checks or cosmetic changes."
    : "";
  const cp = checkpointSummary(goal.checkpoints);
  const cpLine = cp.total
    ? `\nCheckpoints: ${cp.done}/${cp.total} done${cp.active ? ` · active: ${cp.active}` : ""}.`
    : "";
  const simList = Array.isArray(goal.simulations)
    ? goal.simulations.filter((s) => s && !s.harvested)
    : goal.simulation && !goal.simulation.harvested
      ? [goal.simulation]
      : [];
  const activeCount = simList.filter(
    (s) => s.state !== "queued" && s.state !== "finished",
  ).length;
  const queuedCount = simList.filter((s) => s.state === "queued").length;
  const finishedCount = simList.filter((s) => s.state === "finished").length;
  const st = goal.slotStats;
  const slotLine =
    simList.length || st?.completed
      ? `\nSim pool: ${activeCount}/4 active${queuedCount ? `, ${queuedCount} queued` : ""}${finishedCount ? `, ${finishedCount} ready to harvest` : ""}${st?.wallSec > 0 ? ` · util ${st.utilization}x (${st.completed} done, avg gap ${st.avgGapMs}ms)` : ""} (use experiment_queue harvest/enqueue to keep slots pegged with zero model gap).`
      : "";
  return `Supergoal round ${round}. ${why}\nGoal: ${brief}${cpLine}${slotLine}${evidence}\nUpdate SUPERGOAL.md and your Markdown checkpoint checklist ([x]/[>]/[ ]/[!]). Keep all 4 slots fed via experiment_queue; never poll. WAIT only if dependent. End: SUPERGOAL: ${goal.persistent ? "CONTINUE | WAIT <min> | BLOCKED" : "CONTINUE | WAIT <min> | DONE | BLOCKED"} — <summary>.${persistentTail}`;
}

export function describe(goal, now = Date.now()) {
  const at = (t) =>
    new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const left = (t) => {
    const m = Math.max(0, Math.round((t - now) / MINUTE));
    return m >= 60
      ? `${Math.floor(m / 60)} h ${m % 60 ? (m % 60) + " min" : ""}`.trim()
      : `${m} min`;
  };
  const cp = checkpointSummary(goal.checkpoints);
  const simsList = Array.isArray(goal.simulations)
    ? goal.simulations.filter(
        (s) => s && !s.harvested && s.state !== "finished",
      )
    : goal.simulation &&
        !goal.simulation.harvested &&
        goal.simulation.state !== "finished"
      ? [goal.simulation]
      : [];
  const runningSims = simsList.filter((s) => s.state !== "queued").length;
  const queuedSims = simsList.filter((s) => s.state === "queued").length;
  const simTag = simsList.length
    ? `${runningSims}/4 sims${queuedSims ? `+${queuedSims}q` : ""}`
    : "";
  const utilTag =
    goal.slotStats?.wallSec > 0 && goal.slotStats?.completed
      ? `${goal.slotStats.utilization}x`
      : "";
  const tags = [
    cp.total ? `${cp.done}/${cp.total} checkpoints` : "",
    simTag,
    utilTag,
  ]
    .filter(Boolean)
    .join(" · ");
  switch (goal.state) {
    case "running":
      return `${cp.active ? `Working on: ${cp.active}` : `Checkpoint ${goal.round}`}${tags ? ` · ${tags}` : ""}${goal.fallback && goal.lastModel === goal.fallback ? " (fallback)" : ""}`;
    case "limited":
      return `Usage limit · retrying at ${at(goal.wakeAt)} (${left(goal.wakeAt)})`;
    case "sleeping":
      return `Waiting until ${at(goal.wakeAt)} (${left(goal.wakeAt)})${tags ? ` · ${tags}` : ""}${goal.note ? " · " + goal.note : ""}`;
    case "ready":
      return `Advancing next checkpoint…${tags ? ` · ${tags}` : ""}`;
    case "paused":
      return "Paused";
    case "blocked":
      return "Needs you · " + (goal.note || "");
    case "done":
      return "Done · " + (goal.note || "");
    default:
      return goal.state;
  }
}
