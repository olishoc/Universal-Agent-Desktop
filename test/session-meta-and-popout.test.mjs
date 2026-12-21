import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import {
  cleanAiTitle,
  smartFallbackTitle,
  normalizeFolder,
  detectSessionFolder,
  readSessionMeta,
  readHeadMeta,
  pickFastTitleModel,
} from "../desktop/session-meta.mjs";
import { delegateTasks } from "../desktop/delegate.mjs";

const require = createRequire(import.meta.url);
const { diffLocalPatchAsync } = require("../desktop/local-patch.cjs");

test("cleanAiTitle strips quotes, thinking blocks, prefixes and caps length", () => {
  assert.equal(
    cleanAiTitle('<think>hmm</think>\nTitle: "Fix UAD typing lag."'),
    "Fix UAD typing lag",
  );
  assert.equal(
    cleanAiTitle("one two three four five six seven eight nine ten eleven"),
    "one two three four five six seven eight nine",
  );
  assert.equal(cleanAiTitle('  \n  "   " '), "");
});

test("smartFallbackTitle strips boilerplate and supergoal protocol text", () => {
  const t = smartFallbackTitle(
    "Please help me fix the periodic lag when typing in Pi Desktop. Supergoal protocol (Pi Desktop runs you in rounds ...",
  );
  assert.equal(t, "Fix the periodic lag when typing in Pi");
  assert.ok(!/supergoal/i.test(t));
});

test("detectSessionFolder isolates test/scratch/probe sessions automatically", () => {
  assert.equal(
    detectSessionFolder({ cwd: "/tmp/uad-probe-123", prompt: "hello" }),
    "tests",
  );
  assert.equal(
    detectSessionFolder({
      cwd: "/home/me/pi-desktop",
      prompt: "[TEST] check hot swap",
    }),
    "tests",
  );
  assert.equal(
    detectSessionFolder({
      cwd: "/home/me/pi-desktop",
      prompt: "fix sidebar",
      explicitFolder: "Sandbox Runs",
    }),
    "sandbox-runs",
  );
  assert.equal(
    detectSessionFolder({
      cwd: "/home/me/pi-desktop",
      prompt: "improve team telemetry",
    }),
    "",
  );
  assert.equal(normalizeFolder("main"), "");
});

test("readSessionMeta and readHeadMeta round-trip folder and titleSource", async () => {
  const branch = [
    {
      type: "custom",
      customType: "uad-session-meta",
      data: { folder: "tests", titleSource: "auto" },
    },
    {
      type: "custom",
      customType: "uad-session-meta",
      data: { titleSource: "ai" },
    },
  ];
  assert.deepEqual(readSessionMeta(branch), {
    folder: "tests",
    titleSource: "ai",
  });

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "uad-meta-"));
  try {
    const file = path.join(tmp, "s.jsonl");
    fs.writeFileSync(
      file,
      branch.map((x) => JSON.stringify(x)).join("\n") + "\n",
      "utf8",
    );
    const meta = await readHeadMeta(file, fs.promises);
    assert.deepEqual(meta, { folder: "tests", titleSource: "ai" });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("pickFastTitleModel prefers cheap CLI/API models and skips single-slot swift", () => {
  const cli = new Map([
    ["claude-code/haiku", { provider: "claude-code", id: "haiku" }],
  ]);
  const api = new Map([
    ["swift/muse-glimmer", { provider: "swift", id: "muse-glimmer" }],
  ]);
  assert.equal(
    pickFastTitleModel({
      available: api,
      cliAvailable: cli,
      currentKey: "swift/muse-glimmer",
    })?.key,
    "claude-code/haiku",
  );
  assert.equal(
    pickFastTitleModel({
      available: api,
      cliAvailable: new Map(),
      currentKey: "swift/muse-glimmer",
    }),
    null,
  );
});

test("diffLocalPatchAsync detects edits/adds asynchronously and reuses cache on unchanged stamps", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "uad-async-diff-"));
  try {
    const src = path.join(root, "src");
    const app = path.join(root, "app");
    for (const base of [src, app]) {
      fs.mkdirSync(path.join(base, "build"), { recursive: true });
      fs.mkdirSync(path.join(base, "desktop"), { recursive: true });
      fs.writeFileSync(path.join(base, "build/app.js"), "v1");
      fs.writeFileSync(path.join(base, "build/app.css"), "c1");
      fs.writeFileSync(path.join(base, "desktop/main.cjs"), "m1");
    }
    const cache = new Map();
    const r0 = await diffLocalPatchAsync(src, app, undefined, cache);
    assert.equal(r0.count, 0);
    assert.equal(cache.size, 3);

    fs.writeFileSync(path.join(src, "build/app.js"), "v2"); // same size
    fs.writeFileSync(path.join(src, "desktop/new.mjs"), "n1");
    // Touch mtime slightly so cache invalidates deterministically.
    const future = new Date(Date.now() + 2000);
    fs.utimesSync(path.join(src, "build/app.js"), future, future);
    const r1 = await diffLocalPatchAsync(src, app, undefined, cache);
    assert.deepEqual(r1.changed, ["build/app.js", "desktop/new.mjs"]);
    assert.deepEqual(r1.added, ["desktop/new.mjs"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("delegateTasks emits rich live status metadata (role, target, task, startedAt)", async () => {
  const events = [];
  await delegateTasks({
    cwd: process.cwd(),
    mode: "review",
    cliLocator: () => true,
    tasks: [
      { target: "haiku", role: "advisor", task: "check the timing issue" },
    ],
    onStatus: (ev) => events.push(ev),
    cliRunner: async () => "done",
  });
  const start = events.find((e) => e.status === "running");
  const end = events.find((e) => e.status === "done");
  assert.equal(start?.role, "advisor");
  assert.match(String(start?.task || ""), /timing issue/);
  assert.ok(start?.startedAt > 0);
  assert.equal(end?.role, "advisor");
  assert.ok(typeof end?.ms === "number");
});

test("main.cjs, engine.mjs, and UI wire popouts, live intervention, test folder, and AI titles", () => {
  const mainSrc = fs.readFileSync("desktop/main.cjs", "utf8");
  const engineSrc = fs.readFileSync("desktop/engine.mjs", "utf8");
  const appSrc = fs.readFileSync("ui/app.jsx", "utf8");
  for (const sym of [
    "openPopout",
    "closePopout",
    "POPOUT_METHODS",
    "teamState",
    "teamSteer",
    "teamAsk",
    "setSessionFolder",
  ]) {
    assert.ok(mainSrc.includes(sym), `main.cjs missing ${sym}`);
  }
  for (const sym of [
    "set_session_title",
    "maybeAutoTitle",
    "setSessionFolder",
    "teamState",
    "teamSteer",
    "teamAsk",
    "teamLive",
  ]) {
    assert.ok(engineSrc.includes(sym), `engine.mjs missing ${sym}`);
  }
  assert.ok(appSrc.includes("PopoutView"), "app.jsx missing PopoutView");
  assert.ok(
    appSrc.includes("Test sessions"),
    "app.jsx missing Test sessions folder",
  );
  assert.ok(
    appSrc.includes("draftTimer"),
    "app.jsx missing debounced draftTimer",
  );
});
