import { runTurn } from "./cli.mjs";

const TEST_DIR_RE =
  /(?:^|\/)(?:tmp|temp|uad-test[\w-]*|test-sessions?|tests\/fixtures|scratch|sandbox|benchmarks?)(?:\/|$)/i;
const TEST_PROMPT_RE =
  /^(?:\s*\[(?:TEST|SMOKE|PROBE|BENCH|EVAL|SELF-TEST)\b|\s*Write a crisp \d+-word technical summary of speculative decoding|\s*Ping\b\s*$|\s*(?:Local smoke test\b|Use the supplied UAD shell command\b|What is \d+ (?:plus|times|\+) \d+\? Reply\b|Reply with (?:exactly|only|the integer)\b))/i;

export function cleanAiTitle(raw) {
  let s =
    String(raw || "")
      .replace(/<think>[\s\S]*?<\/think>/gi, "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) || "";
  s = s
    .replace(/^(?:title|session\s*title|name)\s*[:\-–—]\s*/i, "")
    .replace(/^["'`“”‘’*#\-\s]+|["'`“”‘’*.\s]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s || s.length < 2) return "";
  const words = s.split(" ");
  if (words.length > 9) s = words.slice(0, 9).join(" ");
  if (s.length > 72)
    s = s
      .slice(0, 72)
      .replace(/\s+\S*$/, "")
      .trim();
  return s;
}

export function smartFallbackTitle(prompt = "", reply = "") {
  const cleaned = String(prompt || "")
    .split(/\s+Supergoal protocol \(Pi Desktop runs you in rounds/, 1)[0]
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/<recalled-memory>[\s\S]*?<\/recalled-memory>/gi, " ")
    .replace(/\[Attached[^\]]*\]/gi, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(
      /^(?:\s*(?:please|can you|could you|hey|hi|hello|okay|ok|so|also|now|help me|i want you to|i need you to|let's|lets)\s+)+/i,
      "",
    )
    .replace(/[#>*_`]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const base =
    cleaned ||
    String(reply || "")
      .replace(/[#>*_`]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  if (!base) return "";
  // Take the first meaningful clause before a sentence break if long enough.
  const firstClause = base.split(/(?<=[.?!])\s+|\n/)[0].trim();
  const pick = firstClause.length >= 10 ? firstClause : base;
  const all = pick.split(" ").filter(Boolean);
  const words = all.slice(0, 8);
  // A cut title should not end on "make me a" or "about the".
  if (all.length > words.length)
    while (
      words.length > 2 &&
      /^(?:a|an|the|to|of|and|or|for|with|as|in|on|at|by|me|my|your|its|is|that|this|which|from|about|into|so|if|but)$/i.test(
        words.at(-1),
      )
    )
      words.pop();
  let title = words
    .join(" ")
    .replace(/[.,;:!?'"\-–—]+$/g, "")
    .trim();
  if (title.length > 60)
    title = title
      .slice(0, 60)
      .replace(/\s+\S*$/, "")
      .trim();
  return title ? title[0].toUpperCase() + title.slice(1) : "";
}

export function normalizeFolder(folder) {
  const f = String(folder || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return f === "main" || f === "default" ? "" : f;
}

export function detectSessionFolder({
  cwd = "",
  prompt = "",
  explicitFolder = "",
} = {}) {
  const clean = normalizeFolder(explicitFolder);
  if (clean) return clean;
  if (
    TEST_DIR_RE.test(String(cwd).replaceAll("\\", "/")) ||
    TEST_PROMPT_RE.test(String(prompt || ""))
  ) {
    return "tests";
  }
  return "";
}

export function readSessionMeta(branch = []) {
  let folder = "";
  let titleSource = "";
  for (const e of branch) {
    if (
      e?.type === "custom" &&
      e.customType === "uad-session-meta" &&
      e.data &&
      typeof e.data === "object"
    ) {
      if (typeof e.data.folder === "string")
        folder = normalizeFolder(e.data.folder);
      if (typeof e.data.titleSource === "string")
        titleSource = e.data.titleSource;
    }
  }
  return { folder, titleSource };
}

export async function readHeadMeta(file, fs) {
  let folder = "";
  let titleSource = "";
  try {
    const fh = await fs.open(file, "r");
    try {
      const { size } = await fh.stat();
      // Read both start and end (bounded) because folder tags can be written on turn 1 or moved later.
      const chunk = Math.min(size, 65536);
      const head = Buffer.alloc(chunk);
      await fh.read(head, 0, chunk, 0);
      const parts = [head.toString("utf8")];
      if (size > chunk) {
        const tail = Buffer.alloc(chunk);
        await fh.read(tail, 0, chunk, size - chunk);
        parts.push(tail.toString("utf8"));
      }
      for (const line of parts.join("\n").split("\n")) {
        if (!line.includes("uad-session-meta")) continue;
        try {
          const e = JSON.parse(line);
          if (
            e?.type === "custom" &&
            e.customType === "uad-session-meta" &&
            e.data &&
            typeof e.data === "object"
          ) {
            if (typeof e.data.folder === "string")
              folder = normalizeFolder(e.data.folder);
            if (typeof e.data.titleSource === "string")
              titleSource = e.data.titleSource;
          }
        } catch {}
      }
    } finally {
      await fh.close();
    }
  } catch {}
  return { folder, titleSource };
}

const TITLE_PROMPT = (prompt, reply) =>
  `Write a concise, descriptive 3 to 6 word title for this coding/research session (like Claude Code). Use sentence case, no quotes, no trailing period, no preamble. Output ONLY the title.\n\nUser request:\n${String(prompt || "").slice(0, 800)}\n\nAssistant reply:\n${String(reply || "").slice(0, 500)}`;

export function pickFastTitleModel({
  available = new Map(),
  cliAvailable = new Map(),
  currentKey = "",
} = {}) {
  const preferCli = [
    "claude-code/haiku",
    "antigravity/gemini-helium-low",
    "antigravity/gemini-hydrogen-low",
  ];
  for (const k of preferCli) {
    if (cliAvailable.has(k))
      return { kind: "cli", key: k, info: cliAvailable.get(k) };
  }
  const preferApi = [
    "anthropic/claude-haiku-4-5",
    "anthropic/claude-3-5-haiku-latest",
    "openai/gpt-5-mini",
    "openai/gpt-4o-mini",
  ];
  for (const k of preferApi) {
    if (available.has(k))
      return { kind: "api", key: k, model: available.get(k) };
  }
  if (currentKey && cliAvailable.has(currentKey)) {
    return { kind: "cli", key: currentKey, info: cliAvailable.get(currentKey) };
  }
  if (currentKey && available.has(currentKey)) {
    const m = available.get(currentKey);
    // Avoid tying up a single-slot local model solely to generate a title.
    if (m.provider !== "swift")
      return { kind: "api", key: currentKey, model: m };
  }
  return null;
}

export async function generateAiTitle({
  prompt,
  reply,
  available,
  cliAvailable,
  currentKey,
  cwd,
  runtime,
  pi,
  timeoutMs = 12000,
}) {
  const fallback = smartFallbackTitle(prompt, reply);
  const picked = pickFastTitleModel({ available, cliAvailable, currentKey });
  if (!picked) return fallback;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    let raw = "";
    if (picked.kind === "cli") {
      const res = await runTurn({
        provider: picked.info.provider,
        id: picked.info.id,
        level: "low",
        mode: "chat",
        cwd,
        prompt: TITLE_PROMPT(prompt, reply),
        system:
          "Output only a 3-6 word session title. No quotes or extra text.",
        persist: false,
        lean: true,
        signal: controller.signal,
        on: () => {},
      });
      raw = res?.text || "";
    } else if (picked.kind === "api" && pi && runtime) {
      const { session } = await pi.createAgentSession({
        cwd,
        sessionManager: pi.SessionManager.inMemory(cwd),
        modelRuntime: runtime,
        model: picked.model,
        thinkingLevel: picked.model.reasoning ? "off" : undefined,
        tools: [],
        customTools: [],
        settingsManager: pi.SettingsManager.inMemory({
          cacheWarming: "off",
          retry: { enabled: false, maxRetries: 0 },
        }),
      });
      const onAbort = () => session.agent.abort();
      controller.signal.addEventListener("abort", onAbort, { once: true });
      try {
        await session.prompt(TITLE_PROMPT(prompt, reply), {
          expandPromptTemplates: false,
        });
        const last = session.messages.findLast((m) => m.role === "assistant");
        raw =
          typeof last?.content === "string"
            ? last.content
            : (last?.content || [])
                .filter((b) => b.type === "text")
                .map((b) => b.text)
                .join(" ");
      } finally {
        controller.signal.removeEventListener("abort", onAbort);
        session.dispose();
      }
    }
    return cleanAiTitle(raw) || fallback;
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}
