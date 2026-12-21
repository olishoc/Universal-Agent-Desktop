import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  PATCH_SCRIPT,
  isValidSource,
  diffLocalPatch,
  olderSource,
  stageLocalPatch,
  writePatchScript,
  writePatchJob,
  localPatch,
} = require("../desktop/local-patch.cjs");

function mkFixture(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

test("isValidSource requires build/app.js, build/app.css and desktop/main.cjs", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "uad-lp-"));
  try {
    assert.equal(isValidSource(tmp), false);
    mkFixture(tmp, { "build/app.js": "a", "build/app.css": "b" });
    assert.equal(isValidSource(tmp), false);
    mkFixture(tmp, { "desktop/main.cjs": "c" });
    assert.equal(isValidSource(tmp), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("diffLocalPatch detects modified and added files inside build/ and desktop/ only", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "uad-diff-"));
  try {
    const src = path.join(root, "src");
    const app = path.join(root, "app");
    const base = {
      "build/app.js": "console.log(1);",
      "build/app.css": "body{}",
      "desktop/main.cjs": "main();",
      "desktop/adaptive.mjs": "export const a = 1;",
    };
    mkFixture(src, { ...base, "README.md": "ignored" });
    mkFixture(app, { ...base, "README.md": "different", "package.json": "{}" });
    assert.equal(diffLocalPatch(src, app).count, 0);

    // Same-size content edit + new file must both be detected.
    mkFixture(src, {
      "desktop/adaptive.mjs": "export const a = 2;",
      "desktop/local-patch.cjs": "module.exports={};",
    });
    const diff = diffLocalPatch(src, app);
    assert.deepEqual(diff.changed, [
      "desktop/adaptive.mjs",
      "desktop/local-patch.cjs",
    ]);
    assert.deepEqual(diff.added, ["desktop/local-patch.cjs"]);
    assert.equal(diff.count, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("writePatchScript emits self-contained JSON-driven PowerShell script with rollback and verification", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "uad-ps-"));
  try {
    const file = writePatchScript(tmp);
    const body = fs.readFileSync(file, "utf8");
    assert.equal(body, PATCH_SCRIPT);
    assert.match(body, /local-patch-job\.json/);
    assert.match(body, /\$PSScriptRoot/);
    assert.match(body, /Stop-AppProcesses/);
    assert.match(body, /Swap-Dirs/);
    assert.match(body, /Get-Sha256/);
    assert.match(body, /Rolling back from backup/);
    assert.doesNotMatch(
      body,
      /\$env:PATCH_SRC|\$env:PATCH_APP|\$env:PATCH_BACKUP|\$env:PATCH_READY/,
    );
    assert.doesNotMatch(body, /\/home\/|C:\\Users\\/);
    const jobFile = writePatchJob(tmp, { pid: 123, count: 2 });
    assert.deepEqual(JSON.parse(fs.readFileSync(jobFile, "utf8")), {
      pid: 123,
      count: 2,
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("stageLocalPatch copies build/ and desktop/ and verifies SHA-256 hashes", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "uad-stage-"));
  try {
    const src = path.join(root, "src");
    const staging = path.join(root, "staging");
    mkFixture(src, {
      "build/app.js": "app-js-v2",
      "build/app.css": "app-css-v2",
      "desktop/main.cjs": "main-v2",
      "desktop/local-patch.cjs": "lp-v2",
      "desktop/extra.mjs": "extra-v2",
      "ignored.txt": "nope",
    });
    const out = stageLocalPatch(src, staging);
    assert.equal(out.files, 5);
    assert.deepEqual(Object.keys(out.verify).sort(), [
      "build/app.css",
      "build/app.js",
      "desktop/local-patch.cjs",
      "desktop/main.cjs",
    ]);
    assert.equal(
      fs.readFileSync(path.join(staging, "desktop/extra.mjs"), "utf8"),
      "extra-v2",
    );
    assert.equal(fs.existsSync(path.join(staging, "ignored.txt")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("localPatch refuses apply outside installed Windows runtime", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "uad-lp-nonwin-"));
  try {
    const events = [];
    const mockApp = { isPackaged: false, getPath: () => tmp };
    const lp = localPatch(mockApp, (ev, data) => events.push({ ev, data }));
    const st = await lp.check();
    assert.equal(st.installed, false);
    assert.equal(st.ready, false);
    await assert.rejects(
      () => lp.apply(),
      /only available in the installed Windows app/i,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("a source folder older than the installed app is never offered as an update", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "uad-older-"));
  try {
    const src = path.join(root, "src");
    const app = path.join(root, "app");
    const versions = async (source, running) => {
      mkFixture(src, { "package.json": JSON.stringify({ version: source }) });
      mkFixture(app, { "package.json": JSON.stringify({ version: running }) });
      return olderSource(src, app);
    };
    assert.match(await versions("0.2.32", "0.2.33"), /0\.2\.32 is older/);
    assert.match(await versions("0.2.9", "0.2.10"), /older/);
    assert.equal(await versions("0.2.33", "0.2.33"), "");
    assert.equal(await versions("0.2.34", "0.2.33"), "");
    fs.rmSync(path.join(src, "package.json"));
    assert.equal(await olderSource(src, app), "");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
