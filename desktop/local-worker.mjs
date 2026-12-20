// In-process parallel local-model worker for UAD teams (consult & implement_parallel)
// AND standalone CLI fan-out entrypoint so CLI agents (Claude Code / Antigravity) can
// delegate 1-4 parallel tasks to the local multi-slot GPU model in isolated Git worktrees.
import { promises as fs, existsSync } from "node:fs";
import path from "node:path";
import { homedir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { shortcutTools } from "./shortcuts.mjs";

const windows = process.platform === "win32";
const LOCAL_URL =
  /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/i;
const PREFERRED_LOCAL = [
  "swift/qwen4-team",
  "swift/muse-glimmer-team",
  "swift/muse-glimmer",
  "swift/qwen4-local",
  "swift/qwen4-gufo",
  "swift/swift-local",
];

export function isLocalModel(m) {
  if (!m) return false;
  if (["swift", "lmstudio", "ollama"].includes(m.provider)) return true;
  if (/^desktop-(local|host)-/.test(m.provider || "")) return true;
  return LOCAL_URL.test(m.baseUrl || "");
}

// Choose the best local model for parallel subagent work.
// If the lead model itself is already a local model, keep using it so we never unload/swap mid-run;
// otherwise prefer multi-slot parallel models (swift/qwen4-team 4x48K -> swift/qwen4-local 4x24K -> others).
export function pickLocalModel(available, leadKey = "") {
  if (!available?.size) return null;
  const lead = leadKey ? available.get(leadKey) : null;
  if (lead && isLocalModel(lead)) return { key: leadKey, model: lead };
  for (const k of PREFERRED_LOCAL) {
    if (available.has(k)) return { key: k, model: available.get(k) };
  }
  for (const [k, m] of available.entries()) {
    if (isLocalModel(m)) return { key: k, model: m };
  }
  return null;
}

function workerThinking(model, tier, lean) {
  if (!model?.reasoning) return "off";
  const level = ["fast", "balanced", "deep"].includes(tier)
    ? tier
    : lean
      ? "fast"
      : "balanced";
  if (level === "fast") return "off";
  if (level === "deep") return "high";
  return "low";
}

function workerResources(pi, edit, lean, maxTokens) {
  const extensions = {
    extensions: [],
    errors: [],
    runtime: pi.createExtensionRuntime(),
  };
  const parts = [
    edit
      ? "You are a parallel implementation worker in an isolated directory/worktree. Make concrete file edits directly, verify syntax/tests quickly, and never run git commit/push/merge or touch files outside your cwd."
      : "You are an independent read-only code reviewer. Inspect only relevant files inside cwd and do not modify anything.",
    lean
      ? "Be concise and direct. Keep code cleanly formatted with normal newlines/indentation. Return at most 6 short bullets: paths changed or inspected, findings/results, checks run, blockers."
      : "Report exact file paths, changes or findings, verification performed, and any blockers.",
  ];
  if (edit && maxTokens && maxTokens <= 8192) {
    parts.push(
      `Output budget: max ${maxTokens} tokens per reply. Keep each write call modular (under ~120 lines); split larger files into focused modules or build incrementally with edit.`,
    );
  }
  return {
    getExtensions: () => extensions,
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => undefined,
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => parts,
    getAppendSystemPromptSources: () => [],
    extendResources() {},
    async reload() {},
  };
}

function assistantText(msg) {
  if (!msg) return "";
  if (typeof msg.content === "string") return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join("\n");
  }
  return "";
}

export async function runLocalWorker({
  pi,
  runtime,
  model,
  task,
  cwd,
  signal,
  timeout = 180000,
  edit = false,
  lean = false,
  tier,
}) {
  if (!pi || !runtime || !model)
    throw Error("No local model available for parallel worker");
  signal?.throwIfAborted();
  const realCwd = await fs.realpath(cwd);
  const defs = [
    pi.createReadToolDefinition(realCwd),
    pi.createLsToolDefinition(realCwd),
    pi.createFindToolDefinition(realCwd),
    pi.createGrepToolDefinition(realCwd),
  ];
  if (edit) {
    defs.push(
      pi.createWriteToolDefinition(realCwd),
      pi.createEditToolDefinition(realCwd),
      windows
        ? pi.createPowerShellToolDefinition(realCwd)
        : pi.createBashToolDefinition(realCwd),
    );
  }
  const customTools = [
    ...defs.map((def) => ({
      ...def,
      async execute(id, args, toolSignal, ...rest) {
        if (["read", "ls", "find", "grep"].includes(def.name)) {
          const target = path.resolve(realCwd, args.path || ".");
          const real = await fs.realpath(target);
          const rel = path.relative(realCwd, real);
          if (
            rel === ".." ||
            rel.startsWith(".." + path.sep) ||
            path.isAbsolute(rel)
          ) {
            throw Error("Path outside worker directory is blocked");
          }
          args = { ...args, path: real };
        }
        toolSignal?.throwIfAborted();
        return def.execute(id, args, toolSignal, ...rest);
      },
    })),
    ...shortcutTools(realCwd, edit ? "code" : "plan"),
  ];

  const { session } = await pi.createAgentSession({
    cwd: realCwd,
    sessionManager: pi.SessionManager.inMemory(realCwd),
    modelRuntime: runtime,
    model,
    thinkingLevel: workerThinking(model, tier, lean),
    settingsManager: pi.SettingsManager.inMemory({
      cacheWarming: "off",
      retry: { enabled: true, maxRetries: 1 },
    }),
    resourceLoader: workerResources(pi, edit, lean, model.maxTokens),
    tools: customTools.map((t) => t.name),
    customTools,
  });

  let timedOut = false;
  let aborted = false;
  const onAbort = () => {
    aborted = true;
    session.abort().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    session.abort().catch(() => {});
  }, timeout);

  let lastAssistant = null;
  let toolCount = 0;
  session.subscribe((e) => {
    if (e.type === "tool_execution_start") toolCount++;
    if (e.type === "message_end" && e.message?.role === "assistant")
      lastAssistant = e.message;
  });

  try {
    await session.prompt(task, { expandPromptTemplates: false });
    if (aborted) throw Error("Local worker cancelled");
    if (timedOut) throw Error("Local worker timed out");
    if (lastAssistant?.errorMessage) throw Error(lastAssistant.errorMessage);
    const reply = assistantText(lastAssistant).trim();
    if (reply) return reply.slice(0, 32000);
    if (toolCount > 0)
      return `Completed ${toolCount} tool action(s) in ${path.basename(realCwd)}.`;
    throw Error("Local worker returned no output");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    session.dispose();
  }
}

