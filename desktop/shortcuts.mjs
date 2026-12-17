// Fast, zero-dependency, mtime-cached code symbol & project-map shortcuts for AI agents.
// Replaces multi-turn ls -> find -> grep -> read discovery with a single targeted call.
import { readdir, readFile, stat, realpath } from "node:fs/promises";
import { join, relative, extname, resolve, isAbsolute, sep } from "node:path";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "build",
  "dist",
  "release",
  ".venv",
  "venv",
  "__pycache__",
  ".desktop-worktrees",
  ".cache",
  ".next",
  "target",
  "coverage",
]);

const CODE_EXTS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".ts",
  ".tsx",
  ".py",
  ".rs",
  ".go",
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".hpp",
  ".java",
  ".cs",
  ".rb",
  ".php",
  ".sh",
  ".bash",
  ".ps1",
]);

// Cache parsed file symbols keyed by absolute path + mtimeMs.
const fileCache = new Map();
const MAX_CACHE = 4000;

const PATTERNS = [
  // JS/TS exports, functions, classes, arrow/const functions
  {
    re: /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/,
    kind: "function",
  },
  {
    re: /^\s*(?:export\s+(?:default\s+)?)?class\s+([A-Za-z_$][\w$]*)\b/,
    kind: "class",
  },
  {
    re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
    kind: "function",
  },
  {
    re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:memo|forwardRef|createContext|function)\b/,
    kind: "const",
  },
  {
    re: /^\s*(?:export\s+)?(?:interface|type)\s+([A-Za-z_$][\w$]*)\b/,
    kind: "type",
  },
  // Python
  { re: /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/, kind: "def" },
  { re: /^\s*class\s+([A-Za-z_]\w*)\s*[:(]/, kind: "class" },
  // Rust / Go / Shell
  {
    re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)\b/,
    kind: "fn",
  },
  {
    re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait)\s+([A-Za-z_]\w*)\b/,
    kind: "struct",
  },
  { re: /^\s*func\s+(?:\([^)]+\)\s+)?([A-Za-z_]\w*)\s*\(/, kind: "func" },
  { re: /^\s*function\s+([A-Za-z_-][\w-]*)\s*\(\)/, kind: "function" },
];

function extractSymbols(text) {
  const lines = text.split("\n");
  const syms = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length > 260) continue;
    for (const { re, kind } of PATTERNS) {
      const m = line.match(re);
      if (m) {
        syms.push({
          name: m[1],
          kind,
          line: i + 1,
          exported: /^\s*(?:export\b|pub\b)/.test(line),
          sig: line.trim().slice(0, 140),
        });
        break;
      }
    }
  }
  return { lines: lines.length, syms };
}

async function walkCode(root, maxFiles = 600, maxDepth = 8) {
  const out = [];
  const queue = [{ dir: root, depth: 0 }];
  while (queue.length && out.length < maxFiles) {
    const { dir, depth } = queue.shift();
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= maxFiles) break;
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (
          !SKIP_DIRS.has(e.name) &&
          !e.name.startsWith(".") &&
          depth < maxDepth
        )
          queue.push({ dir: full, depth: depth + 1 });
      } else if (e.isFile() && CODE_EXTS.has(extname(e.name).toLowerCase())) {
        out.push(full);
      }
    }
  }
  return out;
}

async function indexFile(full) {
  let st;
  try {
    st = await stat(full);
  } catch {
    return null;
  }
  if (st.size > 512 * 1024) return null;
  const hit = fileCache.get(full);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit;
  let text;
  try {
    text = await readFile(full, "utf8");
  } catch {
    return null;
  }
  if (text.includes("\0")) return null;
  const parsed = {
    mtimeMs: st.mtimeMs,
    size: st.size,
    ...extractSymbols(text),
  };
  if (fileCache.size >= MAX_CACHE) fileCache.clear();
  fileCache.set(full, parsed);
  return parsed;
}

function sliceBody(text, startLine, maxLines = 70) {
  const lines = text.split("\n");
  const idx = Math.max(0, startLine - 1);
  if (idx >= lines.length) return "";
  const first = lines[idx];
  const py =
    /^\s*(?:async\s+)?(?:def|class)\s+/.test(first) &&
    first.trimEnd().endsWith(":");
  if (py) {
    const baseIndent = first.match(/^\s*/)[0].length;
    let end = idx + 1;
    while (end < lines.length && end - idx < maxLines) {
      const l = lines[end];
      if (l.trim() && l.match(/^\s*/)[0].length <= baseIndent) break;
      end++;
    }
    return lines.slice(idx, end).join("\n");
  }
  // Brace-matched block for JS/TS/C/Rust/Go
  let depth = 0,
    opened = false,
    end = idx;
  while (end < lines.length && end - idx < maxLines) {
    const l = lines[end];
    for (const ch of l) {
      if (ch === "{") {
        depth++;
        opened = true;
      } else if (ch === "}") depth--;
    }
    end++;
    if (opened && depth <= 0) break;
    if (!opened && l.trimEnd().endsWith(";")) break;
  }
  return lines.slice(idx, end).join("\n");
}

async function resolveScope(cwd, sub, allowOutside) {
  const base = await realpath(cwd);
  if (!sub) return base;
  const target = await realpath(resolve(base, sub));
  const rel = relative(base, target);
  if (
    !allowOutside &&
    (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel))
  )
    throw Error("Path outside the selected project is disabled");
  return target;
}

