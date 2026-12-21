import { common } from "./sky";

// Exposed-face, front-to-back voxel mesh with camera-side culling, 1D horizontal run merging,
// baked per-vertex Ambient Occlusion in the free 4th alpha byte, and indexed quads.
// biome-ignore lint/complexity/noExcessiveLinesPerFunction: grandfathered, to be split
export function valley() {
  let capQuads = 28672;
  let buf = new ArrayBuffer(capQuads * 64);
  let f32 = new Float32Array(buf);
  let u32 = new Uint32Array(buf);
  let quads = 0;

  function grow() {
    capQuads *= 2;
    const next = new ArrayBuffer(capQuads * 64);
    new Uint8Array(next).set(new Uint8Array(buf));
    buf = next;
    f32 = new Float32Array(buf);
    u32 = new Uint32Array(buf);
  }

  let seed = 1701;
  function rnd() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }

  const AO = [255, 210, 174, 142];

  // Outward CCW winding when (a x b) points toward the viewer.
  // a0..a3 encode per-corner baked AO (0..255) in vertex attribute alpha byte (0 extra VRAM).
  function face(
    px,
    py,
    pz,
    ax,
    ay,
    az,
    bx,
    by,
    bz,
    tint,
    shade,
    a0 = 255,
    a1 = 255,
    a2 = 255,
    a3 = 255,
  ) {
    if (quads >= capQuads) grow();
    const r = Math.min(255, Math.round(((tint >> 16) & 255) * shade));
    const g = Math.min(255, Math.round(((tint >> 8) & 255) * shade));
    const b = Math.min(255, Math.round((tint & 255) * shade));
    const rgb = (b << 16) | (g << 8) | r;
    let o = quads * 16;
    f32[o] = px;
    f32[o + 1] = py;
    f32[o + 2] = pz;
    u32[o + 3] = (a0 << 24) | rgb;
    o += 4;
    f32[o] = px + ax;
    f32[o + 1] = py + ay;
    f32[o + 2] = pz + az;
    u32[o + 3] = (a1 << 24) | rgb;
    o += 4;
    f32[o] = px + bx;
    f32[o + 1] = py + by;
    f32[o + 2] = pz + bz;
    u32[o + 3] = (a2 << 24) | rgb;
    o += 4;
    f32[o] = px + ax + bx;
    f32[o + 1] = py + ay + by;
    f32[o + 2] = pz + az + bz;
    u32[o + 3] = (a3 << 24) | rgb;
    quads++;
  }

  // Camera eye.x is bounded to [-2.61, +2.61] and eye.y <= 5.34.
  function box(x, y, z, w, h, d, c, skipTop = false, botAo = 255, topAo = 255) {
    if (!skipTop && y + h < 5.4)
      face(x, y + h, z, 0, 0, d, w, 0, 0, c, 1, topAo, topAo, topAo, topAo);
    face(x, y, z + d, w, 0, 0, 0, h, 0, c, 0.67, botAo, botAo, topAo, topAo);
    if (x >= -3)
      face(x, y, z, 0, 0, d, 0, h, 0, c, 0.88, botAo, botAo, topAo, topAo);
    if (x + w <= 3)
      face(x + w, y, z, 0, h, 0, 0, 0, d, c, 0.46, botAo, topAo, botAo, topAo);
  }

  function pine(x, y, z, s) {
    box(
      x - s * 0.07,
      y,
      z - s * 0.07,
      s * 0.14,
      s * 0.76,
      s * 0.14,
      0x352331,
      true,
      160,
      200,
    );
    for (let i = 0; i < 4; i++) {
      const w = s * (0.53 - 0.106 * i),
        h = s * (0.23 + 0.186 * i);
      const bAo = i === 0 ? 178 : 196;
      const tAo = 235;
      box(
        x - w * 0.5,
        y + h,
        z - w * 0.5,
        w,
        s * 0.235,
        w,
        i % 2 ? 0x123344 : 0x154253,
        true,
        bAo,
        tAo,
      );
      box(
        x - w * 0.5,
        y + h + s * 0.235,
        z - w * 0.5,
        w,
        s * 0.04,
        w,
        0x929cc4,
        false,
        235,
        255,
      );
    }
  }

  function cabin(x, y, z) {
    // Ground-contact AO at cabin base + soft overhang shadow under the eaves
    box(x, y, z, 4.5, 2.2, 3.5, 0x714143, false, 188, 178);
    for (let i = 0; i < 6; i++) {
      box(
        x - 0.52 + 0.45 * i,
        y + 2.2 + 0.32 * i,
        z - 0.46,
        5.54 - 0.9 * i,
        0.34,
        4.4,
        0xd8d5e9,
        false,
        224,
        255,
      );
    }
    box(
      x + 3.34,
      y + 2.3,
      z + 0.65,
      0.52,
      2.13,
      0.5,
      0x4b3242,
      false,
      190,
      255,
    );
    box(x + 1.83, y, z + 3.51, 0.9, 1.74, 0.04, 0x311e29, false, 182, 235);
    for (const dx of [0.55, 3.07])
      for (const j of [0, 1]) {
        box(x + dx + j * 0.46, y + 0.78, z + 3.52, 0.39, 0.86, 0.06, 0xffab41);
      }
    box(x - 0.04, y + 0.73, z + 1.55, 0.1, 0.88, 0.94, 0xffab41);
  }

  const hill = (x, z) => {
    const a = Math.abs(x + Math.sin(z * 0.13) * 4);
    const shore =
      a - 6.5 + 2 * Math.sin(z * 0.24 + x * 0.31) + 1.3 * Math.cos(x * 0.67);
    const near =
      0.46 * shore + Math.sin(x * 0.39 + z * 0.31) + 0.85 * Math.cos(0.73 * z);
    const peaks =
      18 +
      7 * Math.cos(x * 0.092) +
      5 * Math.sin(0.21 * x + 0.26 * z) +
      3 * Math.sin(0.53 * x - 0.24 * z) +
      2 * Math.cos(z * 0.76);
    return Math.floor(Math.max(near, Math.min(peaks, (-z - 37) * 0.69)));
  };

  // Precompute heights + deterministic RNG state in original order, then emit front-to-back for Early-Z.
  const Z0 = -95,
    ZN = 103,
    X0 = -95,
    XN = 191;
  const grid = new Int16Array(ZN * XN);
  const rockAlt = new Uint8Array(ZN * XN);
  const pineSize = new Float32Array(ZN * XN);
  grid.fill(-1);
  for (let z = -95; z < 8; z++) {
    const limit = Math.min(95, Math.ceil((13 - z) * 1.45));
    const row = (z - Z0) * XN;
    for (let x = -limit; x < limit; x++) {
      const pad = x >= 6 && x <= 12 && z >= -10 && z <= -5;
      const h = pad ? 2 : hill(x, z);
      if (h < 0) continue;
      const idx = row + (x - X0);
      grid[idx] = h;
      rockAlt[idx] = rnd() > 0.54 ? 1 : 0;
      if (
        !pad &&
        h < 10 &&
        z > -44 &&
        z < 5 &&
        rnd() < 0.087 &&
        !(x > 4 && x < 16 && z > -12)
      ) {
        pineSize[idx] = 1.75 + rnd() * 3.85;
      }
    }
  }
  const heightAt = (x, z) =>
    z < Z0 || z >= 8 || x < X0 || x > 95 ? -1 : grid[(z - Z0) * XN + (x - X0)];
  const cornerAo = (x, z, h, dx, dz) => {
    const s1 = heightAt(x + dx, z) > h ? 1 : 0;
    const s2 = heightAt(x, z + dz) > h ? 1 : 0;
    const c = s1 && s2 ? 1 : heightAt(x + dx, z + dz) > h ? 1 : 0;
    return AO[s1 + s2 + c];
  };

  // Front-to-back emission (z = 7 down to -95) maximizes hardware Early-Z rejection of distant ridges.
  for (let z = 7; z >= -95; z--) {
    if (z === -5) cabin(7, 2.21, -9);
    const limit = Math.min(95, Math.ceil((13 - z) * 1.45));
    const row = (z - Z0) * XN;

    // 1. Snow top faces (visible below eye.y <= 5.34, i.e., h <= 5) with baked corner AO.
    // Merge flat unoccluded runs where all 4 corners have full AO = 255; emit per-cell where AO varies.
    for (let x = -limit; x < limit;) {
      const h = grid[row + (x - X0)];
      if (h < 0 || h > 5) {
        x++;
        continue;
      }
      const a0 = cornerAo(x, z, h, -1, -1);
      const a1 = cornerAo(x, z, h, -1, 1);
      const a2 = cornerAo(x, z, h, 1, -1);
      const a3 = cornerAo(x, z, h, 1, 1);
      if (a0 === 255 && a1 === 255 && a2 === 255 && a3 === 255) {
        let x1 = x + 1;
        while (
          x1 < limit &&
          grid[row + (x1 - X0)] === h &&
          cornerAo(x1, z, h, -1, -1) === 255 &&
          cornerAo(x1, z, h, -1, 1) === 255 &&
          cornerAo(x1, z, h, 1, -1) === 255 &&
          cornerAo(x1, z, h, 1, 1) === 255
        )
          x1++;
        face(
          x,
          h + 0.21,
          z,
          0,
          0,
          1,
          x1 - x,
          0,
          0,
          0x9bb7d6,
          1,
          255,
          255,
          255,
          255,
        );
        x = x1;
      } else {
        face(x, h + 0.21, z, 0, 0, 1, 1, 0, 0, 0x9bb7d6, 1, a0, a1, a2, a3);
        x++;
      }
    }

    // 2. Merge contiguous horizontal snow front (+Z) strips sharing height & clipped bottom.
    for (let x = -limit; x < limit;) {
      const h = grid[row + (x - X0)];
      const hf = h >= 0 ? heightAt(x, z + 1) : 0;
      if (h < 0 || hf >= h) {
        x++;
        continue;
      }
      const nf = hf >= 0 ? hf + 0.2 : -0.45;
      const sb = Math.max(h - 0.04, nf);
      if (sb >= h + 0.21) {
        x++;
        continue;
      }
      const bAo = hf >= 0 && sb <= nf + 0.02 ? 196 : 242;
      let x1 = x + 1;
      while (x1 < limit) {
        const h2 = grid[row + (x1 - X0)];
        if (h2 !== h) break;
        const hf2 = heightAt(x1, z + 1);
        if (hf2 >= h2) break;
        const nf2 = hf2 >= 0 ? hf2 + 0.2 : -0.45;
        if (Math.max(h2 - 0.04, nf2) !== sb) break;
        x1++;
      }
      face(
        x,
        sb,
        z + 1,
        x1 - x,
        0,
        0,
        0,
        h + 0.21 - sb,
        0,
        h > 10 ? 0xdcdafa : 0x9bb7d6,
        0.67,
        bAo,
        bAo,
        255,
        255,
      );
      x = x1;
    }

    // 3. Merge contiguous rock front (+Z) strips with base-crease AO where meeting lower snow steps.
    for (let x = -limit; x < limit;) {
      const idx = row + (x - X0);
      const h = grid[idx];
      const hf = h >= 0 ? heightAt(x, z + 1) : 0;
      if (h < 0 || hf >= h) {
        x++;
        continue;
      }
      const nf = hf >= 0 ? hf + 0.2 : -0.45;
      const snowBot = h - 0.04;
      if (nf >= snowBot) {
        x++;
        continue;
      }
      const alt = rockAlt[idx];
      const bAo = hf >= 0 ? 172 : 200;
      let x1 = x + 1;
      while (x1 < limit) {
        const idx2 = row + (x1 - X0);
        const h2 = grid[idx2];
        if (h2 !== h || rockAlt[idx2] !== alt) break;
        const hf2 = heightAt(x1, z + 1);
        if (hf2 >= h2) break;
        const nf2 = hf2 >= 0 ? hf2 + 0.2 : -0.45;
        if (nf2 !== nf) break;
        x1++;
      }
      face(
        x,
        nf,
        z + 1,
        x1 - x,
        0,
        0,
        0,
        snowBot - nf,
        0,
        alt ? 0x384565 : 0x455172,
        0.67,
        bAo,
        bAo,
        232,
        232,
      );
      x = x1;
    }

    // 4. Emit exposed side strips (with base-crease AO) and pines.
    for (let x = -limit; x < limit; x++) {
      const idx = row + (x - X0);
      const h = grid[idx];
      if (h < 0) continue;
      const rock = rockAlt[idx] ? 0x384565 : 0x455172;
      const snow = h > 10 ? 0xdcdafa : 0x9bb7d6;
      const snowBot = h - 0.04;
      const snowTop = h + 0.21;

      if (x >= -3) {
        const hl = heightAt(x - 1, z);
        if (hl < h) {
          const nl = hl >= 0 ? hl + 0.2 : -0.45;
          const bAo = hl >= 0 ? 172 : 200;
          if (nl < snowBot)
            face(
              x,
              nl,
              z,
              0,
              0,
              1,
              0,
              snowBot - nl,
              0,
              rock,
              0.88,
              bAo,
              bAo,
              232,
              232,
            );
          const sb = Math.max(snowBot, nl);
          if (sb < snowTop)
            face(
              x,
              sb,
              z,
              0,
              0,
              1,
              0,
              snowTop - sb,
              0,
              snow,
              0.88,
              224,
              224,
              255,
              255,
            );
        }
      }

      if (x <= 2) {
        const hr = heightAt(x + 1, z);
        if (hr < h) {
          const nr = hr >= 0 ? hr + 0.2 : -0.45;
          const bAo = hr >= 0 ? 172 : 200;
          if (nr < snowBot)
            face(
              x + 1,
              nr,
              z,
              0,
              snowBot - nr,
              0,
              0,
              0,
              1,
              rock,
              0.46,
              bAo,
              232,
              bAo,
              232,
            );
          const sb = Math.max(snowBot, nr);
          if (sb < snowTop)
            face(
              x + 1,
              sb,
              z,
              0,
              snowTop - sb,
              0,
              0,
              0,
              1,
              snow,
              0.46,
              224,
              255,
              224,
              255,
            );
        }
      }

      const ps = pineSize[idx];
      if (ps > 0) pine(x + 0.5, h + 0.21, z + 0.5, ps);
    }
  }

  const vertCount = quads * 4;
  const vertices = new Uint8Array(buf, 0, quads * 64);
  const indices =
    vertCount <= 65535
      ? new Uint16Array(quads * 6)
      : new Uint32Array(quads * 6);
  for (let q = 0, i = 0, v = 0; q < quads; q++, i += 6, v += 4) {
    indices[i] = v;
    indices[i + 1] = v + 1;
    indices[i + 2] = v + 2;
    indices[i + 3] = v + 2;
    indices[i + 4] = v + 1;
    indices[i + 5] = v + 3;
  }
  return { vertices, indices, indexCount: quads * 6, vertCount, quads };
}

