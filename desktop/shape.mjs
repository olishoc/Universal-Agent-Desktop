// What a session did, reduced to one entry per tool call: [time, tool, target, failed].
// User turns are entered as [time, "@user", "", 0]. The UI grows the glass specimen a
// session leaves behind from this list (ui/fulgurite), so it must stay small and stable.
import { createReadStream, promises as fs } from "node:fs";
import { createInterface } from "node:readline";
import path from "node:path";

const CLI = "desktop-cli";
const LIMIT = 6000;
const cache = new Map();

export function target(args, cwd = "") {
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      return args.slice(0, 160);
    }
  }
  if (!args || typeof args !== "object") return "";
  const file =
    args.path ||
    args.file_path ||
    args.filePath ||
    args.notebook_path ||
    args.target_file;
  if (typeof file === "string" && file) {
    const paths = cwd.startsWith("/") ? path.posix : path;
    const abs = paths.isAbsolute(file) || !cwd ? file : paths.join(cwd, file);
    const rel = cwd ? paths.relative(cwd, abs) : abs;
    return (
      rel && !rel.startsWith("..") && !paths.isAbsolute(rel) ? rel : abs
    ).slice(0, 240);
  }
  for (const key of [
    "command",
    "cmd",
    "url",
    "query",
    "pattern",
    "action",
    "description",
  ])
    if (typeof args[key] === "string" && args[key])
      return args[key].slice(0, 160);
  return "";
}

export function shapeOf(lines) {
  let id = "",
    cwd = "",
    started = 0;
  const events = [],
    open = new Map();
  const push = (event, key) => {
    events.push(event);
    if (key) open.set(String(key), event);
  };
  for (const line of lines) {
    if (!line) continue;
    if (!id && line.startsWith('{"type":"session"')) {
      try {
        const head = JSON.parse(line);
        id = head.id || "";
        cwd = head.cwd || "";
        started = Date.parse(head.timestamp) || 0;
      } catch {}
      continue;
    }
    if (
      !line.includes('"toolCall"') &&
      !line.includes('"toolResult"') &&
      !line.includes('"role":"user"') &&
      !line.includes('"bashExecution"') &&
      !line.includes(CLI)
    )
      continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const at = Date.parse(entry.timestamp) || 0;
    if (
      entry.type === "custom" &&
      entry.customType === CLI &&
      Array.isArray(entry.data?.tools)
    ) {
      for (const tool of entry.data.tools)
        push([
          at,
          String(tool.name || ""),
          target(tool.args, cwd),
          tool.failed ? 1 : 0,
        ]);
      continue;
    }
    const m = entry.message;
    if (!m) continue;
    const t = typeof m.timestamp === "number" ? m.timestamp : at;
    if (m.role === "user") push([t, "@user", "", 0]);
    else if (m.role === "assistant" && Array.isArray(m.content)) {
      for (const block of m.content)
        if (block.type === "toolCall")
          push(
            [t, String(block.name || ""), target(block.arguments, cwd), 0],
            block.id,
          );
    } else if (m.role === "toolResult") {
      const event = open.get(String(m.toolCallId));
      if (event) event[3] = m.isError ? 1 : 0;
    } else if (m.role === "bashExecution")
      push([
        t,
        "bash",
        String(m.command || "").slice(0, 160),
        m.exitCode ? 1 : 0,
      ]);
  }
  let kept = events;
  if (events.length > LIMIT) {
    const step = events.length / LIMIT;
    kept = Array.from(
      { length: LIMIT },
      (_, i) => events[Math.floor(i * step)],
    );
  }
  return {
    id,
    cwd,
    started: started || kept[0]?.[0] || 0,
    ended: kept.at(-1)?.[0] || started,
    events: kept,
  };
}

export async function readShape(file) {
  const { mtimeMs } = await fs.stat(file);
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === mtimeMs) return hit.shape;
  const lines = [];
  const reader = createInterface({
    input: createReadStream(file, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  for await (const line of reader) lines.push(line);
  const shape = shapeOf(lines);
  cache.set(file, { mtimeMs, shape });
  if (cache.size > 240) cache.delete(cache.keys().next().value);
  return shape;
}
