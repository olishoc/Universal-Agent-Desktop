// All vectors are in world space: Y up, the viewer looks down -Z.
// z = 0.9999 places fullscreen sky/water passes behind terrain so Early-Z skips occluded pixels.
export const fullscreen = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p*2.-1.,.9999,1.);
}`;

export const common = `#version 300 es
precision highp float;
uniform vec2 resolution;
uniform float time;
uniform vec3 eye;
uniform mat3 view;
uniform sampler2D grain;
uniform float lens;
uniform float daylight;
uniform float scrim;
out vec4 pixel;
float noise2(vec2 p) { return textureLod(grain, p*.00390625, 0.).r; }
float fbm(vec2 p) {
  const mat2 rot = mat2(1.65,1.21,-1.21,1.65);
  float v = .53*noise2(p);
  p = rot*p; v += .27*noise2(p);
  p = rot*p; v += .135*noise2(p);
  return v + .065*noise2(rot*p);
}
vec3 ray() {
  vec2 p = (2.*gl_FragCoord.xy-resolution)/resolution.y;
  return view * normalize(vec3(p,lens));
}
float sq(float a) { return a*a; }
float dust() { return (noise2(gl_FragCoord.xy)-.5)*.011; }
vec3 filmic(vec3 x) {
  x = max(x, 0.);
  vec3 lin = x * x;
  vec3 mapped = (lin * (2.51 * lin + .03)) / (lin * (2.43 * lin + .59) + .14);
  return sqrt(clamp(mapped, 0., 1.));
}
vec3 gradeScrim(vec3 col, vec3 zenith, vec3 base, float dl, float sc) {
  vec2 uv = gl_FragCoord.xy / resolution;
  if (sc > .01) {
    col = mix(col, zenith, smoothstep(.56, 1., uv.y) * sc * mix(.42, .44, dl));
    col = mix(col, base, (1. - smoothstep(0., .30, uv.y)) * sc * mix(.34, .24, dl));
  }
  vec2 q = uv - .5;
  col *= 1. - dot(q, q) * mix(.30, .12, dl);
  return col;
}
`;

// Tide: Golden Hour Pacific (dark) <-> Morning Haze (light)
export const tide =
  common +
  `
