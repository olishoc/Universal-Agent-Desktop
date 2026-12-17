// Explicit opt-in only: uses signed-in accounts. Synthetic, read-only task. No retry loop.
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";
const models = [
  "claude-code/haiku",
  "antigravity/gemini-4-hydrogen-low",
  "openai/gpt-5.6-luna",
  "swift/qwen4-gufo",
];
if (!process.argv.includes("--live"))
  throw Error("Use --live to authorize subscription requests");
const root = await mkdtemp(join(tmpdir(), "uad-check-")),
  cwd = join(root, "project");
await mkdir(cwd);
await writeFile(join(cwd, "check.txt"), "NORTH=73\nSOUTH=28\n");
const env = {
  ...process.env,
  PI_CODING_AGENT_SESSION_DIR: join(root, "sessions"),
};
for (const k of [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
])
  delete env[k];
const auth = JSON.parse(
  await readFile(join(homedir(), ".pi/agent/auth.json"), "utf8"),
);
const cfg = JSON.parse(
  await readFile(join(homedir(), ".pi/agent/models.json"), "utf8"),
);
const child = spawn(process.execPath, ["desktop/engine.mjs"], {
  env,
  stdio: ["pipe", "pipe", "ignore"],
});
const pending = new Map();
let id = 0;
function call(method, params = {}) {
  return new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject });
    child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
  });
}
createInterface({ input: child.stdout }).on("line", (s) => {
  const m = JSON.parse(s),
    p = pending.get(m.id);
  if (!p || m.event) return;
  pending.delete(m.id);
  m.error ? p.reject(Error(m.error)) : p.resolve(m.result);
});
child.once("exit", () => {
  for (const p of pending.values()) p.reject(Error("Engine closed"));
});
try {
  const init = await call("init");
  const selected = process.argv.filter((v) => models.includes(v));
  for (const model of selected.length ? selected : models) {
    if (
      !init.models.some((m) => m.key === model) ||
      (model.startsWith("openai/") && auth.openai?.type !== "oauth") ||
      (model.startsWith("swift/") &&
        cfg.providers.swift.baseUrl !== "http://127.0.0.1:18418/v1")
    ) {
      console.log(model, "unavailable");
      continue;
    }
    const start = Date.now(),
      runId = "health-" + start;
    const timer = setTimeout(
      () => call("stop", { runId }).catch(() => {}),
      45000,
    );
    const log = { model };
    try {
      const r = await call("run", {
        model,
        cwd,
        runId,
        level: "low",
        mode: "plan",
        web: false,
        autoMemory: false,
        orchestration: false,
        lean: true,
        optimize: true,
        adaptive: true,
        agents: [],
        prompt:
          "Read check.txt once. Return only NORTH minus SOUTH as a number. No other actions.",
      });
      const last = r.rows.at(-1);
      log.answer = last.body?.trim() === "45";
      log.tools = r.rows
        .filter((x) => x.role === "toolResult")
        .map((x) => x.name);
      log.failure = !!last.error;
      log.meters = r.rows.filter((x) => x.meter).map((x) => x.meter);
      if (last.error)
        log.reason = last.error.slice(0, 110).replace(/[\w.-]{25,}/g, "…");
      if (!log.answer || !log.tools.length || log.failure) process.exitCode = 1;
    } catch (e) {
      log.error = e.message.slice(0, 120).replace(/[\w.-]{25,}/g, "…");
      process.exitCode = 1;
    } finally {
      clearTimeout(timer);
      console.log(JSON.stringify({ ...log, ms: Date.now() - start }));
    }
  }
} finally {
  const done = once(child, "close");
  child.stdin.end();
  const force = setTimeout(() => child.kill(), 4000);
  await done;
  clearTimeout(force);
  await rm(root, { recursive: true, force: true });
}
