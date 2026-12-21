// Stops a runaway agent command before it freezes the computer.
//
// WSL may take half of the machine's memory while Windows already uses most of it, so one
// command that keeps allocating locks up both. The kernel only steps in once WSL itself is
// full, long after Windows has started to thrash. This guard watches both sides and only
// ever stops commands that UAD's agents started, never the user's own programs.
import {
  closeSync,
  constants,
  openSync,
  readFileSync,
  readdirSync,
  writeSync,
} from "node:fs";
import { basename } from "node:path";
import {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} from "node:worker_threads";

const GB = 1024 ** 3;
const MARK = "UAD_ENGINE";
const RUNAWAY = GB / 2;
const WINDOW = 10000;
const DELAY = { fine: 500, watch: 300, low: 150, empty: 150 };
const AGENTS = new Set(["claude", "codex", "agy", "gemini", "pi"]);
const size = (bytes) => `${(bytes / GB).toFixed(1)} GB`;

// low: stop a command that is still growing. empty: stop the largest one, growing or not.
export function level({ free, total }) {
  if (free < Math.min(GB, total * 0.03)) return "empty";
  if (free < Math.min(2 * GB, total * 0.065)) return "low";
  return free < Math.min(5 * GB, total * 0.16) ? "watch" : "fine";
}

// Whole commands: the largest process trees below the engine that contain no agent. Commands
// that detached from their agent are found by the marker they inherited.
export function commands(rows, engine) {
  const below = new Map();
  for (const row of rows) {
    if (!below.has(row.ppid)) below.set(row.ppid, []);
    below.get(row.ppid).push(row);
  }
  const seen = new Set([engine]);
  const found = [];
  const tree = (row) => {
    const all = new Set([row]);
    for (const next of all)
      for (const child of below.get(next.pid) || []) all.add(child);
    return [...all];
  };
  const visit = (row) => {
    if (seen.has(row.pid)) return;
    const all = tree(row);
    if (all.some((r) => r.agent)) {
      seen.add(row.pid);
      (below.get(row.pid) || []).forEach(visit);
      return;
    }
    for (const r of all) seen.add(r.pid);
    const bytes = all.reduce((sum, r) => sum + r.bytes, 0);
    found.push({ pid: row.pid, rows: all, bytes });
  };
  (below.get(engine) || []).forEach(visit);
  const marked = new Set(rows.filter((r) => r.marked).map((r) => r.pid));
  for (const row of rows) if (row.marked && !marked.has(row.ppid)) visit(row);
  return found;
}

function choose(found, before, state, free) {
  const growth = (c) => c.bytes - (before.get(c.pid) || 0);
  const fastest = found.reduce(
    (a, b) => (!a || growth(b) > growth(a) ? b : a),
    null,
  );
  if (fastest && growth(fastest) > Math.max(RUNAWAY, free / 2)) return fastest;
  if (state !== "empty") return null;
  const largest = found.reduce(
    (a, b) => (!a || b.bytes > a.bytes ? b : a),
    null,
  );
  return largest?.bytes >= GB ? largest : null;
}

// The decision loop without any system access. `step` returns the delay until the next look.
export function createGuard({
  memory,
  processes,
  stop,
  report,
  now = Date.now,
}) {
  let samples = [],
    warned = -Infinity,
    emptySince = null;
  return function step() {
    const at = now();
    const ranked = memory()
      .map((side) => ({ ...side, state: level(side) }))
      .sort((a, b) => a.free / a.total - b.free / b.total);
    const order = ["empty", "low", "watch", "fine"];
    const worst = order
      .map((state) => ranked.find((side) => side.state === state))
      .find(Boolean);
    if (!worst || worst.state === "fine") {
      samples = [];
      emptySince = null;
      return DELAY.fine;
    }
    const found = processes();
    const before = samples[0]?.sizes || new Map();
    const settled = samples.length > 0;
    samples = [
      ...samples.filter((s) => at - s.at < WINDOW),
      { at, sizes: new Map(found.map((c) => [c.pid, c.bytes])) },
    ];
    if (worst.state === "watch") return DELAY.watch;
    // The first look has nothing to compare with, so a steady command would seem to be growing.
    if (!settled) return DELAY[worst.state];
    const target = choose(found, before, worst.state, worst.free);
    if (target) {
      stop(target, worst);
      samples = [];
      emptySince = null;
      return 2000;
    }
    emptySince = worst.state === "empty" ? (emptySince ?? at) : null;
    if (emptySince !== null && at - emptySince > 3000 && at - warned > 900000) {
      warned = at;
      report(
        `Memory is almost full: ${size(worst.free)} left${worst.name ? ` on ${worst.name}` : ""}. Close a large app or unload a local model.`,
      );
    }
    return DELAY[worst.state];
  };
}

export function commandName(rows) {
  const args = rows.reduce((a, b) => (b.bytes > a.bytes ? b : a)).args || [];
  const text = [basename(args[0] || "command"), ...args.slice(1)]
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 60 ? text.slice(0, 59) + "…" : text;
}

function readMemory() {
  const text = readFileSync("/proc/meminfo", "utf8");
  const field = (key) =>
    Number(new RegExp(`^${key}:\\s+(\\d+)`, "m").exec(text)?.[1]) * 1024;
  return { free: field("MemAvailable"), total: field("MemTotal") };
}

