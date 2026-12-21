import test from "node:test";
import assert from "node:assert/strict";
import { contextWindow } from "../desktop/adaptive.mjs";

test("oversized pinned input does not trigger repeated refolds or undo result caps", () => {
  const archive = contextWindow(() => [], true, "pinned");
  const messages = [{ role: "user", content: "x".repeat(80000) }];
  archive.project(messages, 200000);
  messages.push({
    role: "toolResult",
    toolName: "bash",
    toolCallId: "log",
    content: [{ type: "text", text: "y".repeat(30000) }],
  });
  for (let i = 0; i < 3; i++) {
    const view = archive.project(messages, 200000);
    assert.equal(view.refolds, 0);
    assert.ok(view.messages[1].content[0].text.length < 12000);
    assert.equal(messages[1].content[0].text.length, 30000);
  }
});

test("repeat results use references, but explicit recall returns every requested character", async () => {
  const archive = contextWindow(() => [], true, "repeated-results");
  const result = (toolName, toolCallId, text) => ({
    role: "toolResult",
    toolName,
    toolCallId,
    content: [{ type: "text", text }],
  });
  const text = "abc".repeat(1300);
  const first = result("read", "1", text);
  archive.project([first], 128000);
  const messages = [first, result("read", "2", text)];
  const view = archive.project(messages, 128000).messages;
  assert.equal(view[0].content[0].text, text);
  const marker = view[1].content[0].text;
  assert.ok(marker.length < 150);
  const id = marker.match(/id=([a-f0-9]+)/)[1];
  assert.ok(
    (
      await archive.tool.execute("", { id, limit: 4000 })
    ).content[0].text.includes(text),
  );
  const exact = text.repeat(4);
  messages.push(result("recall_output", "3", exact));
  assert.equal(
    archive.project(messages, 128000).messages.at(-1).content[0].text,
    exact,
  );
});

// Simulated growing agent session; "uncached" = characters after the first message whose sent form changed.
function simulate(stable, lean) {
  const archive = contextWindow(() => [], lean, stable ? "sim-" + lean : "");
  const view = stable ? archive.project : archive.rawProject;
  const messages = [{ role: "user", content: "build it", timestamp: 1 }];
  let prev = [],
    uncached = 0,
    total = 0,
    breaks = 0;
  for (let step = 0; step < 80; step++) {
    if (step % 15 === 14)
      messages.push({
        role: "user",
        content: "next task " + step,
        timestamp: 1000 + step,
      });
    const id = "c" + step;
    messages.push({
      role: "assistant",
      timestamp: 2000 + step,
      content: [
        {
          type: "toolCall",
          id,
          name: step % 3 ? "bash" : "read",
          arguments: { path: "f" + (step % 7) + ".js", command: "run " + step },
        },
      ],
    });
    messages.push({
      role: "toolResult",
      toolCallId: id,
      toolName: step % 3 ? "bash" : "read",
      isError: false,
      timestamp: 3000 + step,
      content: [
        {
          type: "text",
          text:
            `out ${step}\n` + `line ${step} `.repeat(400 + ((step * 37) % 900)),
        },
      ],
    });
    const sent = view(messages, 200000, 0.9).messages.map((m) =>
      JSON.stringify(m.content),
    );
    let first = prev.findIndex((s, i) => sent[i] !== s);
    if (first === -1) first = prev.length;
    else breaks++;
    const size = sent.reduce((n, s) => n + s.length, 0);
    uncached += sent.slice(first).reduce((n, s) => n + s.length, 0);
    total += size;
    prev = sent;
  }
  return { uncached, total, breaks };
}

test("stable projection keeps the cached prefix intact and bills far fewer uncached characters", () => {
  for (const lean of [false, true]) {
    const raw = simulate(false, lean),
      stable = simulate(true, lean);
    console.log(
      JSON.stringify({
        lean,
        raw,
        stable,
        uncachedCut: +(100 - (100 * stable.uncached) / raw.uncached).toFixed(1),
      }),
    );
    assert.ok(stable.breaks <= 8, "rare deliberate refolds only");
    assert.ok(stable.uncached < raw.uncached * 0.6);
  }
});

test("preservePrefix avoids premature KV refold on large-window local models", () => {
  const mk = (id, text) => ({
    role: "toolResult",
    toolCallId: id,
    toolName: "read",
    isError: false,
    timestamp: Number(id.slice(1)),
    content: [{ type: "text", text }],
  });
  const local = contextWindow(() => [], true, "local-262k", {
    preservePrefix: true,
  });
  const cloud = contextWindow(() => [], true, "cloud-262k");
  const msgs = [{ role: "user", content: "research", timestamp: 1 }];
  // Seed ~140K chars of historical read results across 40 turns (~38K tokens, <15% of 262K).
  for (let i = 1; i <= 40; i++) {
    msgs.push(mk(`c${i}`, `chunk ${i}\n` + "line ".repeat(700)));
    local.project(msgs, 262144, 0.95);
    cloud.project(msgs, 262144, 0.95);
  }
  const localView = local.project(msgs, 262144, 0.95);
  const cloudView = cloud.project(msgs, 262144, 0.95);
  assert.equal(
    localView.refolds,
    0,
    "large-window local model must not refold at ~45K/262K",
  );
  assert.ok(
    cloudView.refolds >= 1,
    "cloud lean mode still compacts history aggressively",
  );
});
