// Cached 256x256 tileable RG8 noise texture:
//   R = uncorrelated deterministic value noise (for stars, ripples, grain dither)
//   G = pre-baked periodic 3-octave FBM (base period 32 units; 1 fetch replaces 4 + 3 mat2 muls)
const SIZE = 256;
const cache = new Map();

function makeGrid(n, next) {
  const g = new Float32Array(n * n);
  for (let i = 0; i < g.length; i++) g[i] = next();
  return g;
}

function samplePeriodic(grid, period, u, v) {
  const fx = u * period;
  const fy = v * period;
  const x0 = Math.floor(fx) % period;
  const y0 = Math.floor(fy) % period;
  const x1 = (x0 + 1) % period;
  const y1 = (y0 + 1) % period;
  let tx = fx - Math.floor(fx);
  let ty = fy - Math.floor(fy);
  tx = tx * tx * (3 - 2 * tx);
  ty = ty * ty * (3 - 2 * ty);
  const r0 = y0 * period;
  const r1 = y1 * period;
  const a = grid[r0 + x0] + (grid[r0 + x1] - grid[r0 + x0]) * tx;
  const b = grid[r1 + x0] + (grid[r1 + x1] - grid[r1 + x0]) * tx;
  return a + (b - a) * ty;
}

export function getNoiseRG(seed = 888) {
  const hit = cache.get(seed);
  if (hit) return hit;
  let state = seed >>> 0;
  const nextByte = () =>
    (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 24;
  const nextFloat = () => nextByte() / 255;

  const data = new Uint8Array(SIZE * SIZE * 2);
  for (let i = 0; i < SIZE * SIZE; i++) data[i * 2] = nextByte();

  const g1 = makeGrid(32, nextFloat);
  const g2 = makeGrid(64, nextFloat);
  const g3 = makeGrid(128, nextFloat);
  const inv = 1 / SIZE;
  for (let y = 0; y < SIZE; y++) {
    const v = y * inv;
    for (let x = 0; x < SIZE; x++) {
      const u = x * inv;
      const f =
        0.55 * samplePeriodic(g1, 32, u, v) +
        0.29 * samplePeriodic(g2, 64, (u + 0.13) % 1, (v + 0.37) % 1) +
        0.16 * samplePeriodic(g3, 128, (u + 0.41) % 1, (v + 0.19) % 1);
      data[(y * SIZE + x) * 2 + 1] = Math.min(
        255,
        Math.max(0, Math.round(f * 255)),
      );
    }
  }
  cache.set(seed, data);
  return data;
}
