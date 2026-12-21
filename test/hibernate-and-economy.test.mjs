import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  hibernationState,
  nextWakeDelay,
  shouldPollQuota,
  hasLocalGpuJob,
  shouldFreezeScenery,
  sceneryBudget,
} from "../ui/hibernate.mjs";
import { contextWindow, installAdaptive } from "../desktop/adaptive.mjs";
import { protocol, MINUTE } from "../ui/supergoal.mjs";
import { handoff } from "../desktop/cli.mjs";
import { fixture } from "./fixture.mjs";

test("hibernation state machine, exact-wake scheduler and quota gating", () => {
  // Never sleeps while jobs are active
  assert.deepEqual(
    hibernationState({
      activeJobs: 1,
      hidden: true,
      sinceActivity: 999999,
      manual: true,
    }),
    {
      sleeping: false,
      reason: "busy",
      nextCheckMs: null,
    },
  );
  // Manual hibernation works when idle
  assert.equal(hibernationState({ manual: true }).sleeping, true);
  // Hidden transitions to sleep quickly
  const hiding = hibernationState({
    hidden: true,
    sinceActivity: 1000,
    hiddenMs: 5000,
  });
  assert.equal(hiding.sleeping, false);
  assert.equal(hiding.nextCheckMs, 4000);
  assert.equal(
    hibernationState({ hidden: true, sinceActivity: 5000, hiddenMs: 5000 })
      .sleeping,
    true,
  );
  // Unfocused sleeps after idleMs; focused after 2*idleMs
  assert.equal(
    hibernationState({ focused: false, sinceActivity: 120000 }).sleeping,
    true,
  );
  assert.equal(
    hibernationState({ focused: true, sinceActivity: 120000 }).sleeping,
    false,
  );
  assert.equal(
    hibernationState({ focused: true, sinceActivity: 240000 }).sleeping,
    true,
  );
  // Disabled never auto-sleeps
  assert.equal(
    hibernationState({ enabled: false, hidden: true, sinceActivity: 999999 })
      .sleeping,
    false,
  );

  // Exact-wake scheduler: zero timers when no goals wait
  const T0 = 1000000;
  assert.equal(nextWakeDelay([], T0), null);
  assert.equal(
    nextWakeDelay(
      [{ state: "done" }, { state: "paused" }, { state: "running" }],
      T0,
    ),
    null,
  );
  assert.equal(nextWakeDelay([{ state: "ready", wakeAt: T0 - 10 }], T0), 0);
  assert.equal(
    nextWakeDelay([{ state: "sleeping", wakeAt: T0 + 12000 }], T0),
    12000,
  );
  assert.equal(
    nextWakeDelay([{ state: "sleeping", wakeAt: T0 + 20 * MINUTE }], T0, 60000),
    60000,
  );

  // Quota polling stops when sleeping or hidden
  assert.equal(shouldPollQuota({ sleeping: true, lastAt: 0, now: T0 }), false);
  assert.equal(shouldPollQuota({ hidden: true, lastAt: 0, now: T0 }), false);
  assert.equal(
    shouldPollQuota({
      sleeping: false,
      hidden: false,
      lastAt: T0 - 30000,
      now: T0,
    }),
    false,
  );
  assert.equal(
    shouldPollQuota({
      sleeping: false,
      hidden: false,
      lastAt: T0 - 200000,
      now: T0,
    }),
    true,
  );

  // WebGL scenery freezes completely when any local GPU model, supervisor, or orchestrated worker runs
  assert.equal(hasLocalGpuJob([]), false);
  assert.equal(
    hasLocalGpuJob([{ opts: { model: "claude-code/haiku" } }]),
    false,
  );
  assert.equal(hasLocalGpuJob([{ opts: { model: "swift/qwen4-gufo" } }]), true);
  assert.equal(
    hasLocalGpuJob([
      { opts: { model: "claude-code/haiku", supervisor: "swift/qwen4-gufo" } },
    ]),
    true,
  );
  assert.equal(
    hasLocalGpuJob([
      {
        opts: {
          model: "claude-code/haiku",
          orchestration: true,
          agents: [{ model: "swift/qwen4-team" }],
        },
      },
    ]),
    true,
  );
  // Scenery stays smoothly active everywhere (including conversations, unfocused windows, and local GPU jobs)
  assert.equal(
    shouldFreezeScenery({ local: true, live: true, focused: true }),
    false,
  );
  assert.equal(
    shouldFreezeScenery({ local: false, live: true, focused: true }),
    false,
  );
  assert.equal(
    shouldFreezeScenery({ still: true, live: true, focused: true }),
    true,
  );
  assert.equal(shouldFreezeScenery({ live: false, focused: false }), true);

  // Budgets stay fluid while cutting GPU cost via bounded resolution and balanced cadence
  assert.deepEqual(
    sceneryBudget({ local: true, hero: true, quality: "high" }),
    { maxPixels: 520000, fps: 15 },
  );
  const convEco = sceneryBudget({
    hero: false,
    quality: "eco",
    chatOpacity: 86,
  });
  const convAuto = sceneryBudget({
    hero: false,
    quality: "auto",
    chatOpacity: 86,
  });
  const convGlass = sceneryBudget({
    hero: false,
    quality: "auto",
    chatOpacity: 68,
  });
  const convUnfocused = sceneryBudget({
    hero: false,
    quality: "auto",
    focused: false,
    chatOpacity: 86,
  });
  const heroEco = sceneryBudget({ hero: true, quality: "eco" });
  const heroAuto = sceneryBudget({ hero: true, quality: "auto" });
  const heroHigh = sceneryBudget({ hero: true, quality: "high" });
  const cinemaHigh = sceneryBudget({
    hero: true,
    cinema: true,
    quality: "high",
  });
  assert.equal(convEco.fps, 20);
  assert.equal(convAuto.fps, 30);
  assert.equal(convGlass.fps, 30);
  assert.equal(convUnfocused.fps, 20);
  assert.equal(heroEco.fps, 20);
  assert.equal(heroAuto.fps, 30);
  assert.equal(heroHigh.fps, 60);
  assert.equal(cinemaHigh.fps, 60);
  assert.ok(convUnfocused.maxPixels < convAuto.maxPixels);
  assert.ok(
    convEco.maxPixels < convAuto.maxPixels &&
      convAuto.maxPixels < convGlass.maxPixels &&
      convGlass.maxPixels === heroEco.maxPixels &&
      heroEco.maxPixels < heroAuto.maxPixels &&
      heroAuto.maxPixels < heroHigh.maxPixels &&
      heroHigh.maxPixels < cinemaHigh.maxPixels,
  );
});

