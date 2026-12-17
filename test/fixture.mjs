import { createServer } from "node:http";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";

export async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "pi-desk-"));
  await mkdir(join(home, "bin"));
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.url === "/v1/models") {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          data: [
            { id: "studio-test", capabilities: { vision: true } },
            { id: "studio-wise" },
          ],
        }),
      );
      return;
    }
    if (req.url !== "/v1/chat/completions") {
      res.writeHead(404).end();
      return;
    }
    let body = "";
    for await (const piece of req) body += piece;
    const data = JSON.parse(body);
    requests.push(data);
    const last = data.messages.at(-1);
    const text =
      typeof last.content === "string"
        ? last.content
        : last.content?.[0]?.text || "";
    const loop =
      data.messages.length < 22 &&
      data.messages.some(
        (m) =>
          m.role === "user" &&
          JSON.stringify(m.content).includes("loop guard test"),
      );
    const tool = loop
      ? "read"
      : last.role === "user" &&
        text.match(
          /^(write|read|consult|bash|run_background|ask_supervisor) test/,
        )?.[1];
    const args = {
      ask_supervisor: { question: "What should I verify?" },
      read: {
        path: "hello.md",
        offset: 1,
        limit: 5,
        ...(data.model === "adaptive-test" ? { next_phase: "diagnose" } : {}),
      },
      write: { path: "hello.md", content: "Hello!" },
      consult: { agent: "both", task: "Describe project. No edits." },
      run_background: { command: "echo job-ok", minutes: 1 },
      bash: { command: "echo should-not-run", timeout: 2 },
    };
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
    });
    const chunk = (delta, finish_reason = null) =>
      res.write(
        "data: " +
          JSON.stringify({
            id: "chatcmpl-example",
            created: 1711111111,
            model: "studio-test",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          "\n\n",
      );
    chunk({ role: "assistant", content: "" });
    if (
      text.startsWith("silent test") ||
      data.messages.some(
        (m) =>
          m.role === "user" &&
          JSON.stringify(m.content).includes("always silent"),
      )
    ) {
      chunk({ reasoning_content: "test" }, "length");
      res.end("data: [DONE]\n\n");
      return;
    }
    if (
      data.messages.length < 18 &&
      data.messages.some(
        (m) =>
          m.role === "user" &&
          JSON.stringify(m.content).includes("truncated write test"),
      )
    ) {
      chunk(
        {
          tool_calls: [
            {
              index: 0,
              id: "cut_" + data.messages.length,
              type: "function",
              function: {
                name: "write",
                arguments: '{"path":"partial.txt","content":"unfinished',
              },
            },
          ],
        },
        "length",
      );
      res.end("data: [DONE]\n\n");
      return;
    }
    if (text.startsWith("wait test")) {
      res.flushHeaders();
      return;
    }
    if (tool)
      chunk({
        tool_calls: [
          {
            index: 0,
            id: "call_" + tool,
            type: "function",
            function: { name: tool, arguments: JSON.stringify(args[tool]) },
          },
        ],
      });
    else if (data.model === "studio-wise")
      chunk({ content: "Verify the file contents." });
    else if (text.startsWith("supergoal cycle test\n"))
      chunk({ content: "Round one.\nSUPERGOAL: WAIT 45 minutes — local test" });
    else if (
      text.startsWith("Supergoal round 2.") &&
      text.includes("Goal: supergoal cycle test")
    )
      chunk({ content: "Round two.\nSUPERGOAL: DONE — local test finished" });
    else if (text.startsWith("local viewer test "))
      chunk({
        content: `[Open study](${text.slice("local viewer test ".length).trim()})`,
      });
    else if (text.startsWith("formats test"))
      chunk({
        content:
          "Here is what I made:\n\n- Report: `report.md`\n- Results folder: [results](results/)\n- 3D viewer: [viewer.html](viewer.html)\n- Docs: [Electron](https://www.electronjs.org/)\n- Dev server: http://localhost:5173/\n\n![Lift curve](chart.png)",
      });
    else {
      chunk({ content: "**Streaming** " });
      chunk({ content: "works.\n\n```js\nconst pi = Math.PI;\n```" });
    }
    chunk({}, tool ? "tool_calls" : "stop");
    res.end("data: [DONE]\n\n");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    PI_CODING_AGENT_DIR: join(home, ".pi", "agent"),
    XDG_CONFIG_HOME: join(home, ".config"),
    PATH: join(home, "bin") + delimiter + process.env.PATH,
  };
  for (const key of Object.keys(env))
    if (/(TOKEN|API_KEY|CREDENTIAL|PI_CODING_AGENT_SESSION_DIR)/i.test(key))
      delete env[key];
  return {
    home,
    env,
    port: server.address().port,
    requests,
    async close() {
      server.closeAllConnections();
      server.close();
      await rm(home, { recursive: true, force: true, maxRetries: 3 });
    },
  };
}
