// Comprehensive live E2E diagnostic across real AI chats:
// 1. locate_symbol & project_map shortcuts (Luna + local Gufo)
// 2. youtube_read search + metadata/transcript (Luna)
// 3. Image vision with real rendered PNG (Haiku + Luna)
// 4. Multi-turn compressed long-context accuracy (Luna recovering folded PDF + folded log)
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { createRequire } from "node:module";

if (!process.argv.includes("--live"))
  throw Error("Pass --live to run live E2E tests");
const require = createRequire(import.meta.url);
const sharp = require("sharp");

const root = await mkdtemp(join(tmpdir(), "uad-e2e-"));
const cwd = join(root, "project");
await mkdir(join(cwd, "src"), { recursive: true });
await writeFile(
  join(cwd, "src", "physics.mjs"),
  `export function computeFlux(area, field) {\n  const scaled = area * field;\n  return scaled * 3.14;\n}\n`,
);
await writeFile(
  join(cwd, "src", "runner.mjs"),
  `import { computeFlux } from "./physics.mjs";\nexport function runAll() {\n  return computeFlux(4, 5);\n}\n`,
);
await writeFile(
  join(cwd, "big.log"),
  "RUN START\n" +
    "noise line.\n".repeat(750) +
    "\nKEY=PHOTON-55\n" +
    "tail noise.\n".repeat(750) +
    "\nPASS 12/12\n",
);

// Render a crisp PNG with bold text "NOVA 74" on a red circle for real vision testing
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160">
  <rect width="320" height="160" fill="#ffffff"/>
  <circle cx="65" cy="80" r="42" fill="#e02424"/>
  <text x="125" y="95" font-family="DejaVu Sans, Arial, sans-serif" font-size="42" font-weight="bold" fill="#111111">NOVA 74</text>
</svg>`;
const pngBuf = await sharp(Buffer.from(svg)).png().toBuffer();
const pngB64 = pngBuf.toString("base64");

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
    "e2e-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6);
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
      web: true,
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
      error: last?.error?.slice(0, 160),
      tools: (res.rows || [])
        .filter((r) => r.role === "toolResult")
        .map((r) => r.name),
      inf: (res.rows || []).filter((r) => r.inference).map((r) => r.inference),
      ms: Date.now() - start,
    };
  } catch (e) {
    return {
      ok: false,
      error: e.message.slice(0, 160),
      ms: Date.now() - start,
    };
  } finally {
    clearTimeout(timer);
  }
};

try {
  const init = await call("init");
  const has = (k) =>
    init.models.some((m) => m.key === k) &&
    (!k.startsWith("openai/") || auth.openai?.type === "oauth") &&
    (!k.startsWith("swift/") ||
      cfg.providers?.swift?.baseUrl === "http://127.0.0.1:18418/v1");

  // 1. Code shortcut (locate_symbol) on Luna + local Gufo
  for (const model of ["openai/gpt-5.6-luna", "swift/qwen4-gufo"]) {
    if (!has(model)) continue;
    const r = await runSafe(
      {
        model,
        mode: "plan",
        prompt:
          "Use locate_symbol with includeBody=true and callers=true to find computeFlux. Return ONLY: <multiplier> <callerFile>:<callerLine>.",
      },
      model.startsWith("swift/") ? 90000 : 45000,
    );
    const pass =
      r.ok &&
      r.tools.includes("locate_symbol") &&
      /3\.14/.test(r.body) &&
      /runner\.mjs:3/.test(r.body);
    if (!pass) process.exitCode = 1;
    console.log(
      JSON.stringify({
        test: "1_locate_symbol",
        model,
        pass,
        ans: r.body,
        tools: r.tools,
        ms: r.ms,
        err: r.error,
      }),
    );
  }

  // 2. YouTube search + video info live on Luna
  if (has("openai/gpt-5.6-luna")) {
    const r = await runSafe(
      {
        model: "openai/gpt-5.6-luna",
        mode: "plan",
        prompt:
          "Use youtube_read with url='https://www.youtube.com/watch?v=jNQXAC9IVRw' and transcript=false. Reply with ONLY: <title> | <channel>.",
      },
      60000,
    );
    const pass =
      r.ok &&
      r.tools.includes("youtube_read") &&
      /Me at the zoo/i.test(r.body) &&
      /jawed/i.test(r.body);
    if (!pass) process.exitCode = 1;
    console.log(
      JSON.stringify({
        test: "2_youtube_read",
        pass,
        ans: r.body,
        tools: r.tools,
        ms: r.ms,
        err: r.error,
      }),
    );
  }

  // 3. Real PNG image vision on Haiku + Luna
  for (const model of ["claude-code/haiku", "openai/gpt-5.6-luna"]) {
    if (!has(model)) continue;
    const r = await runSafe({
      model,
      mode: "chat",
      images: [{ type: "image", mimeType: "image/png", data: pngB64 }],
      prompt:
        "What color is the circle and what text is written in the image? Reply briefly.",
    });
    const pass = r.ok && /red/i.test(r.body) && /NOVA\s*74/i.test(r.body);
    if (!pass) process.exitCode = 1;
    console.log(
      JSON.stringify({
        test: "3_image_vision",
        model,
        pass,
        ans: r.body,
        ms: r.ms,
        err: r.error,
      }),
    );
  }

  // 4. Multi-turn compressed long-context accuracy on Luna (folded PDF + folded bash log + recall_output)
  if (has("openai/gpt-5.6-luna")) {
    const doc =
      "DOC_ID=QUASAR-3\n" +
      "spec paragraph line.\n".repeat(900) +
      "\nSECRET_DOC=ORION-91\n" +
      "more spec text.\n".repeat(900);
    const t1 = await runSafe({
      model: "openai/gpt-5.6-luna",
      mode: "code",
      ask: false,
      prompt: `Acknowledge DOC_ID only.\n\n--- Attached file: manual.pdf ---\n${doc}\n--- End attachment ---`,
    });
    const t2 = t1.id
      ? await runSafe({
          id: t1.id,
          model: "openai/gpt-5.6-luna",
          mode: "code",
          ask: false,
          prompt: "Run bash `cat big.log` and report whether tests passed.",
        })
      : null;
    const t3 = t2?.id
      ? await runSafe({
          id: t1.id,
          model: "openai/gpt-5.6-luna",
          mode: "code",
          ask: false,
          prompt:
            "Use recall_output to recover SECRET_DOC from the folded manual.pdf attachment AND KEY from the folded big.log output. Reply ONLY: <SECRET_DOC> <KEY>.",
        })
      : null;
    const omitted = Math.max(0, ...(t3?.inf || []).map((x) => x.omitted || 0));
    const pass = !!(
      t1.ok &&
      t2?.ok &&
      t3?.ok &&
      /ORION-91/.test(t3.body) &&
      /PHOTON-55/.test(t3.body) &&
      t3.tools.includes("recall_output") &&
      omitted > 45000
    );
    if (!pass) process.exitCode = 1;
    console.log(
      JSON.stringify({
        test: "4_multiturn_compressed_accuracy",
        pass,
        ans: t3?.body,
        omitted,
        tools: t3?.tools,
        ms: [t1.ms, t2?.ms, t3?.ms],
        err: t3?.error,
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
