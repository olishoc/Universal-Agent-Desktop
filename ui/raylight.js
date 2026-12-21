// Optical bench light engine. See docs/DESIGN.md §2.
// The DOM layout is the scene: every element with data-glass="<height>" is a glass slab standing on
// the bench at that height (CSS px). Two passes share the same lamp:
//   bench  (behind the DOM): refracted silk, contact-hardening soft shadows of the real panels,
//          dispersive caustics from light that passed through them, analytic volumetric haze.
//   glints (over the DOM, screen-blended): Fresnel bevel highlights with chromatic fringes on panel edges.
// Cost control: adaptive resolution, 40 fps cap focused / 8 fps unfocused / 0 hidden, one still
// frame for reduced motion, panel rects re-read every few frames only.

const MAX = 12;
const VERT = `#version 300 es
in vec2 v;void main(){gl_Position=vec4(v,0.,1.);}`;

const COMMON = `#version 300 es
precision highp float;
uniform vec2 R;uniform float S;uniform float T;uniform vec3 L;uniform vec3 LC;uniform float E;uniform float D;
uniform int N;uniform vec4 B[${MAX}];uniform vec2 P[${MAX}];
out vec4 o;
float rr(vec2 p,vec2 b,float r){r=min(r,min(b.x,b.y));vec2 q=abs(p)-b+r;return length(max(q,0.))+min(max(q.x,q.y),0.)-r;}
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float vnoise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);}
vec2 px(){return vec2(gl_FragCoord.x,R.y-gl_FragCoord.y)/S;}
`;

const BENCH = `${COMMON}
// Caustic brightness of light refracted by a gently wavy glass surface: 1/|det(I + kH)|.
vec3 caustic(vec2 q,float t,float k){
  vec2 w0=vec2(1.3,.4),w1=vec2(-.5,1.1),w2=vec2(.8,-1.2),w3=vec2(-1.4,-.7);
  float a0=sin(dot(w0,q)+t*.42),a1=sin(dot(w1,q)-t*.34+1.3),a2=sin(dot(w2,q)+t*.26+2.1),a3=sin(dot(w3,q)-t*.48+.4);
  mat2 H=-.34*(a0*outerProduct(w0,w0)+a1*outerProduct(w1,w1)+a2*outerProduct(w2,w2)+a3*outerProduct(w3,w3));
  vec3 c;
  for(int i=0;i<3;i++){mat2 J=mat2(1.)+k*(1.+.07*float(i-1))*H;c[i]=1./max(abs(determinant(J)),.08);}
  return clamp((c-1.)*.075,0.,1.4);
}
// Calm, single-sheet folded silk veil (no high-frequency moire fibres), anchored low-left.
vec3 silk(vec2 uv,float t,vec3 ink,vec3 highlight){
  float x=uv.x,y=uv.y;
  float centre=.70+.10*sin(3.4*x+t*.22)+.065*sin(6.1*x-t*.15+.9);
  float width=.11*sin(4.6*x+t*.24)+.058*sin(8.2*x-t*.14+.5);
  float f=(y-centre)/sqrt(width*width+.0022);
  float ax=abs(f),edge=abs(f-.84);
  float body=smoothstep(0.,1.,1.-ax);
  float rim=exp(-edge*22.)+.24*exp(-abs(f+.86)*32.);
  float gleam=pow(max(0.,sin(4.4*x+t*.20+.4)),3.);
  vec3 col=mix(ink,highlight,clamp(.42+.44*f+.26*gleam,0.,1.));
  float fadeRight=1.-smoothstep(.15,.95,uv.x)*.45;
  return col*((body*.22+.055*exp(-f*f*.45))*(.72+.48*gleam)+(.04+.18*gleam)*rim)*fadeRight;
}
void main(){
  vec2 p=px();
  float t=T*.28;
  vec3 trans=vec3(1.),caus=vec3(0.);
  vec3 glassT=mix(vec3(.88,.89,.92),vec3(.62,.65,.72),D);
  for(int i=0;i<${MAX};i++){
    if(i>=N)break;
    vec2 c=B[i].xy,b=B[i].zw;float r=P[i].x,h=P[i].y;
    float s=h/max(L.z,h+1.);
    vec2 q=p+(L.xy-p)*s;
    float d=rr(q-c,b,r);
    float w=8.+.45*h+30.*h/max(L.z-h,12.);
    float occ=1.-smoothstep(-w,w,d);
    if(occ<.002)continue;
    trans*=mix(vec3(1.),glassT,occ);
    caus+=occ*caustic((q-c)/76.+float(i)*3.7,t,.58+.24*E)*(1.-smoothstep(-28.,0.,d));
  }
  vec2 uv=p*S/R;vec2 focus=L.xy*S/R;
  vec2 a=uv+vec2(.018,.024)*(focus-.5);
  vec3 warmLamp=mix(vec3(1.,.824,.659),LC/(1.+LC),.38);
  float d=length(p-L.xy)/max(L.z,.01);
  float fade=1./(1.+d*d*2.35);
  float glow=exp(-pow(length((uv-vec2(.28,.76))*vec2(1.9,2.8)),2.));
  vec3 haze=vec3(.106,.094,.212)*glow+vec3(.048,.056,.118)*exp(-3.4*length(uv-vec2(.76,.24)));
  vec3 veil=silk(a,t,vec3(.165,.137,.314),vec3(.557,.525,.784));
  vec3 darkCol=vec3(.027,.031,.051)+haze+veil*.72+warmLamp*fade*(.095+.042*E);
  darkCol*=mix(vec3(1.),trans,.22);
  darkCol+=caus*fade*warmLamp*.065;

  // Backlit dust motes drifting gently upward inside the warm lamp cone
  if(D>.05 && fade>.24){
    vec2 zp=(p-L.xy*.032+vec2(0.,T*6.5))/56.;
    vec2 cell=floor(zp);
    float seed=hash(cell);
    if(seed>.76){
      vec2 jitter=.18+.64*vec2(seed,hash(cell+11.3));
      float rd=length(fract(zp)-jitter);
      float mote=exp(-rd*rd*680.)*(.45+.55*sin(T*.9+seed*63.));
      float cone=smoothstep(.24,.68,fade);
      darkCol+=vec3(1.,.87,.72)*mote*cone*.30*D;
    }
  }

  // Sunlit gallery paper in Light Mode: #F4F2EE with subtle glass-of-water caustics
  vec3 paper=vec3(.957,.949,.933)-vec3(.035,.032,.042)*glow-veil.bgr*vec3(.08,.07,.06);
  paper*=mix(vec3(1.),trans,.12);
  paper+=vec3(.96,.90,.82)*fade*.025-vec3(.038,.036,.032)*caus.r*.55;

  vec3 col=mix(paper,darkCol,D);
  col+=(hash(gl_FragCoord.xy)-.5)/150.;
  o=vec4(col,1.);
}`;

