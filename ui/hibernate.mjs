// Pure, lightweight hibernation & exact-wake scheduling logic. Zero DOM dependencies.

export const DEFAULT_IDLE_MS = 120000;
export const DEFAULT_HIDDEN_MS = 5000;
const WAITING_STATES = new Set(["ready", "sleeping", "limited"]);

export function hibernationState({
  enabled = true,
  activeJobs = 0,
  hidden = false,
  focused = true,
  sinceActivity = 0,
  idleMs = DEFAULT_IDLE_MS,
  hiddenMs = DEFAULT_HIDDEN_MS,
  manual = false,
} = {}) {
  if (activeJobs > 0)
    return { sleeping: false, reason: "busy", nextCheckMs: null };
  if (manual) return { sleeping: true, reason: "manual", nextCheckMs: null };
  if (!enabled)
    return { sleeping: false, reason: "disabled", nextCheckMs: null };
  if (hidden) {
    if (sinceActivity >= hiddenMs)
      return { sleeping: true, reason: "hidden", nextCheckMs: null };
    return {
      sleeping: false,
      reason: "hiding",
      nextCheckMs: Math.max(250, hiddenMs - sinceActivity),
    };
  }
  const threshold = focused ? idleMs * 2 : idleMs;
  if (sinceActivity >= threshold)
    return {
      sleeping: true,
      reason: focused ? "idle" : "unfocused",
      nextCheckMs: null,
    };
  return {
    sleeping: false,
    reason: "active",
    nextCheckMs: Math.max(1000, threshold - sinceActivity),
  };
}

// Compute the exact delay until the next Supergoal needs attention (or null if none are waiting).
// Caps sleep chunks at maxChunkMs so wall-clock jumps after OS sleep still wake promptly.
export function nextWakeDelay(goals, now = Date.now(), maxChunkMs = 60000) {
  let earliest = Infinity;
  for (const g of goals || []) {
    if (!WAITING_STATES.has(g.state)) continue;
    const at = g.wakeAt || 0;
    if (at <= now) return 0;
    if (at < earliest) earliest = at;
  }
  if (!Number.isFinite(earliest)) return null;
  return Math.max(250, Math.min(maxChunkMs, earliest - now));
}

export function shouldPollQuota({
  sleeping = false,
  hidden = false,
  lastAt = 0,
  now = Date.now(),
  minIntervalMs = 180000,
} = {}) {
  if (sleeping || hidden) return false;
  return !lastAt || now - lastAt >= minIntervalMs;
}

export function hasLocalGpuJob(jobs) {
  return (jobs || []).some(
    (j) =>
      j?.opts?.model?.startsWith("swift/") ||
      j?.opts?.supervisor?.startsWith("swift/") ||
      (j?.opts?.orchestration &&
        j?.opts?.agents?.some((a) => a?.model?.startsWith("swift/"))),
  );
}

export function shouldFreezeScenery({
  still = false,
  local = false,
  reducedMotion = false,
  paused = false,
  sleeping = false,
  live = false,
  focused = true,
} = {}) {
  return !!(
    still ||
    local ||
    reducedMotion ||
    paused ||
    sleeping ||
    (!live && !focused)
  );
}

// Resolution & cadence targets for the WebGL2 Horizon canvas.
// Always hold fluid frame pacing (30 fps Eco, 60 fps Fluid/Cinema) with zero focus/typing drops;
// scale render resolution down behind translucent conversation sheets to stay light on the GPU.
export function sceneryBudget({
  hero = false,
  cinema = false,
  quality = "auto",
  local = false,
  chatOpacity = 86,
} = {}) {
  if (local) return { maxPixels: 280000, fps: 0 };
  if (!hero) {
    const translucent = Number(chatOpacity) < 75;
    if (quality === "eco")
      return { maxPixels: translucent ? 220000 : 170000, fps: 30 };
    if (quality === "high")
      return { maxPixels: translucent ? 480000 : 340000, fps: 60 };
    return { maxPixels: translucent ? 340000 : 240000, fps: 60 };
  }
  if (quality === "eco") return { maxPixels: 300000, fps: 30 };
  if (quality === "high")
    return cinema
      ? { maxPixels: 1650000, fps: 60 }
      : { maxPixels: 1150000, fps: 60 };
  return { maxPixels: 620000, fps: 60 };
}
