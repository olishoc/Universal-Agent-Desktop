import { test } from "node:test";
import assert from "node:assert/strict";
import { shapeOf, target } from "../desktop/shape.mjs";
import {
  commandHead,
  grow,
  kindOf,
  place,
  shapeFromRows,
  silhouette,
  tally,
} from "../ui/fulgurite/grow.mjs";
import { develop } from "../ui/fulgurite/paint.mjs";
import { sections, branchAt } from "../ui/fulgurite/section.mjs";

test("thin sections report only the work in their own branch", () => {
  const shape = {
    id: "case",
    events: [
      [1, "locate_symbol", "ui/src"],
      [2, "edit", "ui/app.jsx"],
      [3, "bash", "npm run private", true],
      [4, "web_fetch", "https://example.com/private"],
    ],
  };
  const placed = place(grow(shape), 900, 600);
  const cuts = sections(shape, placed);
  assert.deepEqual(
    cuts.map((c) => [c.title, c.facts]),
    [
      ["ui/", "1 read · 1 edit"],
      ["npm", "1 run · 1 failed"],
      ["example.com", "1 request"],
    ],
  );
  assert.ok(!JSON.stringify(cuts).includes("private"));
  for (const cut of cuts)
    assert.equal(branchAt(placed, cut.x, cut.y, 4), cut.key);
  assert.equal(branchAt(placed, -100, -100, 4), null);
});

test("conversation without tool calls can be inspected at the stem", () => {
  const shape = { id: "stem", events: [[1, "@user", ""]] };
  const placed = place(grow(shape), 640, 360);
  const [cut] = sections(shape, placed);
  assert.equal(cut.facts, "1 turn");
  assert.equal(branchAt(placed, cut.x, cut.y, 5), "trunk");
});

const line = (o) => JSON.stringify(o);
const at = (s) => new Date(Date.UTC(2026, 11, 15, 19, 0, s)).toISOString();
const session = [
  line({ type: "session", id: "abc", timestamp: at(0), cwd: "/work/app" }),
  line({
    type: "message",
    timestamp: at(1),
    message: { role: "user", content: "fix it", timestamp: Date.parse(at(1)) },
  }),
  line({
    type: "message",
    timestamp: at(2),
    message: {
      role: "assistant",
      timestamp: Date.parse(at(2)),
      content: [
        {
          type: "toolCall",
          id: "t1",
          name: "read",
          arguments: { path: "/work/app/ui/app.jsx" },
        },
        {
          type: "toolCall",
          id: "t2",
          name: "bash",
          arguments: { command: "cd ui && npm run build" },
        },
        {
          type: "toolCall",
          id: "t3",
          name: "edit",
          arguments: { path: "ui/app.jsx" },
        },
        {
          type: "toolCall",
          id: "t4",
          name: "web_fetch",
          arguments: { url: "https://example.com/docs" },
        },
      ],
    },
  }),
  line({
    type: "message",
    timestamp: at(3),
    message: {
      role: "toolResult",
      toolCallId: "t2",
      toolName: "bash",
      isError: true,
      content: [],
    },
  }),
  line({
    type: "custom",
    customType: "desktop-cli",
    timestamp: at(4),
    data: {
      tools: [
        {
          id: "x",
          name: "Grep",
          args: '{"pattern":"sun","path":"/work/app/ui"}',
          failed: false,
        },
      ],
    },
  }),
  line({
    type: "message",
    timestamp: at(9),
    message: {
      role: "bashExecution",
      command: "git status",
      exitCode: 0,
      timestamp: Date.parse(at(9)),
    },
  }),
];

test("a stored session reduces to one entry per tool call", () => {
  const shape = shapeOf(session);
  assert.equal(shape.id, "abc");
  assert.equal(shape.cwd, "/work/app");
  assert.deepEqual(
    shape.events.map(([, name, target, failed]) => [name, target, failed]),
    [
      ["@user", "", 0],
      ["read", "ui/app.jsx", 0],
      ["bash", "cd ui && npm run build", 1],
      ["edit", "ui/app.jsx", 0],
      ["web_fetch", "https://example.com/docs", 0],
      ["Grep", "ui", 0],
      ["bash", "git status", 0],
    ],
  );
  assert.equal(
    target({ path: "/elsewhere/x.txt" }, "/work/app"),
    "/elsewhere/x.txt",
  );
});

