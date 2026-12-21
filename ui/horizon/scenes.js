// High-resolution 3D relief vistas with live WebGL2 animation and GPU particles.
// Each scene pairs a supersampled offline 3D bake (scripts/scenes/) with a depth/mask
// field texture (R = proximity depth, G = primary surface mask, B = secondary/sky mask).
import fjordImg from "../fjord.webp";
import fjordField from "../fjord-field.webp";
import orbitImg from "../orbit.webp";
import orbitField from "../orbit-field.webp";
import shrineImg from "../shrine.webp";
import shrineField from "../shrine-field.webp";
import calderaImg from "../caldera.webp";
import calderaField from "../caldera-field.webp";
import karstImg from "../karst.webp";
import karstField from "../karst-field.webp";
import { getNoiseRG } from "./noise";

const LEGACY = {
  aurora: "fjord",
  nebula: "orbit",
  rain: "shrine",
  ember: "caldera",
  canopy: "karst",
};

const GW = 320,
  GH = 180,
  GX = GW + 1,
  INDICES = GW * GH * 6;
const reliefVertex = `#version 300 es
precision highp float;
uniform sampler2D field;
uniform float clock;
uniform vec2 eye, extent, parallax;
out vec2 uv;
out vec2 suv;
out float near;
void main() {
  int id = gl_VertexID;
  uv = vec2(id % ${GX}, id / ${GX}) / vec2(${GW}., ${GH}.);
  // 5-tap smoothed proximity depth avoids stretching at sharp foreground silhouettes.
  vec2 tx = vec2(1. / ${GW}., 1. / ${GH}.) * 1.4;
  float d = textureLod(field, uv, 0.).r * .40
          + textureLod(field, uv + vec2(tx.x, 0.), 0.).r * .15
          + textureLod(field, uv - vec2(tx.x, 0.), 0.).r * .15
          + textureLod(field, uv + vec2(0., tx.y), 0.).r * .15
          + textureLod(field, uv - vec2(0., tx.y), 0.).r * .15;
  near = d;
  vec2 cam = eye * parallax + parallax * vec2(.85 * sin(clock * .125), .48 * sin(clock * .17));
  vec2 p = (uv - .5 - cam * (d - .22)) * 2. / extent;
  gl_Position = vec4(p.x, -p.y, .5 - d * .45, 1.);
  suv = vec2(p.x * .5 + .5, .5 + p.y * .5);
}`;

const fragCommon = `#version 300 es
precision highp float;
uniform sampler2D radiance, field, noise;
uniform float clock, daylight, scrim;
uniform vec2 resolution;
in vec2 uv;
in vec2 suv;
in float near;
out vec4 result;

float n2(vec2 p) { return textureLod(noise, p * .00390625, 0.).r; }
float fbm(vec2 p) {
  const mat2 rot = mat2(1.62, 1.24, -1.24, 1.62);
  float v = .53 * n2(p);
  p = rot * p + 13.7; v += .27 * n2(p);
  p = rot * p + 29.1; v += .135 * n2(p);
  return v + .065 * n2(rot * p + 7.3);
}
float h21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float dust() { return (n2(gl_FragCoord.xy) - .5) * .0085; }
vec3 gradeScrim(vec3 col, vec3 zen, vec3 base, float dl, float sc) {
  float y = 1. - suv.y; // 0 bottom, 1 top
  if (sc > .01) {
    col = mix(col, zen, smoothstep(.58, 1., y) * sc * mix(.34, .40, dl));
    col = mix(col, base, (1. - smoothstep(0., .26, y)) * sc * mix(.28, .22, dl));
  }
  vec2 q = suv - .5;
  col *= 1. - dot(q, q) * mix(.18, .08, dl);
  return col;
}
`;

