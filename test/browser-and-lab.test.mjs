import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, stat, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  validateBrowseUrl,
  browserUseTool,
  closeBrowser,
} from "../desktop/browser-use.mjs";
import { labRecipes } from "../desktop/lab.mjs";

test(
  "web_browse guards unsafe URLs, inspects numbered #ref elements, clicks interactively, screenshots and exports PDF",
  { skip: process.platform === "win32", timeout: 45000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "uad-web-"));
    t.after(async () => {
      await closeBrowser();
      await rm(dir, { recursive: true, force: true });
    });
    await writeFile(
      join(dir, "demo.html"),
      `<!doctype html><html><body style="font-family:sans-serif;padding:24px">
      <h1>Interactive Demo</h1>
      <p id="status">Initial</p>
      <button id="btn" onclick="document.getElementById('status').textContent='Clicked!'">Run Test</button>
    </body></html>`,
    );

    // URL guard rejects private IPs, HTTP non-localhost, and project-escaping file:// paths
    await assert.rejects(
      () => validateBrowseUrl("http://example.com", dir),
      /localhost/i,
    );
    await assert.rejects(
      () => validateBrowseUrl("https://169.254.169.254/latest", dir),
      /Private/i,
    );
    await assert.rejects(
      () => validateBrowseUrl("file:///etc/passwd", dir),
      /inside/i,
    );
    assert.match(await validateBrowseUrl("demo.html", dir), /^file:\/\//);

    const tool = browserUseTool(dir, "code", { web: true });
    assert.ok(tool);

    const opened = await tool.execute("1", {
      action: "open",
      url: "demo.html",
    });
    const snap1 = JSON.parse(opened.content[0].text);
    assert.match(snap1.elements, /\[#1\] button "Run Test"/);
    assert.match(snap1.text, /Initial/);

    // Click by #ref number -> DOM updates dynamically
    const clicked = await tool.execute("2", {
      action: "click",
      ref: 1,
      waitMs: 150,
    });
    const snap2 = JSON.parse(clicked.content[0].text);
    assert.match(snap2.text, /Clicked!/);

    // Screenshot returns a native image block for vision models
    const shot = await tool.execute("3", {
      action: "screenshot",
      path: "shot.jpg",
    });
    assert.equal(shot.content[1].type, "image");
    assert.ok(shot.content[1].data.length > 500);
    assert.ok((await stat(join(dir, "shot.jpg"))).size > 500);

    // PDF export generates a valid PDF file
    const pdf = await tool.execute("4", { action: "pdf", path: "demo.pdf" });
    const pdfInfo = JSON.parse(pdf.content[0].text);
    assert.ok(pdfInfo.bytes > 2000);
    assert.ok((await stat(join(dir, "demo.pdf"))).size > 2000);
  },
);

test("labRecipes returns concise copy-pasteable commands for simulation and PDF tools", () => {
  const xf = labRecipes("xfoil");
  assert.match(xf.recipes.xfoil, /PLOP/);
  assert.match(xf.recipes.xfoil, /NACA 2412/);
  assert.match(xf.recipes.xfoil, /PACC/);
  const pdf = labRecipes("pdf");
  assert.match(pdf.recipes.pdf, /web_browse/);
  assert.match(pdf.recipes.pdf, /pymupdf/);
});
