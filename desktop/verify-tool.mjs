// Agent-facing bounded verification tool for HTML layout, PDF reports, and structured CSV/JSON data
// (docs/QUALITY-LAB.md). Strictly scoped to the project workspace with bounded output and hard timeouts.
import { createServer } from "node:http";
import { mkdir, readFile, realpath, stat } from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";
import { locateChromium } from "./browser-use.mjs";

const MAX_DATA_BYTES = 4 * 1024 * 1024;
const MAX_PDF_BYTES = 25 * 1024 * 1024;
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
};

async function resolveInside(cwd, relPath, mustExist = true) {
  const s = String(relPath || "").trim();
  if (!s || s.length > 400 || s.includes("\0")) throw Error("Invalid path");
  const base = await realpath(cwd);
  const candidate = resolve(base, s);
  const rel = relative(base, candidate);
  if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel))
    throw Error("Path must stay inside the project folder");
  if (mustExist) {
    const real = await realpath(candidate);
    const realRel = relative(base, real);
    if (
      !realRel ||
      realRel === ".." ||
      realRel.startsWith(".." + sep) ||
      isAbsolute(realRel)
    )
      throw Error("Resolved path escapes the project folder");
    return real;
  }
  const parent = dirname(candidate);
  await mkdir(parent, { recursive: true });
  const realParent = await realpath(parent);
  const parentRel = relative(base, realParent);
  if (
    parentRel === ".." ||
    parentRel.startsWith(".." + sep) ||
    isAbsolute(parentRel)
  )
    throw Error("Output directory escapes the project folder");
  return resolve(realParent, basename(candidate));
}

function inferKind(filePath, explicit) {
  if (explicit && ["html", "pdf", "data"].includes(explicit)) return explicit;
  const ext = extname(filePath).toLowerCase();
  if (ext === ".html" || ext === ".htm") return "html";
  if (ext === ".pdf") return "pdf";
  if ([".csv", ".json", ".jsonl", ".tsv"].includes(ext)) return "data";
  throw Error(
    `Unsupported artifact extension "${ext}". Specify kind: html, pdf, or data.`,
  );
}

async function serveDir(rootDir) {
  const root = await realpath(rootDir);
  const server = createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(
        new URL(req.url || "/", "http://127.0.0.1").pathname,
      );
      const rel = pathname.replace(/^\/+/, "") || "index.html";
      const target = resolve(root, rel);
      const r = relative(root, target);
      if (r === ".." || r.startsWith(".." + sep) || isAbsolute(r)) {
        res.writeHead(403).end("Forbidden");
        return;
      }
      const data = await readFile(target);
      res.writeHead(200, {
        "Content-Type":
          MIME[extname(target).toLowerCase()] || "application/octet-stream",
      });
      res.end(data);
    } catch {
      res.writeHead(404).end("Not Found");
    }
  });
  await new Promise((res, rej) =>
    server.once("error", rej).listen(0, "127.0.0.1", res),
  );
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => {
      server.closeAllConnections?.();
      return new Promise((res) => server.close(() => res()));
    },
  };
}

function findMissingText(haystack, mustContain = []) {
  if (!Array.isArray(mustContain) || !mustContain.length) return [];
  const norm = String(haystack || "").replace(/,/g, "");
  return mustContain
    .slice(0, 20)
    .map((x) => String(x))
    .filter(
      (needle) =>
        !haystack.includes(needle) && !norm.includes(needle.replace(/,/g, "")),
    );
}

