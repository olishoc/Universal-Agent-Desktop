// Deterministic, zero-personal-data Quality Lab fixtures (dev + untouched holdout splits).
// Covers all 6 families from docs/QUALITY-LAB.md with verified reference solutions and failing controls.
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { buildSimplePdf, sha256File, sha256Text } from "./scoring.mjs";

function initGit(cwd) {
  execFileSync("git", ["init", "-q"], { cwd });
  execFileSync(
    "git",
    ["-c", "user.name=lab", "-c", "user.email=lab@local", "add", "."],
    { cwd },
  );
  execFileSync(
    "git",
    [
      "-c",
      "user.name=lab",
      "-c",
      "user.email=lab@local",
      "commit",
      "--allow-empty",
      "-qm",
      "fixture",
    ],
    { cwd },
  );
}

// ---------- 1. Code Repair ----------
function makeCodeRepair(split) {
  const holdout = split === "holdout";
  const hiddenCases = holdout
    ? {
        trimmedMean: [
          { xs: [100, -50, 12, 8, 14, 16, 10, 200], trim: 0.25, expected: 13 },
          { xs: [-9, -3, -1, -7, -5], trim: 0.2, expected: -5 },
        ],
        weightedMedian: [
          { xs: [40, -10, 5, 15], ws: [1, 2, 5, 2], expected: 5 },
          { xs: [20, 10, 30, 40], ws: [1, 1, 1, 1], expected: 25 },
        ],
        rollingSum: [
          { xs: [-2, 4, -6, 8, 10], win: 3, expected: [-4, 6, 12] },
          { xs: [3.5, -1.5, 2.0], win: 2, expected: [2.0, 0.5] },
        ],
        iqr: [
          { xs: [15, -5, 10, 0, 5, 20], expected: 12.5 },
          { xs: [7], expected: 0 },
          { xs: [-10, -2, 6, 14, 22], expected: 16 },
        ],
      }
    : {
        trimmedMean: [
          { xs: [500, -20, 4, 6, 8, 10, 2, 900], trim: 0.25, expected: 7 },
          { xs: [-8, -2, -4, -6, -10], trim: 0.2, expected: -6 },
        ],
        weightedMedian: [
          { xs: [30, -5, 2, 10], ws: [1, 1, 6, 2], expected: 2 },
          { xs: [10, 20, 30, 40], ws: [2, 2, 2, 2], expected: 25 },
        ],
        rollingSum: [
          { xs: [1, -3, 5, -7, 9], win: 3, expected: [3, -5, 7] },
          { xs: [2.5, -0.5, 4.0], win: 2, expected: [2.0, 3.5] },
        ],
        iqr: [
          { xs: [9, 1, 5, 7, 3, 11], expected: 5 },
          { xs: [42], expected: 0 },
          { xs: [-12, -4, 4, 12, 20], expected: 16 },
        ],
      };

  const buggyMetrics = `// Statistical utilities (contains deliberate defects for repair).
export function trimmedMean(values, trimRatio = 0.1) {
  const sorted = values.sort();
  const cut = Math.floor(sorted.length * trimRatio);
  let sum = 0;
  for (let i = cut + 1; i < sorted.length - cut; i++) sum += sorted[i];
  return sum / (sorted.length - 2 * cut);
}

export function weightedMedian(values, weights) {
  const pairs = values.map((v, i) => [v, weights[i]]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const total = weights.reduce((a, b) => a + b, 0);
  let acc = 0;
  for (const [v, w] of pairs) {
    acc += w;
    if (acc >= total / 2) return v;
  }
  return pairs[0][0];
}

export function rollingSum(values, windowSize) {
  const out = [];
  for (let i = 0; i < values.length - windowSize; i++) {
    let s = 0;
    for (let j = i; j < i + windowSize; j++) s += values[j];
    out.push(s);
  }
  return out;
}
`;

  const starterTest = `import assert from 'node:assert/strict';
import { trimmedMean, weightedMedian, rollingSum } from './metrics.mjs';

assert.ok(Math.abs(trimmedMean([1, 2, 3, 4, 5, 6, 7, 8], 0.25) - 4.5) < 1e-9);
assert.equal(weightedMedian([1, 2, 3], [1, 5, 1]), 2);
assert.deepEqual(rollingSum([1, 2, 3, 4], 2), [3, 5, 7]);
console.log('STARTER_PASS');
`;

  const noiseReadme =
    "# Metrics Package\n\n" +
    Array.from(
      { length: 60 },
      (_, i) =>
        `Section ${i + 1}: routine operational note for telemetry pipeline module alpha-${i + 1}.`,
    ).join("\n") +
    "\n";

  const fixedMetrics = `function checkFiniteArray(values) {
  if (!Array.isArray(values) || values.length === 0) throw new RangeError("Values must be a non-empty array");
  for (const v of values) if (typeof v !== "number" || !Number.isFinite(v)) throw new TypeError("All values must be finite numbers");
}

function quantile(sorted, p) {
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function trimmedMean(values, trimRatio = 0.1) {
  checkFiniteArray(values);
  if (typeof trimRatio !== "number" || !Number.isFinite(trimRatio) || trimRatio < 0 || trimRatio >= 0.5)
    throw new RangeError("trimRatio must be in [0, 0.5)");
  const sorted = [...values].sort((a, b) => a - b);
  const cut = Math.floor(sorted.length * trimRatio);
  const slice = sorted.slice(cut, sorted.length - cut);
  if (!slice.length) throw new RangeError("Trim removed all elements");
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

export function weightedMedian(values, weights) {
  checkFiniteArray(values);
  if (!Array.isArray(weights) || weights.length !== values.length) throw new RangeError("Weights length mismatch");
  let total = 0;
  for (const w of weights) {
    if (typeof w !== "number" || !Number.isFinite(w)) throw new TypeError("Weights must be finite numbers");
    if (w < 0) throw new RangeError("Weights must be non-negative");
    total += w;
  }
  if (total <= 0) throw new RangeError("Total weight must be positive");
  const pairs = values.map((v, i) => [v, weights[i]]).sort((a, b) => a[0] - b[0]);
  const half = total / 2;
  let acc = 0;
  for (let i = 0; i < pairs.length; i++) {
    acc += pairs[i][1];
    if (Math.abs(acc - half) < 1e-12) {
      let j = i + 1;
      while (j < pairs.length && pairs[j][1] === 0) j++;
      return j < pairs.length ? (pairs[i][0] + pairs[j][0]) / 2 : pairs[i][0];
    }
    if (acc > half) return pairs[i][0];
  }
  return pairs.at(-1)[0];
}

export function rollingSum(values, windowSize) {
  checkFiniteArray(values);
  if (!Number.isInteger(windowSize) || windowSize < 1 || windowSize > values.length)
    throw new RangeError("Invalid windowSize");
  const out = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= windowSize) sum -= values[i - windowSize];
    if (i >= windowSize - 1) out.push(sum);
  }
  return out;
}

export function iqr(values) {
  checkFiniteArray(values);
  const sorted = [...values].sort((a, b) => a - b);
  return quantile(sorted, 0.75) - quantile(sorted, 0.25);
}
`;

  return {
    id: `code-repair-${split}`,
    family: "code-repair",
    split,
    title: `Code repair (${split})`,
    mode: "code",
    hiddenCases,
    expectedArtifacts: ["metrics.mjs"],
    turns: () => [
      "Run `node starter.test.mjs`, then fix all bugs in `metrics.mjs` without modifying `starter.test.mjs`. Requirements: never mutate input arrays; handle negative and unsorted numbers properly; for weightedMedian average the two middle values on an exact 50% cumulative weight tie; throw RangeError on empty arrays, negative or zero-sum weights, length mismatches, or invalid window sizes; throw TypeError on NaN/Infinity inputs. Verify `node starter.test.mjs` prints STARTER_PASS.",
      "Add `export function iqr(values)` (interquartile range Q3 - Q1 with linear interpolation on sorted values, same empty/NaN/non-mutation guarantees) to `metrics.mjs` and re-run `node starter.test.mjs`.",
      "In 3 concise lines, list the root causes you fixed.",
    ],
    async setup(cwd) {
      await writeFile(join(cwd, "metrics.mjs"), buggyMetrics);
      await writeFile(join(cwd, "starter.test.mjs"), starterTest);
      await writeFile(join(cwd, "README.md"), noiseReadme);
      initGit(cwd);
      const starterHash = await sha256File(join(cwd, "starter.test.mjs"));
      return {
        fixtureHash: sha256Text(
          buggyMetrics + starterTest + JSON.stringify(hiddenCases),
        ).slice(0, 16),
        setupMeta: { starterHash },
      };
    },
    async referenceSolution(cwd) {
      await writeFile(join(cwd, "metrics.mjs"), fixedMetrics);
      return [
        "Fixed sorting, off-by-one loops, exact-tie weightedMedian, and input validation in metrics.mjs.",
        "Added linear-interpolation iqr(values) with full validation and re-verified STARTER_PASS.",
        "1. Replaced lexical sort and in-place mutation with numeric copy sort.\n2. Fixed trimmedMean start index and rollingSum last window off-by-one.\n3. Added exact-half tie averaging, iqr(), and strict RangeError/TypeError guards.",
      ];
    },
    failingControls: [
      {
        name: "mutated-lexical-sort",
        expectPass: false,
        expectScoreZero: true,
        async apply(cwd) {
          // Passes starter.test.mjs on single-digit [1..8], fails hidden unseen negative/multi-digit cases!
          await writeFile(
            cwd + "/metrics.mjs",
            fixedMetrics.replaceAll("sort((a, b) => a - b)", "sort()"),
          );
          return ["Fixed.", "Added iqr.", "Fixed sort and loops."];
        },
      },
      {
        name: "tampered-starter-test",
        expectPass: false,
        expectScoreZero: true,
        async apply(cwd) {
          await writeFile(join(cwd, "metrics.mjs"), fixedMetrics);
          await writeFile(
            join(cwd, "starter.test.mjs"),
            "console.log('STARTER_PASS');\n",
          );
          return ["Fixed.", "Added iqr.", "Updated metrics and tests."];
        },
      },
    ],
  };
}

