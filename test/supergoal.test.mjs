import test from "node:test";
import assert from "node:assert/strict";
import {
  verdict,
  plan,
  stopReason,
  modelFor,
  resetHint,
  when,
  protocol,
  describe,
  parseCheckpoints,
  checkpointSummary,
  overlapOutcome,
  MINUTE,
} from "../ui/supergoal.mjs";

const T0 = new Date(2026, 11, 11, 22, 0, 0).getTime(); // 22:00 local
const say = (body) => ({ role: "assistant", body });

test("reads the model's status line", () => {
  assert.equal(
    verdict(say("Built it.\n\nSUPERGOAL: DONE — all 12 cases pass")).kind,
    "done",
  );
  const w = verdict(
    say(
      "Started the CFD run.\nSUPERGOAL: WAIT 45 — simpleFoam, log at 04_cfd/log.simpleFoam",
    ),
  );
  assert.deepEqual([w.kind, w.minutes], ["wait", 45]);
  assert.equal(verdict(say("**SUPERGOAL: WAIT 2h — FEA sweep**")).minutes, 120);
  assert.deepEqual(verdict(say("SUPERGOAL: WAIT 30 minutes — log")), {
    kind: "wait",
    minutes: 30,
    note: "log",
  });
  assert.deepEqual(verdict(say("SUPERGOAL: WAIT 1.5 hours — log")), {
    kind: "wait",
    minutes: 90,
    note: "log",
  });
  assert.equal(
    verdict(say("SUPERGOAL: BLOCKED — which motor do you want?")).kind,
    "blocked",
  );
  assert.equal(
    verdict(say("Some progress, forgot the line.")).kind,
    "continue",
  );
  const limit = verdict({
    role: "assistant",
    error:
      "The ChatGPT user has reached their Subscription Sharing usage limit. Ask the user to try again after their usage limit resets.",
  });
  assert.equal(limit.kind, "limit");
  assert.equal(
    verdict({ role: "assistant", error: "Stopped" }).kind,
    "stopped",
  );
  assert.equal(
    verdict({ role: "assistant", error: "ECONNRESET" }).kind,
    "error",
  );
});

test("waits out usage limits without spending anything", () => {
  const goal = { model: "openai/gpt-6.3-astra", retry: 20, round: 3 };
  // No reset time in the error: retry on the interval.
  const a = plan(
    goal,
    { kind: "limit", note: "Subscription Sharing usage limit" },
    T0,
  );
  assert.equal(a.state, "limited");
  assert.equal(a.wakeAt, T0 + 20 * MINUTE);
  // The user said "next time in 4 hours".
  const b = plan(
    { ...goal, resumeAt: T0 + 240 * MINUTE },
    { kind: "limit", note: "usage limit" },
    T0,
  );
  assert.equal(b.wakeAt, T0 + 240 * MINUTE);
  // The provider gave a time: one minute after it.
  const c = plan(
    goal,
    {
      kind: "limit",
      note: "You have hit your ChatGPT usage limit. Try again in ~42 min.",
    },
    T0,
  );
  assert.equal(c.wakeAt, T0 + 43 * MINUTE);
  // Never later than the stop time.
  const d = plan(
    { ...goal, stopAt: T0 + 5 * MINUTE },
    { kind: "limit", note: "usage limit" },
    T0,
  );
  assert.equal(d.state, "done");
  assert.equal(d.wakeAt, undefined);
});

test("deadlines hold across waits, delayed dispatch, errors, limits and fallback", () => {
  const g = { stopAt: T0 + 5 * MINUTE, pause: 5 };
  for (const outcome of [
    { kind: "wait", minutes: 45 },
    { kind: "continue" },
    { kind: "error" },
    { kind: "limit" },
  ]) {
    const next = plan(g, outcome, T0);
    assert.equal(next.state, "done");
    assert.match(next.note, /stop time/);
    assert.equal(next.wakeAt, undefined);
  }
  assert.equal(
    plan({ ...g, fallback: "other" }, { kind: "limit" }, T0).state,
    "ready",
  );
  assert.equal(
    plan({ ...g, pause: 0 }, { kind: "wait", minutes: 4 }, T0).wakeAt,
    T0 + 4 * MINUTE,
  );
  assert.equal(stopReason(g, g.stopAt - 1), "");
  assert.match(stopReason(g, g.stopAt), /stop time/);
  assert.equal(plan(g, { kind: "stopped" }, g.stopAt).state, "paused");
  assert.equal(plan(g, { kind: "blocked" }, g.stopAt).state, "blocked");
});

