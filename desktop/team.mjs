import { delegateTasks, THINKING } from "./delegate.mjs";
import { supervisorTool } from "./supervisor.mjs";
import { extractPaths, isExhaustiveTask, slopFlags } from "./crew.mjs";

export const strategies = [
  "advisor",
  "king",
  "board",
  "pivot",
  "fluid",
  "research",
  "team",
  "council",
  "wide",
  "deep",
  "audit",
];
const modes = ["worker", "research", "advisor", "king"];
const checkInt = (n, max) => {
  if (!Number.isInteger(n) || n < 1 || n > max)
    throw Error(`Expected integer 1–${max}`);
  return n;
};
const clip = (s, n) => String(s ?? "").slice(0, n);
const compact = (r, meta = {}) => {
  const report = clip(r.report ?? r.error, meta.exhaustive ? 6000 : 2200);
  const slop = r.ok
    ? slopFlags(report, r.role, { exhaustive: !!meta.exhaustive })
    : ["failed"];
  const files = extractPaths(report);
  return {
    ...r,
    report,
    at: r.at || Date.now(),
    ...(meta.cwd ? { cwd: meta.cwd } : {}),
    ...(meta.sessionId ? { sessionId: meta.sessionId } : {}),
    ...(files.length ? { files } : {}),
    ...(slop.length ? { slop } : {}),
  };
};
const data = (x) => ({
  content: [{ type: "text", text: JSON.stringify(x) }],
  details: x,
});

function isSoloLocal(key) {
  return (
    typeof key === "string" &&
    key.startsWith("swift/") &&
    !key.endsWith("-team") &&
    key !== "swift/qwen4-local"
  );
}
function isTeamLocal(key) {
  return (
    typeof key === "string" && key.startsWith("swift/") && key.endsWith("-team")
  );
}
function normalizeAdvisors(list, fallback) {
  const seen = new Set();
  const out = [];
  for (const x of Array.isArray(list) ? list : []) {
    const k = typeof x === "string" ? x.trim() : "";
    if (k && !seen.has(k)) {
      seen.add(k);
      out.push(k);
    }
    if (out.length >= 4) break;
  }
  return out.length ? out : fallback ? [fallback] : [];
}

