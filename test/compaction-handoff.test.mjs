import test from "node:test";
import assert from "node:assert/strict";
import {
  SessionManager,
  estimateTokens,
} from "@earendil-works/pi-coding-agent";
import {
  prepareCompaction,
  estimateProjectedContextTokens,
} from "../node_modules/@earendil-works/pi-coding-agent/dist/core/compaction/compaction.js";
import {
  assistantMessage,
  cliHandoffManager,
  transcript,
} from "../desktop/cli.mjs";
import { compactionSettings } from "../desktop/adaptive.mjs";
import { contextUsage } from "../ui/session-view.mjs";

const prompt = (content) => ({ role: "user", content, timestamp: Date.now() });
const neon = (n, stopped = false) =>
  assistantMessage("antigravity", {
    text: "a short reply",
    usage: { input_tokens: n },
    context: 436061,
    internalCalls: 36,
    stopped,
  });
const measure = (sm) =>
  estimateProjectedContextTokens(sm.buildSessionProjection(), sm.getBranch())
    .tokens;
const prepare = (sm) =>
  prepareCompaction(sm.getBranch(), { keepRecentTokens: 16 })?.tokensBefore;

test("interrupted Neon handoff: SDK preflight, projection and manual preparation ignore cumulative usage", () => {
  const sm = SessionManager.inMemory();
  sm.appendMessage(prompt("first turn ".repeat(120)));
  sm.appendMessage(neon(27286000));
  sm.appendMessage(prompt("next turn ".repeat(50)));
  sm.appendMessage(neon(30742934, true));
  sm.appendModelChange("openai", "test");
  sm.appendCustomMessageEntry("notice", "handoff", false);
  const original = JSON.stringify(sm.getEntries());
  const messages = sm.buildSessionContext().messages;
  const tokens = messages.reduce((n, m) => n + estimateTokens(m), 0);
  const last = messages.findLastIndex((m) => m.role === "assistant");
  const preflight = messages
    .slice(0, last + 1)
    .reduce((n, m) => n + estimateTokens(m), 0);
  assert.ok(measure(sm) > 27000000);
  assert.ok(prepare(sm) > 27000000);
  const view = cliHandoffManager(sm, estimateTokens);
  assert.equal(
    view.buildSessionContext().messages[last].usage.totalTokens,
    preflight,
  );
  assert.equal(measure(view), tokens);
  assert.equal(prepare(view), tokens);
  assert.equal(JSON.stringify(sm.getEntries()), original);
  assert.equal(
    sm.buildSessionContext().messages[last].usage.totalTokens,
    30742934,
  );
  // Advancing the branch must invalidate the view and trust genuine Pi usage.
  const id = view.appendMessage({
    ...neon(3456),
    api: "openai-responses",
    provider: "openai",
  });
  assert.equal(measure(view), 3456);
  assert.equal(view.getLeafId(), id);
  view.appendCompaction("retained facts", id, 3456);
  assert.ok(measure(view) < 3456);
  assert.ok(
    view
      .buildSessionContext()
      .messages.some((m) => m.role === "compactionSummary"),
  );
});

test("never clamp a genuinely large transcript to the handoff budget", () => {
  const sm = SessionManager.inMemory();
  assert.equal(cliHandoffManager(sm, estimateTokens), sm);
  sm.appendMessage(prompt("long ".repeat(90000)));
  sm.appendMessage(neon(100));
  assert.ok(measure(cliHandoffManager(sm, estimateTokens)) > 80000);
});

test("CLI context gauge rejects missing and impossible measurements even below aggregate thresholds", () => {
  const model = { key: "agy", window: 1000000 };
  const meter = { cli: true, input: 100000, output: 500, calls: 10 };
  const session = {
    model: model.key,
    rows: [{ meter }],
    usage: { tokens: 27000000, contextWindow: model.window },
  };
  assert.equal(contextUsage(session, model), null);
  meter.context = 27000000;
  assert.equal(contextUsage(session, model), null);
  meter.context = 10000;
  assert.equal(contextUsage(session, model).percent, 1);
});

test("large-window compaction budget does not trigger at ~7% context", () => {
  const lean = compactionSettings(1050000, true);
  const full = compactionSettings(1050000, false);
  assert.equal(1050000 - lean.reserveTokens, 320000);
  assert.equal(1050000 - full.reserveTokens, 480000);
  assert.ok(lean.keepRecentTokens >= 24000);
  assert.ok(full.keepRecentTokens >= 40000);
  const mid = compactionSettings(128000, true);
  assert.ok(128000 - mid.reserveTokens >= 100000);
  const small = compactionSettings(32000, true);
  assert.ok(small.reserveTokens >= 8000 && small.reserveTokens <= 16384);
});

test("transcript preserves opening user request under tight budget and blank entries", () => {
  const messages = [
    { role: "unknown", content: "ignored" },
    { role: "user", content: "ORIGINAL_TASK: build the widget with tests" },
    ...Array.from({ length: 20 }, (_, i) => ({
      role: "assistant",
      content: `Step ${i} `.repeat(120),
    })),
    { role: "user", content: "continue the work" },
  ];
  const out = transcript(messages, 4000, true);
  assert.ok(out.includes("ORIGINAL_TASK: build the widget with tests"));
  assert.ok(out.includes("continue the work"));
  assert.ok(out.includes("earlier entries omitted"));
});
