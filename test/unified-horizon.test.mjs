import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createTeamRun, initialStrategy, totals } from "../desktop/team.mjs";
import { checkpoint, protocol, plan, verdict } from "../ui/supergoal.mjs";
import esbuild from "esbuild";

async function loadCrewModule() {
  const src = fs.readFileSync("ui/crew.jsx", "utf8");
  const out = esbuild.buildSync({
    stdin: { contents: src, resolveDir: process.cwd() + "/ui", loader: "jsx" },
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    external: ["react", "./components", "./crew.css"],
  }).outputFiles[0].text;
  const modUrl =
    "data:text/javascript;base64," +
    Buffer.from(out.replace(/import\s+['"]\.\/crew\.css['"];?/g, "")).toString(
      "base64",
    );
  // Export defaultsFor and modeName cleanly using pure source eval fallback if externals fail.
  try {
    return await import(modUrl);
  } catch {
    const fnSrc = src
      .slice(
        src.indexOf("export const modeName"),
        src.indexOf("function Model("),
      )
      .replaceAll("export const ", "const ")
      .replaceAll("export function ", "function ");
    return new Function(`${fnSrc}; return { modeName, defaultsFor };`)();
  }
}

test("defaultsFor creates one unified automatic Ship config with smart model roles", async () => {
  const { defaultsFor, modeName } = await loadCrewModule();
  const models = [
    { key: "swift/muse-glimmer-team" },
    { key: "claude-code/haiku" },
    { key: "claude-code/opus" },
    { key: "antigravity/gemini-helium-high" },
  ];
  const cfg = defaultsFor(models, "antigravity/gemini-helium-high");
  assert.equal(cfg.strategy, "auto");
  assert.equal(modeName(cfg), "Auto");
  assert.equal(cfg.worker, "swift/muse-glimmer-team");
  assert.equal(cfg.research, "claude-code/haiku");
  assert.equal(cfg.advisor, "antigravity/gemini-helium-high");
  assert.equal(cfg.king, "claude-code/opus");
  assert.deepEqual(cfg.advisors, [
    "antigravity/gemini-helium-high",
    "claude-code/opus",
  ]);

  // Single-model fallback stays valid and never produces undefined routes.
  const single = defaultsFor(
    [{ key: "openai/gpt-6.3-astra" }],
    "openai/gpt-6.3-astra",
  );
  assert.equal(single.strategy, "auto");
  assert.equal(single.worker, "openai/gpt-6.3-astra");
  assert.equal(single.research, "openai/gpt-6.3-astra");
  assert.equal(single.advisor, "openai/gpt-6.3-astra");
  assert.equal(single.king, "openai/gpt-6.3-astra");
});

test("unified auto mode routes regular turns and multi-checkpoint overnight goals seamlessly", () => {
  // Explicit opt-out respected.
  assert.equal(
    initialStrategy("just edit foo.js, no delegation please", 0),
    "manual",
  );
  // Trivial chatter skips overhead.
  assert.equal(initialStrategy("hi", 0), "manual");
  // Substantive regular task auto-engages Advisor.
  assert.equal(
    initialStrategy("refactor the scheduler to avoid head-of-line blocking", 0),
    "advisor",
  );
  // Long-horizon overnight goal rounds:
  // Round 1 with North Star -> pivot (research + advisor + king)
  assert.equal(
    initialStrategy("next checkpoint", 1, { hasNorthStar: true }),
    "pivot",
  );
  // Round 1 without North Star -> council
  assert.equal(
    initialStrategy("next checkpoint", 1, { hasNorthStar: false }),
    "council",
  );
  // Rounds 2, 3 -> fluid (cycles research/audit/king)
  assert.equal(
    initialStrategy("continue checkpoint", 2, { hasNorthStar: true }),
    "fluid",
  );
  assert.equal(
    initialStrategy("continue checkpoint", 3, { hasNorthStar: true }),
    "fluid",
  );
  // Every 4th checkpoint -> automatic King North-Star drift check!
  assert.equal(
    initialStrategy("continue checkpoint", 4, { hasNorthStar: true }),
    "king",
  );
  assert.equal(
    initialStrategy("continue checkpoint", 8, { hasNorthStar: true }),
    "king",
  );
  assert.equal(
    initialStrategy("continue checkpoint", 12, { hasNorthStar: true }),
    "king",
  );
});

test("20-checkpoint long-horizon simulation validates unified auto mode, always-on North Star, all roles, drift check, and live hot-swap", async () => {
  const northStar =
    "Build introspective self-access model beating public Bayes on locked M2 gate with zero leakage.";
  const cfg = {
    strategy: "auto",
    worker: "swift/muse-glimmer-team",
    research: "claude-code/haiku",
    advisor: "antigravity/gemini-helium-high",
    king: "claude-code/opus",
    advisors: ["antigravity/gemini-helium-high", "claude-code/opus"],
    count: 3,
    budget: 24,
    thinking: "auto",
  };
  let goal = {
    round: 0,
    persistent: true,
    orchestration: true,
    goal: northStar,
    northStar,
    model: "antigravity/gemini-helium-high",
    fallback: "claude-code/opus",
  };
  const roleSeen = new Set();
  const seenPrompts = [];
  const connected = new Set([
    cfg.worker,
    cfg.research,
    cfg.advisor,
    cfg.king,
    "claude-code/sonnet",
  ]);
  let totalReports = [];

  for (let round = 1; round <= 20; round++) {
    const promptText = `Checkpoint ${round}: advance next experiment while keeping 4 slots saturated.`;
    const strategy = initialStrategy(promptText, round, { hasNorthStar: true });
    assert.ok(strategy !== "manual", `round ${round} must stay active`);

    const teamRun = createTeamRun(cfg, {
      northStar,
      history: totalReports,
      signal: new AbortController().signal,
      confirm: async () => {},
      save: () => {},
      validateModel: (k) => connected.has(k),
      run: async (tasks) => {
        for (const t of tasks) {
          roleSeen.add(t.role);
          seenPrompts.push({ round, role: t.role, task: t.task });
          // Every role ALWAYS receives the North Star anchor!
          assert.match(t.task, /NORTH STAR/);
          assert.match(t.task, /locked M2 gate/);
        }
        return {
          results: tasks.map((t) => ({
            target: t.target,
            role: t.role,
            ok: true,
            ms: 10,
            metrics: { output: 24 },
            report:
              t.role === "king"
                ? round === 8
                  ? "VERDICT: ADJUST\n- Restore M2 control before next sweep."
                  : "VERDICT: ON_COURSE\n- Aligned with locked M2 gate."
                : t.role === "auditor"
                  ? "PASS\n- Zero leakage on split."
                  : `- Verified checkpoint ${round} evidence.`,
          })),
        };
      },
    });

    // Mid-horizon live hot-swap on round 10 without stopping anything.
    if (round === 10) {
      const swap = teamRun.setRoutes({ research: "claude-code/sonnet" });
      assert.equal(swap.ok, true);
      assert.equal(swap.swapped[0].to, "claude-code/sonnet");
      cfg.research = "claude-code/sonnet";
    }

    const res = await teamRun.campaign({ strategy, question: promptText });
    assert.equal(
      res.state,
      "done",
      `round ${round} strategy=${strategy} failed`,
    );
    assert.equal(
      totals(res.reports).slopCount,
      0,
      `round ${round} produced slop`,
    );
    totalReports = [...totalReports, ...res.reports];

    const body = `**EVIDENCE:** cp=${round} | gate=locked seed=${round} delta=+0.0${round % 9}\nSUPERGOAL: CONTINUE — advance cp ${round + 1}`;
    const nextState = checkpoint(
      goal,
      verdict({ role: "assistant", body }),
      body,
    );
    goal = { ...goal, ...nextState, round };
    assert.equal(goal.stalls, 0);
    assert.match(protocol(goal, round + 1, goal.outcome), /locked M2 gate/);
    assert.equal(plan(goal, goal.outcome).state, "ready");
  }

  // Verify ALL four ship roles participated automatically with zero mode switching.
  assert.ok(roleSeen.has("advisor"), "advisor never ran");
  assert.ok(roleSeen.has("researcher"), "researcher never ran");
  assert.ok(roleSeen.has("auditor"), "auditor never ran");
  assert.ok(roleSeen.has("king"), "king never ran");
  assert.ok(
    seenPrompts.some((p) => p.round === 8 && p.role === "king"),
    "round 8 drift check missing",
  );
  assert.ok(
    totalReports.some(
      (r) => r.role === "researcher" && r.target === "claude-code/sonnet",
    ),
    "hot-swapped researcher never ran",
  );
});

test("UI enforces single automatic Ship toggle and zero-popup Goal button", () => {
  // Compare code, not formatting.
  const source = (file) =>
    fs.readFileSync(file, "utf8").replaceAll('"', "'").replace(/:\s+/g, ":");
  const appSrc = source("ui/app.jsx");
  const crewSrc = source("ui/crew.jsx");
  assert.ok(
    appSrc.includes("useSaved('defaultAdvisor', true)"),
    "Ship must default ON",
  );
  const quickFn = appSrc.slice(
    appSrc.indexOf("function quickStartGoal()"),
    appSrc.indexOf("const dark ="),
  );
  assert.ok(
    !quickFn.includes("show('supergoal')"),
    "Goal button must never open a popup screen",
  );
  assert.ok(
    !appSrc.includes("onClick={()=>show('ship')}"),
    "Ship header chip must toggle directly, not open a mode picker",
  );
  assert.ok(
    crewSrc.includes("strategy:'auto'"),
    "defaultsFor must use unified auto strategy",
  );
  assert.ok(
    !crewSrc.includes("const modes={"),
    "CrewFields must not expose confusing separate mode grid",
  );
  assert.ok(
    /supergoals\.goals\.find\(\s*\(?x\)? => x\.id && x\.id === current\.id && x\.state !== 'done'/.test(
      appSrc,
    ),
    "Goal button lookup must check x.state, not g.state",
  );
  assert.ok(
    !/const\s+([a-zA-Z_$][\w$]*)\s*=\s*supergoals\.goals\.find\(\s*([a-zA-Z_$][\w$]*)\s*=>[^;]*\b\1\.state\b/.test(
      appSrc,
    ),
    "No TDZ self-reference in supergoals.goals.find",
  );
});
