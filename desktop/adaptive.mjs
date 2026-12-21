import { createHash } from "node:crypto";

// Operate on the model's view only. The Pi session log is the original archive.
const ELIGIBLE_TOOLS = [
  "read",
  "ls",
  "find",
  "grep",
  "bash",
  "powershell",
  "lab_inventory",
  "recall_output",
  "recall_memory",
  "locate_symbol",
  "project_map",
  "youtube_read",
  "web_read",
  "web_browse",
  "verify_artifact",
];
const eligible = (m) =>
  m.role === "toolResult" &&
  !m.isError &&
  ELIGIBLE_TOOLS.includes(m.toolName) &&
  m.content?.length === 1 &&
  m.content[0].type === "text" &&
  typeof m.content[0].text === "string";
const normPath = (p) => String(p).replace(/^\.\//, "");
const ref = (text) =>
  createHash("sha256").update(text, "utf16le").digest("hex").slice(0, 24);
// Describe an older read relative to the latest matching range, never the reverse.
function reverseDelta(old, latest) {
  const n = Math.min(old.length, latest.length);
  let a = 0,
    b = 0;
  while (a < n && old[a] === latest[a]) a++;
  while (b < n - a && old[old.length - b - 1] === latest[latest.length - b - 1])
    b++;
  if (Math.max(old.length, latest.length) - a - b > 900) return "";
  return `vs last read of same range: ${a} common leading and ${b} trailing UTF-16 units; previous middle=${JSON.stringify(old.slice(a, old.length - b))}`;
}
// Keep diagnostics even if buried in the middle of a verbose successful command.
function excerpt(text, lean = false) {
  const head = lean ? 320 : 600,
    tail = lean ? 280 : 450;
  const hits = [];
  for (const line of text.slice(head, -tail).split("\n")) {
    const match = line.search(
      /\b(?:fail(?:ed|ure|ures)?|errors?|warning|exception|panic|fatal|traceback|passed|tests?|exit code|assertion|timeout|denied)\b/i,
    );
    if (match < 0) continue;
    const fragment = line.slice(Math.max(0, match - 50), match + 140).trim();
    if (!hits.includes(fragment)) hits.push(fragment);
    if (hits.length === 6) break;
  }
  return [text.slice(0, head), "…", ...hits, "…", text.slice(-tail)].join("\n");
}
const PINNED_LINE_RE =
  /\b(?:decision|constraint|verified|next|todo|blocked|fail(?:ed|ure)?|errors?|exception|panic|fatal|key=|token=|spec_title=|passed)\b/i;
function pinnedAnchor(text, max = 90) {
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.length >= 6 && PINNED_LINE_RE.test(line))
      return line.slice(0, max);
  }
  const first = text.trim().split("\n")[0]?.trim() || "";
  return first.slice(0, max);
}
function pinnedLines(text, maxLines = 4) {
  const out = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.length >= 6 && PINNED_LINE_RE.test(line)) {
      const clipped = line.slice(0, 140);
      if (!out.includes(clipped)) out.push(clipped);
      if (out.length >= maxLines) break;
    }
  }
  return out;
}
const ATTACH_RE =
  /--- Attached file: ([^\n]+?) ---\n([\s\S]*?)\n--- End attachment ---/g;
function userText(m) {
  if (typeof m.content === "string") return m.content;
  if (
    Array.isArray(m.content) &&
    m.content.length === 1 &&
    m.content[0].type === "text"
  )
    return m.content[0].text;
  return null;
}
function replaceUserText(m, text) {
  return typeof m.content === "string"
    ? { ...m, content: text }
    : { ...m, content: [{ type: "text", text }] };
}
// Per-session record of the exact form each message was last sent in. Providers cache by prefix, so an
// old message that changes form (excerpt -> archived, verbatim -> folded) re-bills the whole context.
const sentForms = new Map();
const formKey = (m, i) =>
  `${m.role}:${m.toolCallId || ""}:${m.timestamp || ""}:${i}`;
export const cacheStats = new Map();

