// Explicit opt-in A/B: fixed vs Auto reasoning, and lean (economy) on vs off. Synthetic temp project only.
// Run: node test/live-adaptive.mjs --live [model ...]
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
if (!process.argv.includes("--live")) throw Error("Use --live");
const models = process.argv.slice(2).filter((v) => v.includes("/"));
const root = await mkdtemp(join(tmpdir(), "uad-adapt-"));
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
const child = spawn(process.execPath, ["desktop/engine.mjs"], {
  env,
  stdio: ["pipe", "pipe", "ignore"],
});
const pending = new Map();
let id = 0;
const call = (method, params = {}) =>
  new Promise((res, rej) => {
    pending.set(++id, { res, rej });
    child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
  });
createInterface({ input: child.stdout }).on("line", (s) => {
  const m = JSON.parse(s),
    p = pending.get(m.id);
  if (!p || m.event) return;
  pending.delete(m.id);
  m.error ? p.rej(Error(m.error)) : p.res(m.result);
});
async function project(name) {
  const cwd = join(root, name);
  await mkdir(cwd);
  await writeFile(
    join(cwd, "stats.js"),
    "export function mean(xs){let s=0;for(let i=1;i<xs.length;i++)s+=xs[i];return s/xs.length;}\nexport function median(xs){const a=[...xs].sort();const m=a.length>>1;return a.length%2?a[m]:(a[m-1]+a[m])/2;}\n",
  );
  await writeFile(
    join(cwd, "check.mjs"),
    "import {mean,median} from './stats.js';\nconst ok=mean([2,4,6])===4&&median([10,9,1])===9&&median([1,2,3,40])===2.5;\nconsole.log(ok?'PASS':'FAIL');process.exit(ok?0:1);\n",
  );
  return cwd;
}
const sum = (rows, k) => rows.reduce((n, r) => n + (r.meter?.[k] || 0), 0);
try {
  await call("init");
  for (const model of models) {
    for (const [label, opts] of [
      ["fixed-high", { level: "high", adaptive: false, lean: false }],
      ["auto", { level: "high", adaptive: true, lean: false }],
      ["auto+lean", { level: "high", adaptive: true, lean: true }],
    ]) {
      const cwd = await project(`${model.replace(/\W/g, "_")}-${label}`),
        runId = `a-${Date.now()}`,
        start = Date.now();
      const timer = setTimeout(
        () => call("stop", { runId }).catch(() => {}),
        240000,
      );
      const log = { model, label };
      try {
        const r = await call("run", {
          model,
          cwd,
          runId,
          mode: "code",
          web: false,
          autoMemory: false,
          orchestration: false,
          optimize: true,
          agents: [],
          ...opts,
          prompt:
            "node check.mjs fails. Find and fix the bugs in stats.js, run node check.mjs until it prints PASS, then explain the root causes.",
        });
        let pass = false;
        try {
          pass = execFileSync("node", ["check.mjs"], { cwd })
            .toString()
            .includes("PASS");
        } catch {}
        const steps = r.rows.filter((x) => x.inference).map((x) => x.inference);
        Object.assign(log, {
          pass,
          steps: steps.map((s) => `${s.level}:${s.reason}`).join(" "),
          reasoning: steps.reduce((n, s) => n + (s.reasoning || 0), 0),
          output: sum(r.rows, "output"),
          input: sum(r.rows, "input") + sum(r.rows, "cacheRead"),
          answerChars: (
            r.rows.findLast((x) => x.role === "assistant")?.body || ""
          ).length,
          error: r.rows.at(-1)?.error?.slice(0, 100),
        });
      } catch (e) {
        log.error = e.message.slice(0, 120);
      } finally {
        clearTimeout(timer);
        console.log(JSON.stringify({ ...log, ms: Date.now() - start }));
      }
    }
  }
} finally {
  child.stdin.end();
  const t = setTimeout(() => child.kill(), 4000);
  await once(child, "close");
  clearTimeout(t);
  await rm(root, { recursive: true, force: true });
}
