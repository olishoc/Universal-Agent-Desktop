// Visual check with the GPU on: screenshots of the start deck, lighting at two lamp positions,
// a conversation, the light theme, and a frame-rate / render-scale reading.
// Run from Windows: node test/look.mjs "<path to Pi Desktop.exe>" "<shots dir>"
import { _electron } from "playwright-core";
import { fixture } from "./fixture.mjs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
const f = await fixture();
const [binary, shots = "release/look"] = process.argv.slice(2);
await mkdir(shots, { recursive: true });
const app = await _electron.launch({
  args: [
    "--user-data-dir=" + join(f.home, "browser"),
    ...(!binary ? ["."] : []),
  ],
  executablePath: binary || undefined,
  env: f.env,
  timeout: 30000,
});
const errors = [];
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1500, 940),
  );
  const shot = (name) => page.screenshot({ path: join(shots, name + ".png") });
  await page.locator(".composer").waitFor();
  await page.keyboard.press("Control+,");
  await page.locator("input[type=number]").first().fill(String(f.port));
  await page.getByRole("button", { name: "Discover", exact: true }).click();
  await page.getByText("studio-test", { exact: true }).first().waitFor();
  await page.keyboard.press("Escape");
  await page.mouse.move(980, 260);
  await page.waitForTimeout(1600);
  await shot("1-start");
  await page.mouse.move(330, 700);
  await page.waitForTimeout(1600);
  await shot("2-start-lamp-left");
  const perf = await page.evaluate(
    () =>
      new Promise((done) => {
        let frames = 0;
        const t0 = performance.now();
        const c = document.querySelector(".light .bench");
        const count = () => {
          frames++;
          if (performance.now() - t0 < 2000) requestAnimationFrame(count);
          else {
            const gl = document.createElement("canvas").getContext("webgl2");
            const ext = gl?.getExtension("WEBGL_debug_renderer_info");
            done({
              raf: frames / 2,
              bench: [c.width, c.height],
              view: [innerWidth, innerHeight],
              dpr: devicePixelRatio,
              gpu: gl
                ? gl.getParameter(
                    ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER,
                  )
                : "none",
            });
          }
        };
        requestAnimationFrame(count);
      }),
  );
  console.log("render:", JSON.stringify(perf));
  const input = page.getByRole("textbox", { name: "Message" });
  await input.fill("Explain how this project is structured.");
  await input.press("Enter");
  await page.getByText("Streaming", { exact: true }).first().waitFor();
  await page.mouse.move(900, 120);
  await page.waitForTimeout(1500);
  await shot("3-conversation");
  await page
    .getByRole("button", { name: "Terminal" })
    .first()
    .click()
    .catch(() => {});
  await page.waitForTimeout(1200);
  await shot("4-terminal");
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "Appearance", exact: true }).click();
  await page.getByRole("button", { name: "light", exact: true }).click();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.keyboard.press("Control+n");
  await page.waitForTimeout(1500);
  await shot("5-light");
  // Formats: paths, a folder, a local page, web links and a local picture in a reply.
  const project = join(f.home, "Pi Workspace");
  await mkdir(join(project, "results"), { recursive: true });
  const png = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 520;
    c.height = 220;
    const g = c.getContext("2d");
    g.fillStyle = "#0d1526";
    g.fillRect(0, 0, 520, 220);
    g.strokeStyle = "#7fb2ff";
    g.lineWidth = 3;
    g.beginPath();
    for (let x = 0; x <= 500; x += 5)
      g.lineTo(
        10 + x,
        190 - 150 * Math.sin((x / 500) * 2.2) * Math.exp(-x / 900),
      );
    g.stroke();
    g.fillStyle = "#cfe0ff";
    g.font = "16px sans-serif";
    g.fillText("CL vs alpha (test chart)", 18, 28);
    return c.toDataURL("image/png").split(",")[1];
  });
  await writeFile(join(project, "chart.png"), Buffer.from(png, "base64"));
  await writeFile(join(project, "report.md"), "# Report\n");
  await writeFile(
    join(project, "viewer.html"),
    "<!doctype html><title>Viewer</title><body style='font:24px sans-serif;background:#123;color:#cde;padding:40px'>Local viewer page opened inside Workspace</body>",
  );
  await input.fill("formats test");
  await input.press("Enter");
  // The reply streams first and becomes a finished message (with its links and actions) at the end.
  await page
    .locator("article.assistant", { hasText: "Here is what I made" })
    .waitFor();
  await page.locator(".markdown .localPicture img").first().waitFor();
  await page
    .waitForFunction(
      () =>
        document.querySelector(".markdown .localPicture img")?.naturalWidth > 0,
      null,
      { timeout: 8000 },
    )
    .catch(() => errors.push("local picture did not load"));
  await page.waitForTimeout(800);
  await shot("6-formats");
  console.log(
    "links:",
    JSON.stringify(
      await page.evaluate(() =>
        [
          ...document.querySelectorAll(
            ".markdown .pathLink a, .markdown .webLink a, .markdown a[title^='Open in']",
          ),
        ].map((a) => a.textContent),
      ),
    ),
  );
  // Copy button: catch what the app writes, without touching the real clipboard.
  await app.evaluate(({ clipboard }) => {
    globalThis.copiedText = "";
    globalThis.copies = [];
    clipboard.writeText = (text) =>
      void (globalThis.copies.push(text), (globalThis.copiedText = text));
    clipboard.readText = () => globalThis.copiedText;
  });
  // Images change the layout and the transcript follows the newest line: let them load first.
  await page.waitForFunction(() =>
    [...document.images].every((i) => i.complete),
  );
  const reply = page
    .locator("article.assistant", { hasText: "Here is what I made" })
    .last();
  await reply.hover();
  // A DOM click: the chart image can shift the layout between hover and a pointer click.
  await reply
    .getByRole("button", { name: "Copy", exact: true })
    .evaluate((b) => b.click());
  let copied = "";
  for (let i = 0; i < 30 && !copied; i++) {
    await page.waitForTimeout(100);
    copied = await app.evaluate(() => globalThis.copiedText);
  }
  console.log(
    "copy:",
    copied.startsWith("Here is what I made")
      ? "ok"
      : "FAILED: " +
          JSON.stringify({
            copied: copied.slice(0, 60),
            calls: await app.evaluate(() => globalThis.copies.length),
            article: (await reply.textContent()).slice(0, 60),
            toast: await page.locator(".toast").allTextContents(),
          }),
  );
  await page
    .getByText("viewer.html", { exact: true })
    .evaluate((a) => a.click());
  await page.waitForTimeout(2200);
  await shot("7-html-in-browser");
  console.log(
    "browser:",
    await app.evaluate(async ({ webContents }) => {
      const w = webContents
        .getAllWebContents()
        .find((x) => x.getURL().includes("viewer.html"));
      return w
        ? (await w.executeJavaScript("document.body.innerText")).trim()
        : "not opened";
    }),
  );
  // Supergoal: dialog from the slash command, then the strip while it waits to start.
  await page.keyboard.press("Control+n");
  await input.fill(
    "/supergoal Tune the animation: measure frame times, verify in the browser, log results in SUPERGOAL.md",
  );
  await input.press("Enter");
  await page.getByRole("dialog", { name: "Supergoal" }).waitFor();
  await page.getByPlaceholder("now · 4h · 16:47 · tomorrow 16:47").fill("4h");
  await page.waitForTimeout(500);
  await shot("8-supergoal");
  await page.getByRole("button", { name: "Start supergoal" }).click();
  await page.locator(".supergoal").first().waitFor();
  await page.waitForTimeout(900);
  await shot("9-supergoal-strip");
  console.log(
    "supergoal:",
    await page.locator(".supergoal .what span").first().textContent(),
  );

  // Connections: the desktop apps found on this machine, by group.
  await page.getByRole("button", { name: "Connections" }).first().click();
  await page
    .locator(".appGroup")
    .first()
    .waitFor({ timeout: 15000 })
    .catch(() => {});
  const groups = await page
    .locator(".appGroup")
    .evaluateAll((els) =>
      els.map(
        (e) =>
          `${e.querySelector("small")?.textContent} ${e.querySelectorAll("button").length}`,
      ),
    );
  console.log("apps:", groups.join(" · "));
  await page
    .locator(".appGroup")
    .first()
    .scrollIntoViewIfNeeded()
    .catch(() => {});
  await page.waitForTimeout(400);
  await shot("10-desktop-apps");
  await page.getByRole("button", { name: "Done", exact: true }).click();

  // Background while the window is not focused: slow by default, full rate with the Settings switch on.
  // Counted as WebGL draws over 3 s (two passes per frame). The supergoal keeps the machine awake,
  // which also lifts throttling, so it is ended first.
  await page.getByRole("button", { name: "End supergoal" }).click();
  await page.waitForTimeout(300);
  const draws = () =>
    page.evaluate(
      () =>
        new Promise((done) => {
          const proto = WebGL2RenderingContext.prototype,
            original = proto.drawArrays;
          let n = 0;
          proto.drawArrays = function (...args) {
            n++;
            return original.apply(this, args);
          };
          setTimeout(() => {
            proto.drawArrays = original;
            done(n);
          }, 3000);
        }),
    );
  // Windows will not hand focus to another window from a background process, so the renderer is
  // told it lost focus; the main-process half is read back as the window's throttling flag.
  const unfocused = async () => {
    await page.evaluate(() => {
      document.hasFocus = () => false;
      window.dispatchEvent(new Event("blur"));
    });
    await page.waitForTimeout(1600);
    const count = await draws();
    await page.evaluate(() => delete document.hasFocus);
    return count;
  };
  const throttled = () =>
    app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.getBackgroundThrottling(),
    );
  const off = { draws: await unfocused(), throttled: await throttled() };
  await page
    .getByRole("button", { name: /^Settings/ })
    .first()
    .click();
  await page.getByRole("button", { name: "Appearance" }).first().click();
  await page
    .getByRole("switch", { name: "Keep animating in the background" })
    .click();
  await page.waitForTimeout(300);
  await shot("11-live-setting");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  const on = { draws: await unfocused(), throttled: await throttled() };
  const fine =
    on.draws > off.draws * 5 &&
    off.throttled === true &&
    on.throttled === false;
  console.log(
    "background:",
    JSON.stringify({ off, on }),
    fine ? "ok" : "FAILED",
  );
  console.log("errors:", JSON.stringify(errors));
} finally {
  await app.close();
  await f.close();
}
