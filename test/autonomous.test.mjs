import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { openTeamBridge } from "../desktop/team-bridge.mjs";
import {
  initialStrategy,
  createTeamRun,
  campaignTools,
  totals,
} from "../desktop/team.mjs";
import { delegateTasks, workerTier } from "../desktop/delegate.mjs";
import { workerThinking } from "../desktop/local-worker.mjs";
const team = { worker: "w", research: "r", advisor: "a", count: 2, budget: 12 };
function setup(overrides = {}, opts = {}) {
  const controller = new AbortController(),
    calls = [],
    approvals = [];
  let active = 0,
    peak = 0;
  const run = async (tasks, signal, schedule) => ({
    results: await Promise.all(
      tasks.map((t) =>
        schedule(async () => {
          active++;
          peak = Math.max(peak, active);
          calls.push(t);
          try {
            await delay(5, null, { signal });
            return {
              target: t.target,
              role: t.role,
              ok: true,
              report: t.role + " evidence",
              metrics: { input: 100, output: 9, cacheRead: 5 },
              ms: 5,
            };
          } finally {
            active--;
          }
        }),
      ),
    ),
  });
  const session = createTeamRun(
    { ...team, ...overrides },
    {
      signal: controller.signal,
      confirm: async (_, args) => {
        approvals.push(args);
      },
      save: () => {},
      run,
      ...opts,
    },
  );
  return { session, controller, calls, approvals, peak: () => peak };
}
test("auto triage skips trivial requests, continuation and explicit campaigns", () => {
  for (const [q, want] of [
    ["hello", "manual"],
    ["investigate and design an experiment", "council"],
    ["check for leakage", "audit"],
    ["independent proposals", "team"],
    ["second opinion", "advisor"],
    ["investigate", "research"],
    ["broad survey", "wide"],
    ["deep research", "deep"],
    ["call team_campaign with strategy advisor", "manual"],
    ["no agents, research this", "manual"],
  ])
    assert.equal(initialStrategy(q), want);
  assert.equal(initialStrategy("research", 3), "fluid");
});
test("lead can choose all strategies, including multiple in one turn and override effort/route", async () => {
  const { session, calls } = setup({ budget: 32 });
  const [campaign, control] = campaignTools({ team: session });
  for (const [strategy, n] of Object.entries({
    advisor: 1,
    research: 1,
    audit: 1,
    team: 2,
    council: 3,
    wide: 4,
    deep: 4,
  })) {
    const { details } = await campaign.execute(1, {
      strategy,
      question: "objective",
      thinking: "high",
    });
    assert.equal(details.reports.length, n);
    assert.equal(details.state, "done");
  }
  assert.equal(calls.at(-1).role, "synthesizer");
  assert.match(calls.at(-1).handoff, /experimenter evidence/);
  assert.ok(calls.every((t) => t.thinking === "high"));
  const x = await session.campaign({
    strategy: "advisor",
    route: "worker",
    question: "critique",
    thinking: "low",
  });
  assert.equal(x.reports[0].target, "w");
  assert.equal(calls.at(-1).thinking, "low");
  const { details: u } = await control.execute(2, { action: "usage" });
  assert.equal(u.remaining, 15);
  assert.equal(u.reportedTokens, 17 * 114);
});
test("parallel campaigns share worker slots; one join; deduplication and hard budget", async () => {
  const { session, peak, approvals } = setup({ budget: 8 });
  const a = { strategy: "wide", question: "x", background: true };
  const first = await session.campaign(a);
  const second = await session.campaign({ ...a, question: "y" });
  assert.equal((await session.campaign(a)).reused, true);
  await assert.rejects(session.campaign({ ...a, fresh: true }), /calls left/);
  for (const j of [first, second])
    assert.equal(
      (await session.control({ action: "join", id: j.id })).state,
      "done",
    );
  assert.equal(peak(), 2);
  assert.equal(approvals.length, 2);
  assert.equal(session.usage().remaining, 0);
  assert.equal(
    (await session.campaign({ ...a, background: false })).reused,
    true,
  );
});
test("stop and cancel propagate, invalid routes and approval denial fail closed", async () => {
  const { session, controller } = setup();
  await assert.rejects(
    session.campaign({
      strategy: "advisor",
      route: "elsewhere",
      question: "q",
    }),
  );
  const a = await session.campaign({
    strategy: "deep",
    question: "q",
    background: true,
  });
  assert.equal(
    (await session.control({ action: "cancel", id: a.id })).state,
    "cancelled",
  );
  const b = await session.campaign({
    strategy: "deep",
    question: "new",
    background: true,
  });
  controller.abort();
  assert.equal(
    (await session.control({ action: "join", id: b.id })).state,
    "cancelled",
  );
  assert.equal(session.reports.length, 0);
  const denied = setup(
    {},
    {
      confirm: async () => {
        throw Error("denied");
      },
    },
  );
  await assert.rejects(
    denied.session.campaign({ strategy: "research", question: "private" }),
    /denied/,
  );
  assert.equal(denied.calls.length, 0);
  assert.equal(denied.session.usage().reserved, 0);
});
test("a failed first stage never triggers imaginary synthesis; partial tokens are not treated as free", async () => {
  const { session } = setup(
    {},
    {
      run: async (tasks) => ({
        results: tasks.map((t) => ({ ...t, ok: false, error: "no data" })),
      }),
    },
  );
  const a = await session.campaign({ strategy: "deep", question: "q" });
  assert.equal(a.state, "failed");
  assert.equal(a.reports.length, 1);
  assert.equal(a.reports[0].report, "no data");
  assert.equal(totals(a.reports).unmetered, 1);
});
test("CLI bridge executes only campaigns or status and closes the per-turn socket", async () => {
  const { session } = setup();
  const bridge = await openTeamBridge(session);
  const ask = async (...args) =>
    JSON.parse(
      (
        await promisify(execFile)(process.execPath, [
          "desktop/team-bridge.mjs",
          bridge.socket,
          ...args,
        ])
      ).stdout,
    );
  try {
    const j = await ask(
      "advisor",
      "low",
      "compare alternatives",
      "--background",
    );
    assert.equal((await ask("join", j.id)).state, "done");
    assert.equal((await ask("usage")).remaining, 11);
    assert.match((await ask("other", "auto", "question")).error, /strategy/);
  } finally {
    await bridge.close();
  }
  assert.equal(existsSync(bridge.socket), false);
});
test("per-task adaptive effort and telemetry reach the worker; fixed high stays fixed", async () => {
  const model = { reasoning: true };
  const seen = [];
  const out = await delegateTasks({
    cwd: process.cwd(),
    available: new Map([["swift/demo", model]]),
    tasks: ["researcher", "advisor", "architect"].map((role, i) => ({
      role,
      target: "swift/demo",
      task: "compare",
      thinking: i === 2 ? "high" : "auto",
    })),
    modelRunner: async ({ thinking, metrics, model, tier }) => {
      seen.push([thinking, tier, workerThinking(model, tier, false, thinking)]);
      metrics.output = 10;
      return "test";
    },
  });
  assert.deepEqual(seen, [
    ["auto", "fast", "low"],
    ["auto", "deep", "high"],
    ["high", "deep", "high"],
  ]);
  assert.equal(totals(out.results).reportedTokens, 30);
  assert.throws(() => workerTier("invalid"));
  assert.equal(
    workerThinking({ reasoning: false }, "deep", false, "high"),
    "off",
  );
});