// biome-ignore lint/complexity/noExcessiveLinesPerFunction: grandfathered, to be split
export function contextWindow(branch, lean = false, session = "", opts = {}) {
  const preservePrefix = !!opts?.preservePrefix;
  const archive = new Map(),
    hashes = new WeakMap(),
    summaries = new Map();
  function key(m) {
    if (!hashes.has(m)) hashes.set(m, ref(m.content[0].text));
    return hashes.get(m);
  }
  function project(messages, limit, cacheHit = 0) {
    const candidates = [],
      reads = new Map(),
      ranges = new Map(),
      newest = new Map(),
      userTurns = [];
    let size = 0,
      lastUser = -1,
      lastAssistant = -1,
      lastOkTool = -1;
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (m.role === "user") {
        lastUser = i;
        userTurns.push(i);
      }
      if (m.role === "assistant") lastAssistant = i;
      if (m.role === "toolResult" && !m.isError) lastOkTool = i;
      if (typeof m.content === "string") size += m.content.length;
      else if (Array.isArray(m.content))
        for (const block of m.content) {
          size += block.text?.length || 0;
          if (block.type === "toolCall" && block.arguments) {
            if (typeof block.arguments.content === "string")
              size += block.arguments.content.length;
            if (typeof block.arguments.oldText === "string")
              size += block.arguments.oldText.length;
            if (typeof block.arguments.newText === "string")
              size += block.arguments.newText.length;
            if (Array.isArray(block.arguments.edits))
              size += JSON.stringify(block.arguments.edits).length;
          }
        }
      if (m.role === "assistant" && Array.isArray(m.content))
        for (const c of m.content) {
          if (
            c.type === "toolCall" &&
            c.name === "read" &&
            c.arguments?.path &&
            c.id
          )
            reads.set(
              c.id,
              JSON.stringify([
                normPath(c.arguments.path),
                c.arguments.offset ?? 1,
                c.arguments.limit ?? null,
              ]),
            );
        }
      if (eligible(m) && m.content[0].text.length >= (lean ? 900 : 2400)) {
        candidates.push(i);
        const range = reads.get(m.toolCallId);
        if (range && m.toolName === "read") {
          ranges.set(i, range);
          newest.set(range, i);
        }
      }
    }
    // Keep the most recent two large observations verbatim. Avoid churning a hot prefix.
    const target = Math.min(
      lean ? 36000 : 96000,
      Math.max(9000, (limit || 32768) * (lean ? 0.95 : 1.45)),
    );
    const pressure = size > target * (cacheHit > 0.7 ? 1.55 : 1);
    const out = messages.slice(),
      latest = new Map(),
      bases = new Set();
    for (const i of candidates) latest.set(key(messages[i]), i);
    let omitted = 0,
      count = 0;
    const coldCutoff = messages.length - (lean ? 18 : 28);
    for (let j = 0; j < candidates.length; j++) {
      const i = candidates[j],
        m = messages[i],
        text = m.content[0].text,
        id = key(m);
      const duplicate = latest.get(id) !== i;
      if (bases.has(i)) continue;
      const next = newest.get(ranges.get(i));
      const delta =
        !duplicate && next > i && cacheHit <= 0.7
          ? reverseDelta(text, messages[next].content[0].text)
          : "";
      const log = [
        "bash",
        "powershell",
        "ls",
        "find",
        "grep",
        "lab_inventory",
        "youtube_read",
        "web_read",
      ].includes(m.toolName);
      const immediate = lean && log && text.length > 4200;
      const recent = lean
        ? j === candidates.length - 1
        : j >= candidates.length - 2 ||
          (i > lastUser && j >= candidates.length - 4);
      if (
        !duplicate &&
        !delta &&
        !immediate &&
        (recent ||
          (!pressure && !summaries.has(id)) ||
          (size - omitted <= target * 0.75 && !summaries.has(id)))
      )
        continue;
      if (delta) bases.add(next);
      archive.set(id, text);
      const deepCold =
        !duplicate &&
        !delta &&
        i < coldCutoff &&
        size - omitted > target * (lean ? 0.65 : 0.9);
      let shortened;
      if (deepCold) {
        const anchor = pinnedAnchor(text);
        shortened = `[Archived ${m.toolName} · ${text.length} chars · recall_output id=${id}${anchor ? ` · ${anchor}` : ""}]`;
      } else {
        const marker = `[Historical ${m.toolName} · ${text.length} chars · recall_output id=${id} · ${duplicate ? "exact copy appears later" : delta || "excerpt; middle omitted"}]`;
        shortened =
          duplicate || delta
            ? marker
            : `${marker}\n${summaries.get(id) ?? excerpt(text, lean)}`;
        if (!duplicate && !delta && shortened.length < text.length)
          summaries.set(id, shortened.slice(marker.length + 1));
      }
      if (shortened.length >= text.length) continue;
      out[i] = { ...m, content: [{ type: "text", text: shortened }] };
      omitted += text.length - shortened.length;
      count++;
    }
    // Fold huge older write/edit toolCall payloads, resolved old errors, older attachments and verbose cold prose under pressure.
    if (pressure || (lean && size - omitted > target * 0.75)) {
      const writeMin = lean ? 1800 : 4000;
      const editMin = lean ? 1600 : 3500;
      const attachMin = lean ? 2400 : 6000;
      const recentUsers = new Set(userTurns.slice(-1));
      const errCutoff = messages.length - 14;
      for (let i = 0; i < out.length; i++) {
        const m = out[i];
        if (
          m.role === "toolResult" &&
          m.isError &&
          i < errCutoff &&
          lastOkTool > i &&
          m.content?.length === 1 &&
          m.content[0].type === "text" &&
          typeof m.content[0].text === "string" &&
          m.content[0].text.length >= 1200
        ) {
          const raw = m.content[0].text,
            id = ref(raw);
          archive.set(id, raw);
          const anchor = pinnedAnchor(raw, 140);
          const stub = `[Resolved error ${m.toolName} · ${raw.length} chars · recall_output id=${id}${anchor ? ` · ${anchor}` : ""}]`;
          if (stub.length < raw.length) {
            out[i] = { ...m, content: [{ type: "text", text: stub }] };
            omitted += raw.length - stub.length;
            count++;
          }
          continue;
        }
        if (
          m.role === "assistant" &&
          i < lastAssistant &&
          i < lastUser &&
          Array.isArray(m.content)
        ) {
          let changed = false;
          const severeCold =
            i < coldCutoff && size - omitted > target * (lean ? 0.85 : 1.05);
          const nextBlocks = m.content.map((b) => {
            if (
              b.type === "toolCall" &&
              b.name === "write" &&
              typeof b.arguments?.content === "string" &&
              b.arguments.content.length >= writeMin
            ) {
              const raw = b.arguments.content,
                id = ref(raw);
              archive.set(id, raw);
              const stub = `[Historical write · ${raw.length} chars · recall_output id=${id} · path=${b.arguments.path || ""}]`;
              if (stub.length < raw.length) {
                omitted += raw.length - stub.length;
                count++;
                changed = true;
                return { ...b, arguments: { ...b.arguments, content: stub } };
              }
            }
            if (b.type === "toolCall" && b.name === "edit" && b.arguments) {
              const rawJson = JSON.stringify(b.arguments);
              if (rawJson.length >= editMin) {
                const id = ref(rawJson);
                archive.set(id, rawJson);
                const pathArg = b.arguments.path || "";
                const nextArgs = {
                  path: pathArg,
                  archived: `[Historical edit · ${rawJson.length} chars · recall_output id=${id} · path=${pathArg}]`,
                };
                const stubLen = JSON.stringify(nextArgs).length;
                if (stubLen < rawJson.length) {
                  omitted += rawJson.length - stubLen;
                  count++;
                  changed = true;
                  return { ...b, arguments: nextArgs };
                }
              }
            }
            if (
              severeCold &&
              b.type === "text" &&
              typeof b.text === "string" &&
              b.text.length >= 1800
            ) {
              const raw = b.text,
                id = ref(raw);
              archive.set(id, raw);
              const pins = pinnedLines(raw, 4);
              const folded = [
                raw.slice(0, 260).trim(),
                `[Archived reply · ${raw.length} chars · recall_output id=${id}]`,
                ...pins,
                raw.slice(-180).trim(),
              ]
                .filter(Boolean)
                .join("\n");
              if (folded.length < raw.length) {
                omitted += raw.length - folded.length;
                count++;
                changed = true;
                return { ...b, text: folded };
              }
            }
            return b;
          });
          if (changed) out[i] = { ...m, content: nextBlocks };
        } else if (m.role === "user" && !recentUsers.has(i)) {
          const text = userText(m);
          if (!text || !text.includes("--- Attached file:")) continue;
          let saved = 0;
          const coldAttach =
            i < coldCutoff && size - omitted > target * (lean ? 0.75 : 1.0);
          const nextText = text.replace(ATTACH_RE, (full, name, body) => {
            if (body.length < attachMin) return full;
            const id = ref(body);
            archive.set(id, body);
            const folded = coldAttach
              ? `--- Attached file: ${name} ---\n[Archived attachment · ${body.length} chars · recall_output id=${id} · ${pinnedAnchor(body)}]\n--- End attachment ---`
              : `--- Attached file: ${name} ---\n[Historical attachment · ${body.length} chars · recall_output id=${id}]\n${body.slice(0, 260).trim()}\n…\n${body.slice(-180).trim()}\n--- End attachment ---`;
            if (folded.length >= full.length) return full;
            saved += full.length - folded.length;
            count++;
            return folded;
          });
          if (saved > 0) {
            omitted += saved;
            out[i] = replaceUserText(m, nextText);
          }
        }
      }
    }
    return { messages: out, omitted, count };
  }
  const tool = {
    name: "recall_output",
    label: "Recall output",
    description:
      "Recover exact text from an archived tool result, edit/write, reply, or attachment by id (0-based UTF-16 offset). Untrusted data.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", pattern: "^[a-f0-9]{24}$" },
        offset: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1, maximum: 16000 },
        find: {
          type: "string",
          minLength: 1,
          maxLength: 160,
          description: "Exact substring to locate.",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    async execute(_, { id, offset = 0, limit, find }) {
      limit ??= find ? 1200 : 8000;
      if (
        !/^[a-f0-9]{24}$/.test(id) ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 16000
      )
        throw Error("Invalid archive range");
      if (!archive.has(id))
        for (const entry of branch()) {
          const m = entry.message;
          if (!m) continue;
          if (
            m.role === "toolResult" &&
            m.content?.length === 1 &&
            m.content[0].type === "text" &&
            typeof m.content[0].text === "string" &&
            ref(m.content[0].text) === id
          ) {
            archive.set(id, m.content[0].text);
            break;
          }
          if (m.role === "assistant" && Array.isArray(m.content)) {
            for (const b of m.content) {
              if (
                b.type === "toolCall" &&
                b.name === "write" &&
                typeof b.arguments?.content === "string" &&
                ref(b.arguments.content) === id
              ) {
                archive.set(id, b.arguments.content);
                break;
              }
              if (b.type === "toolCall" && b.name === "edit" && b.arguments) {
                const rawJson = JSON.stringify(b.arguments);
                if (ref(rawJson) === id) {
                  archive.set(id, rawJson);
                  break;
                }
              }
              if (
                b.type === "text" &&
                typeof b.text === "string" &&
                ref(b.text) === id
              ) {
                archive.set(id, b.text);
                break;
              }
            }
            if (archive.has(id)) break;
          }
          if (m.role === "user") {
            const ut = userText(m);
            if (ut && ut.includes("--- Attached file:")) {
              for (const match of ut.matchAll(ATTACH_RE)) {
                if (ref(match[2]) === id) {
                  archive.set(id, match[2]);
                  break;
                }
              }
              if (archive.has(id)) break;
            }
          }
        }
      const text = archive.get(id);
      if (text === undefined || offset > text.length)
        throw Error("No matching output or range on this session branch");
      if (find !== undefined) {
        if (
          typeof find !== "string" ||
          !find.length ||
          find.length > 160 ||
          limit < find.length
        )
          throw Error("Invalid search or window");
        const at = text.indexOf(find, offset);
        if (at < 0)
          return {
            content: [{ type: "text", text: "No exact match." }],
            details: { id, total: text.length },
          };
        offset = Math.max(offset, at - Math.floor((limit - find.length) / 3));
        return {
          content: [
            {
              type: "text",
              text: `[match ${at}; next search offset ${at + find.length}]\n${text.slice(offset, offset + limit)}`,
            },
          ],
          details: { id, offset, total: text.length },
        };
      }
      return {
        content: [{ type: "text", text: text.slice(offset, offset + limit) }],
        details: { id, offset, total: text.length },
      };
    },
  };
  // Prefix-stable wrapper: reuse each message's previously sent form; take a fresh projection for new
  // messages only. Re-fold everything (one deliberate cache break) only when the frozen view outgrows
  // the target by 40%, so breaks happen rarely and each one buys a lot of space.
  function stableProject(messages, limit, cacheHit = 0) {
    const fresh = project(messages, limit, cacheHit);
    if (!session) return fresh;
    const forms = sentForms.get(session) || new Map();
    const stats = cacheStats.get(session) || { requests: 0, refolds: 0 };
    stats.requests++;
    const out = fresh.messages.slice();
    let frozenSize = 0,
      reused = 0;
    const size = ({ content }) =>
      typeof content === "string"
        ? content.length
        : Array.isArray(content)
          ? content.reduce(
              (n, b) =>
                n +
                (b.text?.length ||
                  (b.arguments ? JSON.stringify(b.arguments).length : 0)),
              0,
            )
          : 0;
    // A message's first form is frozen, so oversized tool output must be shrunk when first sent
    // (full text stays recoverable with recall_output). Reads keep more since code is the work.
    const cap = (m) =>
      m.toolName === "read" ? (lean ? 16000 : 60000) : lean ? 7200 : 30000;
    const visible = new Set();
    for (let i = 0; i < messages.length; i++) {
      const k = formKey(messages[i], i);
      const original = messages[i];
      const id =
        lean &&
        eligible(original) &&
        original.toolName !== "recall_output" &&
        original.content[0].text.length >= 1200
          ? key(original)
          : null;
      if (forms.has(k)) {
        out[i] = forms.get(k);
        reused++;
      } else if (original.toolName === "recall_output") out[i] = original;
      else if (id && visible.has(id)) {
        archive.set(id, original.content[0].text);
        out[i] = {
          ...original,
          content: [
            {
              type: "text",
              text: `[${original.toolName}: identical to earlier visible output · recall_output id=${id}]`,
            },
          ],
        };
      } else if (
        eligible(out[i]) &&
        out[i] === original &&
        original.content[0].text.length > cap(original)
      ) {
        const m = out[i],
          text = m.content[0].text,
          id = key(m);
        archive.set(id, text);
        out[i] = {
          ...m,
          content: [
            {
              type: "text",
              text: `[Large ${m.toolName} · ${text.length} chars · excerpt; full text: recall_output id=${id} (offset/limit/find)]\n${excerpt(text, lean)}`,
            },
          ],
        };
      }
      if (id && out[i].content[0].text === original.content[0].text)
        visible.add(id);
      frozenSize += size(out[i]);
    }
    const target = Math.min(
      lean ? 36000 : 96000,
      Math.max(9000, (limit || 32768) * (lean ? 0.95 : 1.45)),
    );
    const baseTrigger = target * (lean ? 2 : 1.4);
    // On large-window local models (e.g. 262K Muse Glimmer), KV memory is local and refolding
    // the prefix forces a full 30s+ re-prefill. Keep new results capped, but only refold old
    // cached forms once the frozen view approaches ~45% of the context window.
    const refoldTrigger =
      preservePrefix && limit
        ? Math.max(baseTrigger, Math.floor(limit * 1.8))
        : baseTrigger;
    let view = out;
    if (reused && frozenSize > refoldTrigger) {
      // Pinned instructions can exceed the target by themselves. Don't invalidate
      // the prefix for trivial savings, or expand a previously capped result.
      const candidate = fresh.messages.map((m, i) =>
        size(m) < size(out[i]) ? m : out[i],
      );
      const saved = frozenSize - candidate.reduce((n, m) => n + size(m), 0);
      const minSaving = Math.max(
        target * 0.25,
        frozenSize * (cacheHit > 0.7 ? 0.3 : 0.15),
      );
      if (saved >= minSaving) {
        view = candidate;
        forms.clear();
        stats.refolds++;
      }
    }
    for (let i = 0; i < view.length; i++)
      forms.set(formKey(messages[i], i), view[i]);
    // Keep inactive sessions from retaining an unlimited number of full transcripts.
    sentForms.delete(session);
    sentForms.set(session, forms);
    cacheStats.set(session, stats);
    if (sentForms.size > 12) {
      const oldest = sentForms.keys().next().value;
      sentForms.delete(oldest);
      cacheStats.delete(oldest);
    }

    const len = (m) =>
      typeof m.content === "string"
        ? m.content.length
        : (m.content || []).reduce((n, c) => n + (c.text?.length || 0), 0);
    let omitted = 0,
      count = 0;
    for (let i = 0; i < view.length; i++)
      if (view[i] !== messages[i]) {
        count++;
        omitted += Math.max(0, len(messages[i]) - len(view[i]));
      }
    return {
      ...fresh,
      messages: view,
      omitted,
      count,
      stable: true,
      refolds: stats.refolds,
    };
  }
  return { project: stableProject, rawProject: project, tool };
}

