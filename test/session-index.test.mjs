import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  appendFile,
  rm,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSession, sessionIndex } from "../desktop/session-index.mjs";
import { tailStart } from "../desktop/tail.mjs";
import { slowCommand, guardTools } from "../desktop/tool-guard.mjs";
import {
  dayGroups,
  rankChoices,
  splitAttachments,
} from "../ui/session-groups.mjs";
import { readStartup, writeStartup } from "../desktop/startup-cache.mjs";
const require = createRequire(import.meta.url);
const { lineReader } = require("../desktop/lines.cjs");
const { pruneBackups } = require("../desktop/local-patch.cjs");

const line = (o) => JSON.stringify(o) + "\n";
const head = (id) =>
  line({
    type: "session",
    id,
    cwd: "/work",
    timestamp: "2026-12-01T10:00:00Z",
  });
const msg = (role, text, extra = {}) =>
  line({
    type: "message",
    timestamp: "2026-12-01T10:00:01Z",
    message: {
      role,
      content: [{ type: "text", text }],
      timestamp: 1000,
      ...extra,
    },
  });

test("session index reads titles, folders and unfinished turns, and only re-reads changed files", async () => {
  const root = await mkdtemp(join(tmpdir(), "uad-index-"));
  try {
    const dir = join(root, "sessions"),
      file = join(root, "cache", "sessions.json");
    await mkdir(join(dir, "a"), { recursive: true });
    const one = join(dir, "a", "1.jsonl");
    await writeFile(
      one,
      head("one") +
        msg("user", "first prompt") +
        msg("assistant", "done", { provider: "openai", stopReason: "stop" }),
    );
    await writeFile(
      join(dir, "a", "2.jsonl"),
      head("two") +
        msg("user", "q") +
        msg("assistant", "", { stopReason: "aborted" }) +
        line({
          type: "custom",
          customType: "uad-session-meta",
          data: { folder: "tests" },
        }),
    );
    await writeFile(join(dir, "a", "broken.jsonl"), "{not json\n");
    const index = sessionIndex({ dir, file });
    const by = Object.fromEntries((await index.list()).map((s) => [s.id, s]));
    assert.deepEqual(Object.keys(by).sort(), ["one", "two"]);
    assert.equal(by.one.first, "first prompt");
    assert.equal(by.one.stalled, null);
    assert.equal(by.one.provider, "openai");
    assert.equal(by.two.folder, "tests");
    assert.equal(by.two.stalled.byUser, true);
    await index.settled();
    const saved = JSON.parse(await readFile(file, "utf8"));
    saved.files.find(([p]) => p === one)[1].info.name = "from cache";
    await writeFile(file, JSON.stringify(saved));
    const again = sessionIndex({ dir, file });
    assert.equal(
      (await again.list()).find((s) => s.id === "one").name,
      "from cache",
    );
    await appendFile(one, msg("user", "more"));
    const fresh = (await again.list()).find((s) => s.id === "one");
    assert.equal(fresh.name, undefined);
    assert.equal(fresh.count, 3);
    assert.deepEqual(fresh.stalled, { waiting: true });
    assert.match(await again.text(one), /first prompt.*more/s);
    await again.settled();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("tool results are counted without being parsed", () => {
  const raw =
    head("x") +
    msg("user", "go") +
    '{"type":"message","id":"r","message":{"role":"toolResult","content":[{"broken\n';
  const s = parseSession(raw);
  assert.equal(s.count, 2);
  assert.deepEqual(s.stalled, { waiting: true });
});
test("one endless turn cannot defeat the row limit", () => {
  const rows = [
    { role: "user" },
    ...Array.from({ length: 33000 }, (_, i) => ({
      role: i % 2 ? "toolResult" : "assistant",
    })),
  ];
  const start = tailStart(rows, 80);
  assert.ok(rows.length - start <= 80);
  assert.equal(rows[start].role, "assistant");
  const near = [
    ...rows,
    { role: "user" },
    ...Array(100).fill({ role: "assistant" }),
  ];
  assert.equal(near[tailStart(near, 80)].role, "user");
  assert.equal(tailStart(rows.slice(0, 50), 80), 0);
});
test("pipe reader joins split lines and stays linear on large messages", () => {
  const got = [];
  const r = lineReader((l) => got.push(l));
  r.push('{"a"');
  r.push(':1}\r\n\n{"b":2}\n{"c"');
  r.push(":3}");
  assert.deepEqual(got, ['{"a":1}', '{"b":2}']);
  r.end();
  assert.equal(got[2], '{"c":3}');
  const chunk = "x".repeat(65536),
    at = performance.now();
  for (let i = 0; i < 1000; i++) r.push(chunk);
  r.push("\n");
  assert.equal(got[3].length, 65536000);
  assert.ok(performance.now() - at < 3000);
});
test("guard stops whole-disk searches and long blocking runs, not ordinary ones", async () => {
  for (const c of [
    'find / -name "x*" 2>/dev/null | head',
    "ls a; find / -iname y",
    "find /mnt/c -name z",
    "grep -rn foo /",
    "sudo find / -name q",
  ])
    assert.equal(slowCommand(c)?.kind, "crawl", c);
  for (const c of [
    "find . -name x",
    "find /home/me/p -name x",
    "find / -xdev -name x",
    "find / -maxdepth 3 -name x",
    "grep -rn foo src",
    "grep -n / file",
    "timeout 60 make",
  ])
    assert.equal(slowCommand(c, true), null, c);
  assert.equal(
    slowCommand("cd a && timeout 900 python t.py", true).kind,
    "long",
  );
  assert.equal(slowCommand("timeout 15m python t.py", true).kind, "long");
  assert.equal(slowCommand("timeout 900 python t.py", false), null);
  let ran = 0;
  const [bash] = guardTools(
    [
      { name: "bash", execute: async () => (ran++, { content: [] }) },
      { name: "run_background", execute() {} },
    ],
    () => {},
  );
  await assert.rejects(
    bash.execute(1, { command: "timeout 900 make" }),
    /run_background/,
  );
  await bash.execute(2, { command: "timeout 900 make" });
  await assert.rejects(
    bash.execute(3, { command: "find / -name x" }),
    /whole disk/,
  );
  assert.equal(ran, 1);
});
test("old update copies are pruned, recent and unrelated folders stay", async () => {
  const root = await mkdtemp(join(tmpdir(), "uad-prune-"));
  try {
    const names = [
      "patch-backup-20260101-000001",
      "patch-backup-20260102-000001",
      "patch-backup-20260103-000001",
      "patch-staging-20260101-000001",
      "runtime-backup-20260101-000001",
      "runtime",
      "patch-backup-mine",
    ];
    for (const n of names) await mkdir(join(root, n));
    assert.deepEqual(await pruneBackups(root), []);
    assert.deepEqual(
      (await pruneBackups(root, { now: Date.now() + 7200000 })).sort(),
      ["patch-backup-20260101-000001", "patch-staging-20260101-000001"],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("sidebar groups by day and attachments fold out of the message", () => {
  const now = new Date(2026, 11, 21, 15).getTime(),
    day = 86400000;
  assert.deepEqual(
    dayGroups(
      [0, 1, 3, 20, 90].map((d) => ({ modified: now - d * day })),
      now,
    ).map((g) => g.name),
    ["Today", "Yesterday", "This week", "This month", "Older"],
  );
  assert.deepEqual(
    splitAttachments(
      "Look\n\n--- Attached file: a.txt ---\nhello\nthere\n--- End attachment ---",
    ),
    { body: "Look", files: [{ name: "a.txt", content: "hello\nthere" }] },
  );
  assert.equal(splitAttachments("plain  text ").body, "plain  text ");
});
test("startup cache survives a missing or damaged file", async () => {
  const root = await mkdtemp(join(tmpdir(), "uad-start-")),
    file = join(root, "c", "s.json");
  try {
    assert.deepEqual(await readStartup(file), { agy: [], tools: null });
    await writeStartup(file, {
      agy: [{ id: "a", name: "A" }, null],
      tools: { git: "/usr/bin/git" },
    });
    assert.deepEqual(await readStartup(file), {
      agy: [{ id: "a", name: "A" }],
      tools: { git: "/usr/bin/git" },
    });
    await writeFile(file, "{");
    assert.equal((await readStartup(file)).tools, null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a history match never outranks a session whose title matches", () => {
  const items = [
    { id: "history", label: "How does the supervisor work" },
    { id: "inside", label: "Please call your supervisor" },
    { id: "prefix", label: "Call your supervisor when necessary" },
    { id: "keyword", label: "Other", keywords: "call your bank" },
    { id: "none", label: "Unrelated" },
  ];
  const ids = (q, m) => rankChoices(items, q, m).map((item) => item.id);
  assert.deepEqual(ids("call your", ["history", "prefix"]), [
    "prefix",
    "inside",
    "keyword",
    "history",
  ]);
  assert.deepEqual(
    ids("", []),
    items.map((item) => item.id),
  );
});
