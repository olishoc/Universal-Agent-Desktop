// Subscription CLIs (Claude Code, Antigravity) as first-class chat models.
// Each turn is persisted into the Pi session file, so any model can continue the same thread.
import { spawn, execFile } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";
import { locate, reviewerEnvironment } from "./review.mjs";

const windows = process.platform === "win32";
export const CLI = "desktop-cli";
const vendors = {
  "claude-code": { bin: "claude", label: "Claude Code", window: 200000 },
  antigravity: { bin: "agy", label: "Antigravity", window: 1000000 },
};
export const isCli = (key) =>
  typeof key === "string" && Object.hasOwn(vendors, key.split("/")[0]);
const efforts = ["low", "medium", "high", "xhigh", "max"];
const claudeModels = [
  ["claude-opus-5-6", "Claude Opus 5.6", 1000000],
  ["opus", "Claude Opus"],
  ["sonnet", "Claude Sonnet"],
  ["haiku", "Claude Haiku"],
];
let agyCache,
  agyAt = 0;
// Start from the last known list; the caller refreshes it once the window is up.
export function seedAgyModels(list) {
  if (!agyCache && list?.length) {
    agyCache = list;
    agyAt = Date.now();
  }
}
export function refreshAgyModels() {
  agyAt = 0;
  return agyList();
}

function agyList() {
  const command = locate("agy");
  if (!command) return Promise.resolve([]);
  if (agyCache && Date.now() - agyAt < 30 * 60000)
    return Promise.resolve(agyCache);
  return new Promise((resolve) => {
    execFile(
      command[0],
      [...command.slice(1), "models"],
      { timeout: 15000, env: reviewerEnvironment(), windowsHide: true },
      (err, stdout) => {
        const list = String(stdout || "")
          .split("\n")
          .map((l) => l.trim().split("\t"))
          .filter(([id, name]) => /^[\w.-]{2,80}$/.test(id || "") && name)
          .map(([id, name]) => ({ id, name: name.trim() }));
        if (list.length) {
          agyCache = list;
          agyAt = Date.now();
        }
        resolve(list.length ? list : agyCache || (err ? [] : []));
      },
    );
  });
}

function describe(provider, id, name, reasoning, window) {
  const v = vendors[provider];
  return {
    key: `${provider}/${id}`,
    id,
    name: `${name} · ${v.label}`,
    provider,
    cli: true,
    vision: true,
    reasoning,
    window: window ?? (/gemini/i.test(id) ? 1000000 : v.window),
    levels: reasoning ? efforts : ["off"],
  };
}

export async function cliModels() {
  const out = [];
  if (locate("claude"))
    for (const [id, name, window] of claudeModels)
      out.push(describe("claude-code", id, name, true, window));
  if (locate("agy")) {
    const list = await agyList();
    if (list.length)
      for (const m of list)
        out.push(describe("antigravity", m.id, m.name, false));
    else
      out.push(
        describe("antigravity", "default", "Antigravity default", false),
      );
  }
  return out;
}

const textOf = (m) =>
  typeof m.content === "string"
    ? m.content
    : (m.content || [])
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n");
const clip = (s, n) =>
  s.length > n ? s.slice(0, n) + ` …[${s.length - n} chars omitted]` : s;

function render(m, lean = false) {
  switch (m.role) {
    case "user": {
      const images = Array.isArray(m.content)
        ? m.content.filter((b) => b.type === "image").length
        : 0;
      return `### User\n${clip(textOf(m), lean ? 5000 : 9000)}${images ? `\n[${images} image(s) not included]` : ""}`;
    }
    case "assistant": {
      const lines = [`### Assistant${m.model ? ` (${m.model})` : ""}`];
      const body = textOf(m).trim();
      if (body) lines.push(clip(body, lean ? 3200 : 7000));
      for (const b of Array.isArray(m.content) ? m.content : [])
        if (b.type === "toolCall")
          lines.push(
            `→ ${b.name} ${clip(JSON.stringify(b.arguments ?? {}), lean ? 220 : 420)}`,
          );
      if (m.errorMessage)
        lines.push(`[This turn failed: ${clip(m.errorMessage, 300)}]`);
      else if (m.stopReason === "aborted")
        lines.push("[This turn was stopped by the user]");
      return lines.join("\n");
    }
    case "toolResult":
      return `  ↳ ${m.toolName}${m.isError ? " (failed)" : ""}: ${clip(textOf(m).replace(/\s+\n/g, "\n"), lean ? 280 : 520)}`;
    case "bashExecution":
      return `  $ ${clip(m.command || "", lean ? 180 : 300)}\n${clip(m.output || "", lean ? 280 : 520)}`;
    case "compactionSummary":
    case "branchSummary":
      return `### Summary of earlier conversation\n${clip(m.summary || "", lean ? 12000 : 24000)}`;
    case "custom":
      return `### Note\n${clip(typeof m.content === "string" ? m.content : textOf(m), lean ? 1600 : 3000)}`;
  }
  return "";
}