export const mountainVertex = `#version 300 es
layout(location=0) in vec3 pos;
layout(location=1) in vec4 color;
uniform mat3 view;
uniform vec3 eye;
uniform float mirror;
uniform vec2 resolution;
uniform float lens;
out vec3 rgb;
out float ao;
out vec3 world;
void main(){
  world=pos;
  rgb=color.rgb;
  ao=color.a;
  vec3 p=transpose(view)*(pos*vec3(1.,mirror,1.)-eye);
  gl_Position=vec4(p.xy*lens*vec2(resolution.y/resolution.x,1.),p.z*.9998-.2,p.z);
}`;

export const mountainFragment =
  common +
  `
uniform float mirror;
in vec3 rgb;
in float ao;
in vec3 world;
void main(){
  float dist = length(world - eye);
  // Height-layered valley mist (denser near lake shore, clears toward peaks)
  float fog = (1. - exp(-.0135 * max(0., dist - 10.))) * (.46 + .54 * exp(-max(world.y, 0.) * .075));
  vec3 tintNight = mix(vec3(.13,.18,.31), vec3(.58,.70,.88), ao);
  vec3 tintDay = mix(vec3(.68,.75,.86), vec3(1.02,1.03,1.05), ao);
  vec3 c = rgb * mix(tintNight, tintDay, daylight) * (.32 + .68 * ao);

  // Micro snow sparkle on moonlit/dawn snow faces as camera gently drifts (skipped in lake mirror)
  if (mirror > 0. && rgb.b > .56 && world.y > .1 && dist < 52.) {
    vec2 cell = floor(world.xz * 18. + world.y * 11.);
    float s = noise2(cell);
    if (s > .991) {
      float twinkle = .5 + .5 * sin(dot(eye, vec3(7.3, 5.1, 6.7)) + s * 420.);
      c += mix(vec3(.75,.86,1.), vec3(1.,.98,.94), daylight) * twinkle * .38 * (1. - dist / 52.);
    }
  }

  // Warm breathing cabin firelight glow across nearby snow & porch
  vec3 d = world - vec3(9.2, 3.0, -5.2);
  float d2 = dot(d, d);
  if (d2 < 160.) {
    float breathe = 1. + .04 * sin(time * 2.1);
    c += vec3(.98,.42,.10) * exp(-sqrt(d2) * .48) * breathe * mix(1.0, .38, daylight);
  }
  if (rgb.r > .61 && rgb.b < .26) {
    c = mix(vec3(1.42,.80,.28), vec3(1.18,.78,.42), daylight) * (1. + .045 * sin(time * 2.4));
  }

  // Aurora-tinted night mist <-> blue-hour alpine dawn haze
  vec3 fogNight = vec3(.16,.24,.38) + vec3(.02,.08,.07) + max(0., world.y) * vec3(.010,.005,.006);
  vec3 fogDay = vec3(.80,.85,.92) + max(0., world.y) * vec3(.004,.003,.002);
  c = mix(c, mix(fogNight, fogDay, daylight), fog);
  c = filmic(c);
  if (mirror > 0.) {
    vec3 scZen = mix(vec3(.024,.036,.078), vec3(.85,.88,.93), daylight);
    vec3 scBot = mix(vec3(.024,.036,.072), vec3(.87,.89,.93), daylight);
    c = gradeScrim(c, scZen, scBot, daylight, scrim);
  }
  pixel = vec4(c, 1.);
}`;

