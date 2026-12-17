import { build } from "esbuild";
import { copyFile, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import sharp from "sharp";
import ico from "png-to-ico";
await rm("build", { recursive: true, force: true });
await mkdir("build");
await build({
  entryPoints: ["ui/app.jsx"],
  outdir: "build",
  bundle: true,
  jsx: "automatic",
  loader: { ".woff2": "file", ".webp": "file" },
  minify: true,
  target: "chrome140",
  legalComments: "eof",
  logLevel: "info",
});
await build({
  entryPoints: ["node_modules/pdfjs-dist/build/pdf.mjs"],
  bundle: true,
  format: "iife",
  globalName: "uadPdf",
  target: "chrome140",
  minify: true,
  define: { "import.meta.url": "document.baseURI" },
  outfile: "build/pdf-reader.js",
});
await copyFile(
  "node_modules/pdfjs-dist/build/pdf.worker.min.mjs",
  "build/pdf.worker.mjs",
);
for (const lib of ["pdfjs-dist", "fflate"])
  await copyFile(`node_modules/${lib}/LICENSE`, `build/${lib}-LICENSE.txt`);
await copyFile("ui/index.html", "build/index.html");
await copyFile("ui/icon.svg", "build/icon.svg");
const svg = await readFile("ui/icon.svg");
await sharp(svg).png().toFile("build/pi.png");
const sizes = await Promise.all(
  [16, 24, 32, 48, 64, 128, 256].map((size) =>
    sharp(svg).resize(size).png().toBuffer(),
  ),
);
await writeFile("build/pi.ico", await ico(sizes));
for (const name of ["jetbrains-mono", "source-serif-4"])
  await copyFile(
    `node_modules/@fontsource-variable/${name}/LICENSE`,
    `build/${name}-LICENSE.txt`,
  );
