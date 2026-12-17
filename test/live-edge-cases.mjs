// Live edge-case diagnostic suite across small/weak models (Antigravity Hydrogen, Claude Haiku, Local Gufo).
// Tests:
//  1) Antigravity native image vision (no model switch required)
//  2) Built-in web_browse Computer Use on JS-rendered multi-page website
//  3) External simulation (XFoil) + lab Python plotting + HTML->PDF + PyMuPDF verification
//  4) YouTube research (metadata + transcript + search via youtube_read)
//  5) Gmsh 2D FEA mesh + meshio/matplotlib visualization (Claude Haiku)
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  stat,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";
import sharp from "sharp";

const exec = promisify(execFile);
const ROOT = join(process.cwd(), "release", "edge-cases");
const LAB_PY = process.env.HOME + "/.local/share/desktop-lab/bin/python3";

async function makeEngine(sessionDir) {
  const env = { ...process.env, PI_CODING_AGENT_SESSION_DIR: sessionDir };
  for (const k of [
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
  ])
    delete env[k];
  const child = spawn(process.execPath, ["desktop/engine.mjs"], {
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map(),
    events = [];
  let seq = 0,
    stderr = "";
  child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-2000)));
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  createInterface({ input: child.stdout }).on("line", (s) => {
    let m;
    try {
      m = JSON.parse(s);
    } catch {
      return;
    }
    if (m.event) {
      events.push({ t: Date.now(), ...m });
      return;
    }
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    m.error ? p.reject(Error(m.error)) : p.resolve(m.result);
  });
  child.once("exit", () => {
    for (const p of pending.values())
      p.reject(Error("Engine closed: " + stderr.slice(-200)));
  });
  await call("init");
  return {
    call,
    events,
    async close() {
      const done = once(child, "close");
      child.stdin.end();
      const force = setTimeout(() => child.kill(), 4000);
      await done;
      clearTimeout(force);
    },
  };
}

function summarize(res) {
  const rows = res.rows || [];
  const tools = rows
    .filter((r) => r.role === "toolResult")
    .map((r) => ({
      name: r.name,
      failed: !!r.failed,
      err: r.failed
        ? String(r.body || "")
            .replace(/\s+/g, " ")
            .slice(0, 140)
        : undefined,
    }));
  const meters = rows.filter((r) => r.meter).map((r) => r.meter);
  const totals = meters.reduce(
    (a, m) => ({
      input: a.input + (m.input || 0),
      output: a.output + (m.output || 0),
      cacheRead: a.cacheRead + (m.cacheRead || 0),
      cacheWrite: a.cacheWrite + (m.cacheWrite || 0),
    }),
    { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  );
  const effortPath = rows
    .filter((r) => r.inference)
    .map((r) => `${r.inference.level}(${r.inference.reason})`);
  const last = rows.at(-1);
  return {
    ok: !last?.error,
    error: last?.error?.slice(0, 220),
    reply: (last?.body || "").trim(),
    toolCalls: tools.length,
    toolErrors: tools.filter((t) => t.failed).length,
    tools,
    effortPath,
    totals,
  };
}

async function runCase(name, fn) {
  const dir = join(ROOT, name);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const sessDir = await mkdtemp(join(tmpdir(), `uad-edge-${name}-`));
  const eng = await makeEngine(sessDir);
  const start = Date.now();
  try {
    const out = await fn(eng, dir);
    const res = { name, ms: Date.now() - start, ...out };
    console.log(JSON.stringify(res));
    return res;
  } catch (e) {
    const res = {
      name,
      ms: Date.now() - start,
      fatal: e.message.slice(0, 260),
    };
    console.log(JSON.stringify(res));
    return res;
  } finally {
    await eng.close();
    await rm(sessDir, { recursive: true, force: true });
  }
}

// Edge 1: Antigravity native image vision (no model switch required)
const edge1Vision = () =>
  runCase("1_agy_vision", async (eng, cwd) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="660" height="220">
      <rect width="660" height="220" fill="#0f172a"/>
      <rect x="24" y="24" width="160" height="172" rx="14" fill="#14b8a6"/>
      <polygon points="104,52 156,158 52,158" fill="#f97316"/>
      <text x="210" y="96" font-family="DejaVu Sans,sans-serif" font-size="34" font-weight="bold" fill="#f8fafc">CODE: HELIOS-749</text>
      <text x="210" y="152" font-family="DejaVu Sans,sans-serif" font-size="30" fill="#38bdf8">MASS: 241.8g</text>
    </svg>`;
    const pngBuf = await sharp(Buffer.from(svg)).png().toBuffer();
    const imgPath = join(cwd, "vision-card.png");
    await writeFile(imgPath, pngBuf);
    const timer = setTimeout(
      () => eng.call("stop", { runId: "e1" }).catch(() => {}),
      90000,
    );
    try {
      const res = await eng.call("run", {
        cwd,
        runId: "e1",
        mode: "code",
        model: "antigravity/gemini-4-hydrogen-low",
        level: "off",
        ask: false,
        web: false,
        autoMemory: false,
        images: [
          {
            type: "image",
            mimeType: "image/png",
            data: pngBuf.toString("base64"),
          },
        ],
        prompt:
          "Read the attached image and report: (1) the exact CODE string, (2) the exact MASS value, and (3) what geometric shape is inside the teal box on the left. Reply concisely.",
      });
      const s = summarize(res);
      const low = s.reply.toLowerCase();
      return {
        ...s,
        reply: s.reply.slice(0, 300),
        pass:
          s.ok &&
          /helios-749/i.test(s.reply) &&
          /241\.8/.test(s.reply) &&
          /triangle/.test(low),
      };
    } finally {
      clearTimeout(timer);
    }
  });

// Edge 2: Built-in web_browse Computer Use on JS-rendered multi-page website (Local Gufo)
const edge2Browser = () =>
  runCase("2_gufo_computer_use", async (eng, cwd) => {
    const timer = setTimeout(
      () => eng.call("stop", { runId: "e2" }).catch(() => {}),
      150000,
    );
    try {
      const res = await eng.call("run", {
        cwd,
        runId: "e2",
        mode: "code",
        model: "swift/qwen4-gufo",
        level: "low",
        adaptive: true,
        optimize: true,
        ask: false,
        web: true,
        autoMemory: false,
        prompt: `Use the built-in \`web_browse\` tool (do NOT use curl or python):
1. Open \`https://quotes.toscrape.com/js/\` (this site renders quotes via JS).
2. Navigate to page 2 by scrolling down if needed and clicking the "Next" link using its \`[#ref]\`.
3. Capture a screenshot saved to \`page2.jpg\`.
4. Close the browser and report: the exact page-2 URL and the first quote + author shown on page 2.`,
      });
      const s = summarize(res);
      const shotSize =
        (await stat(join(cwd, "page2.jpg")).catch(() => null))?.size || 0;
      const hitPage2 =
        /\/js\/page\/2/i.test(s.reply) || /marilyn monroe/i.test(s.reply);
      return {
        ...s,
        reply: s.reply.slice(0, 350),
        shotSize,
        pass: s.ok && shotSize > 5000 && hitPage2,
      };
    } finally {
      clearTimeout(timer);
    }
  });