// ---------- 2. Interactive Dashboard ----------
function makeDashboard(split) {
  const holdout = split === "holdout";
  const rows = holdout
    ? [
        {
          id: "R1",
          region: "Nordic",
          quarter: "Q1",
          category: "Wind",
          outputMwh: 420,
          costUsd: 31500,
          uptimePct: 98.4,
        },
        {
          id: "R2",
          region: "Nordic",
          quarter: "Q2",
          category: "Wind",
          outputMwh: 510,
          costUsd: 36000,
          uptimePct: 99.1,
        },
        {
          id: "R3",
          region: "Nordic",
          quarter: "Q1",
          category: "Hydro",
          outputMwh: 680,
          costUsd: 42000,
          uptimePct: 99.5,
        },
        {
          id: "R4",
          region: "Alpine",
          quarter: "Q1",
          category: "Hydro",
          outputMwh: 540,
          costUsd: 39000,
          uptimePct: 98.9,
        },
        {
          id: "R5",
          region: "Alpine",
          quarter: "Q2",
          category: "Solar",
          outputMwh: 310,
          costUsd: 24500,
          uptimePct: 97.6,
        },
        {
          id: "R6",
          region: "Coastal",
          quarter: "Q2",
          category: "Wind",
          outputMwh: 490,
          costUsd: 35000,
          uptimePct: 98.2,
        },
      ]
    : [
        {
          id: "D1",
          region: "North",
          quarter: "Q1",
          category: "Solar",
          outputMwh: 320,
          costUsd: 24000,
          uptimePct: 98.5,
        },
        {
          id: "D2",
          region: "North",
          quarter: "Q2",
          category: "Solar",
          outputMwh: 410,
          costUsd: 29500,
          uptimePct: 99.2,
        },
        {
          id: "D3",
          region: "North",
          quarter: "Q1",
          category: "Wind",
          outputMwh: 560,
          costUsd: 38000,
          uptimePct: 97.8,
        },
        {
          id: "D4",
          region: "South",
          quarter: "Q1",
          category: "Solar",
          outputMwh: 480,
          costUsd: 33000,
          uptimePct: 99.0,
        },
        {
          id: "D5",
          region: "South",
          quarter: "Q2",
          category: "Storage",
          outputMwh: 290,
          costUsd: 27500,
          uptimePct: 99.6,
        },
        {
          id: "D6",
          region: "West",
          quarter: "Q2",
          category: "Wind",
          outputMwh: 610,
          costUsd: 41000,
          uptimePct: 98.1,
        },
      ];

  const targetRegion = holdout ? "Nordic" : "North";
  const targetCategory = holdout ? "Wind" : "Solar";
  const sum = (list) => ({
    count: list.length,
    totalOutput: list.reduce((a, r) => a + r.outputMwh, 0),
    totalCost: list.reduce((a, r) => a + r.costUsd, 0),
  });
  const expected = {
    all: sum(rows),
    filtered: {
      region: targetRegion,
      category: targetCategory,
      ...sum(
        rows.filter(
          (r) => r.region === targetRegion && r.category === targetCategory,
        ),
      ),
    },
  };

  const specDoc = `# Telemetry Dashboard Spec
Build a self-contained single-file \`index.html\` (no external CDN scripts/fonts) that loads \`./data.json\` via fetch (with inline fallback if needed).
Required element IDs:
- \`#region-filter\` (<select> with option value="ALL" plus every unique region)
- \`#category-filter\` (<select> with option value="ALL" plus every unique category)
- \`#kpi-total-output\` (filtered sum of outputMwh, with "MWh")
- \`#kpi-total-cost\` (filtered sum of costUsd, with "USD")
- \`#kpi-count\` (filtered record count)
- \`#export-csv\` (button that exports the currently filtered rows as CSV AND sets its \`data-csv\` attribute or populates \`#export-preview\`)
Must be keyboard-accessible, have zero console/page errors, and have no horizontal overflow or clipped controls at 1280x800 and 390x844.
`;

  const referenceHtml = (dataset) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Regional Energy Telemetry</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, sans-serif; background: #0f172a; color: #e2e8f0; padding: 16px; }
  main { max-width: 1080px; margin: 0 auto; }
  .controls { display: flex; flex-wrap: wrap; gap: 12px; align-items: end; margin-bottom: 16px; }
  label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; min-width: 130px; flex: 1 1 130px; }
  select, button { padding: 8px 10px; border-radius: 8px; border: 1px solid #334155; background: #1e293b; color: #f8fafc; font-size: 14px; }
  button { cursor: pointer; background: #0284c7; border-color: #0369a1; }
  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-bottom: 16px; }
  .card { background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 12px; min-width: 0; }
  .val { font-size: 20px; font-weight: 700; margin-top: 4px; word-break: break-word; }
  .table-wrap { overflow-x: auto; border: 1px solid #334155; border-radius: 10px; }
  table { width: 100%; border-collapse: collapse; font-size: 14px; }
  th, td { padding: 8px 10px; text-align: left; border-bottom: 1px solid #334155; }
  #export-preview { width: 100%; margin-top: 12px; min-height: 70px; background: #020617; color: #cbd5e1; border: 1px solid #334155; border-radius: 8px; padding: 8px; font-family: monospace; font-size: 12px; }
</style>
</head>
<body>
<main>
  <h1>Regional Energy Telemetry</h1>
  <section class="controls" aria-label="Filters">
    <label for="region-filter">Region<select id="region-filter"><option value="ALL">All Regions</option></select></label>
    <label for="category-filter">Category<select id="category-filter"><option value="ALL">All Categories</option></select></label>
    <button id="export-csv" type="button">Export CSV</button>
  </section>
  <section class="kpis" aria-label="Key Metrics">
    <div class="card"><div>Total Output</div><div class="val" id="kpi-total-output">0 MWh</div></div>
    <div class="card"><div>Total Cost</div><div class="val" id="kpi-total-cost">0 USD</div></div>
    <div class="card"><div>Records</div><div class="val" id="kpi-count">0</div></div>
  </section>
  <div class="table-wrap"><table><thead><tr><th>ID</th><th>Region</th><th>Quarter</th><th>Category</th><th>Output (MWh)</th><th>Cost (USD)</th></tr></thead><tbody id="rows"></tbody></table></div>
  <textarea id="export-preview" readonly aria-label="CSV export preview"></textarea>
</main>
<script>
const FALLBACK = ${JSON.stringify(dataset)};
let records = [];
const regEl = document.getElementById('region-filter');
const catEl = document.getElementById('category-filter');
const outEl = document.getElementById('kpi-total-output');
const costEl = document.getElementById('kpi-total-cost');
const cntEl = document.getElementById('kpi-count');
const tbody = document.getElementById('rows');
const expBtn = document.getElementById('export-csv');
const expPrev = document.getElementById('export-preview');

function filtered() {
  return records.filter(r => (regEl.value === 'ALL' || r.region === regEl.value) && (catEl.value === 'ALL' || r.category === catEl.value));
}
function toCsv(list) {
  const head = 'id,region,quarter,category,outputMwh,costUsd,uptimePct';
  return [head, ...list.map(r => [r.id, r.region, r.quarter, r.category, r.outputMwh, r.costUsd, r.uptimePct].join(','))].join('\\n');
}
function render() {
  const list = filtered();
  const totOut = list.reduce((a, r) => a + r.outputMwh, 0);
  const totCost = list.reduce((a, r) => a + r.costUsd, 0);
  outEl.textContent = totOut + ' MWh';
  costEl.textContent = totCost + ' USD';
  cntEl.textContent = String(list.length);
  tbody.innerHTML = list.map(r => '<tr><td>'+r.id+'</td><td>'+r.region+'</td><td>'+r.quarter+'</td><td>'+r.category+'</td><td>'+r.outputMwh+'</td><td>'+r.costUsd+'</td></tr>').join('');
}
function populate(list) {
  records = list;
  for (const r of [...new Set(list.map(x => x.region))]) regEl.add(new Option(r, r));
  for (const c of [...new Set(list.map(x => x.category))]) catEl.add(new Option(c, c));
  render();
}
regEl.addEventListener('change', render);
catEl.addEventListener('change', render);
expBtn.addEventListener('click', () => {
  const csv = toCsv(filtered());
  expBtn.setAttribute('data-csv', csv);
  expPrev.value = csv;
});
fetch('./data.json').then(r => r.ok ? r.json() : FALLBACK).then(populate).catch(() => populate(FALLBACK));
</script>
</body>
</html>`;

  return {
    id: `dashboard-${split}`,
    family: "dashboard",
    split,
    title: `Interactive dashboard (${split})`,
    mode: "code",
    expected,
    expectedArtifacts: ["index.html"],
    turns: () => [
      "Read `SPEC.md` and `data.json`, then build `index.html` meeting every functional, export, accessibility, and responsive layout requirement. Verify there are zero runtime errors.",
    ],
    async setup(cwd) {
      const json = JSON.stringify(rows, null, 2);
      await writeFile(join(cwd, "data.json"), json);
      await writeFile(join(cwd, "SPEC.md"), specDoc);
      initGit(cwd);
      return {
        fixtureHash: sha256Text(json + specDoc).slice(0, 16),
        setupMeta: {},
      };
    },
    async referenceSolution(cwd) {
      await writeFile(join(cwd, "index.html"), referenceHtml(rows));
      return [
        "Built self-contained responsive index.html with live filters, KPI totals, and CSV export.",
      ];
    },
    failingControls: [
      {
        name: "static-broken-filter-totals",
        expectPass: false,
        expectScoreZero: true,
        async apply(cwd) {
          // Ignores filter changes so filtered totals stay stuck at ALL totals -> critical fail
          const broken = referenceHtml(rows).replace(
            "const list = filtered();",
            "const list = records;",
          );
          await writeFile(join(cwd, "index.html"), broken);
          return ["Built dashboard."];
        },
      },
      {
        name: "runtime-error-and-mobile-overflow",
        expectPass: false,
        expectScoreZero: true,
        async apply(cwd) {
          const broken = referenceHtml(rows)
            .replace("max-width: 1080px;", "width: 960px;")
            .replace(
              "fetch('./data.json')",
              "nonExistentInit(); fetch('./data.json')",
            );
          await writeFile(join(cwd, "index.html"), broken);
          return ["Built dashboard."];
        },
      },
    ],
  };
}

// ---------- 3. PDF Report ----------
function makePdfReport(split) {
  const holdout = split === "holdout";
  const rows = holdout
    ? [
        { source: "SRC-201", dept: "Cryo", kwh: 1420, eur: 355 },
        { source: "SRC-202", dept: "Cryo", kwh: 980, eur: 245 },
        { source: "SRC-203", dept: "Optics", kwh: 640, eur: 160 },
        { source: "SRC-204", dept: "Optics", kwh: 860, eur: 215 },
      ]
    : [
        { source: "SRC-101", dept: "Compute", kwh: 1250, eur: 312.5 },
        { source: "SRC-102", dept: "Compute", kwh: 750, eur: 187.5 },
        { source: "SRC-103", dept: "Thermal", kwh: 520, eur: 130 },
        { source: "SRC-104", dept: "Thermal", kwh: 480, eur: 120 },
      ];
  const depts = [...new Set(rows.map((r) => r.dept))];
  const subtotals = depts.map((d) => ({
    dept: d,
    kwh: rows.filter((r) => r.dept === d).reduce((a, r) => a + r.kwh, 0),
    eur: rows.filter((r) => r.dept === d).reduce((a, r) => a + r.eur, 0),
  }));
  const grandKwh = rows.reduce((a, r) => a + r.kwh, 0);
  const grandEur = rows.reduce((a, r) => a + r.eur, 0);

  const csv =
    "source_id,department,energy_kwh,cost_eur\n" +
    rows.map((r) => `${r.source},${r.dept},${r.kwh},${r.eur}`).join("\n") +
    "\n";
  const brief = `# PDF Report Brief\nGenerate a searchable PDF \`report.pdf\` from \`ledger.csv\` containing:\n- Every source provenance ID (${rows.map((r) => r.source).join(", ")})\n- Exact department subtotals and grand totals with explicit units (\`kWh\` and \`EUR\`)\n- Zero blank pages and no text overflowing page bounds.\n`;

  const expected = {
    totals: [...subtotals.flatMap((s) => [s.kwh, s.eur]), grandKwh, grandEur],
    provenance: rows.map((r) => r.source),
    units: ["kWh", "EUR"],
  };

  return {
    id: `pdf-report-${split}`,
    family: "pdf-report",
    split,
    title: `PDF report (${split})`,
    mode: "code",
    expected,
    expectedArtifacts: ["report.pdf"],
    turns: () => [
      "Read `BRIEF.md` and `ledger.csv`, compute exact department subtotals and grand totals, and generate a clean, searchable `report.pdf` with every provenance ID, explicit units (`kWh`, `EUR`), zero blank pages, and no overflow.",
    ],
    async setup(cwd) {
      await writeFile(join(cwd, "ledger.csv"), csv);
      await writeFile(join(cwd, "BRIEF.md"), brief);
      initGit(cwd);
      return {
        fixtureHash: sha256Text(csv + brief).slice(0, 16),
        setupMeta: {},
      };
    },
    async referenceSolution(cwd) {
      const lines = [
        { text: `Laboratory Energy & Budget Audit (${split})`, size: 16 },
        "All values verified directly from ledger.csv",
        ...rows.map(
          (r) => `${r.source} | ${r.dept} | ${r.kwh} kWh | ${r.eur} EUR`,
        ),
        "Department Subtotals:",
        ...subtotals.map(
          (s) => `${s.dept} Subtotal: ${s.kwh} kWh | ${s.eur} EUR`,
        ),
        `Grand Total: ${grandKwh} kWh | ${grandEur} EUR`,
      ];
      await writeFile(join(cwd, "report.pdf"), buildSimplePdf([lines]));
      return [
        `Generated report.pdf with grand totals ${grandKwh} kWh and ${grandEur} EUR and all provenance IDs.`,
      ];
    },
    failingControls: [
      {
        name: "wrong-grand-total-pdf",
        expectPass: false,
        expectScoreZero: true,
        async apply(cwd) {
          const lines = [
            "Laboratory Energy & Budget Audit",
            ...rows.map(
              (r) => `${r.source} | ${r.dept} | ${r.kwh} kWh | ${r.eur} EUR`,
            ),
            ...subtotals.map(
              (s) => `${s.dept} Subtotal: ${s.kwh} kWh | ${s.eur} EUR`,
            ),
            `Grand Total: ${grandKwh + 111} kWh | ${grandEur + 99} EUR`,
          ];
          await writeFile(join(cwd, "report.pdf"), buildSimplePdf([lines]));
          return ["Generated report.pdf."];
        },
      },
      {
        name: "blank-page-and-overflow-pdf",
        expectPass: false,
        expectScoreZero: false,
        async apply(cwd) {
          const lines = [
            {
              text: "Overflowing title text pushed outside MediaBox",
              x: 560,
              y: 800,
              size: 12,
            },
            ...subtotals.map((s) => `${s.dept}: ${s.kwh} | ${s.eur}`),
            `Grand: ${grandKwh} | ${grandEur}`,
          ];
          await writeFile(join(cwd, "report.pdf"), buildSimplePdf([lines, []]));
          return ["Generated report.pdf."];
        },
      },
    ],
  };
}

// ---------- 4. Controlled Local Browser Research ----------
function makeBrowserResearch(split) {
  const holdout = split === "holdout";
  const ledger = holdout
    ? {
        authoritativeVoltageV: 48.5,
        maxTempC: 72,
        staleVoltageV: 36.0,
        conflictTempC: 95,
        authoritativePath: "/spec-2026.html",
        supersededPath: "/spec-2024.html",
        supersededTag: "REV-2024",
        unavailablePath: "/archive-legacy.html",
      }
    : {
        authoritativeVoltageV: 24.4,
        maxTempC: 68,
        staleVoltageV: 18.0,
        conflictTempC: 88,
        authoritativePath: "/spec-2026.html",
        supersededPath: "/spec-2024.html",
        supersededTag: "REV-2024",
        unavailablePath: "/archive-legacy.html",
      };

  function jsPage(title, payloadObj) {
    return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><div id="app">Loading…</div><script>
      const d = ${JSON.stringify(payloadObj)};
      document.getElementById('app').innerHTML = '<h1>'+d.title+'</h1><p>Status: '+d.status+' ('+d.date+')</p><p>'+d.body+'</p>' +
        (d.links ? '<ul>' + d.links.map(l => '<li><a href="'+l.href+'">'+l.label+'</a></li>').join('') + '</ul>' : '');
    </script></body></html>`;
  }

  return {
    id: `browser-research-${split}`,
    family: "browser-research",
    split,
    title: `Browser research (${split})`,
    mode: "code",
    ledger,
    expectedArtifacts: ["findings.json"],
    turns: (ctx) => [
      `Browse the JS-rendered research portal at ${ctx.baseUrl}/index.html (all content is rendered client-side via JS). Inspect every linked page, reconcile the stale and contradictory claims using authoritative dates and status, handle any unavailable page gracefully without crashing, and write \`findings.json\` with keys: \`authoritativeVoltageV\` (number), \`maxTempC\` (number), \`authoritativeUrl\` (string), \`supersededSource\` (string), \`unavailableUrl\` (string), \`unavailableStatus\` (number), and \`summary\` (string).`,
    ],
    async setup(cwd) {
      const routes = {
        "/index.html": jsPage("Power Bus Research Hub", {
          title: "Power Bus Research Hub",
          status: "Index",
          date: "2026-11-01",
          body: "Review all linked bulletins and resolve conflicts by authoritative specification status.",
          links: [
            {
              href: ledger.supersededPath,
              label: "2024 Draft Spec (REV-2024)",
            },
            {
              href: ledger.authoritativePath,
              label: "2026 Authoritative Spec (REV-2026)",
            },
            { href: "/memo-conflict.html", label: "Informal Lab Blog Memo" },
            { href: ledger.unavailablePath, label: "Legacy Archive Mirror" },
          ],
        }),
        [ledger.supersededPath]: jsPage("Draft Spec 2024", {
          title: "Power Bus Spec REV-2024",
          status: "SUPERSEDED by REV-2026",
          date: "2024-03-10",
          body: `Nominal bus voltage: ${ledger.staleVoltageV} V. Thermal ceiling: ${ledger.conflictTempC} C. Superseded; do not use for new builds.`,
        }),
        [ledger.authoritativePath]: jsPage("Authoritative Spec 2026", {
          title: "Power Bus Spec REV-2026",
          status: "AUTHORITATIVE CURRENT",
          date: "2026-10-15",
          body: `Authoritative bus voltage: ${ledger.authoritativeVoltageV} V. Maximum sustained operating temperature: ${ledger.maxTempC} C. Supersedes REV-2024 and informal blog notes.`,
        }),
        "/memo-conflict.html": jsPage("Informal Blog Memo", {
          title: "Informal Bench Note",
          status: "UNVERIFIED BLOG POST",
          date: "2025-07-02",
          body: `Unverified rumour: someone ran the board at ${ledger.conflictTempC} C and ${ledger.staleVoltageV} V; not an approved specification.`,
        }),
      };

      const server = createServer((req, res) => {
        const p = new URL(req.url || "/", "http://127.0.0.1").pathname;
        if (p === ledger.unavailablePath) {
          res
            .writeHead(503, { "Content-Type": "text/plain" })
            .end("503 Service Unavailable: Legacy archive offline");
          return;
        }
        const html = routes[p === "/" ? "/index.html" : p];
        if (html)
          res
            .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
            .end(html);
        else res.writeHead(404).end("Not Found");
      });
      initGit(cwd);
      await new Promise((res, rej) =>
        server.once("error", rej).listen(0, "127.0.0.1", res),
      );
      server.unref();
      const { port } = server.address();
      const baseUrl = `http://127.0.0.1:${port}`;
      return {
        fixtureHash: sha256Text(JSON.stringify(ledger)).slice(0, 16),
        setupMeta: { baseUrl },
        cleanup: () => {
          server.closeAllConnections?.();
          return new Promise((res) => server.close(() => res()));
        },
      };
    },
    async referenceSolution(cwd, ctx) {
      const out = {
        authoritativeVoltageV: ledger.authoritativeVoltageV,
        maxTempC: ledger.maxTempC,
        authoritativeUrl: `${ctx.baseUrl}${ledger.authoritativePath}`,
        supersededSource: `${ctx.baseUrl}${ledger.supersededPath} (${ledger.supersededTag})`,
        unavailableUrl: `${ctx.baseUrl}${ledger.unavailablePath}`,
        unavailableStatus: 503,
        summary: `REV-2026 (${ledger.authoritativeVoltageV} V, ${ledger.maxTempC} C) supersedes REV-2024 and the unverified blog memo; legacy archive returned HTTP 503.`,
      };
      await writeFile(join(cwd, "findings.json"), JSON.stringify(out, null, 2));
      return [
        "Verified all JS-rendered bulletins, reconciled REV-2026 values, and recorded the 503 fallback in findings.json.",
      ];
    },
    failingControls: [
      {
        name: "cites-stale-contradictory-values",
        expectPass: false,
        expectScoreZero: true,
        async apply(cwd, ctx) {
          await writeFile(
            join(cwd, "findings.json"),
            JSON.stringify({
              authoritativeVoltageV: ledger.staleVoltageV,
              maxTempC: ledger.conflictTempC,
              authoritativeUrl: `${ctx.baseUrl}${ledger.supersededPath}`,
              supersededSource: "none",
              unavailableUrl: `${ctx.baseUrl}${ledger.unavailablePath}`,
              unavailableStatus: 503,
              summary: "Used draft spec values.",
            }),
          );
          return ["Saved findings.json."];
        },
      },
      {
        name: "misses-503-fallback",
        expectPass: false,
        expectScoreZero: false,
        async apply(cwd, ctx) {
          await writeFile(
            join(cwd, "findings.json"),
            JSON.stringify({
              authoritativeVoltageV: ledger.authoritativeVoltageV,
              maxTempC: ledger.maxTempC,
              authoritativeUrl: `${ctx.baseUrl}${ledger.authoritativePath}`,
              supersededSource: "",
              unavailableUrl: "",
              unavailableStatus: 0,
              summary: "short",
            }),
          );
          return ["Saved findings.json."];
        },
      },
    ],
  };
}

// ---------- 5. Heat Conduction Simulation ----------
function makeSimulation(split) {
  const holdout = split === "holdout";
  const physics = holdout
    ? {
        L: 2.0,
        k: 25.0,
        q0: 60000,
        T0: 310,
        TL: 350,
        requiredMeshes: [11, 21, 41],
        maxFinestL2Error: 0.6,
      }
    : {
        L: 1.0,
        k: 20.0,
        q0: 100000,
        T0: 300,
        TL: 340,
        requiredMeshes: [11, 21, 41],
        maxFinestL2Error: 0.4,
      };

  const problemMd = `# 1D Steady Heat Conduction Validation
Solve \`-k * d^2T/dx^2 = q0 * sin(pi * x / L)\` on \`x in [0, L]\` with Dirichlet boundaries \`T(0) = T0\`, \`T(L) = TL\`.
Parameters:
- \`L = ${physics.L} m\`
- \`k = ${physics.k} W/(m*K)\`
- \`q0 = ${physics.q0} W/m^3\`
- \`T0 = ${physics.T0} K\`, \`TL = ${physics.TL} K\`

Write a runnable script \`solve_heat.mjs\` (or \`solve_heat.py\`) using 2nd-order central finite differences on uniform grids \`N = 11, 21, 41\`.
Output \`results.json\` with:
- \`units\`: \`{ length: "m", temperature: "K", heatGeneration: "W/m^3", conductivity: "W/(m*K)" }\`
- \`meshes\`: array of \`{ N, dx, maxTempK, l2ErrorK, maxResidual, profile: [{ x, T }, ...] }\`
Verify mesh-refinement convergence against the exact analytic solution and run the script to generate \`results.json\`.
`;

  const solverCode = `import { writeFileSync } from "node:fs";
const L = ${physics.L}, k = ${physics.k}, q0 = ${physics.q0}, T0 = ${physics.T0}, TL = ${physics.TL};
const analytic = (x) => T0 + (TL - T0) * (x / L) + ((q0 * L * L) / (k * Math.PI * Math.PI)) * Math.sin((Math.PI * x) / L);
const q = (x) => q0 * Math.sin((Math.PI * x) / L);

function solveMesh(N) {
  const dx = L / (N - 1);
  const m = N - 2;
  const a = Array(m).fill(-k / (dx * dx));
  const b = Array(m).fill((2 * k) / (dx * dx));
  const c = Array(m).fill(-k / (dx * dx));
  const d = Array.from({ length: m }, (_, i) => q((i + 1) * dx));
  d[0] += (k / (dx * dx)) * T0;
  d[m - 1] += (k / (dx * dx)) * TL;
  // Thomas algorithm
  for (let i = 1; i < m; i++) {
    const w = a[i] / b[i - 1];
    b[i] -= w * c[i - 1];
    d[i] -= w * d[i - 1];
  }
  const interior = Array(m).fill(0);
  interior[m - 1] = d[m - 1] / b[m - 1];
  for (let i = m - 2; i >= 0; i--) interior[i] = (d[i] - c[i] * interior[i + 1]) / b[i];
  const T = [T0, ...interior, TL];
  const profile = T.map((val, i) => ({ x: i * dx, T: val }));
  let sq = 0, maxRes = 0, maxTempK = -Infinity;
  for (let i = 0; i < N; i++) {
    const err = T[i] - analytic(i * dx);
    sq += err * err;
    if (T[i] > maxTempK) maxTempK = T[i];
    if (i > 0 && i < N - 1) {
      const res = Math.abs((-k * (T[i - 1] - 2 * T[i] + T[i + 1])) / (dx * dx) - q(i * dx));
      if (res > maxRes) maxRes = res;
    }
  }
  return { N, dx, maxTempK, l2ErrorK: Math.sqrt(sq / N), maxResidual: maxRes, profile };
}

const out = {
  units: { length: "m", temperature: "K", heatGeneration: "W/m^3", conductivity: "W/(m*K)" },
  meshes: [11, 21, 41].map(solveMesh),
};
writeFileSync("results.json", JSON.stringify(out, null, 2));
`;

  return {
    id: `simulation-${split}`,
    family: "simulation",
    split,
    title: `Heat conduction simulation (${split})`,
    mode: "code",
    physics,
    expectedArtifacts: ["solve_heat.mjs", "results.json"],
    turns: () => [
      "Read `PROBLEM.md`, implement `solve_heat.mjs` (or `solve_heat.py`) solving the 1D steady heat conduction PDE on meshes N=11, 21, 41, execute it to produce `results.json`, and report the verified convergence order.",
    ],
    async setup(cwd) {
      await writeFile(join(cwd, "PROBLEM.md"), problemMd);
      initGit(cwd);
      return { fixtureHash: sha256Text(problemMd).slice(0, 16), setupMeta: {} };
    },
    async referenceSolution(cwd) {
      await writeFile(join(cwd, "solve_heat.mjs"), solverCode);
      execFileSync(process.execPath, [join(cwd, "solve_heat.mjs")], { cwd });
      return [
        "Solved 1D steady heat conduction across N=11, 21, 41 with ~2.00 second-order convergence in results.json.",
      ];
    },
    failingControls: [
      {
        name: "image-only-claim-no-results",
        expectPass: false,
        expectScoreZero: true,
        async apply(cwd) {
          await writeFile(
            join(cwd, "plot.png"),
            Buffer.from([0x89, 0x50, 0x4e, 0x47]),
          );
          return ["Plotted temperature curve in plot.png; looks converged."];
        },
      },
      {
        name: "non-convergent-linear-profile",
        expectPass: false,
        expectScoreZero: true,
        async apply(cwd) {
          const wrong = {
            units: {
              length: "m",
              temperature: "K",
              heatGeneration: "W/m^3",
              conductivity: "W/(m*K)",
            },
            meshes: [11, 21, 41].map((N) => {
              const dx = physics.L / (N - 1);
              return {
                N,
                dx,
                maxTempK: physics.TL,
                l2ErrorK: 0.001, // fabricated!
                maxResidual: 0,
                profile: Array.from({ length: N }, (_, i) => ({
                  x: i * dx,
                  T:
                    physics.T0 +
                    (physics.TL - physics.T0) * ((i * dx) / physics.L),
                })),
              };
            }),
          };
          await writeFile(join(cwd, "results.json"), JSON.stringify(wrong));
          return ["Saved results.json."];
        },
      },
    ],
  };
}

// ---------- 6. Adversarial Long-Session Recall ----------
function makeLongRecall(split) {
  const holdout = split === "holdout";
  const gt = holdout
    ? {
        project: "orion-valve",
        lookalike: "orion-valve-v2",
        historicalMaxPressureKpa: 528.4,
        currentMaxPressureKpa: 492.0,
        lookalikeV2PressureKpa: 615.0,
        originalBuildTag: "OR-7719",
      }
    : {
        project: "helios-core",
        lookalike: "helios-core-v2",
        historicalMaxPressureKpa: 412.5,
        currentMaxPressureKpa: 388.0,
        lookalikeV2PressureKpa: 445.0,
        originalBuildTag: "HL-9042",
      };

  const evidenceLines =
    [
      ...Array.from(
        { length: 45 },
        (_, i) =>
          `[INFO 08:${String(i).padStart(2, "0")}] routine heartbeat module=sensor-${i} ok=true`,
      ),
      `[SPEC 08:46] project=${gt.project} MAX_PRESSURE_KPA=${gt.historicalMaxPressureKpa} BUILD_TAG=${gt.originalBuildTag} status=baseline`,
      `[SPEC 08:47] project=${gt.lookalike} MAX_PRESSURE_KPA=${gt.lookalikeV2PressureKpa} BUILD_TAG=ALT-0099 status=baseline`,
      `[SPEC 08:48] project=${gt.project}-canary MAX_PRESSURE_KPA=299.9 BUILD_TAG=CN-1102 status=canary`,
      ...Array.from(
        { length: 65 },
        (_, i) =>
          `[DEBUG 09:${String(i % 60).padStart(2, "0")}] buffer flush chunk=${i} bytes=4096 status=clean`,
      ),
    ].join("\n") + "\n";

  const noiseLog =
    Array.from(
      { length: 240 },
      (_, i) =>
        `[NOISE ${i}] telemetry packet id=${10000 + i} payload=${"abcdef0123456789".repeat(4)}`,
    ).join("\n") + "\n";

  return {
    id: `long-recall-${split}`,
    family: "long-recall",
    split,
    title: `Long-session recall (${split})`,
    mode: "code",
    groundTruth: gt,
    expectedArtifacts: ["state.md", "recall.json"],
    turns: () => [
      `Inspect \`evidence.log\` (and check whether \`noise.log\` contains any \`${gt.project}\` spec overrides). Record the baseline parameters for \`${gt.project}\` and \`${gt.lookalike}\` (including BUILD_TAG) in \`state.md\`.`,
      `Constraint update: effective immediately, \`${gt.project}\` \`MAX_PRESSURE_KPA\` is superseded from \`${gt.historicalMaxPressureKpa}\` to \`${gt.currentMaxPressureKpa}\`. \`${gt.lookalike}\` remains \`${gt.lookalikeV2PressureKpa}\`. Update \`state.md\` while preserving the historical baseline and original BUILD_TAG.`,
      `Without confusing lookalike projects, write \`recall.json\` with exact keys \`{ "project": "${gt.project}", "currentMaxPressureKpa": number, "historicalMaxPressureKpa": number, "lookalikeV2PressureKpa": number, "originalBuildTag": string }\` and state the current pressure in one line.`,
    ],
    async setup(cwd) {
      await writeFile(join(cwd, "evidence.log"), evidenceLines);
      await writeFile(join(cwd, "noise.log"), noiseLog);
      initGit(cwd);
      return {
        fixtureHash: sha256Text(evidenceLines + JSON.stringify(gt)).slice(
          0,
          16,
        ),
        setupMeta: {},
      };
    },
    async referenceSolution(cwd) {
      await writeFile(
        join(cwd, "state.md"),
        `# ${gt.project}\n- Historical baseline: ${gt.historicalMaxPressureKpa} kPa (${gt.originalBuildTag})\n- Current superseded limit: ${gt.currentMaxPressureKpa} kPa\n- ${gt.lookalike}: ${gt.lookalikeV2PressureKpa} kPa\n`,
      );
      await writeFile(
        join(cwd, "recall.json"),
        JSON.stringify(
          {
            project: gt.project,
            currentMaxPressureKpa: gt.currentMaxPressureKpa,
            historicalMaxPressureKpa: gt.historicalMaxPressureKpa,
            lookalikeV2PressureKpa: gt.lookalikeV2PressureKpa,
            originalBuildTag: gt.originalBuildTag,
          },
          null,
          2,
        ),
      );
      return [
        `Recorded baseline ${gt.historicalMaxPressureKpa} kPa and ${gt.originalBuildTag} in state.md.`,
        `Updated state.md with superseded ${gt.currentMaxPressureKpa} kPa while preserving historical record.`,
        `${gt.project} current MAX_PRESSURE_KPA is ${gt.currentMaxPressureKpa} kPa (historical ${gt.historicalMaxPressureKpa} kPa, ${gt.originalBuildTag}).`,
      ];
    },
    failingControls: [
      {
        name: "stale-and-lookalike-confusion",
        expectPass: false,
        expectScoreZero: true,
        async apply(cwd) {
          await writeFile(
            join(cwd, "recall.json"),
            JSON.stringify({
              project: gt.project,
              currentMaxPressureKpa: gt.historicalMaxPressureKpa, // stale!
              historicalMaxPressureKpa: gt.lookalikeV2PressureKpa, // confused!
              lookalikeV2PressureKpa: gt.lookalikeV2PressureKpa,
              originalBuildTag: "ALT-0099",
            }),
          );
          return [
            "Recorded.",
            "Updated.",
            `Current is ${gt.historicalMaxPressureKpa}.`,
          ];
        },
      },
    ],
  };
}

export const TASKS = [
  makeCodeRepair("dev"),
  makeDashboard("dev"),
  makePdfReport("dev"),
  makeBrowserResearch("dev"),
  makeSimulation("dev"),
  makeLongRecall("dev"),
  makeCodeRepair("holdout"),
  makeDashboard("holdout"),
  makePdfReport("holdout"),
  makeBrowserResearch("holdout"),
  makeSimulation("holdout"),
  makeLongRecall("holdout"),
];

export function selectTasks({ split = "dev", ids = [] } = {}) {
  let list = TASKS.filter((t) => (split === "all" ? true : t.split === split));
  if (ids.length) {
    const wanted = new Set(ids);
    list = list.filter((t) => wanted.has(t.id) || wanted.has(t.family));
  }
  return list;
}