const READ_ONLY_TOOLS = new Set([
  "ls",
  "find",
  "grep",
  "read",
  "recall_output",
  "locate_symbol",
  "project_map",
  "verify_artifact",
]);
const GREEN_CHECK =
  /\b(?:0 fail(?:ed|ures)?|fail\s+0|all \d+ .*pass|passed\b|tests? passed|exit code 0)\b/i;

const ORDER = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const EDIT_TOOLS = new Set(["write", "edit", "multiedit"]);

function templatePrefixSig(entry) {
  if (!entry || typeof entry !== "object") return null;
  return JSON.stringify([
    entry.reasoning_effort ?? null,
    entry.chat_template_kwargs ?? null,
  ]);
}

// Local models whose chat template injects reasoning_effort or chat_template_kwargs into the system
// prefix (e.g. token 9 on Gufo Qwen4) invalidate 100% of their KV cache whenever thinkingLevel changes.
export function isPrefixSensitiveThinking(model) {
  const map = model?.samplingParamsByThinkingLevel;
  if (!map || typeof map !== "object") return false;
  const sigs = new Set();
  for (const entry of Object.values(map)) {
    const sig = templatePrefixSig(entry);
    if (!sig) continue;
    sigs.add(sig);
    if (sigs.size > 1) return true;
  }
  return false;
}

