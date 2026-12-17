// Live end-to-end verification of:
//  1) Local model leading a team of 3 parallel local GPU workers in isolated Git worktrees (swift/qwen4-team 4x48K)
//  2) External agent (claude-code/haiku) delegating 2 parallel tasks to the local GPU team via local-worker.mjs
//  3) Real engine Force-Send interrupt (abort mid-stream + immediate follow-up in the same session)
import { spawn, execFileSync, execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  stat,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";

const exec = promisify(execFile);
const ROOT = join(process.cwd(), "release", "local-team");
const CHROME =
  process.env.HOME +
  "/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell";
const CHROME_LD =
  process.env.HOME +
  "/.local/lib/chrome-deps/usr/lib/x86_64-linux-gnu:" +
  process.env.HOME +
  "/.local/share/desktop-lab/lib";
const WORKER_CLI = join(process.cwd(), "desktop", "local-worker.mjs");

async function makeEngine(sessionDir) {
  const env = { ...process.env, PI_CODING_AGENT_SESSION_DIR: sessionDir };
  for (const k of [
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
  ])
    delete env[k];
  const child = spawn(process.execPath, ["desktop/engine.mjs"], {
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map(),
    events = [];
  let seq = 0,
    stderr = "";
  const listeners = new Set();
  child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-2000)));
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  createInterface({ input: child.stdout }).on("line", (s) => {
    let m;
    try {
      m = JSON.parse(s);
    } catch {
      return;
    }
    if (m.event) {
      const ev = { t: Date.now(), ...m };
      events.push(ev);
      for (const fn of listeners) fn(ev);
      return;
    }
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    m.error ? p.reject(Error(m.error)) : p.resolve(m.result);
  });
  child.once("exit", () => {
    for (const p of pending.values())
      p.reject(Error("Engine closed: " + stderr.slice(-200)));
  });
  const initInfo = await call("init");
  return {
    initInfo,
    call,
    events,
    onEvent: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async close() {
      const done = once(child, "close");
      child.stdin.end();
      const force = setTimeout(() => child.kill(), 4000);
      await done;
      clearTimeout(force);
    },
  };
}

function initGit(dir, title) {
  const g = (...a) =>
    execFileSync(
      "git",
      ["-c", "user.name=team", "-c", "user.email=team@local", ...a],
      { cwd: dir },
    );
  g("init", "-q");
  return writeFile(join(dir, "README.md"), `# ${title}\n`).then(() => {
    g("add", ".");
    g("commit", "-qm", "init");
  });
}