export async function locateSymbol(
  cwd,
  {
    query,
    path: sub,
    includeBody = false,
    callers = false,
    maxResults = 20,
    allowOutside = false,
  },
) {
  const q = String(query || "").trim();
  if (!q || q.length > 160)
    throw Error("Provide a symbol name or substring (1–160 chars)");
  const root = await realpath(cwd);
  const scope = await resolveScope(cwd, sub, allowOutside);
  const st = await stat(scope);
  const files = st.isFile() ? [scope] : await walkCode(scope);
  const qLow = q.toLowerCase();
  const defs = [];
  for (const file of files) {
    const info = await indexFile(file);
    if (!info) continue;
    const rel = relative(root, file).replace(/\\/g, "/");
    for (const s of info.syms) {
      const low = s.name.toLowerCase();
      const score =
        low === qLow
          ? 3
          : low.startsWith(qLow)
            ? 2
            : low.includes(qLow)
              ? 1
              : 0;
      if (!score) continue;
      defs.push({ file: rel, full: file, score, ...s });
    }
  }
  defs.sort(
    (a, b) =>
      b.score - a.score ||
      Number(b.exported) - Number(a.exported) ||
      a.file.localeCompare(b.file) ||
      a.line - b.line,
  );
  const top = defs.slice(0, Math.min(40, Math.max(1, maxResults)));
  const out = [];
  for (let i = 0; i < top.length; i++) {
    const d = top[i];
    const item = {
      file: d.file,
      line: d.line,
      kind: d.kind,
      name: d.name,
      signature: d.sig,
    };
    if (includeBody && i < 3) {
      try {
        const text = await readFile(d.full, "utf8");
        item.body = sliceBody(text, d.line, 70).slice(0, 4500);
      } catch {}
    }
    out.push(item);
  }
  let refs;
  if (callers) {
    refs = [];
    const esc = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`\\b${esc}\\b`);
    const defKeys = new Set(top.map((d) => `${d.file}:${d.line}`));
    for (const file of files) {
      if (refs.length >= 20) break;
      const rel = relative(root, file).replace(/\\/g, "/");
      let text;
      try {
        text = await readFile(file, "utf8");
      } catch {
        continue;
      }
      if (!text.includes(q)) continue;
      const lines = text.split("\n");
      for (let i = 0; i < lines.length && refs.length < 20; i++) {
        if (!re.test(lines[i])) continue;
        if (defKeys.has(`${rel}:${i + 1}`)) continue;
        refs.push({
          file: rel,
          line: i + 1,
          text: lines[i].trim().slice(0, 140),
        });
      }
    }
  }
  return {
    query: q,
    count: defs.length,
    definitions: out,
    ...(refs ? { callers: refs } : {}),
  };
}

export async function projectMap(
  cwd,
  { path: sub, depth = 5, maxFiles = 120, allowOutside = false } = {},
) {
  const root = await realpath(cwd);
  const scope = await resolveScope(cwd, sub, allowOutside);
  const files = await walkCode(
    scope,
    Math.min(250, Math.max(10, maxFiles)),
    Math.min(8, Math.max(1, depth)),
  );
  const lines = [];
  for (const file of files) {
    const info = await indexFile(file);
    if (!info) continue;
    const rel = relative(root, file).replace(/\\/g, "/");
    const exported = info.syms.filter((s) => s.exported).map((s) => s.name);
    const names = (
      exported.length ? exported : info.syms.map((s) => s.name)
    ).slice(0, 10);
    lines.push(
      `${rel} (${info.lines}L)${names.length ? ": " + names.join(", ") : ""}`,
    );
  }
  return { files: lines.length, map: lines.join("\n") };
}

export function shortcutTools(cwd, mode) {
  if (mode === "chat") return [];
  const allowOutside = mode === "code";
  return [
    {
      name: "locate_symbol",
      label: "Locate symbol",
      description:
        "Find symbol definitions in one call; optionally include body and callers. Prefer over grep/find for symbol lookups.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            minLength: 1,
            maxLength: 160,
            description: "Symbol name/substring.",
          },
          path: {
            type: "string",
            maxLength: 300,
            description: "Optional file/folder scope.",
          },
          includeBody: {
            type: "boolean",
            description: "Include body (<=70 lines) for top 3 matches.",
          },
          callers: {
            type: "boolean",
            description: "Include up to 20 references.",
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
      async execute(_id, args) {
        const res = await locateSymbol(cwd, { ...args, allowOutside });
        return {
          content: [{ type: "text", text: JSON.stringify(res) }],
          details: { count: res.count },
        };
      },
    },
    {
      name: "project_map",
      label: "Project map",
      description:
        "Compact codebase overview: source files, line counts, and key symbols in one call.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            maxLength: 300,
            description: "Optional subfolder.",
          },
          depth: { type: "integer", minimum: 1, maximum: 8 },
          maxFiles: { type: "integer", minimum: 10, maximum: 250 },
        },
        additionalProperties: false,
      },
      async execute(_id, args) {
        const res = await projectMap(cwd, { ...args, allowOutside });
        return {
          content: [
            { type: "text", text: res.map || "No source files found." },
          ],
          details: { files: res.files },
        };
      },
    },
  ];
}
