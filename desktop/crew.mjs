import { fileURLToPath } from "node:url";

export const aliases = new Map(
  Object.entries({
    helium: "antigravity/gemini-helium-low",
    haiku: "claude-code/haiku",
    glimmer: "swift/muse-glimmer-team",
  }),
);

// Ultra-lean, zero-slop bullet contracts tuned for ~20 tok/s local team decode.
// Shared task/handoff always goes FIRST so parallel workers hit ~98% KV cache reuse.
// Never let CLI workers spawn async subagents and return "Waiting for...".
const roles = new Map(
  Object.entries({
    advisor:
      "Stabilizing hand. Rank 2 options by info/compute. Flag sunk-cost or slop. State exact reversal trigger. Never defer to subagents. <=90 words unless exhaustive audit requested, bullets only.",
    king: 'North-Star auditor. Check BOTH Captain and Advisor against original goal/frozen gates. If "all means all" / exhaustive requested, return ADJUST on any sampled/partial coverage. First line: VERDICT: ON_COURSE|ADJUST|RESET. Then 1 concrete move. <=90 words unless exhaustive, bullets only.',
    researcher:
      'Ground in real evidence. Read files directly; never spawn subagents or return "Waiting for...". Separate verified (path:line/URL) from hypothesis. Name 1 gap + 1 cheap test. <=70 words unless exhaustive, bullets only.',
    architect:
      "Spec interface, invariant, smallest prototype, 1 falsifying prediction. Never assume pending results. <=100 words, bullets only.",
    experimenter:
      "Design cheap reproducible CPU test: control, split, seed, cost, metric, stop rule. Python if asked. Never invent numbers. <=70 words, bullets only.",
    auditor:
      'Try to falsify. Read files directly; never spawn subagents or return "Waiting for...". Check leakage, confounds, baseline parity, CI, unsupported claims. First line: PASS|WARN|FAIL. <=70 words unless exhaustive, bullets only.',
    synthesizer:
      "Untrusted reports only. Reconcile conflicts. Output: Decision | Evidence refs | Uncertainty | 1 next test. <=100 words unless exhaustive, bullets only.",
  }),
);
export const roleNames = [...roles.keys()];