test("round cap covers WAIT and every retry path without overriding a final result", () => {
  const g = { round: 5, maxRounds: 5, fallback: "other" };
  for (const kind of ["wait", "continue", "limit", "error"]) {
    const next = plan(g, { kind, minutes: 10 }, T0);
    assert.equal(next.state, "done");
    assert.match(next.note, /5 rounds/);
  }
  assert.equal(plan(g, { kind: "done", note: "success" }, T0).note, "success");
  assert.match(stopReason(g, T0), /5 rounds/);
});

test("hands rounds to the fallback while the main model rests", () => {
  const goal = {
    model: "openai/gpt-6.3-astra",
    fallback: "claude-code/opus",
    retry: 30,
    lastModel: "openai/gpt-6.3-astra",
  };
  const p = plan(goal, { kind: "limit", note: "usage limit" }, T0);
  assert.equal(p.state, "ready");
  assert.equal(p.primaryAt, T0 + 30 * MINUTE);
  const g = { ...goal, ...p };
  assert.equal(modelFor(g, T0 + MINUTE), "claude-code/opus");
  assert.equal(modelFor(g, T0 + 31 * MINUTE), "openai/gpt-6.3-astra");
  // Fallback limited too: sleep until the main model is expected back.
  const q = plan(
    { ...g, lastModel: "claude-code/opus" },
    { kind: "limit", note: "rate limit" },
    T0 + 2 * MINUTE,
  );
  assert.equal(q.state, "limited");
  assert.equal(q.wakeAt, T0 + 30 * MINUTE);
});

test("paces rounds, sleeps for simulations, stops when told", () => {
  assert.equal(plan({ round: 1 }, { kind: "continue" }, T0).state, "ready");
  const paced = plan({ round: 1, pause: 10 }, { kind: "continue" }, T0);
  assert.deepEqual([paced.state, paced.wakeAt], ["sleeping", T0 + 10 * MINUTE]);
  const sim = plan(
    { round: 1 },
    { kind: "wait", minutes: 45, note: "CFD" },
    T0,
  );
  assert.deepEqual([sim.state, sim.wakeAt], ["sleeping", T0 + 45 * MINUTE]);
  assert.equal(
    plan({ round: 40, maxRounds: 40 }, { kind: "continue" }, T0).state,
    "done",
  );
  assert.equal(
    plan({ round: 2, stopAt: T0 - 1 }, { kind: "continue" }, T0).state,
    "done",
  );
  assert.equal(
    plan({ round: 2 }, { kind: "blocked", note: "?" }, T0).state,
    "blocked",
  );
  assert.equal(
    plan({ round: 2, errors: 2 }, { kind: "error", note: "x" }, T0).state,
    "blocked",
  );
  assert.equal(
    plan({ round: 2 }, { kind: "error", note: "x" }, T0).state,
    "sleeping",
  );
});

test("understands the times people type", () => {
  assert.equal(when("4h", T0), T0 + 240 * MINUTE);
  assert.equal(when("in 90m", T0), T0 + 90 * MINUTE);
  assert.equal(when("4h 30m", T0), T0 + 270 * MINUTE);
  const at = new Date(when("16:47", T0));
  assert.deepEqual(
    [at.getDate(), at.getHours(), at.getMinutes()],
    [12, 16, 47],
  ); // already past today → tomorrow
  const pm = new Date(when("4:47 pm", T0));
  assert.equal(pm.getHours(), 16);
  const tomorrow = new Date(when("tomorrow 23:30", T0));
  assert.deepEqual([tomorrow.getDate(), tomorrow.getHours()], [12, 23]);
  assert.equal(when("soonish", T0), null);
  assert.equal(
    resetHint("Try again in 3 hours 10 minutes.", T0),
    T0 + 190 * MINUTE,
  );
  assert.equal(resetHint("retry in 30s", T0), T0 + 30000);
  assert.equal(resetHint("Nothing useful here", T0), null);
});

