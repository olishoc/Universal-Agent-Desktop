import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isLocalModel,
  pickLocalModel,
  runLocalWorker,
} from "../desktop/local-worker.mjs";
import http from "node:http";
import { reviewerTool } from "../desktop/review.mjs";
import {
  implementationTool,
  applyAllWorktrees,
  listWorktrees,
} from "../desktop/worktrees.mjs";

test("runLocalWorker executes real Pi SDK createAgentSession against a loopback OpenAI endpoint", async (t) => {
  let requests = 0;
  const srv = http.createServer((req, res) => {
    requests++;
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const chunk = (delta, finish = null) =>
        `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "mock-local", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      res.write(chunk({ role: "assistant", content: "LOCAL_SDK_OK" }));
      res.write(chunk({}, "stop"));
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => srv.close(r)));
  const port = srv.address().port;
  const dir = await mkdtemp(join(tmpdir(), "uad-lw-sdk-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const pi =
    await import("../node_modules/@earendil-works/pi-coding-agent/dist/bundle/index.js");
  const modelsPath = join(dir, "models.json");
  const model = {
    id: "mock-local",
    name: "Mock Local",
    api: "openai-completions",
    provider: "swift",
    baseUrl: `http://127.0.0.1:${port}/v1`,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32768,
    maxTokens: 2048,
  };
  await writeFile(
    modelsPath,
    JSON.stringify({
      providers: {
        swift: {
          api: model.api,
          baseUrl: model.baseUrl,
          apiKey: "test-key",
          models: [{ id: model.id }],
        },
      },
    }),
  );
  const runtime = await pi.ModelRuntime.create({
    modelsPath,
    authPath: join(dir, "auth.json"),
    modelsStorePath: join(dir, "catalog"),
  });
  const out = await runLocalWorker({
    pi,
    runtime,
    model,
    task: "Say ok",
    cwd: dir,
    edit: false,
    lean: true,
    tier: "fast",
  });
  assert.equal(out.trim(), "LOCAL_SDK_OK");
  assert.equal(requests, 1);
});

test("pickLocalModel keeps local lead model and prefers parallel swift/qwen4-team for cloud leads", () => {
  const avail = new Map([
    [
      "openai/gpt-6.3-astra",
      {
        provider: "openai",
        id: "gpt-6.3-astra",
        baseUrl: "https://api.openai.com/v1",
      },
    ],
    [
      "swift/qwen4-gufo",
      {
        provider: "swift",
        id: "qwen4-gufo",
        baseUrl: "http://127.0.0.1:18418/v1",
      },
    ],
    [
      "swift/qwen4-team",
      {
        provider: "swift",
        id: "qwen4-team",
        baseUrl: "http://127.0.0.1:18418/v1",
      },
    ],
    [
      "lmstudio/qwen3-0.6b",
      {
        provider: "lmstudio",
        id: "qwen3-0.6b",
        baseUrl: "http://192.168.80.1:1234/v1",
      },
    ],
  ]);
  assert.equal(isLocalModel(avail.get("openai/gpt-6.3-astra")), false);
  assert.equal(isLocalModel(avail.get("swift/qwen4-team")), true);
  assert.equal(isLocalModel(avail.get("lmstudio/qwen3-0.6b")), true);

  for (const id of ["muse-glimmer", "muse-glimmer-team"]) {
    const key = `swift/${id}`;
    avail.set(key, {
      provider: "swift",
      id,
      baseUrl: "http://127.0.0.1:18418/v1",
    });
    assert.equal(pickLocalModel(avail, key)?.key, key);
  }
  // Cloud lead -> picks parallel swift/qwen4-team
  assert.equal(
    pickLocalModel(avail, "openai/gpt-6.3-astra")?.key,
    "swift/qwen4-team",
  );
  // Local lead already loaded (qwen4-gufo) -> keeps it instead of triggering unload/reload
  assert.equal(
    pickLocalModel(avail, "swift/qwen4-gufo")?.key,
    "swift/qwen4-gufo",
  );
  avail.delete("swift/qwen4-team");
  assert.equal(
    pickLocalModel(avail, "openai/gpt-6.3-astra")?.key,
    "swift/muse-glimmer-team",
  );
});

test("consult supports parallel multi-perspective local workers running concurrently", async () => {
  const statuses = [];
  let inFlight = 0,
    peak = 0;
  const localRunner = async (prompt) => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 40));
    inFlight--;
    return "Findings for " + prompt.split("\n")[0];
  };
  const tool = reviewerTool(
    ["local"],
    process.cwd(),
    async () => {},
    (s) => statuses.push(s),
    true,
    localRunner,
  );
  assert.ok(tool);
  const res = await tool.execute("r1", {
    agent: "local",
    task: "Inspect auth handler",
    perspectives: ["security", "performance", "error handling"],
  });
  assert.equal(peak, 3, "all 3 local workers ran concurrently");
  assert.match(res.content[0].text, /local #1 \(security\)/);
  assert.match(res.content[0].text, /local #2 \(performance\)/);
  assert.match(res.content[0].text, /local #3 \(error handling\)/);
  assert.equal(statuses.filter((s) => s.status === "done").length, 3);
});

test(
  "implement_parallel runs 3 local workers simultaneously in isolated Git worktrees and merges cleanly",
  { skip: process.platform === "win32" },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "uad-local-team-"));
    const repo = join(dir, "repo");
    t.after(() => rm(dir, { recursive: true, force: true }));
    const g = (...a) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@e.invalid", ...a],
        { cwd: repo },
      );
    await import("node:fs/promises").then((fs) =>
      fs.mkdir(repo, { recursive: true }),
    );
    g("init", "-q");
    await writeFile(join(repo, "README.md"), "# Team Test\n");
    g("add", ".");
    g("commit", "-qm", "init");

    const statuses = [];
    let inFlight = 0,
      peak = 0;
    const localRunner = async (task, wtDir) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 45));
      const m = task.match(/FILE=(\S+)/);
      await writeFile(
        join(wtDir, m[1]),
        `// created by ${m[1]}\nexport const v = "${m[1]}";\n`,
      );
      inFlight--;
      return `Created ${m[1]}`;
    };

    const tool = implementationTool(
      ["local"],
      repo,
      async () => {},
      (s) => statuses.push(s),
      true,
      localRunner,
    );
    const res = await tool.execute("impl1", {
      tasks: [
        { agent: "local", task: "Create FILE=alpha.js" },
        { agent: "local", task: "Create FILE=beta.js" },
        { agent: "local", task: "Create FILE=gamma.js" },
      ],
    });

    assert.equal(
      peak,
      3,
      "all 3 local implementation workers ran simultaneously",
    );
    const reports = res.details.reports;
    assert.deepEqual(
      reports.map((r) => r.name),
      ["local #1", "local #2", "local #3"],
    );
    assert.ok(reports.every((r) => r.status === "changed"));
    assert.equal(statuses.filter((s) => s.status === "running").length, 3);

    const merged = await applyAllWorktrees(repo);
    assert.equal(merged.applied.length, 3);
    assert.equal(merged.failed.length, 0);
    assert.equal((await listWorktrees(repo)).length, 0);
    assert.match(await readFile(join(repo, "alpha.js"), "utf8"), /alpha\.js/);
    assert.match(await readFile(join(repo, "beta.js"), "utf8"), /beta\.js/);
    assert.match(await readFile(join(repo, "gamma.js"), "utf8"), /gamma\.js/);
  },
);