// 1. Fjord — live rippling water, drifting multi-curtain aurora, rotating beacon beam, valley mist.
const fjordFrag =
  fragCommon +
  `
vec3 liveAurora(vec2 p, float t, float dl) {
  if (dl > .95) return vec3(0.);
  float x = (p.x - .5) * 2.1 + t * .014;
  float y = .565 - p.y; // positive above horizon
  if (y < .01) return vec3(0.);
  vec3 sum = vec3(0.);
  for (int i = 0; i < 3; i++) {
    float k = float(i);
    float arc = .14 + k * .062 + .038 * sin(x * 3.4 + k * 1.3 + t * .09)
              + .022 * sin(x * 7.2 - k * 1.1 - t * .06);
    float f = y - arc;
    if (f < -.02 || f > .26) continue;
    float veil = smoothstep(-.02, .022, f) * exp(-max(0., f) * (10.5 - k * 1.1));
    float rVal = n2(vec2(x * 165. + sin(t * .14 + k) * 3.5, k * 13. + t * .08));
    float rays = .45 + .55 * rVal * rVal;
    float fold = .35 + .65 * n2(vec2(58. * x + f * 12., k * 19. + t * .10));
    vec3 hue = mix(vec3(.08, .72, .56), vec3(.34, .20, .58), smoothstep(.02, .19, f));
    sum += hue * veil * rays * fold * (.45 + .55 * cos(x * 3.2 + k * 1.4));
  }
  return sum * .42 * (1. - dl);
}
void main() {
  vec2 p = clamp(uv, .001, .999);
  vec3 fld = textureLod(field, p, 0.).rgb;
  float depth = fld.r, water = fld.g, sky = fld.b;
  float t = clock;

  // Gentle live perspective ripples across the mirror fjord water
  vec2 sp = p;
  if (water > .01) {
    float hDist = max(.015, p.y - .5646);
    float z = 1. / hDist;
    vec2 wp = vec2((p.x - .5) * z * 3.6, z * 4.8);
    float w1 = n2(wp * vec2(.8, 2.6) + vec2(t * .26, -t * .38)) - .5;
    float w2 = n2(wp * vec2(1.9, 5.2) + vec2(-t * .34, t * .52)) - .5;
    float amp = water * smoothstep(0., .12, hDist) * (1. - smoothstep(.35, .65, hDist) * .2);
    sp.x = clamp(p.x + (w1 * .0038 + w2 * .0018) * amp, .001, .999);
    sp.y = clamp(p.y + (w1 * .0018 + w2 * .0010) * amp, .001, .999);
  }
  vec3 col = texture(radiance, sp).rgb;

  // Live drifting aurora curtains + subtle twinkling stars in the sky mask
  if (sky > .01) {
    col += liveAurora(p, t, daylight) * sky;
    if (daylight < .9) {
      vec2 g = p * vec2(260., 146.);
      vec2 id = floor(g), gv = fract(g) - .5;
      float r = h21(id + 3.7);
      if (r > .986) {
        vec2 o = (vec2(fract(r * 17.3), fract(r * 41.1)) - .5) * .62;
        float tw = .45 + .55 * sin(t * (1.8 + r * 3.2) + r * 43.);
        float s = smoothstep(.18, .02, length(gv - o)) * tw * smoothstep(.42, .12, p.y);
        col += vec3(.82, .90, 1.) * s * sky * (1. - daylight) * .72;
      }
    }
  }

  // Subtle live aurora shimmer reflected in the fjord water
  if (water > .02) {
    vec2 rp = vec2(sp.x, max(.01, 1.129 - sp.y));
    float fres = .22 + .78 * pow(1. - clamp((p.y - .56) * 2.2, 0., 1.), 2.2);
    col += liveAurora(rp, t, daylight) * water * fres * .36;
  }

  // Depth-gated low glacial sea-mist drifting between near & distant headlands
  float midDepth = smoothstep(.05, .14, depth) * smoothstep(.58, .32, depth) * (1. - sky);
  float mBand = exp(-pow((p.y - .565) / .042, 2.));
  if (midDepth * mBand > .005) {
    float mistN = fbm(vec2(p.x * 5.2 - t * .055, p.y * 18. + t * .012));
    vec3 mistCol = mix(vec3(.09, .18, .24), vec3(.78, .85, .90), daylight);
    col = mix(col, mistCol, midDepth * mBand * smoothstep(.30, .78, mistN) * .34);
  }

  // Subtle breathing lighthouse lantern pulse (exact projected beacon UV .6985, .5101)
  vec2 b = p - vec2(.6985, .5101);
  float pulse = .86 + .14 * sin(t * 1.45);
  col += vec3(.95, .56, .22) * exp(-length(b * vec2(1.77, 1.)) * 58.) * pulse * .16 * (1. - daylight * .6);
  // Slow breathing sweep on the twin faint horizontal lighthouse searchlight beams
  float sweep = .35 + .65 * pow(.5 + .5 * sin(t * .42), 2.);
  float beam = exp(-abs(b.y + b.x * .08) * (210. / (1. + abs(b.x) * 22.))) * exp(-abs(b.x) * 9.5) * smoothstep(.002, .016, abs(b.x));
  col += vec3(.90, .74, .46) * beam * sweep * .11 * (1. - daylight * .75);

  // Tasteful Nordic morning lift in light mode
  if (daylight > .01) {
    vec3 lift = mix(col * 1.18 + vec3(.08, .12, .16), vec3(.78, .85, .90), .52 * sky + .26 * (1. - depth) + .14);
    col = mix(col, lift, daylight * .86);
  }
  vec3 zen = mix(vec3(.02, .035, .07), vec3(.84, .88, .92), daylight);
  vec3 base = mix(vec3(.015, .028, .05), vec3(.82, .86, .90), daylight);
  result = vec4(gradeScrim(col, zen, base, daylight, scrim) + dust(), 1.);
}`;