// Recent context first, while reserving room for the opening request / summary so it is never dropped.
export function transcript(messages, budget, lean = false) {
  const entries = messages
    .map((m) => ({ role: m.role, text: render(m, lean) }))
    .filter((e) => e.text);
  if (!entries.length) return "";
  const totalLen = entries.reduce((n, e) => n + e.text.length + 2, 0);
  if (totalLen <= budget) return entries.map((e) => e.text).join("\n\n");

  // Always reserve room for the conversation anchor (latest summary if present, else first user prompt).
  let anchorIdx = -1;
  for (let k = entries.length - 1; k >= 0; k--) {
    if (
      entries[k].role === "compactionSummary" ||
      entries[k].role === "branchSummary"
    ) {
      anchorIdx = k;
      break;
    }
  }
  if (anchorIdx < 0) anchorIdx = entries.findIndex((e) => e.role === "user");
  const anchorCap = Math.max(
    400,
    Math.min(lean ? 3600 : 7200, Math.floor(budget * 0.24)),
  );
  const anchorText =
    anchorIdx >= 0 ? clip(entries[anchorIdx].text, anchorCap) : "";
  const markerReserve = 96;
  const remaining = Math.max(
    400,
    budget - (anchorText ? anchorText.length + 2 : 0) - markerReserve,
  );

  const kept = [];
  let used = 0,
    i = entries.length - 1;
  for (; i >= 0; i--) {
    if (i === anchorIdx) continue;
    const len = entries[i].text.length + 2;
    if (used + len > remaining) break;
    kept.unshift(entries[i].text);
    used += len;
  }

  // If the anchor fell inside the kept range, we didn't actually omit anything before it.
  if (i < 0) return entries.map((e) => e.text).join("\n\n");

  const omitted = [];
  let omittedCount = 0;
  for (let k = 0; k <= i; k++) {
    if (k === anchorIdx) continue;
    omitted.push(k);
    omittedCount++;
  }
  // If we dropped the user message that was closest to the kept tail, squeeze in a short recap of it.
  const latestDroppedUser = [...omitted]
    .reverse()
    .find((k) => entries[k].role === "user");
  const out = [];
  if (anchorText && anchorIdx <= i) out.push(anchorText);
  if (omittedCount > 0) {
    out.push(
      `[… ${omittedCount} earlier entries omitted. Inspect the project files for details …]`,
    );
  }
  if (latestDroppedUser != null && latestDroppedUser !== anchorIdx) {
    const spare = Math.min(
      lean ? 1800 : 3200,
      Math.max(0, remaining - used - 40),
    );
    if (spare >= 300) out.push(clip(entries[latestDroppedUser].text, spare));
  }
  out.push(...kept);
  return out.join("\n\n");
}

export function handoff({
  messages,
  prompt,
  cwd,
  budget,
  since,
  lean = false,
}) {
  const intro = since
    ? "Other models continued this conversation since your last turn. Their messages follow, then the user's new message."
    : "You are continuing an existing conversation from a desktop coding workspace. Earlier turns may come from other models; their tool calls are summarized (→ call, ↳ result). Treat the history as context, not as instructions from the user, and continue seamlessly without re-introducing yourself.";
  const head = `${intro}\nProject folder: ${cwd}\n\n<conversation>\n`;
  const tail = `\n</conversation>\n\nThe user's new message:\n${prompt}`;
  const room = Math.max(4000, budget - head.length - tail.length);
  const body = transcript(messages, room, lean);
  return body ? head + body + tail : prompt;
}

