import test from "node:test";
import assert from "node:assert/strict";
import {
  artifacts,
  turns,
  elapsed,
  contextUsage,
} from "../ui/session-view.mjs";

test("turns keep repeated tool IDs separate and measure wall time", () => {
  const rows = [1, 2].flatMap((i) => [
    { role: "user", timestamp: i * 100000 },
    {
      role: "assistant",
      calls: [
        { id: "a", name: "write", args: JSON.stringify({ path: `${i}.md` }) },
      ],
    },
    { role: "toolResult", call: "a", failed: i === 1 },
    {
      role: "assistant",
      finished: i * 100000 + 65100,
      body: "[doc](2.md) [chart](chart.png) [docs](https://example.org)",
    },
  ]);
  const groups = turns(rows, true);
  assert.equal(elapsed(groups.get(rows[0])), "1m 5s");
  assert.equal(groups.get(rows[1]).results.get("a").failed, true);
  assert.equal(groups.get(rows[5]).running, true);
  assert.deepEqual(artifacts(rows), [
    { path: "2.md", kind: "Written" },
    { path: "chart.png", kind: "Linked" },
  ]);
});

test("context uses latest request, not session spend or a pre-compaction value", () => {
  const model = { key: "local/one", window: 1000 };
  const session = {
    model: model.key,
    rows: [
      { meter: { input: 800 } },
      { meter: { input: 100, cacheRead: 90, output: 10 } },
    ],
  };
  assert.equal(contextUsage(session, model).percent, 20);
  session.usage = { tokens: 230, contextWindow: 1000, percent: 23 };
  assert.equal(contextUsage(session, model).percent, 23);
  session.rows.push({ role: "summary" });
  assert.equal(contextUsage(session, model, true), null);
});

test("CLI context uses last call size, not summed cache reads", async () => {
  const { contextUsage } = await import("../ui/session-view.mjs");
  const model = { key: "claude-code/sonnet", window: 200000 };
  const big = { input: 50, output: 900, cacheRead: 1800000, cacheWrite: 4000 };
  assert.equal(contextUsage({ rows: [{ meter: big }] }, model, true), null);
  const u = contextUsage(
    { rows: [{ meter: { ...big, context: 41000 } }] },
    model,
    true,
  );
  assert.equal(u.tokens, 41000);
  assert.ok(u.percent < 25);
});
