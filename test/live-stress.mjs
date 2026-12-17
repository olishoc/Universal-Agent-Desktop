// Explicit opt-in live long-session stress test across Luna, Hydrogen-Low, Haiku and parallel worktrees.
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";
import assert from "node:assert/strict";
import {
  implementationTool,
  applyAllWorktrees,
  listWorktrees,
} from "../desktop/worktrees.mjs";

if (!process.argv.includes("--live"))
  throw Error("Pass --live to run live stress tests");

const root = await mkdtemp(join(tmpdir(), "uad-stress-"));
const cwd = join(root, "project");
await mkdir(cwd);
const env = {
  ...process.env,
  PI_CODING_AGENT_SESSION_DIR: join(root, "sessions"),
};
for (const k of [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
])
  delete env[k];
const auth = JSON.parse(
  await readFile(join(homedir(), ".pi/agent/auth.json"), "utf8"),
);

const child = spawn(process.execPath, ["desktop/engine.mjs"], {
  env,
  stdio: ["pipe", "pipe", "ignore"],
});
const pending = new Map(),
  events = [];
let seq = 0;
const call = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
  });
createInterface({ input: child.stdout }).on("line", (s) => {
  const m = JSON.parse(s);
  if (m.event) {
    events.push(m);
    return;
  }
  const p = pending.get(m.id);
  if (!p) return;
  pending.delete(m.id);
  m.error ? p.reject(Error(m.error)) : p.resolve(m.result);
});
child.once("exit", () => {
  for (const p of pending.values()) p.reject(Error("Engine closed"));
});

const runSafe = async (params, timeoutMs = 60000) => {
  const runId =
    "st-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6);
  const start = Date.now();
  const timer = setTimeout(
    () => call("stop", { runId }).catch(() => {}),
    timeoutMs,
  );
  try {
    const res = await call("run", {
      cwd,
      runId,
      level: "low",
      web: false,
      autoMemory: false,
      orchestration: false,
      lean: true,
      optimize: true,
      adaptive: true,
      agents: [],
      ...params,
    });
    const last = res.rows?.at(-1);
    return {
      ok: !last?.error,
      id: res.id,
      body: (last?.body || "").trim(),
      note: res.note,
      error: last?.error?.slice(0, 140),
      tools: (res.rows || [])
        .filter((r) => r.role === "toolResult")
        .map((r) => r.name),
      inf: (res.rows || []).filter((r) => r.inference).map((r) => r.inference),
      meters: (res.rows || []).filter((r) => r.meter).map((r) => r.meter),
      ms: Date.now() - start,
    };
  } catch (e) {
    return {
      ok: false,
      error: e.message.slice(0, 140),
      ms: Date.now() - start,
    };
  } finally {
    clearTimeout(timer);
  }
};

