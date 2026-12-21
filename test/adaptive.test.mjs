import test from "node:test";
import assert from "node:assert/strict";
import {
  contextWindow,
  installAdaptive,
  controller,
  isPrefixSensitiveThinking,
  preferredLeanPrefixLevel,
  autoTemperatureForMuse,
} from "../desktop/adaptive.mjs";
import { desktopTools } from "../desktop/lab.mjs";
const result = (text, isError = false) => ({
  role: "toolResult",
  toolName: "read",
  isError,
  content: [{ type: "text", text }],
});

test("archive recovers exact branch-local slices after reload; keep recent outputs, failures and multimodal blocks", async () => {
  const body = "Z".repeat(5500) + "exact middle" + "A".repeat(4000);
  const messages = [
    { role: "user", content: "keep verbatim" },
    result(body),
    result("err".repeat(1300), true),
    {
      ...result("pic".repeat(1200)),
      content: [{ type: "image", data: "abc" }],
    },
    ...["a", "b", "c", "d"].map((c) => result(c.repeat(4300))),
  ];
  const branch = () => messages.map((message) => ({ message }));
  const view = contextWindow(branch).project(messages, 8192);
  assert.equal(view.count, 1);
  assert.equal(messages[1].content[0].text, body);
  const id = view.messages[1].content[0].text.match(/id=(\w+)/)[1];
  assert.equal(
    (
      await contextWindow(branch).tool.execute("", {
        id,
        offset: 5500,
        limit: 12,
      })
    ).content[0].text,
    "exact middle",
  );
  await assert.rejects(
    contextWindow(() => []).tool.execute("", { id }),
    /branch/,
  );
  for (const i of [0, 2, 3, 4, 5, 6, 7])
    assert.equal(view.messages[i], messages[i]);
  assert.equal(contextWindow(branch).project(messages, 192000).omitted, 0);
});

test("per-inference switching on tool feedback and model hints preserves fixed efforts", async () => {
  for (const auto of [true, false]) {
    const model = { id: "model", provider: "local", contextWindow: 8192 };
    let emit;
    const session = {
      agent: {
        prepareRequest: async (r) => ({
          ...r,
          model,
          thinkingLevel: "medium",
          context: { messages: [] },
        }),
      },
      model,
      subscribe: (f) => {
        emit = (message) => f({ type: "message_end", message });
      },
      thinkingLevel: "medium",
      supportsThinking: () => true,
      getAvailableThinkingLevels: () => ["low", "medium", "high"],
    };
    const policy = installAdaptive(session, null, auto, () => {});
    const levels = [];
    for (const [failure, hint] of [
      [null],
      [false],
      [false],
      [true],
      [true],
      [false],
      [false, "routine"],
      [false, "diagnose"],
    ]) {
      if (failure !== null) emit(result("test", failure));
      policy.suggest(hint);
      const p = await session.agent.prepareRequest({});
      levels.push(p.thinkingLevel);
      emit({
        role: "assistant",
        timestamp: levels.length,
        usage: { reasoning: 11 },
      });
    }
    assert.deepEqual(
      levels,
      auto
        ? ["medium", "low", "low", "medium", "high", "high", "low", "high"]
        : Array(8).fill("medium"),
    );
    assert.equal(policy.trace.length, 8);
    assert.equal(policy.trace[0].reasoning, 11);
  }
});

test("version deltas keep latest read exact and recover previous version", async () => {
  const read = (id, word) => [
    {
      role: "assistant",
      content: [
        { type: "toolCall", id, name: "read", arguments: { path: "app.js" } },
      ],
    },
    { ...result("a".repeat(3000) + word + "b".repeat(3000)), toolCallId: id },
  ];
  const rows = [...read("a", "OLD"), ...read("b", "NEW")];
  const archive = contextWindow(() => []);
  const view = archive.project(rows, 192000);
  assert.equal(view.messages.at(-1), rows.at(-1));
  const excerpt = view.messages[1].content[0].text;
  assert.match(excerpt, /previous middle="OLD"/);
  assert.equal(
    (await archive.tool.execute("", { id: excerpt.match(/id=(\w+)/)[1] }))
      .content[0].text,
    rows[1].content[0].text,
  );
  assert.equal(archive.project(rows, 192000, 0.9).count, 0);
});

