import { memo, useEffect, useRef, useState } from "react";
import {
  Aperture,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  MountainSnow,
  Waves,
  Sunset,
  Wind,
  Music2,
  Compass,
  Orbit,
  Landmark,
  Flame,
  Mountain,
} from "lucide-react";
import { ergPlayer } from "./ergAudio";
import { createRenderer } from "./renderer";
import { sceneryBudget, shouldFreezeScenery } from "../hibernate.mjs";

export const SCENERY_ORDER = [
  "tide",
  "summit",
  "erg",
  "fjord",
  "orbit",
  "shrine",
  "caldera",
  "karst",
];
export const RELIEF_SCENES = new Set([
  "fjord",
  "orbit",
  "shrine",
  "caldera",
  "karst",
]);
export const LEGACY_SCENES = {
  aurora: "fjord",
  nebula: "orbit",
  rain: "shrine",
  ember: "caldera",
  canopy: "karst",
};
export const SCENE_NAMES = {
  tide: "Tide",
  summit: "Summit",
  erg: "Erg",
  fjord: "Fjord",
  orbit: "Orbit",
  shrine: "Shrine",
  caldera: "Caldera",
  karst: "Karst",
};
const sceneIcons = {
  tide: Waves,
  summit: MountainSnow,
  erg: Sunset,
  fjord: Compass,
  orbit: Orbit,
  shrine: Landmark,
  caldera: Flame,
  karst: Mountain,
};
export const Landscape = memo(function Landscape({
  scene,
  quality,
  still,
  sleeping,
  welcome,
  live,
  paused,
  local,
  cinema,
  dark = true,
  chatOpacity = 86,
  speed = 1,
  onFallback,
}) {
  const canvas = useRef(null);
  const scheduler = useRef(null);
  const options = useRef({});
  useEffect(() => {
    options.current = {
      still,
      sleeping,
      welcome,
      live,
      paused,
      local,
      quality,
      cinema,
      dark,
      chatOpacity,
      speed,
    };
    scheduler.current?.();
  }, [
    still,
    sleeping,
    welcome,
    live,
    paused,
    local,
    quality,
    cinema,
    dark,
    chatOpacity,
    speed,
  ]);
  useEffect(() => {
    const el = canvas.current;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let renderer,
      raf = 0,
      timer = 0,
      previous = 0,
      lastDraw = 0,
      clock = 0,
      x = 0,
      y = 0,
      targetX = 0,
      targetY = 0,
      frames = 0,
      isStatic = true,
      lastKey = "";
    let avgFrame = 33.3,
      lastTargetMs = 0,
      scaleCooldown = 0,
      dynScale = 1,
      day = options.current.dark === false ? 1 : 0;
    function stop() {
      clearTimeout(timer);
      timer = 0;
      cancelAnimationFrame(raf);
      raf = 0;
      previous = 0;
    }
    function scheduleNext(targetMs, elapsed) {
      // Lock 60 fps directly to vsync; only use early-wake timer for lower cadence targets.
      if (targetMs <= 17) {
        raf = requestAnimationFrame(frame);
        return;
      }
      const wait = Math.max(0, targetMs - elapsed - 8);
      if (wait > 8) {
        timer = setTimeout(() => {
          timer = 0;
          if (!document.hidden && renderer) raf = requestAnimationFrame(frame);
        }, Math.floor(wait));
      } else {
        raf = requestAnimationFrame(frame);
      }
    }
    function frame(now) {
      raf = 0;
      const {
        still,
        sleeping,
        welcome,
        live,
        paused,
        local,
        quality = "auto",
        cinema,
        dark,
        chatOpacity,
        speed = 1,
      } = options.current;
      if (document.hidden || !renderer) return;
      const focused = document.hasFocus();
      const frozen = shouldFreezeScenery({
        still,
        reducedMotion: motion.matches,
        paused,
        sleeping,
        live,
        focused,
      });
      const hero = welcome || cinema;
      let { maxPixels, fps } = sceneryBudget({
        hero,
        cinema,
        quality,
        local,
        focused,
        chatOpacity,
      });
      // Baked 3D relief scenes stay cheap per pixel; spend the budget on crisp detail.
      if (
        (scene === "erg" || RELIEF_SCENES.has(scene)) &&
        !local &&
        quality !== "eco"
      ) {
        if (scene === "erg" && hero) fps = 30;
        maxPixels = Math.max(
          maxPixels,
          cinema || quality === "high"
            ? scene === "erg"
              ? 4096 * 2304
              : 3840 * 2160
            : 2560 * 1440,
        );
      }
      const staticMode = frozen || fps <= 0;
      isStatic = staticMode;
      const minStep = fps > 0 ? 1000 / fps : 0;
      if (!staticMode && lastDraw && now - lastDraw < minStep - 4) {
        scheduleNext(minStep, now - lastDraw);
        return;
      }
      const rawDt = previous ? now - previous : minStep || 16.7;
      const dt = previous ? Math.min(0.05, rawDt / 1000) : 0;
      previous = now;
      const drawStart = performance.now();
      const targetDay = dark === false ? 1 : 0;
      const w = el.clientWidth,
        h = el.clientHeight;
      if (!w || !h) return;
      if (!staticMode && fps > 0 && rawDt < 400) {
        if (minStep !== lastTargetMs) {
          avgFrame = minStep;
          lastTargetMs = minStep;
        }
        avgFrame = avgFrame * 0.9 + rawDt * 0.1;
        if (now > scaleCooldown) {
          if (avgFrame > minStep * 1.65 && dynScale > 0.75) {
            dynScale = Math.max(0.75, dynScale * 0.92);
            scaleCooldown = now + 2000;
          } else if (avgFrame < minStep * 1.12 && dynScale < 1) {
            dynScale = Math.min(1, dynScale * 1.04);
            scaleCooldown = now + 3000;
          }
        }
      }
      const budget = maxPixels * dynScale * dynScale;
      const scale = Math.min(devicePixelRatio, Math.sqrt(budget / (w * h)));
      const width = Math.max(1, Math.round(w * scale)),
        height = Math.max(1, Math.round(h * scale));
      const key = `${width}x${height}|${targetDay}|${cinema ? 1 : 0}|${frozen ? 1 : 0}`;
      if (
        staticMode &&
        frames > 0 &&
        key === lastKey &&
        el.width &&
        el.height
      ) {
        el.dataset.status = "paused";
        return;
      }
      if (!staticMode) {
        clock += dt * Math.max(0.1, Math.min(3, Number(speed) || 1));
        const ease = 1 - Math.exp(-dt * 3.2);
        x += (targetX - x) * ease;
        y += (targetY - y) * ease;
        day = day + (targetDay - day) * Math.min(1, dt * 4.5 + 0.08);
      } else {
        day = targetDay;
      }
      if (el.width !== width || el.height !== height) {
        el.width = width;
        el.height = height;
      }
      renderer.draw(clock, x, y, day, cinema ? 0 : 1);
      lastDraw = now;
      lastKey = key;
      el.dataset.frames = ++frames;
      el.dataset.status = staticMode ? "paused" : "live";
      if (!staticMode && fps > 0) {
        const renderMs = performance.now() - drawStart;
        scheduleNext(minStep, renderMs);
      }
    }
    function refresh() {
      stop();
      lastDraw = 0;
      raf = requestAnimationFrame(frame);
    }
    // Keep the loop seamless on focus/blur when continuous background animation is enabled.
    function onFocusChange() {
      if (options.current.live) return;
      refresh();
    }
    function aim(e) {
      if (isStatic || document.hidden) return;
      targetX = (2 * e.clientX) / innerWidth - 1;
      targetY = (2 * e.clientY) / innerHeight - 1;
    }
    function lost(e) {
      e.preventDefault();
      stop();
      renderer = null;
      onFallback(true);
      el.dataset.status = "poster";
    }
    function init() {
      try {
        renderer = createRenderer(el, scene);
        onFallback(false);
        refresh();
      } catch (err) {
        console.warn("Landscape renderer:", err.message);
        el.dataset.status = "poster";
        onFallback(true);
      }
    }
    scheduler.current = refresh;
    el.addEventListener("webglcontextlost", lost);
    el.addEventListener("webglcontextrestored", init);
    const resize = new ResizeObserver(refresh);
    resize.observe(el);
    window.addEventListener("pointermove", aim, { passive: true });
    window.addEventListener("focus", onFocusChange);
    window.addEventListener("blur", onFocusChange);
    document.addEventListener("visibilitychange", refresh);
    motion.addEventListener("change", refresh);
    init();
    return () => {
      stop();
      scheduler.current = null;
      renderer?.dispose();
      resize.disconnect();
      window.removeEventListener("pointermove", aim);
      window.removeEventListener("focus", onFocusChange);
      window.removeEventListener("blur", onFocusChange);
      document.removeEventListener("visibilitychange", refresh);
      motion.removeEventListener("change", refresh);
      el.removeEventListener("webglcontextlost", lost);
      el.removeEventListener("webglcontextrestored", init);
    };
  }, [scene, onFallback]);
  return (
    <div className="horizon" aria-hidden="true">
      <canvas key={scene} data-landscape={scene} ref={canvas} />
    </div>
  );
});

