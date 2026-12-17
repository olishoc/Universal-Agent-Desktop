// Live check against the signed-in CLIs. Uses an isolated Pi agent directory; makes small subscription requests.
// Run: node test/cli-live.mjs [claude-code/sonnet] [antigravity/gemini-4-neon-low]
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const agent = await mkdtemp(join(tmpdir(), "desk-live-"));
const project = join(agent, "project");
await mkdir(project);
const env = { ...process.env, PI_CODING_AGENT_DIR: join(agent, "agent") };
const child = spawn(
  process.execPath,
  ["desktop/engine.mjs", ...(process.argv.includes("--wsl") ? ["--wsl"] : [])],
  {
    env,
    stdio: ["pipe", "pipe", "inherit"],
  },
);
const pending = new Map();
const events = [];
let seq = 0;
createInterface({ input: child.stdout }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.event) return events.push(m);
  const p = pending.get(m.id);
  pending.delete(m.id);
  m.error ? p.reject(Error(m.error)) : p.resolve(m.result);
});
const call = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
  });
const keys = process.argv.slice(2).filter((a) => a.includes("/"));
const init = await call("init");
console.log(
  "CLI models:",
  init.models
    .filter((m) => m.cli)
    .map((m) => m.key)
    .join(", "),
);
for (const key of keys.length ? keys : ["claude-code/sonnet"]) {
  const base = {
    cwd: project,
    mode: "chat",
    model: key,
    level: "low",
    autoMemory: false,
  };
  const t0 = Date.now();
  const first = await call("run", {
    ...base,
    prompt: "Remember the code word TANGERINE. Reply with exactly: READY",
  });
  console.log(
    key,
    "turn 1:",
    JSON.stringify(first.rows.at(-1).body),
    first.rows.at(-1).error || "",
    Date.now() - t0,
    "ms",
  );
  assert.match(first.rows.at(-1).body, /READY/);
  const second = await call("run", {
    ...base,
    id: first.id,
    prompt: "What was the code word? Reply with one word.",
  });
  console.log(key, "turn 2 (resume):", JSON.stringify(second.rows.at(-1).body));
  assert.match(second.rows.at(-1).body, /TANGERINE/i);
  const loaded = await call("load", { id: first.id });
  assert.equal(loaded.model, key);
  assert.equal(loaded.rows.filter((r) => r.role === "user").length, 2);
}
// Handoff: a different vendor picks up the same thread without its own CLI session.
if (keys.length > 1) {
  const list = await call("list");
  const id = list[0].id;
  const third = await call("run", {
    cwd: project,
    mode: "chat",
    model: keys[0],
    level: "low",
    id,
    autoMemory: false,
    prompt: "Which code word did we use in this conversation? One word.",
  });
  console.log("handoff:", JSON.stringify(third.rows.at(-1).body));
}
if (process.argv.includes("--code")) {
  const code = await call("run", {
    cwd: project,
    mode: "code",
    model: keys[0] || "claude-code/sonnet",
    level: "low",
    autoMemory: false,
    prompt:
      "Create a file named hello.txt containing exactly the word hi, then reply DONE.",
  });
  const { readFile } = await import("node:fs/promises");
  assert.equal(
    (await readFile(join(project, "hello.txt"), "utf8")).trim(),
    "hi",
  );
  const reply = code.rows.findLast((r) => r.role === "assistant");
  console.log(
    "code turn:",
    JSON.stringify(reply.body),
    "tools:",
    reply.calls.map((c) => c.name).join(","),
  );
  assert.ok(
    reply.calls.length && code.rows.some((r) => r.role === "toolResult"),
  );
}
console.log(
  "deltas:",
  events.filter((e) => e.event === "delta").length,
  "semantic search:",
  await call("search", { q: "citrus fruit code word" }),
);
child.stdin.end();