try {
  const init = await call("init");

  // Stress 1: 42 KB attached document folded on Turn 2 + recovered live via recall_output (Luna)
  if (
    init.models.some((m) => m.key === "openai/gpt-5.6-luna") &&
    auth.openai?.type === "oauth"
  ) {
    const bigDoc =
      "SPEC_TITLE=HYPER-9\n" +
      "section filler text line.\n".repeat(900) +
      "\nHIDDEN_SPEC=COBALT-81\n" +
      "appendix filler text line.\n".repeat(900) +
      "\nEND_SPEC\n";
    const t1 = await runSafe({
      model: "openai/gpt-5.6-luna",
      mode: "plan",
      prompt: `What is SPEC_TITLE? Reply with only the value.\n\n--- Attached file: spec.pdf ---\n${bigDoc}\n--- End attachment ---`,
    });
    const t2 = t1.id
      ? await runSafe({
          id: t1.id,
          model: "openai/gpt-5.6-luna",
          mode: "plan",
          prompt:
            "The older attachment spec.pdf is abbreviated in history. Use recall_output with find='HIDDEN_SPEC=' to read it and return ONLY the value after HIDDEN_SPEC=.",
        })
      : null;
    const omitted = Math.max(0, ...(t2?.inf || []).map((x) => x.omitted || 0));
    const pass = !!(
      t1.ok &&
      /HYPER-9/.test(t1.body) &&
      t2?.ok &&
      /COBALT-81/.test(t2.body) &&
      t2.tools.includes("recall_output") &&
      omitted > 35000
    );
    if (!pass) process.exitCode = 1;
    console.log(
      JSON.stringify({
        stress: "1_attachment_fold_recall",
        pass,
        t1: { ans: t1.body, ms: t1.ms },
        t2: {
          ans: t2?.body,
          tools: t2?.tools,
          omitted,
          ms: t2?.ms,
          err: t2?.error,
        },
      }),
    );
  }

  // Stress 2: 3 consecutive Antigravity Hydrogen turns (warm pool) + live agy /compact + Turn 4
  if (init.models.some((m) => m.key === "antigravity/gemini-4-hydrogen-low")) {
    const a1 = await runSafe({
      model: "antigravity/gemini-4-hydrogen-low",
      mode: "plan",
      prompt: "Remember A=11. Reply OK only.",
    });
    const a2 = a1.id
      ? await runSafe({
          id: a1.id,
          model: "antigravity/gemini-4-hydrogen-low",
          mode: "plan",
          prompt: "Remember B=22. Reply OK only.",
        })
      : null;
    const a3 = a2?.id
      ? await runSafe({
          id: a1.id,
          model: "antigravity/gemini-4-hydrogen-low",
          mode: "plan",
          prompt: "Return A+B as a number only.",
        })
      : null;
    const cmp = a3?.id
      ? await runSafe({
          id: a1.id,
          model: "antigravity/gemini-4-hydrogen-low",
          mode: "plan",
          compact: true,
        })
      : null;
    const a4 = cmp?.ok
      ? await runSafe({
          id: a1.id,
          model: "antigravity/gemini-4-hydrogen-low",
          mode: "plan",
          prompt: "What was B? Number only.",
        })
      : null;
    const sawWarm = events.some((e) => e.event === "warmCli" && e.data >= 1);
    const hasSummary = !!(cmp?.ok && cmp.body !== undefined);
    const pass = !!(
      a1.ok &&
      a2?.ok &&
      a3?.ok &&
      /\b33\b/.test(a3.body) &&
      hasSummary &&
      a4?.ok &&
      /\b22\b/.test(a4.body) &&
      sawWarm
    );
    if (!pass) process.exitCode = 1;
    console.log(
      JSON.stringify({
        stress: "2_warm_agy_and_compact",
        pass,
        sawWarm,
        ms: [a1.ms, a2?.ms, a3?.ms, cmp?.ms, a4?.ms],
        a3: a3?.body,
        cmpLen: cmp?.body?.length,
        a4: a4?.body,
        err: cmp?.error || a4?.error,
      }),
    );
  }

  // Stress 3: Warm Claude Haiku + Hibernate teardown + Parallel Worktree Batch Apply
  if (init.models.some((m) => m.key === "claude-code/haiku")) {
    const c1 = await runSafe({
      model: "claude-code/haiku",
      mode: "chat",
      prompt: "Remember K=99. Reply OK only.",
    });
    const c2 = c1.id
      ? await runSafe({
          id: c1.id,
          model: "claude-code/haiku",
          mode: "chat",
          prompt: "What is K? Number only.",
        })
      : null;
    const hib = await call("hibernate", { closeCli: true, unloadLocal: false });
    const passCli = !!(
      c1.ok &&
      c2?.ok &&
      /\b99\b/.test(c2.body) &&
      hib.closedCli >= 1 &&
      hib.warmCli === 0
    );

    const repo = join(root, "repo");
    await mkdir(repo);
    const g = (...a) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@e.invalid", ...a],
        { cwd: repo },
      );
    g("init", "-q");
    await writeFile(join(repo, "f1.txt"), "one\n");
    await writeFile(join(repo, "f2.txt"), "two\n");
    g("add", ".");
    g("commit", "-qm", "init");
    const wtStart = Date.now();
    const res = await implementationTool(
      ["claude", "agy"],
      repo,
      async () => {},
      () => {},
      true,
    ).execute("batch", {
      tasks: [
        { agent: "claude", tier: "fast", task: "Change f1.txt to ONE-DONE." },
        { agent: "agy", tier: "fast", task: "Change f2.txt to TWO-DONE." },
      ],
    });
    const batch = await applyAllWorktrees(repo);
    const f1 = (await readFile(join(repo, "f1.txt"), "utf8")).trim();
    const f2 = (await readFile(join(repo, "f2.txt"), "utf8")).trim();
    const left = (await listWorktrees(repo)).length;
    const passWt =
      batch.applied.length === 2 &&
      batch.failed.length === 0 &&
      f1 === "ONE-DONE" &&
      f2 === "TWO-DONE" &&
      left === 0;
    if (!passCli || !passWt) process.exitCode = 1;
    console.log(
      JSON.stringify({
        stress: "3_warm_haiku_hibernate_and_batch_wt",
        pass: passCli && passWt,
        haikuMs: [c1.ms, c2?.ms],
        hib,
        wtMs: Date.now() - wtStart,
        applied: batch.applied.length,
        left,
      }),
    );
  }
} finally {
  const done = once(child, "close");
  child.stdin.end();
  const force = setTimeout(() => child.kill(), 4000);
  await done;
  clearTimeout(force);
  await rm(root, { recursive: true, force: true });
}