vec3 sunDir() {
  return normalize(mix(vec3(.50,.068,-.863), vec3(.44,.235,-.866), daylight));
}
vec3 horizonCol() {
  return mix(vec3(.96,.58,.41), vec3(.95,.91,.86), daylight);
}
vec3 zenithCol() {
  return mix(vec3(.032,.075,.165), vec3(.58,.72,.83), daylight);
}
vec3 sky(vec3 d, vec3 sun, bool clouds) {
  float y = max(d.y, 0.);
  float distSun = length(d - sun);
  float glow = exp(-2.7 * distSun);
  vec3 hor = horizonCol();
  vec3 mid = mix(vec3(.21,.28,.47), vec3(.78,.86,.92), daylight);
  vec3 zen = zenithCol();
  vec3 col = mix(hor, mid, smoothstep(-.02, .30, y));
  col = mix(col, zen, smoothstep(.22, .80, y));
  col += mix(vec3(.62,.29,.10), vec3(.32,.26,.18), daylight) * glow;
  if (clouds && y > .012) {
    vec2 wind = d.xz / (y + .068) * vec2(1.06, 1.85);
    wind.x += time * .006;
    float warp = fbm(wind * .46);
    float n = fbm(wind * 1.62 + warp);
    float mask = smoothstep(.39, .72, n) * smoothstep(.012, .145, y);
    vec3 cLit = mix(vec3(.96,.52,.38), vec3(.99,.97,.95), daylight);
    vec3 cShad = mix(vec3(.15,.14,.24), vec3(.70,.77,.85), daylight);
    vec3 cloud = mix(cLit, cShad, smoothstep(.42, .73, n + .17 * y));
    // Silver lining along backlit cloud rims
    float rim = mask * (1. - mask) * glow * mix(3.4, 2.2, daylight);
    col = mix(col, cloud + glow * mix(vec3(.92,.54,.26), vec3(.36,.32,.24), daylight), mask * mix(.86, .74, daylight));
    col += mix(vec3(1.0,.68,.40), vec3(1.0,.96,.88), daylight) * rim;
    float high = fbm(wind * vec2(.84, 4.0) - time * .004);
    col += mix(vec3(.24,.15,.12), vec3(.14,.15,.17), daylight) * smoothstep(.46, .82, high) * smoothstep(0., .14, y);
  }
  // 3-tier analytic bloom + limb-darkened sun disc
  vec3 bloomTint = mix(vec3(1.0,.76,.48), vec3(1.0,.94,.82), daylight);
  col += bloomTint * (.68 * exp(-distSun * 11.) + .45 * exp(-distSun * 36.) + .35 * exp(-distSun * 140.));
  float sunRad = mix(.028, .024, daylight);
  if (distSun < sunRad) {
    float r2 = sq(distSun / sunRad);
    float limb = 1. - .36 * r2;
    col = mix(col, mix(vec3(2.3,1.72,1.08), vec3(2.1,1.98,1.75), daylight) * limb, smoothstep(sunRad, sunRad * .86, distSun));
  }
  return col;
}
// 5 directional trochoidal/Gerstner ocean swells with single-pass analytic gradients.
float swell(vec2 p) {
  float t = time * .78;
  return .108 * sin(dot(p, vec2(.36, .92)) - t * 1.18 + .42 * sin(p.x * .64 + t * .42))
       + .068 * sin(dot(p, vec2(-.68, 1.38)) + t * 1.44)
       + .042 * sin(dot(p, vec2(.96, -1.62)) - t * 1.82)
       + .024 * sin(dot(p, vec2(-1.42, -2.55)) + t * 2.24)
       + .013 * sin(dot(p, vec2(2.35, 3.85)) - t * 2.75);
}
vec3 swellGrad(vec2 p) {
  float t = time * .78;
  float s0 = p.x * .64 + t * .42;
  float a1 = dot(p, vec2(.36, .92)) - t * 1.18 + .42 * sin(s0);
  float a2 = dot(p, vec2(-.68, 1.38)) + t * 1.44;
  float a3 = dot(p, vec2(.96, -1.62)) - t * 1.82;
  float a4 = dot(p, vec2(-1.42, -2.55)) + t * 2.24;
  float a5 = dot(p, vec2(2.35, 3.85)) - t * 2.75;
  float h = .108*sin(a1) + .068*sin(a2) + .042*sin(a3) + .024*sin(a4) + .013*sin(a5);
  float c1 = .108*cos(a1), c2 = .068*cos(a2), c3 = .042*cos(a3), c4 = .024*cos(a4), c5 = .013*cos(a5);
  float dx = c1*(.36 + .2688*cos(s0)) - c2*.68 + c3*.96 - c4*1.42 + c5*2.35;
  float dy = c1*.92 + c2*1.38 - c3*1.62 - c4*2.55 + c5*3.85;
  return vec3(h, dx, dy);
}
float ripple(vec2 p, float h, float detail) {
  float t = time * .78;
  p.y += 1.65 * h;
  vec2 a = p * vec2(.94, 2.75);
  float r = noise2(a + vec2(.24, -.86) * t);
  float v = .098 * r + .041 * noise2(a * 2.4 + vec2(.75, 1.42) * t + r);
  if (detail > .001) {
    v += detail * (.018 * noise2(a * 6.2 - t * 2.2 + r * 2.) + .007 * noise2(a * 13. + t * 3.4));
  }
  return h + v;
}
void main() {
  vec3 d = ray();
  vec3 sun = sunDir();
  vec3 hor = horizonCol();
  vec3 col;
  if (d.y >= -.001) {
    col = sky(d, sun, true);
    // Coastal headlands with aerial perspective & sunlit crest rim (upper sky skips all fbm fetches)
    if (d.y < .23) {
      float a = atan(d.x, -d.z);
      float sunA = atan(sun.x, -sun.z);
      float ad = abs(a - sunA * .65);
      for (int i = 0; i < 3; i++) {
        float k = float(i);
        float mask = smoothstep(.07 + .115 * k, .82, ad);
        if (d.y >= .228 * mask - .014 * k) continue;
        float h0 = fbm(vec2(a * 9.5 + k * 41., 2.));
        float h = (h0 * .175 + .038) * mask - .014 * k;
        if (d.y < h) {
          // Finite-difference along azimuth toward sun for sunlit ridge rim
          float da = sign(sunA - a) * .018;
          float h2 = (fbm(vec2((a + da) * 9.5 + k * 41., 2.)) * .175 + .038) * mask - .014 * k;
          float slope = clamp((h - h2) * 18., 0., 1.);
          float crest = smoothstep(h - .014, h, d.y) * (.30 + .70 * slope);
          // i=0 is farthest ridge (heaviest aerial haze); i=2 is closest headland (deepest silhouette)
          float depthHaze = (.58 - .22 * k) * exp(-max(h, 0.) * 2.2);
          vec3 ridgeBase = mix(vec3(.075,.078,.138), vec3(.34,.42,.52), daylight);
          vec3 ridgeHaze = mix(vec3(.88,.50,.38), vec3(.86,.89,.92), daylight);
          col = mix(ridgeBase, ridgeHaze, depthHaze);
          col += mix(vec3(1.05,.56,.26), vec3(.52,.50,.45), daylight) * crest * (.55 - .14 * k);
        }
      }
    }
    // Horizon mist band
    col += mix(vec3(.96,.62,.44), vec3(.96,.94,.90), daylight) * mix(.15, .18, daylight) * exp(-abs(d.y) * 52.);
  } else {
    float t = -eye.y / d.y;
    if (-d.y > .032) {
      float sw = smoothstep(.032, .28, -d.y);
      for (int i = 0; i < 3; i++) {
        vec2 p = eye.xz + d.xz * t;
        t = mix(t, (swell(p) * sw - eye.y) / d.y, .60);
      }
    }
    vec2 p = eye.xz + d.xz * t;
    float e = clamp(t * .0016, .009, .26);
    // fwidth anti-moire filtering suppresses distant high-frequency shimmer
    float fw = fwidth(p.x) + fwidth(p.y);
    float detail = (1. - smoothstep(5., 22., t)) * (1. - smoothstep(.35, 1.8, fw * 4.5));
    vec3 sg = swellGrad(p);
    float h = ripple(p, sg.x, detail);
    float hx = ripple(p + vec2(e, 0.), sg.x + e * sg.y, detail);
    float hy = ripple(p + vec2(0., e), sg.x + e * sg.z, detail);
    vec3 n = normalize(vec3(h - hx, e * 1.72, h - hy));
    vec3 r = reflect(d, n);
    r.y = abs(r.y);
    float nv = 1. - clamp(dot(-d, n), 0., 1.);
    float nv2 = nv * nv;
    float f = .04 + .96 * nv2 * nv2;
    vec3 deepDark = mix(vec3(.012,.068,.122), vec3(.062,.255,.295), smoothstep(-.18, .34, h));
    vec3 deepLight = mix(vec3(.12,.33,.40), vec3(.22,.48,.53), smoothstep(-.18, .34, h));
    vec3 deep = mix(deepDark, deepLight, daylight);
    // Backlit subsurface teal glow through wave crests
    float sDot = max(dot(-d, sun), 0.);
    float sDot2 = sDot * sDot;
    float sss = sDot2 * sDot2 * smoothstep(.03, .22, h);
    deep += mix(vec3(.02,.24,.22), vec3(.08,.32,.30), daylight) * sss;
    col = mix(deep, sky(r, sun, false), f * mix(.86, .74, daylight));
    // Specular reflection + stochastic sparkling glitter
    float s = length(r - sun);
    float sparkle = smoothstep(.60, .90, noise2(p * 26. + vec2(time * .65, -time * .48)));
    float spec = exp(-sq(s / .055)) * (.78 + .85 * sparkle) + .11 * exp(-sq(s / .22));
    col += mix(vec3(2.5,1.52,.72), vec3(1.5,1.38,1.15), daylight) * spec;
    col += mix(vec3(.42,.18,.08), vec3(.14,.12,.10), daylight) * exp(-abs(d.x - sun.x) * 5.8) * f;
    // Distance horizon haze + subtle atmospheric mist
    col = mix(col, hor * mix(.86, .96, daylight), .50 * smoothstep(28., 360., t));
    col += mix(vec3(.95,.58,.38), vec3(.95,.93,.89), daylight) * .10 * exp(-abs(d.y) * 55.);
  }
  // Linear-space filmic tonemap + subtle warmth/saturation preservation + in-shader legibility scrim
  col = filmic(col);
  float luma = dot(col, vec3(.2126, .7152, .0722));
  col = mix(vec3(luma), col, mix(1.06, .92, daylight));
  col = max(col, mix(vec3(.043,.098,.138) * .35, vec3(0.), daylight));
  vec3 scZen = mix(vec3(.035,.058,.115), vec3(.86,.90,.94), daylight);
  vec3 scBot = mix(vec3(.028,.045,.082), vec3(.88,.90,.93), daylight);
  col = gradeScrim(col, scZen, scBot, daylight, scrim);
  pixel = vec4(col + dust(), 1.);
}`;

// Summit sky: Moonlit Aurora Hamlet (dark) <-> Blue-Hour Alpine Dawn (light)
export const alpine =
  common +
  `