export function SceneControls({
  prefs,
  change,
  cinema,
  setCinema,
  fallback,
  paused,
  setPaused,
  sleeping,
}) {
  const sheet = useRef(null);
  const player = useRef(null);
  const [sound, setSound] = useState({ effects: false, score: false });
  const volume = prefs.ergVolume ?? 28;
  const audible = sound.effects || sound.score;
  const toggle = (key) => {
    player.current ??= ergPlayer();
    setSound({ ...sound, [key]: !sound[key] });
  };
  useEffect(() => {
    if (prefs.scene !== "erg" || !audible) {
      player.current?.close();
      player.current = null;
      if (audible) setSound({ effects: false, score: false });
      return;
    }
    const sync = () =>
      player.current?.set({
        ...sound,
        volume,
        quiet: paused || sleeping || document.hidden || !volume,
      });
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, [sound, volume, paused, sleeping, prefs.scene, audible]);
  useEffect(() => () => player.current?.close(), []);
  const [reduced, setReduced] = useState(
    matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const m = matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(m.matches);
    m.addEventListener("change", update);
    return () => m.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (cinema) sheet.current.showModal();
    if (!cinema) return;
    const node = sheet.current;
    return () => node.close();
  }, [cinema]);
  const idx = SCENERY_ORDER.indexOf(prefs.scene);
  const next =
    SCENERY_ORDER[(idx + 1 + SCENERY_ORDER.length) % SCENERY_ORDER.length];
  const SceneIcon = sceneIcons[prefs.scene] || MountainSnow;
  const pauseLabel = fallback
    ? "WebGL 2 unavailable · still preview"
    : prefs.reduce || reduced
      ? "Reduced motion"
      : paused
        ? "Resume scenery"
        : "Pause scenery";
  const bar = (
    <div className="sceneRail">
      <button
        title={"Switch to " + SCENE_NAMES[next]}
        onClick={() => change({ scene: next })}
      >
        <SceneIcon />
        {SCENE_NAMES[prefs.scene] || prefs.scene}
      </button>
      {prefs.scene === "erg" && (
        <>
          <button
            title="Wind and drifting sand"
            aria-label="Wind and drifting sand"
            aria-pressed={sound.effects}
            onClick={() => toggle("effects")}
          >
            <Wind />
          </button>
          <button
            title="Ambient score · The Long Vigil"
            aria-label="Ambient score"
            aria-pressed={sound.score}
            onClick={() => toggle("score")}
          >
            <Music2 />
          </button>
          {audible && (
            <input
              type="range"
              min="0"
              max="100"
              aria-label="Landscape volume"
              title={`Landscape volume · ${volume}%`}
              value={volume}
              onChange={(e) => change({ ergVolume: e.target.valueAsNumber })}
            />
          )}
        </>
      )}
      <button
        disabled={prefs.reduce || reduced || fallback}
        title={pauseLabel}
        aria-label={pauseLabel}
        onClick={() => setPaused(!paused)}
      >
        {fallback ? <Aperture /> : paused ? <Play /> : <Pause />}
        {fallback ? "Still" : null}
      </button>
      <button
        title={cinema ? "Exit landscape" : "View landscape"}
        aria-label={cinema ? "Exit landscape" : "View landscape"}
        onClick={() => setCinema(!cinema)}
      >
        {cinema ? <Minimize2 /> : <Maximize2 />}
      </button>
    </div>
  );
  return cinema ? (
    <dialog
      className="vista"
      ref={sheet}
      onCancel={() => setCinema(false)}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {bar}
    </dialog>
  ) : (
    bar
  );
}
