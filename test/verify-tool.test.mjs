import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  parseVerifyCliArgs,
  runVerifyArtifact,
  verifyArtifactTool,
} from "../desktop/verify-tool.mjs";
import { selectTasks } from "../lab/fixtures.mjs";

const execFileAsync = promisify(execFile);

test("verifyArtifactTool is exposed only in code mode and rejects path traversal", async () => {
  const dir = await mkdtemp(join(tmpdir(), "uad-vtool-sec-"));
  try {
    assert.equal(verifyArtifactTool(dir, "chat"), null);
    assert.equal(verifyArtifactTool(dir, "plan"), null);
    const tool = verifyArtifactTool(dir, "code");
    assert.equal(tool.name, "verify_artifact");
    await assert.rejects(
      () => runVerifyArtifact(dir, { path: "../outside.json" }),
      /project folder/,
    );
    await assert.rejects(
      () => runVerifyArtifact(dir, { path: "/etc/passwd" }),
      /project folder/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("verify_artifact validates CSV, JSON, and JSONL numeric totals and catches NaN/mismatches", async () => {
  const dir = await mkdtemp(join(tmpdir(), "uad-vtool-data-"));
  try {
    await writeFile(
      join(dir, "ledger.csv"),
      'site,region,mwh,cost\n"Alpha, North",North,120.5,4800\nBeta,South,79.5,3200\n',
      "utf8",
    );
    const goodCsv = await runVerifyArtifact(dir, {
      path: "ledger.csv",
      mustContain: ["Alpha", "4800"],
    });
    assert.equal(goodCsv.ok, true, JSON.stringify(goodCsv));
    assert.equal(goodCsv.rowCount, 2);
    assert.equal(goodCsv.numericColumns.mwh.sum, 200);
    assert.equal(goodCsv.numericColumns.cost.sum, 8000);

    await writeFile(join(dir, "bad.csv"), "a,b\n1,NaN\n2,3,4\n", "utf8");
    const badCsv = await runVerifyArtifact(dir, { path: "bad.csv" });
    assert.equal(badCsv.ok, false);
    assert.ok(badCsv.issues.some((s) => /mismatch/i.test(s)));
    assert.ok(badCsv.issues.some((s) => /NaN/i.test(s)));

    await writeFile(
      join(dir, "sim.json"),
      JSON.stringify({
        units: "K",
        runs: [
          { n: 10, err: 0.04 },
          { n: 20, err: 0.01 },
        ],
      }),
      "utf8",
    );
    const goodJson = await runVerifyArtifact(dir, {
      path: "sim.json",
      mustContain: ["K"],
    });
    assert.equal(goodJson.ok, true);
    assert.equal(goodJson.rowCount, 2);
    assert.equal(goodJson.numericColumns.err.min, 0.01);

    await writeFile(
      join(dir, "rows.jsonl"),
      '{"id":1,"v":10}\n{"id":2,"v":15}\n',
      "utf8",
    );
    const goodJsonl = await runVerifyArtifact(dir, { path: "rows.jsonl" });
    assert.equal(goodJsonl.ok, true);
    assert.equal(goodJsonl.numericColumns.v.sum, 25);

    await writeFile(
      join(dir, "nested-bad.json"),
      JSON.stringify({
        meshes: [
          { N: 3, profile: [{ x: 0, T: 300 }, { x: 0.5, T: 320 }, { x: 1 }] },
        ],
        convergence: { order: null },
      }),
      "utf8",
    );
    const badNested = await runVerifyArtifact(dir, { path: "nested-bad.json" });
    assert.equal(badNested.ok, false);
    assert.ok(badNested.nestedNullPaths.includes("convergence.order"));
    assert.ok(
      badNested.schemaIssues.some((s) =>
        /profile\[2\] missing key\(s\): T/.test(s),
      ),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("verify_artifact validates HTML desktop/mobile layout, screenshots, and catches errors/clipping", async () => {
  const dir = await mkdtemp(join(tmpdir(), "uad-vtool-html-"));
  try {
    await writeFile(
      join(dir, "good.html"),
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Good</title>
      <style>body{margin:0;padding:12px;font-family:sans-serif;max-width:100vw;box-sizing:border-box}#kpi{font-size:20px}</style></head>
      <body><h1>Report</h1><div id="kpi">Total: 1,234 MWh</div><button id="go">Export</button></body></html>`,
      "utf8",
    );
    const good = await runVerifyArtifact(dir, {
      path: "good.html",
      selectors: ["#kpi", "#go"],
      mustContain: ["1234", "Report"],
      screenshot: "shots/good.png",
    });
    assert.equal(good.ok, true, JSON.stringify(good));
    assert.equal(good.consoleErrors.length, 0);
    assert.equal(good.desktop.overflowPx, 0);
    assert.equal(good.mobile.overflowPx, 0);
    assert.ok(
      existsSync(join(dir, "shots/good.png")),
      "screenshot written inside workspace",
    );

    await writeFile(
      join(dir, "bad.html"),
      `<!doctype html><html><head><title>Bad</title><style>body{margin:0}#wide{width:1600px;height:40px;display:block}</style></head>
      <body><button id="wide">Overflow</button><script>console.error("boom");</script></body></html>`,
      "utf8",
    );
    const bad = await runVerifyArtifact(dir, {
      path: "bad.html",
      selectors: ["#wide", "#missing"],
      mustContain: ["EXPECTED_VALUE"],
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.consoleErrors.length, 1);
    assert.ok(bad.mobile.overflowPx > 100);
    assert.ok(bad.desktop.clipped.some((c) => c.includes("#missing:missing")));
    assert.deepEqual(bad.missingText, ["EXPECTED_VALUE"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("verify_artifact parses PDF reports for searchable text, provenance, and corrupt/blank controls", async () => {
  const dir = await mkdtemp(join(tmpdir(), "uad-vtool-pdf-"));
  try {
    // Reuse Quality Lab's reference PDF report builder to verify real Chromium-generated PDF
    const pdfTask = selectTasks({ split: "dev", ids: ["pdf-report-dev"] })[0];
    const { setupMeta } = await pdfTask.setup(dir);
    await pdfTask.referenceSolution(dir, setupMeta);
    const good = await runVerifyArtifact(dir, {
      path: "report.pdf",
      mustContain: ["SRC-101", "3000", "EUR"],
    });
    assert.equal(good.ok, true, JSON.stringify(good));
    assert.ok(good.pageCount >= 1);
    assert.equal(good.blankPages.length, 0);
    assert.equal(good.searchable, true);

    await writeFile(join(dir, "corrupt.pdf"), "not a pdf", "utf8");
    const bad = await runVerifyArtifact(dir, { path: "corrupt.pdf" });
    assert.equal(bad.ok, false);
    assert.ok(bad.issues.some((s) => /invalid PDF/i.test(s)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("verify-tool.mjs works as a standalone CLI returning JSON and exit code 0/1", async () => {
  const parsed = parseVerifyCliArgs([
    "out.html",
    "--must",
    "Total",
    "--selector",
    "#kpi",
    "--screenshot",
    "p.png",
  ]);
  assert.equal(parsed.path, "out.html");
  assert.deepEqual(parsed.mustContain, ["Total"]);
  assert.deepEqual(parsed.selectors, ["#kpi"]);
  assert.equal(parsed.screenshot, "p.png");

  const dir = await mkdtemp(join(tmpdir(), "uad-vtool-cli-"));
  try {
    await writeFile(
      join(dir, "ok.json"),
      JSON.stringify([
        { k: "a", v: 10 },
        { k: "b", v: 25 },
      ]),
      "utf8",
    );
    const script = resolve("desktop/verify-tool.mjs");
    const { stdout } = await execFileAsync(process.execPath, [
      script,
      "ok.json",
      "--cwd",
      dir,
      "--must",
      "25",
    ]);
    const report = JSON.parse(stdout);
    assert.equal(report.ok, true);
    assert.equal(report.numericColumns.v.sum, 35);

    let failedCode = 0;
    try {
      await execFileAsync(process.execPath, [
        script,
        "ok.json",
        "--cwd",
        dir,
        "--must",
        "MISSING_TOKEN",
      ]);
    } catch (e) {
      failedCode = e.code;
    }
    assert.equal(failedCode, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