test("tools are read as places and kinds", () => {
  assert.deepEqual(
    [
      "read",
      "Grep",
      "edit",
      "Write",
      "TodoWrite",
      "bash",
      "web_fetch",
      "subagent",
    ].map(kindOf),
    ["read", "look", "edit", "edit", "other", "shell", "web", "other"],
  );
  assert.equal(commandHead("cd ui && FOO=1 npm run build"), "npm");
  assert.equal(commandHead("sudo rg -n x"), "rg");
});

test("the label counts what happened", () => {
  const t = tally(shapeOf(session));
  assert.equal(t.reads, 2);
  assert.equal(t.edits, 1);
  assert.equal(t.runs, 2);
  assert.equal(t.web, 1);
  assert.equal(t.failed, 1);
  assert.equal(t.turns, 1);
  assert.equal(t.where, "ui");
  assert.equal(t.minutes, 1);
});

test("a specimen never changes for the same session", () => {
  const shape = shapeOf(session);
  assert.deepEqual(grow(shape), grow(shapeOf(session)));
  const other = grow({ ...shape, id: "def" });
  assert.notDeepEqual(other.lines[0].points, grow(shape).lines[0].points);
});

test("open sessions grow the same way from their rows", () => {
  const rows = [
    { role: "user", timestamp: 1, body: "go" },
    {
      role: "assistant",
      timestamp: 2,
      calls: [
        { id: "a", name: "read", path: "/w/ui/x.js", args: "{}" },
        { id: "b", name: "bash", args: '{"command":"npm test"}' },
      ],
    },
    { role: "toolResult", call: "b", failed: true },
  ];
  const shape = shapeFromRows(rows, { id: "s", cwd: "/w" });
  assert.deepEqual(
    shape.events.map((e) => e.slice(1)),
    [
      ["@user", "", 0],
      ["read", "ui/x.js", 0],
      ["bash", "npm test", 1],
    ],
  );
});

test("placed specimens fit the frame and develop with a clear ground", () => {
  const specimen = grow(shapeOf(session));
  const placed = place(specimen, 160, 120);
  for (const s of placed.segs.filter((s) => !s.exit)) {
    assert.ok(
      s.ax >= 0 && s.ax <= 160 && s.ay >= 0 && s.ay <= 120,
      "inside the frame",
    );
  }
  const image = develop(placed, { dark: true, px: 0.3 });
  assert.equal(image.data.length, 160 * 120 * 4);
  assert.equal(image.data[3], 0, "the ground stays transparent");
  let solid = 0;
  for (let i = 3; i < image.data.length; i += 4)
    if (image.data[i] === 255) solid++;
  assert.ok(solid > 200, "the glass is drawn");
  const glyph = silhouette(specimen);
  assert.ok(glyph.paths.length > 0 && glyph.tip);
});

test("the ground is seamless sand that stays close to the ground colour", async () => {
  const { sandHeight, sandTile } = await import("../ui/fulgurite/ground.mjs");
  const N = 64;
  const h = sandHeight(N);
  // Opposite edges continue each other: the step across the seam is no bigger than inside.
  const step = (a, b) => Math.abs(h[a] - h[b]);
  let seam = 0,
    inner = 0;
  for (let y = 0; y < N; y++) {
    seam = Math.max(seam, step(y * N + N - 1, y * N));
    inner = Math.max(inner, step(y * N + 1, y * N));
  }
  assert.ok(seam <= inner * 1.5 + 1e-6, `seam ${seam} vs inner ${inner}`);
  for (const dark of [true, false]) {
    const px = sandTile(N, dark);
    assert.equal(px.length, N * N * 4);
    const base = dark ? 17 : 233;
    let sum = 0,
      far = 0;
    for (let i = 0; i < px.length; i += 4) {
      sum += px[i];
      if (Math.abs(px[i] - base) > 12) far++;
      assert.equal(px[i + 3], 255);
    }
    assert.ok(Math.abs(sum / (N * N) - base) < 4, "felt, not seen");
    assert.equal(far, 0);
  }
});

test("the mark is one rough ring around an off-centre hollow, the same every time", async () => {
  const { markPath } = await import("../ui/fulgurite/grow.mjs");
  const d = markPath(24);
  assert.equal(d, markPath(24));
  assert.equal((d.match(/Z/g) || []).length, 2, "outline and hollow");
  const xy = [...d.matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map((m) => [
    Number(m[1]),
    Number(m[2]),
  ]);
  for (const [x, y] of xy)
    assert.ok(x > 0 && x < 24 && y > 0 && y < 24, "inside its box");
  const radii = xy.map(([x, y]) => Math.hypot(x - 12, y - 12));
  assert.ok(
    Math.max(...radii) - Math.min(...radii) > 0.6,
    "the crust is rough",
  );
});
