import { memo, useEffect, useRef, useState } from "react";
import { ArrowRight, GitBranch } from "lucide-react";
import { api, number, pretty } from "./components";

// Each strand is a closed section of the same rotating, twisted toroidal surface.
export const Filament = memo(function Filament({
  still,
  dark,
  workers,
  live,
  hibernating,
}) {
  const ref = useRef();
  useEffect(() => {
    const canvas = ref.current,
      ctx = canvas.getContext("2d");
    if (!ctx) return;
    const reduced =
      still || matchMedia("(prefers-reduced-motion: reduce)").matches;
    const d = Math.min(1.5, devicePixelRatio);
    canvas.width = 280 * d;
    canvas.height = 120 * d;
    ctx.scale(d, d);
    ctx.translate(140, 60);
    const glow = ctx.createRadialGradient(0, 0, 1, 0, 0, 53);
    glow.addColorStop(0, dark ? "#7fe8ff33" : "#6d9afc21");
    glow.addColorStop(1, "transparent");
    const color = ctx.createLinearGradient(-59, -28, 58, 27);
    for (const [pos, col] of (dark
      ? ["#72e4ff", "#7bf5e3", "#b0b4ff", "#e3a7ff", "#ffdfa9"]
      : ["#0279c3", "#018d88", "#535ad3", "#963fc3", "#df6946"]
    ).entries())
      color.addColorStop(pos / 4, col);
    const ring = Array.from({ length: 37 }, (_, j) => {
      const u = (j * Math.PI) / 18;
      return {
        x: Math.cos(u),
        y: Math.sin(u),
        c: Math.cos(3 * u),
        s: Math.sin(3 * u),
      };
    });
    const strands = 28,
      buckets = [0, 1, 2, 3].map(() => []);
    let frame = 0,
      timer = 0;
    function draw(now = performance.now()) {
      frame = 0;
      if (document.hidden || hibernating) return;
      const keep = !reduced && !hibernating && (live || document.hasFocus());
      const t = reduced ? 1.18 : now * 0.00042;
      ctx.clearRect(-140, -60, 280, 120);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      ctx.fillStyle = glow;
      ctx.fillRect(-70, -60, 140, 120);
      ctx.globalCompositeOperation = dark ? "lighter" : "source-over";
      ctx.lineWidth = 0.92;
      ctx.strokeStyle = color;
      const twistCos = Math.cos(t * 0.68),
        twistSin = Math.sin(t * 0.68);
      for (const b of buckets) b.length = 0;
      for (let i = 0; i < strands; i++) {
        const b = (i * Math.PI) / (strands / 2),
          w = 0.5 + 0.5 * Math.sin(b + t * 2);
        buckets[Math.min(3, Math.floor(w * 4))].push(b);
      }
      for (let k = 0; k < 4; k++) {
        const list = buckets[k];
        if (!list.length) continue;
        ctx.globalAlpha = 0.19 + 0.23 * ((k + 0.5) / 4);
        ctx.beginPath();
        for (const b of list) {
          const cos = Math.cos(b + t * 0.42),
            sin = Math.sin(b + t * 0.42),
            phase = t + cos * 0.5,
            pc = Math.cos(phase),
            ps = Math.sin(phase);
          for (let j = 0; j <= 36; j++) {
            const p = ring[j],
              r = 34 + 11 * cos + 6 * (p.s * twistCos + p.c * twistSin),
              x = r * p.x,
              y = r * p.y,
              z = 13 * sin + 14 * (p.c * pc - p.s * ps),
              zoom = 170 / (170 - z * 0.45 - y * 0.38);
            const px = (x * 1.17 + y * 0.12) * zoom,
              py = (y * 0.66 + z * 0.66 - x * 0.2) * zoom;
            if (j === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
        }
        ctx.stroke();
      }
      for (let i = 0; i < workers; i++) {
        const angle = t + i * 2.4;
        ctx.fillStyle = ["#fea46c", "#91b6ff", "#80d9ff"][i % 3];
        ctx.globalAlpha = 0.9;
        ctx.beginPath();
        ctx.arc(
          Math.cos(angle) * 81,
          31 * Math.sin(angle) - 12 * Math.cos(angle),
          2.6,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
      if (keep) {
        clearTimeout(timer);
        timer = setTimeout(() => {
          timer = 0;
          if (!document.hidden && !hibernating)
            frame = requestAnimationFrame(draw);
        }, 25);
      }
    }
    const wake = () => {
      if (!document.hidden && !hibernating && !frame && !timer) {
        frame = requestAnimationFrame(draw);
      }
    };
    const onFocus = () => {
      if (live && (frame || timer)) return;
      wake();
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", onFocus);
    draw();
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", onFocus);
    };
  }, [still, dark, workers, live, hibernating]);
  return <canvas className="filament" ref={ref} aria-hidden="true" />;
});
export function Time({ start }) {
  const [now, set] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => {
      if (!document.hidden) set(Date.now());
    }, 1000);
    const v = () => {
      if (!document.hidden) set(Date.now());
    };
    document.addEventListener("visibilitychange", v);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", v);
    };
  }, []);
  const s = Math.max(0, Math.round((now - start) / 1000));
  return (
    <time>
      {Math.floor(s / 60)}:{String(s % 60).padStart(2, "0")}
    </time>
  );
}
export function RunPulse({ job, model, open }) {
  return (
    <div className="runPulse">
      <div
        className="row runPulseHead"
        role="button"
        tabIndex={0}
        title="View live activity"
        onClick={open}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            open();
          }
        }}
      >
        <span className="pulseBeacon" aria-hidden="true" />
        <strong className="ellipsis">
          {job.stream && !job.status?.startsWith("Compact")
            ? "Writing response…"
            : job.status}
        </strong>
        <span className="grow" />
        {job.inference && (
          <small
            className="pulseTag"
            title={`${job.inference.reason} · ${job.inference.omitted} historical characters omitted`}
          >
            #{job.inference.step} · {job.inference.level}
            {job.inference.count > 0 ? ` · ${job.inference.count} refs` : ""}
          </small>
        )}
        <small className="pulseModel ellipsis">
          {pretty(model).split(" · ")[0]}
        </small>
        <span className="pulseTimer">
          <Time start={job.started} />
        </span>
      </div>
      {Object.entries(job.reviews).map(([name, state]) => (
        <div key={name} className="workerLine">
          <i
            className={
              "vdot " +
              (name.startsWith("agy")
                ? "gemini"
                : name.startsWith("local")
                  ? "local"
                  : name.split(" ")[0])
            }
          />
          {name} · {state}
        </div>
      ))}
    </div>
  );
}
export function Cache({ totals }) {
  const total = totals.input + totals.hit + totals.write;
  return (
    <div className="cacheStats">
      <header>
        Prompt cache{" "}
        <b>
          {total
            ? Math.round((100 * totals.hit) / total) + "% reused"
            : "No data"}
        </b>
      </header>
      <div className="cacheTrack">
        <i style={{ width: (total ? (100 * totals.hit) / total : 0) + "%" }} />
        <i
          style={{ width: (total ? (100 * totals.write) / total : 0) + "%" }}
        />
      </div>
      <small>
        {number(totals.hit)} read · {number(totals.write)} written ·{" "}
        {number(totals.input)} fresh
      </small>
      <small>
        {number(totals.output)} generated · provider-reported tokens
      </small>
    </div>
  );
}
export function WorktreeList({ cwd, busy, chooseFolder }) {
  const [trees, setTrees] = useState([]),
    [rev, reload] = useState(0),
    [preview, setPreview] = useState(null),
    [msg, setMsg] = useState("");
  useEffect(() => {
    let valid = true;
    setTrees([]);
    api("worktrees", { cwd })
      .then((list) => {
        if (valid) setTrees(list);
      })
      .catch(() => {});
    return () => {
      valid = false;
    };
  }, [cwd, busy, rev]);
  if (!trees.length) return msg ? <p>{msg}</p> : null;
  const act = async (tree, action) => {
    setMsg("");
    try {
      if (action === "diff") {
        if (preview?.branch === tree.branch) {
          setPreview(null);
          return;
        }
        const d = await api("worktreeAction", {
          cwd,
          worktree: tree.path,
          action: "diff",
        });
        setPreview(d);
        return;
      }
      await api("worktreeAction", { cwd, worktree: tree.path, action });
      if (preview?.branch === tree.branch) setPreview(null);
      setMsg(
        action === "apply"
          ? `Applied & released ${tree.branch}`
          : `Released ${tree.branch}`,
      );
      reload((n) => n + 1);
    } catch (e) {
      setMsg(e.message);
    }
  };
  const actAll = async (action) => {
    setMsg("");
    try {
      const r = await api("worktreeAction", { cwd, action });
      setPreview(null);
      if (action === "apply_all") {
        const parts = [];
        if (r.applied?.length) parts.push(`Applied ${r.applied.length}`);
        if (r.failed?.length) parts.push(`${r.failed.length} conflicted`);
        setMsg(parts.join(" · ") || "Nothing to apply");
      } else setMsg(`Released ${r.count || 0} branches`);
      reload((n) => n + 1);
    } catch (e) {
      setMsg(e.message);
    }
  };
  return (
    <>
      <div className="sectionLabel">Isolated branches · {trees.length}</div>
      {trees.length >= 2 && (
        <div className="row" style={{ gap: 6, margin: "0 0 8px" }}>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => actAll("apply_all")}
            title="Apply all clean worker branches into main and release them"
          >
            Apply all
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => actAll("discard_all")}
            title="Discard all worker worktrees and delete their branches"
          >
            Release all
          </button>
        </div>
      )}
      {trees.map((t) => (
        <div key={t.path} className="branchCard">
          <button
            className="branchRow"
            title={t.path}
            onClick={() => chooseFolder(t.path)}
          >
            <GitBranch />
            <span className="grow ellipsis">
              {t.branch}
              <small>{t.files} pending changes</small>
            </span>
            <ArrowRight />
          </button>
          <div className="row" style={{ gap: 6, margin: "4px 0 8px" }}>
            <button
              type="button"
              className="secondary"
              onClick={() => act(t, "diff")}
            >
              {preview?.branch === t.branch ? "Hide diff" : "Diff"}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => act(t, "apply")}
              title="Apply changes into main checkout and release branch"
            >
              Apply
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => act(t, "discard")}
              title="Discard worktree and delete branch"
            >
              Release
            </button>
          </div>
          {preview?.branch === t.branch && (
            <pre
              style={{
                maxHeight: 220,
                overflow: "auto",
                fontSize: 11,
                padding: 8,
                borderRadius: 8,
                background: "var(--nav)",
                marginBottom: 8,
                whiteSpace: "pre-wrap",
              }}
            >
              {preview.diff || preview.files || "No diff."}
            </pre>
          )}
        </div>
      ))}
      {msg && <small>{msg}</small>}
      <p>
        Inspect a diff inline, apply cleanly into main, or release a worker
        branch in one click.
      </p>
    </>
  );
}
