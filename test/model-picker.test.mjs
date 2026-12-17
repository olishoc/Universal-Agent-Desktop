import test from "node:test";
import assert from "node:assert/strict";
import {
  withEfforts,
  rankedModels,
  noteUse,
  routeEffort,
} from "../ui/model-picker.mjs";
import { effortFor } from "../ui/effort.mjs";
const empty = { recent: [], counts: {} };
const cli = ["neon-high", "neon-low", "neon-xhigh", "single-high"].map(
  (id) => ({
    provider: "antigravity",
    key: `antigravity/${id}`,
    id,
    cli: true,
  }),
);
const models = withEfforts(cli);
test("family picker preserves selected key, routes exact effort without mutating queue or crossing families", () => {
  const [{ m }, single] = rankedModels(models, cli[1].key, empty);
  assert.equal(m.key, cli[1].key);
  assert.deepEqual(m.levels, ["low", "high", "xhigh"]);
  assert.equal(single.m, cli[3]);
  const opts = { model: m.key, level: "xhigh" };
  assert.equal(routeEffort(opts, models).model, cli[2].key);
  assert.equal(opts.model, cli[1].key);
  assert.equal(effortFor(m, "auto", "hello", []), "low");
  assert.equal(
    routeEffort({ model: m.key, level: "max" }, models).model,
    m.key,
  );
  assert.equal(rankedModels(models, m.key, empty).length, 2);
});
test("recent five first, then frequent, then unseen; hidden providers stay hidden", () => {
  const all = Array.from("abcdefgh", (key) => ({ key }));
  const stats = Array.from("babbcdefgg").reduce(noteUse, empty);
  const rows = rankedModels(all, "g", stats);
  assert.equal(rows.map((r) => r.m.key).join(""), "gfedcbah");
  assert.deepEqual(
    rows.slice(4).map((r) => r.section),
    ["Recent", "Most used", "Most used", "All models"],
  );
  assert.equal(rankedModels(all.slice(0, 2), "g", stats).length, 2);
});
