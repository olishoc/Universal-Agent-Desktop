// Opt-in live A/B of real billed usage: Token economy off vs on, same 3-turn session.
// node test/live-usage.mjs --live [model ...]   (synthetic temp repo only)
// weighted = fresh + 1.25*cacheWrite + 0.1*cacheRead + 5*output (API-price-like weights; plan weights are not published)
import { spawn, execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
if (!process.argv.includes("--live")) throw Error("Use --live");
const models = process.argv.slice(2).filter((v) => v.includes("/"));
const root = await mkdtemp(join(tmpdir(), "uad-usage-"));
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
    "import * as s from './stats.js';\nconst ok=s.mean([2,4,6])===4&&s.median([10,9,1])===9&&s.median([1,2,3,40])===2.5&&(!s.stdev||Math.abs(s.stdev([2,4,4,4,5,5,7,9])-2)<1e-9);\nconsole.log(ok?'PASS':'FAIL');process.exit(ok?0:1);\n",
  );
  await writeFile(
    join(cwd, "NOTES.md"),
    ("Project notes. ".repeat(40) + "\n").repeat(30),
  );
  execFileSync("git", ["init", "-q"], { cwd });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-qam",
      "x",
      "--allow-empty",
    ],
    { cwd },
  );
  return cwd;
}
const turns = [
  "node check.mjs fails. Fix the bugs in stats.js and run node check.mjs until it prints PASS.",
  "Add export function stdev(xs) (population standard deviation) to stats.js and run node check.mjs again.",
  "In two lines: what did you change overall?",
];
try {
  await call("init");
  for (const model of models)
    for (const lean of [false, true]) {
      const cwd = await project(`${model.replace(/\W/g, "_")}-${lean}`),
        start = Date.now();
      const t = {
        fresh: 0,
        cached: 0,
        written: 0,
        output: 0,
        calls: 0,
        maxContext: 0,
      };
      let sid,
        err,
        completed = 0;
      for (const prompt of turns) {
        const runId = "u" + Date.now();
        const timer = setTimeout(
          () => call("stop", { runId }).catch(() => {}),
          240000,
        );
        try {
          const r = await call("run", {
            model,
            cwd,
            runId,
            id: sid,
            mode: "code",
            level: "medium",
            adaptive: true,
            web: false,
            autoMemory: false,
            orchestration: false,
            agents: [],
            lean,
            optimize: lean,
            prompt,
          });
          sid = r.id;
          const mine = r.rows.slice(
            r.rows.findLastIndex((x) => x.role === "user"),
          );
          for (const x of mine)
            if (x.meter) {
              t.calls++;
              t.fresh += x.meter.input || 0;
              t.cached += x.meter.cacheRead || 0;
              t.written += x.meter.cacheWrite || 0;
              t.output += x.meter.output || 0;
              t.maxContext = Math.max(
                t.maxContext,
                x.meter.context ||
                  (x.meter.input || 0) +
                    (x.meter.cacheRead || 0) +
                    (x.meter.cacheWrite || 0),
              );
            }
          const last = mine.at(-1);
          if (
            last?.error ||
            last?.role !== "assistant" ||
            last.incomplete ||
            !last.body?.trim()
          ) {
            throw Error(last?.error || "No final assistant reply");
          }
          completed++;
        } catch (e) {
          err = e.message.slice(0, 90);
        } finally {
          clearTimeout(timer);
        }
      }
      let artifact = false;
      try {
        execFileSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `
        import {mean, median, stdev} from './stats.js';
        import assert from 'node:assert/strict';
        for (const xs of [[-8,3,20], [11,2,9,30], [4], [-3,-3,3,3]]) {
          const avg = xs.reduce((a,b) => a+b)/xs.length;
          const a = [...xs].sort((a,b) => a-b);
          assert.equal(mean([...xs]), avg);
          assert.equal(median([...xs]), (a[Math.floor((a.length-1)/2)] + a[a.length>>1])/2);
          assert.ok(Math.abs(stdev([...xs])-Math.sqrt(xs.reduce((s,x)=>s+(x-avg)**2,0)/xs.length)) < 1e-9);
        }
      `,
          ],
          { cwd, timeout: 5000, stdio: "ignore" },
        );
        artifact = true;
      } catch {}
      const pass =
        artifact &&
        !err &&
        completed === turns.length &&
        t.calls >= turns.length;
      const weighted = Math.round(
        t.fresh + 1.25 * t.written + 0.1 * t.cached + 5 * t.output,
      );
      console.log(
        JSON.stringify({
          model,
          economy: lean,
          pass,
          artifact,
          completed,
          ...t,
          weighted,
          ms: Date.now() - start,
          ...(err ? { err } : {}),
        }),
      );
    }
} finally {
  child.stdin.end();
  const k = setTimeout(() => child.kill(), 4000);
  await once(child, "close");
  clearTimeout(k);
  await rm(root, { recursive: true, force: true });
}