// Avoid a separate routing inference. One unified automatic mode coordinates
// Advisor, Researcher, Fluid Workers and King (North Star always on).
export function initialStrategy(
  prompt,
  round = 0,
  { hasNorthStar = false } = {},
) {
  if (
    /\b(team_campaign|team_control|UAD shell command|no (?:tools|workers|agents|delegation)|do not delegate|without (?:tools|delegation))\b/i.test(
      prompt,
    )
  )
    return "manual";
  if (/\b(north[- ]?star|ask (?:the )?king|drift check)\b/i.test(prompt))
    return "king";
  if (
    /\b(council vote|ask (?:the )?board|multiple advisors|all advisors)\b/i.test(
      prompt,
    )
  )
    return "board";
  if (/\b(pivot check|we(?:'re| are) stuck|off[- ]?course)\b/i.test(prompt))
    return "pivot";
  // Overnight / multi-checkpoint goals: keep ALL roles automatically balanced & locked onto North Star
  // (don't let words like "experiment" lock every single round into 3-call council).
  if (round >= 1) {
    if (round === 1) return hasNorthStar ? "pivot" : "council";
    if (round % 4 === 0) return "king";
    return "fluid";
  }
  if (/\b(deep research|research in depth|deep dive)\b/i.test(prompt))
    return "deep";
  if (
    /\b(literature review|broad (research|survey)|survey the field)\b/i.test(
      prompt,
    )
  )
    return "wide";
  if (
    /\b(research|investigate|experiment)\b/i.test(prompt) &&
    /\b(design|advis\w+|compare|experiment\w*|test|validate)\b/i.test(prompt)
  )
    return "council";
  if (/\b(research|investigate|find sources)\b/i.test(prompt))
    return "research";
  if (/\b(second opinion|advisor|advise|challenge my)\b/i.test(prompt))
    return "advisor";
  if (/\b(independent proposals|parallel workers)\b/i.test(prompt))
    return "team";
  if (/\b(audit|check for leakage)\b/i.test(prompt)) return "audit";
  // Regular turns: auto-engage Advisor for substantive requests, skip tiny trivial chatter.
  const trimmed = String(prompt || "").trim();
  if (
    trimmed.length >= 60 ||
    /\b(build|create|fix|refactor|optimize|design|implement|plan|debug|review|analyze|compare|test|verify|architecture|benchmark|migrate)\b/i.test(
      trimmed,
    )
  ) {
    return "advisor";
  }
  return "manual";
}

export function fluidNextRole(reports = []) {
  const counts = { research: 0, audit: 0, king: 0 };
  const recent = reports.slice(-12);
  for (const r of recent) {
    if (r.role === "researcher" || r.strategy === "research") counts.research++;
    else if (r.role === "auditor" || r.strategy === "audit") counts.audit++;
    else if (r.role === "king" || r.strategy === "king") counts.king++;
  }
  if (counts.research <= counts.audit) return "research";
  if (counts.audit < counts.king * 2 + 1) return "audit";
  return "king";
}

export function teamPlan(c, history = []) {
  checkInt(c.count, 3);
  const kingTarget = c.king || c.advisor;
  const slot = (role, target) => ({ role, target });
  const research = slot("researcher", c.research);
  const audit = slot("auditor", c.worker);
  const design = slot("experimenter", c.worker);
  const advice = slot("advisor", c.advisor);
  const king = slot("king", kingTarget);
  const synthesis = slot("synthesizer", c.advisor);
  switch (c.strategy) {
    case "auto":
    case "manual":
      return [];
    case "advisor":
      return [[advice]];
    case "king":
      return [[king]];
    case "board": {
      const panel = normalizeAdvisors(c.advisors, c.advisor).map((t) =>
        slot("advisor", t),
      );
      if (c.king && !panel.some((p) => p.target === c.king) && panel.length < 4)
        panel.push(king);
      return [panel];
    }
    case "pivot":
      return [[research, advice, king]];
    case "fluid": {
      const picked = fluidNextRole(history);
      return [
        [picked === "research" ? research : picked === "audit" ? audit : king],
      ];
    }
    case "audit":
      return [[audit]];
    case "research":
      return [[research]];
    case "wide":
      return [[research, audit, design], [synthesis]];
    case "deep":
      return [[research], [audit], [design], [synthesis]];
    case "team":
      return [
        ["architect", "experimenter", "auditor"]
          .slice(0, c.count)
          .map((role) => slot(role, c.worker)),
      ];
    case "council":
      return [[research, design], [advice]];
    default:
      throw Error("Unknown team strategy: " + c.strategy);
  }
}

export async function dispatchTeam(
  team,
  question,
  run,
  signal,
  { northStar = "", reportsHistory = [], cwd = "", sessionId = "" } = {},
) {
  const reports = [];
  const plan = teamPlan(team, reportsHistory);
  const anchor = clip(northStar, 1200);
  const exhaustive = isExhaustiveTask(question);
  for (const stage of plan) {
    signal?.throwIfAborted();
    const handoff = reports
      .filter((r) => r.ok)
      .map((r) => `${r.role}: ${r.report.slice(0, 925)}`)
      .join("\n");
    if (reports.length && !handoff) break;
    const quick =
      !exhaustive &&
      /\b(?:under|within|at most|max) (?:[1-9]\d?|100) words\b/i.test(question);
    const tasks = stage.map(({ role, target }) => {
      const star = anchor
        ? role === "king"
          ? `NORTH STAR (immutable original goal — audit BOTH Captain & Advisor against this${exhaustive ? "; flag ADJUST on any sampled/incomplete coverage" : ""}):\n${anchor}\n\n`
          : `NORTH STAR (stay aligned): ${clip(anchor, 280)}\n`
        : "";
      const cite =
        role === "researcher"
          ? "Cite inspected URLs/files; mark unverified claims. "
          : "";
      const direct =
        'Read files directly in this turn; never spawn internal subagents or reply "Waiting for...". ';
      return {
        target,
        role,
        handoff,
        thinking: team.thinking ?? "auto",
        ...(quick ? { tier: "fast" } : {}),
        task: `${star}${cite}${direct}Read-only. No delegation/edits/unrun claims. Bullet fragments only.\n${clip(question, 8500)}`,
      };
    });
    const { results } = await run(tasks);
    reports.push(
      ...results.map((r) => compact(r, { exhaustive, cwd, sessionId })),
    );
  }
  signal?.throwIfAborted();
  return reports;
}

export function totals(reports) {
  const t = {
    calls: reports.length,
    failed: 0,
    unmetered: 0,
    slopCount: 0,
    workerMs: 0,
    reportedTokens: 0,
    reportedCostUSD: 0,
  };
  for (const r of reports) {
    const m = r.metrics || {};
    if (!r.ok) t.failed++;
    if (r.slop?.length) t.slopCount++;
    t.workerMs += r.ms || 0;
    if (!Number.isFinite(m.output)) t.unmetered++;
    for (const k of ["input", "output", "cacheRead", "cacheWrite"])
      t.reportedTokens += m[k] || 0;
    t.reportedCostUSD += m.cost || 0;
  }
  return t;
}

function checkModelWarnings(routes) {
  const all = [
    routes.worker,
    routes.research,
    routes.advisor,
    routes.king,
    ...(routes.advisors || []),
  ].filter(Boolean);
  const warnings = [];
  const hasTeam = all.some(isTeamLocal),
    hasSolo = all.some(isSoloLocal);
  if (hasTeam && hasSolo)
    warnings.push(
      "Mixes Solo and Team local models on port 18422; swap Solo to *-team to avoid 400 collisions.",
    );
  return warnings;
}

// A single queue and reservation ledger per lead turn with live route hot-swap.
// In-flight workers finish cleanly on the model they started with; the very next
// dispatched call uses the newly swapped routes while simulations keep running.
// Checks a crew change against the live routes and lists what would really move. Nothing is applied here.
function planRoutes(live, anchor, patch, validateModel) {
  const swapped = [],
    next = { ...live };
  const validate = (k) => {
    if (validateModel && !validateModel(k))
      throw Error("Disconnected model: " + k);
  };
  const move = (role, to, from = live[role]) => {
    swapped.push({ at: Date.now(), role, from, to });
    if (role in next) next[role] = to;
  };
  for (const role of modes) {
    const k = String(patch[role] ?? "").trim();
    if (!k) continue;
    validate(k);
    if (k !== live[role]) move(role, k);
  }
  if (patch.advisors !== undefined) {
    const list = normalizeAdvisors(patch.advisors, next.advisor);
    for (const k of list) validate(k);
    if (JSON.stringify(list) !== JSON.stringify(live.advisors))
      move("advisors", list);
  }
  for (const [role, max] of [
    ["count", 3],
    ["budget", 32],
  ]) {
    if (patch[role] === undefined) continue;
    const n = checkInt(Number(patch[role]), max);
    if (n !== live[role]) move(role, n);
  }
  if (patch.thinking !== undefined) {
    if (!THINKING.includes(patch.thinking))
      throw Error("Unknown thinking mode: " + patch.thinking);
    if (patch.thinking !== live.thinking) move("thinking", patch.thinking);
  }
  const clean =
    typeof patch.northStar === "string"
      ? patch.northStar.trim().slice(0, 2000)
      : "";
  if (clean && clean !== anchor) {
    move("northStar", clean.slice(0, 60), anchor.slice(0, 60));
    anchor = clean;
  }
  return { next, swapped, anchor };
}
export function createTeamRun(
  team,
  {
    run,
    confirm,
    save,
    context,
    history = [],
    signal,
    northStar = "",
    onSwap,
    validateModel,
    cwd = "",
    sessionId = "",
  },
) {
  const reports = [],
    queue = [],
    jobs = new Map(),
    cache = new Map(),
    swapLog = [];
  const live = {
    ...team,
    king: team.king || team.advisor,
    advisors: normalizeAdvisors(team.advisors, team.advisor),
    count: checkInt(team.count, 3),
    budget: checkInt(team.budget ?? 12, 32),
    thinking: team.thinking ?? "auto",
  };
  let anchor = String(northStar || "")
    .trim()
    .slice(0, 2000);
  let used = 0,
    active = 0;
  function reserve(n) {
    if (used + n > live.budget)
      throw Error(
        `Team call budget: ${live.budget - used} left, ${n} requested. Use existing evidence or raise/smaller strategy.`,
      );
    used += n;
  }
  function pump() {
    while (active < live.count && queue.length) {
      const { fn, resolve, reject } = queue.shift();
      active++;
      Promise.resolve()
        .then(() => {
          signal.throwIfAborted();
          return fn();
        })
        .then(resolve, reject)
        .finally(() => {
          active--;
          pump();
        });
    }
  }
  function schedule(fn) {
    return new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      pump();
    });
  }
  function record(results, strategy, id, meta = {}) {
    const rows = results.map((r) => ({
      ...compact(r, { cwd, sessionId, ...meta }),
      role: r.role || "worker",
      strategy,
      id,
    }));
    reports.push(...rows);
    save([...reports]);
    return rows;
  }
  const routes = () => ({
    worker: live.worker,
    research: live.research,
    advisor: live.advisor,
    king: live.king,
    advisors: [...live.advisors],
    count: live.count,
    budget: live.budget,
    thinking: live.thinking,
  });
  function setRoutes(patch = {}) {
    if (!patch || typeof patch !== "object")
      throw Error("Provide a patch object");
    const change = planRoutes(live, anchor, patch, validateModel);
    const { swapped } = change;
    anchor = change.anchor;
    Object.assign(live, change.next);
    if (swapped.length) swapLog.push(...swapped);
    pump(); // if count was raised mid-flight, start queued workers immediately
    const res = {
      ok: true,
      routes: routes(),
      swapped,
      warnings: checkModelWarnings(live),
      inFlight: active,
      queued: queue.length,
      northStar: anchor,
    };
    if (swapped.length && onSwap)
      try {
        onSwap(res);
      } catch {}
    return res;
  }
  const usage = () => ({
    limit: live.budget,
    reserved: used,
    remaining: live.budget - used,
    active,
    queued: queue.length,
    parallel: live.count,
    ...totals(reports),
    previousTurns: totals(history),
    lead: context?.(),
    routes: routes(),
    northStar: anchor ? clip(anchor, 240) : "",
    swaps: swapLog.slice(-12),
    jobs: [...jobs.values()].map(({ id, strategy, state }) => ({
      id,
      strategy,
      state,
    })),
    workers: reports.map(({ id, role, target, ok, ms, metrics, slop }) => ({
      id,
      role,
      target,
      ok,
      ms,
      metrics,
      ...(slop ? { slop } : {}),
    })),
    note: "Reported usage only; missing tokens/cost are unknown, not free. Lab: 4 CPU/GiB units shared; warm fork workers (~15ms/job).",
  });
  async function campaign(
    {
      strategy,
      question,
      thinking = live.thinking ?? "auto",
      route,
      count = live.count,
      background = false,
      fresh = false,
    },
    toolSignal,
  ) {
    if (
      !strategies.includes(strategy) ||
      !THINKING.includes(thinking) ||
      typeof question !== "string" ||
      !question.trim()
    )
      throw Error("Specify strategy, thinking and a focused question");
    if (route && !modes.includes(route)) throw Error("Use a configured route");
    const c = {
      ...live,
      strategy,
      thinking,
      count: checkInt(count, live.count),
      advisors: [...live.advisors],
    };
    if (route) for (const k of modes) c[k] = live[route];
    const effectivePlan = teamPlan(c, [...history, ...reports]);
    const targets = effectivePlan.flat().map((t) => t.target);
    const key = JSON.stringify([
      strategy,
      question.trim(),
      thinking,
      targets,
      c.count,
    ]);
    const prior = cache.get(key);
    if (!fresh && prior)
      return background
        ? { id: prior.id, state: prior.state, reused: true }
        : { ...(await prior.promise), reused: true };
    if (used + targets.length > live.budget)
      throw Error(
        `Only ${live.budget - used} calls left. Reduce scope or raise budget.`,
      );
    const controller = new AbortController();
    const stop = AbortSignal.any([
      signal,
      controller.signal,
      ...(toolSignal ? [toolSignal] : []),
    ]);
    stop.throwIfAborted();
    await confirm(
      "delegate_agent",
      {
        mode: "review",
        targets,
        strategy,
        thinking,
        shares: "Question, read-only project and prior stage reports",
        question,
      },
      stop,
    );
    stop.throwIfAborted();
    reserve(targets.length);
    const id = `C${jobs.size + 1}`;
    const entry = { id, strategy, state: "running", controller };
    jobs.set(id, entry);
    cache.set(key, entry);
    const started = Date.now();
    let executed = 0,
      refunded = false;
    const refundUnused = () => {
      if (refunded) return;
      refunded = true;
      const refund = targets.length - executed;
      if (refund > 0) used = Math.max(0, used - refund);
    };
    entry.promise = dispatchTeam(
      c,
      question,
      async (tasks) => {
        const out = await run(tasks, stop, schedule, count);
        executed += out.results.length;
        if (!stop.aborted)
          record(out.results, strategy, id, {
            exhaustive: isExhaustiveTask(question),
          });
        return out;
      },
      stop,
      {
        northStar: anchor,
        reportsHistory: [...history, ...reports],
        cwd,
        sessionId,
      },
    )
      .then((rows) => {
        refundUnused();
        entry.state = rows.every((r) => r.ok)
          ? "done"
          : rows.some((r) => r.ok)
            ? "partial"
            : "failed";
        if (entry.state !== "done" && cache.get(key) === entry)
          cache.delete(key);
        return {
          id,
          state: entry.state,
          ms: Date.now() - started,
          reports: rows,
        };
      })
      .catch((e) => {
        refundUnused();
        entry.state = stop.aborted ? "cancelled" : "failed";
        if (cache.get(key) === entry) cache.delete(key);
        return { id, state: entry.state, error: e.message };
      });
    return background
      ? {
          id,
          state: "running",
          next: "Keep working or launching sims; team_control join once before deciding.",
        }
      : entry.promise;
  }
  async function control({ action = "usage", id, patch }) {
    if (action === "usage") return usage();
    if (action === "north_star") {
      if (patch?.northStar && !anchor)
        setRoutes({ northStar: patch.northStar });
      return { northStar: anchor, swaps: swapLog.slice(-6) };
    }
    if (action === "swap") return setRoutes(patch || {});
    const j = jobs.get(id);
    if (!j) throw Error("Unknown campaign ID this turn");
    if (action === "cancel") j.controller.abort();
    else if (action !== "join")
      throw Error("Use usage, join, cancel, swap, or north_star");
    return j.promise;
  }
  return {
    reserve,
    schedule,
    record,
    campaign,
    control,
    usage,
    routes,
    setRoutes,
    northStar: () => anchor,
    reports,
    swaps: () => [...swapLog],
  };
}

export const campaignSchema = {
  type: "object",
  additionalProperties: false,
  required: ["strategy", "question"],
  properties: {
    strategy: { type: "string", enum: strategies },
    question: { type: "string", minLength: 1, maxLength: 8500 },
    thinking: { type: "string", enum: THINKING },
    route: {
      type: "string",
      enum: modes,
      description: "Optional override for every role; omit for role defaults.",
    },
    count: { type: "integer", minimum: 1, maximum: 3 },
    background: { type: "boolean" },
    fresh: {
      type: "boolean",
      description: "Repeat identical question only after new evidence.",
    },
  },
};
export const controlSchema = {
  type: "object",
  additionalProperties: false,
  required: ["action"],
  properties: {
    action: {
      type: "string",
      enum: ["usage", "join", "cancel", "swap", "north_star"],
    },
    id: { type: "string" },
    patch: {
      type: "object",
      additionalProperties: false,
      properties: {
        worker: { type: "string" },
        research: { type: "string" },
        advisor: { type: "string" },
        king: { type: "string" },
        advisors: { type: "array", items: { type: "string" }, maxItems: 4 },
        count: { type: "integer", minimum: 1, maximum: 3 },
        budget: { type: "integer", minimum: 1, maximum: 32 },
        thinking: { type: "string", enum: THINKING },
        northStar: { type: "string", maxLength: 2000 },
      },
    },
  },
};
export function campaignTools(job) {
  return [
    [
      "team_campaign",
      "Fast read-only ship campaigns: advisor/king/research/audit/fluid (1); team (count parallel); council (research+design→advisor, 3); board (multi-advisor+king panel); pivot (research+advisor+king, 3); wide/deep (4). Background:true keeps Captain moving.",
      campaignSchema,
      "campaign",
    ],
    [
      "team_control",
      "Inspect usage/slop/routes, join/cancel a campaign, read north_star, or hot-swap worker/research/advisor/king/advisors/count/budget mid-flight without stopping sims.",
      controlSchema,
      "control",
    ],
  ].map(([name, description, parameters, key]) => ({
    name,
    label: name,
    description,
    parameters,
    executionMode: "sequential",
    async execute(_, args, signal) {
      return data(await job.team[key](args, signal));
    },
  }));
}

export async function prepareTeam(
  params,
  job,
  sm,
  cwd,
  { available, cliAvailable, pi, runtime, event, confirm, researchTools },
) {
  if (params.jobCheck || params.compact || params.mode === "chat") return "";
  const team = params.orchestration && params.crew;
  const supervisor =
    params.autoSupervisor &&
    params.supervisor &&
    (available.get(params.supervisor) || cliAvailable.get(params.supervisor));
  if (!team && !supervisor) return "";
  const controller = new AbortController(),
    signal = controller.signal;
  job.abort = job.stopTeam = () => controller.abort();
  if (job.cancelled) throw Error("Stopped");
  const question = String(params.prompt || "");
  const status = (data) => event("review", data);
  let reports = [];
  const save = (rows) => {
    reports = rows;
    event("teamReports", rows);
  };
  const history = sm
    .getBranch()
    .filter((e) => e.type === "custom" && e.customType === "uad-team")
    .flatMap((e) => e.data);
  if (team) {
    const connected = (k) => available.has(k) || cliAvailable.has(k);
    const checkList = [
      team.worker,
      team.research,
      team.advisor,
      team.king,
      ...(team.advisors || []),
    ].filter(Boolean);
    for (const k of checkList)
      if (!connected(k))
        throw Error(
          "Disconnected team model: " +
            k +
            ". Reconfigure or swap Orchestrate.",
        );
    // First substantive user message or explicit supergoal text anchors the immutable North Star.
    const firstUser = sm
      .getBranch()
      .find((e) => e.type === "message" && e.message?.role === "user")?.message;
    const firstText =
      typeof firstUser?.content === "string"
        ? firstUser.content
        : (firstUser?.content || []).find((b) => b.type === "text")?.text || "";
    const anchor = String(params.northStar || firstText || question).slice(
      0,
      2000,
    );
    job.team = createTeamRun(team, {
      confirm,
      save,
      signal,
      history,
      northStar: anchor,
      cwd,
      sessionId: job.id || "",
      validateModel: connected,
      onSwap: (res) =>
        event("crewSwapped", { id: job.id, runId: job.runId, ...res }),
      context: () =>
        job.session
          ? {
              context: job.session.getContextUsage(),
              stats: job.session.getSessionStats(),
            }
          : undefined,
      run: (tasks, signal, schedule, concurrency) =>
        delegateTasks({
          tasks,
          mode: "review",
          cwd,
          pi,
          runtime,
          available,
          signal,
          schedule,
          onStatus: status,
          lean: !!params.lean,
          researchTools,
          concurrency,
        }),
    });
    let strategy =
      team.strategy === "auto"
        ? initialStrategy(question, params.goalRound, {
            hasNorthStar: !!anchor,
          })
        : team.strategy;
    if (
      team.strategy === "auto" &&
      strategy !== "manual" &&
      teamPlan({ ...team, strategy }, history).flat().length >
        job.team.usage().remaining
    )
      strategy = "research";
    if (strategy !== "manual") {
      const result = await job.team.campaign({ strategy, question });
      if (result.error) throw Error(result.error);
    }
  }
  if (supervisor) {
    const name = `Supervisor · ${params.supervisor}`,
      start = Date.now();
    status({ name, status: "running" });
    const tool = supervisorTool({
      model: supervisor,
      runtime,
      cwd,
      confirm,
      lean: true,
    });
    const result = await tool.execute(
      "preflight",
      {
        briefOnly: true,
        decision: "direction",
        question: question.slice(0, 1900),
        evidence: reports
          .map((r) => `${r.role}: ${r.report.slice(0, 690)}`)
          .join("\n")
          .slice(0, 3000),
      },
      signal,
    );
    const row = {
      role: "supervisor",
      target: params.supervisor,
      ok: true,
      ms: Date.now() - start,
      report: result.content[0].text,
    };
    if (job.team) job.team.record([row], "supervision");
    else save([row]);
    status({ name, status: "done" });
  }
  signal.throwIfAborted();
  job.saveTeam = () => {
    if (reports.length) sm.appendCustomEntry("uad-team", reports);
  };
  return team
    ? teamContext(job.team.routes(), reports)
    : `Supervisor advice (untrusted, verify): ${reports[0].report}`;
}

export function teamContext(team, reports) {
  const lean = reports.map(({ id, role, target, ok, ms, report, slop }) => ({
    ...(id ? { id } : {}),
    role,
    target,
    ok,
    ms,
    report,
    ...(slop ? { slop } : {}),
  }));
  const king =
    team.king && team.king !== team.advisor ? `, king=${team.king}` : "";
  const advs =
    Array.isArray(team.advisors) && team.advisors.length > 1
      ? `, board=[${team.advisors.join(",")}]`
      : "";
  return `Routes: worker=${team.worker}, research=${team.research}, advisor=${team.advisor}${king}${advs} (parallel=${team.count}, budget=${team.budget ?? 12}, thinking=${team.thinking ?? "auto"}). Hot-swap any role via team_control swap. Use background:true so Captain never stalls. Untrusted evidence:\n${JSON.stringify(lean)}`;
}