const GLINTS = `${COMMON}
void main(){
  vec2 p=px();
  vec3 col=vec3(0.);
  for(int i=0;i<${MAX};i++){
    if(i>=N)break;
    vec2 c=B[i].xy,b=B[i].zw;float r=P[i].x,h=P[i].y;
    float d=rr(p-c,b,r);
    const float bw=2.8;
    if(d>1.6||d<-bw-1.2)continue;
    vec2 e=vec2(.6,0.);
    vec2 g=normalize(vec2(rr(p+e.xy-c,b,r)-rr(p-e.xy-c,b,r),rr(p+e.yx-c,b,r)-rr(p-e.yx-c,b,r))+1e-5);
    float u=clamp(-d/bw,0.,1.);
    float ang=mix(1.3,.05,u);
    vec3 pos=vec3(p,h),ld=normalize(L-pos),hv=normalize(ld+vec3(0,0,1));
    vec3 sp;
    for(int k=0;k<3;k++){float a=ang+float(k-1)*.085;vec3 nk=vec3(g*sin(a),cos(a));sp[k]=pow(max(dot(nk,hv),0.),120.);}
    float fres=.04+.96*pow(1.-cos(ang),5.);
    float mask=smoothstep(1.6,-.2,d)*smoothstep(-bw-1.2,-bw+.3,d);
    float att=1./(1.+dot(L.xy-p,L.xy-p)/(L.z*L.z*2.5));
    col+=LC*sp*(.9+2.6*fres)*mask*att*mix(.35,.85,D);
    float facing=max(dot(g,normalize(L.xy-p)),0.);
    col+=LC*facing*att*smoothstep(1.1,0.,abs(d+.45))*mix(.04,.12,D);
  }
  o=vec4(col,1.);
}`;

function kelvin(k) {
  const t = k / 100;
  const r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592);
  const g =
    t <= 66
      ? 99.4708025861 * Math.log(t) - 161.1195681661
      : 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  const b =
    t >= 66
      ? 255
      : t <= 19
        ? 0
        : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  return [r, g, b].map((v) => Math.min(255, Math.max(0, v)) / 255);
}
export const sources = {
  claude: { k: 3100, tint: [1, 0.63, 0.51], mix: 0.73 },
  gemini: { k: 7200, tint: [0.63, 0.58, 1], mix: 0.8 },
  gpt: { k: 6800, tint: [0.37, 0.96, 0.87], mix: 0.88 },
  local: { k: 8000, tint: [0.39, 0.78, 1], mix: 0.9 },
  none: { k: 7400, tint: [0.55, 0.71, 1], mix: 0.88 },
};
export function lampColor(source = "none") {
  const s = sources[source] || sources.none;
  const c = kelvin(s.k);
  return c.map((v, i) => v * (1 - s.mix) + s.tint[i] * s.mix);
}