// Edge 3: External Simulation (XFoil) + Lab Python Matplotlib + HTML->PDF + PyMuPDF Verification (Local Gufo)
const edge3XfoilPdf = () =>
  runCase("3_gufo_xfoil_pdf", async (eng, cwd) => {
    const timer = setTimeout(
      () => eng.call("stop", { runId: "e3" }).catch(() => {}),
      210000,
    );
    try {
      const res = await eng.call("run", {
        cwd,
        runId: "e3",
        mode: "code",
        model: "swift/qwen4-gufo",
        level: "low",
        adaptive: true,
        optimize: true,
        ask: false,
        web: true,
        autoMemory: false,
        prompt: `Produce an engineering airfoil analysis PDF report using local simulation tools:
1. Call \`lab_inventory\` with \`topic: "xfoil"\` and \`topic: "pdf"\` first so you use exact working commands.
2. Run a real **XFoil** viscous simulation for **NACA 2412** at Re=500000 for alpha=-2 to 10 step 2 deg, saving \`polar.txt\`.
3. Use lab Python (\`${LAB_PY}\`) with \`MPLBACKEND=Agg\` and \`matplotlib\` to parse \`polar.txt\`, compute L/D = CL/CD, and save a crisp 2-panel chart \`polar.png\` (CL vs alpha and L/D vs alpha, annotating max L/D).
4. Write a clean, single-page styled \`report.html\` (<95 lines) with title header, KPI summary cards (Max L/D, Best Alpha, CL at Max L/D), the embedded \`polar.png\`, and a formatted data table of the XFoil polar points.
5. Export \`airfoil-report.pdf\` with \`web_browse(action="pdf", url="report.html", path="airfoil-report.pdf")\`.
6. Render page 1 of \`airfoil-report.pdf\` to \`pdf_page1.png\` using lab Python \`pymupdf\` and print the page count. Report the exact max L/D and corresponding alpha.`,
      });
      const s = summarize(res);
      const polarTxt = await readFile(join(cwd, "polar.txt"), "utf8").catch(
        () => "",
      );
      const polarRows = polarTxt
        .split("\n")
        .filter((l) => /^\s*-?\d+\.\d+\s+-?\d+\.\d+/.test(l)).length;
      const plotSize =
        (await stat(join(cwd, "polar.png")).catch(() => null))?.size || 0;
      const pdfSize =
        (await stat(join(cwd, "airfoil-report.pdf")).catch(() => null))?.size ||
        0;
      let page1Size =
        (await stat(join(cwd, "pdf_page1.png")).catch(() => null))?.size || 0;
      let pdfPages = 0;
      if (pdfSize > 1000) {
        const { stdout } = await exec(LAB_PY, [
          "-c",
          `import pymupdf; d=pymupdf.open(${JSON.stringify(join(cwd, "airfoil-report.pdf"))}); print(len(d)); d[0].get_pixmap(dpi=130).save(${JSON.stringify(join(cwd, "audit_page1.png"))})`,
        ]).catch(() => ({ stdout: "0" }));
        pdfPages = Number(stdout.trim()) || 0;
        if (!page1Size)
          page1Size =
            (await stat(join(cwd, "audit_page1.png")).catch(() => null))
              ?.size || 0;
      }
      return {
        ...s,
        reply: s.reply.slice(0, 380),
        polarRows,
        plotSize,
        pdfSize,
        pdfPages,
        page1Size,
        pass:
          s.ok &&
          polarRows >= 5 &&
          plotSize > 5000 &&
          pdfSize > 10000 &&
          pdfPages >= 1,
      };
    } finally {
      clearTimeout(timer);
    }
  });