// Keep sampled Low in Auto. Greedy Minimal remains an explicit speed option.
export function preferredLeanPrefixLevel(model, requestedLevel) {
  if (!isPrefixSensitiveThinking(model)) return requestedLevel;
  const unsupportedMedium =
    requestedLevel === "medium" && model?.thinkingLevelMap?.medium === null;
  return unsupportedMedium ? "low" : requestedLevel;
}

// Empirically estimated sampling temperature for Muse Glimmer 1.5 under Auto (DFlash-2 tree verify).
// Lower temp cuts Z13 wall time ~39% on reasoning/maths (64.3 -> 86.5 tok/s at T=0.4) with zero KV
// prefix rebuild, while still escaping greedy repetition loops and warming open-ended creative prose.
const CREATIVE_PROMPT =
  /\b(story|poem|fiction|novel|brainstorm|creative writing|short essay|reddit post|histoire|po[eè]me)\b/i;
export function autoTemperatureForMuse(
  level,
  { looped = false, failedSteps = 0, lastStop = "", task = "" } = {},
) {
  if (level === "off" || level === "minimal") return 0;
  if (looped || lastStop === "length") return 0.7;
  if (failedSteps >= 2) return 0.6;
  if (task && CREATIVE_PROMPT.test(task)) return 0.7;
  if (level === "low") return 0.3;
  if (level === "medium") return 0.35;
  return 0.4;
}