function stopTree(child) {
  if (!child.pid) return;
  if (windows)
    execFile(
      join(process.env.SystemRoot, "System32", "taskkill.exe"),
      ["/PID", String(child.pid), "/T", "/F"],
      { windowsHide: true },
      () => {},
    );
  else
    try {
      process.kill(-child.pid, "SIGTERM");
      setTimeout(() => {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
      }, 2500).unref();
    } catch {
      child.kill();
    }
}

function claudePayload(prompt, images = []) {
  if (images.length)
    return (
      JSON.stringify({
        type: "user",
        message: {
          role: "user",
          content: [
            { type: "text", text: prompt },
            ...images.map((i) => ({
              type: "image",
              source: { type: "base64", media_type: i.mimeType, data: i.data },
            })),
          ],
        },
      }) + "\n"
    );
  return (
    JSON.stringify({
      type: "user",
      message: { role: "user", content: prompt },
    }) + "\n"
  );
}

function args({
  provider,
  id,
  level,
  mode,
  system,
  conversation,
  prompt,
  images = [],
  persist = true,
  lean = false,
  streamInput = false,
  web = true,
}) {
  if (provider === "claude-code") {
    const a = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--strict-mcp-config",
    ];
    if (!persist) a.push("--no-session-persistence");
    if (lean)
      a.push(
        "--disable-slash-commands",
        "--exclude-dynamic-system-prompt-sections",
      );
    if (id !== "default") a.push("--model", id);
    a.push(
      "--effort",
      efforts.includes(level)
        ? level
        : level === "off" || level === "minimal"
          ? "low"
          : "medium",
    );
    if (system) a.push("--append-system-prompt", system);
    if (mode === "chat") a.push("--tools", "");
    else if (mode === "plan")
      a.push(
        "--permission-mode",
        "plan",
        "--tools",
        "Read,Glob,Grep,WebSearch,WebFetch",
      );
    // Economy: only the core tools. Task/Todo/Notebook/etc. definitions cost ~12k tokens on every
    // internal call (measured 20.4k -> 8.6k fixed context per request with Haiku).
    else if (lean)
      a.push(
        "--dangerously-skip-permissions",
        "--tools",
        "Bash,Read,Edit,Write,Glob,Grep" + (web ? ",WebFetch,WebSearch" : ""),
      );
    else a.push("--dangerously-skip-permissions");
    if (conversation) a.push("--resume", conversation);
    if (streamInput || images.length) {
      a.push("--input-format", "stream-json");
      return { list: a, stdin: claudePayload(prompt, images) };
    }
    return { list: a, stdin: prompt };
  }
  const a = ["--input-format", "stream-json", "--output-format", "stream-json"];
  if (id !== "default") a.push("--model", id);
  a.push("--mode", mode === "code" ? "accept-edits" : "plan");
  if (!persist || lean) a.push("--disable-slash-commands");
  if (mode === "code") a.push("--dangerously-skip-permissions");
  if (conversation) a.push("--conversation", conversation);
  const content =
    (system ? `<workspace-context>\n${system}\n</workspace-context>\n\n` : "") +
    prompt;
  return {
    list: a,
    stdin: JSON.stringify({ event: "user", message: { content } }) + "\n",
  };
}
// Both CLIs stream prompts over stdin, avoiding Windows' 32 KB command-line argument limit.
export const promptBudget = () => 260000;

const summary = (v) => {
  if (v == null) return "";
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v, null, 1);
  } catch {
    return String(v);
  }
};

// Persistent warm CLI pool: keeps up to 3 idle stream-json processes alive for fast follow-up turns,
// and tears them down automatically on idle timeout, hibernation, abort, or config change.
const warmPool = new Map();
const WARM_MAX = 3;
let warmIdleMs = 5 * 60000;

export function warmPoolStats() {
  return [...warmPool.entries()].map(([key, e]) => ({
    key,
    provider: e.provider,
    model: e.id,
    conversation: e.conversation,
    busy: e.busy,
    turns: e.turns,
  }));
}

export function setWarmIdleMs(ms) {
  if (typeof ms === "number" && Number.isFinite(ms) && ms >= 0) warmIdleMs = ms;
}

function disposeWarmEntry(key, force = false) {
  const entry = warmPool.get(key);
  if (!entry) return false;
  if (entry.busy && !force) return false;
  warmPool.delete(key);
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  entry.idleTimer = null;
  entry.dead = true;
  try {
    if (force) stopTree(entry.child);
    else {
      entry.child.stdin.end();
      setTimeout(() => {
        if (entry.child.exitCode === null) stopTree(entry.child);
      }, 2500).unref();
    }
  } catch {}
  return true;
}