// Edge 4: YouTube research via youtube_read (Local Gufo)
const edge4Youtube = () =>
  runCase("4_gufo_youtube", async (eng, cwd) => {
    const timer = setTimeout(
      () => eng.call("stop", { runId: "e4" }).catch(() => {}),
      90000,
    );
    try {
      const res = await eng.call("run", {
        cwd,
        runId: "e4",
        mode: "code",
        model: "swift/qwen4-gufo",
        level: "off",
        adaptive: true,
        optimize: true,
        ask: false,
        web: true,
        autoMemory: false,
        prompt: `Use \`youtube_read\` (NOT curl/bash):
1. Inspect \`https://www.youtube.com/watch?v=jNQXAC9IVRw\` with \`transcript: true\`.
2. Search YouTube for \`"NACA 2412 xfoil"\` with \`limit: 3\`.
Report the video title, channel, one key sentence from its transcript, and 2 titles from the search results.`,
      });
      const s = summarize(res);
      const low = s.reply.toLowerCase();
      return {
        ...s,
        reply: s.reply.slice(0, 350),
        pass:
          s.ok && /me at the zoo/i.test(s.reply) && /elephant|trunk/.test(low),
      };
    } finally {
      clearTimeout(timer);
    }
  });

// Edge 5: Gmsh 2D Mesh + meshio/matplotlib visual verification (Claude Haiku)
const edge5Gmsh = () =>
  runCase("5_haiku_gmsh", async (eng, cwd) => {
    const timer = setTimeout(
      () => eng.call("stop", { runId: "e5" }).catch(() => {}),
      120000,
    );
    try {
      const res = await eng.call("run", {
        cwd,
        runId: "e5",
        mode: "code",
        model: "claude-code/haiku",
        level: "off",
        ask: false,
        web: false,
        autoMemory: false,
        prompt: `Use \`gmsh\` and lab Python (\`${LAB_PY}\`, which has \`gmsh\`, \`meshio\`, \`matplotlib\`) to:
1. Generate a 2D triangular mesh (\`plate_hole.msh\`) of a 100mm x 60mm rectangular plate with a 15mm-radius circular hole centered at (50, 30), finer mesh near the hole (lc_hole=2.5, lc_outer=8).
2. Read \`plate_hole.msh\` in lab Python with \`meshio\`, print exact node & triangle counts, and render a clean wireframe visualization to \`mesh_preview.png\` (\`MPLBACKEND=Agg\`).
3. Visually verify \`mesh_preview.png\` (Read it) and report node count, triangle count, and confirm the hole is cleanly meshed.`,
      });
      const s = summarize(res);
      const mshSize =
        (await stat(join(cwd, "plate_hole.msh")).catch(() => null))?.size || 0;
      const imgSize =
        (await stat(join(cwd, "mesh_preview.png")).catch(() => null))?.size ||
        0;
      return {
        ...s,
        reply: s.reply.slice(0, 350),
        mshSize,
        imgSize,
        pass: s.ok && mshSize > 1000 && imgSize > 5000,
      };
    } finally {
      clearTimeout(timer);
    }
  });

await mkdir(ROOT, { recursive: true });
const pick = new Set(process.argv.slice(2));
const want = (id) => !pick.size || pick.has(String(id));
const cliTasks = [];
if (want(1)) cliTasks.push(edge1Vision());
if (want(5)) cliTasks.push(edge5Gmsh());
const cliPromise = Promise.all(cliTasks);
const localResults = [];
if (want(2)) localResults.push(await edge2Browser());
if (want(3)) localResults.push(await edge3XfoilPdf());
if (want(4)) localResults.push(await edge4Youtube());
const cliResults = await cliPromise;

const all = [...cliResults, ...localResults];
await writeFile(
  join(ROOT, pick.size ? "reverify.json" : "summary.json"),
  JSON.stringify(all, null, 2),
);
console.log(
  "SUMMARY:",
  JSON.stringify(
    all.map((r) => ({
      name: r.name,
      pass: r.pass,
      ms: r.ms,
      toolCalls: r.toolCalls,
      toolErrors: r.toolErrors,
      error: r.error || r.fatal,
    })),
  ),
);