// 2. Orbit — twinkling deep-space starfield, drifting icy ring glints, subtle limb aura & rare meteor.
const orbitFrag =
  fragCommon +
  `
void main() {
  vec2 p = clamp(uv, .001, .999);
  vec3 fld = textureLod(field, p, 0.).rgb;
  float depth = fld.r, ringLit = fld.g, sky = fld.b;
  float t = clock;
  vec3 col = texture(radiance, p).rgb;

  // Delicate twinkling pinpoint star overlay in deep space
  if (sky > .02 && daylight < .92) {
    for (int L = 0; L < 2; L++) {
      float sc = L == 0 ? 220. : 340.;
      vec2 g = p * vec2(sc * 1.77, sc);
      vec2 id = floor(g), gv = fract(g) - .5;
      float r = h21(id + float(L) * 19.3);
      if (r > (L == 0 ? .986 : .991)) {
        vec2 o = (vec2(fract(r * 13.7), fract(r * 37.9)) - .5) * .62;
        float tw = .35 + .65 * sin(t * (1.4 + r * 3.1) + r * 51.);
        float s = smoothstep(.18, .02, length(gv - o)) * tw;
        vec3 st = mix(vec3(.78, .88, 1.), vec3(1., .90, .74), fract(r * 23.));
        col += st * s * sky * (1. - daylight) * (L == 0 ? .75 : .42);
      }
    }
    // Rare delicate satellite/meteor glint every ~22s
    float cyc = floor(t / 22.);
    if (h21(vec2(cyc, 7.1)) > .62) {
      float lt = mod(t, 22.);
      if (lt < 1.6) {
        vec2 m = p - vec2(.18, .12) - vec2(.34, .18) * lt;
        if (m.x <= 0. && m.x > -.22) {
          float streak = exp(-abs(m.y - .52 * m.x) * 950.) * exp(m.x * 26.) * smoothstep(1.6, 1.1, lt);
          col += vec3(.86, .92, 1.) * streak * sky * (1. - daylight) * .75;
        }
      }
    }
  }

  // Subtle sparkling ice-crystal glints drifting along the sunlit Cassini rings
  if (ringLit > .08) {
    vec2 rp = (p - vec2(.6074, .3984)) * vec2(1.77, 1.);
    float ang = atan(rp.y, rp.x);
    float rad = length(rp);
    float gx = n2(vec2(rad * 420., ang * 110. - t * 2.2));
    float gx2 = gx * gx, gx4 = gx2 * gx2, gx8 = gx4 * gx4;
    float glint = gx8 * gx8 * gx2;
    float band = .5 + .5 * sin(ang * 5. - t * .35 + rad * 18.);
    col += vec3(1., .96, .88) * ringLit * (glint * .48 + band * .03);
  }

  // Soft breathing upper-left solar diffraction warmth
  float breath = .90 + .10 * sin(t * .38);
  col += vec3(.32, .28, .22) * exp(-length(p - vec2(-.05, .04)) * 3.4) * breath * .08 * sky;

  // High-altitude pale atmospheric lift in light mode
  if (daylight > .01) {
    vec3 daySky = mix(vec3(.86, .84, .80), vec3(.66, .74, .84), smoothstep(.65, 0., p.y));
    vec3 lift = mix(col * 1.15 + vec3(.14, .14, .15), daySky, sky * .82 + (1. - depth) * .16);
    col = mix(col, lift, daylight * .86);
  }
  vec3 zen = mix(vec3(.015, .018, .032), vec3(.84, .86, .89), daylight);
  vec3 base = mix(vec3(.012, .014, .022), vec3(.84, .84, .85), daylight);
  result = vec4(gradeScrim(col, zen, base, daylight, scrim) + dust(), 1.);
}`;

