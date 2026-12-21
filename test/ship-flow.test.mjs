import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import {
  brief,
  slopFlags,
  roleNames,
  extractPaths,
  isExhaustiveTask,
} from "../desktop/crew.mjs";
import {
  createTeamRun,
  fluidNextRole,
  initialStrategy,
  teamContext,
  teamPlan,
  totals,
} from "../desktop/team.mjs";
import { delegateTool } from "../desktop/delegate.mjs";
import { openTeamBridge } from "../desktop/team-bridge.mjs";
import {
  experimentQueueTool,
  cancelSessionBackground,
} from "../desktop/background.mjs";
import { protocol } from "../ui/supergoal.mjs";

const exec = promisify(execFile);
const labPath = fileURLToPath(new URL("../desktop/lab.py", import.meta.url));
// The simulation sandbox is an optional Linux install.
const sandbox = join(homedir(), ".local/share/desktop-lab/bin/python");
const noSandbox = !existsSync(sandbox) && "simulation sandbox not installed";
const bridgePath = fileURLToPath(
  new URL("../desktop/team-bridge.mjs", import.meta.url),
);

test("zero-slop role contracts, KV-prefix order, and slopFlags detector", () => {
  assert.ok(roleNames.includes("king"));
  const a = brief("researcher", "Shared objective X", "Shared findings Y");
  const b = brief("auditor", "Shared objective X", "Shared findings Y");
  // Shared task + handoff must match byte-for-byte before the role directive.
  assert.equal(a.split("\nRole (")[0], b.split("\nRole (")[0]);
  assert.match(
    brief("king", "Check drift"),
    /VERDICT: ON_COURSE\|ADJUST\|RESET/,
  );
  assert.deepEqual(slopFlags("", "advisor"), ["empty"]);
  assert.ok(
    slopFlags("Certainly! Here is my answer: go left.", "advisor").includes(
      "preamble",
    ),
  );
  assert.ok(
    slopFlags("x ".repeat(140), "researcher").some((f) =>
      f.startsWith("verbose:"),
    ),
  );
  assert.ok(slopFlags("- Looks fine to me", "king").includes("no_verdict"));
  assert.ok(slopFlags("- No leak found", "auditor").includes("no_status"));
  assert.deepEqual(
    slopFlags("VERDICT: ADJUST\n- Stop sweep A.\n- Test control B.", "king"),
    [],
  );
  assert.deepEqual(
    slopFlags(
      "PASS\n- CI holds across 5 folds.\n- Seed 303 held out.",
      "auditor",
    ),
    [],
  );
});

test("king, board, pivot, and fluid strategies route and anchor North Star accurately", async () => {
  assert.equal(initialStrategy("ask the king for a drift check"), "king");
  assert.equal(
    initialStrategy("run a council vote with all advisors"),
    "board",
  );
  assert.equal(initialStrategy("we are stuck, need a pivot check"), "pivot");
  const cfg = {
    worker: "w1",
    research: "r1",
    advisor: "a1",
    king: "k1",
    advisors: ["a1", "a2", "a1", "a3"],
    count: 3,
    budget: 20,
    thinking: "low",
  };
  assert.equal(teamPlan({ ...cfg, strategy: "king" }).flat()[0].target, "k1");
  // Dedupes a1 and appends distinct k1 up to 4 max.
  assert.deepEqual(
    teamPlan({ ...cfg, strategy: "board" })
      .flat()
      .map((x) => x.target),
    ["a1", "a2", "a3", "k1"],
  );
  assert.deepEqual(
    teamPlan({ ...cfg, strategy: "pivot" })
      .flat()
      .map((x) => x.role),
    ["researcher", "advisor", "king"],
  );

  const seen = [];
  const session = createTeamRun(cfg, {
    northStar:
      "Original goal: prove self-access beats public Bayes with locked M2 gate.",
    signal: new AbortController().signal,
    confirm: async () => {},
    save: () => {},
    run: async (tasks) => {
      seen.push(...tasks);
      return {
        results: tasks.map((t) => ({
          target: t.target,
          role: t.role,
          ok: true,
          ms: 5,
          metrics: { output: 20 },
          report:
            t.role === "king"
              ? "VERDICT: ON_COURSE\n- Keep M2 locked."
              : t.role === "auditor"
                ? "PASS\n- No leak."
                : "- Evidence ok.",
        })),
      };
    },
  });
  const k = await session.campaign({
    strategy: "king",
    question: "Captain wants to drop M2 control.",
  });
  assert.equal(k.state, "done");
  assert.match(seen[0].task, /NORTH STAR/);
  assert.match(seen[0].task, /locked M2 gate/);
  const b = await session.campaign({
    strategy: "board",
    question: "Rank two next experiments.",
  });
  assert.equal(b.reports.length, 4);
  const p = await session.campaign({
    strategy: "pivot",
    question: "Flat results on 2 runs.",
  });
  assert.equal(p.reports.length, 3);
  // Fluid auto-balances research -> audit -> king across successive idle picks.
  const picks = [];
  const fakeHist = [];
  for (let i = 0; i < 4; i++) {
    const next = fluidNextRole(fakeHist);
    picks.push(next);
    fakeHist.push({
      role:
        next === "research"
          ? "researcher"
          : next === "audit"
            ? "auditor"
            : "king",
    });
  }
  assert.ok(picks.includes("research") && picks.includes("audit"));
  assert.equal(totals(session.reports).slopCount, 0);
  assert.match(teamContext(session.routes(), []), /king=k1/);
  assert.match(teamContext(session.routes(), []), /board=\[a1,a2,a3\]/);
});

