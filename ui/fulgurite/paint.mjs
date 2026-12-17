// Photographs a placed specimen: tubes of fused sand under one low light from the left.
// The ground is left transparent (only the glass and its shadow are drawn) so the specimen
// can lie on whatever surface the app uses. It is a generator so callers can spread the
// work across frames; iterate it to the end (or call develop) to get { width, height, data }.

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lin = (c) => Math.pow(c / 255, 2.2);
const rgb = (r, g, b) => [lin(r), lin(g), lin(b)];
const mix = (a, b, t) => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

const LIGHT = {
  dark: {
    dir: [-0.8, -0.36, 0.52],
    color: [1, 0.9, 0.78],
    power: 1.6,
    ambient: [0.018, 0.02, 0.026],
    shadow: [0, 0, 0],
    cast: 0.82,
    contact: 0.6,
  },
  light: {
    dir: [-0.74, -0.42, 0.6],
    color: [1, 0.985, 0.96],
    power: 1.08,
    ambient: [0.17, 0.175, 0.19],
    shadow: [44, 34, 26],
    cast: 0.4,
    contact: 0.36,
  },
};
// Sand that fused. Pale quartz and bone, tan, a few dark and iron-stained grains.
const BONE = rgb(208, 200, 182),
  TAN = rgb(150, 138, 117);
const GRAINS = [
  [0.38, rgb(226, 220, 204)],
  [0.64, rgb(176, 162, 136)],
  [0.82, rgb(132, 122, 106)],
  [0.9, rgb(150, 114, 86)],
  [1, rgb(58, 54, 50)],
];
const MELT = rgb(30, 35, 32),
  GLASS = rgb(52, 60, 55),
  HOLLOW = rgb(8, 7, 7),
  CHAR = rgb(24, 19, 16);