// 3. Shrine — 3D perspective expanding concentric raindrop ripples, lantern flicker, drifting mist.
const shrineFrag =
  fragCommon +
  `
// Concentric expanding raindrop ripple height gradient on 3D projected water plane
vec2 rainRipples(vec2 wp, float t, float scale) {
  vec2 g = wp * scale;
  vec2 id = floor(g), f = fract(g);
  vec2 grad = vec2(0.);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 cell = id + vec2(i, j);
      float r = h21(cell + scale * 3.1);
      if (r < .32) continue;
      float phase = fract(t * (.48 + r * .36) + r * 17.3);
      vec2 center = vec2(i, j) + vec2(fract(r * 13.7), fract(r * 29.3)) * .72 + .14;
      vec2 d = f - center;
      float dist = length(d);
      float rad = phase * .58;
      float diff = dist - rad;
      float env = exp(-diff * diff * 185.) * (1. - phase) * smoothstep(0., .08, phase);
      float wave = sin(diff * 46.) * env;
      grad += (d / max(dist, .001)) * wave;
    }
  }
  return grad;
}
void main() {
  vec2 p = clamp(uv, .001, .999);
  vec3 fld = textureLod(field, p, 0.).rgb;
  float depth = fld.r, water = fld.g, glow = fld.b;
  float t = clock;

  vec2 sp = p;
  float ripSpec = 0.;
  if (water > .01) {
    float hDist = max(.012, p.y - .4975);
    float z = 1. / hDist;
    vec2 wp = vec2((p.x - .5) * z * 2.2, z * 1.45);
    vec2 g1 = rainRipples(wp, t, 1.55);
    // Gentle ambient lake breath underneath raindrop rings
    float swell = (n2(wp * vec2(1.4, 3.6) + vec2(t * .22, -t * .30)) - .5) * .45;
    vec2 grad = g1 * 1.15 + vec2(swell * .3, swell * .55);
    float amp = water * smoothstep(0., .09, hDist);
    sp.x = clamp(p.x + grad.x * .0048 * amp, .001, .999);
    sp.y = clamp(p.y + grad.y * .0024 * amp, .001, .999);
    ripSpec = (length(g1) * 1.15 + abs(swell) * .18) * amp;
  }
  vec3 col = texture(radiance, sp).rgb;

  // Delicate silver moonlight & warm lantern catch along ripple ring crests
  if (water > .01 && ripSpec > .01) {
    float nearLantern = exp(-length((p - vec2(.7278, .68)) * vec2(2.4, 3.2)));
    vec3 glintCol = mix(vec3(.42, .56, .72), vec3(1., .64, .26), clamp(nearLantern * 1.1, 0., 1.));
    col += glintCol * ripSpec * mix(.14, .09, daylight);
  }

  // Organic warm candle flicker on stone Yukimi-doro lantern & its water reflection
  if (glow > .01) {
    float flick = .07 * sin(t * 5.3) + .045 * sin(t * 11.7 + 1.2) + .03 * sin(t * 19.1 + 3.4);
    col *= 1. + flick * glow;
    col += vec3(.95, .42, .10) * glow * flick * .22;
  }

  // Slow drifting low mountain mist ribbons gliding strictly behind the Torii gate
  float behindTorii = smoothstep(.36, .24, depth) * (1. - water * .7);
  float mBand = exp(-pow((p.y - .47) / .068, 2.));
  if (behindTorii * mBand > .005) {
    float m1 = fbm(vec2(p.x * 4.8 - t * .045, p.y * 16. + t * .01));
    float m2 = fbm(vec2(p.x * 8.2 + t * .032, p.y * 22. - t * .008));
    vec3 mistCol = mix(vec3(.16, .24, .32), vec3(.82, .86, .89), daylight);
    col = mix(col, mistCol, behindTorii * mBand * smoothstep(.32, .80, m1 * .65 + m2 * .35) * .36);
  }

  // Subtle serene silver-rain morning lift in light mode
  if (daylight > .01) {
    vec3 lift = mix(col * 1.15 + vec3(.14, .18, .22), vec3(.80, .84, .87), .34 + .28 * (1. - depth));
    col = mix(col, lift, daylight * .82);
  }
  vec3 zen = mix(vec3(.02, .035, .06), vec3(.82, .86, .89), daylight);
  vec3 base = mix(vec3(.015, .026, .044), vec3(.80, .84, .88), daylight);
  result = vec4(gradeScrim(col, zen, base, daylight, scrim) + dust(), 1.);
}`;

// 4. Caldera — viscous advected molten lava flow, pulsing cliff under-glow, heat shimmer, drifting steam.
const calderaFrag =
  fragCommon +
  `
vec3 lavaRamp(float t) {
  t = clamp(t, 0., 1.);
  vec3 c0 = vec3(.06, .01, .005);
  vec3 c1 = vec3(.62, .08, .01);
  vec3 c2 = vec3(1.18, .42, .05);
  vec3 c3 = vec3(1.45, 1.05, .42);
  if (t < .35) return mix(c0, c1, t / .35);
  if (t < .72) return mix(c1, c2, (t - .35) / .37);
  return mix(c2, c3, (t - .72) / .28);
}
void main() {
  vec2 p = clamp(uv, .001, .999);
  vec3 fld = textureLod(field, p, 0.).rgb;
  float depth = fld.r, heat = fld.g, glow = fld.b;
  float t = clock;

  // Subtle rising convective heat-shimmer directly above active magma channels
  float belowHeat = textureLod(field, clamp(p + vec2(0., .035), .001, .999), 0.).g;
  float shimmerMask = max(heat, belowHeat * .75) * smoothstep(.28, .92, p.y);
  vec2 sp = p;
  if (shimmerMask > .02) {
    float sx = n2(vec2(p.x * 165., p.y * 55. + t * 5.8)) - .5;
    float sy = n2(vec2(p.x * 115. + 9.2, p.y * 72. + t * 4.4)) - .5;
    sp = clamp(p + vec2(sx, sy) * .0022 * shimmerMask, .001, .999);
  }
  vec3 col = texture(radiance, sp).rgb;

  // Live slow viscous flow & thermal pulsing inside the molten lava river veins
  float surge = .88 + .12 * sin(t * .92) + .06 * sin(t * 2.15 + 1.3);
  if (heat > .02) {
    float z = 1. / max(.04, p.y - .44);
    vec2 lp = vec2((p.x - .5) * z * 4.2, z * 2.8 + t * .52);
    float f1 = fbm(lp * 1.15);
    float f2 = fbm(lp * 2.35 + vec2(f1 * 3.2 - t * .28, t * .36));
    float pulse = (.68 + .58 * f2) * surge;
    float liveH = clamp(heat * pulse + (f2 - .48) * heat * .38, 0., 1.);
    vec3 liveCol = lavaRamp(liveH);
    col = mix(col, liveCol, smoothstep(.04, .32, heat) * .52);
  }

  // Synced warm copper-orange volcanic bounce breathing across canyon cliff undersides
  if (glow > .01) {
    float breathe = (surge - 1.) * 1.65;
    col += vec3(.92, .26, .05) * glow * breathe * .34;
  }

  // Slow drifting depth-gated volcanic steam & under-lit ash plume
  float midSmoke = smoothstep(.02, .12, depth) * smoothstep(.62, .26, depth) + (1. - smoothstep(0., .04, depth)) * smoothstep(.52, .12, p.y);
  float sBand = exp(-pow((p.y - .44) / .14, 2.));
  float nearPlume = exp(-pow((p.x - .46 - max(0., .38 - p.y) * .85) / .14, 2.)) * smoothstep(.42, .22, p.y);
  float sWeight = midSmoke * sBand + nearPlume * .9;
  if (sWeight > .005) {
    float sn = fbm(vec2(p.x * 4.2 - t * .048, p.y * 8.5 + t * .038));
    vec3 sCol = mix(vec3(.09, .06, .07), vec3(.44, .15, .05), clamp(glow * 1.2 + nearPlume * .85 + sBand * .35, 0., 1.));
    col = mix(col, sCol, clamp(sWeight * smoothstep(.34, .82, sn) * .28, 0., .38));
  }

  // Steaming overcast highland tone in light mode
  if (daylight > .01) {
    vec3 lift = mix(col * 1.12 + vec3(.14, .11, .10), vec3(.84, .80, .77), .38 + .26 * (1. - depth));
    col = mix(col, lift, daylight * .82);
  }
  vec3 zen = mix(vec3(.02, .016, .026), vec3(.84, .81, .79), daylight);
  vec3 base = mix(vec3(.025, .014, .012), vec3(.82, .78, .76), daylight);
  result = vec4(gradeScrim(col, zen, base, daylight, scrim) + dust(), 1.);
}`;