const isAgent = (args) =>
  args.slice(0, 2).some((a) => AGENTS.has(basename(a).replace(/\.m?js$/, "")));

// Ours, or left behind by an engine that is gone.
function isMarked(pid, engine) {
  const env = readFileSync(`/proc/${pid}/environ`, "utf8");
  const owner = new RegExp(`(?:^|\\0)${MARK}=(\\d+)`).exec(env)?.[1];
  if (!owner) return false;
  if (Number(owner) === engine) return true;
  try {
    return !readFileSync(`/proc/${owner}/cmdline`, "utf8").includes("engine");
  } catch {
    return true;
  }
}

export function readProcesses(engine) {
  const rows = [];
  for (const pid of readdirSync("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const status = readFileSync(`/proc/${pid}/status`, "utf8");
      const field = (key) =>
        Number(new RegExp(`^${key}:\\s+(\\d+)`, "m").exec(status)?.[1] || 0);
      if (field("Uid") !== process.getuid()) continue;
      const args = readFileSync(`/proc/${pid}/cmdline`, "utf8")
        .split("\0")
        .slice(0, -1);
      rows.push({
        pid: Number(pid),
        ppid: field("PPid"),
        bytes: (field("RssAnon") + field("RssShmem") + field("VmSwap")) * 1024,
        args,
        agent: isAgent(args),
        marked: isMarked(pid, engine),
      });
    } catch {
      // It ended while being read.
    }
  }
  return rows;
}

// Tells the agent why, in the command's own output. This reaches CLI agents, whose shells write
// to files or pipes. Shells run by the engine itself use sockets; see `explainStops`.
function explain(pid, text) {
  try {
    const { O_WRONLY, O_APPEND, O_NONBLOCK } = constants;
    const fd = openSync(`/proc/${pid}/fd/2`, O_WRONLY | O_APPEND | O_NONBLOCK);
    try {
      writeSync(fd, text);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Its output is already closed.
  }
}

function stopCommand(target, side, report) {
  const used = size(target.bytes);
  const left = `${size(side.free)} left${side.name ? ` on ${side.name}` : ""}`;
  const reason = `[UAD] Stopped: this command was using ${used} and the computer was almost out of memory (${left}). Use less memory before running it again: smaller batches, fewer workers, or streamed data.`;
  // Sent before the command ends, so the reason is known by the time its tool call returns.
  report({
    text: `Stopped “${commandName(target.rows)}”: it was using ${used} and the computer was almost out of memory. Everything else is still running.`,
    script: target.rows[0].args.join(" "),
    reason,
  });
  explain(target.pid, `\n${reason}\n`);
  // The shell goes first so it cannot start the next command in line.
  for (const { pid } of target.rows)
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
}

function watch(engine) {
  let windows = null;
  parentPort.on("message", (data) => {
    windows = { ...data, name: "Windows", at: Date.now() };
  });
  const report = (message) => parentPort.postMessage(message);
  const step = createGuard({
    memory: () => {
      // While Windows struggles its readings stop arriving, so an old one stays valid for a while.
      const recent = windows && Date.now() - windows.at < 15000;
      return recent ? [readMemory(), windows] : [readMemory()];
    },
    processes: () => commands(readProcesses(engine), engine),
    stop: (target, side) => stopCommand(target, side, report),
    report: (text) => report({ text }),
  });
  const loop = () => {
    let delay = DELAY.fine;
    try {
      delay = step();
    } finally {
      setTimeout(loop, delay);
    }
  };
  loop();
}

const stops = [];
// Wraps a shell tool so that a command stopped by the guard fails with the reason.
export function explainStops(shell) {
  return {
    ...shell,
    async execute(id, input, ...rest) {
      const started = Date.now();
      let result, failure;
      try {
        result = await shell.execute(id, input, ...rest);
      } catch (e) {
        failure = e;
      }
      // The guard's message and the end of the command can arrive in the same turn of the loop.
      await new Promise((resolve) => setImmediate(resolve));
      const stop = stops.find(
        (s) => s.at >= started && s.script.includes(input.command),
      );
      if (stop) {
        const output =
          failure?.message ?? result.content.map((c) => c.text || "").join("");
        throw Error(`${output.trimEnd()}\n\n${stop.reason}`.trim());
      }
      if (failure) throw failure;
      return result;
    },
  };
}

// Runs on its own thread so a busy engine cannot delay it. Returns a function that takes
// Windows' own readings, which WSL cannot see.
export function startMemoryGuard(report) {
  if (process.platform !== "linux") return () => {};
  process.env[MARK] = String(process.pid);
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { memoryGuard: process.pid },
  });
  worker.on("message", ({ text, script, reason }) => {
    if (reason) stops.push({ script, reason, at: Date.now() });
    if (stops.length > 16) stops.shift();
    report(text);
  });
  worker.on("error", (e) => console.error("Memory guard stopped:", e.message));
  worker.unref();
  return (reading) => worker.postMessage(reading);
}

if (!isMainThread && workerData?.memoryGuard) watch(workerData.memoryGuard);