test("economy trims first noisy result, preserves diagnostics and retrieves exact windows", async () => {
  const text =
    "x".repeat(5000) +
    "\nFAIL: something important\n" +
    "y".repeat(3000) +
    "needle" +
    "z".repeat(5000);
  const log = { ...result(text), toolName: "bash" };
  const a = contextWindow(() => [], true);
  const view = a.project([log], 196608);
  const excerpt = view.messages[0].content[0].text;
  assert.match(excerpt, /FAIL: something important/);
  assert.ok(view.omitted > 11000);
  const id = excerpt.match(/id=(\w+)/)[1];
  const match = await a.tool.execute("", { id, find: "needle", limit: 50 });
  assert.match(match.content[0].text, /needle/);
  assert.ok(match.content[0].text.length < 130);
  assert.equal(a.project([{ ...log, isError: true }], 196608).count, 0);
  assert.equal(contextWindow(() => []).project([log], 196608).count, 0);
  assert.equal(a.project([result(text)], 196608).count, 0);
});

test("bounded synthetic long session: compare transmitted text, do not estimate billing", () => {
  const messages = [];
  const archive = contextWindow(() => []);
  let raw = 0,
    projected = 0;
  for (let i = 0; i < 60; i++) {
    messages.push(
      { role: "user", content: "check " + i },
      result("file " + (i % 20) + "\n" + "x".repeat(8000)),
    );
    const p = archive.project(messages, 196608);
    const size = JSON.stringify(messages).length;
    raw += size;
    projected += JSON.stringify(p.messages).length;
    assert.equal(p.messages.at(-1), messages.at(-1));
  }
  assert.ok(projected < raw * 0.55);
  console.log({ raw, projected, reduction: 1 - projected / raw });
});

test("long sessions fold older write toolCall payloads and older PDF/text attachments with exact recall_output recovery", async () => {
  const pdfBody =
    "TITLE\n" +
    "chapter ".repeat(1500) +
    "SECRET-SPEC-99\n" +
    "appendix ".repeat(1200);
  const writeBody =
    "// generated\n" + "const x = 1;\n".repeat(1200) + "EXPORT_TOKEN=42;\n";
  const messages = [
    {
      role: "user",
      content: `Summarize this spec.\n\n--- Attached file: spec.pdf ---\n${pdfBody}\n--- End attachment ---`,
    },
    {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "w1",
          name: "write",
          arguments: { path: "out.js", content: writeBody },
        },
      ],
    },
    {
      role: "toolResult",
      toolCallId: "w1",
      toolName: "write",
      isError: false,
      content: [{ type: "text", text: "ok" }],
    },
    { role: "assistant", content: [{ type: "text", text: "Written." }] },
    { role: "user", content: "Now explain line 5." },
    { role: "assistant", content: [{ type: "text", text: "Latest reply" }] },
  ];
  const branch = () => messages.map((message) => ({ message }));
  const view = contextWindow(branch, true).project(messages, 32768);
  assert.ok(
    view.omitted > 30000,
    `expected >30k chars omitted, got ${view.omitted}`,
  );
  // User question kept verbatim; old attachment folded
  assert.match(view.messages[0].content, /^Summarize this spec\./);
  const attId = view.messages[0].content.match(
    /Historical attachment .*?id=([a-f0-9]{24})/,
  )[1];
  // Old write payload folded while preserving path
  const writeStub = view.messages[1].content[0].arguments.content;
  assert.match(writeStub, /Historical write .*?path=out\.js/);
  const writeId = writeStub.match(/id=([a-f0-9]{24})/)[1];
  // Original messages untouched
  assert.equal(messages[1].content[0].arguments.content, writeBody);
  // Fresh contextWindow recovers BOTH from session branch after reload!
  const reloaded = contextWindow(branch, true);
  const attHit = await reloaded.tool.execute("", {
    id: attId,
    find: "SECRET-SPEC-99",
    limit: 60,
  });
  assert.match(attHit.content[0].text, /SECRET-SPEC-99/);
  const writeHit = await reloaded.tool.execute("", {
    id: writeId,
    find: "EXPORT_TOKEN=42",
    limit: 60,
  });
  assert.match(writeHit.content[0].text, /EXPORT_TOKEN=42/);
});