export async function verifyHtmlArtifact(
  filePath,
  cwd,
  { mustContain = [], selectors = [], screenshot = "" } = {},
) {
  const st = await stat(filePath);
  if (st.size > MAX_DATA_BYTES)
    throw Error(`HTML file exceeds ${MAX_DATA_BYTES} byte limit`);
  const { chromium } = await import("playwright-core");
  const { executablePath, env } = locateChromium();
  const rootDir = dirname(filePath);
  const fileName = encodeURIComponent(basename(filePath));
  const srv = await serveDir(rootDir);
  const shotPath = screenshot
    ? await resolveInside(cwd, screenshot, false)
    : "";
  let browser;
  const consoleErrors = [];
  const pageErrors = [];

  try {
    browser = await chromium.launch({
      headless: true,
      executablePath,
      env,
      args: ["--disable-gpu"],
    });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("console", (msg) => {
      if (msg.type() === "error" && consoleErrors.length < 10)
        consoleErrors.push(msg.text().slice(0, 220));
    });
    page.on("pageerror", (err) => {
      if (pageErrors.length < 10)
        pageErrors.push(String(err.message || err).slice(0, 220));
    });

    await page.goto(`${srv.url}/${fileName}`, {
      waitUntil: "networkidle",
      timeout: 15000,
    });
    await page.waitForTimeout(200);

    const selList = Array.isArray(selectors)
      ? selectors.slice(0, 16).map(String)
      : [];
    const inspectViewport = async (width, height) => {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(120);
      return page.evaluate((sels) => {
        const vw = document.documentElement.clientWidth;
        const sw = document.documentElement.scrollWidth;
        const clipped = [];
        const selectorStatus = [];
        for (const sel of sels) {
          const el = document.querySelector(sel);
          if (!el) {
            selectorStatus.push({ selector: sel, found: false });
            clipped.push(`${sel}:missing`);
            continue;
          }
          const r = el.getBoundingClientRect();
          const isClipped =
            r.width === 0 || r.height === 0 || r.right > vw + 3 || r.left < -3;
          selectorStatus.push({
            selector: sel,
            found: true,
            clipped: isClipped,
            text: (el.textContent || "").trim().slice(0, 80),
          });
          if (isClipped)
            clipped.push(
              `${sel}(${Math.round(r.left)}..${Math.round(r.right)}/${vw})`,
            );
        }
        // Auto-check primary interactive controls for horizontal clipping
        let autoClipped = 0;
        const autoSamples = [];
        const controls = document.querySelectorAll(
          "button, select, input, textarea, [role='button'], table",
        );
        for (let i = 0; i < Math.min(controls.length, 40); i++) {
          const el = controls[i];
          const style = getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden")
            continue;
          const r = el.getBoundingClientRect();
          if (
            r.width > 0 &&
            r.height > 0 &&
            (r.right > vw + 3 || r.left < -3)
          ) {
            autoClipped++;
            if (autoSamples.length < 5) {
              const id = el.id ? `#${el.id}` : el.tagName.toLowerCase();
              autoSamples.push(
                `${id}(${Math.round(r.left)}..${Math.round(r.right)}/${vw})`,
              );
            }
          }
        }
        return {
          viewport: `${window.innerWidth}x${window.innerHeight}`,
          overflowPx: Math.max(0, sw - vw),
          clipped,
          autoClipped,
          autoSamples,
          selectorStatus,
          interactiveCount: controls.length,
        };
      }, selList);
    };

    const desktop = await inspectViewport(1280, 800);
    if (shotPath) await page.screenshot({ path: shotPath, fullPage: true });
    const title = await page.title();
    const bodyText = await page.evaluate(() =>
      (document.body?.innerText || "").replace(/\s+/g, " ").trim(),
    );
    const mobile = await inspectViewport(390, 844);
    const missingText = findMissingText(bodyText, mustContain);

    const issues = [];
    if (consoleErrors.length)
      issues.push(`${consoleErrors.length} console error(s)`);
    if (pageErrors.length) issues.push(`${pageErrors.length} page error(s)`);
    if (
      desktop.overflowPx > 2 ||
      desktop.clipped.length ||
      desktop.autoClipped > 0
    )
      issues.push("desktop layout overflow/clip");
    if (
      mobile.overflowPx > 2 ||
      mobile.clipped.length ||
      mobile.autoClipped > 0
    )
      issues.push("mobile layout overflow/clip");
    if (missingText.length)
      issues.push(`missing text: ${missingText.join(", ")}`);

    return {
      kind: "html",
      path: relative(cwd, filePath),
      ok: issues.length === 0,
      issues,
      title,
      textLength: bodyText.length,
      consoleErrors,
      pageErrors,
      desktop: {
        overflowPx: desktop.overflowPx,
        clipped: desktop.clipped,
        autoClipped: desktop.autoClipped,
        autoSamples: desktop.autoSamples,
        interactiveCount: desktop.interactiveCount,
        ...(desktop.selectorStatus.length
          ? { selectors: desktop.selectorStatus }
          : {}),
      },
      mobile: {
        overflowPx: mobile.overflowPx,
        clipped: mobile.clipped,
        autoClipped: mobile.autoClipped,
        autoSamples: mobile.autoSamples,
      },
      missingText,
      ...(shotPath ? { screenshot: relative(cwd, shotPath) } : {}),
    };
  } finally {
    await browser?.close().catch(() => {});
    await srv.close().catch(() => {});
  }
}