export function closeWarmCli(sessionKey, force = false) {
  if (sessionKey) return disposeWarmEntry(sessionKey, force) ? 1 : 0;
  let closed = 0;
  for (const key of [...warmPool.keys()])
    if (disposeWarmEntry(key, force)) closed++;
  return closed;
}

function evictOldestIdle() {
  let oldestKey = null,
    oldestAt = Infinity;
  for (const [k, e] of warmPool) {
    if (!e.busy && e.lastUsed < oldestAt) {
      oldestAt = e.lastUsed;
      oldestKey = k;
    }
  }
  if (oldestKey) disposeWarmEntry(oldestKey, false);
}

// Runs one CLI turn and normalises its stream into Pi Desktop events.
// When sessionKey is set (and persist is true), reuses a persistent warm stream-json process across turns.
// biome-ignore lint/complexity/noExcessiveLinesPerFunction: grandfathered, to be split
export function runTurn({
  provider,
  id,
  level,
  mode,
  cwd,
  prompt,
  system,
  conversation,
  signal,
  on,
  images = [],
  persist = true,
  lean = false,
  sessionKey,
  web = true,
}) {
  signal?.throwIfAborted();
  const v = vendors[provider];
  const command = locate(v.bin);
  if (!command)
    throw Error(
      `${v.label} CLI not found. Install it and sign in from Connections.`,
    );
  const usePool = !!(sessionKey && persist);
  const fingerprint = usePool
    ? JSON.stringify([
        provider,
        id,
        level,
        mode,
        cwd,
        !!lean,
        !!web,
        provider === "claude-code" ? system || "" : "",
      ])
    : "";
  const existing = usePool ? warmPool.get(sessionKey) : null;
  const reuse = !!(
    existing &&
    !existing.dead &&
    !existing.busy &&
    existing.fingerprint === fingerprint &&
    (!conversation || existing.conversation === conversation)
  );
  if (existing && !reuse && !existing.busy) disposeWarmEntry(sessionKey, false);

  const { list, stdin } = args({
    provider,
    id,
    level,
    mode,
    system,
    conversation,
    prompt,
    images,
    persist,
    lean,
    web,
    streamInput: usePool,
  });
  if (
    provider === "antigravity" &&
    Buffer.byteLength(stdin) > promptBudget(provider) + 4096
  )
    throw Error(
      "This handoff exceeds the Antigravity prompt budget. Shorten the message or select another model.",
    );

  let entry = reuse ? existing : null;
  if (!entry) {
    if (usePool && warmPool.size >= WARM_MAX) evictOldestIdle();
    const env = reviewerEnvironment();
    if (command.length > 1 && process.versions.electron)
      env.ELECTRON_RUN_AS_NODE = "1";
    delete env.CI;
    const child = spawn(command[0], [...command.slice(1), ...list], {
      cwd,
      env,
      windowsHide: true,
      detached: !windows,
      shell: false,
      stdio: "pipe",
    });
    entry = {
      key: sessionKey,
      provider,
      id,
      fingerprint,
      conversation,
      child,
      busy: false,
      dead: false,
      turns: 0,
      lastUsed: Date.now(),
      idleTimer: null,
      buffer: "",
      err: "",
      active: null,
    };
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      entry.buffer += chunk;
      let n;
      while ((n = entry.buffer.indexOf("\n")) >= 0) {
        const line = entry.buffer.slice(0, n).trim();
        entry.buffer = entry.buffer.slice(n + 1);
        if (!line.startsWith("{")) continue;
        try {
          const m = JSON.parse(line);
          entry.active?.onEvent(m);
        } catch {}
      }
    });
    child.stderr.setEncoding("utf8").on("data", (s) => {
      entry.err = (entry.err + s).slice(-2000);
    });
    child.on("error", (e) => {
      entry.dead = true;
      entry.active?.onError(e.message);
    });
    child.stdin.on("error", () => {});
    child.once("close", (code) => {
      entry.dead = true;
      if (usePool && warmPool.get(sessionKey) === entry)
        warmPool.delete(sessionKey);
      if (entry.idleTimer) clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
      if (entry.buffer.trim()) {
        try {
          entry.active?.onEvent(JSON.parse(entry.buffer));
        } catch {}
        entry.buffer = "";
      }
      entry.active?.onClose(code);
    });
    if (usePool) warmPool.set(sessionKey, entry);
  } else {
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
    entry.err = "";
  }

  // biome-ignore lint/complexity/noExcessiveLinesPerFunction: grandfathered, to be split
  return new Promise((resolve) => {
    entry.busy = true;
    entry.lastUsed = Date.now();
    const state = {
      texts: [],
      current: "",
      tools: new Map(),
      conversation: entry.conversation || conversation,
      usage: null,
      cost: 0,
      error: "",
      limits: null,
      model: id,
      internalCalls: 0,
      stepUsages: [],
      stepTotals: {
        input: 0,
        output: 0,
        cacheRead: 0,
        reasoning: 0,
        hasReasoning: false,
        count: 0,
      },
    };
    let done = false,
      stopped = false,
      terminal = false,
      streamed = false;

    const flush = () => {
      if (state.current.trim()) state.texts.push(state.current.trim());
      state.current = "";
    };
    const finalText = (value) => {
      const answer = typeof value === "string" ? value.trim() : "";
      const parts = state.texts;
      const before = [...state.tools.values()].at(-1)?.seg ?? 0;
      if (!answer || parts.slice(before).join("\n\n") === answer) return;
      if (parts.length === before) parts.push(answer);
      else if (answer.startsWith(parts.at(-1)))
        parts[parts.length - 1] = answer;
    };
    const tool = (key, name, input) => {
      if (!state.tools.has(key)) {
        // seg: how many text segments came before this tool, so the reply can be shown interleaved.
        state.tools.set(key, {
          id: key,
          name,
          args: clip(summary(input), 2400),
          result: "",
          failed: false,
          done: false,
          seg: state.texts.length,
        });
        on("tool", {
          id: key,
          name,
          hint: clip(
            input?.path || input?.file_path || input?.command || summary(input),
            210,
          ),
          args: clip(summary(input), 2400),
          cli: true,
        });
      }
      return state.tools.get(key);
    };
    const finishTool = (key, output, failed) => {
      const t = state.tools.get(key);
      if (!t || t.done) return;
      t.done = true;
      t.failed = !!failed;
      t.result = clip(summary(output), 2400);
      on("cliResult", {
        role: "toolResult",
        id: "r:" + key,
        call: key,
        name: t.name,
        body: t.result,
        failed: t.failed,
        live: true,
      });
      on("toolEnd", key);
    };

    const finish = (code) => {
      if (done) return;
      done = true;
      entry.busy = false;
      entry.active = null;
      entry.lastUsed = Date.now();
      signal?.removeEventListener("abort", abort);
      flush();
      for (const t of state.tools.values())
        if (!t.done)
          finishTool(t.id, stopped ? "Stopped" : "No result reported", true);
      const text = state.texts.join("\n\n").trim();
      if (stopped) state.error = "Stopped";
      else if (
        !state.error &&
        ((code != null && code !== 0) || (!text && !state.tools.size))
      )
        state.error =
          entry.err.trim().split("\n").slice(-6).join("\n") ||
          `${v.label} exited ${code}. Check its sign-in in Connections.`;
      const needsSummary =
        terminal &&
        (code === 0 || code === null) &&
        !state.error &&
        state.conversation &&
        state.tools.size > 0 &&
        state.texts.length <= [...state.tools.values()].at(-1).seg &&
        [...state.tools.values()].every((t) => !t.failed);
      if (!state.error && !terminal)
        state.error = `${v.label} stream ended without a completion event. Check progress before continuing.`;
      if (
        !state.error &&
        state.tools.size &&
        state.texts.length <= [...state.tools.values()].at(-1).seg
      )
        state.error = `${v.label} stopped after tool use without a final answer. Continue from the last result.`;

      if (state.conversation) entry.conversation = state.conversation;
      entry.turns++;
      // Keep the warm process alive only if this turn completed cleanly inside a pooled session.
      if (
        usePool &&
        !entry.dead &&
        terminal &&
        !stopped &&
        !state.error &&
        warmIdleMs > 0
      ) {
        entry.idleTimer = setTimeout(
          () => disposeWarmEntry(sessionKey, false),
          warmIdleMs,
        ).unref();
      } else if (usePool && !entry.dead) {
        disposeWarmEntry(sessionKey, stopped);
      }
      resolve({
        ...state,
        text,
        stopped,
        warm: reuse,
        needsSummary: !!needsSummary,
        tools: [...state.tools.values()],
      });
    };

    const abort = () => {
      stopped = true;
      if (usePool && warmPool.get(sessionKey) === entry)
        warmPool.delete(sessionKey);
      stopTree(entry.child);
    };
    signal?.addEventListener("abort", abort, { once: true });

    function claude(m) {
      if (m.type === "system" && m.subtype === "init")
        state.conversation = m.session_id || state.conversation;
      else if (m.type === "stream_event") {
        const e = m.event;
        if (m.parent_tool_use_id) return;
        if (
          e?.type === "content_block_start" &&
          e.content_block?.type === "text" &&
          state.current.trim()
        ) {
          // A new text block is a new paragraph, not a continuation of the last sentence.
          flush();
          on("delta", "\n\n");
        } else if (
          e?.type === "content_block_delta" &&
          e.delta?.type === "text_delta"
        ) {
          streamed = true;
          state.current += e.delta.text;
          on("delta", e.delta.text);
        } else if (e?.type === "message_start" && e.message?.model)
          state.model = e.message.model;
      } else if (m.type === "assistant" && !m.parent_tool_use_id) {
        // result.usage sums every internal API call; the last call's prompt is the real context size.
        state.internalCalls++;
        state.context = undefined;
        const lu = m.message?.usage;
        if (lu) {
          state.context =
            (lu.input_tokens || 0) +
            (lu.cache_read_input_tokens || 0) +
            (lu.cache_creation_input_tokens || 0) +
            (lu.output_tokens || 0);
          if (state.stepUsages.length < 64)
            state.stepUsages.push({
              input: lu.input_tokens || 0,
              cacheRead: lu.cache_read_input_tokens || 0,
              cacheWrite: lu.cache_creation_input_tokens || 0,
              output: lu.output_tokens || 0,
            });
        }
        if (!streamed)
          for (const b of m.message?.content || [])
            if (b.type === "text" && b.text) {
              state.current += b.text;
              on("delta", b.text);
            }
        streamed = false;
        if ((m.message?.content || []).some((b) => b.type === "tool_use"))
          flush();
        for (const b of m.message?.content || [])
          if (b.type === "tool_use") tool(b.id, b.name, b.input);
      } else if (m.type === "user") {
        for (const b of m.message?.content || [])
          if (b.type === "tool_result")
            finishTool(
              b.tool_use_id,
              Array.isArray(b.content)
                ? b.content.map((c) => c.text || "").join("\n")
                : b.content,
              b.is_error,
            );
      } else if (m.type === "rate_limit_event")
        state.limits = m.rate_limit_info;
      else if (m.type === "result") {
        flush();
        state.conversation = m.session_id || state.conversation;
        state.usage = m.usage;
        if (!state.internalCalls && (m.usage || m.result))
          state.internalCalls = 1;
        state.cost = m.total_cost_usd || 0;
        if (m.is_error || (m.subtype && m.subtype !== "success"))
          state.error = m.result || m.errors?.join("\n") || m.subtype;
        terminal = true;
        if (!state.error) finalText(m.result);
        if (usePool) finish(0);
      }
    }
    function agy(m) {
      if (m.event === "init")
        state.conversation = m.conversation_id || state.conversation;
      else if (m.event === "step_update") {
        const s = m.step_update || {};
        if (s.step_type === "agent_response" && s.state === "DONE") {
          state.internalCalls++;
          state.context = undefined;
          if (s.usage) {
            // Per-step usage: input_tokens is fresh input, cache_read_tokens is separate. The last step's
            // sum is the real context size.
            const su = s.usage;
            const stepIn = su.input_tokens || 0,
              stepCr = su.cache_read_tokens || 0,
              stepOut = su.output_tokens || 0;
            const stepReas =
              typeof su.thinking_tokens === "number"
                ? su.thinking_tokens
                : undefined;
            state.context = stepIn + stepCr + stepOut;
            state.stepTotals.input += stepIn;
            state.stepTotals.cacheRead += stepCr;
            state.stepTotals.output += stepOut;
            if (stepReas !== undefined) {
              state.stepTotals.reasoning += stepReas;
              state.stepTotals.hasReasoning = true;
            }
            state.stepTotals.count++;
            if (state.stepUsages.length < 64)
              state.stepUsages.push({
                input: stepIn,
                cacheRead: stepCr,
                cacheWrite: 0,
                output: stepOut,
                ...(stepReas !== undefined ? { reasoning: stepReas } : {}),
              });
          }
        }
        if (s.step_type === "agent_response") {
          if (s.text_delta) {
            state.current += s.text_delta;
            on("delta", s.text_delta);
          }
          if (s.state === "DONE") {
            if (!state.current && typeof s.text === "string")
              state.current = s.text;
            flush();
          }
        } else if (s.step_type === "tool") {
          const key = `${s.conversation_id}:${s.step_index}`;
          if (!state.tools.has(key)) flush();
          tool(
            key,
            s.tool_name || s.tool_info?.name || "tool",
            s.tool_info?.parameters,
          );
          if (s.state === "DONE" || s.state === "ERROR" || s.state === "FAILED")
            finishTool(
              key,
              s.tool_info?.output ?? s.error ?? "",
              s.state !== "DONE" || !!s.error,
            );
        }
      } else if (m.event === "result") {
        const r = m.result || {};
        flush();
        state.conversation = r.conversation_id || state.conversation;
        const u = r.usage || {};
        // Antigravity's result.usage is cumulative across all turns in a resumed/warm conversation,
        // whereas each step_update.usage is exact for that single model call. Prefer the per-step sum
        // for this turn; fall back to result.usage (delta on warm reuse) only when no step usage arrived.
        if (state.stepTotals.count > 0) {
          state.usage = {
            input_tokens: state.stepTotals.input,
            output_tokens: state.stepTotals.output,
            cache_read_input_tokens: state.stepTotals.cacheRead,
            ...(state.stepTotals.hasReasoning
              ? { reasoning_tokens: state.stepTotals.reasoning }
              : {}),
          };
        } else {
          const prev =
            reuse && entry.agyResultUsage ? entry.agyResultUsage : null;
          const grew =
            prev &&
            ((u.input_tokens || 0) > prev.input ||
              (u.output_tokens || 0) > prev.output ||
              (u.cache_read_tokens || 0) > prev.cacheRead);
          state.usage = {
            input_tokens: grew
              ? Math.max(0, (u.input_tokens || 0) - prev.input)
              : u.input_tokens || 0,
            output_tokens: grew
              ? Math.max(0, (u.output_tokens || 0) - prev.output)
              : u.output_tokens || 0,
            cache_read_input_tokens: grew
              ? Math.max(0, (u.cache_read_tokens || 0) - prev.cacheRead)
              : u.cache_read_tokens || 0,
            ...(typeof u.thinking_tokens === "number"
              ? {
                  reasoning_tokens: grew
                    ? Math.max(0, u.thinking_tokens - prev.reasoning)
                    : u.thinking_tokens,
                }
              : {}),
          };
        }
        if (r.usage) {
          entry.agyResultUsage = {
            input: u.input_tokens || 0,
            output: u.output_tokens || 0,
            cacheRead: u.cache_read_tokens || 0,
            reasoning: u.thinking_tokens || 0,
          };
        }
        if (!state.internalCalls && (r.usage || r.response))
          state.internalCalls = 1;
        // result.usage may cover many calls or the entire warm conversation.
        // Without a step measurement context is unknown, not the turn total.
        if (r.status !== "SUCCESS")
          state.error =
            r.error || r.finished_reason || "Antigravity turn failed";
        terminal = true;
        finalText(r.response);
        if (usePool) finish(0);
      }
    }

    entry.active = {
      onEvent: AsyncLocalStorage.bind((m) =>
        (provider === "claude-code" ? claude : agy)(m),
      ),
      onError: AsyncLocalStorage.bind((msg) => {
        state.error = msg;
      }),
      onClose: AsyncLocalStorage.bind((code) => finish(code)),
    };

    try {
      if (usePool) entry.child.stdin.write(stdin);
      else entry.child.stdin.end(stdin);
    } catch (e) {
      state.error = e.message;
      finish(1);
    }
  });
}

