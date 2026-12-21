import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fixture } from "./fixture.mjs";
import { snapshot } from "../desktop/supervisor.mjs";
import { reviewerEnvironment } from "../desktop/review.mjs";

function client(env) {
  const events = [],
    pending = new Map();
  let seq = 0;
  const child = spawn(process.execPath, ["desktop/engine.mjs"], {
    env,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  let allow = false;
  createInterface({ input: child.stdout }).on("line", (line) => {
    const m = JSON.parse(line);
    if (m.event) {
      events.push(m);
      if (m.event === "approve") call("approve", { id: m.data.id, allow });
      return;
    }
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) p.reject(Error(m.error));
    else p.resolve(m.result);
  });
  child.on("exit", () => {
    for (const p of pending.values()) p.reject(Error("Exited"));
  });
  return {
    events,
    call,
    allow(v) {
      allow = v;
    },
    close: () => child.stdin.end(),
  };
}
test("supervisor context retains the task but omits hidden and binary data", () => {
  const text = snapshot(
    [
      { role: "system", content: "private instructions" },
      {
        role: "user",
        content: [
          { type: "text", text: "original task" },
          { type: "image", data: "private image" },
        ],
      },
      {
        role: "assistant",
        content: [{ type: "thinking", thinking: "private reasoning" }],
      },
      {
        role: "toolResult",
        content: [{ type: "text", text: "x".repeat(30000) + "recent result" }],
      },
    ],
    "plan",
    2000,
  );
  assert.ok(text.length <= 2000);
  assert.match(text, /original task/);
  assert.match(text, /recent result/);
  assert.doesNotMatch(text, /private/);
});
test("reviewers get no ambient provider keys", () => {
  const e = reviewerEnvironment({
    PATH: "/bin",
    HOME: "/home",
    OPENAI_API_KEY: "x",
    ANTHROPIC_API_KEY: "y",
    GEMINI_API_KEY: "z",
  });
  assert.equal(e.PATH, "/bin");
  assert.equal(e.OPENAI_API_KEY, undefined);
  assert.equal(e.ANTHROPIC_API_KEY, undefined);
  assert.equal(e.GEMINI_API_KEY, undefined);
});
async function crewTurn({ f, c, call, opts, model, supervisor }) {
  const crew = {
    strategy: "council",
    worker: model,
    research: supervisor,
    advisor: supervisor,
    count: 2,
  };
  const start = f.requests.length;
  const report = await call("run", {
    ...opts,
    mode: "plan",
    orchestration: true,
    crew,
    supervisor,
    autoSupervisor: true,
    prompt: "Review the next research step.",
  });
  assert.deepEqual(
    report.teamReports.map((r) => r.role),
    ["researcher", "experimenter", "advisor", "supervisor"],
  );
  assert.ok(
    report.teamReports.every((r) => r.ok),
    JSON.stringify(report.teamReports),
  );
  assert.equal(f.requests.length - start, 5);
  assert.match(JSON.stringify(f.requests.at(-1).messages), /Routes: worker=/);
  assert.deepEqual(
    (await call("load", { id: report.id })).teamReports,
    report.teamReports,
  );
  c.allow(false);
  const n = f.requests.length;
  await assert.rejects(
    call("run", {
      ...opts,
      mode: "plan",
      orchestration: true,
      crew,
      ask: true,
      prompt: "No access",
    }),
    /denied/,
  );
  assert.equal(f.requests.length, n);
  c.allow(true);
  let before = f.requests.length;
  const recovered = await call("run", { ...opts, prompt: "silent test" });
  assert.equal(
    f.requests.length - before,
    2,
    JSON.stringify(recovered.rows.at(-1)),
  );
  assert.match(recovered.rows.at(-1).body, /Streaming/);
  assert.equal(recovered.rows.filter((r) => r.role === "user").length, 1);
  before = f.requests.length;
  const exhausted = await call("run", { ...opts, prompt: "always silent" });
  assert.equal(f.requests.length - before, 2);
  assert.match(exhausted.rows.at(-1).error, /Output limit/);
}
test(
  "real SDK: local model, tool approvals, persistence, branches, consultants and cancellation",
  {
    timeout: 60000,
    skip:
      process.platform === "win32" &&
      "POSIX mock CLI scripts; exercised on Linux",
  },
  async (t) => {
    const f = await fixture();
    await mkdir(f.env.PI_CODING_AGENT_DIR, { recursive: true });
    await writeFile(
      join(f.env.PI_CODING_AGENT_DIR, "models.json"),
      JSON.stringify({
        providers: {
          mock: {
            baseUrl: `http://127.0.0.1:${f.port}/v1`,
            api: "openai-completions",
            apiKey: "fixture",
            compat: { supportsReasoningEffort: true },
            models: [
              {
                id: "adaptive-test",
                reasoning: true,
                contextWindow: 32768,
                maxTokens: 2048,
              },
            ],
          },
        },
      }),
    );
    const c = client(f.env);
    t.after(async () => {
      c.close();
      await f.close();
    });
    for (const agent of ["claude", "gemini"])
      await writeFile(
        join(f.home, "bin", agent),
        `#!/bin/sh\ncase "$*" in *plan*) echo "${agent} plan";; *) exit 5;; esac\nwhile read -r line; do echo "$line"; done\n`,
        { mode: 0o755 },
      );
    const { call, events } = c;
    const init = await call("init");
    assert.equal(init.home, f.home);
    assert.equal(init.agents.claude, true);
    await assert.rejects(
      call("discover", { port: f.port, host: "example.com" }),
    );
    const local = await call("discover", { port: f.port });
    const model = local.models.find((m) => m.id === "studio-test")?.key;
    assert.ok(model, JSON.stringify(local));
    const opts = {
      cwd: init.base,
      mode: "chat",
      model,
      level: "off",
      prompt: "hi",
      memory: "Use Bun in this project",
    };
    const first = await call("run", opts);
    assert.match(first.rows.at(-1).body, /Streaming/, JSON.stringify(first));
    assert.ok(events.some((e) => e.event === "delta"));
    assert.match(JSON.stringify(f.requests[0].messages), /Use Bun/);
    assert.equal(f.requests[0].tools?.length || 0, 0);
    assert.equal((await call("list"))[0].id, first.id);
    assert.deepEqual(await call("search", { q: "streaming" }), [first.id]);
    await call("rename", { id: first.id, title: "Local test" });
    assert.equal((await call("load", { id: first.id })).title, "Local test");
    const checkpoint = await call("run", {
      ...opts,
      prompt: "checkpoint test",
    });
    const from = events.length;
    // Exceed the local fixture's working window to trigger SDK auto-compaction.
    await call("run", {
      ...opts,
      id: checkpoint.id,
      prompt: "recent turn ".repeat(9000),
    });
    const statuses = events
      .slice(from)
      .filter((e) => e.event === "status")
      .map((e) => e.data);
    assert.ok(statuses.includes(`Compacting · ${model}…`));
    assert.ok(statuses.includes("Resuming…"), JSON.stringify(statuses));
    const fork = await call("fork", { id: first.id });
    assert.notEqual(fork.id, first.id);
    assert.equal((await call("list")).length, 3);
    const bg = await call("run", {
      ...opts,
      id: fork.id,
      mode: "code",
      jobWake: true,
      prompt: "run_background test",
    });
    assert.ok(bg.background?.marker, JSON.stringify(bg.rows.slice(-2)));
    assert.equal(
      await call("watchReady", {
        cwd: opts.cwd,
        id: "job-test",
        marker: bg.background.marker,
        until: Date.now() + 8000,
      }),
      true,
    );
    const fsJob = await import("node:fs/promises");
    assert.match(
      await fsJob.readFile(opts.cwd + "/" + bg.background.log, "utf8"),
      /^EXIT OK[\s\S]*job-ok/,
    );
    const write = {
      ...opts,
      mode: "code",
      ask: true,
      prompt: "write test",
      id: fork.id,
    };
    const denied = await call("run", write);
    assert.ok(
      denied.rows.some((r) => r.failed && r.body.includes("denied")),
      JSON.stringify(denied),
    );
    await assert.rejects(readFile(join(init.base, "hello.md")));
    assert.ok(
      events.some((e) => e.event === "approve" && e.data.tool === "write"),
    );
    c.allow(true);
    await call("run", write);
    assert.equal(await readFile(join(init.base, "hello.md"), "utf8"), "Hello!");
    const read = await call("run", {
      ...opts,
      mode: "plan",
      prompt: "read test",
    });
    assert.ok(
      read.rows.some((r) => r.role === "toolResult" && r.body === "Hello!"),
      JSON.stringify(read),
    );
    assert.deepEqual(
      f.requests
        .at(-1)
        .tools.map((t) => t.function.name)
        .sort(),
      [
        "find",
        "grep",
        "lab_inventory",
        "locate_symbol",
        "ls",
        "project_map",
        "read",
        "recall_memory",
        "usage",
      ],
    );
    const supervisor = local.models.find((m) => m.id === "studio-wise").key;
    const supervised = {
      ...opts,
      supervisor,
      mode: "plan",
      id: read.id,
      prompt: "ask_supervisor test",
    };
    await call("run", {
      ...supervised,
      orchestration: true,
      prompt: "combined team smoke test",
    });
    const teamTools = f.requests.at(-1).tools.map((t) => t.function.name);
    assert.ok(
      teamTools.includes("delegate_agent") &&
        teamTools.includes("ask_supervisor"),
    );
    await assert.rejects(
      call("run", { ...supervised, supervisor: model }),
      /Supervisor requires/,
    );
    c.allow(false);
    const before = f.requests.length;
    await call("run", { ...supervised, ask: true });
    assert.ok(
      events.some(
        (e) => e.event === "approve" && e.data.tool === "ask_supervisor",
      ),
    );
    assert.ok(!f.requests.slice(before).some((r) => r.model === "studio-wise"));
    c.allow(true);
    await call("run", supervised);
    const advice = f.requests.at(-2);
    assert.equal(advice.model, "studio-wise");
    assert.equal(advice.tools?.length || 0, 0);
    for (const text of [
      "Use Bun",
      "read test",
      "Hello!",
      "ask_supervisor test",
      "What should I verify?",
    ])
      assert.ok(JSON.stringify(advice.messages).includes(text), text);
    assert.equal(f.requests.at(-1).model, "studio-test");
    assert.match(
      JSON.stringify(f.requests.at(-1).messages.at(-1)),
      /Verify the file contents/,
    );
    const review = await call("run", {
      ...opts,
      mode: "plan",
      orchestration: true,
      agents: ["claude", "gemini"],
      prompt: "consult test",
    });
    assert.ok(
      review.rows.some(
        (r) =>
          r.body?.includes("claude plan") && r.body.includes("gemini plan"),
      ),
      JSON.stringify(review),
    );
    assert.equal(
      events.filter((e) => e.event === "review" && e.data.status === "done")
        .length,
      2,
    );
    await crewTurn({ f, c, call, opts, model, supervisor });
    const smart = {
      ...opts,
      mode: "plan",
      adaptive: true,
      optimize: true,
      prompt: "read test",
      autoMemory: false,
    };
    await writeFile(join(init.base, "hello.md"), "R".repeat(4200));
    const trace1 = await call("run", smart);
    const trace2 = await call("run", { ...smart, id: trace1.id });
    // Prefix stability: the second turn re-sends the first turn's messages byte-identically (cache hit),
    // instead of folding the older duplicate read and re-billing the whole context.
    const firstTurn = f.requests.at(-3).messages,
      last = f.requests.at(-1).messages;
    assert.equal(
      JSON.stringify(last.slice(0, firstTurn.length)),
      JSON.stringify(firstTurn),
    );
    assert.equal(trace2.rows.filter((r) => r.inference).length, 4);
    const restored = await call("load", { id: trace2.id });
    assert.equal(
      restored.rows.filter((r) => r.body?.includes("R".repeat(4200))).length,
      2,
    );
    const dynamic = await call("run", {
      ...smart,
      model: "mock/adaptive-test",
      level: "medium",
    });
    assert.deepEqual(
      dynamic.rows.filter((r) => r.inference).map((r) => r.inference.level),
      ["medium", "high"],
    );
    assert.deepEqual(
      f.requests.slice(-2).map((r) => r.reasoning_effort),
      ["medium", "high"],
    );
    const beforeCut = f.requests.length;
    const cut = await call("run", {
      ...opts,
      mode: "code",
      prompt: "truncated write test",
      autoMemory: false,
    });
    assert.match(
      cut.rows.at(-1).error,
      /Loop guard: write hit the output limit twice/,
    );
    assert.equal(f.requests.length - beforeCut, 2);
    assert.match(
      JSON.stringify(f.requests.at(-1).messages),
      /small first module/,
    );
    await assert.rejects(readFile(join(init.base, "partial.txt")), {
      code: "ENOENT",
    });
    // Keep the guard fixture independent of the preceding large-output archive test.
    await writeFile(join(init.base, "hello.md"), "stable read");
    const startCount = f.requests.length;
    const loop = await call("run", {
      ...opts,
      mode: "plan",
      prompt: "loop guard test",
      autoMemory: false,
    });
    assert.match(loop.rows.at(-1).error, /Loop guard: read/);
    const loopCalls = f.requests
      .slice(startCount)
      .filter((r) => JSON.stringify(r.messages).includes("loop guard test"));
    assert.equal(loopCalls.length, 5);
    assert.match(JSON.stringify(loopCalls.at(-1).messages), /Loop warning/);
    const wait = call("run", { ...opts, prompt: "wait test" });
    await new Promise((r) => setTimeout(r, 180));
    await assert.rejects(call("run", opts), /Finish/);
    const other = await call("run", {
      ...opts,
      prompt: "other session",
      runId: "second",
      mode: "code",
      agents: ["claude"],
    });
    assert.match(other.rows.at(-1).body, /Streaming/);
    assert.ok(
      !f.requests.at(-1).tools.some((t) => t.function.name === "consult"),
    );
    await call("stop");
    await wait;
    const n = events.filter((e) => e.event === "approve").length;
    await call("run", { ...write, ask: false });
    assert.equal(events.filter((e) => e.event === "approve").length, n);
  },
);

test(
  "supervisor supports CLI models (Claude Code and Antigravity)",
  {
    timeout: 60000,
    skip:
      process.platform === "win32" &&
      "POSIX mock CLI scripts; exercised on Linux",
  },
  async (t) => {
    const f = await fixture();
    const claudeLog = join(f.home, "claude-sup.json");
    const agyLog = join(f.home, "agy-sup.json");
    await writeFile(
      join(f.home, "bin", "claude"),
      `#!${process.execPath}
const fs = require('node:fs');
let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => stdin += c);
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(claudeLog)}, JSON.stringify({ argv: process.argv.slice(2), stdin }));
  console.log(JSON.stringify({
    type: 'result', subtype: 'success', is_error: false,
    result: 'Claude supervisor advice: check edge cases.',
    usage: { input_tokens: 40, output_tokens: 12 }, total_cost_usd: 0,
  }));
});
`,
      { mode: 0o755 },
    );
    await writeFile(
      join(f.home, "bin", "agy"),
      `#!${process.execPath}
const fs = require('node:fs');
const argv = process.argv.slice(2);
if (argv[0] === 'models') {
  console.log('gemini-4-neon-high\\tGemini 4 Neon (High)');
  process.exit(0);
}
const stdin = fs.readFileSync(0, 'utf8');
fs.writeFileSync(${JSON.stringify(agyLog)}, JSON.stringify({ argv, stdin }));
console.log(JSON.stringify({
  event: 'result',
  result: {
    status: 'SUCCESS',
    response: 'Antigravity supervisor advice: verify invariants.',
    usage: { input_tokens: 50, output_tokens: 15 },
  },
}));
`,
      { mode: 0o755 },
    );
    const c = client(f.env);
    t.after(async () => {
      c.close();
      await f.close();
    });
    const { call, events } = c;
    const init = await call("init");
    assert.ok(init.models.some((m) => m.key === "claude-code/opus"));
    assert.ok(
      init.models.some((m) => m.key === "antigravity/gemini-4-neon-high"),
    );
    const local = await call("discover", { port: f.port });
    const worker = local.models.find((m) => m.id === "studio-test").key;
    const base = {
      cwd: init.base,
      mode: "plan",
      model: worker,
      level: "off",
      instructions: "Check bounds",
      ask: false,
    };

    // Approval denial prevents invoking the CLI supervisor.
    c.allow(false);
    await call("run", {
      ...base,
      ask: true,
      supervisor: "claude-code/opus",
      prompt: "ask_supervisor test",
    });
    assert.ok(
      events.some(
        (e) =>
          e.event === "approve" &&
          e.data.tool === "ask_supervisor" &&
          e.data.args.cli === true,
      ),
    );
    await assert.rejects(readFile(claudeLog, "utf8"));

    // Claude Code supervisor receives read-only flags, no persistence, context and question.
    c.allow(true);
    const claudeRun = await call("run", {
      ...base,
      supervisor: "claude-code/opus",
      prompt: "ask_supervisor test",
    });
    const claudeCall = JSON.parse(await readFile(claudeLog, "utf8"));
    assert.ok(claudeCall.argv.includes("--no-session-persistence"));
    assert.ok(
      claudeCall.argv.includes("--model") &&
        claudeCall.argv[claudeCall.argv.indexOf("--model") + 1] === "opus",
    );
    assert.ok(
      claudeCall.argv.includes("--tools") &&
        claudeCall.argv[claudeCall.argv.indexOf("--tools") + 1] === "",
    );
    assert.match(claudeCall.stdin, /Check bounds/);
    assert.match(claudeCall.stdin, /What should I verify\?/);
    assert.match(
      JSON.stringify(f.requests.at(-1).messages.at(-1)),
      /Claude supervisor advice: check edge cases/,
    );

    // Antigravity supervisor receives plan mode, disabled slash commands, model ID, context and question.
    await call("run", {
      ...base,
      id: claudeRun.id,
      supervisor: "antigravity/gemini-4-neon-high",
      prompt: "ask_supervisor test",
    });
    const agyCall = JSON.parse(await readFile(agyLog, "utf8"));
    assert.ok(
      agyCall.argv.includes("--mode") &&
        agyCall.argv[agyCall.argv.indexOf("--mode") + 1] === "plan",
    );
    assert.ok(agyCall.argv.includes("--disable-slash-commands"));
    assert.ok(
      agyCall.argv.includes("--model") &&
        agyCall.argv[agyCall.argv.indexOf("--model") + 1] ===
          "gemini-4-neon-high",
    );
    assert.ok(
      agyCall.argv.includes("--input-format") &&
        agyCall.argv[agyCall.argv.indexOf("--input-format") + 1] ===
          "stream-json",
    );
    const agyContent = JSON.parse(agyCall.stdin.trim()).message.content;
    assert.match(agyContent, /Check bounds/);
    assert.match(agyContent, /What should I verify\?/);
    assert.match(
      JSON.stringify(f.requests.at(-1).messages.at(-1)),
      /Antigravity supervisor advice: verify invariants/,
    );
  },
);