// Test 1: Local-leading-Local team (swift/qwen4-team orchestrating 3 simultaneous local workers in Git worktrees!)
async function test1LocalTeam() {
  const dir = join(ROOT, "1_local_leads_local");
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await initGit(dir, "Synthwave Studio");
  const sessDir = await mkdtemp(join(tmpdir(), "uad-lt1-"));
  const eng = await makeEngine(sessDir);
  const start = Date.now();
  const timer = setTimeout(
    () => eng.call("stop", { runId: "lt1" }).catch(() => {}),
    180000,
  );
  try {
    const res = await eng.call("run", {
      cwd: dir,
      runId: "lt1",
      mode: "code",
      model: "swift/qwen4-team",
      level: "off",
      adaptive: true,
      lean: true,
      optimize: true,
      orchestration: true,
      agents: ["local"],
      ask: false,
      web: false,
      autoMemory: false,
      prompt: `Build a sleek offline **Synthwave Audio & Oscilloscope Studio** (\`file://index.html\`, classic \`<script>\` tags, zero CDNs).
REQUIRED STEPS:
1. Call \`implement_parallel\` ONCE with **3 parallel \`local\` tasks** (\`tier: "fast"\`, \`minutes: 4\`):
   - \`local\` task 1: create \`synth.js\` exporting \`window.SynthEngine\` (Web Audio polyphonic synth with sawtooth/sine/square oscillators, filter cutoff, arpeggiator toggle, and \`getWaveform()\` returning live or idle harmonic array). Keep under 95 lines.
   - \`local\` task 2: create \`visuals.js\` exporting \`window.ScopeView\` (neon glowing oscilloscope + 24-bar spectrum analyzer on \`<canvas>\` that animates smoothly immediately on load even before audio starts). Keep under 95 lines.
   - \`local\` task 3: create \`style.css\` (sleek dark synthwave studio console, glowing piano keys, filter/tempo controls, fits 960x540 cleanly). Keep under 95 lines.
2. Call \`manage_worktree\` with \`action: "apply_all"\` to merge all 3 parallel local branches into main and release them.
3. Write concise \`index.html\` (<85 lines) wiring \`style.css\`, \`synth.js\`, \`visuals.js\` with interactive 1-octave keyboard, wave selector, arpeggiator toggle, and live canvas.
4. Run \`node --check synth.js visuals.js\` to verify.`,
    });
    const rows = res.rows || [];
    const tools = rows
      .filter((r) => r.role === "toolResult")
      .map((r) => ({ name: r.name, failed: !!r.failed }));
    const reviewEvents = eng.events
      .filter((e) => e.event === "review")
      .map((e) => `${e.data.name}:${e.data.status}`);
    const leftover = (await eng.call("worktrees", { cwd: dir })).length;
    const filesExist = {};
    for (const f of ["synth.js", "visuals.js", "style.css", "index.html"]) {
      filesExist[f] = (await stat(join(dir, f)).catch(() => null))?.size || 0;
    }
    const syntaxErrors = [];
    for (const f of ["synth.js", "visuals.js"]) {
      if (filesExist[f]) {
        try {
          await exec(process.execPath, ["--check", join(dir, f)], {
            timeout: 5000,
          });
        } catch (e) {
          syntaxErrors.push(`${f}: ${(e.stderr || e.message).slice(0, 140)}`);
        }
      }
    }
    const shotPath = join(ROOT, "synth-studio.png");
    let shotSize = 0,
      consoleErrors = [];
    if (filesExist["index.html"]) {
      const { stderr } = await exec(
        CHROME,
        [
          "--headless",
          "--disable-gpu",
          "--no-sandbox",
          "--enable-logging=stderr",
          "--v=0",
          "--window-size=960,540",
          "--virtual-time-budget=2200",
          `--screenshot=${shotPath}`,
          `file://${join(dir, "index.html")}`,
        ],
        { timeout: 25000, env: { ...process.env, LD_LIBRARY_PATH: CHROME_LD } },
      ).catch((e) => ({ stderr: e.message }));
      shotSize = (await stat(shotPath).catch(() => null))?.size || 0;
      for (const line of String(stderr || "").split("\n")) {
        if (
          /CONSOLE.*(?:Error|Uncaught|TypeError|ReferenceError|SyntaxError)|ERR_FILE_NOT_FOUND/i.test(
            line,
          )
        )
          consoleErrors.push(line.trim().slice(0, 180));
      }
    }
    const out = {
      name: "1_local_leads_local_team",
      ms: Date.now() - start,
      agentsDetectedLocal: !!eng.initInfo.agents?.local,
      localWorkerModel: eng.initInfo.localWorkerModel,
      ok: !rows.at(-1)?.error,
      toolCalls: tools.length,
      toolErrors: tools.filter((t) => t.failed).length,
      reviewEvents,
      leftover,
      filesExist,
      syntaxErrors,
      consoleErrors,
      shotSize,
      pass:
        !rows.at(-1)?.error &&
        leftover === 0 &&
        Object.values(filesExist).every((n) => n > 100) &&
        !syntaxErrors.length &&
        !consoleErrors.length &&
        shotSize > 5000 &&
        reviewEvents.includes("local #1:changed") &&
        reviewEvents.includes("local #2:changed") &&
        reviewEvents.includes("local #3:changed"),
    };
    console.log(JSON.stringify(out));
    return out;
  } finally {
    clearTimeout(timer);
    await eng.close();
    await rm(sessDir, { recursive: true, force: true });
  }
}