export async function verifyPdfArtifact(
  filePath,
  cwd,
  { mustContain = [] } = {},
) {
  const st = await stat(filePath);
  if (st.size > MAX_PDF_BYTES)
    throw Error(`PDF file exceeds ${MAX_PDF_BYTES} byte limit`);
  const bytes = new Uint8Array(await readFile(filePath));
  const validHeader =
    bytes.length > 100 &&
    Buffer.from(bytes.slice(0, 5)).toString("ascii") === "%PDF-";
  if (!validHeader) {
    return {
      kind: "pdf",
      path: relative(cwd, filePath),
      ok: false,
      issues: ["invalid PDF header or truncated file"],
      bytes: st.size,
      pageCount: 0,
    };
  }

  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({
    data: bytes,
    isEvalSupported: false,
    useSystemFonts: false,
    verbosity: 0,
  }).promise;
  const pages = [];
  const blankPages = [];
  const overflowSamples = [];
  const overlapSamples = [];
  let overflowCount = 0;
  let overlapCount = 0;
  let allText = "";

  try {
    const limit = Math.min(doc.numPages, 50);
    for (let p = 1; p <= limit; p++) {
      const page = await doc.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      const text = tc.items
        .map((it) => it.str || "")
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      const nonSpace = text.replace(/\s+/g, "").length;
      if (nonSpace < 30) blankPages.push(p);
      let pageOverflows = 0;
      let pageOverlaps = 0;
      const lines = [];
      for (const it of tc.items) {
        if (!it.str || !it.str.trim() || !Array.isArray(it.transform)) continue;
        const tx = it.transform[4],
          ty = it.transform[5],
          w = Number(it.width) || 0;
        if (
          tx < -6 ||
          ty < -6 ||
          tx + w > vp.width + 12 ||
          ty > vp.height + 12
        ) {
          overflowCount++;
          pageOverflows++;
          if (overflowSamples.length < 6) {
            overflowSamples.push(
              `p${p}:"${it.str.slice(0, 20)}"@(${Math.round(tx)},${Math.round(ty)})/${Math.round(vp.width)}x${Math.round(vp.height)}`,
            );
          }
        }
        if (w > 2) {
          let line = lines.find((l) => Math.abs(l.y - ty) <= 2.5);
          if (!line) {
            line = { y: ty, items: [] };
            lines.push(line);
          }
          line.items.push({ str: it.str.trim(), x: tx, w });
        }
      }
      for (const line of lines) {
        if (line.items.length < 2) continue;
        line.items.sort((a, b) => a.x - b.x);
        for (let i = 0; i < line.items.length - 1; i++) {
          const a = line.items[i],
            b = line.items[i + 1];
          const overlapPt = a.x + a.w - b.x;
          if (overlapPt > 1.5) {
            overlapCount++;
            pageOverlaps++;
            if (overlapSamples.length < 6) {
              overlapSamples.push(
                `p${p}:"${a.str.slice(0, 16)}"<->"${b.str.slice(0, 16)}"(${overlapPt.toFixed(1)}pt)`,
              );
            }
          }
        }
      }
      pages.push({
        page: p,
        chars: text.length,
        overflows: pageOverflows,
        overlaps: pageOverlaps,
      });
      allText += (allText ? "\n" : "") + text;
      page.cleanup();
    }
  } finally {
    await doc.destroy().catch(() => {});
  }

  const missingText = findMissingText(allText, mustContain);
  const searchable = allText.trim().length >= 50;
  const issues = [];
  if (!searchable) issues.push("PDF has little or no searchable text");
  if (blankPages.length) issues.push(`blank page(s): ${blankPages.join(", ")}`);
  if (overflowCount > 0)
    issues.push(`${overflowCount} text item(s) overflow page bounds`);
  if (overlapCount > 0)
    issues.push(`${overlapCount} overlapping text item(s) detected`);
  if (missingText.length)
    issues.push(`missing text: ${missingText.join(", ")}`);

  return {
    kind: "pdf",
    path: relative(cwd, filePath),
    ok: issues.length === 0,
    issues,
    bytes: st.size,
    pageCount: doc.numPages,
    searchable,
    totalChars: allText.length,
    blankPages,
    overflowCount,
    overflowSamples,
    overlapCount,
    overlapSamples,
    missingText,
    pages: pages.slice(0, 20),
    textPreview: allText.slice(0, 400),
  };
}

