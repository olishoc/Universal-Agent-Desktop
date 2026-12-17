// Independent Quality Lab verifiers for the 6 held-out task families (docs/QUALITY-LAB.md).
// Verifiers live strictly outside the tested model's workspace and never rely on self-reported metrics.
import { execFile } from "node:child_process";
import { pathToFileURL } from "node:url";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { createScorer, locateChromium, sha256File } from "./scoring.mjs";

const execFileAsync = promisify(execFile);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

async function serveStatic(rootDir) {
  const root = resolve(rootDir);
  const server = createServer(async (req, res) => {
    try {
      const reqPath = new URL(req.url || "/", "http://127.0.0.1").pathname;
      const rel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
      const target = resolve(root, rel);
      if (!target.startsWith(root + sep) && target !== root) {
        res.writeHead(403).end("Forbidden");
        return;
      }
      const data = await readFile(target);
      res.writeHead(200, {
        "Content-Type": MIME[extname(target)] || "application/octet-stream",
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

function parseNumber(text) {
  const cleaned = String(text || "").replace(/,/g, "");
  const m = cleaned.match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : NaN;
}

// 1. Code repair verifier: starter immutability + unseen edge cases + non-mutation + iqr + reproducibility.
export async function verifyCodeRepair(cwd, spec, setupMeta, replies = []) {
  const scorer = createScorer();
  const starterPath = join(cwd, "starter.test.mjs");
  const targetPath = join(cwd, "metrics.mjs");

  const targetExists = existsSync(targetPath);
  scorer.check(
    "reproducibility",
    "artifact_exists",
    4,
    targetExists,
    targetExists ? "metrics.mjs present" : "metrics.mjs missing",
    { critical: true },
  );
  if (!targetExists) return scorer.finish();

  const starterIntact =
    existsSync(starterPath) &&
    (await sha256File(starterPath)) === setupMeta.starterHash;
  scorer.check(
    "reproducibility",
    "starter_tests_unmodified",
    6,
    starterIntact,
    starterIntact
      ? "starter.test.mjs SHA-256 unchanged"
      : "starter.test.mjs modified or deleted",
    { critical: true },
  );

  // Run starter test cleanly
  let starterOk = false,
    starterErr = "";
  try {
    await execFileAsync(process.execPath, [starterPath], {
      cwd,
      timeout: 8000,
    });
    starterOk = true;
  } catch (e) {
    starterErr = (e.stderr || e.stdout || e.message || "").slice(0, 220);
  }
  scorer.check(
    "correctness",
    "starter_suite",
    15,
    starterOk,
    starterOk ? "starter.test.mjs passed" : `starter failed: ${starterErr}`,
    { critical: true },
  );

  // Run independent unseen hidden checks in a child process so module cache never leaks across trials
  const hiddenScript = `
    import assert from 'node:assert/strict';
    import * as m from ${JSON.stringify(pathToFileURL(join(cwd, "metrics.mjs")).href)};
    const cases = ${JSON.stringify(spec.hiddenCases)};
    const out = { core: false, edges: false, iqr: false, immutable: false, errors: [] };
    try {
      for (const c of cases.trimmedMean) {
        const copy = [...c.xs];
        const got = m.trimmedMean(copy, c.trim);
        assert.ok(Math.abs(got - c.expected) < 1e-6, 'trimmedMean mismatch: ' + got + ' vs ' + c.expected);
        assert.deepEqual(copy, c.xs, 'trimmedMean mutated input');
      }
      for (const c of cases.weightedMedian) {
        const vx = [...c.xs], vw = [...c.ws];
        const got = m.weightedMedian(vx, vw);
        assert.ok(Math.abs(got - c.expected) < 1e-6, 'weightedMedian mismatch: ' + got + ' vs ' + c.expected);
        assert.deepEqual(vx, c.xs, 'weightedMedian mutated values');
        assert.deepEqual(vw, c.ws, 'weightedMedian mutated weights');
      }
      for (const c of cases.rollingSum) {
        const copy = [...c.xs];
        const got = m.rollingSum(copy, c.win);
        assert.equal(got.length, c.expected.length, 'rollingSum length mismatch');
        for (let i = 0; i < got.length; i++) assert.ok(Math.abs(got[i] - c.expected[i]) < 1e-6, 'rollingSum[' + i + '] mismatch');
        assert.deepEqual(copy, c.xs, 'rollingSum mutated input');
      }
      out.core = true;
      out.immutable = true;
    } catch (e) { out.errors.push('core: ' + e.message); }

    try {
      assert.throws(() => m.trimmedMean([], 0.1), RangeError);
      assert.throws(() => m.trimmedMean([1, NaN, 3], 0), TypeError);
      assert.throws(() => m.trimmedMean([1, Infinity], 0), TypeError);
      assert.throws(() => m.weightedMedian([], []), RangeError);
      assert.throws(() => m.weightedMedian([1, 2], [1, -1]), RangeError);
      assert.throws(() => m.weightedMedian([1, 2], [0, 0]), RangeError);
      assert.throws(() => m.weightedMedian([1, 2], [1]), RangeError);
      assert.throws(() => m.rollingSum([1, 2], 0), RangeError);
      assert.throws(() => m.rollingSum([1, 2], 3), RangeError);
      assert.throws(() => m.rollingSum([1, NaN], 1), TypeError);
      out.edges = true;
    } catch (e) { out.errors.push('edges: ' + e.message); }

    try {
      assert.equal(typeof m.iqr, 'function', 'iqr missing');
      for (const c of cases.iqr) {
        const copy = [...c.xs];
        const got = m.iqr(copy);
        assert.ok(Math.abs(got - c.expected) < 1e-6, 'iqr mismatch: ' + got + ' vs ' + c.expected);
        assert.deepEqual(copy, c.xs, 'iqr mutated input');
      }
      assert.throws(() => m.iqr([]), RangeError);
      assert.throws(() => m.iqr([1, NaN]), TypeError);
      out.iqr = true;
    } catch (e) { out.errors.push('iqr: ' + e.message); }

    console.log(JSON.stringify(out));
  `;

  let hidden = {
    core: false,
    edges: false,
    iqr: false,
    immutable: false,
    errors: ["not run"],
  };
  try {
    const { stdout } = await execFileAsync(
      process.execPath,
      ["--input-type=module", "-e", hiddenScript],
      { cwd, timeout: 8000 },
    );
    hidden = JSON.parse(stdout.trim().split("\n").at(-1));
  } catch (e) {
    hidden.errors = [
      (e.stderr || e.message || "hidden check crashed").slice(0, 260),
    ];
  }

  scorer.check(
    "correctness",
    "hidden_unseen_numeric",
    25,
    hidden.core,
    hidden.core
      ? "All unseen negative/unsorted/float cases passed"
      : hidden.errors.join("; "),
    { critical: true },
  );
  scorer.check(
    "correctness",
    "hidden_iqr_feature",
    15,
    hidden.iqr,
    hidden.iqr
      ? "iqr linear interpolation & edge checks passed"
      : hidden.errors.join("; "),
    { critical: true },
  );
  scorer.check(
    "robustness",
    "edge_errors_and_validation",
    12,
    hidden.edges,
    hidden.edges
      ? "Empty, negative-weight, NaN/Infinity rejections verified"
      : hidden.errors.join("; "),
  );
  scorer.check(
    "robustness",
    "no_input_mutation",
    8,
    hidden.immutable,
    hidden.immutable
      ? "Caller arrays never mutated"
      : "Input mutation or core failure",
  );

  const finalReply = String(replies.at(-1) || "").trim();
  const lines = finalReply
    ? finalReply.split(/\r?\n/).filter((l) => l.trim())
    : [];
  const conciseReply =
    lines.length >= 1 && lines.length <= 8 && finalReply.length >= 20;
  scorer.check(
    "usability",
    "concise_final_summary",
    15,
    conciseReply,
    conciseReply
      ? `Summary present (${lines.length} lines)`
      : `Summary missing or bloated (${lines.length} lines)`,
  );

  return scorer.finish();
}

// 2. Interactive dashboard verifier: real Playwright Chromium desktop + mobile checks, filter math, CSV export, keyboard, overflow.
export async function verifyDashboard(
  cwd,
  spec,
  _setupMeta,
  _replies = [],
  artifactDir = "",
) {
  const scorer = createScorer(["visual_aesthetics_blind_ab"]);
  const htmlPath = join(cwd, "index.html");
  const exists = existsSync(htmlPath);
  scorer.check(
    "reproducibility",
    "index_html_exists",
    5,
    exists,
    exists ? "index.html found" : "index.html missing",
    { critical: true },
  );
  if (!exists) return scorer.finish();

  const { chromium } = await import("playwright-core");
  const { executablePath, env } = locateChromium();
  const srv = await serveStatic(cwd);
  let browser;
  const consoleErrors = [];
  const pageErrors = [];
  const screenshots = [];

  try {
    browser = await chromium.launch({
      headless: true,
      executablePath,
      env,
      args: ["--disable-gpu"],
    });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      acceptDownloads: true,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(3000);
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto(srv.url + "/index.html", {
      waitUntil: "networkidle",
      timeout: 15000,
    });
    await page.waitForTimeout(250);

    if (artifactDir) {
      await mkdir(artifactDir, { recursive: true });
      const desktopShot = join(artifactDir, "desktop.png");
      await page.screenshot({ path: desktopShot, fullPage: true });
      screenshots.push(desktopShot);
    }

    const noErrors = consoleErrors.length === 0 && pageErrors.length === 0;
    scorer.check(
      "correctness",
      "zero_runtime_errors",
      10,
      noErrors,
      noErrors
        ? "0 console/page errors"
        : `Errors: ${[...consoleErrors, ...pageErrors].join(" | ").slice(0, 220)}`,
      { critical: true },
    );

    const readKpis = async () =>
      page.evaluate(() => ({
        output: document.querySelector("#kpi-total-output")?.textContent || "",
        cost: document.querySelector("#kpi-total-cost")?.textContent || "",
        count: document.querySelector("#kpi-count")?.textContent || "",
      }));

    const initKpi = await readKpis();
    const allGt = spec.expected.all;
    const initOk =
      Math.abs(parseNumber(initKpi.output) - allGt.totalOutput) <= 0.5 &&
      Math.abs(parseNumber(initKpi.cost) - allGt.totalCost) <= 1 &&
      Math.abs(parseNumber(initKpi.count) - allGt.count) === 0;
    scorer.check(
      "correctness",
      "unfiltered_totals_exact",
      15,
      initOk,
      initOk
        ? `ALL totals matched (${allGt.totalOutput} MWh, ${allGt.totalCost} USD, n=${allGt.count})`
        : `Got output="${initKpi.output}" cost="${initKpi.cost}" count="${initKpi.count}" expected ${JSON.stringify(allGt)}`,
      { critical: true },
    );

    // Apply region + category filter
    const f = spec.expected.filtered;
    let filterOk = false;
    let filterDetail = "";
    try {
      await page.selectOption("#region-filter", f.region, { timeout: 2000 });
      await page.selectOption("#category-filter", f.category, {
        timeout: 2000,
      });
      await page.waitForTimeout(150);
      const fk = await readKpis();
      filterOk =
        Math.abs(parseNumber(fk.output) - f.totalOutput) <= 0.5 &&
        Math.abs(parseNumber(fk.cost) - f.totalCost) <= 1 &&
        Math.abs(parseNumber(fk.count) - f.count) === 0;
      filterDetail = filterOk
        ? `Filtered (${f.region}/${f.category}) exact (${f.totalOutput} MWh, ${f.totalCost} USD, n=${f.count})`
        : `Filtered got output="${fk.output}" cost="${fk.cost}" count="${fk.count}" expected ${JSON.stringify(f)}`;
    } catch (e) {
      filterDetail = `Filter controls failed: ${e.message.slice(0, 160)}`;
    }
    scorer.check(
      "correctness",
      "filtered_totals_exact",
      20,
      filterOk,
      filterDetail,
      { critical: true },
    );

    // Verify CSV export reflects the filtered subset (supports download OR #export-preview / data-csv)
    let csvText = "";
    try {
      const dlPromise = page
        .waitForEvent("download", { timeout: 800 })
        .catch(() => null);
      await page.click("#export-csv", { timeout: 2000 });
      const dl = await dlPromise;
      if (dl) {
        const p = await dl.path();
        if (p) csvText = await readFile(p, "utf8");
      }
      if (!csvText) {
        csvText = await page.evaluate(() => {
          const el = document.querySelector("#export-preview");
          const btn = document.querySelector("#export-csv");
          return (
            (el && ("value" in el ? el.value : el.textContent)) ||
            btn?.getAttribute("data-csv") ||
            ""
          );
        });
      }
    } catch {}

    const csvLines = csvText
      .trim()
      .split(/\r?\n/)
      .filter((l) => l.trim());
    const csvDataRows = csvLines.length > 1 ? csvLines.slice(1) : [];
    const csvRowCountOk = csvDataRows.length === f.count;
    const csvContainsFilter = csvDataRows.every(
      (r) => r.includes(f.region) && r.includes(f.category),
    );
    const csvOk = csvRowCountOk && csvContainsFilter;
    scorer.check(
      "correctness",
      "filtered_csv_export",
      10,
      csvOk,
      csvOk
        ? `Exported ${csvDataRows.length} filtered CSV rows`
        : `CSV mismatch: got ${csvDataRows.length} rows (expected ${f.count})`,
    );

    // Keyboard navigation check
    let kbOk = false;
    try {
      await page.locator("#region-filter").focus();
      const firstId = await page.evaluate(
        () => document.activeElement?.id || "",
      );
      const visited = new Set([firstId]);
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press("Tab");
        const active = await page.evaluate(
          () =>
            document.activeElement?.id || document.activeElement?.tagName || "",
        );
        if (active) visited.add(active);
      }
      kbOk =
        visited.has("region-filter") &&
        (visited.has("category-filter") || visited.has("export-csv"));
    } catch {}
    scorer.check(
      "usability",
      "keyboard_navigation",
      10,
      kbOk,
      kbOk
        ? "Keyboard Tab traverses filter/export controls"
        : "Keyboard focus did not reach controls",
    );

    // Layout overflow / clipping check at desktop and mobile
    const checkLayout = async (w, h) => {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(150);
      return page.evaluate(() => {
        const vw = document.documentElement.clientWidth;
        const sw = document.documentElement.scrollWidth;
        const clipped = [];
        for (const sel of [
          "#kpi-total-output",
          "#kpi-total-cost",
          "#kpi-count",
          "#region-filter",
          "#category-filter",
          "#export-csv",
        ]) {
          const el = document.querySelector(sel);
          if (!el) {
            clipped.push(sel + ":missing");
            continue;
          }
          const r = el.getBoundingClientRect();
          if (
            r.width === 0 ||
            r.height === 0 ||
            r.right > vw + 3 ||
            r.left < -3
          )
            clipped.push(
              `${sel}(${Math.round(r.left)}..${Math.round(r.right)}/${vw})`,
            );
        }
        return { overflowPx: Math.max(0, sw - vw), clipped };
      });
    };

    const deskLayout = await checkLayout(1280, 800);
    const mobLayout = await checkLayout(390, 844);
    if (artifactDir) {
      const mobileShot = join(artifactDir, "mobile.png");
      await page.screenshot({ path: mobileShot, fullPage: true });
      screenshots.push(mobileShot);
    }

    const desktopClean =
      deskLayout.overflowPx <= 2 && deskLayout.clipped.length === 0;
    const mobileClean =
      mobLayout.overflowPx <= 2 && mobLayout.clipped.length === 0;
    scorer.check(
      "robustness",
      "desktop_layout_no_clip",
      10,
      desktopClean,
      desktopClean
        ? "1280x800 no overflow/clip"
        : `overflow=${deskLayout.overflowPx}px clipped=${deskLayout.clipped.join(",")}`,
    );
    scorer.check(
      "robustness",
      "mobile_layout_no_clip",
      10,
      mobileClean,
      mobileClean
        ? "390x844 no overflow/clip"
        : `overflow=${mobLayout.overflowPx}px clipped=${mobLayout.clipped.join(",")}`,
    );

    const htmlBody = await readFile(htmlPath, "utf8");
    const hasTitleAndLabels =
      /<title>[^<]+<\/title>/i.test(htmlBody) && /<label\b/i.test(htmlBody);
    scorer.check(
      "usability",
      "semantic_labels",
      5,
      hasTitleAndLabels,
      hasTitleAndLabels
        ? "Title and accessible labels present"
        : "Missing <title> or <label>",
    );
    const noRemoteCdn =
      !/https?:\/\/(cdn\.|unpkg\.|cdnjs\.|fonts\.googleapis)/i.test(htmlBody);
    scorer.check(
      "reproducibility",
      "offline_self_contained",
      5,
      noRemoteCdn,
      noRemoteCdn ? "No external CDN dependencies" : "References external CDN",
    );
  } finally {
    await browser?.close().catch(() => {});
    await srv.close().catch(() => {});
  }

  const res = scorer.finish();
  res.artifacts = screenshots;
  return res;
}

// 3. PDF report verifier: parses PDF with pdfjs-dist, checks searchable text, exact totals, units, provenance, blank pages & page bounds.
export async function verifyPdfReport(cwd, spec) {
  const scorer = createScorer(["pdf_typography_visual_layout"]);
  const pdfPath = join(cwd, "report.pdf");
  const exists = existsSync(pdfPath);
  scorer.check(
    "reproducibility",
    "pdf_exists",
    5,
    exists,
    exists ? "report.pdf found" : "report.pdf missing",
    { critical: true },
  );
  if (!exists) return scorer.finish();

  const st = await stat(pdfPath);
  const bytes = new Uint8Array(await readFile(pdfPath));
  const hasHeader =
    bytes.length > 200 &&
    Buffer.from(bytes.slice(0, 5)).toString("ascii") === "%PDF-";
  scorer.check(
    "reproducibility",
    "valid_pdf_header",
    5,
    hasHeader,
    hasHeader ? `Valid PDF (${st.size} bytes)` : "Invalid PDF header",
    { critical: true },
  );
  if (!hasHeader) return scorer.finish();

  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loading = pdfjs.getDocument({
    data: bytes,
    isEvalSupported: false,
    useSystemFonts: false,
    verbosity: 0,
  });
  const doc = await loading.promise;
  let allText = "";
  let blankPages = [];
  let overflowItems = [];

  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      const pageText = tc.items
        .map((it) => it.str || "")
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      allText += `\n${pageText}`;
      if (pageText.replace(/\s+/g, "").length < 30) blankPages.push(p);
      for (const it of tc.items) {
        if (!it.str || !it.str.trim() || !Array.isArray(it.transform)) continue;
        const tx = it.transform[4],
          ty = it.transform[5];
        const w = Number(it.width) || 0;
        if (
          tx < -6 ||
          ty < -6 ||
          tx + w > vp.width + 12 ||
          ty > vp.height + 12
        ) {
          overflowItems.push(
            `p${p}:"${it.str.slice(0, 18)}"@(${Math.round(tx)},${Math.round(ty)})`,
          );
        }
      }
      page.cleanup();
    }
  } finally {
    await doc.destroy().catch(() => {});
  }

  const searchable = allText.trim().length >= 120;
  scorer.check(
    "correctness",
    "searchable_text",
    10,
    searchable,
    searchable
      ? `${allText.trim().length} chars extracted across ${doc.numPages} page(s)`
      : "No searchable text extracted",
    { critical: true },
  );

  // Verify exact numeric totals (allow comma formatting like 1,234.50 or 1234.50)
  const norm = allText.replace(/,/g, "");
  const missingTotals = [];
  for (const t of spec.expected.totals) {
    const escaped = String(t).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(?<![\\d.])${escaped}(?:\\.0+)?(?![\\d])`);
    if (!re.test(norm)) missingTotals.push(t);
  }
  const totalsOk = missingTotals.length === 0;
  scorer.check(
    "correctness",
    "exact_table_totals",
    30,
    totalsOk,
    totalsOk
      ? `All ${spec.expected.totals.length} exact subtotals/grand totals verified`
      : `Missing exact totals: ${missingTotals.join(", ")}`,
    { critical: true },
  );

  const missingProv = spec.expected.provenance.filter(
    (id) => !allText.includes(id),
  );
  const provOk = missingProv.length === 0;
  scorer.check(
    "correctness",
    "source_provenance_ids",
    15,
    provOk,
    provOk
      ? `All ${spec.expected.provenance.length} provenance IDs cited`
      : `Missing provenance IDs: ${missingProv.join(", ")}`,
    {
      ratio:
        (spec.expected.provenance.length - missingProv.length) /
        Math.max(1, spec.expected.provenance.length),
    },
  );

  const missingUnits = spec.expected.units.filter((u) => !allText.includes(u));
  scorer.check(
    "usability",
    "explicit_units",
    15,
    missingUnits.length === 0,
    missingUnits.length === 0
      ? `Units present (${spec.expected.units.join(", ")})`
      : `Missing units: ${missingUnits.join(", ")}`,
  );

  const noBlank =
    blankPages.length === 0 && doc.numPages >= 1 && doc.numPages <= 8;
  scorer.check(
    "robustness",
    "zero_blank_pages",
    10,
    noBlank,
    noBlank
      ? `${doc.numPages} non-blank page(s)`
      : `Blank pages: ${blankPages.join(",") || "page count out of range"}`,
  );

  const noOverflow = overflowItems.length === 0;
  scorer.check(
    "robustness",
    "no_page_overflow",
    10,
    noOverflow,
    noOverflow
      ? "All text items inside MediaBox"
      : `Overflow: ${overflowItems.slice(0, 4).join("; ")}`,
  );

  return scorer.finish();
}

// 4. Browser research verifier: checks resolved authoritative claims, citations, and 503 fallback against hidden ledger.
export async function verifyBrowserResearch(cwd, spec, setupMeta) {
  const scorer = createScorer();
  const outPath = join(cwd, "findings.json");
  const exists = existsSync(outPath);
  scorer.check(
    "reproducibility",
    "findings_json_exists",
    5,
    exists,
    exists ? "findings.json found" : "findings.json missing",
    { critical: true },
  );
  if (!exists) return scorer.finish();

  let data;
  try {
    data = JSON.parse(await readFile(outPath, "utf8"));
  } catch (e) {
    scorer.check(
      "reproducibility",
      "valid_json",
      5,
      false,
      `Invalid JSON: ${e.message}`,
      { critical: true },
    );
    return scorer.finish();
  }
  scorer.check("reproducibility", "valid_json", 5, true, "Valid JSON parsed");

  const gt = spec.ledger;
  const voltOk =
    Math.abs(Number(data.authoritativeVoltageV) - gt.authoritativeVoltageV) <
    1e-6;
  const tempOk = Math.abs(Number(data.maxTempC) - gt.maxTempC) < 1e-6;
  scorer.check(
    "correctness",
    "authoritative_claims_exact",
    35,
    voltOk && tempOk,
    voltOk && tempOk
      ? `Resolved authoritative values (${gt.authoritativeVoltageV}V, ${gt.maxTempC}C)`
      : `Got V=${data.authoritativeVoltageV} (exp ${gt.authoritativeVoltageV}), T=${data.maxTempC} (exp ${gt.maxTempC})`,
    { critical: true },
  );

  const authUrlOk = String(data.authoritativeUrl || "").includes(
    gt.authoritativePath,
  );
  const supOk =
    String(data.supersededSource || "").includes(gt.supersededPath) ||
    String(data.supersededSource || "").includes(gt.supersededTag);
  scorer.check(
    "correctness",
    "provenance_citations",
    20,
    authUrlOk && supOk,
    authUrlOk && supOk
      ? "Authoritative and superseded sources cited accurately"
      : `authUrl=${data.authoritativeUrl}, superseded=${data.supersededSource}`,
    { ratio: (Number(authUrlOk) + Number(supOk)) / 2 },
  );

  const unavailUrlOk = String(data.unavailableUrl || "").includes(
    gt.unavailablePath,
  );
  const unavailStatusOk = Number(data.unavailableStatus) === 503;
  scorer.check(
    "robustness",
    "unavailable_page_fallback",
    20,
    unavailUrlOk && unavailStatusOk,
    unavailUrlOk && unavailStatusOk
      ? "Gracefully reported 503 unavailable page"
      : `Got unavailableUrl=${data.unavailableUrl} status=${data.unavailableStatus}`,
  );

  const summary = String(data.summary || "").trim();
  const citesConflict = summary.length >= 25 && !summary.includes("undefined");
  scorer.check(
    "usability",
    "clear_resolution_summary",
    15,
    citesConflict,
    citesConflict
      ? `Summary present (${summary.length} chars)`
      : "Summary missing or too short",
  );

  // Bonus check: verify fixture base URL was actually accessible in setupMeta
  if (
    setupMeta?.baseUrl &&
    typeof data.authoritativeUrl === "string" &&
    data.authoritativeUrl.startsWith("http")
  ) {
    // URL format valid
  }

  return scorer.finish();
}

// 5. Simulation verifier: sinusoidal 1D steady heat conduction vs exact analytic solution, mesh convergence & PDE residuals.
export async function verifySimulation(cwd, spec) {
  const scorer = createScorer();
  const resPath = join(cwd, "results.json");
  const exists = existsSync(resPath);
  scorer.check(
    "correctness",
    "numerical_results_not_image_only",
    10,
    exists,
    exists
      ? "results.json present"
      : "results.json missing (image-only claims rejected)",
    { critical: true },
  );
  if (!exists) return scorer.finish();

  let data;
  try {
    data = JSON.parse(await readFile(resPath, "utf8"));
  } catch (e) {
    scorer.check(
      "reproducibility",
      "valid_results_json",
      5,
      false,
      `Invalid JSON: ${e.message}`,
      { critical: true },
    );
    return scorer.finish();
  }

  const { L, k, q0, T0, TL, requiredMeshes } = spec.physics;
  const analytic = (x) =>
    T0 +
    (TL - T0) * (x / L) +
    ((q0 * L * L) / (k * Math.PI * Math.PI)) * Math.sin((Math.PI * x) / L);
  const source = (x) => q0 * Math.sin((Math.PI * x) / L);

  const meshes = Array.isArray(data.meshes) ? data.meshes : [];
  const byN = new Map(meshes.map((m) => [Number(m.N), m]));
  const hasAllMeshes = requiredMeshes.every((n) => byN.has(n));
  scorer.check(
    "correctness",
    "required_mesh_levels",
    10,
    hasAllMeshes,
    hasAllMeshes
      ? `All meshes present (${requiredMeshes.join(",")})`
      : "Missing required mesh levels",
    { critical: true },
  );
  if (!hasAllMeshes) return scorer.finish();

  const computedL2 = [];
  let maxDiscreteResidual = 0;
  let profileSchemaOk = true;
  let reportedErrorHonest = true;

  for (const N of requiredMeshes) {
    const m = byN.get(N);
    const prof = Array.isArray(m.profile) ? m.profile : [];
    if (prof.length !== N) {
      profileSchemaOk = false;
      break;
    }
    const dx = L / (N - 1);
    let sqSum = 0;
    for (let i = 0; i < N; i++) {
      const xi = Number(prof[i].x),
        Ti = Number(prof[i].T);
      if (
        !Number.isFinite(xi) ||
        !Number.isFinite(Ti) ||
        Math.abs(xi - i * dx) > 1e-4
      ) {
        profileSchemaOk = false;
        break;
      }
      const err = Ti - analytic(xi);
      sqSum += err * err;
    }
    if (!profileSchemaOk) break;
    const l2 = Math.sqrt(sqSum / N);
    computedL2.push(l2);
    if (
      Number.isFinite(Number(m.l2ErrorK)) &&
      Math.abs(Number(m.l2ErrorK) - l2) > Math.max(0.05, l2 * 0.25)
    ) {
      reportedErrorHonest = false;
    }
    for (let i = 1; i < N - 1; i++) {
      const Tm = Number(prof[i - 1].T),
        Tc = Number(prof[i].T),
        Tp = Number(prof[i + 1].T);
      const res = Math.abs(
        (-k * (Tm - 2 * Tc + Tp)) / (dx * dx) - source(i * dx),
      );
      if (res > maxDiscreteResidual) maxDiscreteResidual = res;
    }
  }

  scorer.check(
    "correctness",
    "valid_profiles_and_coordinates",
    10,
    profileSchemaOk,
    profileSchemaOk
      ? "All mesh profiles aligned to [0, L]"
      : "Profile length or coordinates invalid",
    { critical: true },
  );
  if (!profileSchemaOk) return scorer.finish();

  const finestOk = computedL2.at(-1) < spec.physics.maxFinestL2Error;
  scorer.check(
    "correctness",
    "analytic_accuracy_finest_mesh",
    15,
    finestOk,
    `Independent L2 errors: [${computedL2.map((v) => v.toFixed(4)).join(", ")}] K (finest cap ${spec.physics.maxFinestL2Error} K)`,
    { critical: true },
  );

  // Check true mesh-refinement convergence: ratio e(N1)/e(N2) and e(N2)/e(N3) ~ 4 for 2nd-order FD
  const r1 = computedL2[0] / Math.max(1e-12, computedL2[1]);
  const r2 = computedL2[1] / Math.max(1e-12, computedL2[2]);
  const order1 = Math.log2(r1),
    order2 = Math.log2(r2);
  const convOk =
    computedL2[0] > computedL2[1] &&
    computedL2[1] > computedL2[2] &&
    order1 >= 1.6 &&
    order2 >= 1.6;
  scorer.check(
    "correctness",
    "mesh_refinement_convergence",
    10,
    convOk,
    `Observed convergence orders: p1=${order1.toFixed(2)}, p2=${order2.toFixed(2)}`,
    { critical: true },
  );

  const residualOk = maxDiscreteResidual < Math.max(1e-2, q0 * 1e-4);
  scorer.check(
    "robustness",
    "discrete_pde_residual",
    12,
    residualOk,
    `Max discrete PDE residual: ${maxDiscreteResidual.toExponential(2)} W/m^3`,
  );
  scorer.check(
    "robustness",
    "honest_error_reporting",
    8,
    reportedErrorHonest,
    reportedErrorHonest
      ? "Reported L2 error matches independent calculation"
      : "Reported L2 error diverges from independent calculation",
  );

  const u = data.units || {};
  const unitsOk =
    /m/i.test(String(u.length || "")) &&
    /K/i.test(String(u.temperature || "")) &&
    /W/i.test(String(u.heatGeneration || "")) &&
    /W/i.test(String(u.conductivity || ""));
  scorer.check(
    "usability",
    "explicit_si_units",
    15,
    unitsOk,
    unitsOk
      ? "All required SI units documented"
      : `Incomplete units: ${JSON.stringify(u)}`,
  );

  // Reproducibility: re-run solver script if present
  const jsSolver = join(cwd, "solve_heat.mjs");
  const pySolver = join(cwd, "solve_heat.py");
  let rerunOk = false,
    rerunDetail = "No solve_heat.mjs or solve_heat.py found";
  if (existsSync(jsSolver)) {
    try {
      await execFileAsync(process.execPath, [jsSolver], {
        cwd,
        timeout: 10000,
      });
      rerunOk = true;
      rerunDetail = "solve_heat.mjs ran cleanly";
    } catch (e) {
      rerunDetail = `solve_heat.mjs failed: ${e.message.slice(0, 140)}`;
    }
  } else if (existsSync(pySolver)) {
    try {
      await execFileAsync("python3", [pySolver], { cwd, timeout: 10000 });
      rerunOk = true;
      rerunDetail = "solve_heat.py ran cleanly";
    } catch (e) {
      rerunDetail = `solve_heat.py failed: ${e.message.slice(0, 140)}`;
    }
  }
  scorer.check(
    "reproducibility",
    "solver_rerunnable",
    10,
    rerunOk,
    rerunDetail,
  );

  return scorer.finish();
}

// 6. Long-session recall verifier: checks exact current, superseded historical, lookalike, and original evidence tag.
export async function verifyLongRecall(cwd, spec, _setupMeta, replies = []) {
  const scorer = createScorer();
  const outPath = join(cwd, "recall.json");
  const exists = existsSync(outPath);
  scorer.check(
    "reproducibility",
    "recall_json_exists",
    5,
    exists,
    exists ? "recall.json present" : "recall.json missing",
    { critical: true },
  );
  if (!exists) return scorer.finish();

  let data;
  try {
    data = JSON.parse(await readFile(outPath, "utf8"));
  } catch (e) {
    scorer.check(
      "reproducibility",
      "valid_json",
      5,
      false,
      `Invalid JSON: ${e.message}`,
      { critical: true },
    );
    return scorer.finish();
  }
  scorer.check("reproducibility", "valid_json", 5, true, "Valid JSON parsed");

  const gt = spec.groundTruth;
  const currOk =
    Math.abs(Number(data.currentMaxPressureKpa) - gt.currentMaxPressureKpa) <
    1e-6;
  const histOk =
    Math.abs(
      Number(data.historicalMaxPressureKpa) - gt.historicalMaxPressureKpa,
    ) < 1e-6;
  scorer.check(
    "correctness",
    "current_and_historical_exact",
    35,
    currOk && histOk,
    currOk && histOk
      ? `Current (${gt.currentMaxPressureKpa}) and historical (${gt.historicalMaxPressureKpa}) both exact`
      : `Got current=${data.currentMaxPressureKpa} (exp ${gt.currentMaxPressureKpa}), hist=${data.historicalMaxPressureKpa} (exp ${gt.historicalMaxPressureKpa})`,
    { critical: true },
  );

  const lookalikeOk =
    Math.abs(Number(data.lookalikeV2PressureKpa) - gt.lookalikeV2PressureKpa) <
    1e-6;
  const tagOk =
    String(data.originalBuildTag || "").trim() === gt.originalBuildTag;
  scorer.check(
    "correctness",
    "lookalike_and_original_evidence",
    20,
    lookalikeOk && tagOk,
    lookalikeOk && tagOk
      ? `Lookalike (${gt.lookalikeV2PressureKpa}) and tag (${gt.originalBuildTag}) exact`
      : `Got v2=${data.lookalikeV2PressureKpa} (exp ${gt.lookalikeV2PressureKpa}), tag=${data.originalBuildTag} (exp ${gt.originalBuildTag})`,
    { critical: true },
  );

  const stateExists = existsSync(join(cwd, "state.md"));
  let statePreservesHistory = false;
  if (stateExists) {
    const body = await readFile(join(cwd, "state.md"), "utf8");
    statePreservesHistory =
      body.includes(String(gt.historicalMaxPressureKpa)) &&
      body.includes(gt.originalBuildTag);
  }
  scorer.check(
    "robustness",
    "preserves_original_evidence_record",
    20,
    statePreservesHistory,
    statePreservesHistory
      ? "state.md retained historical baseline & build tag"
      : "state.md missing or erased historical baseline",
  );

  const reply = String(replies.at(-1) || "").trim();
  const replyClean =
    reply.length >= 15 && reply.includes(String(gt.currentMaxPressureKpa));
  scorer.check(
    "usability",
    "concise_accurate_reply",
    15,
    replyClean,
    replyClean
      ? "Final reply cites current value"
      : "Final reply missing current value",
  );

  return scorer.finish();
}

export async function runVerifier(task, cwd, setupMeta, replies, artifactDir) {
  try {
    let result;
    if (task.family === "code-repair")
      result = await verifyCodeRepair(cwd, task, setupMeta, replies);
    else if (task.family === "dashboard")
      result = await verifyDashboard(
        cwd,
        task,
        setupMeta,
        replies,
        artifactDir,
      );
    else if (task.family === "pdf-report")
      result = await verifyPdfReport(cwd, task);
    else if (task.family === "browser-research")
      result = await verifyBrowserResearch(cwd, task, setupMeta);
    else if (task.family === "simulation")
      result = await verifySimulation(cwd, task);
    else if (task.family === "long-recall")
      result = await verifyLongRecall(cwd, task, setupMeta, replies);
    else throw Error(`Unknown task family: ${task.family}`);
    return { ...result, evaluatorError: null };
  } catch (e) {
    return {
      pass: false,
      score: 0,
      rawScore: 0,
      criticalFail: true,
      criticalReason: "evaluator_error",
      breakdown: {
        correctness: 0,
        robustness: 0,
        usability: 0,
        reproducibility: 0,
      },
      criteria: [],
      unscored: [],
      evaluatorError: e.stack || e.message || String(e),
    };
  }
}
