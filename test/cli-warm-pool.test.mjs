import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  runTurn,
  closeWarmCli,
  warmPoolStats,
  setWarmIdleMs,
} from "../desktop/cli.mjs";

test(
  "warm CLI pool reuses one persistent stream-json process across turns and tears down on config change or hibernate",
  { skip: process.platform === "win32" },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "uad-warm-"));
    const oldHome = process.env.HOME;
    process.env.HOME = home;
    setWarmIdleMs(60000);
    t.after(async () => {
      closeWarmCli(undefined, true);
      setWarmIdleMs(5 * 60000);
      process.env.HOME = oldHome;
      await rm(home, { recursive: true, force: true });
    });
    const bin = join(home, ".local/bin");
    await mkdir(bin, { recursive: true });
    const spawns = join(home, "spawns.log");

    // Fake persistent NDJSON server for both agy and claude
    const script = `#!/usr/bin/env node
const fs = require("node:fs");
const rl = require("node:readline").createInterface({ input: process.stdin });
fs.appendFileSync(${JSON.stringify(spawns)}, process.pid + ":" + process.argv.slice(2).join(" ") + "\\n");
const isAgy = process.argv[1].endsWith("/agy");
let n = 0;
rl.on("line", (line) => {
  if (!line.trim()) return;
  n++;
  const msg = JSON.parse(line);
  const text = isAgy ? msg.message.content : msg.message.content;
  if (isAgy) {
    console.log(JSON.stringify({ event: "init", conversation_id: "c-" + process.pid }));
    console.log(JSON.stringify({ event: "step_update", step_update: { step_type: "agent_response", text_delta: "turn-" + n + ":" + text.slice(-6), state: "DONE" } }));
    console.log(JSON.stringify({ event: "result", result: { status: "SUCCESS", conversation_id: "c-" + process.pid, response: "turn-" + n + ":" + text.slice(-6), usage: { input_tokens: 50, output_tokens: 5, cache_read_tokens: 40 } } }));
  } else {
    console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "s-" + process.pid }));
    console.log(JSON.stringify({ type: "result", subtype: "success", session_id: "s-" + process.pid, result: "turn-" + n + ":" + text.slice(-6), usage: { input_tokens: 4, output_tokens: 5, cache_read_input_tokens: 40 } }));
  }
});
`;
    await writeFile(join(bin, "agy"), script, { mode: 0o755 });
    await writeFile(join(bin, "claude"), script, { mode: 0o755 });

    // 1. Two consecutive Antigravity turns reuse the EXACT same child process
    const a1 = await runTurn({
      provider: "antigravity",
      id: "gemini-4-hydrogen-low",
      level: "off",
      mode: "plan",
      cwd: home,
      prompt: "first!",
      system: "sys",
      lean: true,
      sessionKey: "sess-a",
      on() {},
    });
    assert.equal(a1.warm, false);
    assert.equal(a1.text, "turn-1:first!");
    const a2 = await runTurn({
      provider: "antigravity",
      id: "gemini-4-hydrogen-low",
      level: "off",
      mode: "plan",
      cwd: home,
      prompt: "second",
      system: "",
      conversation: a1.conversation,
      lean: true,
      sessionKey: "sess-a",
      on() {},
    });
    assert.equal(a2.warm, true, "second turn must reuse warm process");
    assert.equal(a2.text, "turn-2:second");
    assert.equal(warmPoolStats().length, 1);

    // 2. Mode change replaces the warm process cleanly
    const a3 = await runTurn({
      provider: "antigravity",
      id: "gemini-4-hydrogen-low",
      level: "off",
      mode: "code",
      cwd: home,
      prompt: "third!",
      system: "sys2",
      conversation: a2.conversation,
      lean: true,
      sessionKey: "sess-a",
      on() {},
    });
    assert.equal(a3.warm, false, "mode change spawns fresh process");
    assert.equal(a3.text, "turn-1:third!");

    // 3. Two consecutive Claude turns reuse one persistent process
    const c1 = await runTurn({
      provider: "claude-code",
      id: "haiku",
      level: "low",
      mode: "chat",
      cwd: home,
      prompt: "hello1",
      system: "s",
      lean: true,
      sessionKey: "sess-c",
      on() {},
    });
    const c2 = await runTurn({
      provider: "claude-code",
      id: "haiku",
      level: "low",
      mode: "chat",
      cwd: home,
      prompt: "hello2",
      system: "s",
      conversation: c1.conversation,
      lean: true,
      sessionKey: "sess-c",
      on() {},
    });
    assert.equal(c1.warm, false);
    assert.equal(c2.warm, true);
    assert.equal(c2.text, "turn-2:hello2");
    assert.equal(warmPoolStats().length, 2);

    // 4. Hibernation teardown closes all idle warm processes cleanly
    assert.equal(closeWarmCli(), 2);
    assert.equal(warmPoolStats().length, 0);

    // Verify exact process count: 2 agy spawns (first + mode change) + 1 claude spawn = 3 total for 5 turns!
    const lines = (await readFile(spawns, "utf8")).trim().split("\n");
    assert.equal(
      lines.length,
      3,
      `Expected 3 spawns for 5 turns, got ${lines.length}`,
    );
  },
);

