import { build } from "esbuild";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";

const { outputFiles } = await build({
  entryPoints: ["ui/horizon/renderer.js"],
  bundle: true,
  format: "iife",
  globalName: "horizon",
  write: false,
});
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
});
try {
  await mkdir("release/horizon", { recursive: true });
  const p = await browser.newPage({ viewport: { width: 960, height: 540 } });
  p.on("console", (m) => {
    if (m.text().includes("INVALID") || m.type() === "error")
      console.error(m.text());
  });
  await p.setContent(
    '<style>body{margin:0}canvas{display:block}</style><canvas width="960" height="540"></canvas>',
  );
  await p.addScriptTag({ content: outputFiles[0].text });
  for (const scene of ["tide", "summit"]) {
    const change = await p.evaluate((scene) => {
      const canvas = document.querySelector("canvas");
      const renderer = horizon.createRenderer(canvas, scene);
      const gl = canvas.getContext("webgl2");
      function frame(time) {
        renderer.draw(time, 0, 0);
        const px = new Uint8Array(canvas.width * canvas.height * 4);
        gl.readPixels(
          0,
          0,
          canvas.width,
          canvas.height,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          px,
        );
        if (gl.getError()) throw Error("WebGL draw failed");
        return px;
      }
      const start = frame(0),
        end = frame(2);
      renderer.dispose();
      let changed = 0;
      for (let i = 0; i < start.length; i += 4)
        if (Math.abs(start[i + 1] - end[i + 1]) > 5) changed++;
      return (changed * 4) / start.length;
    }, scene);
    await p.screenshot({ path: `release/horizon/${scene}.png` });
    console.log(scene, change);
    assert.ok(change > 0.08);
  }
} finally {
  await browser.close();
}