export const lake =
  common +
  `
uniform sampler2D reflected;
void main(){
  vec3 d = ray();
  if (d.y >= 0.) discard;
  vec2 p = eye.xz - eye.y * d.xz / d.y;
  vec2 uv = gl_FragCoord.xy / resolution;
  float t = time * .52;
  float wave = noise2(p * vec2(1.2, 6.8) + t * .72) - .5;
  float surf = noise2(p * vec2(2.1, 11.5) - t * 1.05) - .5;
  uv.y += wave * .017 + surf * .007;
  uv.x += wave * .004;
  vec3 c = texture(reflected, clamp(uv, .002, .998)).rgb;
  vec3 waterTint = mix(vec3(.018,.075,.122), vec3(.52,.64,.76), daylight);
  c = mix(c, waterTint, .18 - .46 * d.y);
  c += mix(vec3(.032,.058,.064), vec3(.06,.07,.08), daylight) * (wave + surf);
  // Subtle shoreline valley mist over distant lake
  float lakeDist = length(p - eye.xz);
  vec3 mistCol = mix(vec3(.11,.18,.28), vec3(.82,.86,.92), daylight);
  c = mix(c, mistCol, .35 * smoothstep(24., 95., lakeDist));
  vec3 scZen = mix(vec3(.024,.036,.078), vec3(.85,.88,.93), daylight);
  vec3 scBot = mix(vec3(.024,.036,.072), vec3(.87,.89,.93), daylight);
  c = gradeScrim(c, scZen, scBot, daylight, scrim);
  pixel = vec4(c + dust(), 1.);
}`;