function cell(x, y, k, seed) {
  let h =
    Math.imul(x, 374761393) +
    Math.imul(y, 668265263) +
    Math.imul(k, 1274126177) +
    seed;
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function noise(x, y, k, seed) {
  const xi = Math.floor(x),
    yi = Math.floor(y),
    xf = x - xi,
    yf = y - yi;
  const u = xf * xf * (3 - 2 * xf),
    v = yf * yf * (3 - 2 * yf);
  const a = cell(xi, yi, k, seed),
    b = cell(xi + 1, yi, k, seed),
    c = cell(xi, yi + 1, k, seed),
    d = cell(xi + 1, yi + 1, k, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
const fbm = (x, y, k, seed) =>
  0.55 * noise(x, y, k, seed) +
  0.3 * noise(x * 2.07 + 3.1, y * 2.07 + 7.7, k, seed) +
  0.15 * noise(x * 4.3 + 1.3, y * 4.3 + 2.9, k, seed);

function boxBlur(src, W, H, r) {
  const tmp = new Float32Array(src.length),
    out = new Float32Array(src.length);
  const norm = 1 / (2 * r + 1);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    let acc = 0;
    for (let x = -r; x <= r; x++) acc += src[row + clamp(x, 0, W - 1)];
    for (let x = 0; x < W; x++) {
      tmp[row + x] = acc * norm;
      acc +=
        src[row + Math.min(W - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < W; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[clamp(y, 0, H - 1) * W + x];
    for (let y = 0; y < H; y++) {
      out[y * W + x] = acc * norm;
      acc +=
        tmp[Math.min(H - 1, y + r + 1) * W + x] -
        tmp[Math.max(0, y - r) * W + x];
    }
  }
  return out;
}
const blur = (src, W, H, r) => boxBlur(boxBlur(src, W, H, r), W, H, r);

// Nearest fused grain around (x, y) on a jittered grid of the given pitch.
function grain(x, y, pitch, k, seed, out) {
  const cx = Math.floor(x / pitch),
    cy = Math.floor(y / pitch);
  let best = 0,
    size = 0,
    tone = 0;
  for (let oy = -1; oy <= 1; oy++)
    for (let ox = -1; ox <= 1; ox++) {
      const gx = cx + ox,
        gy = cy + oy;
      const jx = (gx + cell(gx, gy, k, seed)) * pitch,
        jy = (gy + cell(gx, gy, k + 1, seed)) * pitch;
      const r = pitch * (0.5 + 0.5 * cell(gx, gy, k + 2, seed));
      const dx = x - jx,
        dy = y - jy;
      const b = 1 - (dx * dx + dy * dy) / (r * r);
      if (b > best) {
        best = b;
        size = r;
        tone = cell(gx, gy, k + 3, seed);
      }
    }
  out[0] = best;
  out[1] = size;
  out[2] = tone;
}

// biome-ignore lint/complexity/noExcessiveLinesPerFunction: grandfathered, to be split
// biome-ignore lint/nursery/noExcessiveStatementsPerFunction: grandfathered, to be split
export function* paint(placed, { dark = true, px = 1, seed = 7 } = {}) {
  const W = placed.width,
    H = placed.height,
    N = W * H;
  const form = new Float32Array(N), // the tube itself, lumps and flutes
    fine = new Float32Array(N), // fused grains
    cov = new Float32Array(N),
    rad = new Float32Array(N),
    cross = new Float32Array(N),
    axial = new Float32Array(N),
    heat = new Float32Array(N),
    tone = new Float32Array(N),
    melt = new Float32Array(N),
    edge = new Float32Array(N).fill(1e6);
  const mat = new Uint8Array(N); // 0 ground · 1 crust · 2 glass · 3 hollow · 4 char
  const pitch = 1.6 * px,
    reach = pitch * 1.25;

  let done = 0;
  for (const s of placed.segs) {
    if (++done % 24 === 0) yield;
    const pad = Math.max(s.ra, s.rb) + reach + 1;
    const xa = Math.max(0, Math.floor(Math.min(s.ax, s.bx) - pad)),
      xb = Math.min(W - 1, Math.ceil(Math.max(s.ax, s.bx) + pad));
    const ya = Math.max(0, Math.floor(Math.min(s.ay, s.by) - pad)),
      yb = Math.min(H - 1, Math.ceil(Math.max(s.ay, s.by) + pad));
    if (xa > xb || ya > yb) continue;
    const dx = s.bx - s.ax,
      dy = s.by - s.ay,
      L2 = dx * dx + dy * dy || 1e-6,
      L = Math.sqrt(L2);
    const nx = -dy / L,
      ny = dx / L;
    for (let y = ya; y <= yb; y++)
      for (let x = xa; x <= xb; x++) {
        const qx = x + 0.5 - s.ax,
          qy = y + 0.5 - s.ay;
        let t = (qx * dx + qy * dy) / L2;
        if (s.flatStart && t < 0) continue;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = qx - dx * t,
          ey = qy - dy * t;
        const d2 = ex * ex + ey * ey,
          d = Math.sqrt(d2);
        const r = s.ra + (s.rb - s.ra) * t;
        const i = y * W + x,
          e = d - r;
        if (e < edge[i]) edge[i] = e;
        if (e > 0.5) continue;
        const z = d < r ? Math.sqrt(r * r - d2) : 0;
        if (z >= form[i]) {
          form[i] = z;
          rad[i] = r;
          cross[i] = r > 0 ? (ex * nx + ey * ny) / r : 0;
          axial[i] = s.ua + (s.ub - s.ua) * t;
          heat[i] = s.heat;
          mat[i] = 1;
        }
        const c = 0.5 - e;
        if (c > cov[i]) cov[i] = c > 1 ? 1 : c;
      }
  }
  yield;

  for (const b of placed.beads) {
    const pad = b.r + 1;
    for (
      let y = Math.max(0, Math.floor(b.y - pad));
      y <= Math.min(H - 1, Math.ceil(b.y + pad));
      y++
    )
      for (
        let x = Math.max(0, Math.floor(b.x - pad));
        x <= Math.min(W - 1, Math.ceil(b.x + pad));
        x++
      ) {
        const dx = x + 0.5 - b.x,
          dy = y + 0.5 - b.y,
          d2 = dx * dx + dy * dy,
          d = Math.sqrt(d2);
        const i = y * W + x,
          e = d - b.r;
        if (e > 0.5) continue;
        const z = d < b.r ? Math.sqrt(b.r * b.r - d2) * 1.05 : 0;
        if (z >= form[i]) {
          form[i] = z;
          rad[i] = b.r;
          cross[i] = 0;
          mat[i] = 4;
        }
        const c = 0.5 - e;
        if (c > cov[i]) cov[i] = c > 1 ? 1 : c;
      }
  }

  // The broken top end: a slanted cut through the tube with the hollow core showing.
  const cut = placed.cut;
  if (cut && cut.r > 2) {
    const R = cut.r,
      run = R * 1.1,
      core = R * 0.55;
    const nx = -cut.dy,
      ny = cut.dx;
    const pad = R + run + 2;
    for (
      let y = Math.max(0, Math.floor(cut.y - pad));
      y <= Math.min(H - 1, Math.ceil(cut.y + pad));
      y++
    )
      for (
        let x = Math.max(0, Math.floor(cut.x - pad));
        x <= Math.min(W - 1, Math.ceil(cut.x + pad));
        x++
      ) {
        const qx = x + 0.5 - cut.x,
          qy = y + 0.5 - cut.y;
        const a = qx * cut.dx + qy * cut.dy,
          k = qx * nx + qy * ny;
        if (a < 0 || a > run || Math.abs(k) >= R) continue;
        const i = y * W + x,
          z = (a / run) * R;
        if (z >= form[i]) continue;
        const ring = Math.sqrt(k * k + z * z);
        if (ring < core) {
          mat[i] = 3;
          form[i] = Math.max(0, z - (core - ring) * 1.4);
        } else {
          mat[i] = 2;
          form[i] = z;
        }
      }
  }
  yield;

  // Crust: fused grains in two sizes, which also roughen the outline; flutes along the
  // tube; and dark vitrified glass where the most energy went.
  const g = [0, 0, 0],
    n2 = [0, 0, 0];
  const coarse = 5.5 * px;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x,
        m = mat[i],
        e = edge[i];
      if (m !== 1 && !(m === 0 && e < reach)) continue;
      grain(x + 0.5, y + 0.5, pitch, 11, seed, g);
      if (m === 1) {
        const r = rad[i];
        const amp = clamp(r / (7 * px), 0.3, 1);
        // Melt runs along the tube like a glaze, in streaks, thickest where the heat was.
        const streak = fbm(
          axial[i] / (r * 3.4 + 2 * px) + 7.3,
          cross[i] * 1.7 + 3.1,
          41,
          seed,
        );
        const glassy = clamp(
          (heat[i] * 1.05 + (streak - 0.5) * 1.35 - 0.46) * 3.4,
          0,
          1,
        );
        melt[i] = glassy;
        tone[i] = g[2];
        if (g[0] > 0)
          fine[i] = Math.sqrt(g[0]) * g[1] * 0.75 * amp * (1 - 0.85 * glassy);
        grain(x + 0.5, y + 0.5, coarse, 23, seed, n2);
        if (n2[0] > 0)
          form[i] += Math.sqrt(n2[0]) * n2[1] * 0.32 * amp * (1 - 0.8 * glassy);
        form[i] +=
          (fbm(x / (9 * px), y / (9 * px), 61, seed) - 0.5) *
          r *
          0.18 *
          (1 - 0.65 * glassy);
        const s = cross[i];
        if (s > -1 && s < 1)
          form[i] +=
            r *
            0.04 *
            Math.cos(6 * Math.asin(s) + axial[i] / (r * 2.4 + 1)) *
            Math.sqrt(1 - s * s);
      } else if (g[0] > 0.2 && g[2] < 0.6 && g[0] > e / reach) {
        mat[i] = 1;
        fine[i] = Math.sqrt(g[0]) * g[1] * 0.7;
        cov[i] = Math.max(cov[i], clamp((g[0] - 0.2) * 3, 0, 1));
        tone[i] = g[2];
        rad[i] = g[1];
      }
    }
    if (y % 32 === 31) yield;
  }

  // Blisters: drops of clear glass that boiled out of the hottest stretches.
  for (const b of placed.blisters || []) {
    const pad = b.r + 1;
    for (
      let y = Math.max(0, Math.floor(b.y - pad));
      y <= Math.min(H - 1, Math.ceil(b.y + pad));
      y++
    )
      for (
        let x = Math.max(0, Math.floor(b.x - pad));
        x <= Math.min(W - 1, Math.ceil(b.x + pad));
        x++
      ) {
        const i = y * W + x;
        if (mat[i] !== 1 || cov[i] < 1) continue;
        const dx = x + 0.5 - b.x,
          dy = y + 0.5 - b.y,
          d2 = dx * dx + dy * dy;
        if (d2 >= b.r * b.r) continue;
        form[i] += Math.sqrt(b.r * b.r - d2) * 0.9;
        fine[i] = 0;
        mat[i] = 2;
      }
  }

  const height = new Float32Array(N),
    shape = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    height[i] = form[i] + fine[i];
    shape[i] = form[i] + fine[i] * 0.4;
  }
  const near = blur(height, W, H, Math.max(1, Math.round(2.5 * px)));
  yield;
  const far = blur(height, W, H, Math.max(2, Math.round(11 * px)));
  yield;

  const light = dark ? LIGHT.dark : LIGHT.light;
  const ll = Math.hypot(...light.dir);
  const L = light.dir.map((v) => v / ll);
  const lxy = Math.hypot(L[0], L[1]),
    sx = L[0] / lxy,
    sy = L[1] / lxy,
    rise = L[2] / lxy;
  const hv = [L[0], L[1], L[2] + 1],
    hl = Math.hypot(...hv);
  const Hx = hv[0] / hl,
    Hy = hv[1] / hl,
    Hz = hv[2] / hl;
  const lc = light.color.map((c) => c * light.power);
  let top = 0,
    x0 = W,
    y0 = H,
    x1 = 0,
    y1 = 0;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (cov[i] <= 0) continue;
      if (height[i] > top) top = height[i];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  const throwLen = top / rise + 2;
  const pad = 14 * px;
  const bx0 = Math.max(0, Math.floor(x0 - pad + Math.min(0, -sx * throwLen))),
    bx1 = Math.min(W - 1, Math.ceil(x1 + pad + Math.max(0, -sx * throwLen)));
  const by0 = Math.max(0, Math.floor(y0 - pad + Math.min(0, -sy * throwLen))),
    by1 = Math.min(H - 1, Math.ceil(y1 + pad + Math.max(0, -sy * throwLen)));
  const data = new Uint8ClampedArray(N * 4);
  const sh = light.shadow;
  const aces = (v) => {
    const t = (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14);
    return Math.pow(clamp(t, 0, 1), 1 / 2.2) * 255;
  };
  const out = [0, 0, 0];
  for (let y = by0; y <= by1; y++) {
    for (let x = bx0; x <= bx1; x++) {
      const i = y * W + x;
      let lit = 1;
      const z0 = height[i] + 0.35 * px;
      for (let t = 1; t < throwLen; t += 0.85 + t * 0.03) {
        const qx = Math.floor(x + sx * t),
          qy = Math.floor(y + sy * t);
        if (qx < 0 || qy < 0 || qx >= W || qy >= H) break;
        const zr = z0 + t * rise;
        if (zr > top) break;
        const over = height[qy * W + qx] - zr;
        if (over > 0) {
          const s = 1 - over / (0.25 * px + 0.06 * t);
          if (s < lit) lit = s < 0 ? 0 : s;
          if (lit === 0) break;
        }
      }
      const contact = clamp(far[i] / (9 * px), 0, 1);
      const ground = clamp(
        (1 - lit) * light.cast + contact * light.contact * 0.6,
        0,
        0.92,
      );
      const c = cov[i];
      const o = i * 4;
      if (c <= 0) {
        data[o] = sh[0];
        data[o + 1] = sh[1];
        data[o + 2] = sh[2];
        data[o + 3] = ground * 255;
        continue;
      }
      const hx =
          (shape[x < W - 1 ? i + 1 : i] - shape[x > 0 ? i - 1 : i]) * 0.5,
        hy = (shape[y < H - 1 ? i + W : i] - shape[y > 0 ? i - W : i]) * 0.5;
      const nl = Math.hypot(hx, hy, 1);
      const nx = -hx / nl,
        ny = -hy / nl,
        nz = 1 / nl;
      const ndl = nx * L[0] + ny * L[1] + nz * L[2];
      const diff = Math.max(0, (ndl + 0.1) / 1.1);
      const ndh = Math.max(0, nx * Hx + ny * Hy + nz * Hz);
      const occ = clamp(
        1 -
          0.5 * clamp((near[i] - height[i]) / (2.2 * px), 0, 1) -
          0.34 * clamp((far[i] - height[i]) / (12 * px), 0, 1),
        0.12,
        1,
      );
      const m = mat[i];
      let alb,
        ks = 0.06,
        shine = 16,
        rim = 0;
      if (m === 2) {
        alb = GLASS;
        ks = 1.1;
        shine = 120;
        rim = 0.2;
      } else if (m === 3) {
        alb = HOLLOW;
        ks = 0.3;
        shine = 40;
      } else if (m === 4) {
        alb = CHAR;
        ks = 0.6;
        shine = 80;
      } else {
        const tn = tone[i];
        const base = mix(
          BONE,
          TAN,
          fbm(x / (34 * px), y / (34 * px), 71, seed),
        );
        const sand = mix(base, GRAINS.find(([p]) => tn <= p)[1], 0.38);
        const glassy = melt[i];
        alb = mix(sand, MELT, glassy * 0.92);
        ks = 0.05 + glassy * 0.95;
        shine = 14 + glassy * 110;
        rim = glassy * 0.16;
        if (tn < 0.03 && glassy < 0.5) {
          ks = 1.2;
          shine = 300;
        }
      }
      const spec = ks * Math.pow(ndh, shine) * lit;
      const fres = rim * Math.pow(1 - nz, 2.5);
      for (let k = 0; k < 3; k++)
        out[k] = aces(
          alb[k] *
            (light.ambient[k] * occ + lc[k] * diff * lit * (0.5 + 0.5 * occ)) +
            (spec + fres * 0.4) * lc[k],
        );
      const speck = (cell(x, y, 97, seed) - 0.5) * 3;
      const a = c + ground * (1 - c);
      for (let k = 0; k < 3; k++)
        data[o + k] = ((out[k] + speck) * c + sh[k] * ground * (1 - c)) / a;
      data[o + 3] = a * 255;
    }
    if (y % 20 === 19) yield;
  }
  return { width: W, height: H, data };
}

// Run a paint generator to completion (tests and scripts).
export function develop(placed, options) {
  const run = paint(placed, options);
  for (;;) {
    const step = run.next();
    if (step.done) return step.value;
  }
}