// Standalone CLI entrypoint so Claude Code, Antigravity, or scripts can fan out 1-4 parallel local GPU workers.
// Usage:
//   node desktop/local-worker.mjs --cwd <dir> --mode review|edit [--tier fast|balanced|deep] [--model swift/qwen4-team] --tasks '[{"task":"..."},{"task":"..."}]'
async function cliMain() {
  const argv = process.argv.slice(2);
  const flag = (name, fallback = "") => {
    const i = argv.indexOf("--" + name);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
  };
  const cwd = path.resolve(flag("cwd", process.cwd()));
  const mode = flag("mode", "review");
  const tier = flag("tier", "fast");
  const wantModel = flag("model", "");
  const rawTasks = flag("tasks", "");
  if (!rawTasks) {
    console.error(
      'Usage: node desktop/local-worker.mjs --cwd <dir> --mode review|edit [--tier fast|balanced|deep] [--model swift/qwen4-team] --tasks \'[{"task":"..."}]\'',
    );
    process.exit(2);
  }
  const tasks = JSON.parse(rawTasks);
  if (!Array.isArray(tasks) || !tasks.length || tasks.length > 4) {
    throw Error("--tasks must be a JSON array of 1 to 4 task objects");
  }

  let pi;
  const bundled = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../node_modules/@earendil-works/pi-coding-agent/dist/bundle/index.js",
  );
  if (existsSync(bundled)) {
    pi = await import(pathToFileURL(bundled).href);
  } else {
    const root = path.join(homedir(), ".pi/agent/install");
    const ver = (
      await fs.readFile(path.join(root, "current-version"), "utf8")
    ).trim();
    pi = await import(
      pathToFileURL(
        path.join(
          root,
          "releases",
          ver,
          "node_modules/@earendil-works/pi-coding-agent/dist/index.js",
        ),
      ).href
    );
  }
  const runtime = await pi.ModelRuntime.create();
  const avail = new Map();
  for (const m of await runtime.getAvailable())
    avail.set(`${m.provider}/${m.id}`, m);
  const picked =
    wantModel && avail.has(wantModel)
      ? { key: wantModel, model: avail.get(wantModel) }
      : pickLocalModel(avail);
  if (!picked)
    throw Error("No local model configured in ~/.pi/agent/models.json");

  const t0 = Date.now();
  if (mode === "edit") {
    const { implementationTool } = await import("./worktrees.mjs");
    const localRunner = (task, dir, signal, timeout, edit, lean, t) =>
      runLocalWorker({
        pi,
        runtime,
        model: picked.model,
        task,
        cwd: dir,
        signal,
        timeout,
        edit,
        lean,
        tier: t || tier,
      });
    const tool = implementationTool(
      ["local"],
      cwd,
      async () => {},
      () => {},
      true,
      localRunner,
    );
    const out = await tool.execute(
      "cli",
      {
        tasks: tasks.map((x) => ({
          agent: "local",
          task: typeof x === "string" ? x : x.task,
          ...(x.folder ? { folder: x.folder } : {}),
          tier: (typeof x === "object" && x.tier) || tier,
        })),
        minutes: 6,
      },
      undefined,
    );
    const parsed = JSON.parse(out.content[0].text);
    console.log(
      JSON.stringify(
        { model: picked.key, ms: Date.now() - t0, ...parsed },
        null,
        2,
      ),
    );
  } else {
    const reports = await Promise.all(
      tasks.map(async (x, i) => {
        const s0 = Date.now();
        const prompt = typeof x === "string" ? x : x.task;
        try {
          const text = await runLocalWorker({
            pi,
            runtime,
            model: picked.model,
            task: prompt,
            cwd,
            timeout: 180000,
            edit: false,
            lean: true,
            tier: (typeof x === "object" && x.tier) || tier,
          });
          return { worker: i + 1, ok: true, ms: Date.now() - s0, report: text };
        } catch (e) {
          return {
            worker: i + 1,
            ok: false,
            ms: Date.now() - s0,
            error: e.message,
          };
        }
      }),
    );
    console.log(
      JSON.stringify(
        { model: picked.key, ms: Date.now() - t0, reports },
        null,
        2,
      ),
    );
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  cliMain().catch((e) => {
    console.error(JSON.stringify({ error: e.message }));
    process.exit(1);
  });
}