// 5. Karst — depth-gated flowing sea-of-cloud ribbons, volumetric dawn god-rays, rippled Li River.
const karstFrag =
  fragCommon +
  `
void main() {
  vec2 p = clamp(uv, .001, .999);
  vec3 fld = textureLod(field, p, 0.).rgb;
  float depth = fld.r, water = fld.g, sky = fld.b;
  float t = clock;

  // Gentle live ripples across the glassy jade-silver Li River
  vec2 sp = p;
  if (water > .01) {
    float hDist = max(.014, p.y - .5702);
    float z = 1. / hDist;
    vec2 wp = vec2((p.x - .5) * z * 3.4, z * 4.2);
    float w1 = n2(wp * vec2(.85, 2.8) + vec2(t * .20, -t * .28)) - .5;
    float w2 = n2(wp * vec2(2.1, 5.4) + vec2(-t * .26, t * .38)) - .5;
    float amp = water * smoothstep(0., .10, hDist);
    sp.x = clamp(p.x + (w1 * .0034 + w2 * .0014) * amp, .001, .999);
    sp.y = clamp(p.y + (w1 * .0014 + w2 * .0008) * amp, .001, .999);
  }
  vec3 col = texture(radiance, sp).rgb;

  // 3 depth-gated misty cloud ribbons gliding serenely BETWEEN the receding karst spires!
  vec3 mistFar = mix(vec3(.58, .54, .44), vec3(.90, .88, .82), daylight);
  vec3 mistMid = mix(vec3(.30, .44, .45), vec3(.84, .88, .86), daylight);
  float gate1 = smoothstep(.03, .10, depth) * smoothstep(.28, .16, depth) * (1. - sky);
  float b1 = exp(-pow((p.y - .46) / .068, 2.));
  if (gate1 * b1 > .005) {
    float n1 = fbm(vec2(p.x * 3.8 - t * .038, p.y * 14. + t * .006));
    col = mix(col, mistFar, gate1 * b1 * smoothstep(.30, .78, n1) * .42);
  }

  float gate2 = smoothstep(.14, .24, depth) * smoothstep(.52, .34, depth) * (1. - sky);
  float b2 = exp(-pow((p.y - .52) / .056, 2.));
  if (gate2 * b2 > .005) {
    float n2v = fbm(vec2(p.x * 5.2 + t * .030 + 7.1, p.y * 18. - t * .005));
    col = mix(col, mistMid, gate2 * b2 * smoothstep(.32, .80, n2v) * .36);
  }

  // Subtle softly breathing crepuscular golden god-rays fanning through the central karst pass
  vec2 sunUV = vec2(.4950, .3378);
  vec2 ds = (p - sunUV) * vec2(1.77, 1.);
  if (p.y > sunUV.y - .18) {
    float ang = atan(ds.y, ds.x);
    float dist = length(ds);
    float rays = pow(.5 + .5 * sin(ang * 13. + fbm(vec2(ang * 3.5, t * .18)) * 3.6), 1.9);
    float fan = exp(-dist * 2.5) * smoothstep(.03, .16, dist) * smoothstep(1.15, .15, abs(ang - 1.57));
    float occ = clamp(sky + smoothstep(.42, .08, depth) * .65, 0., 1.);
    col += vec3(.98, .78, .44) * rays * fan * occ * (.095 + .028 * sin(t * .45));
  }

  // Tiny warm flicker on the solitary bamboo sampan lantern & its golden water glint
  float lp = exp(-length((p - vec2(.5701, .7367)) * vec2(1.77, 1.)) * 85.);
  float lf = .08 * sin(t * 5.8) + .05 * sin(t * 12.4 + 1.7);
  col += vec3(1., .56, .18) * lp * (.16 + lf);

  if (daylight > .01) {
    vec3 lift = mix(col * 1.12 + vec3(.10, .12, .11), vec3(.86, .89, .86), .26 + .24 * (1. - depth));
    col = mix(col, lift, daylight * .78);
  }
  vec3 zen = mix(vec3(.025, .065, .085), vec3(.84, .89, .87), daylight);
  vec3 base = mix(vec3(.02, .048, .056), vec3(.84, .88, .86), daylight);
  result = vec4(gradeScrim(col, zen, base, daylight, scrim) + dust(), 1.);
}`;