test("controller breaks repeated tool loops, drops to low after verified green tests, and drops faster in lean mode", () => {
  const r = controller(["low", "medium", "high"], "medium", true);
  // 1 clean read-only shortcut drops to low in lean mode
  assert.deepEqual(
    r(
      [
        {
          role: "toolResult",
          toolName: "locate_symbol",
          isError: false,
          content: [{ type: "text", text: "ok" }],
        },
      ],
      undefined,
      "locate:a",
    ),
    ["low", "routine"],
  );
  // Repeating exact same call signature escalates to high to break loop
  assert.deepEqual(
    r(
      [
        {
          role: "toolResult",
          toolName: "locate_symbol",
          isError: false,
          content: [{ type: "text", text: "ok" }],
        },
      ],
      undefined,
      "locate:a",
    ),
    ["high", "break loop"],
  );
  // After loop window clears, passing bash tests drop to low
  r(
    [
      {
        role: "toolResult",
        toolName: "edit",
        isError: false,
        content: [{ type: "text", text: "ok" }],
      },
    ],
    undefined,
    "edit:x",
  );
  assert.deepEqual(
    r(
      [
        {
          role: "toolResult",
          toolName: "bash",
          isError: false,
          content: [{ type: "text", text: "# pass 42\n# fail 0" }],
        },
      ],
      undefined,
      "bash:test",
    ),
    ["low", "verified"],
  );
  // Low maxTokens model drops reasoning to off on failed write/edit instead of escalating to high truncation loop
  const small = controller(["off", "low", "high"], "low", true, true);
  assert.deepEqual(
    small(
      [
        {
          role: "toolResult",
          toolName: "write",
          isError: true,
          content: [{ type: "text", text: "invalid json" }],
        },
      ],
      undefined,
      "write:big",
    ),
    ["off", "output budget"],
  );
});

test("controller keeps high for planning and diagnosis, steps down for execution", () => {
  const res = (toolName, isError = false, text = "ok") => [
    {
      role: "toolResult",
      toolName,
      isError,
      content: [{ type: "text", text }],
    },
  ];
  const r = controller(["low", "medium", "high"], "high", false);
  assert.deepEqual(r([]), ["high", "initial"]);
  assert.deepEqual(r(res("write"), undefined, "w1"), ["medium", "after edit"]);
  assert.deepEqual(r(res("bash", false, "built"), undefined, "b1"), [
    "medium",
    "execute",
  ]);
  assert.deepEqual(r(res("bash", true, "FAIL"), undefined, "b2"), [
    "high",
    "failed check",
  ]);
  assert.deepEqual(r(res("bash", true, "FAIL"), undefined, "b3"), [
    "high",
    "diagnosis",
  ]);
  assert.deepEqual(r(res("edit"), undefined, "e1"), ["high", "diagnosis"]);
  assert.deepEqual(
    r(res("bash", false, "PASS\nexit code 0"), undefined, "b4"),
    ["low", "verified"],
  );
  const lean = controller(["low", "medium", "high"], "high", true);
  lean([]);
  assert.deepEqual(lean(res("edit"), undefined, "e"), ["low", "after edit"]);
});

