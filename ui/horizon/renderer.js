import { createErg } from "./erg";
import { fullscreen, tide, alpine } from "./sky";
import { createReliefScene, hasReliefScene } from "./scenes";
import {
  mountainVertex,
  mountainFragment,
  lake,
  valley,
  snowVertex,
  snowFragment,
} from "./valley";

export function createRenderer(canvas, scene) {
  if (scene === "erg") return createErg(canvas);
  if (hasReliefScene(scene)) return createReliefScene(canvas, scene);
  const mountain = scene === "summit";
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: mountain,
    depth: true,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: "low-power",
  });
  if (!gl) throw Error("WebGL 2 unavailable");
  const resources = [];
  const dispose = () => {
    for (const release of resources.splice(0)) release();
  };
  const allocate = (type) => {
    const resource = gl["create" + type]();
    resources.push(() => gl["delete" + type](resource));
    return resource;
  };
  function pipeline(vertex, fragment) {
    const program = allocate("Program");
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
        throw Error(gl.getShaderInfoLog(shader));
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw Error(gl.getProgramInfoLog(program));
    const loc = {};
    for (const name of [
      "resolution",
      "eye",
      "time",
      "lens",
      "view",
      "reflected",
      "mirror",
      "daylight",
      "scrim",
      "chimney",
      "pan",
    ]) {
      loc[name] = gl.getUniformLocation(program, name);
    }
    gl.useProgram(program);
    if (loc.reflected) gl.uniform1i(loc.reflected, 1);
    return (mirror = 1, rw = w, rh = h, mode = "quad") => {
      gl.useProgram(program);
      if (loc.resolution) gl.uniform2f(loc.resolution, rw, rh);
      if (loc.eye) gl.uniform3fv(loc.eye, eye);
      if (loc.time) gl.uniform1f(loc.time, clock);
      if (loc.lens) gl.uniform1f(loc.lens, lens);
      if (loc.view) gl.uniformMatrix3fv(loc.view, false, view);
      if (loc.mirror) gl.uniform1f(loc.mirror, mirror);
      if (loc.daylight) gl.uniform1f(loc.daylight, daylight);
      if (loc.scrim) gl.uniform1f(loc.scrim, scrim);
      if (loc.chimney) gl.uniform2f(loc.chimney, chimney[0], chimney[1]);
      if (loc.pan) gl.uniform2f(loc.pan, panX, panY);
      if (mode === "indexed")
        gl.drawElements(gl.TRIANGLES, indexCount, indexType, 0);
      else if (mode === "points") gl.drawArrays(gl.POINTS, 0, 416);
      else gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
  }
  function texture(slot, edge) {
    gl.activeTexture(slot);
    const tex = allocate("Texture");
    gl.bindTexture(gl.TEXTURE_2D, tex);
    for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
      gl.texParameteri(gl.TEXTURE_2D, axis, edge);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return tex;
  }

  let sky,
    terrain,
    water,
    snow,
    indexCount = 0,
    indexType = 0;
  let reflFbo = null,
    reflTex = null,
    reflDepth = null;
  let view,
    eye,
    clock,
    lens,
    daylight = 0,
    scrim = 0,
    panX = 0,
    panY = 0;
  const chimney = [0, 0];
  let w = 0,
    h = 0,
    rw = 0,
    rh = 0;
  try {
    texture(gl.TEXTURE0, gl.REPEAT);
    const noise = new Uint8Array(256 * 256);
    let state = 888;
    for (let i = 0; i < noise.length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      noise[i] = state >>> 24;
    }
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R8,
      256,
      256,
      0,
      gl.RED,
      gl.UNSIGNED_BYTE,
      noise,
    );
    sky = pipeline(fullscreen, mountain ? alpine : tide);
    if (mountain) {
      terrain = pipeline(mountainVertex, mountainFragment);
      water = pipeline(fullscreen, lake);
      snow = pipeline(snowVertex, snowFragment);
      reflTex = texture(gl.TEXTURE1, gl.CLAMP_TO_EDGE);
      reflDepth = allocate("Renderbuffer");
      reflFbo = allocate("Framebuffer");
      const mesh = valley();
      indexCount = mesh.indexCount;
      indexType =
        mesh.indices instanceof Uint16Array
          ? gl.UNSIGNED_SHORT
          : gl.UNSIGNED_INT;
      gl.bindBuffer(gl.ARRAY_BUFFER, allocate("Buffer"));
      gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, allocate("Buffer"));
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 16, 12);
    }
  } catch (err) {
    dispose();
    throw err;
  }

  function resizeTargets(nw, nh) {
    w = nw;
    h = nh;
    if (!mountain) {
      gl.viewport(0, 0, w, h);
      return;
    }
    rw = Math.max(2, w >> 1);
    rh = Math.max(2, h >> 1);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, reflTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      rw,
      rh,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null,
    );
    gl.bindRenderbuffer(gl.RENDERBUFFER, reflDepth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, rw, rh);
    gl.bindFramebuffer(gl.FRAMEBUFFER, reflFbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      reflTex,
      0,
    );
    gl.framebufferRenderbuffer(
      gl.FRAMEBUFFER,
      gl.DEPTH_ATTACHMENT,
      gl.RENDERBUFFER,
      reflDepth,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  function draw(t, x, y, dl = 0, sc = 0) {
    clock = t;
    daylight = dl;
    scrim = sc;
    panX = x;
    panY = y;
    if (canvas.width !== w || canvas.height !== h)
      resizeTargets(canvas.width, canvas.height);
    lens = Math.min(1.48, Math.max(0.85, (w / h) * 1.07));
    const yaw = x * 0.082 + Math.sin(t * 0.095) * 0.028;
    const pitch =
      (mountain ? -0.039 : -0.085) - y * 0.042 + Math.sin(t * 0.22) * 0.01;
    const c = Math.cos(yaw),
      s = Math.sin(yaw),
      a = Math.cos(pitch),
      b = Math.sin(pitch);
    view = [c, 0, s, -s * b, a, c * b, s * a, b, -c * a];
    eye = mountain
      ? [
          0.72 * Math.sin(t * 0.115) + x * 1.65,
          5.1 + 0.2 * Math.sin(t * 0.185),
          10.7 + 0.58 * Math.cos(t * 0.145),
        ]
      : [0, 1.41 + 0.062 * Math.sin(t * 0.68), 0];

    if (!mountain) {
      sky(1, w, h);
      return;
    }

    // Project cabin chimney top (10.6, 6.65, -8.1) to normalized screen UV for subtle rising smoke
    const dx = 10.6 - eye[0],
      dy = 6.65 - eye[1],
      dz = -8.1 - eye[2];
    const cx = view[0] * dx + view[1] * dy + view[2] * dz;
    const cy = view[3] * dx + view[4] * dy + view[5] * dz;
    const cz = view[6] * dx + view[7] * dy + view[8] * dz;
    if (cz > 0.5) {
      chimney[0] = 0.5 + (0.5 * (cx * lens * (h / w))) / cz;
      chimney[1] = 0.5 + (0.5 * (cy * lens)) / cz;
    } else {
      chimney[0] = -1;
      chimney[1] = -1;
    }

    const horizon = Math.max(0, Math.min(1, 0.5 * (1 - (b / a) * lens)));
    const reflTop = Math.min(rh, Math.ceil((horizon + 0.04) * rh));
    const lakeTop = Math.min(h, Math.ceil(horizon * h) + 2);
    const skyBot = Math.max(0, Math.floor(horizon * h) - 2);

    // Pass 1: half-res, scissored, Early-Z terrain-first lake reflection into offscreen FBO.
    gl.bindFramebuffer(gl.FRAMEBUFFER, reflFbo);
    gl.viewport(0, 0, rw, rh);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, 0, rw, reflTop);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.depthFunc(gl.LESS);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.CULL_FACE);
    gl.frontFace(gl.CW);
    terrain(-1, rw, rh, "indexed");
    gl.disable(gl.CULL_FACE);
    gl.depthMask(false);
    sky(-1, rw, rh);

    // Pass 2: main framebuffer — Early-Z terrain first, then scissored sky, rippled lake & snowfall.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.SCISSOR_TEST);
    gl.depthMask(true);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.CULL_FACE);
    gl.frontFace(gl.CCW);
    terrain(1, w, h, "indexed");
    gl.disable(gl.CULL_FACE);
    gl.depthMask(false);
    gl.enable(gl.SCISSOR_TEST);
    if (skyBot < h) {
      gl.scissor(0, skyBot, w, h - skyBot);
      sky(1, w, h);
    }
    if (lakeTop > 0) {
      gl.scissor(0, 0, w, lakeTop);
      water(1, w, h);
    }
    gl.disable(gl.SCISSOR_TEST);

    // Pass 3: 380 GPU-computed drifting snowfall particles (zero VBO upload)
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    snow(1, w, h, "points");
    gl.disable(gl.BLEND);
    gl.depthMask(true);
  }
  return { draw, dispose };
}
