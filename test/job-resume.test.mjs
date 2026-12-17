import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { backgroundTool, cancelBackground } from "../desktop/background.mjs";
import { watchReady } from "../desktop/wake.mjs";
import { wakeConfig } from "../ui/tasks.mjs";
import { plan } from "../ui/supergoal.mjs";
for (const state of ["success", "failure", "cancel"])
  test("regular chat job: " + state, async (t) => {
    const cwd = await mkdtemp(join(tmpdir(), "uad-run-"));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const job = {};
    let accepted = false;
    const shell = {
      name: "bash",
      async execute(id, args, signal) {
        assert.ok(accepted);
        if (state === "failure") throw Error("failed build");
        if (state === "cancel")
          await new Promise((_, reject) =>
            signal.addEventListener("abort", () => reject(Error("Stopped"))),
          );
        return { content: [{ text: "built" }] };
      },
    };
    const tool = backgroundTool(cwd, job, shell, () => {
      accepted = true;
    });
    await tool.execute("one", { command: "build" });
    const goal = wakeConfig({
      ...job.background,
      cwd,
      id: "one",
      model: "local",
      mode: "code",
      goal: "verify",
    });
    const marker = goal.last.marker;
    if (state === "cancel") assert.ok(cancelBackground({ marker }));
    assert.equal(
      await watchReady({ id: "one", cwd, marker, until: Date.now() + 3000 }),
      true,
    );
    const body = await readFile(join(cwd, job.background.log), "utf8");
    assert.match(
      body,
      state === "cancel"
        ? /^STOPPED/
        : state === "success"
          ? /^EXIT OK\nbuilt/
          : /^FAILED\nfailed build/,
    );
    await assert.rejects(tool.execute("two", { command: "build" }), /limit/);
    assert.equal(
      plan({ ...goal, round: 1 }, { kind: "wait", minutes: 3 }).state,
      "done",
    );
  });
test("denying approval prevents job creation", async () => {
  const job = {};
  await assert.rejects(
    backgroundTool(".", job, { name: "bash" }, () => {
      throw Error("denied");
    }).execute("x", { command: "build" }),
    /denied/,
  );
  assert.equal(job.background, undefined);
});
