// Re-verification Arena v2 after fixes 2947f81 & d6d2f40.
// Tests: Orchestration (Local Gufo lead + Claude Haiku & Agy Hydrogen worktrees),
// Local Solo (Gufo w/ chunked-write guard), Supervisor (Gufo + lean Claude Haiku), and Warm CLI (Haiku 2-turn + vision).
import { spawn, execFileSync, execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  stat,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";

const exec = promisify(execFile);
const CHROME =
  process.env.HOME +
  "/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell";
const CHROME_LD =
  process.env.HOME +
  "/.local/lib/chrome-deps/usr/lib/x86_64-linux-gnu:" +
  process.env.HOME +
  "/.local/share/desktop-lab/lib";
const ARENA = join(process.cwd(), "release", "arena");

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
      events.push({ t: Date.now(), ...m });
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
  await call("init");
  return {
    call,
    events,
    async close() {
      const done = once(child, "close");
      child.stdin.end();
      const force = setTimeout(() => child.kill(), 4000);
      await done;
      clearTimeout(force);
    },
  };
}

async function auditProject(dir, shotPath) {
  const files = [];
  async function walk(d, prefix = "") {
    for (const e of await readdir(d, { withFileTypes: true })) {
      if ([".git", "node_modules", ".desktop-worktrees"].includes(e.name))
        continue;
      const full = join(d, e.name),
        rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(full, rel);
      else {
        const st = await stat(full);
        const content =
          st.size < 500000 ? await readFile(full, "utf8").catch(() => "") : "";
        files.push({
          rel,
          bytes: st.size,
          lines: content ? content.split("\n").length : 0,
        });
      }
    }
  }
  await walk(dir);
  const hasIndex = files.some((f) => f.rel === "index.html");
  let screenshotOk = false,
    consoleErrors = [],
    syntaxErrors = [];
  for (const f of files.filter((x) => /\.(?:m?js)$/.test(x.rel))) {
    try {
      await exec(process.execPath, ["--check", join(dir, f.rel)], {
        timeout: 5000,
      });
    } catch (e) {
      syntaxErrors.push(
        `${f.rel}: ${(e.stderr || e.message).trim().slice(0, 180)}`,
      );
    }
  }
  if (hasIndex) {
    try {
      const { stderr } = await exec(
        CHROME,
        [
          "--headless",
          "--disable-gpu",
          "--no-sandbox",
          "--enable-logging=stderr",
          "--v=0",
          "--window-size=960,540",
          "--virtual-time-budget=2500",
          `--screenshot=${shotPath}`,
          `file://${join(dir, "index.html")}`,
        ],
        { timeout: 25000, env: { ...process.env, LD_LIBRARY_PATH: CHROME_LD } },
      );
      screenshotOk = (await stat(shotPath).catch(() => null))?.size > 2000;
      for (const line of String(stderr || "").split("\n")) {
        if (
          /CONSOLE.*(?:Error|Uncaught|TypeError|ReferenceError|SyntaxError)|ERR_FILE_NOT_FOUND/i.test(
            line,
          )
        )
          consoleErrors.push(line.trim().slice(0, 200));
      }
    } catch (e) {
      consoleErrors.push(
        "Chromium failed: " + (e.stderr || e.message).slice(0, 180),
      );
    }
  }
  return {
    fileCount: files.length,
    totalLines: files.reduce((n, f) => n + f.lines, 0),
    totalBytes: files.reduce((n, f) => n + f.bytes, 0),
    files: files.map((f) => `${f.rel}(${f.lines}L)`),
    hasIndex,
    screenshotOk,
    syntaxErrors,
    consoleErrors,
  };
}

