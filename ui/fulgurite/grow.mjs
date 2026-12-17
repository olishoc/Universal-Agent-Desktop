// A session grows glass the way lightning does in sand. The main channel advances with
// every step of the session; branches feel out toward the places the agent read, ran or
// changed. Topology comes from the session's events, the fine jaggedness from a seed on
// the session id, so a specimen never changes once its session is finished.

export const hash = (text) => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};

export const rng = (seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

// The mark: a cross-section of the tube. A rough ring of fused sand around a smooth hollow
// that sits a little off centre, as real ones do. Returns an SVG path in a box of `size`.
export function markPath(size = 24) {
  const r = rng(hash("UAD"));
  const waves = [2, 3, 4, 5, 7].map((k) => [
    k,
    (0.6 / k) * (0.5 + r()),
    r() * Math.PI * 2,
  ]);
  const n = 140;
  // The crust: fused grains, a jagged edge at the scale of a few grains.
  const raw = Array.from({ length: n }, () => (r() - 0.5) * 0.62);
  const crust = raw.map(
    (v, i) => 0.5 * v + 0.25 * (raw[(i + 1) % n] + raw[(i + n - 1) % n]),
  );
  const s = size / 24,
    c = 12 * s;
  let d = "";
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    let k = 10.1 + crust[i];
    for (const [f, amp, ph] of waves) k += amp * Math.sin(f * a + ph);
    d +=
      (i ? "L" : "M") +
      (c + Math.cos(a) * k * s).toFixed(2) +
      " " +
      (c + Math.sin(a) * k * s).toFixed(2);
  }
  const h = 4.7 * s,
    hx = c + 0.45 * s,
    hy = c - 0.3 * s;
  return (
    d +
    `ZM${(hx + h).toFixed(2)} ${hy.toFixed(2)}a${h.toFixed(2)} ${h.toFixed(2)} 0 1 0 ${(-2 * h).toFixed(2)} 0a${h.toFixed(2)} ${h.toFixed(2)} 0 1 0 ${(2 * h).toFixed(2)} 0Z`
  );
}
const gauss = (r) => (r() + r() + r() + r() - 2) * 1.732;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

const KINDS = [
  [/^@user$/, "turn"],
  [/^todo/i, "other"],
  [
    /^(read|read_file|view|cat|recall_output|open_file|notebook_read)$/i,
    "read",
  ],
  [
    /^(grep|find|ls|glob|search|list|list_dir|list_files|recall_memory|memory|codebase_search|search_files|locate_symbol|project_map)$/i,
    "look",
  ],
  [/(edit|write|patch|replace|create_file|insert)/i, "edit"],
  [/^(bash|shell|terminal|exec|run|command|powershell|python|node)$/i, "shell"],
  [/(web|browse|browser|fetch|http|url)/i, "web"],
];
export const kindOf = (name = "") =>
  KINDS.find(([re]) => re.test(name))?.[1] || "other";

