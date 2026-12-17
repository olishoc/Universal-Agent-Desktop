// A thin section is cut across an actual branch. The index uses the same grouping as
// grow(); the plate never needs command arguments, full paths, or message bodies.
import { events, hash, rng } from "./grow.mjs";

function title(key) {
  const [type, ...parts] = key.split(":");
  const value = parts.join(":");
  if (type === "sh")
    return /^[a-z0-9_.+-]{1,32}$/i.test(value) ? value : "Shell";
  if (type === "web") return value || "Web";
  if (type === "path")
    return !value || value === "." ? "Project root" : value + "/";
  return "Main channel";
}

export function sections(shape, placed) {
  const branches = new Map();
  for (const s of placed.segs) {
    if (s.role !== "branch" || s.exit) continue;
    if (!branches.has(s.key)) branches.set(s.key, []);
    branches.get(s.key).push(s);
  }
  if (!branches.size)
    branches.set(
      "trunk",
      placed.segs.filter((s) => s.role === "trunk"),
    );
  const index = new Map();
  for (const [key, line] of branches) {
    // Stay clear of the root, where several tubes can overlap.
    const s = line[Math.floor((line.length - 1) * 0.69)];
    if (!s) continue;
    index.set(key, {
      key,
      title: title(key),
      x: (s.ax + s.bx) / 2,
      y: (s.ay + s.by) / 2,
      seed: hash(`${shape.id}|${key}`),
      reads: 0,
      edits: 0,
      runs: 0,
      web: 0,
      turns: 0,
      other: 0,
      failed: 0,
    });
  }
  const kinds = {
    read: "reads",
    look: "reads",
    edit: "edits",
    shell: "runs",
    web: "web",
    turn: "turns",
  };
  for (const e of events(shape)) {
    const b = index.get(e.key) || index.get("trunk");
    if (!b) continue;
    b[kinds[e.kind] || "other"]++;
    if (e.failed) b.failed++;
  }
  return [...index.values()]
    .map((b) => {
      b.count = b.reads + b.edits + b.runs + b.web + b.turns + b.other;
      const facts = [];
      for (const [n, word] of [
        [b.reads, "read"],
        [b.edits, "edit"],
        [b.runs, "run"],
        [b.web, "request"],
        [b.turns, "turn"],
        [b.other, "step"],
      ]) {
        if (n) facts.push(`${n} ${word}${n === 1 ? "" : "s"}`);
      }
      if (b.failed) facts.push(`${b.failed} failed`);
      b.facts = facts.join(" · ") || "Conversation";
      return b;
    })
    .sort((a, b) => b.edits - a.edits || b.count - a.count);
}

// Distance to the *surface*, not to a bounding box; the gaps between limbs stay empty.
export function branchAt(placed, x, y, tolerance) {
  const trunkOnly = !placed.segs.some((s) => s.key);
  let key = null,
    distance = tolerance;
  for (const s of placed.segs) {
    if (!s.key && (s.role !== "trunk" || !trunkOnly)) continue;
    const dx = s.bx - s.ax,
      dy = s.by - s.ay;
    const t = Math.min(
      1,
      Math.max(
        0,
        ((x - s.ax) * dx + (y - s.ay) * dy) / (dx * dx + dy * dy || 1),
      ),
    );
    const d =
      Math.hypot(x - s.ax - t * dx, y - s.ay - t * dy) -
      s.ra -
      t * (s.rb - s.ra);
    if (d < distance) {
      key = s.key || "trunk";
      distance = d;
    }
  }
  return key;
}