function summarizeRun(res, events) {
  const rows = res.rows || [];
  const tools = rows
    .filter((r) => r.role === "toolResult")
    .map((r) => ({ name: r.name, failed: !!r.failed }));
  const meters = rows.filter((r) => r.meter).map((r) => r.meter);
  const totals = meters.reduce(
    (a, m) => ({
      input: a.input + (m.input || 0),
      output: a.output + (m.output || 0),
      cacheRead: a.cacheRead + (m.cacheRead || 0),
      cacheWrite: a.cacheWrite + (m.cacheWrite || 0),
    }),
    { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  );
  const inf = rows
    .filter((r) => r.inference)
    .map((r) => `${r.inference.level}(${r.inference.reason})`);
  const reviews = events
    .filter((e) => e.event === "review")
    .map((e) => `${e.data.name}:${e.data.status}`);
  const last = rows.at(-1);
  return {
    ok: !last?.error,
    error: last?.error?.slice(0, 200),
    replyTail: (last?.body || "").trim().slice(-240),
    toolCalls: tools.length,
    toolErrors: tools.filter((t) => t.failed).length,
    toolCounts: tools.reduce(
      (m, t) => ((m[t.name] = (m[t.name] || 0) + 1), m),
      {},
    ),
    totals,
    effortPath: inf,
    reviews,
  };
}

async function runArena(name, dir, setupGit, fn) {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  if (setupGit) {
    const g = (...a) =>
      execFileSync(
        "git",
        ["-c", "user.name=arena", "-c", "user.email=arena@local", ...a],
        { cwd: dir },
      );
    g("init", "-q");
    await writeFile(join(dir, "README.md"), `# ${name}\n`);
    g("add", ".");
    g("commit", "-qm", "init");
  }
  const sessDir = await mkdtemp(join(tmpdir(), `uad-arena2-${name}-`));
  const engine = await makeEngine(sessDir);
  const start = Date.now();
  try {
    const turns = await fn(engine, dir);
    const shotPath = join(ARENA, `${name}.png`);
    const audit = await auditProject(dir, shotPath);
    const leftoverWorktrees = setupGit
      ? (await engine.call("worktrees", { cwd: dir }).catch(() => [])).length
      : 0;
    const out = {
      name,
      ms: Date.now() - start,
      leftoverWorktrees,
      turns,
      audit,
    };
    console.log(JSON.stringify(out));
    return out;
  } catch (e) {
    const out = {
      name,
      ms: Date.now() - start,
      fatal: e.message.slice(0, 240),
    };
    console.log(JSON.stringify(out));
    return out;
  } finally {
    await engine.close();
    await rm(sessDir, { recursive: true, force: true });
  }
}

// 1B: Orchestration Team (Lead = Local Gufo, Parallel Workers = Claude Haiku + Agy Hydrogen in Git worktrees) -> 3D Space Trench Game
const arena1B = () =>
  runArena(
    "1b_orch_gufo_team_game3d",
    join(ARENA, "game3d-v2"),
    true,
    async (eng, cwd) => {
      const runId = "a1b";
      const timer = setTimeout(
        () => eng.call("stop", { runId }).catch(() => {}),
        210000,
      );
      try {
        const res = await eng.call("run", {
          cwd,
          runId,
          mode: "code",
          model: "swift/qwen4-gufo",
          level: "off",
          adaptive: true,
          lean: true,
          optimize: true,
          orchestration: true,
          agents: ["claude", "agy"],
          ask: false,
          web: false,
          autoMemory: false,
          prompt: `Build a playable **3D Space Trench Starfighter Game** (offline \`file://index.html\`, classic \`<script>\` tags, zero CDNs).
REQUIRED STEPS:
1. Call \`implement_parallel\` ONCE with 2 fast tasks (minutes: 3):
   - \`claude\` (tier: "fast"): create \`engine3d.js\` exporting \`window.Game3D\` with 3D projected neon trench walls, starfield, enemies, lasers, explosions, boss, and \`start(canvas, hudCallbacks)\` (auto-renders animated 3D trench immediately on load!).
   - \`agy\` (tier: "fast"): create \`audio.js\` (\`window.AudioFX\` Web Audio laser/explosion synth) and \`style.css\` (sleek neon cockpit HUD overlay, crisp typography, fits 960x540 cleanly).
2. Call \`manage_worktree\` with \`action: "apply_all"\` to merge both worker branches into main and release them.
3. Write a concise \`index.html\` (<90 lines) wiring \`style.css\`, \`audio.js\`, \`engine3d.js\` together with HUD (score, shield, wave, boss HP, start button), and verify with \`node --check engine3d.js audio.js\`.`,
        });
        return [summarizeRun(res, eng.events)];
      } finally {
        clearTimeout(timer);
      }
    },
  );

// 3B: Local Solo (Gufo w/ Fix 2 chunked-write guard) -> 2D Neon Arena Roguelike
const arena3B = () =>
  runArena(
    "3b_local_gufo_roguelike",
    join(ARENA, "game2d-gufo-v2"),
    false,
    async (eng, cwd) => {
      const runId = "a3b";
      const timer = setTimeout(
        () => eng.call("stop", { runId }).catch(() => {}),
        180000,
      );
      try {
        const res = await eng.call("run", {
          cwd,
          runId,
          mode: "code",
          model: "swift/qwen4-gufo",
          level: "low",
          adaptive: true,
          lean: true,
          optimize: true,
          orchestration: false,
          ask: false,
          web: false,
          autoMemory: false,
          prompt: `Build a playable **2D Neon Arena Roguelike** (offline \`file://index.html\`, classic \`<script>\` tags). Keep each file modular and under 100 lines so every write succeeds cleanly:
- \`style.css\`: dark neon HUD (HP, XP, wave, dash cooldown, 3-card upgrade modal).
- \`entities.js\`: Player (WASD + mouse + Space dash), 3 enemy types + boss, bullets, particles, XP orbs.
- \`game.js\`: wave loop, 3-card upgrade picker, Web Audio blip/boom, auto-running live arena preview on load.
- \`index.html\`: wires everything cleanly.
Run \`node --check entities.js game.js\` to verify.`,
        });
        return [summarizeRun(res, eng.events)];
      } finally {
        clearTimeout(timer);
      }
    },
  );

// 4B: Warm CLI Agent (Claude Haiku low effort, 2 turns: build + visual Chromium self-critique) -> 3D Solar System Sandbox
const arena4B = () =>
  runArena(
    "4b_cli_haiku_solar3d",
    join(ARENA, "solar3d-haiku-v2"),
    false,
    async (eng, cwd) => {
      const runId1 = "a4b-1",
        runId2 = "a4b-2";
      const t1 = setTimeout(
        () => eng.call("stop", { runId: runId1 }).catch(() => {}),
        120000,
      );
      let r1, r2;
      try {
        r1 = await eng.call("run", {
          cwd,
          runId: runId1,
          mode: "code",
          model: "claude-code/haiku",
          level: "low",
          lean: true,
          ask: false,
          web: false,
          autoMemory: false,
          prompt: `Build a crisp, visually stunning **3D Solar System & Orbital Sandbox** (offline \`file://index.html\`, classic \`<script>\` tags, zero CDNs).
Create 4 clean files: \`orbits.js\` (Sun + 8 planets + Saturn rings + asteroid belt + comet), \`render.js\` (3D perspective camera, drag orbit, wheel zoom, sun corona glow, orbit trails, labels), \`style.css\` (clean floating HUD fitting 960x540 with zero overlap), and \`index.html\` (planet inspector, time-warp slider, pause, camera presets). Run \`node --check orbits.js render.js\`.`,
        });
      } finally {
        clearTimeout(t1);
      }
      const s1 = summarizeRun(r1, eng.events);
      if (r1?.id) {
        const t2 = setTimeout(
          () => eng.call("stop", { runId: runId2 }).catch(() => {}),
          90000,
        );
        try {
          r2 = await eng.call("run", {
            id: r1.id,
            cwd,
            runId: runId2,
            mode: "code",
            model: "claude-code/haiku",
            level: "low",
            lean: true,
            ask: false,
            web: false,
            autoMemory: false,
            prompt: `Take a 960x540 headless Chromium screenshot of index.html to preview.png using the installed Chromium command, inspect preview.png with Read, and fix any overlap, clipping, or blank-canvas bug. Report concisely.`,
          });
        } finally {
          clearTimeout(t2);
        }
      }
      return [s1, r2 ? summarizeRun(r2, eng.events) : null].filter(Boolean);
    },
  );

// Run Haiku 4B in parallel with sequential local Gufo arenas (1B -> 3B) so local GPU has zero contention
const p4 = arena4B();
const r1b = await arena1B();
const r3b = await arena3B();
const r4b = await p4;
await writeFile(
  join(ARENA, "results-v2.json"),
  JSON.stringify([r1b, r3b, r4b], null, 2),
);
console.log("ARENA_V2_DONE");