test("Muse Auto escalates through Medium and High; manual Low stays Low", async () => {
  const model = {
    provider: "swift",
    id: "muse-glimmer",
    contextWindow: 262144,
    maxTokens: 16384,
    samplingParamsByThinkingLevel: Object.fromEntries(
      ["low", "medium", "high"].map((x) => [x, { reasoning_effort: x }]),
    ),
  };
  assert.equal(isPrefixSensitiveThinking(model), true);
  for (const auto of [true, false]) {
    let emit;
    const session = {
      model,
      thinkingLevel: "low",
      supportsThinking: () => true,
      getAvailableThinkingLevels: () => ["low", "medium", "high"],
      subscribe: (fn) => {
        emit = (m) => fn({ type: "message_end", message: m });
      },
      agent: {
        prepareRequest: async () => ({
          model,
          thinkingLevel: "low",
          context: { messages: [] },
        }),
      },
    };
    installAdaptive(session, null, auto, () => {}, 0.9, true);
    const seen = [];
    for (let i = 0; i < 5; i++) {
      seen.push((await session.agent.prepareRequest({})).thinkingLevel);
      emit({
        role: "assistant",
        timestamp: i + 1,
        usage: { input: 50, cacheRead: 900 },
      });
      emit({
        role: "toolResult",
        toolName: "read",
        isError: true,
        content: [{ type: "text", text: "missing" }],
      });
    }
    assert.deepEqual(
      seen,
      auto ? ["low", "low", "medium", "medium", "high"] : Array(5).fill("low"),
    );
  }
});

test("Gufo Auto keeps a stable prefix until two failed steps, then holds High", async () => {
  const gufoModel = {
    id: "qwen4-gufo",
    provider: "swift",
    contextWindow: 196608,
    maxTokens: 4096,
    samplingParamsByThinkingLevel: {
      off: { reasoning_effort: "off", temperature: 0 },
      low: { reasoning_effort: "low" },
      high: { reasoning_effort: "high" },
    },
  };
  const cloudModel = {
    id: "gpt-x",
    provider: "openai",
    contextWindow: 128000,
    maxTokens: 16384,
  };
  assert.equal(isPrefixSensitiveThinking(gufoModel), true);
  assert.equal(isPrefixSensitiveThinking(cloudModel), false);

  let emit;
  const session = {
    agent: {
      prepareRequest: async (r) => ({
        ...r,
        model: gufoModel,
        thinkingLevel: "low",
        context: { messages: [] },
      }),
    },
    model: gufoModel,
    subscribe: (f) => {
      emit = (message) => f({ type: "message_end", message });
    },
    thinkingLevel: "low",
    supportsThinking: () => true,
    getAvailableThinkingLevels: () => [
      "off",
      "minimal",
      "low",
      "high",
      "xhigh",
    ],
  };
  const policy = installAdaptive(session, null, true, () => {}, 0.9, true);
  const seen = [];
  for (const [msg, hint] of [
    [null, undefined],
    [
      {
        role: "toolResult",
        toolName: "read",
        isError: false,
        content: [{ type: "text", text: "ok" }],
      },
      "diagnose",
    ],
    [
      {
        role: "toolResult",
        toolName: "bash",
        isError: true,
        content: [{ type: "text", text: "fail" }],
      },
      undefined,
    ],
    [
      {
        role: "toolResult",
        toolName: "bash",
        isError: true,
        content: [{ type: "text", text: "fail2" }],
      },
      undefined,
    ],
    [
      {
        role: "toolResult",
        toolName: "write",
        isError: true,
        content: [{ type: "text", text: "truncated" }],
      },
      undefined,
    ],
    [
      {
        role: "toolResult",
        toolName: "read",
        isError: false,
        content: [{ type: "text", text: "ok" }],
      },
      "diagnose",
    ],
  ]) {
    if (msg) emit(msg);
    if (hint) policy.suggest(hint);
    const p = await session.agent.prepareRequest({});
    seen.push(p.thinkingLevel);
    emit({
      role: "assistant",
      timestamp: seen.length,
      usage: { input: 100, cacheRead: 4000 },
    });
  }
  assert.deepEqual(seen, ["low", "low", "low", "high", "high", "high"]);
});

