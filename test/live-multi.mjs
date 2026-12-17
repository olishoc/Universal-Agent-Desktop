// Explicit opt-in multi-method live diagnostic across Haiku, Hydrogen, Luna and local Gufo.
// Uses minimal synthetic tasks and lean mode to keep token usage tiny.
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";

if (!process.argv.includes("--live"))
  throw Error("Pass --live to run live model diagnostics");

const root = await mkdtemp(join(tmpdir(), "uad-multi-"));
const cwd = join(root, "project");
await mkdir(cwd);
await writeFile(join(cwd, "data.txt"), "A=19\nB=7\nCODE=ORBIT-9\n");
await writeFile(
  join(cwd, "noise.log"),
  "HEADER-START\n" +
    "pad ".repeat(1100) +
    "\nFAIL: checksum 4419\n" +
    "mid ".repeat(1100) +
    "\nKEY=ZEBRA-77\n" +
    "end ".repeat(1100) +
    "\nFOOTER-END\n",
);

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
const cfg = JSON.parse(
  await readFile(join(homedir(), ".pi/agent/models.json"), "utf8"),
);

const child = spawn(process.execPath, ["desktop/engine.mjs"], {
  env,
  stdio: ["pipe", "pipe", "ignore"],
});
const pending = new Map();
let seq = 0;
const call = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
  });
createInterface({ input: child.stdout }).on("line", (s) => {
  const m = JSON.parse(s);
  if (m.event) return;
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
    "m-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6);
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
      autoMemory: true,
      orchestration: false,
      lean: true,
      optimize: true,
      adaptive: true,
      agents: [],
      ...params,
    });
    const last = res.rows.at(-1);
    const meters = res.rows.filter((r) => r.meter).map((r) => r.meter);
    const inf = res.rows.filter((r) => r.inference).map((r) => r.inference);
    const tools = res.rows
      .filter((r) => r.role === "toolResult")
      .map((r) => r.name);
    return {
      ok: !last?.error,
      id: res.id,
      body: (last?.body || "").trim(),
      error: last?.error?.slice(0, 140),
      tools,
      meters,
      inf,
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
  const canUse = (key) =>
    init.models.some((m) => m.key === key) &&
    (!key.startsWith("openai/") || auth.openai?.type === "oauth") &&
    (!key.startsWith("swift/") ||
      cfg.providers?.swift?.baseUrl === "http://127.0.0.1:18418/v1");

  const targets = [
    "claude-code/haiku",
    "antigravity/gemini-4-hydrogen-low",
    "openai/gpt-5.6-luna",
    "swift/qwen4-gufo",
  ];

  // Method A: 2-turn same-session cache stability & follow-up across all 4 models
  for (const model of targets) {
    if (!canUse(model)) {
      console.log(
        JSON.stringify({ method: "A_multiturn", model, skipped: true }),
      );
      continue;
    }
    const t1 = await runSafe(
      {
        model,
        mode: "plan",
        prompt: "Read data.txt once. Return only A+B as a number.",
      },
      model.startsWith("swift/") ? 90000 : 50000,
    );
    let t2 = null;
    if (t1.ok && t1.id) {
      t2 = await runSafe(
        {
          id: t1.id,
          model,
          mode: "plan",
          prompt:
            "What was CODE in data.txt? Reply with only the code, without reading the file again.",
        },
        model.startsWith("swift/") ? 90000 : 50000,
      );
    }
    const pass =
      t1.ok && /\b26\b/.test(t1.body) && t2?.ok && /ORBIT-9/.test(t2.body);
    if (!pass) process.exitCode = 1;
    console.log(
      JSON.stringify({
        method: "A_multiturn",
        model,
        pass,
        t1: {
          ans: t1.body,
          tools: t1.tools,
          meters: t1.meters,
          ms: t1.ms,
          err: t1.error,
        },
        t2: t2
          ? {
              ans: t2.body,
              tools: t2.tools,
              meters: t2.meters,
              ms: t2.ms,
              err: t2.error,
            }
          : null,
      }),
    );
  }

  // Method B: Immediate lean bash compression + recall_output exact find (Pi SDK models)
  for (const model of ["openai/gpt-5.6-luna", "swift/qwen4-gufo"]) {
    if (!canUse(model)) {
      console.log(
        JSON.stringify({ method: "B_recall_output", model, skipped: true }),
      );
      continue;
    }
    const r = await runSafe(
      {
        model,
        mode: "code",
        ask: false,
        prompt:
          "Run bash `cat noise.log`. The middle will be abbreviated; use recall_output with find='KEY=' to recover KEY. Reply with ONLY: <checksum> <KEY>.",
      },
      model.startsWith("swift/") ? 120000 : 60000,
    );
    const recalled = r.tools?.includes("recall_output");
    const omitted = Math.max(0, ...(r.inf || []).map((x) => x.omitted || 0));
    const pass =
      r.ok &&
      /4419/.test(r.body) &&
      /ZEBRA-77/.test(r.body) &&
      recalled &&
      omitted > 5000;
    if (!pass) process.exitCode = 1;
    console.log(
      JSON.stringify({
        method: "B_recall_output",
        model,
        pass,
        ans: r.body,
        tools: r.tools,
        recalled,
        omitted,
        meters: r.meters,
        ms: r.ms,
        err: r.error,
      }),
    );
  }

  // Method C: Cross-model lean handoff (Haiku -> Hydrogen -> Luna)
  if (
    canUse("claude-code/haiku") &&
    canUse("antigravity/gemini-4-hydrogen-low") &&
    canUse("openai/gpt-5.6-luna")
  ) {
    const c1 = await runSafe({
      model: "claude-code/haiku",
      mode: "chat",
      prompt: "Remember token: NOVA-42. Reply OK.",
    });
    const c2 = c1.id
      ? await runSafe({
          id: c1.id,
          model: "antigravity/gemini-4-hydrogen-low",
          mode: "chat",
          prompt: "Also remember token: PULSE-88. Reply OK.",
        })
      : null;
    const c3 = c2?.id
      ? await runSafe({
          id: c2.id,
          model: "openai/gpt-5.6-luna",
          mode: "chat",
          prompt:
            "Reply with only both remembered tokens separated by a space.",
        })
      : null;
    const pass = !!(
      c1.ok &&
      c2?.ok &&
      c3?.ok &&
      /NOVA-42/.test(c3.body) &&
      /PULSE-88/.test(c3.body)
    );
    if (!pass) process.exitCode = 1;
    console.log(
      JSON.stringify({
        method: "C_handoff",
        pass,
        c1: { ans: c1.body, ms: c1.ms, err: c1.error },
        c2: c2 ? { ans: c2.body, ms: c2.ms, err: c2.error } : null,
        c3: c3
          ? { ans: c3.body, ms: c3.ms, meters: c3.meters, err: c3.error }
          : null,
      }),
    );
  }

  // Method D: Hibernate RPC health
  const hib = await call("hibernate", { idleMinutes: 6, unloadLocal: false });
  console.log(
    JSON.stringify({
      method: "D_hibernate_rpc",
      pass: hib.idleMinutes === 6,
      hib,
    }),
  );
} finally {
  const done = once(child, "close");
  child.stdin.end();
  const force = setTimeout(() => child.kill(), 4000);
  await done;
  clearTimeout(force);
  await rm(root, { recursive: true, force: true });
}
