import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  grow,
  hash,
  kindOf,
  markPath,
  place,
  rng,
  shapeFromRows,
  silhouette,
  tally,
} from "./fulgurite/grow.mjs";
import { paint } from "./fulgurite/paint.mjs";
import { sections, branchAt, thinSection } from "./fulgurite/section.mjs";

// Each finished session leaves the glass its work formed (ui/fulgurite). This file shows it:
// the specimen on the home screen with its label, the small silhouettes in the sidebar, and
// the mark — a cross-section of the tube.

const shapes = new Map();
const pending = new Map();
let chain = Promise.resolve();

// Session shapes come from the engine one at a time, newest request last.
export function loadShape(id, version) {
  const hit = shapes.get(id);
  if (hit && hit.version === version) return Promise.resolve(hit.shape);
  const key = id + "@" + version;
  if (pending.has(key)) return pending.get(key);
  const job = (chain = chain
    .catch(() => {})
    .then(() => window.desktop.call("shape", { id }))
    .then((shape) => {
      shapes.set(id, { version, shape });
      if (shapes.size > 400) shapes.delete(shapes.keys().next().value);
      return shape;
    })
    .finally(() => pending.delete(key)));
  pending.set(key, job);
  return job;
}

export function useShape(id, version) {
  const [shape, setShape] = useState(
    () => (id && shapes.get(id)?.shape) || null,
  );
  useEffect(() => {
    if (!id) return setShape(null);
    let live = true;
    const hit = shapes.get(id);
    setShape(hit?.shape || null);
    loadShape(id, version)
      .then((s) => live && setShape(s))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [id, version]);
  return shape;
}

const developed = new Map();
function keep(key, value, small) {
  developed.delete(key);
  developed.set(key, { ...value, small });
  const limit = (s) =>
    [...developed.values()].filter((v) => v.small === s).length;
  for (const [k, v] of developed) {
    if (limit(v.small) <= (v.small ? 48 : 4)) continue;
    developed.delete(k);
  }
}

// The large photograph. Developed in slices of a few milliseconds so the window never stalls.
export function Specimen({ shape, dark, hot, small = false, onOpen }) {
  const [plate, setPlate] = useState(null);
  const frame = useRef(null),
    canvas = useRef(null);
  const [size, setSize] = useState(null);
  const [tip, setTip] = useState(null);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setSize((s) =>
        s && Math.abs(s.w - r.width) < 3 && Math.abs(s.h - r.height) < 3
          ? s
          : { w: Math.round(r.width), h: Math.round(r.height) },
      );
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  useEffect(() => {
    if (!shape || !size || size.w < 60 || size.h < 60) return;
    // Sharp on dense screens, but never more than ~1.7 million pixels to develop.
    const ratio = Math.min(
      window.devicePixelRatio || 1,
      1.5,
      Math.sqrt(1.7e6 / (size.w * size.h)),
    );
    const W = Math.round(size.w * ratio),
      H = Math.round(size.h * ratio);
    const key = `${shape.id}:${hash(JSON.stringify(shape.events))}:${W}x${H}:${dark}:${small}`;
    const show = ({ image, end, entry, geometry }) => {
      if (!small) setPlate({ geometry, cuts: sections(shape, geometry) });
      const cv = canvas.current;
      if (!cv) return;
      cv.width = W;
      cv.height = H;
      cv.getContext("2d").putImageData(new ImageData(image.data, W, H), 0, 0);
      setTip(end && { x: end.x / ratio, y: end.y / ratio });
      setReady(true);
      // Where the strike entered (the broken top end), for the first-opening glow.
      const box = frame.current?.getBoundingClientRect();
      if (box && entry && !small) {
        document.documentElement.style.setProperty(
          "--strike-x",
          Math.round(box.left + entry.x / ratio) + "px",
        );
        document.documentElement.style.setProperty(
          "--strike-y",
          Math.round(box.top + entry.y / ratio) + "px",
        );
      }
    };
    const hit = developed.get(key);
    if (hit) return show(hit);
    let cancelled = false,
      timer = 0;
    const placed = place(
      grow(shape),
      W,
      H,
      small ? { margin: 0.07, maxRadius: 0.085 } : undefined,
    );
    const last = placed.segs.filter((s) => s.role === "trunk").at(-1);
    const run = paint(placed, { dark, px: Math.min(W, H) / 600, seed: 7 });
    const step = () => {
      const began = performance.now();
      for (;;) {
        const next = run.next();
        if (next.done) {
          const value = {
            image: next.value,
            end: last && { x: last.bx, y: last.by },
            entry: placed.cut,
            geometry: small ? undefined : placed,
          };
          keep(key, value, small);
          if (!cancelled) show(value);
          return;
        }
        if (performance.now() - began > 10) break;
      }
      if (!cancelled) timer = setTimeout(step, 0);
    };
    timer = setTimeout(step, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [shape, size, dark, small]);
  return (
    <div className="specimen" ref={frame} data-ready={ready || undefined}>
      <canvas ref={canvas} aria-hidden="true" />
      {plate && onOpen && (
        <SectionView plate={plate} dark={dark} onOpen={onOpen} />
      )}
      {tip && hot && (
        <i
          className="ember"
          data-state={hot}
          style={{ left: tip.x, top: tip.y }}
        />
      )}
    </div>
  );
}

function SectionView({ plate: { geometry, cuts }, dark, onOpen }) {
  const [selected, select] = useState(null);
  const [hover, setHover] = useState(null);
  const lens = useRef(null),
    toggle = useRef(null);
  const index = Math.max(
    0,
    cuts.findIndex((c) => c.key === selected),
  );
  const active = selected ? cuts[index] : null;
  const marker = cuts.find((c) => c.key === hover) || active;
  useLayoutEffect(() => {
    if (active) thinSection(lens.current.getContext("2d"), active, dark);
  }, [active, dark]);
  function close() {
    select(null);
    setHover(null);
    toggle.current?.focus({ preventScroll: true });
  }
  function step(n) {
    select(cuts[(index + n + cuts.length) % cuts.length].key);
  }
  useEffect(() => {
    if (!selected) return;
    function escape(e) {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) {
        e.stopPropagation();
        close();
      }
    }
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [selected]);
  function hit(e) {
    const box = e.currentTarget.getBoundingClientRect(),
      scale = geometry.width / box.width;
    return branchAt(
      geometry,
      (e.clientX - box.left) * scale,
      ((e.clientY - box.top) * geometry.height) / box.height,
      scale * (e.pointerType === "touch" ? 15 : 7),
    );
  }
  if (!cuts.length) return null;
  return (
    <>
      <div
        className="section-hit"
        style={{ cursor: hover ? "pointer" : undefined }}
        onPointerMove={(e) => setHover(hit(e))}
        onPointerLeave={() => setHover(null)}
        onClick={(e) => {
          const key = hit(e);
          if (key) {
            select(key);
            toggle.current?.focus({ preventScroll: true });
          }
        }}
      >
        {marker && (
          <i
            style={{
              left: `${(100 * marker.x) / geometry.width}%`,
              top: `${(100 * marker.y) / geometry.height}%`,
            }}
          />
        )}
      </div>
      <div
        className="section-tools"
        onKeyDown={(e) => {
          if (active && ["ArrowLeft", "ArrowRight"].includes(e.key)) {
            e.preventDefault();
            step(e.key === "ArrowLeft" ? -1 : 1);
          }
        }}
      >
        <button
          ref={toggle}
          aria-expanded={!!active}
          onClick={() => (active ? close() : select(cuts[0].key))}
        >
          {active ? "← Back" : "Inspect"}
        </button>
        {active && (
          <>
            <canvas ref={lens} width="480" height="480" aria-hidden="true" />
            <div aria-live="polite">
              <strong>{active.title}</strong>
              {active.facts}
            </div>
            {cuts.length > 1 && (
              <nav aria-label="Branches">
                <button aria-label="Previous branch" onClick={() => step(-1)}>
                  ←
                </button>
                {index + 1} / {cuts.length}
                <button aria-label="Next branch" onClick={() => step(1)}>
                  →
                </button>
              </nav>
            )}
            <button onClick={onOpen}>Open session ↗</button>
          </>
        )}
      </div>
    </>
  );
}

const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;

// The museum label: accession number, title, the facts, where and when.
export function factsOf(t) {
  const facts = [`${t.minutes} min`];
  if (t.reads) facts.push(plural(t.reads, "read"));
  if (t.edits) facts.push(plural(t.edits, "edit"));
  if (t.runs) facts.push(plural(t.runs, "run"));
  if (t.web) facts.push(`${t.web} web`);
  if (t.failed) facts.push(`${t.failed} failed`);
  if (!t.tools) facts.push("conversation only");
  return facts.join(" · ");
}
export function dateOf(ms) {
  const when = new Date(ms || Date.now());
  return (
    when.toLocaleDateString(undefined, {
      day: "numeric",
      month: "short",
      year: "numeric",
    }) +
    ", " +
    when.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
  );
}
export function Label({ shape, number, title, project, onTray }) {
  const no = onTray ? (
    <button
      className="no"
      onClick={onTray}
      title="Every session in this project"
    >
      No. {number}
    </button>
  ) : (
    <span className="no">No. {number || 1}</span>
  );
  if (!shape)
    return title ? (
      <figcaption className="label">
        {no}
        <strong>{title}</strong>
      </figcaption>
    ) : (
      <figcaption className="label">
        <span className="no">No. 1</span>
        <strong>{project}</strong>
        <span>Nothing has been made here yet.</span>
      </figcaption>
    );
  const t = tally(shape);
  return (
    <figcaption className="label">
      {no}
      <strong>{title}</strong>
      <span>{factsOf(t)}</span>
      <span>
        {[project, t.where].filter(Boolean).join("/")} · {dateOf(t.started)}
      </span>
    </figcaption>
  );
}

// The placard by the door: which collection this is, how many pieces it holds, since when.
export function Placard({ project, sessions }) {
  if (!sessions?.length) return null;
  const first = sessions.reduce((a, b) =>
    (b.created || b.modified) < (a.created || a.modified) ? b : a,
  );
  const since = new Date(first.created || first.modified).toLocaleDateString(
    undefined,
    { day: "numeric", month: "short", year: "numeric" },
  );
  return (
    <div className="placard">
      <strong>{project}</strong>
      <span>
        {plural(sessions.length, "session")} · since {since}
      </span>
    </div>
  );
}

// The folio: a conversation opens on its own catalogue entry, kept current as it grows.
export const Folio = memo(function Folio({
  rows,
  id,
  cwd,
  number,
  title,
  project,
}) {
  const t = useMemo(
    () => tally(shapeFromRows(rows, { id, cwd })),
    [rows, id, cwd],
  );
  if (!rows?.length) return null;
  return (
    <header className="folio">
      <span className="no">No. {number}</span>
      <h1>{title || "Untitled"}</h1>
      <span>{factsOf(t)}</span>
      <span>
        {[project, t.where].filter(Boolean).join("/")} · {dateOf(t.started)}
      </span>
    </header>
  );
});

// A turn's tool calls as a twig, in the same grammar as the trace, small enough to sit in a
// line of type. `calls` are tool names; a trailing "!" marks a failed call.
const TWIG = {
  read: 4.6,
  look: 3.6,
  edit: 5.4,
  shell: 4.4,
  web: 8,
  other: 2.6,
};
export function Twig({ calls, seed, running }) {
  const list = calls.filter(Boolean);
  const W = Math.round(Math.max(13, Math.min(58, 7 + list.length * 4.2))),
    H = 14;
  const drawing = useMemo(
    () => drawTwig(list, String(seed || list.join()), W, H),
    [list.join(" "), seed, W],
  );
  return (
    <svg
      className="twig"
      width={W}
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      aria-hidden="true"
    >
      <path className="stem" d={drawing.stem} strokeWidth="1.25" />
      {drawing.branches.map((b, i) => (
        <path key={i} d={b.d} strokeWidth={b.w} />
      ))}
      {drawing.beads.map((b, i) => (
        <circle key={i} className="bead" cx={b.x} cy={b.y} r="1.45" />
      ))}
      {running && (
        <circle className="tip" cx={drawing.tip.x} cy={drawing.tip.y} r="1.7" />
      )}
    </svg>
  );
}
function drawTwig(list, seed, W, H) {
  const r = rng(hash(seed + ":twig"));
  const mid = H / 2;
  const xs = [1],
    ys = [mid];
  for (let x = 1 + 5 + r() * 4; x < W - 3; x += 5 + r() * 6) {
    xs.push(x);
    ys.push(mid + (r() - 0.5) * 3.2);
  }
  xs.push(W - 1.5);
  ys.push(mid + (r() - 0.5) * 2);
  const yAt = (x) => {
    for (let i = 1; i < xs.length; i++)
      if (x <= xs[i])
        return (
          ys[i - 1] +
          ((ys[i] - ys[i - 1]) * (x - xs[i - 1])) / (xs[i] - xs[i - 1] || 1)
        );
    return ys.at(-1);
  };
  const stem = xs
    .map((x, i) => (i ? "L" : "M") + x.toFixed(1) + " " + ys[i].toFixed(1))
    .join("");
  const branches = [],
    beads = [];
  let side = r() < 0.5 ? 1 : -1;
  list.forEach((call, i) => {
    const failed = call.endsWith("!");
    const kind = kindOf(failed ? call.slice(0, -1) : call);
    const rb = rng(hash(seed + ":" + i));
    side = -side;
    let x = 2.5 + ((W - 5) * (i + 0.5)) / list.length,
      y = yAt(x);
    let a = -side * (kind === "web" ? 0.75 : 0.85 + rb() * 0.55);
    const reach = TWIG[kind] || 2.6,
      steps = kind === "shell" ? 3 : 2;
    let d = "M" + x.toFixed(1) + " " + y.toFixed(1);
    for (let s = 0; s < steps; s++) {
      a += (rb() - 0.5) * (kind === "shell" ? 1.2 : 0.5);
      const l = (reach / steps) * (0.75 + rb() * 0.5);
      x += Math.cos(a) * l;
      y += Math.sin(a) * l;
      if (kind !== "web") y = Math.max(1, Math.min(H - 1, y));
      d += "L" + x.toFixed(1) + " " + y.toFixed(1);
    }
    branches.push({ d, w: kind === "edit" ? 1.6 : 1 });
    if (failed) beads.push({ x, y });
  });
  return { stem, branches, beads, tip: { x: xs.at(-1), y: ys.at(-1) } };
}

// A session's silhouette in the sidebar, fetched only once it scrolls into view.
export function Glyph({ id, version, state }) {
  const ref = useRef(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    const watch = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setSeen(true);
        watch.disconnect();
      }
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, [seen]);
  const shape = useShape(seen ? id : null, version);
  const drawn = useMemo(
    () => (shape ? silhouette(grow(shape), 18, 18) : null),
    [shape],
  );
  return (
    <svg
      ref={ref}
      className="glyph"
      data-state={state || undefined}
      viewBox="0 0 18 18"
      aria-hidden="true"
    >
      {drawn?.paths.map((p) => (
        <path key={p.width} d={p.d} strokeWidth={p.width} />
      ))}
      {drawn?.tip && state && (
        <circle className="tipGlow" cx={drawn.tip.x} cy={drawn.tip.y} r="2.2" />
      )}
    </svg>
  );
}

// The mark: a cross-section of the tube (grow.mjs markPath). The app icon is the same ring.
const ring = markPath(24);
export const Mark = () => (
  <svg className="mark" viewBox="0 0 24 24" aria-hidden="true">
    <path d={ring} fillRule="evenodd" />
  </svg>
);

// The margin of a conversation: the session's glass drawn as it grows, each branch level
// with the tool call that made it. Re-measured only when the transcript changes size.
export function Trace({ id, rows, state }) {
  const ref = useRef(null);
  const [marks, setMarks] = useState(null);
  useLayoutEffect(() => {
    const thread = ref.current?.parentElement;
    if (!thread) return;
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const top = thread.getBoundingClientRect().top;
        const points = [
          ...thread.querySelectorAll("details.turnTools, details.tool"),
        ]
          .filter((el) => !el.parentElement.closest("details.turnTools"))
          .map((el) => ({
            y: el.getBoundingClientRect().top - top + 11,
            calls: (el.dataset.calls || "").split(" ").filter(Boolean),
          }));
        const first = thread.querySelector("article.user");
        const start = first ? first.getBoundingClientRect().top - top + 6 : 0;
        setMarks({ start, points, height: thread.scrollHeight });
      });
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(thread);
    return () => {
      watch.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [rows]);
  const drawing = useMemo(() => marks && drawTrace(id, marks), [id, marks]);
  return (
    <svg
      ref={ref}
      className="trace"
      data-state={state || undefined}
      width="46"
      height={marks?.height || 0}
      aria-hidden="true"
    >
      {drawing && (
        <>
          <path className="trunk" d={drawing.trunk} strokeWidth="2" />
          {drawing.branches.map((b, i) => (
            <path key={i} d={b.d} strokeWidth={b.w} />
          ))}
          {drawing.beads.map((b, i) => (
            <circle key={i} className="bead" cx={b.x} cy={b.y} r={b.r} />
          ))}
          {state && (
            <circle
              className="tip"
              cx={drawing.tip.x}
              cy={drawing.tip.y}
              r="2.6"
            />
          )}
        </>
      )}
    </svg>
  );
}

const REACH = { read: 21, look: 15, edit: 29, shell: 14, web: 110, other: 9 };

function drawTrace(id, { start, points }) {
  if (!points.length) return null;
  const end = points.at(-1).y;
  const r = rng(hash(id + ":trace"));
  const ys = [start];
  for (let y = start + 16; y < end - 8; y += 16 + r() * 18) ys.push(y);
  ys.push(end);
  const xs = ys.map((_, i) => 14 + (i ? (r() - 0.5) * 11 : 0));
  const xAt = (y) => {
    for (let i = 1; i < ys.length; i++)
      if (y <= ys[i])
        return (
          xs[i - 1] +
          ((xs[i] - xs[i - 1]) * (y - ys[i - 1])) / (ys[i] - ys[i - 1] || 1)
        );
    return xs.at(-1);
  };
  const trunk = ys
    .map((y, i) => (i ? "L" : "M") + xs[i].toFixed(1) + " " + y.toFixed(1))
    .join("");
  const branches = [],
    beads = [];
  let side = 1;
  points.forEach((p, k) =>
    p.calls.forEach((call, j) => {
      const failed = call.endsWith("!");
      const kind = kindOf(failed ? call.slice(0, -1) : call);
      const rb = rng(hash(id + ":" + k + ":" + j));
      side = -side;
      const way = kind === "web" ? 1 : side; // what went outside leaves toward the window edge
      let y = Math.min(end, p.y - 4 + j * 7),
        x = xAt(y);
      let a = Math.PI / 2 - way * (kind === "web" ? 1.2 : 0.42 + rb() * 0.4);
      const reach = REACH[kind] || 8,
        steps = kind === "shell" ? 3 : 2;
      let d = "M" + x.toFixed(1) + " " + y.toFixed(1);
      for (let s = 0; s < steps; s++) {
        a += (rb() - 0.5) * (kind === "shell" ? 1.1 : 0.45);
        const l = (reach / steps) * (0.7 + rb() * 0.6);
        x += Math.cos(a) * l;
        y += Math.sin(a) * l;
        d += "L" + x.toFixed(1) + " " + y.toFixed(1);
      }
      branches.push({ d, w: kind === "edit" ? 1.7 : 1.05 });
      if (failed) beads.push({ x, y, r: 2 });
    }),
  );
  return { trunk, branches, beads, tip: { x: xAt(end), y: end } };
}

// The first time the new studio opens: lightning seen only as light. Two faint flickers
// from above the frame, one frame of sand lit from the side, then heat cooling where it
// struck, and the room opens. Once, about three seconds, any key or click skips it.
export function Strike({ onDone }) {
  const [phase, setPhase] = useState("dark");
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return onDone();
    const at = [
      [650, "leader"],
      [1480, "flash"],
      [1560, "glow"],
      [2550, "open"],
    ].map(([ms, next]) => setTimeout(() => setPhase(next), ms));
    const end = setTimeout(onDone, 3450);
    const skip = () => onDone();
    addEventListener("keydown", skip);
    addEventListener("pointerdown", skip);
    return () => {
      at.forEach(clearTimeout);
      clearTimeout(end);
      removeEventListener("keydown", skip);
      removeEventListener("pointerdown", skip);
    };
  }, []);
  return (
    <div className="strike" data-phase={phase} aria-hidden="true">
      <i className="sky" />
      <svg
        className="sand"
        viewBox="0 0 1600 1000"
        preserveAspectRatio="xMidYMid slice"
      >
        <filter id="strike-sand" x="0" y="0" width="100%" height="100%">
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.0105 0.0017"
            numOctaves="2"
            seed="11"
            result="ripples"
          />
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.85"
            numOctaves="1"
            seed="4"
            result="grains"
          />
          <feComposite
            in="ripples"
            in2="grains"
            operator="arithmetic"
            k2="1"
            k3="0.11"
            result="ground"
          />
          <feDiffuseLighting
            in="ground"
            surfaceScale="6.5"
            diffuseConstant="1.15"
            lightingColor="#efe3cc"
          >
            <feDistantLight azimuth="190" elevation="15" />
          </feDiffuseLighting>
        </filter>
        <rect
          x="-300"
          y="-300"
          width="2200"
          height="1600"
          filter="url(#strike-sand)"
          transform="rotate(-17 800 500)"
        />
      </svg>
      <i className="heat" />
    </div>
  );
}