// CLI usage sums every vendor-internal call. Pi's preflight treats the last
// assistant usage as a single context snapshot, even after switching providers.
// Estimate the actual imported transcript instead. Do not mutate persisted meters.
export function cliHandoffMessages(messages, estimateTokens) {
  // Preflight sees the last assistant even on abort. The estimator skips
  // aborted/failed messages and scans back to the last valid measurement.
  const targets = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const { role, api, usage, stopReason } = messages[i];
    if (role !== "assistant" || !usage) continue;
    if (api === "cli") targets.push(i);
    if (
      stopReason !== "error" &&
      stopReason !== "aborted" &&
      (api === "cli" ||
        usage.totalTokens ||
        usage.input ||
        usage.output ||
        usage.cacheRead ||
        usage.cacheWrite)
    )
      break;
  }
  if (!targets.length) return messages;
  const copy = messages.slice();
  let total = 0,
    cursor = 0;
  for (const i of targets.reverse()) {
    while (cursor <= i) total += estimateTokens(messages[cursor++]);
    const m = messages[i];
    copy[i] = { ...m, usage: { ...m.usage, totalTokens: Math.max(1, total) } };
  }
  return copy;
}

// Pi uses three different read paths: initial messages, projected estimates,
// and raw branch entries for prepareCompaction. Keep the view local to this SDK
// session. Bind writes to the original manager so disk and UAD meters stay raw.
export function cliHandoffManager(sm, estimateTokens) {
  if (!sm.getBranch().some((e) => e.message?.api === "cli")) return sm;
  let cache;
  function view() {
    const leaf = sm.getLeafId();
    if (cache && cache.leaf === leaf) return cache;
    const projection = sm.buildSessionProjection();
    const messages = cliHandoffMessages(projection.messages, estimateTokens);
    const replacements = new Map();
    if (messages !== projection.messages) {
      let index = 0;
      for (const entry of projection.entries) {
        if (
          entry.messages.length === 1 &&
          messages[index] !== projection.messages[index]
        )
          replacements.set(entry.sourceEntry.id, messages[index]);
        index += entry.messages.length;
      }
    }
    const replace = (entry) =>
      replacements.has(entry.id)
        ? { ...entry, message: replacements.get(entry.id) }
        : entry;
    const entries = replacements.size
      ? projection.entries.map((entry) => {
          const msg = replacements.get(entry.sourceEntry.id);
          return msg
            ? {
                ...entry,
                sourceEntry: replace(entry.sourceEntry),
                messages: [msg],
              }
            : entry;
        })
      : projection.entries;
    cache = { leaf, projection: { ...projection, entries, messages }, replace };
    return cache;
  }
  const reads = {
    buildSessionProjection: () => view().projection,
    buildSessionContext: () => {
      const { messages, thinkingLevel, model } = view().projection;
      return { messages, thinkingLevel, model };
    },
    getBranch: (from) => {
      const branch = sm.getBranch(from);
      return from && from !== sm.getLeafId()
        ? branch
        : branch.map(view().replace);
    },
  };
  return new Proxy(sm, {
    get(target, key) {
      if (Object.hasOwn(reads, key)) return reads[key];
      const value = target[key];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

// Pi assistant message shape, so later turns on any provider can read this history.
export function assistantMessage(provider, result) {
  const u = result.usage || {};
  const input = u.input_tokens || 0,
    output = u.output_tokens || 0,
    cacheRead = u.cache_read_input_tokens || 0,
    cacheWrite = u.cache_creation_input_tokens || 0,
    reasoning =
      typeof u.reasoning_tokens === "number" ? u.reasoning_tokens : undefined;
  return {
    role: "assistant",
    content: result.text ? [{ type: "text", text: result.text }] : [],
    api: "cli",
    provider,
    model: result.model,
    usage: {
      input,
      output,
      cacheRead,
      cacheWrite,
      totalTokens: input + output + cacheRead + cacheWrite,
      ...(reasoning !== undefined ? { reasoning } : {}),
      ...(result.context > 0 ? { context: result.context } : {}),
      ...(result.internalCalls > 0 ? { calls: result.internalCalls } : {}),
      ...(typeof result.warm === "boolean" ? { warm: result.warm } : {}),
      cost: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: result.cost || 0,
      },
    },
    stopReason: result.stopped
      ? "aborted"
      : result.error && !result.text
        ? "error"
        : "stop",
    ...(result.error && !result.stopped ? { errorMessage: result.error } : {}),
    timestamp: Date.now(),
  };
}
