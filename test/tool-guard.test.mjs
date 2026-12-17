import test from "node:test";
import assert from "node:assert/strict";
import { guardTools } from "../desktop/tool-guard.mjs";
import { verdict } from "../ui/supergoal.mjs";

test("alternating calls stop before execution and block autonomous retries", async () => {
  let calls = 0,
    reason;
  const [t] = guardTools(
    [
      {
        name: "bash",
        execute: async () => {
          calls++;
          return { content: [{ type: "text", text: "same" }] };
        },
      },
    ],
    (r) => (reason = r),
  );
  for (let i = 0; i < 8; i++)
    await t.execute(i, { command: String(i % 2), next_phase: String(i) });
  await assert.rejects(t.execute(9, { command: "0" }), /Loop guard/);
  assert.equal(calls, 8);
  assert.equal(verdict({ role: "assistant", error: reason }).kind, "blocked");
});
test("changing results continue until the turn budget, not beyond it", async () => {
  const [t] = guardTools(
    [
      {
        name: "read",
        execute: async (id) => ({
          content: [{ type: "text", text: String(id) }],
        }),
      },
    ],
    () => {},
    20,
  );
  for (let i = 0; i < 20; i++) await t.execute(i, {});
  await assert.rejects(t.execute(21, {}), /20 tool calls/);
});
test("identical thrown errors also trip the guard", async () => {
  const [t] = guardTools(
    [
      {
        name: "edit",
        execute: async () => {
          throw Error("missing");
        },
      },
    ],
    () => {},
  );
  for (let i = 0; i < 4; i++)
    await assert.rejects(
      t.execute(i, {}),
      i === 3 ? /Loop warning/ : /missing/,
    );
  await assert.rejects(t.execute(5, {}), /Loop guard/);
});
