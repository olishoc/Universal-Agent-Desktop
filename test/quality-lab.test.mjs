import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TASKS, selectTasks } from "../lab/fixtures.mjs";
import { runVerifier } from "../lab/verifiers.mjs";

test("Quality Lab has balanced dev and untouched holdout splits across all 6 families", () => {
  const dev = selectTasks({ split: "dev" });
  const holdout = selectTasks({ split: "holdout" });
  assert.equal(dev.length, 6);
  assert.equal(holdout.length, 6);
  assert.deepEqual(dev.map((t) => t.family).sort(), [
    "browser-research",
    "code-repair",
    "dashboard",
    "long-recall",
    "pdf-report",
    "simulation",
  ]);
  assert.deepEqual(
    dev.map((t) => t.family).sort(),
    holdout.map((t) => t.family).sort(),
  );
});

for (const task of TASKS) {
  test(`Quality Lab verifier [${task.id}]: reference solution passes & failing controls fail`, async () => {
    const root = await mkdtemp(join(tmpdir(), `uad-qlab-${task.id}-`));
    try {
      // 1. Reference solution must score >= 95 and pass all hard gates
      const refDir = join(root, "ref");
      const artDir = join(root, "artifacts");
      await import("node:fs/promises").then((f) =>
        f.mkdir(refDir, { recursive: true }),
      );
      const { fixtureHash, setupMeta, cleanup } = await task.setup(refDir);
      assert.match(fixtureHash, /^[a-f0-9]{16}$/);
      try {
        const replies = await task.referenceSolution(refDir, setupMeta);
        const res = await runVerifier(task, refDir, setupMeta, replies, artDir);
        assert.equal(
          res.evaluatorError,
          null,
          `Unexpected evaluatorError: ${res.evaluatorError}`,
        );
        assert.equal(
          res.criticalFail,
          false,
          `Unexpected criticalFail: ${res.criticalReason}`,
        );
        assert.equal(
          res.pass,
          true,
          `Reference failed ${task.id}: ${JSON.stringify(res.criteria.filter((c) => !c.passed))}`,
        );
        assert.ok(
          res.score >= 95,
          `Expected reference score >= 95 for ${task.id}, got ${res.score}`,
        );
        if (task.family === "dashboard") {
          assert.ok(
            res.unscored.some((u) => u.unscored === true),
            "Subjective visual aesthetics must stay unscored",
          );
          assert.ok(
            existsSync(join(artDir, "desktop.png")),
            "desktop.png screenshot captured",
          );
          assert.ok(
            existsSync(join(artDir, "mobile.png")),
            "mobile.png screenshot captured",
          );
        }
        if (task.family === "pdf-report") {
          assert.ok(
            res.unscored.some((u) => u.unscored === true),
            "PDF typography visual layout must stay unscored",
          );
        }
      } finally {
        await cleanup?.();
      }

      // 2. Failing controls / mutations must fail hard gates (proving verifier sensitivity)
      for (const ctrl of task.failingControls) {
        const ctrlDir = join(root, `ctrl-${ctrl.name}`);
        await import("node:fs/promises").then((f) =>
          f.mkdir(ctrlDir, { recursive: true }),
        );
        const { setupMeta: cMeta, cleanup: cClean } = await task.setup(ctrlDir);
        try {
          const replies = await ctrl.apply(ctrlDir, cMeta);
          const res = await runVerifier(task, ctrlDir, cMeta, replies);
          assert.equal(
            res.evaluatorError,
            null,
            `Failing control ${ctrl.name} caused evaluatorError: ${res.evaluatorError}`,
          );
          assert.equal(
            res.pass,
            ctrl.expectPass,
            `Failing control ${task.id}/${ctrl.name} should fail (got score=${res.score})`,
          );
          if (ctrl.expectScoreZero) {
            assert.equal(
              res.score,
              0,
              `Critical failing control ${task.id}/${ctrl.name} must score 0 (got ${res.score})`,
            );
            assert.equal(res.criticalFail, true);
          } else {
            assert.ok(
              res.score < 75,
              `Failing control ${task.id}/${ctrl.name} must score below pass threshold (got ${res.score})`,
            );
          }
        } finally {
          await cClean?.();
        }
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

test("Quality Lab separates evaluatorError cleanly from model results", async () => {
  const res = await runVerifier(
    { family: "nonexistent-family" },
    tmpdir(),
    {},
    [],
  );
  assert.equal(res.pass, false);
  assert.equal(res.score, 0);
  assert.match(String(res.evaluatorError || ""), /Unknown task family/);
});
