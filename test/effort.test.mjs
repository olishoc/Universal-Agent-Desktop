import test from "node:test";
import assert from "node:assert/strict";
import { effortFor, presetFor, currentTier, nextTier } from "../ui/effort.mjs";

test("Muse Auto budgets small tasks, keeps warm prefixes, and respects manual controls", () => {
  const m = {
    provider: "swift",
    id: "muse-glimmer",
    reasoning: true,
    levels: ["off", "low", "medium", "high", "xhigh"],
  };
  assert.equal(effortFor(m, "auto", "hello"), "low");
  assert.equal(effortFor(m, "auto", "Make a little game"), "medium");
  assert.equal(effortFor(m, "auto", "Fais un petit jeu"), "medium");
  const prior = {
    role: "assistant",
    model: m.id,
    provider: m.provider,
    inference: { level: "medium" },
  };
  assert.equal(effortFor(m, "auto", "ok", [prior]), "medium");
  assert.equal(
    effortFor(m, "auto", "ok", [{ ...prior, model: "qwen4-gufo" }]),
    "low",
  );
  assert.equal(
    effortFor(m, "auto", "Debug an intermittent deadlock", [], 1),
    "high",
  );
  assert.equal(
    effortFor(m, "low", "Debug an intermittent deadlock", [], 1),
    "low",
  );
  assert.equal(effortFor(m, "xhigh", "hello"), "xhigh");
});

test("Swift effort changes never switch resident models or solo/team capacity", () => {
  const models = [
    "muse-glimmer",
    "muse-glimmer-team",
    "qwen4-gufo",
    "qwen4-team",
  ].map((id) => ({
    provider: "swift",
    id,
    key: `swift/${id}`,
    reasoning: true,
    levels: ["low", "high"],
  }));
  for (const { key } of models)
    for (const [tier, level] of [
      ["fast", "low"],
      ["balanced", "auto"],
      ["deep", "high"],
    ])
      assert.deepEqual(presetFor(models, key, tier), { model: key, level });
});

test("adaptive effort is bounded by model support, manual choices and last turn", () => {
  const model = { reasoning: true, levels: ["off", "low", "medium", "high"] };
  const task = (s, rows = []) => effortFor(model, "auto", s, rows);
  assert.equal(task("bonjour"), "off");
  assert.equal(task("rename this file"), "low");
  assert.equal(task("implement a game"), "medium");
  assert.equal(task("debug a race condition"), "high");
  const errors = [{ role: "user" }, { failed: true }, { failed: true }];
  assert.equal(task("continue", errors), "high");
  assert.equal(task("continue", [...errors, { role: "user" }]), "low");
  assert.equal(effortFor(model, "low", "architecture", errors), "low");
  assert.equal(
    effortFor({ ...model, levels: ["low"] }, "auto", "architecture"),
    "low",
  );
  assert.equal(effortFor({ reasoning: false }, "auto", "debug"), "off");
  assert.equal(
    effortFor(
      model,
      "auto",
      "1. Refactor engine\n2. Add benchmarks\n3. Verify all tests",
      [],
      1,
    ),
    "high",
  );
  assert.equal(
    effortFor(model, "auto", "```js\nfoo()\n```\ndebug why foo fails"),
    "high",
  );
});

test("presetFor switches fast, balanced and deep cleanly per provider", () => {
  const models = [
    {
      key: "claude-code/opus",
      provider: "claude-code",
      id: "opus",
      reasoning: true,
      levels: ["low", "medium", "high"],
    },
    {
      key: "claude-code/sonnet",
      provider: "claude-code",
      id: "sonnet",
      reasoning: true,
      levels: ["low", "medium", "high"],
    },
    {
      key: "claude-code/haiku",
      provider: "claude-code",
      id: "haiku",
      reasoning: true,
      levels: ["low", "medium", "high"],
    },
    {
      key: "antigravity/gemini-4-neon-high",
      provider: "antigravity",
      id: "gemini-4-neon-high",
      reasoning: false,
      levels: ["off"],
    },
    {
      key: "antigravity/gemini-4-carbon-medium",
      provider: "antigravity",
      id: "gemini-4-carbon-medium",
      reasoning: false,
      levels: ["off"],
    },
    {
      key: "antigravity/gemini-4-hydrogen-low",
      provider: "antigravity",
      id: "gemini-4-hydrogen-low",
      reasoning: false,
      levels: ["off"],
    },
    {
      key: "openai/gpt-6.3-astra",
      provider: "openai",
      id: "gpt-6.3-astra",
      reasoning: true,
      levels: ["low", "medium", "high"],
    },
    {
      key: "openai/gpt-5.6-luna",
      provider: "openai",
      id: "gpt-5.6-luna",
      reasoning: true,
      levels: ["low", "medium", "high"],
    },
  ];
  assert.deepEqual(presetFor(models, "claude-code/opus", "fast"), {
    model: "claude-code/haiku",
    level: "low",
  });
  assert.deepEqual(presetFor(models, "claude-code/haiku", "balanced"), {
    model: "claude-code/sonnet",
    level: "medium",
  });
  assert.deepEqual(presetFor(models, "claude-code/haiku", "deep"), {
    model: "claude-code/opus",
    level: "high",
  });
  assert.deepEqual(
    presetFor(models, "antigravity/gemini-4-neon-high", "fast"),
    { model: "antigravity/gemini-4-hydrogen-low", level: "off" },
  );
  assert.deepEqual(
    presetFor(models, "antigravity/gemini-4-hydrogen-low", "balanced"),
    { model: "antigravity/gemini-4-carbon-medium", level: "off" },
  );
  assert.deepEqual(
    presetFor(models, "antigravity/gemini-4-hydrogen-low", "deep"),
    { model: "antigravity/gemini-4-neon-high", level: "off" },
  );
  assert.deepEqual(presetFor(models, "openai/gpt-6.3-astra", "fast"), {
    model: "openai/gpt-5.6-luna",
    level: "low",
  });
  assert.deepEqual(presetFor(models, "openai/gpt-5.6-luna", "deep"), {
    model: "openai/gpt-6.3-astra",
    level: "high",
  });
  assert.equal(currentTier(models[2], "low"), "fast");
  assert.equal(currentTier(models[0], "high"), "deep");
  assert.equal(currentTier(models[5], "off"), "fast");
  assert.equal(currentTier(models[3], "off"), "deep");
  assert.deepEqual(
    [nextTier("fast"), nextTier("balanced"), nextTier("deep")],
    ["balanced", "deep", "fast"],
  );
  const with56 = [
    {
      key: "claude-code/claude-opus-5-6",
      provider: "claude-code",
      id: "claude-opus-5-6",
      reasoning: true,
      levels: ["low", "medium", "high"],
    },
    ...models,
  ];
  assert.deepEqual(presetFor(with56, "claude-code/haiku", "deep"), {
    model: "claude-code/claude-opus-5-6",
    level: "high",
  });
  assert.equal(currentTier(with56[0], "high"), "deep");
});