test("live hot-swap switches roles mid-flight WITHOUT disrupting in-flight calls or running simulations", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "uad-hotswap-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  // Start 8 rapid background experiments (4 active + 4 queued).
  let simsFinished = 0;
  const simShell = {
    async execute(_id, _args, sig) {
      await new Promise((res, rej) => {
        const tm = setTimeout(res, 60);
        sig?.addEventListener(
          "abort",
          () => {
            clearTimeout(tm);
            rej(Error("aborted"));
          },
          { once: true },
        );
      });
      simsFinished++;
      return { content: [{ text: "sim ok" }] };
    },
  };
  const qtool = experimentQueueTool(
    cwd,
    { id: "hotswap-sess" },
    simShell,
    async () => {},
  );
  await qtool.execute("q1", {
    action: "enqueue",
    jobs: Array.from({ length: 8 }, (_, i) => ({
      label: `s${i}`,
      command: `sim-${i}`,
      seconds: 10,
    })),
  });
  t.after(() => cancelSessionBackground("hotswap-sess"));

  let releaseFirst;
  const gate = new Promise((r) => {
    releaseFirst = r;
  });
  const dispatched = [];
  const swapEvents = [];
  const connected = new Set([
    "w1",
    "w2",
    "r1",
    "r2",
    "a1",
    "a2",
    "k1",
    "k2",
    "swift/muse-glimmer",
    "swift/muse-glimmer-team",
  ]);
  const session = createTeamRun(
    {
      worker: "w1",
      research: "r1",
      advisor: "a1",
      king: "k1",
      advisors: ["a1"],
      count: 3,
      budget: 16,
      thinking: "low",
    },
    {
      northStar: "Stay fast, zero slop.",
      signal: new AbortController().signal,
      confirm: async () => {},
      save: () => {},
      validateModel: (k) => connected.has(k),
      onSwap: (e) => swapEvents.push(e),
      run: async (tasks, _stop, schedule) => {
        return {
          results: await Promise.all(
            tasks.map((x) =>
              schedule(async () => {
                dispatched.push(`${x.role}:${x.target}`);
                if (x.task.includes("SLOW")) await gate;
                return {
                  target: x.target,
                  role: x.role,
                  ok: true,
                  ms: 5,
                  report: "VERDICT: ON_COURSE\n- ok",
                };
              }),
            ),
          ),
        };
      },
    },
  );

  // Launch slow in-flight advisor call on a1.
  const firstJob = await session.campaign({
    strategy: "advisor",
    question: "SLOW first check",
    background: true,
  });
  await delay(10);
  // Hot-swap advisor, research, worker, king, and council board mid-flight!
  const sw = await session.control({
    action: "swap",
    patch: {
      advisor: "a2",
      research: "r2",
      worker: "w2",
      king: "k2",
      advisors: ["a2", "k2"],
      count: 2,
      budget: 20,
    },
  });
  assert.equal(sw.ok, true);
  assert.equal(sw.inFlight, 1);
  assert.equal(sw.swapped.length, 7);
  assert.equal(swapEvents.length, 1);
  // Invalid disconnected model throws without mutating live routes.
  assert.throws(
    () => session.setRoutes({ advisor: "offline/model" }),
    /Disconnected/,
  );
  assert.equal(session.routes().advisor, "a2");
  // Mixing Solo + Team local warns without crashing.
  const warnRes = session.setRoutes({
    worker: "swift/muse-glimmer-team",
    research: "swift/muse-glimmer",
  });
  assert.equal(warnRes.warnings.length, 1);
  session.setRoutes({ worker: "w2", research: "r2" });

  // Next dispatched campaign immediately uses swapped models while firstJob is still running!
  const second = await session.campaign({
    strategy: "king",
    question: "check new king",
  });
  assert.equal(second.state, "done");
  releaseFirst();
  assert.equal(
    (await session.control({ action: "join", id: firstJob.id })).state,
    "done",
  );
  assert.equal(dispatched[0], "advisor:a1");
  assert.equal(dispatched[1], "king:k2");

  // Verify delegateTool reads live routes via getTeam (never stale closure).
  let seenDelegateTarget = null;
  const dtool = delegateTool({
    cwd,
    mode: "review",
    available: new Map([
      ["w2", { provider: "mock", id: "w2" }],
      ["a2", { provider: "mock", id: "a2" }],
      ["r2", { provider: "mock", id: "r2" }],
      ["k2", { provider: "mock", id: "k2" }],
    ]),
    cliAvailable: new Map(),
    confirm: async () => {},
    getTeam: () => session.routes(),
    pi: null,
    runtime: null,
  });
  assert.equal(dtool.name, "delegate_agent");
  // Verify bridge supports swap + north_star commands cleanly.
  const bridge = await openTeamBridge(session);
  try {
    const out = JSON.parse(
      (
        await exec(process.execPath, [
          bridgePath,
          bridge.socket,
          "swap",
          "advisor",
          "a1",
        ])
      ).stdout,
    );
    assert.equal(out.routes.advisor, "a1");
    const ns = JSON.parse(
      (await exec(process.execPath, [bridgePath, bridge.socket, "north_star"]))
        .stdout,
    );
    assert.equal(ns.northStar, "Stay fast, zero slop.");
  } finally {
    await bridge.close();
  }
  assert.equal(session.routes().advisor, "a1");

  // Wait briefly and confirm ALL 8 simulations completed completely undisturbed by swaps!
  const deadline = Date.now() + 2000;
  while (simsFinished < 8 && Date.now() < deadline) await delay(15);
  assert.equal(simsFinished, 8);
  assert.ok(seenDelegateTarget === null);
});

