import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  commandName,
  commands,
  createGuard,
  explainStops,
  level,
  startMemoryGuard,
} from "../desktop/memory-guard.mjs";

const GB = 1024 ** 3;
const row = (pid, ppid, gb, extra = {}) => ({
  pid,
  ppid,
  bytes: gb * GB,
  args: ["python3", `job-${pid}.py`],
  ...extra,
});
// Plays a list of moments through the guard and returns what it stopped and reported.
function play(moments) {
  const stopped = [],
    reports = [];
  let at = 0,
    moment;
  const step = createGuard({
    memory: () =>
      [moment.wsl || { free: 12 * GB, total: 16 * GB }].concat(
        moment.windows === undefined
          ? []
          : [{ free: moment.windows * GB, total: 32 * GB, name: "Windows" }],
      ),
    processes: () => commands(moment.rows, 1),
    stop: (target, side) => stopped.push([target.pid, side.name || "WSL"]),
    report: (text) => reports.push(text),
    now: () => at,
  });
  for (moment of moments) at += step();
  return { stopped, reports };
}

test("levels scale with the machine", () => {
  assert.equal(level({ free: 10 * GB, total: 32 * GB }), "fine");
  assert.equal(level({ free: 4 * GB, total: 32 * GB }), "watch");
  assert.equal(level({ free: 1.8 * GB, total: 32 * GB }), "low");
  assert.equal(level({ free: 0.8 * GB, total: 32 * GB }), "empty");
  assert.equal(level({ free: 1.8 * GB, total: 8 * GB }), "fine");
});
test("a command is a whole tree below an agent, never the agent itself", () => {
  const found = commands(
    [
      row(10, 1, 0.3, { agent: true }),
      row(11, 10, 0.01),
      row(12, 11, 2),
      row(13, 12, 3),
      row(20, 1, 0.01),
      row(21, 20, 0.2, { agent: true }),
      row(22, 21, 4),
      row(30, 0, 6, { marked: true }),
      row(31, 30, 1, { marked: true }),
      row(99, 0, 9),
    ],
    1,
  );
  assert.deepEqual(
    found.map((c) => [c.pid, Math.round(c.bytes / GB)]),
    [
      [11, 5],
      [22, 4],
      [30, 7],
    ],
  );
});
test("the growing command is stopped, not the larger steady one", () => {
  const steady = row(10, 1, 6);
  const { stopped } = play([
    { windows: 4, rows: [steady, row(11, 1, 0.1)] },
    { windows: 3, rows: [steady, row(11, 1, 1)] },
    { windows: 1.5, rows: [steady, row(11, 1, 2.5)] },
  ]);
  assert.deepEqual(stopped, [[11, "Windows"]]);
});
test("steady work survives low memory and yields only when nothing is left", () => {
  const rows = [row(10, 1, 6), row(11, 1, 0.2)];
  const low = Array(40).fill({ windows: 1.5, rows });
  assert.deepEqual(play(low).stopped, []);
  assert.deepEqual(play([...low, { windows: 0.5, rows }]).stopped, [
    [10, "Windows"],
  ]);
});
test("WSL running out counts even when Windows has room", () => {
  const wsl = { free: 0.3 * GB, total: 16 * GB };
  const rows = [row(10, 1, 14)];
  assert.deepEqual(play(Array(2).fill({ wsl, windows: 9, rows })).stopped, [
    [10, "WSL"],
  ]);
});
test("memory used by other programs is reported once and nothing is stopped", () => {
  const { stopped, reports } = play(
    Array(200).fill({ windows: 0.6, rows: [row(10, 1, 0.3)] }),
  );
  assert.deepEqual(stopped, []);
  assert.equal(reports.length, 1);
  assert.match(reports[0], /0\.6 GB left on Windows/);
});
test("the name shown is the process that used the memory", () => {
  const shell = row(1, 0, 0.01, { args: ["/bin/bash", "-c", "long script"] });
  const python = row(2, 1, 9, {
    args: ["/usr/bin/python3", "fit.py", "--all"],
  });
  assert.equal(commandName([shell, python]), "python3 fit.py --all");
});
test(
  "a real command is stopped, told why, and nothing else is touched",
  { skip: process.platform !== "linux" },
  async () => {
    const reports = [];
    const shareWindowsMemory = startMemoryGuard((text) => reports.push(text));
    const folder = await mkdtemp(join(tmpdir(), "uad-memory-"));
    const log = await open(join(folder, "output"), "w");
    // About 1.2 GB, just over the size that may be stopped.
    const hog =
      "const b=[];for(let i=0;i<12;i++)b.push(Buffer.alloc(1e8,1));console.log('ready');setInterval(()=>{},1e3)";
    const command = `"${process.execPath}" -e "${hog}"; echo must-not-run`;
    const bystander = spawn("sleep", ["30"]);
    const run = async (stdio) => {
      const child = spawn("bash", ["-c", command], { stdio });
      let out = "";
      child.stdout?.on("data", (d) => (out += d));
      const closed = once(child, "close");
      const text = async () => out || readFile(join(folder, "output"), "utf8");
      while (!(await text()).includes("ready")) await sleep(20);
      const feed = setInterval(
        () => shareWindowsMemory({ free: 0.5 * GB, total: 32 * GB }),
        50,
      );
      const [, signal] = await closed;
      clearInterval(feed);
      // Windows has room again before the next command starts.
      shareWindowsMemory({ free: 20 * GB, total: 32 * GB });
      assert.equal(signal, "SIGKILL");
      return { content: [{ type: "text", text: await text() }] };
    };
    try {
      // A CLI agent's shell writes to a file, and the reason lands in it.
      const [{ text }] = (await run(["ignore", log.fd, log.fd])).content;
      assert.match(text, /\[UAD\] Stopped: this command was using 1\.\d GB/);
      assert.doesNotMatch(text, /must-not-run/);
      // The engine's own shell is a tool, and the call fails with the reason.
      const shell = explainStops({
        execute: () => run(["ignore", "pipe", "pipe"]),
      });
      await assert.rejects(shell.execute("1", { command }), (e) => {
        assert.match(e.message, /^ready\n\n\[UAD\] Stopped: /);
        return true;
      });
      assert.equal(bystander.exitCode, null);
      assert.equal(reports.length, 2);
      assert.match(reports[0], /^Stopped “node/);
    } finally {
      bystander.kill();
      await log.close();
      await rm(folder, { recursive: true });
    }
  },
);
test("an ordinary failure keeps its own message", async () => {
  const shell = explainStops({
    execute: async () => {
      throw Error("Command exited with code 2");
    },
  });
  await assert.rejects(shell.execute("1", { command: "false" }), {
    message: "Command exited with code 2",
  });
});