uniform float mirror;
uniform vec2 chimney;
void main() {
  vec3 d = ray();
  d.y *= mirror;
  float night = 1. - daylight;
  vec3 horN = vec3(.34,.28,.40), midN = vec3(.078,.155,.265), zenN = vec3(.018,.028,.092);
  vec3 horD = vec3(.93,.89,.88), midD = vec3(.78,.84,.93), zenD = vec3(.58,.68,.84);
  vec3 c = mix(mix(horN, horD, daylight), mix(midN, midD, daylight), smoothstep(-.04, .24, d.y));
  c = mix(c, mix(zenN, zenD, daylight), smoothstep(.16, .66, d.y));

  vec2 uv = vec2(atan(d.x, -d.z), asin(clamp(d.y, -1., 1.)));

  // Two jittered star layers (no visible grid alignment), fading smoothly in daylight & skipped in lake mirror
  if (night > .05 && d.y > 0. && mirror > 0.) {
    float elev = smoothstep(0., .30, d.y) * night;
    for (int L = 0; L < 2; L++) {
      float sc = L == 0 ? 155. : 240.;
      vec2 g = uv * sc;
      vec2 id = floor(g);
      float s1 = noise2(id + float(L) * 37. + .5);
      if (s1 >= (L == 0 ? .978 : .985)) {
        vec2 j = vec2(noise2(id + 13.7), noise2(id + 71.3)) * .56 - .28;
        float dist = length(fract(g) - .5 - j);
        float star = 1. - smoothstep(.01, L == 0 ? .18 : .14, dist);
        float tw = .64 + .36 * sin(time * (1.4 + float(L) * .8) + s1 * 711.);
        vec3 stCol = mix(vec3(.86,.92,1.), vec3(1.,.93,.84), fract(s1 * 53.));
        c += stCol * star * tw * elev * (L == 0 ? .95 : .65);
      }
    }
  }

  // Desaturated, vertical-rayed multi-curtain aurora (emerald base -> violet crest)
  if (night > .05) {
    float x = uv.x + time * .012;
    for (int i = 0; i < 3; i++) {
      float k = float(i);
      float arc = .245 + k * .088 + .058 * sin(x * 4.8 + k) + .038 * sin(9.6 * x - 1.2 * k) + .020 * sin(x * 15. + k + time * .14);
      float f = uv.y - arc;
      if (f < -.026 || f > .38) continue;
      float veil = smoothstep(-.026, .022, f) * exp(-max(0., f) * (9.5 - k * 1.2));
      float rays = .56 + .44 * sq(noise2(vec2(x * 195. + sin(time * .12 + k) * 4., k * 11. + time * .06)));
      float folds = noise2(vec2(82. * x + 8. * f + sin(13. * x) * 2.5, k * 19. + time * .09));
      vec3 hue = mix(vec3(.18,.72,.62), vec3(.44,.24,.64), smoothstep(.02, .22, f));
      c += hue * veil * rays * (.24 + .52 * folds) * (.56 + .40 * cos(4.6 * x + k * 1.3)) * night * .92;
    }
  }

  // Moon (bright moonlit glow at night, subtle translucent pale moon at blue-hour dawn)
  vec2 moon = uv - vec2(-.39, .223);
  float rad = length(moon);
  c += mix(vec3(.48,.60,.88), vec3(.14,.16,.20), daylight) * exp(-rad * 15.);
  if (rad < .031) {
    float crater = .09 * noise2(moon * 139.);
    vec3 mNight = vec3(1.15, 1.18, 1.24) - crater;
    vec3 mDay = mix(c, vec3(.96,.97,.99) - crater * .35, .55);
    c = mix(mNight, mDay, daylight);
  }

  // Rare irregular shooting star (only ~30% of 19s cycles)
  if (night > .2 && mirror > 0.) {
    float cyc = floor(time / 19.);
    float prob = noise2(vec2(cyc * 13.7, 4.2));
    if (prob > .68) {
      float lt = mod(time, 19.);
      if (lt < 1.8) {
        vec2 meteor = uv - vec2(.56, .48) + vec2(.62, .36) * lt;
        if (meteor.x >= 0. && meteor.x < .45) {
          c += vec3(.82,.92,1.) * exp(-abs(meteor.y - .58 * meteor.x) * 760.) * exp(-meteor.x * 17.) * night;
        }
      }
    }
  }

  c = filmic(c);
  if (mirror > 0.) {
    vec3 scZen = mix(vec3(.024,.036,.078), vec3(.85,.88,.93), daylight);
    vec3 scBot = mix(vec3(.024,.036,.072), vec3(.87,.89,.93), daylight);
    c = gradeScrim(c, scZen, scBot, daylight, scrim);
  }
  pixel = vec4(c + dust(), 1.);
}`;