// Zero-VBO GPU-computed ambient particle pass shared across all 5 scenes (mode 0..4)
const particleVertex = `#version 300 es
precision highp float;
uniform float clock, daylight;
uniform vec2 resolution, eye;
uniform int mode; // 0 fjord snow, 1 orbit dust, 2 shrine rain+splashes, 3 caldera embers, 4 karst motes
out float alpha;
out float shape; // 0 round, 1 angled rain streak, 2 flat splash ellipse
out vec3 tint;

float h1(float n) { return fract(sin(n * 127.1 + 311.7) * 43758.5453); }
void main() {
  float id = float(gl_VertexID);
  float px = min(resolution.x, resolution.y) / 720.;
  float t = clock;
  shape = 0.;
  vec2 pos = vec2(-2.);
  float sz = 1.;
  alpha = 0.;
  tint = vec3(1.);

  if (mode == 0) {
    // Gentle polar drifting snow & mist motes
    float depth = .35 + mod(id, 3.) * .32;
    float spd = (.018 + .024 * depth) * (.75 + .5 * h1(id * 3.1));
    float y = fract(h1(id * 2.13) + t * spd);
    float sway = sin(t * (.4 + .25 * depth) + id * 1.7) * .016 * depth;
    float x = fract(h1(id * 1.17) + t * (.005 + .006 * depth) + sway - eye.x * .022 * depth);
    pos = vec2(x, y);
    sz = clamp((1.1 + 1.5 * depth) * px, 1.1, 3.6);
    float warm = exp(-length((pos - vec2(.6985, .5101)) * vec2(1.77, 1.)) * 14.) * (1. - daylight);
    tint = mix(vec3(.86, .92, 1.), vec3(1., .78, .48), warm);
    alpha = (.14 + .28 * depth) * smoothstep(0., .10, y) * smoothstep(1., .88, y);
  } else if (mode == 1) {
    // Ultra-fine drifting sunlit exosphere dust motes
    float depth = .3 + mod(id, 3.) * .35;
    float x = fract(h1(id * 1.73) + t * (.0035 + .004 * depth) - eye.x * .018 * depth);
    float y = fract(h1(id * 2.91) + sin(t * .18 + id) * .02 - eye.y * .012 * depth);
    pos = vec2(x, y);
    sz = clamp((1.0 + 1.1 * depth) * px, 1.0, 2.8);
    tint = vec3(.90, .88, .84);
    alpha = (.08 + .16 * depth) * (.5 + .5 * sin(t * (1.2 + h1(id * 4.7) * 2.) + id * 9.)) * (1. - daylight * .6);
  } else if (mode == 2) {
    if (id < 160.) {
      // Fine angled falling rain streaks in 3 depth planes
      float depth = .38 + mod(id, 3.) * .31;
      float spd = (.48 + .38 * depth) * (.85 + .3 * h1(id * 5.1));
      float y = fract(h1(id * 2.71) + t * spd);
      float x = fract(h1(id * 1.37) - y * .065 - eye.x * .025 * depth);
      pos = vec2(x, y);
      sz = clamp((14. + 16. * depth) * px, 8., 42.);
      shape = 1.;
      float warm = exp(-length((pos - vec2(.7278, .579)) * vec2(2.0, 2.4)) * 6.5);
      tint = mix(mix(vec3(.68, .80, .94), vec3(.92, .95, .98), daylight), vec3(1., .74, .42), warm * .75);
      alpha = (.10 + .16 * depth + warm * .14) * smoothstep(0., .06, y) * smoothstep(1., .92, y);
    } else {
      // Delicate transient water-surface raindrop splash rings
      float sid = id - 160.;
      float life = fract(t * (.85 + .55 * h1(sid * 3.7)) + h1(sid * 7.3));
      float cyc = floor(t * (.85 + .55 * h1(sid * 3.7)) + h1(sid * 7.3));
      float x = fract(h1(sid * 1.9 + cyc * 11.3));
      float y = .54 + pow(h1(sid * 4.3 + cyc * 5.7), .78) * .42;
      float persp = smoothstep(.52, .96, y);
      pos = vec2(x, y);
      sz = clamp((4. + (10. + 18. * persp) * life) * px, 3., 34.);
      shape = 2.;
      float warm = exp(-length((pos - vec2(.74, .70)) * vec2(2.6, 3.8)) * 5.5);
      tint = mix(vec3(.72, .84, .96), vec3(1., .74, .40), warm * .7);
      float onRock = smoothstep(.56, .65, x) * smoothstep(.58, .68, y);
      alpha = (1. - life) * smoothstep(0., .12, life) * (.10 + .10 * persp) * (1. - onRock);
    }
  } else if (mode == 3) {
    // Glowing rising volcanic embers curving upward in convective drafts
    float depth = .32 + mod(id, 3.) * .34;
    float spd = (.035 + .048 * depth) * (.75 + .55 * h1(id * 3.9));
    float life = fract(t * spd + h1(id * 7.1));
    float startX = .5 + (h1(id * 1.43) - .5) * .96;
    float drift = sin(t * (.75 + .45 * depth) + id * 2.3 + life * 5.5) * .042 * depth + life * .055;
    float x = fract(startX + drift - eye.x * .028 * depth);
    float y = 1.02 - life * 1.04;
    pos = vec2(x, y);
    sz = clamp((1.5 + 2.4 * depth * (1. - life * .55)) * px, 1.2, 5.2);
    float flick = .55 + .45 * sin(t * (4.5 + h1(id * 6.3) * 7.) + id * 17.);
    tint = mix(vec3(1., .86, .42), vec3(1., .32, .06), smoothstep(0., .72, life));
    alpha = smoothstep(0., .10, life) * smoothstep(1., .28, life) * flick * (.38 + .42 * depth) * (1. - daylight * .55);
  } else if (mode == 4) {
    // Delicate sunlit drifting mist/pollen motes + tiny quiet gliding birds across golden pass
    if (id < 95.) {
      float depth = .35 + mod(id, 3.) * .32;
      float x = fract(h1(id * 1.51) + t * (.008 + .007 * depth) - eye.x * .02 * depth);
      float y = fract(h1(id * 2.83) - t * (.004 + .004 * depth) + sin(t * .45 + id) * .018);
      pos = vec2(x, y);
      sz = clamp((1.2 + 1.5 * depth) * px, 1.1, 3.6);
      float sunNear = exp(-length((pos - vec2(.49, .38)) * vec2(1.77, 1.)) * 2.6);
      tint = mix(vec3(.88, .92, .88), vec3(1., .90, .66), .45 + .55 * sunNear);
      alpha = (.10 + .18 * depth + sunNear * .18) * (.55 + .45 * sin(t * 1.6 + id * 8.));
    } else {
      float bid = id - 95.;
      float x = fract(.32 + bid * .028 + t * (.0065 + .0015 * h1(bid * 3.1)));
      float y = .24 + h1(bid * 5.7) * .18 + sin(t * 1.1 + bid * 2.4) * .008;
      pos = vec2(x, y);
      sz = clamp((1.6 + 1.1 * h1(bid * 2.3)) * px, 1.4, 3.2);
      tint = vec3(.14, .20, .20);
      alpha = smoothstep(.24, .34, x) * smoothstep(.74, .64, x) * .55;
    }
  }
  gl_Position = vec4(pos.x * 2. - 1., 1. - pos.y * 2., 0., 1.);
  gl_PointSize = sz;
}`;