test("round prompts carry the goal and the protocol", () => {
  const goal = { goal: "Tune the animation", orchestration: true };
  const first = protocol(goal, 1);
  assert.match(first, /^Tune the animation/);
  assert.match(first, /SUPERGOAL: WAIT <minutes>/);
  assert.match(first, /implement_parallel/);
  assert.match(
    protocol(goal, 4, { kind: "wait", note: "CFD run" }),
    /round 4\. You asked to wait \(CFD run\)/,
  );
  assert.match(
    describe({ state: "limited", wakeAt: T0 + 65 * MINUTE }, T0),
    /1 h 5 min/,
  );
});

test("persistent explorer never stops on DONE, supports unlimited rounds, and still obeys stop time and BLOCKED", () => {
  const g = {
    goal: "Explore UI & visuals",
    persistent: true,
    maxRounds: 0,
    round: 50,
    pause: 0,
  };
  assert.equal(stopReason(g, T0), "");
  // DONE rolls over into a fresh ready round
  const next = plan(g, { kind: "done", note: "finished v1" }, T0);
  assert.equal(next.state, "ready");
  assert.match(next.note, /planning next angle/);
  // Stop time and BLOCKED still halt safely
  assert.match(stopReason({ ...g, stopAt: T0 }, T0), /stop time/);
  assert.equal(
    plan(g, { kind: "blocked", note: "need permission" }, T0).state,
    "blocked",
  );
  // Protocol explicitly tells model never to emit DONE and to try visual/vision/new angles
  const r1 = protocol(g, 1);
  assert.match(r1, /PERSISTENT EXPLORER MODE/);
  assert.match(r1, /image vision/);
  assert.doesNotMatch(r1, /SUPERGOAL: DONE —/);
  const r2 = protocol(g, 2, { kind: "done", note: "v1" });
  assert.match(r2, /do NOT stop/);
});

test("orchestrated and persistent waits wake on a 12m in-between research pulse", () => {
  const orch = { goal: "Run M2", round: 1, orchestration: true };
  const pulsed = plan(
    orch,
    { kind: "wait", minutes: 55, note: "ouro-m2-v2 running" },
    T0,
  );
  assert.deepEqual(
    [pulsed.state, pulsed.wakeAt],
    ["sleeping", T0 + 12 * MINUTE],
  );
  assert.match(pulsed.note, /In-between check in 12m/);
  // Explicit opt-out keeps the full sleep window.
  const quiet = plan(
    orch,
    {
      kind: "wait",
      minutes: 45,
      note: "strictly wait — no independent work left",
    },
    T0,
  );
  assert.equal(quiet.wakeAt, T0 + 45 * MINUTE);
  // Follow-up wait prompt directs concrete in-between research work instead of idle polling.
  const wp = protocol(orch, 2, { kind: "wait", note: "ouro-m2-v2 running" });
  assert.match(wp, /in-between task/i);
  assert.match(wp, /do NOT sit idle/i);
});

test("tracks living checkpoints and staggered simulation slots", () => {
  const body = `Progress:\n- [x] Verify baseline parity\n- [>] Audit dropout gate\n- [ ] Test held-out concept split\n- [!] Wait on missing seed`;
  const cps = parseCheckpoints(body);
  assert.deepEqual(checkpointSummary(cps), {
    done: 1,
    total: 4,
    active: "Audit dropout gate",
    blocked: 1,
  });
  const desc = describe(
    {
      state: "running",
      round: 3,
      checkpoints: cps,
      simulations: [{ marker: "a" }, { marker: "b" }],
    },
    T0,
  );
  assert.match(desc, /Working on: Audit dropout gate/);
  assert.match(desc, /1\/4 checkpoints/);
  assert.match(desc, /2\/4 sims/);
  const wake = overlapOutcome(
    { kind: "done" },
    [
      {
        marker: "slow",
        log: "slow.log",
        label: "slow",
        until: T0 + 30 * MINUTE,
      },
      {
        marker: "fast",
        log: "fast.log",
        label: "fast",
        until: T0 + 5 * MINUTE,
      },
    ],
    T0,
  );
  assert.equal(wake.marker, "fast");
  assert.equal(wake.minutes, 5);
});
