import test from "node:test";
import assert from "node:assert/strict";
import { percentLabel, usageTotals } from "../ui/usage.mjs";

test("small context percentages remain legible on million-token models", () => {
  assert.equal(percentLabel(25550 / 10500), "2.4%");
  assert.equal(percentLabel(33500 / 10500), "3.2%");
  assert.equal(percentLabel(0.012), "<0.1%");
  assert.equal(percentLabel(null), "—");
});

test("latest turn counts each request but excludes previous turns and isolates cache reads", () => {
  const user = { role: "user" };
  const row = {
    role: "assistant",
    cost: 0.25,
    tokens: 42000,
    meter: { input: 30000, cacheWrite: 1000, cacheRead: 10000, output: 1000 },
  };
  const totals = usageTotals([user, row, user, row, row]);
  assert.equal(totals.tokens, 126000);
  assert.equal(totals.cost, 0.75);
  assert.equal(totals.activeLosses, 2);
  assert.deepEqual(totals.turn, {
    input: 60000,
    write: 2000,
    hit: 20000,
    output: 2000,
    cost: 0.5,
    reports: 2,
  });
  assert.equal(usageTotals([row, user]).turn.cost, 0);
  assert.equal(usageTotals([row, { role: "summary" }, row]).activeLosses, 0);
  assert.equal(
    usageTotals([row, { ...row, meter: { ...row.meter, context: 30000 } }])
      .activeLosses,
    0,
  );
});