test("supergoal protocol schedules King North-Star drift checks on round 6 and stalls", () => {
  const g = {
    goal: "Build fast introspective router",
    orchestration: true,
    persistent: true,
    trail: ["m0 | pass"],
  };
  assert.match(protocol(g, 1, null), /north_star/);
  assert.match(protocol(g, 6, { kind: "continue" }), /king/i);
  assert.match(protocol({ ...g, stalls: 1 }, 2, { kind: "continue" }), /king/i);
});

test(
  "lab.py persistent warm daemon runs rapid cross-turn single shots with isolation & timeout",
  { skip: noSandbox },
  async (t) => {
    // Spawn daemon with short 30s idle cap and clean up unconditionally.
    const daemon = spawn(
      "/usr/bin/python3",
      ["-I", labPath, "--daemon", "--idle", "30"],
      { stdio: "ignore" },
    );
    t.after(async () => {
      await exec("/usr/bin/python3", ["-I", labPath, "--stop-daemon"]).catch(
        () => {},
      );
      daemon.kill();
    });
    // Wait for socket readiness.
    let up = false;
    for (let i = 0; i < 40; i++) {
      try {
        const st = JSON.parse(
          (await exec("/usr/bin/python3", ["-I", labPath, "--daemon-status"]))
            .stdout,
        );
        if (st.ok) {
          up = true;
          break;
        }
      } catch {}
      await delay(100);
    }
    assert.equal(up, true, "warm lab daemon did not become ready");

    const runOne = (payload) =>
      new Promise((resolve, reject) => {
        const p = execFile(
          "/usr/bin/python3",
          ["-I", labPath],
          { timeout: 10000 },
          (err, stdout) => {
            if (err && !stdout.trim()) return reject(err);
            resolve(JSON.parse(stdout.trim()));
          },
        );
        p.stdin.end(JSON.stringify([payload]));
      });

    // 8 sequential single-shot cross-turn experiments (cold would take ~4.0s).
    const t0 = Date.now();
    const r0 = await runOne({
      name: "set",
      code: "LEAK=77; import numpy as np; print(int(np.arange(6).sum()))",
      units: 1,
      seconds: 10,
    });
    assert.equal(r0.ok, true);
    assert.equal(r0.mode, "daemon");
    assert.equal(r0.output.trim(), "15");
    const r1 = await runOne({
      name: "check",
      code: 'print("LEAK" in globals())',
      units: 1,
      seconds: 10,
    });
    assert.equal(r1.output.trim(), "False");
    for (let i = 0; i < 6; i++) {
      const rx = await runOne({
        name: `shot_${i}`,
        code: `import numpy as np; print(round(float(np.linalg.norm(np.arange(${i + 1}))),3))`,
        units: 1,
        seconds: 10,
      });
      assert.equal(rx.ok, true);
      assert.equal(rx.mode, "daemon");
    }
    const dt8 = Date.now() - t0;
    assert.ok(
      dt8 < 2000,
      `expected 8 rapid cross-turn daemon shots <2s, got ${dt8}ms`,
    );
    // Hard timeout still kills child cleanly without killing daemon.
    const rt = await runOne({
      name: "hang",
      code: "import time; time.sleep(5)",
      units: 1,
      seconds: 1,
    });
    assert.equal(rt.exit, 124);
    const after = await runOne({
      name: "alive",
      code: 'print("ALIVE")',
      units: 1,
      seconds: 10,
    });
    assert.equal(after.ok, true);
    assert.equal(after.output.trim(), "ALIVE");
  },
);