// The collection: every session in this project laid out like a museum tray, newest first.
export function Tray({ sessions, dark, open, close }) {
  useEffect(() => {
    const key = (e) => e.key === "Escape" && close();
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [close]);
  return (
    <section className="tray" aria-label="Every session in this project">
      <header>
        <button onClick={close}>← Back</button>
        <span>
          {sessions.length} {sessions.length === 1 ? "session" : "sessions"}
        </span>
      </header>
      <div className="cells">
        {sessions.map((s) => (
          <Cell key={s.id} session={s} dark={dark} open={open} />
        ))}
      </div>
    </section>
  );
}

function Cell({ session, dark, open }) {
  const ref = useRef(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    const watch = new IntersectionObserver(
      ([entry]) => entry.isIntersecting && (setSeen(true), watch.disconnect()),
      { rootMargin: "200px" },
    );
    watch.observe(el);
    return () => watch.disconnect();
  }, [seen]);
  const shape = useShape(seen ? session.id : null, session.modified);
  const t = shape && tally(shape);
  const when = new Date(t?.started || session.created || session.modified);
  return (
    <button
      ref={ref}
      className="cell"
      onClick={() => open(session)}
      title={session.title}
    >
      <Specimen shape={shape} dark={dark} small />
      <span className="no">No. {session.number}</span>
      <strong>{session.title}</strong>
      <small>
        {when.toLocaleDateString(undefined, { day: "numeric", month: "short" })}
        {t ? ` · ${t.minutes} min · ${plural(t.tools, "step")}` : ""}
      </small>
    </button>
  );
}
