// Render the specimen a stored session left behind, as a still, for review.
// node scripts/specimen.mjs <session.jsonl> <out.png> [--light] [--size 1200x900]
import sharp from "sharp";
import { readShape } from "../desktop/shape.mjs";
import { grow, place, tally } from "../ui/fulgurite/grow.mjs";
import { develop } from "../ui/fulgurite/paint.mjs";

const [file, out = "specimen.png", ...flags] = process.argv.slice(2);
if (!file)
  throw Error(
    "usage: node scripts/specimen.mjs <session.jsonl> <out.png> [--light] [--size WxH]",
  );
const light = flags.includes("--light");
const size = (flags[flags.indexOf("--size") + 1] || "1200x900")
  .split("x")
  .map(Number);
const [width, height] = flags.includes("--size") ? size : [1200, 900];

const shape = await readShape(file);
const started = performance.now();
const placed = place(grow(shape), width, height);
const image = develop(placed, { dark: !light, px: width / 800, seed: 7 });
const ms = Math.round(performance.now() - started);
const ground = light ? { r: 233, g: 228, b: 217 } : { r: 20, g: 18, b: 16 };
await sharp(Buffer.from(image.data.buffer), {
  raw: { width, height, channels: 4 },
})
  .flatten({ background: ground })
  .png()
  .toFile(out);
console.log(JSON.stringify({ ms, segs: placed.segs.length, ...tally(shape) }));
