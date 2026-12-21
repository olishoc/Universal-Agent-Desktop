// Erg: relight a camera-projected relief mesh, using the supersampled bake in scripts/erg.
// UVs and the field run top to bottom. The upper half holds normalized proximity,
// the lower half stores exposure to crest winds. Limit camera travel at depth breaks.
import radiance from "../erg.webp";
import field from "../erg-field.webp";
import { getNoiseRG } from "./noise";

const header = `#version 300 es
precision highp float;
uniform sampler2D terrain;
uniform float clock;
`;
const GW = 320,
  GH = 180,
  GX = GW + 1,
  INDICES = GW * GH * 6;
const vertex =
  header +
  `
uniform vec2 eye, extent;
out vec2 uv;
out float near;
void main() {
  int id = gl_VertexID;
  uv = vec2(id % ${GX}, id / ${GX}) / vec2(${GW}., ${GH}.);
  near = textureLod(terrain,vec2(uv.x,uv.y*.499),0.).r;
  vec2 camera = eye*vec2(.004,.003) + vec2(.006*sin(clock*.135),.003*sin(clock*.18));
  vec2 center = vec2(.5 + .216*(1.-extent.x),.5);
  vec2 p = (uv-center-camera*(near-.17))*2./extent;
  gl_Position = vec4(p.x,-p.y,.5-near,1.);
}`;
const fragment =
  header +
  `
uniform sampler2D sand, wind;
in vec2 uv;
in float near;
out vec4 result;
float n(vec2 p){return textureLod(wind,p/256.,0.).r;}
float plume(vec2 p) {
  return .54*n(p)+.27*n(p*2.09+vec2(13.,clock*.06))+.13*n(p*4.17)+.06*n(p*8.4);
}
void main() {
  vec2 p=uv;
  // A narrow mirage band, fading out before the near ridges.
  float mirage = smoothstep(.26,.395,p.y)*(1.-smoothstep(.405,.49,p.y));
  p.y += .00095*mirage*(n(vec2(p.x*247.,p.y*35.+clock*.54))-.5);
  vec2 cloth=(uv-vec2(.673,.53))*vec2(4096.,2304.);
  float hem=smoothstep(10.,56.,cloth.x)*(1.-smoothstep(62.,94.,cloth.x));
  hem*=smoothstep(-127.,-106.,cloth.y)*(1.-smoothstep(-34.,-8.,cloth.y));
  p.y += hem*(sin(clock*1.73-cloth.x*.067)+.5*sin(clock*2.43-cloth.y*.05))*.00235;
  vec3 color=texture(sand,p).rgb;
  float strength=texture(terrain,vec2(uv.x,.5005+uv.y*.499)).r;
  if(strength>.003){
    vec2 q=vec2(p.x*22.-clock*.74,(p.y+p.x*.13)*117.+clock*.13);
    q.y+=1.63*n(q*.31);
    float gust=plume(q);
    float spindrift=strength*smoothstep(.35,.84,gust);
    color=mix(color,vec3(1.,.79,.51),spindrift*.46);
  }
  if(p.y>.28 && p.y<.615) {
    float fog=plume(vec2(p.x*8.-clock*.16,p.y*66.+clock*.04));
    color=mix(color,vec3(1.,.82,.61),.285*mirage*smoothstep(.26,.84,fog));
    // A moving subsurface wake, never a foreground creature.
    float age=mod(clock+154.,240.);
    if(age<35.){
      float behind=.035+age*.015-p.x;
      float v=p.y-.468-.009*sin(p.x*15.)+.083*behind;
      float dust=plume(vec2(p.x*29.-clock*.23,p.y*158.+clock*.09));
      float wake=exp(-abs(behind)*14.-abs(v)*112.)*smoothstep(-.011,.008,behind);
      wake*=smoothstep(0.,6.,age)*(1.-smoothstep(25.,35.,age));
      color=mix(color,vec3(1.,.86,.62),wake*dust*.89);
    }
  }
  if(near>.48){
    vec2 grain=floor(p*vec2(2800.,1575.));
    float seed=n(grain+.5);
    float sparkle=smoothstep(.998,1.,seed)*pow(.5+.5*sin(clock*1.42+grain.x*37.+grain.y),18.);
    color+=vec3(1.,.87,.57)*sparkle*.145*smoothstep(.33,.7,color.r);
  }
  result=vec4(color,1.);
}`;

export function createErg(canvas) {
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    powerPreference: "low-power",
  });
  if (!gl) throw Error("WebGL2 unavailable");
  const program = gl.createProgram();
  const textures = [],
    images = [];
  let disposed = false,
    loaded = 0,
    last;
  canvas.style.opacity = "0"; // Keep the CSS poster visible through decode and first upload.
  function dispose() {
    disposed = true;
    for (const image of images) image.onload = image.onerror = null;
    for (const tex of textures) gl.deleteTexture(tex);
    gl.deleteProgram(program);
    gl.deleteBuffer(indices);
    canvas.style.opacity = "";
  }
  const indices = gl.createBuffer();
  function texture(unit, name, wrap) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    const tex = gl.createTexture();
    textures.push(tex);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_MIN_FILTER,
      unit === 0 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR,
    );
    gl.uniform1i(gl.getUniformLocation(program, name), unit);
  }
  const location = gl.getUniformLocation.bind(gl, program);
  let clock, eye, extent;
  function draw(t, x, y) {
    if (disposed) return;
    if (loaded !== 2) {
      last = [t, x, y];
      return;
    }
    const ratio = ((canvas.width / canvas.height) * 9) / 16;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform1f(clock, t);
    gl.uniform2f(eye, x, y);
    gl.uniform2f(
      extent,
      0.987 * Math.min(1, ratio),
      0.987 * Math.min(1, 1 / ratio),
    );
    gl.drawElements(gl.TRIANGLES, INDICES, gl.UNSIGNED_SHORT, 0);
    if (canvas.style.opacity !== "1") canvas.style.opacity = "1";
  }
  try {
    for (const [type, src] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
        throw Error(gl.getShaderInfoLog(shader));
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    clock = location("clock");
    eye = location("eye");
    extent = location("extent");
    const faces = new Uint16Array(INDICES);
    for (let j = 0, k = 0; j < GH; j++)
      for (let i = 0; i < GW; i++) {
        const a = j * GX + i;
        faces.set([a, a + GX, a + 1, a + 1, a + GX, a + GX + 1], k);
        k += 6;
      }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, faces, gl.STATIC_DRAW);
    texture(2, "wind", gl.REPEAT);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RG8,
      256,
      256,
      0,
      gl.RG,
      gl.UNSIGNED_BYTE,
      getNoiseRG(2361),
    );
    for (const [unit, url] of [radiance, field].entries()) {
      const image = new Image();
      images.push(image);
      image.onload = () => {
        if (disposed || gl.isContextLost()) return;
        texture(unit, unit ? "terrain" : "sand", gl.CLAMP_TO_EDGE);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          unit ? gl.R8 : gl.RGBA,
          unit ? gl.RED : gl.RGBA,
          gl.UNSIGNED_BYTE,
          image,
        );
        if (!unit) gl.generateMipmap(gl.TEXTURE_2D);
        if (++loaded === 2 && last) draw(...last);
      };
      image.onerror = () => {
        canvas.dataset.status = "poster";
      };
      image.src = url;
    }
  } catch (error) {
    dispose();
    throw error;
  }
  return { draw, dispose };
}
