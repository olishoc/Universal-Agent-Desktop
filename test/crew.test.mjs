import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { brief, compare, experimentTool, survey } from "../desktop/crew.mjs";
import { delegateTasks, parseTarget } from "../desktop/delegate.mjs";
import { checkpoint, protocol, plan, verdict } from "../ui/supergoal.mjs";
import { guardTools } from "../desktop/tool-guard.mjs";

test("alias resolution, validated roles, bounded concurrency and ordered reports", async () => {
  assert.equal(parseTarget("glimmer").key, "swift/muse-glimmer-team");
  assert.throws(() => brief("not-a-role", "x"));
  assert.throws(() => brief("advisor", "x", "a".repeat(3001)));
  let active = 0,
    peak = 0;
  const { results } = await delegateTasks({
    cwd: process.cwd(),
    mode: "review",
    concurrency: 2,
    cliLocator: () => true,
    tasks: ["haiku", "helium", "haiku"].map((target) => ({
      target,
      role: "advisor",
      task: "rank alternatives",
      handoff: "test passed",
    })),
    cliRunner: async (_target, task) => {
      assert.match(task, /test passed/);
      peak = Math.max(peak, ++active);
      await new Promise((r) => setTimeout(r, 8));
      active--;
      return "ok";
    },
  });
  assert.equal(peak, 2);
  assert.deepEqual(
    results.map((r) => r.index),
    [1, 2, 3],
  );
  assert.ok(results.every((r) => r.ok && r.role === "advisor"));
});

test("comparison sends the same problem to each worker and omits provider labels for the judge", async () => {
  const calls = [];
  await compare(
    async (tasks) => {
      calls.push(tasks);
      return {
        results: tasks.map((t) => ({
          target: t.target,
          ok: true,
          report: "control",
        })),
      };
    },
    "helium,haiku",
    "glimmer",
    "compare",
  );
  assert.equal(calls[0][0].task, calls[0][1].task);
  assert.equal(calls[1][0].handoff, "A: control\nB: control");
});

test("wide fan-out vs deep sequential challenge; no synthesis after total failure", async () => {
  for (const depth of ["wide", "deep"]) {
    const calls = [];
    const result = await survey(
      async (tasks) => {
        calls.push(tasks);
        return {
          results: tasks.map((t) => ({
            role: t.role,
            ok: true,
            report: "verified",
          })),
        };
      },
      "glimmer",
      "question",
      depth,
    );
    assert.deepEqual(
      calls.map((x) => x.length),
      depth === "wide" ? [3, 1] : [1, 1, 1, 1],
    );
    assert.match(calls[1][0].handoff, /researcher: verified/);
    assert.equal(result.final.role, "synthesizer");
  }
  assert.equal(
    (
      await survey(
        async () => ({ results: [{ ok: false }] }),
        "haiku",
        "question",
      )
    ).final,
    null,
  );
});

test("overnight simulation: 80 rounds, repeated test stops, waits and quota preserve evidence", () => {
  let g = {
    round: 0,
    persistent: true,
    orchestration: true,
    goal: "maximize utility\nno test leakage",
    model: "main",
    fallback: "backup",
  };
  for (let i = 0; i < 80; i++) {
    const body = `**EVIDENCE:** mask=${i} | score=0.5\nSUPERGOAL: CONTINUE — change mask`;
    const p = checkpoint(g, verdict({ role: "assistant", body }), body);
    g = { ...g, ...p, round: i + 1 };
    assert.equal(p.stalls, 0);
  }
  assert.equal(g.trail.length, 6);
  assert.match(protocol(g, 81, g.outcome), /no test leakage/);
  for (const kind of ["wait", "limit"])
    assert.deepEqual(checkpoint(g, { kind }).trail, g.trail);
  for (let i = 1; i <= 4; i++)
    g = {
      ...g,
      ...checkpoint(
        g,
        { kind: "continue" },
        `EVIDENCE: mask=79 | nominal stride=${i}`,
      ),
    };
  assert.equal(plan(g, g.outcome).state, "blocked");
  assert.equal(
    checkpoint(g, { kind: "continue" }, "EVIDENCE: new | falsified").stalls,
    0,
  );
});

test("checkpoint warning is emitted before tool exhaustion", async () => {
  const [tool] = guardTools(
    [{ name: "probe", execute: async () => ({ content: [] }) }],
    () => {},
    64,
  );
  let r;
  for (let i = 0; i < 40; i++) r = await tool.execute(i, { i });
  assert.match(r.content[0].text, /24 tool calls/);
});

test("experiment tool keeps untrusted Python out of host shell syntax", async () => {
  const code = 'print("$(echo never)")\n# UAD_BATCH\nprint(4)';
  let approved = false;
  const shell = { execute: (_, opts) => opts };
  const tool = experimentTool(shell, shell, async () => {
    approved = true;
  });
  const jobs = [{ name: "trial", code, seconds: 5 }];
  const sync = await tool.execute(1, { jobs, background: false });
  assert.ok(approved);
  assert.equal(sync.timeout, 65);
  assert.deepEqual(JSON.parse(sync.command.split("\n")[1]), jobs);
  assert.match(sync.command, /<<'UAD_BATCH'/);
  assert.equal((await tool.execute(2, { jobs })).minutes, 3);
});

test(
  "Linux lab limits and isolation",
  { skip: !process.env.UAD_LAB_TEST },
  () => {
    const batch = [
      {
        name: "audit",
        code: `import os,socket,numpy as np,scipy
assert not os.path.exists('/home/me') and not os.path.exists('/dev/dxg')
assert socket.if_nameindex()==[(1,'lo')]
try: open('/usr/forbidden','w')
except OSError: pass
else: raise RuntimeError('writable system mount')
print(np.arange(4).sum())`,
      },
      { name: "timeout", seconds: 1, code: "import time;time.sleep(10)" },
    ];
    const result = spawnSync("python3", ["desktop/lab.py"], {
      input: JSON.stringify(batch),
      encoding: "utf8",
      timeout: 8000,
    });
    const reports = result.stdout
      .trim()
      .split("\n")
      .map((x) => JSON.parse(x));
    assert.equal(reports.find((r) => r.name === "audit").output.trim(), "6");
    assert.equal(reports.find((r) => r.name === "timeout").ok, false);
    assert.equal(result.status, 1);
  },
);