// Transmitted light. A dark bore, strands of vitrified silica, and a crust of angular
// mineral grains. Each edit adds a thread of gold; failed calls leave black inclusions.
export function thinSection(ctx, b, dark) {
  const rand = rng(b.seed),
    tau = 2 * Math.PI;
  const size = ctx.canvas.width;
  const angle = rand() * tau,
    phase = rand() * tau,
    curl = rand() * tau;
  const inner = 0.39 - 0.09 * Math.min(1, Math.log2(b.count + 1) / 6);
  const waves = (a) =>
    0.06 * Math.sin(3 * a + phase) +
    0.045 * Math.cos(5 * a + angle) +
    0.025 * Math.sin(7 * a + curl) +
    0.012 * Math.sin(19 * a + angle);
  const radius = (a, u) =>
    inner +
    (0.86 - inner) * u +
    waves(a + u * 0.26) * (0.66 + u * 0.45) +
    0.04 * Math.sin(a + angle) +
    0.015 * Math.sin(a * 12 - u * 2.3);
  const point = (a, u) => {
    const r = radius(a, u);
    return [r * Math.cos(a), r * Math.sin(a)];
  };
  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.translate(size / 2, size / 2);
  ctx.scale(size / 2, size / 2);
  function strand(u, start, length, drift, ink, width) {
    ctx.beginPath();
    const n = Math.ceil(95 * length);
    for (let j = 0; j <= n; j++) {
      const a = start + (length * j) / n;
      ctx.lineTo(
        ...point(
          a,
          u + drift * Math.sin(4 * a + u * 7) + 0.007 * (rand() - 0.5),
        ),
      );
    }
    ctx.strokeStyle = ink;
    ctx.lineWidth = width;
    ctx.stroke();
  }
  for (let j = 0; j < 64; j++) {
    const u = j / 64;
    const hue = 174 + Math.sin(u * 9 + angle) * 12;
    strand(
      u,
      0,
      tau,
      0.024,
      `hsl(${hue} 19% ${12 + 12 * u + 5 * Math.sin(23 * u)}%)`,
      0.026,
    );
  }
  // Tessellate the rim with unequal shards, some almost resolved to dust.
  const minerals = [
    "#254240",
    "#83978b",
    "#b8c8b9",
    "#315456",
    "#ada088",
    "#f2ddb2",
    "#7a684c",
    "#5a6f68",
    "#e6e2d4",
    "#182523",
    "#111918",
  ];
  for (let i = 0; i < 2350; i++) {
    const a = rand() * tau,
      u = 0.22 + Math.sqrt(rand()) * 0.81;
    const [x, y] = point(a, u);
    const r = 0.012 + rand() ** 3 * 0.105 * u;
    const vertices = Math.floor(3 + rand() * 5);
    ctx.beginPath();
    for (let j = 0; j < vertices; j++) {
      const p = (tau * j) / vertices + a,
        l = r * (0.48 + rand() * 0.7);
      ctx.lineTo(x + l * Math.cos(p), y + l * Math.sin(p));
    }
    ctx.closePath();
    ctx.fillStyle = minerals[Math.floor(rand() * minerals.length)];
    ctx.globalAlpha = (0.15 + 0.85 * rand()) * u;
    ctx.fill();
    ctx.strokeStyle = rand() < 0.54 ? "#101918" : "#fff8df";
    ctx.lineWidth = 0.0035;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  for (let j = 0; j < 260; j++) {
    const u = rand() * 0.78;
    strand(
      u,
      rand() * tau,
      0.05 + rand() ** 2 * 1.6,
      0.08,
      ["#101d1cc0", "#82c6bb7a", "#fcdeb66a", "#060f11ca"][j % 4],
      0.002 + rand() * 0.01,
    );
  }
  for (let j = 0; j < Math.min(b.edits, 32); j++) {
    strand(
      0.08 + 0.65 * rand(),
      tau * rand(),
      0.45 + 1.65 * rand(),
      0.07,
      "#f1b968",
      0.012,
    );
  }
  strand(0, 0, tau, 0.01, dark ? "#d0ddc3" : "#49615e", 0.008);
  strand(0.04, angle, 1.5, 0.015, "#fff6e5", 0.017);
  for (let j = 0; j < Math.min(b.failed, 48); j++) {
    const [x, y] = point(angle + j * 2.4, 0.18 + rand() * 0.57);
    ctx.beginPath();
    ctx.arc(x, y, 0.035 + 0.025 * rand(), 0, tau);
    ctx.fillStyle = "#060808";
    ctx.fill();
    ctx.strokeStyle = "#dfc88d";
    ctx.lineWidth = 0.006;
    ctx.stroke();
  }
  ctx.restore();
}