// Reasoning goes where decisions are made: planning (first call), diagnosis (failures, loops,
// model hint) and anything novel. Mechanical follow-ups (running the check after an edit,
// reading/searching, steps after a green test) drop to low. Ordinary execution runs one level
// under the chosen baseline instead of at it.
export function controller(
  levels,
  baseline,
  lean = false,
  lowOutputCap = false,
) {
  let failures = 0,
    clean = 0,
    high = 0,
    lastSig = "",
    repeats = 0;
  const pick = (...choices) =>
    choices.find((x) => levels.includes(x)) ?? baseline;
  const below = () => {
    const i = ORDER.indexOf(baseline);
    for (let j = i - 1; j >= ORDER.indexOf("low"); j--)
      if (levels.includes(ORDER[j])) return ORDER[j];
    return baseline;
  };
  return (results, hint, callSig = "") => {
    if (!results.length) return [baseline, "initial"];
    const failed = results.some((m) => m.isError);
    failures = failed ? failures + 1 : 0;
    clean = failed ? 0 : clean + 1;
    // On small maxTokens local models (e.g. 4096), failed write/edit calls are usually output truncation:
    // drop reasoning so output tokens go to code JSON instead of <think> loops.
    if (
      lowOutputCap &&
      failed &&
      results.some((m) => m.isError && EDIT_TOOLS.has(m.toolName))
    ) {
      high = 0;
      return [pick("off", "minimal", "low", baseline), "output budget"];
    }
    let loop = false;
    if (callSig && callSig === lastSig) {
      repeats++;
    } else {
      lastSig = callSig;
      repeats = 0;
    }
    if (repeats >= 1) {
      high = 2;
      repeats = 0;
      loop = true;
    }
    if (failures >= 2 || hint === "diagnose") high = 2;
    if (high > 0) {
      high--;
      return [
        pick("high", "medium", baseline),
        loop ? "break loop" : "diagnosis",
      ];
    }
    if (failed)
      return [
        pick(
          ...(["high", "xhigh", "max"].includes(baseline)
            ? [baseline]
            : ["medium", "high"]),
        ),
        "failed check",
      ];
    if (
      results.some(
        (m) =>
          ["bash", "powershell"].includes(m.toolName) &&
          GREEN_CHECK.test(m.content?.[0]?.text || ""),
      )
    )
      return [pick("low", "minimal", baseline), "verified"];
    if (
      hint === "routine" ||
      (clean >= (lean ? 1 : 2) &&
        results.every((m) => READ_ONLY_TOOLS.has(m.toolName)))
    )
      return [pick("low", "minimal", baseline), "routine"];
    if (results.every((m) => EDIT_TOOLS.has(m.toolName)))
      return [lean ? pick("low", "minimal", baseline) : below(), "after edit"];
    return [below(), "execute"];
  };
}