test(
  "warm CLI pool preserves current AsyncLocalStorage runId for live tool and delta events",
  { skip: process.platform === "win32" },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "uad-warm-als-"));
    const oldHome = process.env.HOME;
    process.env.HOME = home;
    setWarmIdleMs(60000);
    t.after(async () => {
      closeWarmCli(undefined, true);
      setWarmIdleMs(5 * 60000);
      process.env.HOME = oldHome;
      await rm(home, { recursive: true, force: true });
    });
    const bin = join(home, ".local/bin");
    await mkdir(bin, { recursive: true });
    const script = `#!/usr/bin/env node
const rl = require("node:readline").createInterface({ input: process.stdin });
let n = 0;
rl.on("line", (line) => {
  if (!line.trim()) return;
  n++;
  const cid = "c-" + process.pid;
  console.log(JSON.stringify({ event: "init", conversation_id: cid }));
  console.log(JSON.stringify({ event: "step_update", step_update: { conversation_id: cid, step_index: n * 10, step_type: "tool", tool_name: "read_file", tool_info: { parameters: { Path: "/tmp/a" } }, state: "ACTIVE" } }));
  console.log(JSON.stringify({ event: "step_update", step_update: { conversation_id: cid, step_index: n * 10, step_type: "tool", tool_name: "read_file", tool_info: { output: "ok" }, state: "DONE" } }));
  console.log(JSON.stringify({ event: "step_update", step_update: { conversation_id: cid, step_index: n * 10 + 1, step_type: "agent_response", text_delta: "reply-" + n, state: "DONE" } }));
  console.log(JSON.stringify({ event: "result", result: { status: "SUCCESS", conversation_id: cid, response: "reply-" + n, usage: { input_tokens: 10, output_tokens: 5, cache_read_tokens: 0 } } }));
});
`;
    await writeFile(join(bin, "agy"), script, { mode: 0o755 });

    const als = new AsyncLocalStorage();
    const seen = [];
    const on = (type, data) =>
      seen.push({ runId: als.getStore()?.runId, type, data });

    const t1 = await als.run({ runId: "TURN-1" }, () =>
      runTurn({
        provider: "antigravity",
        id: "gemini-helium-high",
        level: "off",
        mode: "code",
        cwd: home,
        prompt: "one",
        system: "s",
        lean: true,
        sessionKey: "als-sess",
        on,
      }),
    );
    assert.equal(t1.warm, false);
    const t2 = await als.run({ runId: "TURN-2" }, () =>
      runTurn({
        provider: "antigravity",
        id: "gemini-helium-high",
        level: "off",
        mode: "code",
        cwd: home,
        prompt: "two",
        system: "",
        conversation: t1.conversation,
        lean: true,
        sessionKey: "als-sess",
        on,
      }),
    );
    assert.equal(t2.warm, true);

    for (const type of ["tool", "cliResult", "toolEnd", "delta"]) {
      const t1Ev = seen.filter((e) => e.runId === "TURN-1" && e.type === type);
      const t2Ev = seen.filter((e) => e.runId === "TURN-2" && e.type === type);
      assert.equal(t1Ev.length, 1, `expected 1 ${type} event for TURN-1`);
      assert.equal(
        t2Ev.length,
        1,
        `expected 1 ${type} event for TURN-2 (got stale runId?)`,
      );
    }
  },
);