const particleFragment = `#version 300 es
precision highp float;
in float alpha;
in float shape;
in vec3 tint;
out vec4 pixel;
void main() {
  vec2 c = gl_PointCoord - .5;
  float m = 0.;
  if (shape < .5) {
    float d = length(c);
    if (d > .5) discard;
    m = smoothstep(.5, .08, d);
  } else if (shape < 1.5) {
    // Slender slightly angled rain streak
    vec2 r = vec2(c.x * .995 + c.y * .10, -c.x * .10 + c.y * .995);
    m = smoothstep(.075, .01, abs(r.x)) * smoothstep(.5, .12, abs(r.y));
    if (m <= .005) discard;
  } else {
    // Foreshortened elliptical splash ring on water plane
    float d = length(vec2(c.x, c.y * 3.2));
    m = exp(-pow((d - .34) * 18., 2.));
    if (m <= .01) discard;
  }
  pixel = vec4(tint, m * alpha);
}`;

const SCENES = {
  fjord: {
    img: fjordImg,
    fld: fjordField,
    frag: fjordFrag,
    parallax: [0.0075, 0.0045],
    mode: 0,
    count: 140,
  },
  orbit: {
    img: orbitImg,
    fld: orbitField,
    frag: orbitFrag,
    parallax: [0.0095, 0.0052],
    mode: 1,
    count: 80,
  },
  shrine: {
    img: shrineImg,
    fld: shrineField,
    frag: shrineFrag,
    parallax: [0.0068, 0.0042],
    mode: 2,
    count: 200,
  },
  caldera: {
    img: calderaImg,
    fld: calderaField,
    frag: calderaFrag,
    parallax: [0.008, 0.0048],
    mode: 3,
    count: 160,
  },
  karst: {
    img: karstImg,
    fld: karstField,
    frag: karstFrag,
    parallax: [0.0085, 0.0048],
    mode: 4,
    count: 110,
  },
};

export function hasReliefScene(name) {
  return Boolean(SCENES[LEGACY[name] || name]);
}