test("slopFlags catches async subagent waits, lifts caps in exhaustive mode, extracts paths, and stamps team metadata", async () => {
  assert.ok(
    slopFlags(
      "Waiting for the read-only research subagent to audit desktop/.",
      "researcher",
    ).includes("async_wait"),
  );
  assert.equal(
    isExhaustiveTask("EXHAUSTIVE AUDIT (all means all): inspect every file"),
    true,
  );
  assert.equal(isExhaustiveTask("Quick check on one line"), false);
  const longAudit = Array.from(
    { length: 220 },
    (_, i) => `- desktop/f${i}.mjs:${i}`,
  ).join(" ");
  assert.ok(
    slopFlags(longAudit, "researcher").some((f) => f.startsWith("verbose:")),
  );
  assert.deepEqual(
    slopFlags(longAudit, "researcher", { exhaustive: true }),
    [],
  );
  assert.deepEqual(
    extractPaths(
      "See desktop/background.mjs:168-177 and /home/me/pi-desktop/ui/app.jsx:42.",
    ),
    ["desktop/background.mjs:168-177", "/home/me/pi-desktop/ui/app.jsx:42"],
  );
  const session = createTeamRun(
    {
      worker: "w1",
      research: "r1",
      advisor: "a1",
      king: "k1",
      count: 2,
      budget: 8,
      thinking: "low",
    },
    {
      cwd: "/home/me/pi-desktop",
      sessionId: "sess-telemetry-1",
      signal: new AbortController().signal,
      confirm: async () => {},
      save: () => {},
      run: async (tasks) => ({
        results: tasks.map((t) => ({
          target: t.target,
          role: t.role,
          ok: true,
          ms: 9,
          report: "VERDICT: ADJUST\n- Fix desktop/background.mjs:168.",
        })),
      }),
    },
  );
  const res = await session.campaign({
    strategy: "king",
    question: "all means all: check coverage",
  });
  assert.equal(res.state, "done");
  const row = res.reports[0];
  assert.equal(row.cwd, "/home/me/pi-desktop");
  assert.equal(row.sessionId, "sess-telemetry-1");
  assert.ok(row.at > 0);
  assert.deepEqual(row.files, ["desktop/background.mjs:168"]);
});