export function commandHead(command = "") {
  for (let part of String(command).split(/&&|\|\||;|\n|\|/)) {
    part = part
      .trim()
      .replace(/^(sudo|time|env|nohup|timeout\s+\S+)\s+/, "")
      .replace(/^([A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, "");
    if (!part || /^(cd|export|set|source|\.|echo|true|false)\b/.test(part))
      continue;
    return (
      part
        .split(/\s+/)[0]
        .split("/")
        .pop()
        .replace(/[^\w.+-]/g, "") || "sh"
    );
  }
  return "sh";
}

const segments = (target) =>
  String(target).replace(/^\.\//, "").split(/[\\/]/).filter(Boolean);

function keyOf(kind, target) {
  if (kind === "web") {
    try {
      return "web:" + new URL(target).hostname.replace(/^www\./, "");
    } catch {
      return "web:search";
    }
  }
  if (kind === "shell") return "sh:" + commandHead(target);
  if (kind === "other" || kind === "turn") return kind;
  const parts = segments(target);
  if (!parts.length) return "path:.";
  if (/^([a-z]:|\/)/i.test(String(target))) return "path:/" + parts[0];
  return "path:" + (parts.length > 1 ? parts[0] : ".");
}

function subOf(kind, target) {
  if (kind === "shell")
    return (
      String(target)
        .replace(/^.*?\b(\w+)\s+/, "")
        .split(/\s+/)[0] || ""
    );
  if (kind === "web") {
    try {
      return new URL(target).pathname.split("/")[1] || "";
    } catch {
      return "";
    }
  }
  const parts = segments(target);
  return parts.length > 2 ? parts[1] : parts.at(-1) || "";
}

export function events(shape) {
  return (shape?.events || []).map(([t, name, target = "", failed]) => {
    const kind = kindOf(name);
    return {
      t,
      kind,
      target,
      failed: !!failed,
      key: keyOf(kind, target),
      sub: subOf(kind, target),
    };
  });
}

// The facts on the museum label.
export function tally(shape) {
  const list = events(shape);
  const count = (k) => list.filter((e) => e.kind === k).length;
  const times = list
    .map((e) => e.t)
    .filter((t) => t > 0)
    .sort((a, b) => a - b);
  let active = 0;
  for (let i = 1; i < times.length; i++)
    active += Math.min(times[i] - times[i - 1], 8 * 60000);
  const places = new Map();
  const weigh = (e, w) => {
    if (
      !["edit", "read", "look"].includes(e.kind) ||
      /^([a-z]:|\/)/i.test(e.target)
    )
      return;
    const dir = segments(e.target).slice(0, -1).slice(0, 2).join("/");
    places.set(dir, (places.get(dir) || 0) + w);
  };
  for (const e of list) weigh(e, e.kind === "edit" ? 4 : 1);
  const where = [...places].sort((a, b) => b[1] - a[1])[0]?.[0] || "";
  return {
    minutes: Math.max(1, Math.round(active / 60000)),
    reads: count("read") + count("look"),
    edits: count("edit"),
    runs: count("shell"),
    web: count("web"),
    failed: list.filter((e) => e.failed).length,
    turns: count("turn"),
    tools: list.filter((e) => e.kind !== "turn").length,
    where,
    started: shape?.started || times[0] || 0,
  };
}

// Rows from an open session (ui) → the same shape the engine returns for stored sessions.
export function shapeFromRows(rows = [], { id = "", cwd = "" } = {}) {
  const out = [],
    open = new Map();
  const rel = (p) => {
    if (!p || !cwd) return p || "";
    const base = cwd.replace(/[\\/]+$/, "");
    return p.startsWith(base + "/") || p.startsWith(base + "\\")
      ? p.slice(base.length + 1)
      : p;
  };
  let clock = 0;
  for (const row of rows) {
    const t = Number(row.timestamp || row.time) || (clock += 1000);
    if (row.role === "user") out.push([t, "@user", "", 0]);
    for (const call of row.calls || []) {
      let args = {};
      try {
        args =
          typeof call.args === "string"
            ? JSON.parse(call.args)
            : call.args || {};
      } catch {}
      const target =
        rel(call.path || args?.path || args?.file_path || "") ||
        args?.command ||
        args?.url ||
        args?.query ||
        "";
      const event = [
        t,
        String(call.name || ""),
        String(target).slice(0, 240),
        0,
      ];
      out.push(event);
      if (call.id) open.set(String(call.id), event);
    }
    if (row.role === "toolResult" && row.failed) {
      const event = open.get(String(row.call));
      if (event) event[3] = 1;
    }
  }
  return {
    id,
    cwd,
    started: out[0]?.[0] || 0,
    ended: out.at(-1)?.[0] || 0,
    events: out,
  };
}

// Point and heading at fraction v along a polyline of {x, y, r}.
function along(points, v) {
  const last = points.length - 1;
  if (last < 1)
    return { x: points[0].x, y: points[0].y, r: points[0].r, a: Math.PI / 2 };
  const f = clamp(v, 0, 1) * last;
  const i = Math.min(last - 1, Math.floor(f)),
    k = f - i;
  const p = points[i],
    q = points[i + 1];
  return {
    x: p.x + (q.x - p.x) * k,
    y: p.y + (q.y - p.y) * k,
    r: p.r + (q.r - p.r) * k,
    a: Math.atan2(q.y - p.y, q.x - p.x),
  };
}

export function grow(shape) {
  const id = shape?.id || "specimen";
  const list = events(shape);
  const R = (salt) => rng(hash(id + "|" + salt));
  const tools = list.filter((e) => e.kind !== "turn");
  const total = Math.max(1, list.length);
  const uAt = (i) => (i + 0.5) / total;
  const lines = [];
  const beads = [];

  // Main channel: one step per stretch of the session, from the broken top end downward.
  const rt = R("trunk");
  const steps = clamp(
    Math.round(
      3 +
        1.05 *
          Math.sqrt(
            tools.length + 2 * list.filter((e) => e.kind === "turn").length,
          ),
    ),
    3,
    26,
  );
  const heading = Math.PI / 2 + (rt() - 0.5) * 0.24;
  const editAt = list
    .map((e, i) => (e.kind === "edit" ? uAt(i) : -1))
    .filter((u) => u >= 0);
  const turnAt = list
    .map((e, i) => (e.kind === "turn" && i > 0 ? uAt(i) : -1))
    .filter((u) => u >= 0);
  const trunk = [];
  let a = heading,
    x = 0,
    y = 0;
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const near = editAt.filter((e) => Math.abs(e - u) < 0.75 / steps).length;
    const joint = turnAt.some((e) => Math.abs(e - u) < 0.5 / steps) ? 1.16 : 1;
    const r =
      0.56 *
      (1 - 0.45 * u) *
      (0.74 + 0.52 * rt()) *
      (1 + 0.3 * Math.min(1, near / 3)) *
      joint;
    trunk.push({ x, y, r: Math.max(0.12, r) });
    // Lightning does not curve, it zigzags: straight runs, sudden turns, held course.
    a += (rt() - 0.5) * 1.05 + (heading - a) * 0.5;
    const len = 0.7 + rt() * 0.6;
    x += Math.cos(a) * len;
    y += Math.sin(a) * len;
  }
  lines.push({
    points: trunk,
    role: "trunk",
    main: true,
    flatStart: true,
    heat: 1,
  });

  // One branch per place: a top-level folder, a command, or a website.
  const groups = new Map();
  list.forEach((e, i) => {
    if (e.kind === "turn" || e.kind === "other") return;
    let g = groups.get(e.key);
    if (!g) groups.set(e.key, (g = { key: e.key, first: i, list: [], at: [] }));
    g.list.push(e);
    g.at.push(i);
  });
  const ranked = [...groups.values()].sort(
    (p, q) => q.list.length - p.list.length,
  );
  const kept = new Set(ranked.slice(0, 18));
  const heaviest = ranked
    .slice()
    .sort(
      (p, q) =>
        q.list.filter((e) => e.kind === "edit").length -
        p.list.filter((e) => e.kind === "edit").length,
    )[0];
  let alternate = rt() < 0.5 ? -1 : 1;
  for (const g of [...groups.values()].sort((p, q) => p.first - q.first)) {
    const rb = R("branch:" + g.key);
    const web = g.key.startsWith("web:"),
      shell = g.key.startsWith("sh:");
    const n = g.list.length,
      edits = g.list.filter((e) => e.kind === "edit").length;
    // A branch grows from the moment its place mattered most: the middle of its activity.
    const base = along(trunk, uAt(g.at[g.at.length >> 1]));
    if (!kept.has(g)) {
      const side = rb() < 0.5 ? -1 : 1,
        b = base.a + side * (0.7 + rb() * 0.5),
        l = 0.45 + rb() * 0.3;
      lines.push({
        role: "spur",
        heat: 0.2,
        points: [
          { x: base.x, y: base.y, r: base.r * 0.32 },
          {
            x: base.x + Math.cos(b) * l,
            y: base.y + Math.sin(b) * l,
            r: base.r * 0.2,
          },
        ],
      });
      continue;
    }
    const side = (alternate = -alternate);
    let b = base.a + side * (web ? 1.2 + rb() * 0.3 : 0.72 + rb() * 0.5);
    const course = web ? b : (b + heading) / 2 + side * 0.27;
    const count = clamp(Math.round(1 + 1.45 * Math.sqrt(n)), 1, 22);
    const r0 =
      base.r * clamp(0.42 + 0.1 * Math.sqrt(edits + 0.3 * n), 0.38, 0.92);
    const points = [{ x: base.x, y: base.y, r: r0 }];
    let px = base.x,
      py = base.y;
    for (let j = 1; j <= count; j++) {
      const v = j / count;
      b += (rb() - 0.5) * (shell ? 1.2 : 0.95) + (course - b) * 0.42;
      const len = (shell ? 0.79 : 1.06) * (0.7 + rb() * 0.6);
      px += Math.cos(b) * len;
      py += Math.sin(b) * len;
      points.push({
        x: px,
        y: py,
        r: Math.max(0.07, r0 * (1 - 0.68 * v) * (0.72 + 0.56 * rb())),
      });
    }
    const main = g === heaviest && edits > 0;
    lines.push({
      points,
      key: g.key,
      role: "branch",
      main,
      exit: false,
      heat: main ? 0.72 : 0.3 + 0.25 * Math.min(1, edits / 6),
    });
    if (web) {
      const end = points.at(-1);
      lines.push({
        key: g.key,
        role: "branch",
        exit: true,
        heat: 0.2,
        points: [
          end,
          {
            x: end.x + Math.cos(b) * 60,
            y: end.y + Math.sin(b) * 60,
            r: end.r * 0.8,
          },
        ],
      });
    }

    // Twigs: the files and subfolders inside that place. The busiest one is the branch itself.
    const subs = new Map();
    g.list.forEach((e, k) => {
      if (!e.sub) return;
      let s = subs.get(e.sub);
      if (!s) subs.set(e.sub, (s = { first: k, n: 0, edits: 0, at: [] }));
      s.n++;
      s.at.push(k);
      if (e.kind === "edit") s.edits++;
    });
    const twigs = [...subs.entries()]
      .sort((p, q) => q[1].n - p[1].n)
      .slice(1, 15);
    for (const [name, s] of twigs) {
      const rw = R("twig:" + g.key + "/" + name);
      const at = along(points, (s.at[s.at.length >> 1] + 0.5) / n);
      let c = at.a + (rw() < 0.5 ? -1 : 1) * (0.5 + rw() * 0.5);
      const aim = c;
      const k = clamp(Math.round(0.5 + 0.8 * Math.sqrt(s.n)), 1, 5);
      const t0 = at.r * clamp(0.5 + 0.16 * Math.sqrt(s.edits), 0.45, 0.88);
      const tw = [{ x: at.x, y: at.y, r: t0 }];
      let tx = at.x,
        ty = at.y;
      for (let j = 1; j <= k; j++) {
        c += (rw() - 0.5) * 1.0 + (aim - c) * 0.4;
        const len = 0.55 * (0.7 + rw() * 0.6);
        tx += Math.cos(c) * len;
        ty += Math.sin(c) * len;
        tw.push({
          x: tx,
          y: ty,
          r: Math.max(0.07, t0 * (1 - 0.6 * (j / k)) * (0.75 + 0.5 * rw())),
        });
      }
      lines.push({
        points: tw,
        key: g.key,
        role: "twig",
        heat: 0.12 + 0.2 * Math.min(1, s.edits / 3),
      });
    }

    // Failures: a short spur that stops in a dark bead.
    g.list
      .map((e, k) => [e, k])
      .filter(([e]) => e.failed)
      .slice(0, 4)
      .forEach(([, k], f) => {
        const rf = R("fail:" + g.key + ":" + f);
        const at = along(points, (k + 0.5) / n);
        const c = at.a + (rf() < 0.5 ? -1 : 1) * (0.75 + rf() * 0.45);
        const l = 0.3 + rf() * 0.2;
        const end = {
          x: at.x + Math.cos(c) * l,
          y: at.y + Math.sin(c) * l,
          r: at.r * 0.4,
        };
        lines.push({
          key: g.key,
          role: "spur",
          heat: 0.2,
          points: [{ x: at.x, y: at.y, r: at.r * 0.5 }, end],
        });
        beads.push({ x: end.x, y: end.y, r: Math.max(0.07, at.r * 0.62) });
      });
  }

  // Everything else the agent did (agents, reviews, checks) leaves a nub on the main channel.
  list
    .map((e, i) => [e, i])
    .filter(([e]) => e.kind === "other")
    .slice(0, 16)
    .forEach(([e, i], k) => {
      const ro = R("other:" + k);
      const at = along(trunk, uAt(i));
      const c = at.a + (ro() < 0.5 ? -1 : 1) * (0.9 + ro() * 0.5);
      const l = 0.32 + ro() * 0.2;
      const end = {
        x: at.x + Math.cos(c) * l,
        y: at.y + Math.sin(c) * l,
        r: at.r * 0.26,
      };
      lines.push({
        role: "spur",
        heat: 0.25,
        points: [{ x: at.x, y: at.y, r: at.r * 0.34 }, end],
      });
      if (e.failed)
        beads.push({ x: end.x, y: end.y, r: Math.max(0.07, at.r * 0.4) });
    });

  // Blisters: drops of clear glass that boiled out where the heat was greatest.
  const rc = R("blisters");
  const blisters = [];
  const hot = lines.filter((l) => l.main && !l.exit);
  const count = Math.min(14, 3 + Math.floor(Math.sqrt(tools.length) * 0.8));
  for (let k = 0; k < count; k++) {
    const on = hot[k % hot.length].points;
    const at = along(on, 0.08 + rc() * 0.8);
    const across = (rc() - 0.5) * 1.3;
    blisters.push({
      x: at.x - Math.sin(at.a) * across * at.r,
      y: at.y + Math.cos(at.a) * across * at.r,
      r: at.r * (0.12 + rc() * 0.2),
    });
  }
  // Laid on a diagonal, like a strike, never hanging like a root.
  return {
    id,
    lines,
    beads,
    blisters,
    rotation: (rt() < 0.5 ? -1 : 1) * (0.5 + rt() * 0.25),
  };
}

// Fit a grown specimen into a frame, in pixels. Small sessions stay small.
export function place(
  specimen,
  width,
  height,
  { margin = 0.09, maxRadius = 0.07 } = {},
) {
  const cos = Math.cos(specimen.rotation),
    sin = Math.sin(specimen.rotation);
  const turn = (p) => ({
    x: p.x * cos - p.y * sin,
    y: p.x * sin + p.y * cos,
    r: p.r,
  });
  const lines = specimen.lines.map((l) => ({
    ...l,
    points: l.points.map(turn),
  }));
  const beads = specimen.beads.map(turn);
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity,
    top = 0;
  for (const l of lines) {
    if (l.exit) continue;
    for (const p of l.points) {
      x0 = Math.min(x0, p.x - p.r);
      y0 = Math.min(y0, p.y - p.r);
      x1 = Math.max(x1, p.x + p.r);
      y1 = Math.max(y1, p.y + p.r);
      top = Math.max(top, p.r);
    }
  }
  const m = margin * Math.min(width, height);
  const s = Math.min(
    (width - 2 * m) / (x1 - x0),
    (height - 2 * m) / (y1 - y0),
    (maxRadius * Math.min(width, height)) / top,
  );
  const ox = (width - (x1 - x0) * s) / 2 - x0 * s,
    oy = (height - (y1 - y0) * s) / 2 - y0 * s;
  const map = (p) => ({ x: p.x * s + ox, y: p.y * s + oy, r: p.r * s });
  const segs = [];
  for (const l of lines) {
    const pts = l.points.map(map);
    let run = 0;
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i - 1],
        q = pts[i];
      const len = Math.hypot(q.x - p.x, q.y - p.y);
      const heat = (l.heat ?? 0.2) * (1 - 0.45 * (i / pts.length));
      segs.push({
        ax: p.x,
        ay: p.y,
        bx: q.x,
        by: q.y,
        ra: p.r,
        rb: q.r,
        ua: run,
        ub: run + len,
        role: l.role,
        key: l.key,
        main: !!l.main,
        exit: !!l.exit,
        heat,
        flatStart: l.flatStart && i === 1,
      });
      run += len;
    }
  }
  const trunk = segs.find((g) => g.flatStart);
  const dx = trunk.bx - trunk.ax,
    dy = trunk.by - trunk.ay,
    dl = Math.hypot(dx, dy) || 1;
  const blisters = specimen.blisters.map((b) => map(turn(b)));
  return {
    width,
    height,
    scale: s,
    segs,
    beads: beads.map(map),
    blisters,
    cut: { x: trunk.ax, y: trunk.ay, r: trunk.ra, dx: dx / dl, dy: dy / dl },
  };
}

// A tiny silhouette for lists: SVG path data grouped by stroke width, and where the
// main channel ends (the tip that glows while a session is running).
export function silhouette(specimen, w = 18, h = 18) {
  const placed = place(
    {
      ...specimen,
      lines: specimen.lines.filter((l) => !l.exit && l.role !== "twig"),
    },
    w,
    h,
    { margin: 0.06, maxRadius: 0.11 },
  );
  const bands = new Map();
  for (const s of placed.segs) {
    const width = Math.max(0.6, Math.round((s.ra + s.rb) * 2) / 2);
    const d = `M${s.ax.toFixed(1)} ${s.ay.toFixed(1)}L${s.bx.toFixed(1)} ${s.by.toFixed(1)}`;
    bands.set(width, (bands.get(width) || "") + d);
  }
  const end = placed.segs.filter((s) => s.role === "trunk").at(-1);
  return {
    paths: [...bands].map(([width, d]) => ({ width, d })),
    tip: end && { x: end.bx, y: end.by },
  };
}