export function createReliefScene(canvas, rawName) {
  const cfg = SCENES[LEGACY[rawName] || rawName];
  if (!cfg) throw Error("Unknown relief scene: " + rawName);
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: true,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: "low-power",
  });
  if (!gl) throw Error("WebGL 2 unavailable");

  const textures = [],
    programs = [],
    images = [];
  let disposed = false,
    loaded = 0,
    last = null,
    indices = null;
  canvas.style.opacity = "0";

  function dispose() {
    disposed = true;
    for (const img of images) img.onload = img.onerror = null;
    for (const tex of textures) gl.deleteTexture(tex);
    for (const prg of programs) gl.deleteProgram(prg);
    if (indices) gl.deleteBuffer(indices);
    canvas.style.opacity = "";
  }

  function compile(vsSrc, fsSrc) {
    const prg = gl.createProgram();
    programs.push(prg);
    for (const [type, src] of [
      [gl.VERTEX_SHADER, vsSrc],
      [gl.FRAGMENT_SHADER, fsSrc],
    ]) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      gl.attachShader(prg, sh);
      gl.deleteShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS))
        throw Error(gl.getShaderInfoLog(sh));
    }
    gl.linkProgram(prg);
    if (!gl.getProgramParameter(prg, gl.LINK_STATUS))
      throw Error(gl.getProgramInfoLog(prg));
    return prg;
  }

  function bindTex(unit, prg, name, wrap, mip) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    const tex = gl.createTexture();
    textures.push(tex);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_MIN_FILTER,
      mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.useProgram(prg);
    gl.uniform1i(gl.getUniformLocation(prg, name), unit);
    return tex;
  }

  let mainPrg, partPrg, uMain, uPart;
  function draw(t, x, y, dl = 0, sc = 0) {
    if (disposed) return;
    if (loaded !== 2) {
      last = [t, x, y, dl, sc];
      return;
    }
    const w = canvas.width,
      h = canvas.height;
    const ratio = (w / h) * (9 / 16);
    gl.viewport(0, 0, w, h);

    // Pass 1: 320x180 depth-displaced 3D relief vista with live surface & atmosphere shader
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.depthFunc(gl.LESS);
    gl.disable(gl.BLEND);
    gl.clearDepth(1);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(mainPrg);
    gl.uniform1f(uMain.clock, t);
    gl.uniform2f(uMain.eye, x, y);
    gl.uniform2f(
      uMain.extent,
      0.968 * Math.min(1, ratio),
      0.968 * Math.min(1, 1 / ratio),
    );
    gl.uniform2f(uMain.parallax, cfg.parallax[0], cfg.parallax[1]);
    gl.uniform1f(uMain.daylight, dl);
    gl.uniform1f(uMain.scrim, sc);
    gl.uniform2f(uMain.resolution, w, h);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
    gl.drawElements(gl.TRIANGLES, INDICES, gl.UNSIGNED_SHORT, 0);

    // Pass 2: zero-VBO GPU ambient particles
    if (cfg.count > 0) {
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(partPrg);
      gl.uniform1f(uPart.clock, t);
      gl.uniform1f(uPart.daylight, dl);
      gl.uniform2f(uPart.resolution, w, h);
      gl.uniform2f(uPart.eye, x, y);
      gl.uniform1i(uPart.mode, cfg.mode);
      gl.drawArrays(gl.POINTS, 0, cfg.count);
      gl.disable(gl.BLEND);
      gl.depthMask(true);
    }
    if (canvas.style.opacity !== "1") canvas.style.opacity = "1";
  }

  try {
    mainPrg = compile(reliefVertex, cfg.frag);
    partPrg = compile(particleVertex, particleFragment);
    const loc = (p, names) =>
      Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(p, n)]));
    uMain = loc(mainPrg, [
      "clock",
      "eye",
      "extent",
      "parallax",
      "daylight",
      "scrim",
      "resolution",
    ]);
    uPart = loc(partPrg, ["clock", "daylight", "resolution", "eye", "mode"]);

    indices = gl.createBuffer();
    const faces = new Uint16Array(INDICES);
    for (let j = 0, k = 0; j < GH; j++) {
      for (let i = 0; i < GW; i++) {
        const a = j * GX + i;
        faces[k++] = a;
        faces[k++] = a + GX;
        faces[k++] = a + 1;
        faces[k++] = a + 1;
        faces[k++] = a + GX;
        faces[k++] = a + GX + 1;
      }
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, faces, gl.STATIC_DRAW);

    // 256x256 tileable RG8 noise (R = grain, G = pre-baked periodic FBM)
    bindTex(2, mainPrg, "noise", gl.REPEAT, false);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RG8,
      256,
      256,
      0,
      gl.RG,
      gl.UNSIGNED_BYTE,
      getNoiseRG(4219),
    );

    for (const [unit, url, name] of [
      [0, cfg.img, "radiance"],
      [1, cfg.fld, "field"],
    ]) {
      const img = new Image();
      images.push(img);
      img.onload = () => {
        if (disposed || gl.isContextLost()) return;
        bindTex(unit, mainPrg, name, gl.CLAMP_TO_EDGE, unit === 0);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          img,
        );
        if (unit === 0) gl.generateMipmap(gl.TEXTURE_2D);
        if (++loaded === 2 && last) draw(...last);
      };
      img.onerror = () => {
        canvas.dataset.status = "poster";
      };
      img.src = url;
    }
  } catch (err) {
    dispose();
    throw err;
  }
  return { draw, dispose };
}
