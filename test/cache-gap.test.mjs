import test from "node:test";
import assert from "node:assert/strict";
import { cacheGap } from "../scripts/cache-gap.mjs";

test("separate large new inputs and vendor totals from likely lost prefixes", () => {
  const prev = { key: "a", time: 1, size: 100000 };
  const classify = (changes) =>
    cacheGap(prev, { key: "a", input: 30000, time: 100, ...changes });
  assert.equal(classify({ cacheRead: 99000 }), "growth");
  assert.equal(classify({ cacheRead: 70000 }), "active");
  assert.equal(classify({ key: "b" }), "cold");
  assert.equal(classify({ context: 50000 }), "aggregate");
  assert.equal(classify({ time: 400000 }), "idle");
  assert.equal(classify({ compacted: true }), "compaction");
  assert.equal(classify({ input: 100 }), "small");
});