// Test 2: External agent (claude-code/haiku) delegating 2 parallel local GPU workers via desktop/local-worker.mjs
async function test2ClaudeUsesLocalTeam() {
  const dir = join(ROOT, "2_claude_calls_local_team");
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await initGit(dir, "Hybrid Team");
  const sessDir = await mkdtemp(join(tmpdir(), "uad-lt2-"));
  const eng = await makeEngine(sessDir);
  const start = Date.now();
  const timer = setTimeout(
    () => eng.call("stop", { runId: "lt2" }).catch(() => {}),
    120000,
  );
  try {
    const res = await eng.call("run", {
      cwd: dir,
      runId: "lt2",
      mode: "code",
      model: "claude-code/haiku",
      level: "off",
      lean: true,
      ask: false,
      web: false,
      autoMemory: false,
      prompt: `Delegate 2 parallel implementation tasks to the local multi-slot GPU team using Bash:
1. Run:
   node "${WORKER_CLI}" --cwd . --mode edit --tier fast --model swift/qwen4-team --tasks '[{"task":"Create math_ops.mjs exporting add(a,b) and clamp(v,lo,hi). Keep under 20 lines."},{"task":"Create stats_ops.mjs exporting mean(arr) and median(arr). Keep under 25 lines."}]'
2. Inspect the JSON output (which gives the 2 worktree paths/branches), copy \`math_ops.mjs\` and \`stats_ops.mjs\` from those worktrees into the main directory (or apply their diffs), remove the temporary worktrees with \`git worktree remove --force <path>\`, and verify both modules with:
   node -e 'import("./math_ops.mjs").then(async m=>{const s=await import("./stats_ops.mjs"); console.log(m.add(3,4), m.clamp(15,0,10), s.mean([2,4,6]), s.median([1,9,5]));})'
Reply concisely with the test output.`,
    });
    const rows = res.rows || [];
    const reply = (rows.at(-1)?.body || "").trim();
    const mathSize =
      (await stat(join(dir, "math_ops.mjs")).catch(() => null))?.size || 0;
    const statsSize =
      (await stat(join(dir, "stats_ops.mjs")).catch(() => null))?.size || 0;
    let verifyOut = "";
    if (mathSize && statsSize) {
      const r = await exec(
        process.execPath,
        [
          "-e",
          `import(${JSON.stringify(join(dir, "math_ops.mjs"))}).then(async m=>{const s=await import(${JSON.stringify(join(dir, "stats_ops.mjs"))}); console.log(m.add(3,4), m.clamp(15,0,10), s.mean([2,4,6]), s.median([1,9,5]));})`,
        ],
        { timeout: 5000 },
      ).catch((e) => ({ stdout: "", stderr: e.message }));
      verifyOut = (r.stdout || "").trim();
    }
    const out = {
      name: "2_claude_calls_local_team",
      ms: Date.now() - start,
      ok: !rows.at(-1)?.error,
      mathSize,
      statsSize,
      verifyOut,
      replyTail: reply.slice(-220),
      pass: !rows.at(-1)?.error && verifyOut === "7 10 4 5",
    };
    console.log(JSON.stringify(out));
    return out;
  } finally {
    clearTimeout(timer);
    await eng.close();
    await rm(sessDir, { recursive: true, force: true });
  }
}

// Test 3: Real engine Force-Send interrupt (stop mid-stream + immediate forced follow-up in same session)
async function test3ForceSendInterrupt() {
  const dir = join(ROOT, "3_force_send");
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const sessDir = await mkdtemp(join(tmpdir(), "uad-lt3-"));
  const eng = await makeEngine(sessDir);
  const start = Date.now();
  try {
    let sawDelta = false,
      interruptedAt = 0;
    const off = eng.onEvent((ev) => {
      if (ev.runId === "fs1" && ev.event === "delta" && !sawDelta) {
        sawDelta = true;
        interruptedAt = Date.now() - start;
        eng.call("stop", { runId: "fs1" }).catch(() => {});
      }
    });
    const r1 = await eng.call("run", {
      cwd: dir,
      runId: "fs1",
      mode: "chat",
      model: "swift/qwen4-team",
      level: "off",
      ask: false,
      web: false,
      autoMemory: false,
      prompt:
        "Write a detailed 1200-word history of orbital mechanics with numbered chapters 1 through 10.",
    });
    off();
    const tInterruptDone = Date.now() - start;
    // Immediately force a follow-up in the exact same session
    const r2 = await eng.call("run", {
      cwd: dir,
      runId: "fs2",
      id: r1.id,
      mode: "chat",
      model: "swift/qwen4-team",
      level: "off",
      ask: false,
      web: false,
      autoMemory: false,
      prompt:
        "Actually, never mind the essay. Just answer this instead: what is 17 * 23? Reply with the integer only.",
    });
    const reply2 = (r2.rows?.at(-1)?.body || "").trim();
    const out = {
      name: "3_force_send_interrupt",
      ms: Date.now() - start,
      sawDelta,
      interruptedAtMs: interruptedAt,
      interruptSettledMs: tInterruptDone,
      sameSession: r1.id === r2.id && !!r1.id,
      reply2: reply2.slice(0, 120),
      pass: sawDelta && r1.id === r2.id && /\b391\b/.test(reply2),
    };
    console.log(JSON.stringify(out));
    return out;
  } finally {
    await eng.close();
    await rm(sessDir, { recursive: true, force: true });
  }
}

await mkdir(ROOT, { recursive: true });
const r1 = await test1LocalTeam();
const r2 = await test2ClaudeUsesLocalTeam();
const r3 = await test3ForceSendInterrupt();
const all = [r1, r2, r3];
await writeFile(join(ROOT, "summary.json"), JSON.stringify(all, null, 2));
console.log(
  "SUMMARY:",
  JSON.stringify(all.map((r) => ({ name: r.name, pass: r.pass, ms: r.ms }))),
);
