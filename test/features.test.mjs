// Checks for features that screenshots cannot prove: semantic memory, worktree listing,
// signed-update rejection, CLI cancellation and the Antigravity argument limit.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { generateKeyPairSync, sign } from "node:crypto";
import { memoryStore } from "../desktop/memory.mjs";
import { listWorktrees } from "../desktop/worktrees.mjs";
import { runTurn } from "../desktop/cli.mjs";

const require = createRequire(import.meta.url);
const { parseSigned } = require("../desktop/updates.cjs");

test("automatic memory recalls past work by meaning, not wording", () => {
  const root = mkdtempSync(join(tmpdir(), "mem-"));
  try {
    const m = memoryStore(root),
      cwd = "/tmp/project";
    m.capture(
      cwd,
      "s1",
      "How do we deploy the website to production?",
      "Run npm run build, then rsync the dist folder to the web server and restart nginx.",
    );
    m.capture(
      cwd,
      "s1",
      "Why does the login page crash on Safari?",
      "The date parser used a non-standard format; ISO 8601 strings fixed the crash.",
    );
    m.capture(
      cwd,
      "s1",
      "Set up the database schema",
      "Created users, sessions and invoices tables with foreign keys and an index on email.",
    );
    assert.match(
      m.search(cwd, "publish our web app to the server", "s2")[0].body,
      /deploy/,
    );
    assert.match(
      m.search(cwd, "authentication screen breaks in Apple's browser", "s2")[0]
        .body,
      /Safari/,
    );
    assert.match(
      m.search(cwd, "tables for customers and billing", "s2")[0].body,
      /schema/,
    );
    assert.equal(
      m.search(cwd, "best pasta recipe with tomatoes", "s2").length,
      0,
    );
    // Recall skips the session the memory came from, and is stricter than search.
    assert.equal(
      m.recall(cwd, "s1", "publish our web app to the server").length,
      0,
    );
    assert.match(
      m.recall(cwd, "s2", "publish our web app to the server")[0].body,
      /deploy/,
    );
    // Asking not to be remembered stores nothing, with either apostrophe.
    m.capture(
      cwd,
      "s3",
      "Don't remember this: the staging hint is blue",
      "Understood, nothing about it will be kept.",
    );
    m.capture(
      cwd,
      "s3",
      "Don’t save this one either, it is private",
      "Understood, nothing about it will be kept.",
    );
    assert.equal(m.list(cwd).length, 3);
    m.forget(cwd, "all");
    assert.equal(m.list(cwd).length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("isolated worktrees are listed with their pending changes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wt-")),
    repo = join(dir, "repo"),
    tree = join(dir, "tree");
  const git = (cwd, ...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
      { cwd },
    );
  try {
    execFileSync("git", ["init", "-q", repo]);
    writeFileSync(join(repo, "a.txt"), "one\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "init");
    git(repo, "worktree", "add", "-q", "-b", "workspace/demo", tree);
    writeFileSync(join(tree, "a.txt"), "two\n");
    writeFileSync(join(tree, "b.txt"), "new\n");
    const list = await listWorktrees(repo);
    assert.equal(list.length, 1, "the main checkout is not listed");
    assert.equal(list[0].branch, "workspace/demo");
    assert.equal(list[0].files, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("updates are accepted only with a valid release signature", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const manifest = {
    product: "dev.pi.desktop",
    platform: "win32",
    arch: "x64",
    version: "0.3.0",
    sha256: "a".repeat(64),
    bytes: 1000,
    file: "Setup-0.3.0.exe",
  };
  const payload = JSON.stringify(manifest);
  const signature = sign(null, Buffer.from(payload), privateKey).toString(
    "base64",
  );
  assert.equal(
    parseSigned({ payload, signature }, "win32", publicKey).version,
    "0.3.0",
  );
  const tampered = payload.replace("0.3.0", "9.9.9");
  assert.throws(
    () => parseSigned({ payload: tampered, signature }, "win32", publicKey),
    /signature rejected/,
  );
  assert.throws(
    () => parseSigned({ payload, signature: "" }, "win32", publicKey),
    /signature rejected/,
  );
  // The embedded release key rejects a manifest signed by anyone else.
  assert.throws(
    () => parseSigned({ payload, signature }, "win32"),
    /signature rejected/,
  );
  // A correctly signed manifest for another platform is still refused.
  assert.throws(
    () => parseSigned({ payload, signature }, "linux", publicKey),
    /Invalid release manifest/,
  );
});

test("a cancelled CLI turn never starts, and oversized Antigravity handoffs are refused", () => {
  const base = {
    id: "default",
    level: "off",
    mode: "code",
    cwd: tmpdir(),
    system: "",
    on() {},
  };
  assert.throws(
    () =>
      runTurn({
        ...base,
        provider: "claude-code",
        prompt: "hi",
        signal: AbortSignal.abort(),
      }),
    { name: "AbortError" },
  );
  assert.throws(
    () =>
      runTurn({ ...base, provider: "antigravity", prompt: "x".repeat(280000) }),
    /prompt budget|not found/,
  );
});
