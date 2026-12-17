// Explicit opt-in. Only the loopback Swift provider; synthetic inputs, no project data.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import assert from "node:assert/strict";
const swift = JSON.parse(
  await readFile(join(homedir(), ".pi/agent/models.json"), "utf8"),
).providers.swift;
assert.equal(swift.baseUrl, "http://127.0.0.1:18418/v1");
swift.models = swift.models
  .filter((m) => m.id === "qwen4-gufo")
  .map((m) => ({ ...m, maxTokens: 768 }));
const cwd = await mkdtemp(join(tmpdir(), "uad-local-")),
  dir = join(cwd, "config");
await mkdir(dir);
await writeFile(
  join(dir, "models.json"),
  JSON.stringify({ providers: { swift } }),
  { mode: 0o600 },
);
await writeFile(join(cwd, "sample.txt"), "ALPHA=37\nBETA=5\n");
const child = spawn(process.execPath, ["desktop/engine.mjs"], {
  env: { ...process.env, PI_CODING_AGENT_DIR: dir },
  stdio: ["pipe", "pipe", "ignore"],
});
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
let id = 0;
async function call(method, params = {}) {
  child.stdin.write(JSON.stringify({ method, params, id: ++id }) + "\n");
  while (true) {
    const m = JSON.parse((await lines.next()).value);
    if (m.id !== id) continue;
    if (m.error) throw Error("Local engine request failed");
    return m.result;
  }
}
const timer = setTimeout(() => child.kill(), 95000);
try {
  const model = "swift/qwen4-gufo";
  assert.ok((await call("init")).models.some((m) => m.key === model));
  for (const adaptive of [false, true]) {
    const start = Date.now();
    const run = await call("run", {
      model,
      mode: "plan",
      cwd,
      level: "low",
      autoMemory: false,
      web: false,
      agents: [],
      adaptive,
      optimize: adaptive,
      prompt:
        "Read sample.txt once with read. Return only ALPHA minus BETA as an integer.",
    });
    const steps = run.rows.filter((r) => r.inference);
    if (run.rows.at(-1)?.error)
      throw Error(
        "Local request failed; check the local provider log before retrying.",
      );
    console.log(
      JSON.stringify({
        adaptive,
        ms: Date.now() - start,
        correct:
          run.rows.at(-1).body.trim() === "32" &&
          run.rows.some((r) => r.name === "read" && !r.failed),
        steps: steps.map((r) => [r.inference.level, r.inference.stop, r.meter]),
      }),
    );
  }
} finally {
  clearTimeout(timer);
  child.kill();
  await rm(cwd, { recursive: true, force: true });
}