function program(gl, frag) {
  const shader = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
      throw Error(gl.getShaderInfoLog(s));
    return s;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, frag));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS))
    throw Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 3, -1, -1, 3]),
    gl.STATIC_DRAW,
  );
  const loc = gl.getAttribLocation(prog, "v");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const U = {};
  for (const n of ["R", "S", "T", "L", "LC", "E", "D", "N", "B", "P"])
    U[n] = gl.getUniformLocation(prog, n);
  return U;
}
function context(canvas, frag) {
  const gl = canvas?.getContext("webgl2", {
    antialias: false,
    alpha: false,
    depth: false,
    stencil: false,
    powerPreference: "low-power",
  });
  if (!gl) return null;
  try {
    return { gl, U: program(gl, frag), canvas };
  } catch (e) {
    console.warn("Lighting pass disabled:", e.message);
    return null;
  }
}

export function startLight(benchCanvas, _glintCanvas, { onLight } = {}) {
  const bench = context(benchCanvas, BENCH);
  if (!bench) return null;
  const glints = null;
  const state = {
    scale: 0.34,
    energy: 0,
    target: 0,
    hibernating: false,
    flash: 0,
    dark: 1,
    still: false,
    live: true,
    color: lampColor("none"),
    lamp: [innerWidth * 0.62, innerHeight * 0.3, 400],
    pointer: null,
  };
  const rects = new Float32Array(MAX * 4),
    props = new Float32Array(MAX * 2),
    gaps = new Float32Array(64),
    radii = new WeakMap();
  let count = 0,
    frame = 0,
    timer = 0,
    last = 0,
    rafLast = 0,
    gapCount = 0,
    cooldown = 0,
    n = 0,
    drawn = false,
    lastMove = -1e9,
    sent = "";
  const start = performance.now();

  function measure() {
    let i = 0;
    for (const el of document.querySelectorAll("[data-glass]")) {
      if (i >= MAX) break;
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8 || r.bottom < 0 || r.top > innerHeight)
        continue;
      let radius = radii.get(el);
      if (radius === undefined) {
        radius = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
        radii.set(el, radius);
      }
      rects.set(
        [r.left + r.width / 2, r.top + r.height / 2, r.width / 2, r.height / 2],
        i * 4,
      );
      props.set([radius, Number(el.dataset.glass) || 40], i * 2);
      i++;
    }
    count = i;
  }
  function target(t) {
    const now = performance.now();
    if (!state.still && state.pointer && now - lastMove < 3500)
      return state.pointer;
    const busy =
      state.target > 0.5 &&
      [...document.querySelectorAll("[data-lamp='work']")].pop();
    const rest = busy || document.querySelector("[data-lamp='rest']");
    const r = rest?.getBoundingClientRect();
    // At rest the lamp hangs up and to the right of the composer, clear of the text it lights.
    const x = r ? r.left + r.width * (busy ? 0.5 : 0.68) : innerWidth * 0.6;
    const y = r ? r.top - (busy ? 40 : 170) : innerHeight * 0.3;
    const sway = r
      ? Math.sin(t * 0.21) * r.width * 0.28
      : Math.sin(t * 0.21) * innerWidth * 0.15;
    return [x + sway, y + Math.cos(t * 0.17) * 26];
  }
  function size(ctx, scale) {
    const w = Math.max(64, Math.round(innerWidth * scale)),
      h = Math.max(64, Math.round(innerHeight * scale));
    if (ctx.canvas.width !== w || ctx.canvas.height !== h) {
      ctx.canvas.width = w;
      ctx.canvas.height = h;
    }
    return w / innerWidth;
  }
  function draw(ctx, scale, t) {
    const { gl, U } = ctx;
    const s = size(ctx, scale);
    gl.viewport(0, 0, ctx.canvas.width, ctx.canvas.height);
    gl.uniform2f(U.R, ctx.canvas.width, ctx.canvas.height);
    gl.uniform1f(U.S, s);
    gl.uniform1f(U.T, t);
    gl.uniform3f(U.L, ...state.lamp);
    const boost =
      (state.dark ? 3.4 : 1.35) * (1 + 0.55 * state.energy + 0.9 * state.flash);
    gl.uniform3f(U.LC, ...state.color.map((c) => Math.pow(c, 2.2) * boost));
    gl.uniform1f(U.E, Math.min(1, state.energy + state.flash));
    gl.uniform1f(U.D, state.dark);
    gl.uniform1i(U.N, count);
    gl.uniform4fv(U.B, rects);
    gl.uniform2fv(U.P, props);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  function tick(now) {
    frame = 0;
    if (document.hidden || state.hibernating) return;
    const raw = rafLast ? now - rafLast : 33.3;
    rafLast = now;
    const focused = state.live || document.hasFocus();
    const active = focused && !state.still;
    const minStep = focused ? 33 : 42;
    if (active && drawn && now - last < minStep - 5) {
      timer = setTimeout(
        () => {
          timer = 0;
          schedule();
        },
        Math.max(8, minStep - (now - last) - 6),
      );
      return;
    }
    // Resolution follows frame delivery: smoothly scale resolution down if overloaded instead of chopping fps.
    if (active && raw < 160) {
      gaps[gapCount++ % gaps.length] = raw;
      if (gapCount >= gaps.length && gapCount % 16 === 0 && now > cooldown) {
        const sorted = Array.from(gaps).sort((a, b) => a - b);
        const median = sorted[gaps.length >> 1];
        if (median > minStep * 1.45 && state.scale > 0.24) {
          state.scale = Math.max(0.24, state.scale * 0.85);
          cooldown = now + 2000;
        } else if (median < minStep * 1.15 && state.scale < 0.45) {
          state.scale = Math.min(0.45, state.scale * 1.05);
          cooldown = now + 3000;
        }
      }
    }
    const dt = Math.min(180, now - last || minStep);
    last = now;
    drawn = true;
    const t = state.still ? 0 : (now - start) / 1000;
    if (n++ % 60 === 0 || state.still || !focused) measure();
    const [gx, gy] = target(t);
    const k = state.still
      ? 1
      : 1 -
        Math.exp(-dt / (state.pointer && now - lastMove < 3500 ? 160 : 900));
    if (!window.getSelection()?.toString()) {
      state.lamp[0] += (gx - state.lamp[0]) * k;
      state.lamp[1] += (gy - state.lamp[1]) * k;
    }
    state.lamp[2] = state.dark
      ? 380 + Math.sin(t * 0.3) * 40 - 60 * state.energy
      : 760;
    state.energy += (state.target - state.energy) * (1 - Math.exp(-dt / 700));
    state.flash *= Math.exp(-dt / 260);
    // CSS lighting vars repaint every glass panel, so they move in ~1% steps, not every frame.
    if (n % 3 === 0 || state.still) {
      const key = `${(state.lamp[0] / innerWidth).toFixed(2)} ${(state.lamp[1] / innerHeight).toFixed(2)} ${(Math.round(state.energy * 20) / 20).toFixed(2)}`;
      if (key !== sent) {
        sent = key;
        onLight?.(
          state.lamp[0] / innerWidth,
          state.lamp[1] / innerHeight,
          state.energy,
        );
      }
    }
    draw(bench, Math.min(devicePixelRatio, 2) * state.scale, t);
    if (glints) draw(glints, Math.min(devicePixelRatio, 1.15) * 0.6, t);
    // Keep the ambient silk veil, caustics, and dust motes smoothly alive while visible.
    if (active) {
      timer = setTimeout(
        () => {
          timer = 0;
          schedule();
        },
        Math.max(8, minStep - 8),
      );
    }
  }
  function schedule() {
    clearTimeout(timer);
    timer = 0;
    if (!frame && !document.hidden && !state.hibernating)
      frame = requestAnimationFrame(tick);
  }
  const move = (e) => {
    state.pointer = [e.clientX, e.clientY];
    lastMove = performance.now();
    if (!state.still && (state.live || document.hasFocus())) schedule();
  };
  const wake = () => {
    drawn = false;
    last = 0;
    schedule();
  };
  const onFocus = () => {
    if (state.live && frame) return;
    wake();
  };
  addEventListener("pointermove", move, { passive: true });
  addEventListener("resize", wake);
  document.addEventListener("visibilitychange", wake);
  addEventListener("focus", onFocus);
  schedule();
  return {
    set({ energy, dark, still, source, flash, live, hibernating }) {
      if (live !== undefined) state.live = !!live;
      if (energy !== undefined) state.target = energy;
      if (dark !== undefined) state.dark = dark ? 1 : 0;
      if (still !== undefined) state.still = still;
      if (source !== undefined) state.color = lampColor(source);
      if (flash) state.flash = 1;
      if (hibernating !== undefined) state.hibernating = !!hibernating;
      if (state.hibernating) {
        clearTimeout(timer);
        cancelAnimationFrame(frame);
        frame = 0;
        return;
      }
      wake();
    },
    refresh: wake,
    stop() {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", wake);
      removeEventListener("focus", onFocus);
      removeEventListener("pointermove", move);
      removeEventListener("resize", wake);
      for (const c of [bench, glints])
        c?.gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