test("adaptive fixes: lean 1000-char excerpt, recall_output folding, ./path normalization and initialCache", async () => {
  const mk = (toolName, text, toolCallId) => ({
    role: "toolResult",
    toolName,
    toolCallId,
    isError: false,
    content: [{ type: "text", text }],
  });
  // 1000-char output compresses in lean mode (previously skipped due to 600+450 overlap)
  const msgs = [
    mk("read", "a".repeat(1000)),
    mk("recall_output", "b".repeat(1500)),
    ...Array.from({ length: 12 }, (_, i) => mk("read", String(i).repeat(3500))),
  ];
  const leanView = contextWindow(() => [], true).project(msgs, 32768);
  assert.ok(
    leanView.messages[0].content[0].text.length < 1000,
    "lean excerpt shrinks 1000-char output",
  );
  assert.match(
    leanView.messages[1].content[0].text,
    /Historical recall_output/,
    "recall_output folds when stale",
  );

  // ./path normalization matches reverseDelta
  const pair = [
    {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "c1",
          name: "read",
          arguments: { path: "./app.js" },
        },
      ],
    },
    mk("read", "x".repeat(3000) + "OLD" + "y".repeat(3000), "c1"),
    {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "c2",
          name: "read",
          arguments: { path: "app.js" },
        },
      ],
    },
    mk("read", "x".repeat(3000) + "NEW" + "y".repeat(3000), "c2"),
  ];
  const d = contextWindow(() => []).project(pair, 192000, 0);
  assert.match(d.messages[1].content[0].text, /previous middle="OLD"/);

  // initialCache carried into installAdaptive preserves hot cache across user turns
  const model = { id: "m", provider: "local", contextWindow: 192000 };
  const session = {
    agent: {
      prepareRequest: async (r) => ({
        ...r,
        model,
        thinkingLevel: "medium",
        context: { messages: pair },
      }),
    },
    model,
    subscribe: () => {},
    thinkingLevel: "medium",
    supportsThinking: () => true,
    getAvailableThinkingLevels: () => ["low", "medium", "high"],
  };
  const archive = contextWindow(() => []);
  installAdaptive(session, archive, true, () => {}, 0.9);
  const prepared = await session.agent.prepareRequest({});
  assert.equal(
    prepared.context.messages[1].content[0].text,
    pair[1].content[0].text,
    "high initialCache skips reverseDelta churn",
  );
});