function parseCsvLine(line, delim = ",") {
  const out = [];
  let cur = "",
    inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') inQuotes = false;
      else cur += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === delim) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function summarizeRows(rows) {
  const colStats = new Map();
  let nullOrNaNCount = 0;
  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    for (const [k, raw] of Object.entries(row)) {
      if (!colStats.has(k))
        colStats.set(k, {
          count: 0,
          nonEmpty: 0,
          numeric: 0,
          sum: 0,
          min: Infinity,
          max: -Infinity,
        });
      const s = colStats.get(k);
      s.count++;
      if (
        raw === null ||
        raw === undefined ||
        raw === "" ||
        (typeof raw === "number" && !Number.isFinite(raw)) ||
        raw === "NaN" ||
        raw === "Infinity"
      ) {
        nullOrNaNCount++;
        continue;
      }
      s.nonEmpty++;
      const num =
        typeof raw === "number"
          ? raw
          : typeof raw === "string" &&
              /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(raw.trim())
            ? Number(raw.trim())
            : NaN;
      if (Number.isFinite(num)) {
        s.numeric++;
        s.sum += num;
        if (num < s.min) s.min = num;
        if (num > s.max) s.max = num;
      }
    }
  }
  const numericColumns = {};
  for (const [k, s] of colStats) {
    if (
      s.numeric > 0 &&
      s.numeric === s.nonEmpty &&
      Object.keys(numericColumns).length < 20
    ) {
      numericColumns[k] = {
        count: s.numeric,
        min: Number(s.min.toFixed(6)),
        max: Number(s.max.toFixed(6)),
        sum: Number(s.sum.toFixed(6)),
        mean: Number((s.sum / s.numeric).toFixed(6)),
      };
    }
  }
  return {
    columns: [...colStats.keys()].slice(0, 30),
    numericColumns,
    nullOrNaNCount,
  };
}

