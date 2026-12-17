// The ground every surface rests on: fine sand under the same low light from the left as the
// specimen. One seamless tile, developed once per theme and pixel density, then left alone.

const LIGHT = [-0.8, -0.36, 0.52];
const BASE = { dark: [17, 16, 14], light: [233, 228, 218] };

function hash(x, y, seed) {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + seed;
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// Value noise that wraps every `period` lattice cells, so the tile has no seams.
function periodic(x, y, period, seed) {
  const xi = Math.floor(x),
    yi = Math.floor(y),
    xf = x - xi,
    yf = y - yi;
  const u = xf * xf * (3 - 2 * xf),
    v = yf * yf * (3 - 2 * yf);
  const w = (n) => ((n % period) + period) % period;
  const a = hash(w(xi), w(yi), seed),
    b = hash(w(xi + 1), w(yi), seed),
    c = hash(w(xi), w(yi + 1), seed),
    d = hash(w(xi + 1), w(yi + 1), seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

export function sandHeight(N, seed = 11) {
  const h = new Float32Array(N * N);
  const grain = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) grain[i] = hash(i % N, (i / N) | 0, seed);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      // Grains: white noise softened over a pixel's neighbours (wrapping).
      let g = 0;
      for (let j = -1; j <= 1; j++)
        for (let i = -1; i <= 1; i++)
          g +=
            grain[((y + j + N) % N) * N + ((x + i + N) % N)] * (i || j ? 1 : 2);
      g /= 10;
      // Wind ripples: long low ridges, bent by slow noise.
      const bend = periodic((x / N) * 4, (y / N) * 4, 4, seed + 3);
      const ripple = Math.sin(
        2 * Math.PI * (9 * (y / N) + 1 * (x / N) + 0.55 * bend),
      );
      const swell = periodic((x / N) * 3, (y / N) * 3, 3, seed + 7);
      h[y * N + x] =
        0.7 * g + 0.12 * ripple * (0.5 + 0.5 * swell) + 0.18 * swell;
    }
  return h;
}

export function sandTile(N, dark, seed = 11) {
  const h = sandHeight(N, seed);
  const base = BASE[dark ? "dark" : "light"];
  const len = Math.hypot(...LIGHT),
    L = LIGHT.map((v) => v / len);
  // How far light and shade move a pixel away from the ground colour, in 8-bit steps.
  const lift = dark ? 3.4 : 3.6,
    sink = dark ? 2 : 3,
    speck = dark ? 1.3 : 1.8;
  const out = new Uint8ClampedArray(N * N * 4);
  const slope = dark ? 5.5 : 4.2;
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const at = (i, j) => h[((y + j + N) % N) * N + ((x + i + N) % N)];
      const dx = (at(1, 0) - at(-1, 0)) * slope,
        dy = (at(0, 1) - at(0, -1)) * slope;
      const n = 1 / Math.hypot(dx, dy, 1);
      const lambert = Math.max(0, (-dx * L[0] - dy * L[1] + L[2]) * n) / L[2];
      const k = lambert >= 1 ? (lambert - 1) * lift : (lambert - 1) * sink;
      const albedo = (hash(x, y, seed + 19) - 0.5) * speck;
      const o = (y * N + x) * 4;
      for (let c = 0; c < 3; c++)
        out[o + c] = base[c] + k * (c === 2 ? 0.86 : 1) + albedo;
      out[o + 3] = 255;
    }
  return out;
}

const cache = new Map();
// A data: URL for CSS (the app's CSP allows data: images, not blob:).
export function sandURL(dark, ratio = 1) {
  const N = Math.round(320 * Math.min(2, Math.max(1, ratio)));
  const key = `${dark}:${N}`;
  if (cache.has(key)) return cache.get(key);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = N;
  canvas
    .getContext("2d")
    .putImageData(new ImageData(sandTile(N, dark), N, N), 0, 0);
  const url = canvas.toDataURL("image/webp", 0.9);
  cache.set(key, url);
  return url;
}
