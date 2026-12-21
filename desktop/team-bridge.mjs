// Turn-scoped local command for CLI leads with shell permissions. No HTTP listener,
// arbitrary commands, provider secrets or access to edit-mode delegation here.
import { createServer, createConnection } from "node:net";
import { mkdtemp, rm, chmod } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import path from "node:path";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
const script = fileURLToPath(import.meta.url);
export async function openTeamBridge(team) {
  const dir = await mkdtemp(path.join(tmpdir(), "uad-crew-"));
  await chmod(dir, 0o700);
  // Windows has named pipes instead of socket files. Forward slashes survive shell quoting.
  const socket =
      process.platform === "win32"
        ? `//./pipe/uad-crew-${randomUUID()}`
        : path.join(dir, "team.sock"),
    clients = new Set();
  const dispatch = AsyncLocalStorage.bind(async (value) => {
    const args =
      value.team_campaign ??
      value.team_control ??
      value.params ??
      value.arguments ??
      value.args ??
      value;
    return args.action ? team.control(args) : team.campaign(args);
  });
  const server = createServer((client) => {
    let input = "",
      running = false;
    clients.add(client);
    client.setEncoding("utf8");
    client.setTimeout(30000, () => client.destroy());
    client.on("close", () => clients.delete(client));
    client.on("error", () => {});
    client.on("data", async (part) => {
      if (running) return;
      input += part;
      if (input.length > 18000) return client.destroy();
      if (!input.includes("\n")) return;
      running = true;
      client.setTimeout(0);
      try {
        const args = JSON.parse(input);
        const result = await dispatch(args);
        client.end(JSON.stringify(result));
      } catch (e) {
        client.end(JSON.stringify({ error: e.message }));
      }
    });
  });
  server.maxConnections = 6;
  const close = async () => {
    for (const c of clients) c.destroy();
    server.close();
    await rm(dir, { force: true, recursive: true });
  };
  try {
    server.listen(socket);
    await once(server, "listening");
  } catch (e) {
    await close();
    throw e;
  }
  return {
    socket,
    close,
    hint: `THIS turn only: use shell for these exact commands (replace fields; no stdin):\nnode "${script}" "${socket}" advisor auto 'Focused question'\nnode "${script}" "${socket}" king auto 'Check drift vs goal'\nnode "${script}" "${socket}" swap advisor claude-code/sonnet\nnode "${script}" "${socket}" usage\nStrategies advisor/king/board/pivot/fluid/audit/research/team/council/wide/deep. Effort auto/off/low/medium/high. Add --background to run async, then join C1 or cancel C1. Hot-swap any role without stopping sims.`,
  };
}
if (process.argv[1] === script) {
  const [op, level, text, ...flags] = process.argv.slice(3);
  let request;
  if (!op) {
    const lines = [];
    for await (const chunk of process.stdin) lines.push(chunk);
    request = JSON.parse(Buffer.concat(lines).toString());
  } else if (op.startsWith("{")) request = JSON.parse(op);
  else if (op === "swap")
    request = {
      action: "swap",
      patch: {
        [level]:
          level === "count" || level === "budget"
            ? Number(text)
            : level === "advisors"
              ? text.split(",")
              : text,
      },
    };
  else if (["usage", "cancel", "join", "north_star"].includes(op))
    request = { action: op, id: level };
  else
    request = {
      strategy: op,
      thinking: level,
      question: text,
      background: flags.includes("--background"),
    };
  const client = createConnection(process.argv[2]);
  client.on("connect", () => client.write(JSON.stringify(request) + "\n"));
  client.pipe(process.stdout);
  client.on("error", (e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