test("supergoal follow-up rounds and lean CLI handoff save tokens", () => {
  const goal = {
    goal:
      "Optimize aerodynamics and verify all 18 CalculiX structural cases " +
      "details ".repeat(40),
    orchestration: true,
  };
  const r1 = protocol(goal, 1);
  const r2 = protocol(goal, 2, {
    kind: "continue",
    note: "check mesh convergence",
  });
  assert.ok(
    r2.length < r1.length * 0.3,
    `Expected compact round 2 (${r2.length}) vs round 1 (${r1.length})`,
  );
  assert.match(r2, /Supergoal round 2/);
  assert.match(r2, /check mesh convergence/);

  const hist = [
    { role: "user", content: "U".repeat(8000) },
    {
      role: "assistant",
      content: [
        { type: "text", text: "A".repeat(6000) },
        {
          type: "toolCall",
          name: "bash",
          arguments: { command: "x".repeat(400) },
        },
      ],
    },
    {
      role: "toolResult",
      toolName: "bash",
      content: [{ type: "text", text: "R".repeat(500) }],
    },
  ];
  const full = handoff({
    messages: hist,
    prompt: "next",
    cwd: "/tmp",
    budget: 80000,
    lean: false,
  });
  const lean = handoff({
    messages: hist,
    prompt: "next",
    cwd: "/tmp",
    budget: 80000,
    lean: true,
  });
  assert.ok(
    lean.length < full.length * 0.65,
    `Expected lean handoff (${lean.length}) < 65% of full (${full.length})`,
  );
});

