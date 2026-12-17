import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  runTurn,
  assistantMessage,
  cliHandoffMessages,
} from "../desktop/cli.mjs";

test("CLI handoff measures the imported transcript without corrupting metering", () => {
  const cli = assistantMessage("antigravity", {
    text: "ok",
    usage: { input_tokens: 27000000 },
    context: 120000,
  });
  const history = [{ role: "user" }, cli, { role: "custom" }];
  const projected = cliHandoffMessages(history, () => 123);
  assert.equal(projected[1].usage.totalTokens, 246);
  assert.equal(cli.usage.totalTokens, 27000000);
  assert.equal(cli.usage.context, 120000);
  assert.equal(projected[2], history[2]);
  const native = [
    ...history,
    { role: "assistant", api: "openai", usage: { totalTokens: 400 } },
  ];
  assert.equal(
    cliHandoffMessages(native, () => 0),
    native,
  );
  assert.equal(
    cliHandoffMessages(history, () => 60000)[1].usage.totalTokens,
    120000,
  );
});

test(
  "CLI streams retain post-tool answers without a final newline and flag cutoffs",
  { skip: process.platform === "win32" },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "uad-stream-"));
    const old = process.env.HOME;
    process.env.HOME = home;
    t.after(async () => {
      process.env.HOME = old;
      await rm(home, { recursive: true, force: true });
    });
    const bin = join(home, ".local/bin");
    await mkdir(bin, { recursive: true });
    for (const [provider, command, events] of [
      [
        "claude-code",
        "claude",
        [
          {
            type: "assistant",
            message: {
              usage: {
                input_tokens: 12,
                cache_read_input_tokens: 400,
                cache_creation_input_tokens: 50,
                output_tokens: 20,
              },
              content: [
                { type: "text", text: "Checking" },
                {
                  type: "tool_use",
                  id: "a",
                  name: "Read",
                  input: { path: "test" },
                },
              ],
            },
          },
          {
            type: "user",
            message: {
              content: [
                { type: "tool_result", tool_use_id: "a", content: "ok" },
              ],
            },
          },
          {
            type: "assistant",
            message: {
              usage: {
                input_tokens: 15,
                cache_read_input_tokens: 460,
                cache_creation_input_tokens: 10,
                output_tokens: 25,
              },
              content: [{ type: "text", text: "Finished" }],
            },
          },
          { type: "result", subtype: "success", result: "Finished" },
        ],
      ],
      [
        "antigravity",
        "agy",
        [
          {
            event: "step_update",
            step_update: {
              step_type: "agent_response",
              text_delta: "Checking",
              state: "DONE",
              usage: {
                input_tokens: 100,
                cache_read_tokens: 200,
                output_tokens: 15,
                thinking_tokens: 7,
              },
            },
          },
          {
            event: "step_update",
            step_update: {
              step_type: "tool",
              step_index: 2,
              tool_name: "Read",
              tool_info: { output: "ok" },
              state: "DONE",
            },
          },
          {
            event: "step_update",
            step_update: {
              step_type: "agent_response",
              text_delta: "Finished",
              state: "DONE",
              usage: {
                input_tokens: 50,
                cache_read_tokens: 315,
                output_tokens: 20,
                thinking_tokens: 9,
              },
            },
          },
          {
            event: "result",
            result: {
              status: "SUCCESS",
              response: "Finished",
              usage: {
                input_tokens: 99999,
                cache_read_tokens: 88888,
                output_tokens: 777,
                thinking_tokens: 666,
              },
            },
          },
        ],
      ],
    ]) {
      const fixture = async (rows, expectSeen) => {
        await writeFile(
          join(bin, command),
          `#!/bin/sh\ncat >/dev/null\nprintf '%s' '${rows.map((r) => JSON.stringify(r)).join("\n")}'`,
          { mode: 0o755 },
        );
        const seen = [];
        const result = await runTurn({
          provider,
          id: "default",
          mode: "plan",
          cwd: home,
          prompt: "test",
          on: (name) => seen.push(name),
        });
        if (expectSeen) assert.deepEqual(seen, expectSeen);
        return result;
      };
      const good = await fixture(events, [
        "delta",
        "tool",
        "cliResult",
        "toolEnd",
        "delta",
      ]);
      assert.equal(good.text, "Checking\n\nFinished");
      assert.equal(good.error, "");
      assert.equal(good.internalCalls, 2);
      assert.equal(good.stepUsages.length, 2);
      if (provider === "antigravity") {
        // Must sum this turn's exact step_update usages, never double-count cumulative result.usage
        assert.deepEqual(good.usage, {
          input_tokens: 150,
          output_tokens: 35,
          cache_read_input_tokens: 515,
          reasoning_tokens: 16,
        });
        const msg = assistantMessage(provider, good);
        assert.equal(msg.usage.input, 150);
        assert.equal(msg.usage.cacheRead, 515);
        assert.equal(msg.usage.output, 35);
        assert.equal(msg.usage.reasoning, 16);
      }
      const truncated = await fixture(events.slice(0, -2), [
        "delta",
        "tool",
        "cliResult",
        "toolEnd",
      ]);
      assert.match(truncated.error, /without a completion/);
      assert.equal(truncated.needsSummary, false);
      const end =
        command === "agy"
          ? {
              event: "result",
              result: { status: "SUCCESS", conversation_id: "id" },
            }
          : { type: "result", subtype: "success", session_id: "id" };
      const silent = await fixture(
        [...events.slice(0, -2), end],
        ["delta", "tool", "cliResult", "toolEnd"],
      );
      assert.equal(silent.needsSummary, true);
      assert.match(silent.error, /without a final answer/);
    }
  },
);