// 184 GPU-computed drifting snowfall particles + 36 rising cabin chimney smoke puffs (zero VBO upload)
export const snowVertex = `#version 300 es
uniform float time;
uniform vec2 resolution;
uniform vec2 pan;
uniform vec2 chimney;
uniform float daylight;
out float alpha;
out float warm;
out float isSmoke;
float h1(float n) { return fract(sin(n * 127.1 + 311.7) * 43758.5453); }
void main() {
  float id = float(gl_VertexID);
  float px = min(resolution.x, resolution.y) / 600.;
  if (id >= 184.) {
    // Rising wispy smoke puffs from the cabin chimney
    float sid = id - 184.;
    float phase = fract(sid / 36. + time * .058);
    float drift = .012 * sin(phase * 9.5 + sid * 1.9 + time * .55) + phase * .055;
    float x = chimney.x + drift + (h1(sid * 3.1) - .5) * .014 * phase;
    float y = chimney.y + phase * .23;
    gl_Position = vec4(vec2(x, y) * 2. - 1., 0., 1.);
    gl_PointSize = clamp((5. + 24. * phase) * px, 4., 36.);
    isSmoke = 1.;
    warm = (1. - phase) * .45 * (1. - daylight);
    alpha = smoothstep(0., .14, phase) * (1. - smoothstep(.35, 1., phase)) * mix(.22, .16, daylight);
    return;
  }
  isSmoke = 0.;
  float layer = mod(id, 3.);
  float depth = .38 + layer * .31;
  float sx = h1(id * 1.13);
  float sy = h1(id * 2.71 + 19.3);
  float spd = (.022 + .030 * depth) * (.8 + .4 * h1(id * 3.91));
  float y = fract(sy - time * spd);
  float sway = sin(time * (.45 + .25 * depth) + id * 1.7) * .018 * depth;
  float x = fract(sx + time * (.006 + .007 * depth) + sway - pan.x * .035 * depth);
  vec2 ndc = vec2(x, y) * 2. - 1.;
  gl_Position = vec4(ndc, 0., 1.);
  gl_PointSize = clamp((1.15 + 1.65 * depth) * px, 1.2, 3.8);
  // Subtle warm tint for flakes drifting near the cabin window glow
  float cabD = length(vec2(x - .72, y - .46) * vec2(1.4, 1.));
  warm = exp(-cabD * cabD * 18.) * (1. - daylight);
  alpha = (.18 + .34 * depth) * smoothstep(0., .12, y) * (1. - smoothstep(.90, 1., y));
}`;

export const snowFragment = `#version 300 es
precision highp float;
uniform float daylight;
in float alpha;
in float warm;
in float isSmoke;
out vec4 pixel;
void main() {
  float d = length(gl_PointCoord - .5);
  if (d > .5) discard;
  float m = isSmoke > .5 ? smoothstep(.5, .02, d) * smoothstep(.5, .08, d) : smoothstep(.5, .12, d);
  vec3 base = isSmoke > .5
    ? mix(vec3(.58,.64,.76), vec3(.94,.95,.97), daylight)
    : mix(vec3(.86,.92,1.), vec3(1.,.99,.97), daylight);
  vec3 col = mix(base, vec3(1.,.82,.56), warm * .75);
  pixel = vec4(col, m * alpha);
}`;
