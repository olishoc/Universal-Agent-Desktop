import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertLocalPath } from "../desktop/resolve-path.cjs";
import { createServer } from "node:http";
import {
  closeBrowser,
  browserUseTool,
  checkRequest,
  validateBrowseUrl,
} from "../desktop/browser-use.mjs";
import { updates } from "../desktop/updates.cjs";

test("local resource policy rejects network paths without I/O, retains WSL and drives", () => {
  for (const path of [
    "file://example.invalid/share/a.png",
    "//example.invalid/share",
    "\\\\example.invalid\\share",
    "file:////example.invalid/share",
    "file://wsl.localhost.invalid/share",
    "\\\\?\\UNC\\example.invalid\\share",
  ])
    assert.throws(() => assertLocalPath(path), /blocked/);
  for (const path of [
    "C:\\Users\\photo.png",
    "file:///C:/Users/photo.png",
    "\\\\wsl$\\Ubuntu\\home",
    "file://wsl.localhost/Ubuntu/home",
  ])
    assert.doesNotThrow(() => assertLocalPath(path));
});
test("browser decisions use parsed IPs, including later requests and DNS, not domain prefixes", async () => {
  const root = new URL("https://example.org");
  for (const host of [
    "fda.gov",
    "fcc.gov",
    "fdic.gov",
    "[2606:4700:4700::1111]",
  ])
    await validateBrowseUrl("https://" + host);
  for (const host of [
    "[::1]",
    "[fd00::1]",
    "[fe80::1]",
    "[::ffff:127.0.0.1]",
    "127.0.0.1",
    "192.168.1.2",
  ])
    await assert.rejects(validateBrowseUrl("https://" + host), /Private/);
  await assert.rejects(
    checkRequest("https://other.invalid", null, root, async () => [
      { address: "8.8.8.8" },
      { address: "::1" },
    ]),
    /Private/,
  );
  await assert.rejects(
    checkRequest("http://localhost:8000", null, root),
    /blocked/,
  );
});
test("denial ends browser actions before browser launch or file access", async () => {
  const seen = [];
  const tool = browserUseTool(
    process.cwd(),
    "code",
    { web: true },
    (key, args) => {
      seen.push([key, args.action]);
      throw Error("denied");
    },
  );
  for (const action of ["open", "type", "click", "pdf", "screenshot"])
    await assert.rejects(
      tool.execute("id", { action, path: "report.pdf" }),
      /denied/,
    );
  assert.equal(seen.length, 5);
});
test(
  "sandbox blocks a redirect to another loopback origin before contact",
  { timeout: 20000 },
  async (t) => {
    let hits = 0;
    async function listen(handler) {
      const server = createServer(handler);
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      t.after(() => {
        server.closeAllConnections();
        server.close();
      });
      return `http://127.0.0.1:${server.address().port}`;
    }
    const dest = await listen((req, res) => {
      hits++;
      res.end("unexpected");
    });
    const url = await listen((req, res) => {
      res.writeHead(302, { Location: dest });
      res.end();
    });
    t.after(closeBrowser);
    const tool = browserUseTool(process.cwd(), "code", { web: true });
    await assert.rejects(
      tool.execute("id", { action: "open", url }),
      /BLOCKED_BY_CLIENT/,
    );
    assert.equal(hits, 0);
  },
);
test("unverified manifests never populate the update button", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "uad-release-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const feed = join(dir, "Workspace Updates");
  await mkdir(feed);
  const channel = updates(
    { getPath: () => dir, getVersion: () => "0.0.1", isPackaged: true },
    () => {},
  );
  await writeFile(join(feed, `latest-${process.platform}-x64.json`), "{}");
  await channel.check();
  assert.equal(channel.stagedUpdate(), null);
  assert.throws(() => channel.armUpdate("9.9.9"), /Verified update/);
});