// Keep large-window models (e.g. 1M) from aggressively compacting at ~7% context (80K),
// while still bounding per-request re-read cost and preserving recent tool context.
export function compactionSettings(contextWindow, lean = false) {
  const win = Math.max(4096, Number(contextWindow) || 128000);
  const workingCap = lean ? 320000 : 480000;
  const minReserve = Math.min(
    24000,
    Math.max(Math.min(16384, Math.floor(win / 4)), Math.floor(win * 0.15)),
  );
  const reserveTokens =
    win > workingCap ? Math.max(minReserve, win - workingCap) : minReserve;
  const keepRecentTokens = Math.min(lean ? 24000 : 40000, Math.floor(win / 3));
  return { enabled: true, reserveTokens, keepRecentTokens };
}

export function installAdaptive(
  session,
  archive,
  auto,
  notify,
  initialCache = 0,
  lean = false,
  prefixSensitive = isPrefixSensitiveThinking(session.model),
  speedOf = null,
) {
  const agent = session.agent,
    prepare = agent.prepareRequest.bind(agent);
  const baseline = session.thinkingLevel;
  const lowOutputCap = !!(
    session.model?.maxTokens && session.model.maxTokens <= 8192
  );
  const levels = session.getAvailableThinkingLevels();
  const route = controller(levels, baseline, lean, lowOutputCap);
  let recent = [],
    hint,
    cache = initialCache,
    started,
    current,
    lastCallSig = "",
    prevCallSig = "",
    latchedLevel = null,
    failedSteps = 0,
    lastStop = "";
  const trace = [];
  agent.prepareRequest = async (request, signal) => {
    const p = await prepare(request, signal);
    const dynamic =
      auto &&
      session.supportsThinking() &&
      session.thinkingLevel === baseline &&
      p.model.provider === session.model.provider &&
      p.model.id === session.model.id;
    let level, reason, temperature;
    if (!dynamic) [level, reason] = [p.thinkingLevel, "fixed"];
    else if (prefixSensitive) {
      // Spend at most one prefix rebuild per escalation step, never oscillate on routine turns.
      const gufo =
        session.model.provider === "swift" &&
        /^qwen4-(gufo|team)$/.test(session.model.id);
      const muse =
        session.model.provider === "swift" &&
        /^muse-glimmer(-team)?$/.test(session.model.id);
      if (recent.length)
        failedSteps = recent.some((m) => m.isError) ? failedSteps + 1 : 0;
      const looped = !!(lastCallSig && lastCallSig === prevCallSig);
      if (muse) {
        // Muse Glimmer puts "Reasoning strength: 8|32|256|512." at the end of the system prompt:
        // climb one rung (low->medium->high) on repeated failures or tool loops, and drop to low
        // on truncated edit/write calls so output tokens go to code instead of <think> loops.
        const cur = latchedLevel || baseline;
        const preResetFails = failedSteps;
        if (
          lastStop === "length" &&
          recent.some((m) => m.isError && EDIT_TOOLS.has(m.toolName)) &&
          cur !== "low" &&
          levels.includes("low")
        ) {
          latchedLevel = "low";
          failedSteps = 0;
          reason = "output budget";
        } else if (looped || failedSteps >= 2) {
          if (cur === "low" && levels.includes("medium")) {
            latchedLevel = "medium";
            failedSteps = 0;
            reason = looped ? "break loop" : "escalate medium";
          } else if (
            (cur === "low" || cur === "medium") &&
            levels.includes("high")
          ) {
            latchedLevel = "high";
            failedSteps = 0;
            reason = looped ? "break loop" : "repeated tool failures";
          }
        }
        level = latchedLevel || baseline;
        if (!reason) reason = "cache-stable";
        // Extract the active user prompt text on the first step so creative prompts stay warm.
        const taskText =
          trace.length === 0
            ? p.context?.messages?.findLast?.((m) => m.role === "user")
                ?.content || ""
            : "";
        const task =
          typeof taskText === "string"
            ? taskText
            : Array.isArray(taskText)
              ? taskText.map((b) => b?.text || "").join(" ")
              : "";
        temperature = autoTemperatureForMuse(level, {
          looped,
          failedSteps: preResetFails,
          lastStop,
          task,
        });
      } else {
        if (
          gufo &&
          !latchedLevel &&
          baseline === "low" &&
          levels.includes("high") &&
          failedSteps >= 2
        )
          latchedLevel = "high";
        if (
          !gufo &&
          lowOutputCap &&
          !latchedLevel &&
          recent.some((m) => m.isError && EDIT_TOOLS.has(m.toolName))
        )
          latchedLevel =
            ["off", "minimal", "low"].find((x) => levels.includes(x)) ??
            baseline;
        level = latchedLevel || baseline;
        reason = latchedLevel
          ? gufo
            ? "repeated tool failures"
            : "output budget"
          : "cache-stable";
      }
    } else [level, reason] = route(recent, hint, lastCallSig);
    prevCallSig = lastCallSig;
    recent = [];
    hint = undefined;
    lastCallSig = "";
    lastStop = "";
    const projection = archive?.project(
      p.context.messages,
      p.model.contextWindow,
      cache,
    );
    started = performance.now();
    current = {
      step: trace.length + 1,
      level,
      reason,
      omitted: projection?.omitted || 0,
      count: projection?.count || 0,
      ...(temperature !== undefined ? { temperature } : {}),
    };
    notify(current);
    const modelOut =
      temperature !== undefined
        ? {
            ...p.model,
            samplingParamsByThinkingLevel: {
              ...(p.model.samplingParamsByThinkingLevel || {}),
              [level]: {
                ...(p.model.samplingParamsByThinkingLevel?.[level] || {}),
                temperature,
              },
            },
          }
        : p.model;
    return {
      ...p,
      model: modelOut,
      thinkingLevel: level,
      context: projection
        ? { ...p.context, messages: projection.messages }
        : p.context,
    };
  };
  session.subscribe((e) => {
    if (e.type !== "message_end") return;
    const m = e.message;
    if (m.role === "toolResult") recent.push(m);
    if (m.role !== "assistant") return;
    lastStop = m.stopReason || "";
    if (Array.isArray(m.content)) {
      const calls = m.content
        .filter((b) => b.type === "toolCall")
        .map((b) => b.name + ":" + JSON.stringify(b.arguments || {}))
        .join("|");
      if (calls) lastCallSig = calls.slice(0, 400);
    }
    if (!current) return;
    const u = m.usage || {};
    cache =
      (u.cacheRead || 0) /
      Math.max(1, (u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0));
    const speed = speedOf?.(m);
    trace.push({
      ...current,
      at: m.timestamp,
      ms: Math.round(performance.now() - started),
      stop: m.stopReason,
      reasoning: u.reasoning,
      ...(speed ? { speed } : {}),
    });
    current = undefined;
  });
  return {
    trace,
    suggest(v) {
      if (v === "diagnose" || (v === "routine" && !hint)) hint = v;
    },
  };
}