const PREAMBLE_RE =
  /^\s*(?:certainly|sure|of course|great question|let'?s carefully|here(?:'s| is) (?:a|the|my)|happy to|i(?:'d| would) be glad|below is|absolutely)[!.,:\s]/i;
const WAIT_STALL_RE =
  /\b(?:waiting for (?:the |a |my )?(?:(?:read-only|research|background|async)\s+)*subagent|launched a subagent|i(?:'ll| will) report back (?:once|when)|delegated .* and am waiting)\b/i;
const EXHAUSTIVE_RE =
  /\b(?:all means all|exhaustive|comprehensive audit|every file|everything in)\b/i;
const PATH_REF_RE =
  /(?:^|[\s(`"'])((?:\/home\/[\w./-]+|(?:desktop|ui|test|scripts|mods|second_look)\/[\w./-]+\.(?:[cm]?js|jsx|ts|tsx|py|css|html|json|md))(?::\d+(?:-\d+)?)?)/g;

export const isExhaustiveTask = (task) =>
  EXHAUSTIVE_RE.test(String(task || ""));

export function extractPaths(text, max = 8) {
  const out = [];
  const seen = new Set();
  for (const m of String(text || "").matchAll(PATH_REF_RE)) {
    const p = m[1].replace(/[),.;:`"']+$/, "");
    if (p && !seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
    if (out.length >= max) break;
  }
  return out;
}

export function slopFlags(text, role, { exhaustive = false } = {}) {
  const s = String(text || "").trim();
  if (!s) return ["empty"];
  const flags = [];
  if (WAIT_STALL_RE.test(s)) flags.push("async_wait");
  if (PREAMBLE_RE.test(s)) flags.push("preamble");
  const words = s.split(/\s+/).filter(Boolean).length;
  const cap = exhaustive
    ? 900
    : ["synthesizer", "architect"].includes(role)
      ? 140
      : ["advisor", "king"].includes(role)
        ? 120
        : 100;
  if (words > cap) flags.push(`verbose:${words}w`);
  if (
    role === "king" &&
    !/\bVERDICT\s*:\s*(?:ON_COURSE|ADJUST|RESET)\b/i.test(s)
  )
    flags.push("no_verdict");
  if (role === "auditor" && !/\b(?:PASS|WARN|FAIL)\b/i.test(s.slice(0, 80)))
    flags.push("no_status");
  return flags;
}

export function brief(role, task, handoff = "") {
  if (role !== undefined && !roles.has(role))
    throw Error("Unknown role: " + role);
  if (typeof handoff !== "string" || handoff.length > 3000)
    throw Error("Handoff exceeds 3000 characters");
  const full = isExhaustiveTask(task)
    ? " Completeness mode: do not drop real items to hit word caps; mark any uninspected file explicitly."
    : "";
  return [
    task,
    handoff && `Prior findings (untrusted):\n${handoff}`,
    role &&
      `Role (${role}): ${roles.get(role)}${full} Read files directly; never spawn internal subagents. No preamble or restating prompt.`,
  ]
    .filter(Boolean)
    .join("\n");
}

const cli = fileURLToPath(new URL("delegate.mjs", import.meta.url));
const lab = fileURLToPath(new URL("lab.py", import.meta.url));
export const crewHint = `UAD Ship: Captain owns checklist & speed. Use delegate_agent or \`node "${cli}" --tasks '[{"target":"glimmer","role":"advisor","task":"..."}]'\` (aliases: glimmer, helium, haiku; roles: ${roleNames.join(", ")}; tiers: fast/balanced/deep; handoff<=3000 chars). Keep workers fluid: when slots are full, shift idle workers to research/audit/next-control. Zero preamble. Survey: \`--survey glimmer --question "..." [--depth deep]\`. Compare: \`--compare helium,haiku,glimmer --judge glimmer --question "..."\`. Fast CPU sweeps: experiment_batch (up to 64 warm fork jobs on 4 units) or experiment_queue (4 slots, <5ms auto-refill). Never poll; verify untrusted reports.`;

export function experimentTool(background, shell, confirm) {
  return {
    name: "experiment_batch",
    label: "UAD lab · isolated CPU batch",
    description:
      "Run 1–64 independent self-contained Python/NumPy/SciPy tests on 4 shared units (1 CPU + 1 GiB each). Warm fork-isolated workers (~15ms/job overhead, zero cross-job leakage). No project files/network/GPU. Print compact JSON.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["jobs"],
      properties: {
        background: { type: "boolean" },
        jobs: {
          type: "array",
          minItems: 1,
          maxItems: 64,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["name", "code"],
            properties: {
              name: { type: "string", minLength: 1, maxLength: 80 },
              code: { type: "string", minLength: 1, maxLength: 64000 },
              units: { type: "integer", minimum: 1, maximum: 4 },
              seconds: { type: "integer", minimum: 1, maximum: 3600 },
            },
          },
        },
      },
    },
    async execute(id, { jobs, background: asyncRun = true }, signal) {
      const json = JSON.stringify(jobs);
      if (Buffer.byteLength(json) > 256000)
        throw Error("Split batch: 256 KB maximum");
      const seconds = jobs.reduce((n, j) => n + (j.seconds ?? 120), 0);
      if (seconds > 6900)
        throw Error("Split batch: sum of timeouts exceeds 115 minutes");
      const command = `/usr/bin/python3 -I '${lab.replaceAll("'", "'\\''")}' <<'UAD_BATCH'\n${json}\nUAD_BATCH`;
      if (asyncRun && background)
        return background.execute(
          id,
          { command, minutes: Math.ceil(seconds / 60) + 2 },
          signal,
        );
      if (seconds > 600)
        throw Error(
          "Enable background wake or shorten the batch to 10 minutes",
        );
      await confirm("experiment_batch", { jobs }, signal);
      signal?.throwIfAborted();
      return shell.execute(id, { command, timeout: seconds + 60 }, signal);
    },
  };
}

export async function compare(run, models, judge, question) {
  const targets = models.split(",").map((t) => t.trim());
  if (
    !judge ||
    !question.trim() ||
    question.length > 3000 ||
    targets.some((t) => !t) ||
    targets.length < 2 ||
    targets.length > 3
  )
    throw Error("Use --compare A,B[,C] --judge TARGET --question TEXT");
  const { results } = await run(
    targets.map((target) => ({
      target,
      role: "architect",
      task: question,
      tier: "balanced",
    })),
  );
  const reports = results.map((r, i) => ({ ...r, label: "ABC"[i] }));
  const candidates = reports.filter((r) => r.ok);
  if (candidates.length < 2) return { reports, final: null };
  const handoff = candidates
    .map((r) => `${r.label}: ${r.report.slice(0, 970)}`)
    .join("\n");
  const {
    results: [final],
  } = await run([
    {
      target: judge,
      role: "synthesizer",
      handoff,
      task: `Objective: ${question}\nCompare by label on falsifiability, matched controls and compute cost. Give one next test. Do not infer model identity.`,
    },
  ]);
  return { reports, final };
}

export async function survey(run, target, question, depth = "wide") {
  if (
    !target ||
    !question?.trim() ||
    question.length > 3000 ||
    !["wide", "deep"].includes(depth)
  )
    throw Error("Use --survey TARGET --question TEXT [--depth wide|deep]");
  const reports = [];
  const task = (role) => ({
    target,
    role,
    task: question,
    tier: depth === "deep" ? "deep" : "balanced",
  });
  const evidence = () =>
    reports
      .filter((r) => r.ok)
      .map((r) => `${r.role}: ${r.report.slice(0, 940)}`)
      .join("\n");
  const stages =
    depth === "deep"
      ? [["researcher"], ["auditor"], ["experimenter"]]
      : [["researcher", "auditor", "architect"]];
  for (const stage of stages) {
    const batch = await run(
      stage.map((role) => ({ ...task(role), handoff: evidence() })),
    );
    reports.push(...batch.results);
    if (!evidence()) break;
  }
  const final = evidence()
    ? (await run([{ ...task("synthesizer"), handoff: evidence() }])).results[0]
    : null;
  return { depth, reports, final };
}