test(
  "engine keeps system prompt cache-stable across turns and skips repeated Antigravity context on resume",
  { skip: process.platform === "win32", timeout: 30000 },
  async (t) => {
    const f = await fixture();
    const agyLog = join(f.home, "agy-args.jsonl");
    await writeFile(
      join(f.home, "bin", "agy"),
      `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv[2] === "models") { console.log("gemini-4-hydrogen-low\\tGemini 4 Hydrogen (Low)"); process.exit(0); }
const rl = require("node:readline").createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  fs.appendFileSync(${JSON.stringify(agyLog)}, JSON.stringify({ argv: process.argv.slice(2), stdin: line }) + "\\n");
  console.log(JSON.stringify({ event: "init", conversation_id: "conv-1" }));
  console.log(JSON.stringify({ event: "step_update", step_update: { step_type: "agent_response", text_delta: "ok", state: "DONE" } }));
  console.log(JSON.stringify({ event: "result", result: { status: "SUCCESS", conversation_id: "conv-1", response: "ok", usage: { input_tokens: 100, output_tokens: 12, cache_read_tokens: 80 } } }));
});
`,
      { mode: 0o755 },
    );
    const child = spawn(process.execPath, ["desktop/engine.mjs"], {
      env: f.env,
      stdio: ["pipe", "pipe", "inherit"],
    });
    const pending = new Map();
    let seq = 0;
    const call = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
      });
    createInterface({ input: child.stdout }).on("line", (line) => {
      const m = JSON.parse(line);
      if (m.event) return;
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(Error(m.error));
      else p.resolve(m.result);
    });
    t.after(async () => {
      child.stdin.end();
      await f.close();
    });

    const init = await call("init");
    const local = await call("discover", { port: f.port });
    const model = local.models.find((m) => m.id === "studio-test").key;

    // Session 1 captures a project memory
    await call("run", {
      cwd: init.base,
      mode: "chat",
      model,
      level: "off",
      lean: true,
      prompt: "How do we build the glider carbon spar?",
      memory: "Pinned invariant",
    });

    // Session 2: Turn 1 recalls memory; Turn 2 asks a follow-up that matches the same memory
    const s2t1 = await call("run", {
      cwd: init.base,
      mode: "chat",
      model,
      level: "off",
      lean: true,
      prompt: "Tell me about glider carbon spar construction",
      memory: "Pinned invariant",
    });
    const s2t2 = await call("run", {
      id: s2t1.id,
      cwd: init.base,
      mode: "chat",
      model,
      level: "off",
      lean: true,
      prompt: "And confirm the glider carbon spar detail",
      memory: "Pinned invariant",
    });
    const sys1 = f.requests[1].messages.find(
      (m) => m.role === "system",
    )?.content;
    const sys2 = f.requests[2].messages.find(
      (m) => m.role === "system",
    )?.content;
    assert.equal(
      sys1,
      sys2,
      "system prompt must remain byte-identical across turns even with memory recall",
    );
    assert.doesNotMatch(
      sys1,
      /Recalled project memory/,
      "recalled memory must not mutate system prompt",
    );
    const memMsgsTurn2 = f.requests[2].messages.filter(
      (m) =>
        typeof m.content === "string" &&
        m.content.includes("Recalled project memory"),
    );
    assert.ok(
      memMsgsTurn2.length <= 1,
      "already-recalled memory must not be duplicated on Turn 2",
    );

    // Hibernate RPC works cleanly
    const hib = await call("hibernate", { idleMinutes: 5, unloadLocal: false });
    assert.equal(hib.idleMinutes, 5);

    // Antigravity resumed turn omits repeated <workspace-context> when mode/instructions unchanged
    const agyKey = init.models.find(
      (m) => m.key === "antigravity/gemini-4-hydrogen-low",
    )?.key;
    assert.ok(agyKey, "fixture agy model discovered");
    const a1 = await call("run", {
      cwd: init.base,
      mode: "plan",
      model: agyKey,
      level: "off",
      lean: true,
      prompt: "first check",
    });
    // Antigravity input_tokens is fresh input; cache_read_tokens is separate (100 fresh + 80 cache + 12 out = 192)
    const meter1 = a1.rows.at(-1).meter;
    // Only aggregate result usage was supplied, not a step context measurement.
    assert.deepEqual(meter1, {
      input: 100,
      output: 12,
      cacheRead: 80,
      cacheWrite: 0,
      cli: true,
      calls: 1,
      warm: false,
    });
    assert.equal(a1.usage, undefined);
    assert.equal(a1.rows.at(-1).tokens, 192);
    const a2 = await call("run", {
      id: a1.id,
      cwd: init.base,
      mode: "plan",
      model: agyKey,
      level: "off",
      lean: true,
      prompt: "second check",
    });
    assert.equal(
      a2.rows.at(-1).meter.warm,
      true,
      "resumed warm CLI turn reports warm=true",
    );
    await call("run", {
      id: a1.id,
      cwd: init.base,
      mode: "code",
      model: agyKey,
      level: "off",
      lean: true,
      prompt: "third check in code mode",
    });
    const calls = (await readFile(agyLog, "utf8"))
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.equal(calls.length, 3);
    const contentOf = (c) => JSON.parse(c.stdin.trim()).message.content;
    assert.ok(
      calls[0].argv.includes("--input-format") &&
        calls[0].argv.includes("--disable-slash-commands"),
      "uses stream-json stdin and disables slash commands in lean mode",
    );
    assert.match(
      contentOf(calls[0]),
      /<workspace-context>/,
      "first turn sends workspace-context",
    );
    assert.doesNotMatch(
      contentOf(calls[0]),
      /locate_symbol|project_map/,
      "CLI lean prompt omits Pi-only tool names",
    );
    assert.doesNotMatch(
      contentOf(calls[1]),
      /<workspace-context>/,
      "resumed same-mode turn omits repeated workspace-context",
    );
    assert.match(
      contentOf(calls[2]),
      /<workspace-context>/,
      "mode change refreshes workspace-context",
    );

    // CLI /compact writes a real compaction entry and resets CLI conversation cleanly
    const compacted = await call("run", {
      id: a1.id,
      cwd: init.base,
      mode: "plan",
      model: agyKey,
      level: "off",
      compact: true,
    });
    assert.ok(
      compacted.rows.some((r) => r.role === "summary"),
      "CLI compact adds a summary row",
    );

    // Antigravity models support vision natively by saving attached images to temp files for read_file
    const agyInfo = init.models.find((m) => m.key === agyKey);
    assert.equal(
      agyInfo.vision,
      true,
      "Antigravity must advertise vision support",
    );
    const tinyPng =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    await call("run", {
      cwd: init.base,
      mode: "plan",
      model: agyKey,
      level: "off",
      lean: true,
      prompt: "Look at this",
      images: [{ type: "image", mimeType: "image/png", data: tinyPng }],
    });
    const callsAfterImg = (await readFile(agyLog, "utf8"))
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.match(
      contentOf(callsAfterImg.at(-1)),
      /uad-images.*\.png.*Call read_file/,
      "Antigravity receives saved image path for read_file",
    );
  },
);