function inspectNestedJson(val, pathStr, state, depth = 0) {
  if (depth > 8 || state.visited++ > 5000) return;
  if (
    val === null ||
    val === undefined ||
    (typeof val === "number" && !Number.isFinite(val)) ||
    val === "NaN" ||
    val === "Infinity" ||
    val === "-Infinity"
  ) {
    state.nullCount++;
    if (state.nullPaths.length < 6) state.nullPaths.push(pathStr || "$");
    return;
  }
  if (Array.isArray(val)) {
    const objItems =
      val.length >= 2 &&
      val
        .slice(0, 200)
        .every((x) => x && typeof x === "object" && !Array.isArray(x));
    if (objItems) {
      const refKeys = Object.keys(val[0]);
      for (let i = 1; i < Math.min(val.length, 200); i++) {
        const missing = refKeys.filter((k) => !(k in val[i]));
        if (missing.length && state.schemaIssues.length < 6) {
          state.schemaIssues.push(
            `${pathStr}[${i}] missing key(s): ${missing.slice(0, 4).join(",")}`,
          );
        }
      }
    }
    for (let i = 0; i < Math.min(val.length, 200); i++) {
      inspectNestedJson(val[i], `${pathStr}[${i}]`, state, depth + 1);
    }
  } else if (typeof val === "object") {
    for (const [k, v] of Object.entries(val)) {
      inspectNestedJson(v, pathStr ? `${pathStr}.${k}` : k, state, depth + 1);
    }
  }
}

export async function verifyDataArtifact(
  filePath,
  cwd,
  { mustContain = [] } = {},
) {
  const st = await stat(filePath);
  if (st.size > MAX_DATA_BYTES)
    throw Error(`Data file exceeds ${MAX_DATA_BYTES} byte limit`);
  const raw = await readFile(filePath, "utf8");
  const ext = extname(filePath).toLowerCase();
  const issues = [];
  let format = ext.slice(1) || "data";
  let rows = [];
  let topKeys = [];
  let nestedScan = null;

  if (ext === ".json") {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      return {
        kind: "data",
        format: "json",
        path: relative(cwd, filePath),
        ok: false,
        issues: [`Invalid JSON: ${e.message}`],
      };
    }
    nestedScan = { visited: 0, nullCount: 0, nullPaths: [], schemaIssues: [] };
    inspectNestedJson(parsed, "", nestedScan, 0);
    if (Array.isArray(parsed)) rows = parsed;
    else if (parsed && typeof parsed === "object") {
      topKeys = Object.keys(parsed).slice(0, 30);
      const firstArr = Object.values(parsed).find(
        (v) => Array.isArray(v) && v.length && typeof v[0] === "object",
      );
      rows = firstArr || [parsed];
    }
  } else if (ext === ".jsonl") {
    const lines = raw.split(/\r?\n/).filter((l) => l.trim());
    for (let i = 0; i < lines.length; i++) {
      try {
        rows.push(JSON.parse(lines[i]));
      } catch (e) {
        issues.push(`Invalid JSONL line ${i + 1}: ${e.message.slice(0, 80)}`);
        break;
      }
    }
  } else {
    const delim = ext === ".tsv" ? "\t" : ",";
    const lines = raw.split(/\r?\n/).filter((l) => l.trim());
    if (!lines.length) issues.push("Empty CSV file");
    else {
      const headers = parseCsvLine(lines[0], delim);
      let mismatchRows = 0;
      for (let i = 1; i < lines.length; i++) {
        const vals = parseCsvLine(lines[i], delim);
        if (vals.length !== headers.length) mismatchRows++;
        const obj = {};
        for (let c = 0; c < headers.length; c++)
          obj[headers[c] || `col_${c}`] = vals[c] ?? "";
        rows.push(obj);
      }
      if (mismatchRows > 0)
        issues.push(`${mismatchRows} CSV row(s) with column count mismatch`);
    }
  }

  const stats = summarizeRows(rows);
  const nullOrNaNCount = nestedScan
    ? Math.max(stats.nullOrNaNCount, nestedScan.nullCount)
    : stats.nullOrNaNCount;
  if (rows.length === 0) issues.push("No data rows found");
  if (nullOrNaNCount > 0) {
    const detail = nestedScan?.nullPaths?.length
      ? ` (${nestedScan.nullPaths.join(", ")})`
      : "";
    issues.push(`${nullOrNaNCount} null/empty/NaN cell(s) detected${detail}`);
  }
  if (nestedScan?.schemaIssues?.length) {
    issues.push(
      `inconsistent object keys: ${nestedScan.schemaIssues.join("; ")}`,
    );
  }
  const missingText = findMissingText(raw, mustContain);
  if (missingText.length)
    issues.push(`missing text: ${missingText.join(", ")}`);

  return {
    kind: "data",
    format,
    path: relative(cwd, filePath),
    ok: issues.length === 0,
    issues,
    bytes: st.size,
    rowCount: rows.length,
    ...(topKeys.length ? { topKeys } : {}),
    columns: stats.columns,
    numericColumns: stats.numericColumns,
    nullOrNaNCount,
    ...(nestedScan?.nullPaths?.length
      ? { nestedNullPaths: nestedScan.nullPaths }
      : {}),
    ...(nestedScan?.schemaIssues?.length
      ? { schemaIssues: nestedScan.schemaIssues }
      : {}),
    missingText,
  };
}

