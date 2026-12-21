// Session list without re-reading every transcript. Unchanged files are served from a small
// on-disk index (metadata only, never message bodies beyond the first prompt's opening).
import { promises as fs } from "node:fs";
import path from "node:path";
import { normalizeFolder } from "./session-meta.mjs";

const VERSION = 3;
const FIRST = 4000;
const textOf = (content) =>
  typeof content === "string"
    ? content
    : (Array.isArray(content) ? content : [])
        .filter((b) => b?.type === "text")
        .map((b) => b.text)
        .join(" ");

// One pass over a transcript: everything the sidebar and history search need.
export function parseSession(raw, { withText = false } = {}) {
  let header = null,
    name,
    folder,
    count = 0,
    first = "",
    activity = 0,
    last = null,
    provider = "";
  const body = [];
  for (let at = 0; at < raw.length;) {
    let end = raw.indexOf("\n", at);
    if (end < 0) end = raw.length;
    const line = raw.slice(at, end);
    at = end + 1;
    if (!line.trim()) continue;
    // Tool results are most of the bytes and carry nothing the list shows: count without parsing.
    if (
      header &&
      line.startsWith('{"type":"message"') &&
      /"message":\{"role":"toolResult"/.test(line.slice(0, 400))
    ) {
      count++;
      last = { waiting: true };
      continue;
    }
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (!header) {
      if (e.type !== "session") return null;
      header = e;
      continue;
    }
    if (e.type === "session_info") name = e.name?.trim() || undefined;
    if (
      e.type === "custom" &&
      e.customType === "uad-session-meta" &&
      typeof e.data?.folder === "string"
    )
      folder = normalizeFolder(e.data.folder);
    if (e.type !== "message") continue;
    count++;
    const m = e.message;
    if (!m) continue;
    if (m.role === "toolResult") last = { waiting: true };
    if ((m.role !== "user" && m.role !== "assistant") || !("content" in m))
      continue;
    const t =
      typeof m.timestamp === "number" ? m.timestamp : Date.parse(e.timestamp);
    if (t > activity) activity = t;
    if (m.role === "user") last = { waiting: true };
    else {
      if (m.provider) provider = m.provider;
      last =
        m.stopReason === "error" || m.stopReason === "aborted"
          ? {
              error: String(m.errorMessage || "Stopped").slice(0, 300),
              ...(m.stopReason === "aborted" ? { byUser: true } : {}),
            }
          : null;
    }
    const text = textOf(m.content);
    if (!text) continue;
    if (!first && m.role === "user") first = text;
    if (withText) body.push(text);
  }
  if (!header) return null;
  const created = Date.parse(header.timestamp);
  return {
    id: header.id,
    cwd: typeof header.cwd === "string" ? header.cwd : "",
    name,
    folder,
    count,
    first: first.slice(0, FIRST),
    created: created || undefined,
    modified: activity || created || 0,
    stalled: last,
    provider,
    ...(withText ? { text: body.join(" ") } : {}),
  };
}

export function sessionIndex({ dir, file }) {
  let known = null,
    writing = Promise.resolve();
  async function restore() {
    if (known) return;
    known = new Map();
    try {
      const saved = JSON.parse(await fs.readFile(file, "utf8"));
      if (saved.version === VERSION && saved.dir === dir)
        known = new Map(saved.files);
    } catch {}
  }
  function save() {
    const data = JSON.stringify({ version: VERSION, dir, files: [...known] });
    writing = writing
      .then(async () => {
        await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
        const tmp = `${file}.${process.pid}.tmp`;
        await fs.writeFile(tmp, data, { mode: 0o600 });
        await fs.rename(tmp, file);
      })
      .catch(() => {});
    return writing;
  }
  async function files() {
    const dirs = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    const lists = await Promise.all(
      dirs
        .filter((d) => d.isDirectory() || d.isSymbolicLink())
        .map((d) =>
          fs.readdir(path.join(dir, d.name)).then(
            (names) =>
              names
                .filter((n) => n.endsWith(".jsonl"))
                .map((n) => path.join(dir, d.name, n)),
            () => [],
          ),
        ),
    );
    return (
      await Promise.all(
        lists.flat().map(async (p) => ({
          path: p,
          stat: await fs.stat(p).catch(() => null),
        })),
      )
    ).filter((f) => f.stat);
  }
  return {
    async list() {
      await restore();
      const found = await files(),
        next = new Map();
      let dirty = found.length !== known.size;
      const todo = [];
      for (const f of found) {
        const stamp = `${f.stat.mtimeMs}:${f.stat.size}`;
        const hit = known.get(f.path);
        if (hit?.stamp === stamp) next.set(f.path, hit);
        else todo.push({ ...f, stamp });
      }
      let at = 0;
      const worker = async () => {
        while (at < todo.length) {
          const f = todo[at++];
          const raw = await fs.readFile(f.path, "utf8").catch(() => null);
          if (raw === null) continue;
          next.set(f.path, { stamp: f.stamp, info: parseSession(raw) });
          dirty = true;
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(6, todo.length) }, worker),
      );
      known = next;
      if (dirty) save();
      return [...next]
        .filter(([, v]) => v.info)
        .map(([p, v]) => ({ ...v.info, path: p }))
        .sort((a, b) => b.modified - a.modified);
    },
    async text(p) {
      const raw = await fs.readFile(p, "utf8").catch(() => "");
      return (raw && parseSession(raw, { withText: true })?.text) || "";
    },
    settled: () => writing,
  };
}