test("desktopTools omits usage/applications in lean mode and adaptive folds stale verify_artifact results", () => {
  const full = desktopTools(
    "code",
    { lean: false, web: false },
    async () => {},
    () => ({}),
  ).map((t) => t.name);
  const lean = desktopTools(
    "code",
    { lean: true, web: false },
    async () => {},
    () => ({}),
  ).map((t) => t.name);
  assert.ok(full.includes("usage") && full.includes("applications"));
  assert.ok(!lean.includes("usage") && !lean.includes("applications"));
  assert.ok(lean.includes("lab_inventory"));

  const bigReport = JSON.stringify({
    kind: "html",
    ok: true,
    detail: "x".repeat(2400),
  });
  const msgs = [
    { role: "user", content: "check" },
    {
      role: "toolResult",
      toolName: "verify_artifact",
      isError: false,
      content: [{ type: "text", text: bigReport }],
    },
    { role: "assistant", content: [{ type: "text", text: "done 1" }] },
    {
      role: "toolResult",
      toolName: "read",
      isError: false,
      content: [{ type: "text", text: "y".repeat(12000) }],
    },
    { role: "assistant", content: [{ type: "text", text: "done 2" }] },
    { role: "user", content: "latest" },
  ];
  const cw = contextWindow(
    () => msgs.map((m) => ({ message: m })),
    true,
    "s-va",
  );
  const projected = cw.project(msgs, 8192);
  assert.ok(
    projected.omitted > 1000,
    "stale verify_artifact output should fold in lean mode",
  );
  assert.match(
    projected.messages[1].content[0].text,
    /Historical verify_artifact/,
  );
});

test("Auto preserves sampled low while explicit greedy Minimal remains available", () => {
  const gufo = {
    id: "qwen4-gufo",
    thinkingLevelMap: { minimal: "low", medium: null, xhigh: "xhigh" },
    samplingParamsByThinkingLevel: {
      off: { reasoning_effort: "off", temperature: 0 },
      minimal: { reasoning_effort: "low", temperature: 0 },
      low: { reasoning_effort: "low" },
      high: { reasoning_effort: "high" },
    },
  };
  const llamaLocal = {
    id: "swift-local",
    thinkingLevelMap: { minimal: null, medium: null, xhigh: "xhigh" },
    samplingParamsByThinkingLevel: {
      off: {
        temperature: 0.6,
        chat_template_kwargs: {
          enable_thinking: false,
          reasoning_effort: "off",
        },
      },
      low: {
        chat_template_kwargs: {
          enable_thinking: true,
          reasoning_effort: "low",
        },
      },
      high: {
        chat_template_kwargs: {
          enable_thinking: true,
          reasoning_effort: "high",
        },
      },
    },
  };
  const minIsOff = {
    id: "other-local",
    thinkingLevelMap: { minimal: "off", medium: null },
    samplingParamsByThinkingLevel: {
      minimal: { reasoning_effort: "off", temperature: 0 },
      low: { reasoning_effort: "low" },
    },
  };
  assert.equal(preferredLeanPrefixLevel(gufo, "medium"), "low");
  assert.equal(preferredLeanPrefixLevel(gufo, "low"), "low");
  assert.equal(preferredLeanPrefixLevel(gufo, "minimal"), "minimal");
  assert.equal(preferredLeanPrefixLevel(gufo, "high"), "high");
  assert.equal(preferredLeanPrefixLevel(gufo, "off"), "off");
  assert.equal(preferredLeanPrefixLevel(llamaLocal, "medium"), "low");
  assert.equal(preferredLeanPrefixLevel(llamaLocal, "low"), "low");
  assert.equal(preferredLeanPrefixLevel(minIsOff, "medium"), "low");
  assert.equal(preferredLeanPrefixLevel({ id: "cloud" }, "medium"), "medium");
});

