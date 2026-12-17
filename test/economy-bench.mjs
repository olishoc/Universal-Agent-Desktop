// Offline replay. Counts serialized characters, not tokenizer units or monetary savings.
import assert from "node:assert/strict";
import { contextWindow } from "../desktop/adaptive.mjs";
const history = [];
const policies = [false, true].map((lean) => ({
  lean,
  view: contextWindow(() => [], lean),
  total: 0,
}));
for (let i = 0; i < 30; i++) {
  const line = `\nERROR sentinel_${i} missing config\n`;
  const toolName = i % 3 === 0 ? "read" : "bash";
  const body =
    Array.from(
      { length: 190 },
      (_, j) => `module ${i} case ${j}: build task completed normally.\n`,
    ).join("") +
    line +
    "end of report\n".repeat(140);
  history.push(
    { role: "user", content: "inspect " + i },
    { role: "toolResult", toolName, content: [{ type: "text", text: body }] },
  );
  for (const p of policies) {
    const v = p.view.project(history, 196608, 0.5);
    const last = v.messages.at(-1).content[0].text;
    assert.ok(last.includes(line.trim()));
    if (toolName === "read") assert.equal(last, body);
    for (let n = 1; n < history.length; n += 2) {
      const text = v.messages[n].content[0].text;
      if (text === history[n].content[0].text) continue;
      const id = text.match(/id=(\w+)/)[1];
      assert.equal(
        (await p.view.tool.execute("", { id, limit: 16000 })).content[0].text,
        history[n].content[0].text,
      );
    }
    p.total += JSON.stringify(v.messages).length;
  }
}
const [previous, economy] = policies.map((p) => p.total);
console.log({
  previous,
  economy,
  reductionPct: (100 * (1 - economy / previous)).toFixed(1),
});
assert.ok(economy < previous);