export async function runVerifyArtifact(cwd, args = {}) {
  const filePath = await resolveInside(cwd, args.path, true);
  const kind = inferKind(filePath, args.kind);
  if (kind === "html") return verifyHtmlArtifact(filePath, cwd, args);
  if (kind === "pdf") return verifyPdfArtifact(filePath, cwd, args);
  return verifyDataArtifact(filePath, cwd, args);
}

export function verifyArtifactTool(cwd, mode) {
  if (mode !== "code") return null;
  return {
    name: "verify_artifact",
    label: "Verify artifact",
    executionMode: "sequential",
    description:
      "Verify local HTML (desktop/mobile layout, clipping, console/page errors, optional screenshot), PDF (pages, blanks, searchable text, bounds), or CSV/JSON/JSONL (schema, NaN/nulls, numeric sums/min/max) in one call.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          minLength: 1,
          maxLength: 400,
          description: "Project-relative .html/.pdf/.csv/.json/.jsonl path.",
        },
        kind: { type: "string", enum: ["html", "pdf", "data"] },
        mustContain: {
          type: "array",
          maxItems: 20,
          items: { type: "string", maxLength: 120 },
          description: "Required strings/IDs/numbers.",
        },
        selectors: {
          type: "array",
          maxItems: 16,
          items: { type: "string", maxLength: 120 },
          description: "HTML: CSS selectors to check unclipped.",
        },
        screenshot: {
          type: "string",
          maxLength: 400,
          description: "HTML: optional .png path to save screenshot.",
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
    async execute(_id, args) {
      const report = await runVerifyArtifact(cwd, args);
      const text = JSON.stringify(report, null, 2).slice(0, 4000);
      return {
        content: [{ type: "text", text }],
        details: { ok: report.ok, kind: report.kind },
      };
    },
  };
}

export function parseVerifyCliArgs(argv) {
  const args = {
    path: "",
    kind: undefined,
    mustContain: [],
    selectors: [],
    screenshot: "",
    cwd: process.cwd(),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--cwd" && argv[i + 1]) args.cwd = resolve(argv[++i]);
    else if (a === "--kind" && argv[i + 1]) args.kind = argv[++i];
    else if (a === "--must" && argv[i + 1]) args.mustContain.push(argv[++i]);
    else if (a === "--selector" && argv[i + 1]) args.selectors.push(argv[++i]);
    else if (a === "--screenshot" && argv[i + 1]) args.screenshot = argv[++i];
    else if (!a.startsWith("-") && !args.path) args.path = a;
  }
  return args;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const opts = parseVerifyCliArgs(process.argv.slice(2));
  if (!opts.path) {
    process.stderr.write(
      "Usage: node verify-tool.mjs <path> [--cwd dir] [--kind html|pdf|data] [--must text] [--selector css] [--screenshot out.png]\n",
    );
    process.exit(2);
  }
  runVerifyArtifact(opts.cwd, opts)
    .then((report) => {
      process.stdout.write(JSON.stringify(report, null, 2) + "\n");
      process.exit(report.ok ? 0 : 1);
    })
    .catch((e) => {
      process.stderr.write(
        JSON.stringify({ ok: false, error: e.message || String(e) }) + "\n",
      );
      process.exit(2);
    });
}