test("Muse Glimmer Auto climbs cache-stably low->medium->high on loops/failures and drops on truncated edit", async () => {
  const museModel = {
    id: "muse-glimmer",
    provider: "swift",
    contextWindow: 262144,
    maxTokens: 16384,
    samplingParamsByThinkingLevel: {
      off: { reasoning_effort: "off", temperature: 0 },
      low: { reasoning_effort: "low" },
      medium: { reasoning_effort: "medium" },
      high: { reasoning_effort: "high" },
    },
  };
  assert.equal(isPrefixSensitiveThinking(museModel), true);
  let emit;
  const session = {
    agent: {
      prepareRequest: async (r) => ({
        ...r,
        model: museModel,
        thinkingLevel: "low",
        context: { messages: [] },
      }),
    },
    model: museModel,
    subscribe: (f) => {
      emit = (message) => f({ type: "message_end", message });
    },
    thinkingLevel: "low",
    supportsThinking: () => true,
    getAvailableThinkingLevels: () => [
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
    ],
  };
  const policy = installAdaptive(session, null, true, () => {}, 0.9, true);
  const seen = [];
  const temps = [];
  const step = async (toolMsg, stop = "stop", calls = []) => {
    if (toolMsg) emit(toolMsg);
    const p = await session.agent.prepareRequest({});
    seen.push(p.thinkingLevel);
    temps.push(
      p.model.samplingParamsByThinkingLevel[p.thinkingLevel].temperature,
    );
    emit({
      role: "assistant",
      timestamp: seen.length,
      stopReason: stop,
      content: calls,
      usage: { input: 100, cacheRead: 4000 },
    });
  };
  await step(null); // low (initial)
  await step({
    role: "toolResult",
    toolName: "bash",
    isError: true,
    content: [{ type: "text", text: "err1" }],
  }); // low (1 fail)
  await step({
    role: "toolResult",
    toolName: "bash",
    isError: true,
    content: [{ type: "text", text: "err2" }],
  }); // medium (2 fails)
  await step({
    role: "toolResult",
    toolName: "read",
    isError: false,
    content: [{ type: "text", text: "ok" }],
  }); // medium (cache-stable)
  await step({
    role: "toolResult",
    toolName: "bash",
    isError: true,
    content: [{ type: "text", text: "err3" }],
  }); // medium (1 fail)
  await step({
    role: "toolResult",
    toolName: "bash",
    isError: true,
    content: [{ type: "text", text: "err4" }],
  }); // high (2 fails)
  await step(
    {
      role: "toolResult",
      toolName: "write",
      isError: true,
      content: [{ type: "text", text: "cut" }],
    },
    "length",
  ); // high (prev stop was 'stop')
  await step(
    {
      role: "toolResult",
      toolName: "write",
      isError: true,
      content: [{ type: "text", text: "cut2" }],
    },
    "stop",
  ); // low (prev stop was 'length' on edit!)
  assert.deepEqual(seen, [
    "low",
    "low",
    "medium",
    "medium",
    "medium",
    "high",
    "high",
    "low",
  ]);
  assert.deepEqual(temps, [0.3, 0.3, 0.6, 0.35, 0.35, 0.6, 0.4, 0.7]);
  // Original model object must not be mutated.
  assert.equal(
    museModel.samplingParamsByThinkingLevel.low.temperature,
    undefined,
  );
  assert.equal(
    autoTemperatureForMuse("low", {
      task: "Write a short story about a lighthouse",
    }),
    0.7,
  );
  assert.equal(autoTemperatureForMuse("high"), 0.4);
  assert.equal(autoTemperatureForMuse("off"), 0);
});
