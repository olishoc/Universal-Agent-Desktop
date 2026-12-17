// Hybrid recall (meaning + keywords + code symbols) and structured decision memory.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryStore } from "../desktop/memory.mjs";

function fresh() {
  const root = mkdtempSync(join(tmpdir(), "uad-mem-"));
  return { root, m: memoryStore(root), cwd: "/work/project" };
}

test("exact code symbols are recalled even when the wording shares no meaning", () => {
  const { root, m, cwd } = fresh();
  try {
    m.capture(
      cwd,
      "s1",
      "How do we deploy the website to production?",
      "Run npm run build, then rsync the dist folder and restart nginx.",
    );
    m.capture(
      cwd,
      "s1",
      "Where is the queue worker?",
      "The retry loop lives in processJobV2 inside worker/queue.mjs and backs off exponentially.",
    );
    m.capture(
      cwd,
      "s1",
      "Set up the database schema",
      "Created users, sessions and invoices tables with an index on email.",
    );
    const hits = m.search(cwd, "processJobV2 throws on empty payloads", "s2");
    assert.ok(hits.length >= 1);
    assert.match(hits[0].body, /processJobV2/);
    assert.equal(hits[0].symbol, true);
    assert.ok(
      m
        .recall(cwd, "s2", "processJobV2 throws on empty payloads")
        .some((r) => /processJobV2/.test(r.body)),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("decisions, constraints and next steps are stored as fields and recalled compactly", () => {
  const { root, m, cwd } = fresh();
  try {
    const answer =
      "I compared both parsers and rewrote the date handling.\nDecision: store all dates as ISO 8601 strings\nConstraint: Safari 16 must keep working\nNext: add a Safari regression test\n" +
      "Long explanation follows. ".repeat(20);
    m.capture(cwd, "s1", "Why does the login page crash on Safari?", answer);
    const [item] = m.list(cwd);
    assert.equal(item.fields.decision, "store all dates as ISO 8601 strings");
    assert.equal(item.fields.constraint, "Safari 16 must keep working");
    assert.equal(item.fields.next, "add a Safari regression test");
    const [hit] = m.recall(
      cwd,
      "s2",
      "the login page crash in Safari browser again",
    );
    assert.ok(hit, "related memory should be recalled");
    assert.match(hit.body, /decision: store all dates as ISO 8601 strings/);
    assert.ok(
      hit.body.length < item.body.length,
      "recall should prefer the compact structured form",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("recall stays within its budget, skips duplicates and ignores empty prompts", () => {
  const { root, m, cwd } = fresh();
  try {
    for (let i = 0; i < 12; i++)
      m.capture(
        cwd,
        "s1",
        `Tune the render loop step ${i}`,
        `Adjusted renderLoop frame pacing for step ${i}: ` +
          "details ".repeat(90),
      );
    const out = m.recall(cwd, "s2", "renderLoop frame pacing");
    assert.ok(out.length >= 1 && out.length <= 4);
    assert.ok(out.reduce((n, r) => n + r.body.length, 0) <= 1800);
    assert.equal(new Set(out.map((r) => r.body)).size, out.length);
    assert.deepEqual(m.search(cwd, "   ", "s2"), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("tokens in answers are never written to memory", () => {
  const { root, m, cwd } = fresh();
  try {
    m.capture(
      cwd,
      "s1",
      "Configure the GitHub upload",
      "Use the token ghp_abcdefghijklmnopqrstu1234 for pushes to the release repo.",
    );
    m.capture(
      cwd,
      "s1",
      "Configure the deploy key",
      "The key is github_pat_11ABCDEFG0123456789_secret and lives in CI.",
    );
    assert.equal(m.list(cwd).length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("skips transient boilerplate captures and respects lean recall budget", () => {
  const { root, m, cwd } = fresh();
  try {
    m.capture(
      cwd,
      "s1",
      "Continue from where the conversation stopped (rate limit)",
      "Resumed the job successfully.",
    );
    m.capture(
      cwd,
      "s1",
      "Supergoal round 3. Carry on.",
      "Checked logs and continued.",
    );
    m.capture(cwd, "s1", "test", "Received and ready.");
    m.capture(
      cwd,
      "s1",
      "Run the structural sweep",
      "Launched 18 runs.\nSUPERGOAL: WAIT 5 — running CalculiX",
    );
    assert.equal(m.list(cwd).length, 0);

    for (let i = 0; i < 6; i++)
      m.capture(
        cwd,
        "s1",
        `Optimize cachePipeline step ${i}`,
        `Updated cachePipeline stage ${i} with ` + "metrics ".repeat(70),
      );
    const leanHits = m.recall(
      cwd,
      "s2",
      "cachePipeline stage\n\nSupergoal protocol (Pi Desktop runs you in rounds): extra noise",
      1100,
      3,
    );
    assert.ok(leanHits.length >= 1 && leanHits.length <= 3);
    assert.ok(leanHits.reduce((n, r) => n + r.body.length, 0) <= 1100);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
