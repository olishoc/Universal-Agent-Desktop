import { useEffect, useRef, useState, memo } from "react";
import { Terminal as Xterm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import {
  X,
  ArrowLeft,
  ArrowRight,
  RotateCw,
  Camera,
  Globe,
  TerminalSquare,
  LoaderCircle,
  Play,
  LogIn,
  Square,
  AppWindow,
  GraduationCap,
  FolderOpen,
  RefreshCw,
  Mail,
  CalendarDays,
  HardDrive,
  Video,
  Sparkles,
  ShieldCheck,
  Download,
  FlaskConical,
  Gauge,
} from "lucide-react";
import {
  api,
  IconButton,
  Toggle,
  Dialog,
  relative,
  number,
} from "./components";
import { startLight, lampColor } from "./raylight";
import { shouldPollQuota } from "./hibernate.mjs";
import { Time, Cache } from "./optics";
import { percentLabel } from "./usage.mjs";
import { ContextRing } from "./model-tuner";
import {
  ArrowUpRight,
  ScanSearch,
  ListChecks,
  FileCode2,
  Maximize2,
  Minimize2,
} from "lucide-react";
import { SourceBrowser } from "./sources";

/* Ray-marched light behind the glass. The same light position drives the specular rims on panels. */
// The lamp colour also tints CSS: light guides, rims and the lens use --lamp.
export const Light = memo(function Light({
  busy,
  reduce,
  dark,
  source,
  flash,
  live,
  hibernating,
}) {
  const bench = useRef(),
    engine = useRef();
  const [fallback, setFallback] = useState(false);
  useEffect(() => {
    const root = document.documentElement;
    const e = startLight(bench.current, null, {
      onLight(x, y, energy) {
        root.style.setProperty("--lx", (x * 100).toFixed(2) + "%");
        root.style.setProperty("--ly", (y * 100).toFixed(2) + "%");
        root.style.setProperty("--le", energy.toFixed(3));
        root.style.setProperty(
          "--angle",
          Math.round(Math.atan2(y - 0.5, x - 0.5) * 57.3) + "deg",
        );
      },
    });
    if (!e) setFallback(true);
    engine.current = e;
    return () => e?.stop();
  }, []);
  useEffect(() => {
    document.documentElement.dataset.busy = busy ? "1" : "0";
    engine.current?.set({
      energy: busy ? 1 : 0,
      dark: dark !== false,
      still: !!reduce || matchMedia("(prefers-reduced-motion: reduce)").matches,
    });
  }, [busy, reduce, dark]);
  useEffect(() => {
    const c = lampColor(source || "none").map((v) => Math.round(v * 255));
    document.documentElement.style.setProperty("--lamp", `rgb(${c.join(" ")})`);
    document.documentElement.dataset.source = source || "none";
    engine.current?.set({ source: source || "none" });
  }, [source]);
  useEffect(() => {
    if (flash) engine.current?.set({ flash: true });
  }, [flash]);
  useEffect(() => {
    engine.current?.set({ live: !!live, hibernating: !!hibernating });
  }, [live, hibernating]);
  return (
    <div
      className={
        "light" + (busy ? " busy" : "") + (fallback ? " fallback" : "")
      }
      aria-hidden="true"
    >
      <canvas ref={bench} className="bench" />
    </div>
  );
});

const vendorOf = (m) =>
  !m
    ? ""
    : m.provider === "claude-code" || m?.provider === "anthropic"
      ? "claude"
      : m?.provider === "antigravity" || m?.provider === "google"
        ? "gemini"
        : m?.provider === "openai" || m?.provider === "openai-codex"
          ? "gpt"
          : "local";
export { vendorOf };

// One shared, activity-driven quota reading (avoids spawning CLIs while idle or hidden).
let quotaCache = null,
  quotaAt = 0,
  quotaLoad = null;
const quotaListeners = new Set();
function readQuota(force = false) {
  if (!force && Date.now() - quotaAt < 120000 && quotaCache)
    return Promise.resolve(quotaCache);
  quotaLoad ||= api("usage")
    .then((q) => {
      quotaCache = q;
      quotaAt = Date.now();
      for (const fn of quotaListeners) fn(q);
      return q;
    })
    .finally(() => (quotaLoad = null));
  return quotaLoad;
}
export function refreshQuota() {
  if (document.hidden) return;
  readQuota(true).catch(() => {});
}
function useQuota(sleeping = false) {
  const [quota, setQuota] = useState(quotaCache);
  useEffect(() => {
    let live = true;
    const onUpdate = (q) => live && setQuota(q);
    quotaListeners.add(onUpdate);
    const maybeLoad = () => {
      if (
        shouldPollQuota({ sleeping, hidden: document.hidden, lastAt: quotaAt })
      )
        readQuota().then(onUpdate, () => {});
    };
    maybeLoad();
    const timer = sleeping ? null : setInterval(maybeLoad, 180000);
    const onWake = () => {
      if (!document.hidden && !sleeping) maybeLoad();
    };
    addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      live = false;
      quotaListeners.delete(onUpdate);
      if (timer) clearInterval(timer);
      removeEventListener("focus", onWake);
      document.removeEventListener("visibilitychange", onWake);
    };
  }, [sleeping]);
  return quota;
}
const claudeLeft = (q) => {
  const w = q?.claude?.unifiedWindows;
  if (!w || !Object.keys(w).length) return null;
  return (
    100 - Math.max(...Object.values(w).map((x) => (x.utilization || 0) * 100))
  );
};

/* Instrument readout along the bottom: context ring, tok/s tuner, tokens, cost, quotas, engine. */
export const Readout = memo(function Readout({
  usage,
  totals,
  model,
  info,
  recalled,
  hibernating,
  onHibernate,
  warmCli = 0,
  canCompact = false,
  onCompact,
  speed = null,
  onOpenTuner,
}) {
  const quota = useQuota(!!hibernating);
  const pct = usage?.percent;
  const c = claudeLeft(quota),
    g = left(quota?.antigravity, /gemini/i);
  const tpsText =
    speed?.tps != null
      ? `${speed.estimated ? "~" : ""}${speed.tps.toFixed(1)}`
      : null;
  return (
    <div className="readout" data-glass="22">
      <span>
        <i className={"vdot " + vendorOf(model)} />
        <b>{model ? model.name.replace(/ · .*/, "") : "no model"}</b>
      </span>
      <button
        type="button"
        className="readoutBtn readoutCtx"
        title={
          usage?.tokens != null
            ? `Context: ${number(usage.tokens)} / ${number(usage.contextWindow)} — click for telemetry & tuner`
            : "Context window & telemetry — click to open"
        }
        onClick={onOpenTuner}
      >
        <ContextRing
          percent={pct}
          estimated={!!usage?.estimated}
          size={16}
          stroke={2.2}
        />
        <b>
          {pct != null
            ? (usage?.estimated ? "~" : "") + percentLabel(pct)
            : "—"}
        </b>
      </button>
      <button
        type="button"
        className={`readoutBtn readoutTps${speed?.live ? " live" : ""}`}
        title={
          tpsText
            ? `${tpsText} tok/s${speed?.ttftMs != null ? ` · TTFT ${speed.ttftMs}ms` : ""} — click for model tuner`
            : "Live tok/s & model tuner — click to inspect or benchmark"
        }
        onClick={onOpenTuner}
      >
        {speed?.live && <i className="tpsDot" aria-hidden="true" />}
        <b>{tpsText ? `${tpsText} tok/s` : "tuner"}</b>
      </button>
      {pct >= 80 && canCompact && onCompact && (
        <button
          type="button"
          className="chip"
          style={{ padding: "0 6px", fontSize: "11px" }}
          title="Context is getting full — compact older messages now"
          onClick={onCompact}
        >
          compact
        </button>
      )}
      <span title="Latest turn: new input, cache writes and output. Excludes cache reads.">
        turn{" "}
        <b>
          {number(totals.turn.input + totals.turn.write + totals.turn.output)}
        </b>
      </span>
      {totals.hit > 0 && (
        <span title="Tokens read from the prompt cache">
          cache <b>{number(totals.hit)}</b>
        </span>
      )}
      {totals.cost > 0 && (
        <span title="Session API estimate, not actual billing or subscription usage">
          est. <b>${totals.cost.toFixed(3)}</b>
        </span>
      )}
      {recalled > 0 && (
        <span title="Memories recalled for the last turn">
          mem <b>{recalled}</b>
        </span>
      )}
      <span className="grow" />
      {c !== null && (
        <span
          className={c < 15 ? "low" : ""}
          title="Claude plan: least remaining rate-limit window"
        >
          claude <b>{Math.round(c)}%</b>
        </span>
      )}
      {g !== null && (
        <span
          className={g < 15 ? "low" : ""}
          title="Antigravity Gemini weekly quota remaining"
        >
          gemini <b>{Math.round(g)}%</b>
        </span>
      )}
      {warmCli > 0 && (
        <span title="Persistent warm CLI sessions ready for fast follow-up turns">
          warm <b>{warmCli}</b>
        </span>
      )}
      {hibernating ? (
        <span
          className="hibernating"
          title="Hibernating: background timers, animations and quota polling paused"
        >
          <b>sleep</b>
        </span>
      ) : onHibernate ? (
        <button
          type="button"
          className="chip"
          style={{ padding: "0 6px", fontSize: "11px", opacity: 0.7 }}
          title="Hibernate now (pause background loops and unload idle local model)"
          onClick={onHibernate}
        >
          sleep
        </button>
      ) : null}
      <span>
        {info?.wsl ? "wsl" : "local"} <b>{info?.version}</b>
      </span>
    </div>
  );
});
const left = (rows, re) => {
  const row = rows?.find((r) => re.test(r.group || ""));
  return row ? Math.max(0, Math.min(100, parseFloat(row.remaining))) : null;
};

/* Start screen: what can run right now, what stopped mid-way, and what is wired in. */
export function Deck({
  info,
  history,
  archived,
  selected,
  selectModel,
  open,
  resume,
  tools,
  memories,
  choose,
  start,
}) {
  const quota = useQuota();
  const pick = (re, prefer) =>
    info.models.find((m) => m.key === prefer) ||
    info.models.find((m) => re.test(m.key));
  const models = [
    {
      v: "claude",
      m: pick(/^claude-code\//, "claude-code/opus"),
      plan: "Claude plan · Claude Code",
      pct: claudeLeft(quota),
    },
    {
      v: "gemini",
      m: pick(/^antigravity\/gemini/, "antigravity/gemini-4-neon-high"),
      plan: "Google AI plan · Antigravity",
      pct: left(quota?.antigravity, /gemini/i),
    },
    {
      v: "claude",
      m: pick(/^antigravity\/claude-opus/, "antigravity/claude-opus-5-5-high"),
      plan: "via Antigravity",
      pct: left(quota?.antigravity, /claude|gpt/i),
    },
    {
      v: "gpt",
      m: pick(/^openai(-codex)?\//, "openai/gpt-6.3-astra"),
      plan: "ChatGPT plan",
      pct: null,
    },
  ].filter((x) => x.m);
  const chosen = info.models.find((m) => m.key === selected);
  if (chosen && !models.some((x) => x.m.key === selected))
    models.unshift({
      v: vendorOf(chosen),
      m: chosen,
      plan: chosen.provider.startsWith("desktop-")
        ? "Local server"
        : chosen.provider,
    });
  models.sort(
    (a, b) => Number(b.m.key === selected) - Number(a.m.key === selected),
  );
  const unfinished = history
    .filter((s) => s.stalled && !archived.includes(s.id))
    .slice(0, 3);
  const recent = unfinished.length
    ? unfinished
    : history.filter((s) => !archived.includes(s.id)).slice(0, 3);
  const claude = models.find((x) => x.v === "claude")?.m,
    gemini = models.find((x) => x.v === "gemini")?.m;
  return (
    <div className="deck">
      <section className="panel" data-glass="36">
        <header>
          <span>
            {unfinished.length
              ? "Pick up where you left off"
              : recent.length
                ? "Recent sessions"
                : "Start with a task"}
          </span>
          <small>{unfinished.length ? "Resume" : ""}</small>
        </header>
        {!recent.length &&
          [
            [
              "Explore a project",
              "Map the codebase and entry points",
              ScanSearch,
            ],
            ["Plan a feature", "Break an idea into testable steps", ListChecks],
            ["Fix a bug", "Trace the cause and check the fix", FileCode2],
          ].map(([label, sub, Icon], i) => (
            <button className="task" key={label} onClick={() => start(i)}>
              <Icon />
              <span className="grow">
                <strong>{label}</strong>
                <small className="ellipsis">{sub}</small>
              </span>
              <ArrowUpRight />
            </button>
          ))}
        {recent.map((s) => (
          <div className="pick" key={s.id}>
            <button className="open" onClick={() => open(s)}>
              <strong className="ellipsis">{s.title}</strong>
              <small className={"ellipsis" + (s.stalled?.error ? " err" : "")}>
                {s.stalled?.error
                  ? s.stalled.error
                  : s.stalled
                    ? "Waiting for a reply"
                    : s.cwd}{" "}
                · {relative(s.modified)}
              </small>
            </button>
            {s.stalled && (
              <div className="go">
                {claude && (
                  <button
                    className="claude"
                    onClick={() => resume(s, claude.key)}
                    title={"Continue with " + claude.name}
                  >
                    Claude
                  </button>
                )}
                {gemini && (
                  <button
                    className="gemini"
                    onClick={() => resume(s, gemini.key)}
                    title={"Continue with " + gemini.name}
                  >
                    Gemini
                  </button>
                )}
              </div>
            )}
          </div>
        ))}
      </section>
      <section className="panel" data-glass="36">
        <header>
          <span>Models</span>
          <button className="allModels" onClick={choose}>
            {info.models.length}{" "}
            {info.models.length === 1 ? "choice" : "choices"} <ArrowUpRight />
          </button>
        </header>
        {models.slice(0, 3).map(({ v, m, plan, pct }) => (
          <button
            key={m.key}
            className={"model " + (selected === m.key ? "on" : "")}
            onClick={() => selectModel(m.key)}
          >
            <i className={"orb " + v} />
            <span className="grow">
              <strong className="ellipsis">
                {m.name.replace(/ · .*/, "")}
              </strong>
              <small className="ellipsis">{plan}</small>
            </span>
            {pct !== null && pct !== undefined && (
              <span
                className={"meter " + (pct < 15 ? "low" : "")}
                title={Math.round(pct) + "% left"}
              >
                <i style={{ width: pct + "%" }} />
              </span>
            )}
          </button>
        ))}
        {models.length < 3 && (
          <button className="moreModels" onClick={choose}>
            <Sparkles />
            <span className="grow">
              {models.length ? "Choose another model" : "Connect a model"}
              <small>Subscriptions, API keys or local</small>
            </span>
            <ArrowUpRight />
          </button>
        )}
      </section>
      <section className="panel" data-glass="36">
        <header>
          <span>Workspace</span>
          <small>
            {memories
              ? memories + (memories === 1 ? " memory" : " memories")
              : ""}
          </small>
        </header>
        <div className="tiles">
          {tools.map(([label, Icon, action, note]) => (
            <button key={label} title={label + " · " + note} onClick={action}>
              <Icon />
              <span>{label}</span>
              {note && <small>{note}</small>}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

function TerminalView({ session, cwd, login, onExit }) {
  const host = useRef();
  useEffect(() => {
    const css = getComputedStyle(document.documentElement);
    const term = new Xterm({
      fontFamily: "Mono, monospace",
      fontSize: 12.5,
      lineHeight: 1.25,
      cursorBlink: true,
      allowTransparency: true,
      scrollback: 5000,
      theme: {
        background: "#00000000",
        foreground: "#e8ebf5",
        cursor: "#91d8ff",
        selectionBackground: "#8fa2ff55",
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host.current);
    let alive = true;
    const resize = () => {
      try {
        fit.fit();
        api("pty.resize", { cols: term.cols, rows: term.rows }).catch(() => {});
      } catch {}
    };
    const off = window.desktop.listen(({ event, data }) => {
      if (event === "pty") term.write(data);
      if (event === "ptyExit") {
        term.write(`\r\n\x1b[2m[process exited ${data}]\x1b[0m\r\n`);
        onExit?.();
      }
    });
    term.onData((data) => api("pty.input", { data }).catch(() => {}));
    api("pty.start", { cwd, login })
      .then(() => alive && requestAnimationFrame(resize))
      .catch((e) => term.write(`\x1b[31m${e.message}\x1b[0m\r\n`));
    const observer = new ResizeObserver(() => requestAnimationFrame(resize));
    observer.observe(host.current);
    term.focus();
    return () => {
      alive = false;
      observer.disconnect();
      off();
      term.dispose();
      api("pty.stop").catch(() => {});
    };
  }, [session]);
  return <div className="xtermHost" ref={host} />;
}

import { createPortal } from "react-dom";

function BrowserView({
  url: request,
  setUrl,
  hidden,
  zoom,
  onCapture,
  toastMsg,
}) {
  const url = request?.href ?? request;
  const slot = useRef();
  const [draft, setDraft] = useState(url || "https://");
  const [where, setWhere] = useState({ loading: false, title: "" });
  const [full, setFull] = useState(false);
  useEffect(() => {
    if (!full) return;
    const key = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setFull(false);
      }
    };
    addEventListener("keydown", key, true);
    return () => removeEventListener("keydown", key, true);
  }, [full]);
  useEffect(() => {
    const off = window.desktop.listen(({ event, data }) => {
      if (event === "browserEscape") return setFull(false);
      if (event !== "location") return;
      setWhere(data);
      setDraft(data.url);
    });
    return () => {
      off();
      api("browser.go", { action: "close" }).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (url && /^(https?|file):\/\//.test(url) && url !== "https://")
      api("browser.go", { url }).catch((e) => toastMsg(e.message));
  }, [request]);
  useEffect(() => {
    if (hidden) {
      api("browser.bounds", { hidden: true }).catch(() => {});
      return;
    }
    let last;
    const place = () => {
      const r = slot.current?.getBoundingClientRect();
      const obscured =
        document.hidden || document.querySelector("dialog[open]");
      const bounds =
        !r || r.width < 20 || r.height < 20 || obscured
          ? "hide"
          : [r.left, r.top, r.width, r.height].join();
      if (last === bounds) return;
      last = bounds;
      if (bounds === "hide")
        return void api("browser.bounds", { hidden: true }).catch(() => {});
      const z = zoom || 1;
      api("browser.bounds", {
        expanded: full,
        x: Math.round(r.left * z),
        y: Math.round(r.top * z),
        width: Math.round(r.width * z),
        height: Math.round(r.height * z),
      }).catch(() => {});
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(slot.current);
    addEventListener("resize", place);
    document.addEventListener("visibilitychange", place);
    const dialogs = new MutationObserver(place);
    dialogs.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ["open"],
    });
    document.addEventListener("close", place, true);
    document.addEventListener("transitionend", place, true);
    return () => {
      observer.disconnect();
      removeEventListener("resize", place);
      document.removeEventListener("visibilitychange", place);
      dialogs.disconnect();
      document.removeEventListener("close", place, true);
      document.removeEventListener("transitionend", place, true);
      api("browser.bounds", { hidden: true }).catch(() => {});
    };
  }, [hidden, zoom, full]);
  const go = (action) =>
    api("browser.go", { action }).catch((e) => toastMsg(e.message));
  const pane = (
    <div className={"browserPane" + (full ? " full" : "")}>
      <form
        className="urlbar"
        onSubmit={(e) => {
          e.preventDefault();
          let next = draft.trim();
          if (!/^(?:https?|file):\/\//i.test(next))
            next =
              (/^(localhost|127\.0\.0\.1)/.test(next)
                ? "http://"
                : "https://") + next;
          setUrl({ href: next });
        }}
      >
        <IconButton label="Back" onClick={() => go("back")}>
          <ArrowLeft />
        </IconButton>
        <IconButton label="Forward" onClick={() => go("forward")}>
          <ArrowRight />
        </IconButton>
        <IconButton label="Reload" onClick={() => go("reload")}>
          {where.loading ? <LoaderCircle className="spin" /> : <RotateCw />}
        </IconButton>
        <input
          className="field"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          spellCheck={false}
        />
        <IconButton
          label="Attach a screenshot to your message"
          onClick={() =>
            api("browser.go", { action: "capture" })
              .then((data) => data && onCapture(data))
              .catch((e) => toastMsg(e.message))
          }
        >
          <Camera />
        </IconButton>
        <IconButton
          label={full ? "Exit full screen (Esc)" : "Full screen"}
          onClick={() => setFull((v) => !v)}
        >
          {full ? <Minimize2 /> : <Maximize2 />}
        </IconButton>
      </form>
      <div className="browserSlot" ref={slot}>
        {!where.title && (
          <p>
            Enter an HTTPS page or localhost address. Agent control is optional
            in Connections.
          </p>
        )}
      </div>
    </div>
  );
  // Escape the dock's backdrop-filter containing block; the native view stays mounted.
  return full ? createPortal(pane, document.body) : pane;
}

export function Dock({
  kind,
  setKind,
  terminal,
  loginTask,
  browserUrl,
  setBrowserUrl,
  cwd,
  hidden,
  zoom,
  onCapture,
  toastMsg,
}) {
  const [height, setHeight] = useState(
    () => Number(localStorage.getItem("pi:dockHeight")) || 300,
  );
  if (!kind && !terminal) return null;
  const drag = (e) => {
    const start = e.clientY,
      base = height;
    const move = (ev) =>
      setHeight(
        Math.max(160, Math.min(innerHeight * 0.75, base + start - ev.clientY)),
      );
    const up = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      setHeight((h) => {
        localStorage.setItem("pi:dockHeight", String(Math.round(h)));
        return h;
      });
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  };
  return (
    <section
      className="dock"
      style={{ height, display: kind ? "flex" : "none" }}
      data-glass="70"
    >
      <div className="grip" onPointerDown={drag} />
      <header>
        {[
          ["terminal", TerminalSquare, "Terminal"],
          ["browser", Globe, "Browser"],
        ].map(([id, Icon, label]) => (
          <button
            key={id}
            className={kind === id ? "active" : ""}
            onClick={() => setKind(id)}
          >
            <Icon />
            {label}
          </button>
        ))}
        <span className="grow" />
        <small className="ellipsis">
          {kind === "terminal" ? terminal?.cwd : cwd}
        </small>
        <IconButton label="Close panel" onClick={() => setKind("")}>
          <X />
        </IconButton>
      </header>
      <div className="dockBody">
        {terminal && (
          <div
            className="shellWrap"
            style={{ display: kind === "terminal" ? "flex" : "none" }}
          >
            <TerminalView
              session={terminal.stamp}
              cwd={terminal.cwd}
              login={loginTask}
            />
          </div>
        )}
        {kind === "browser" && (
          <BrowserView
            url={browserUrl}
            setUrl={setBrowserUrl}
            hidden={hidden}
            zoom={zoom}
            onCapture={onCapture}
            toastMsg={toastMsg}
          />
        )}
      </div>
    </section>
  );
}

export function Activity({ jobs, viewing, open, stop }) {
  if (!jobs.length) return null;
  return (
    <div className="activity">
      <div className="sectionLabel">
        <span className="pulse" /> Running · {jobs.length}
      </div>
      {jobs.map((j) => (
        <div
          key={j.runId}
          className={"job " + (viewing === j.runId ? "selected" : "")}
        >
          <button onClick={() => open(j)}>
            <span className="ellipsis">{j.snapshot.title}</span>
            <small className="ellipsis">{j.status}</small>
          </button>
          <Time start={j.started} />
          <IconButton label="Stop background job" onClick={() => stop(j)}>
            <Square />
          </IconButton>
        </div>
      ))}
    </div>
  );
}

const pct = (v) => Math.max(0, Math.min(100, Number(v) || 0));
export function Usage({ usage, totals, model }) {
  const quota = useQuota(false);
  useEffect(() => {
    readQuota().catch(() => {});
  }, []);
  const used = pct(usage?.percent);
  const claude = quota?.claude?.unifiedWindows;
  return (
    <div className="usage">
      <div className="gauge" style={{ "--p": used }}>
        <div>
          <b>
            {usage?.percent == null
              ? "—"
              : `${usage.estimated ? "~" : ""}${percentLabel(used)}`}
          </b>
          <small>context</small>
        </div>
      </div>
      <div className="grow">
        <div className="stat">
          <span>{usage?.estimated ? "Last request" : "Context"}</span>
          {usage?.tokens != null
            ? `${number(usage.tokens)} / ${number(usage.contextWindow)}`
            : "Not measured yet"}
        </div>
        <div className="stat">
          <span title="Total throughput across requests, including repeated cached tokens, not context size">
            Session incl. cache
          </span>
          {number(totals.tokens)}
        </div>
        <div className="stat">
          <span title="Estimated from available model prices. Not a bill or subscription quota.">
            Session API estimate
          </span>
          {totals.cost ? "$" + totals.cost.toFixed(3) : "—"}
        </div>
      </div>
      {totals.turn.reports > 0 && (
        <div className="cacheStats">
          <header>
            Latest turn{" "}
            <b>
              {totals.turn.cost > 0
                ? `~$${totals.turn.cost.toFixed(3)}`
                : "Unpriced"}
            </b>
          </header>
          <div className="stat">
            <span>New input + writes</span>
            {number(totals.turn.input + totals.turn.write)}
          </div>
          <div className="stat">
            <span>Cache reads</span>
            {number(totals.turn.hit)}
          </div>
          <div className="stat">
            <span>Output</span>
            {number(totals.turn.output)}
          </div>
          <small>API estimate · not subscription usage</small>
        </div>
      )}
      {totals.calls > 0 && (
        <div className="cacheStats">
          <div className="stat">
            <span>Pi inference calls</span>
            {totals.calls}
          </div>
          {totals.reasoning > 0 && (
            <div className="stat">
              <span>Reported reasoning tokens</span>
              {number(totals.reasoning)}
            </div>
          )}
          <div
            className="stat"
            title="Cumulative tool text removed from requests, not billed token savings"
          >
            <span>Characters omitted</span>
            {number(totals.omitted)}
          </div>
          <div
            className="stat"
            title="Estimated loss of at least 20k overlapping input tokens. Excludes first requests, model changes, CLI totals and compaction."
          >
            <span>Possible cache misses</span>
            {totals.activeLosses} active · {totals.idleLosses} idle
          </div>
        </div>
      )}
      <Cache totals={totals} />
      {(claude || quota?.antigravity?.length > 0) && (
        <div className="quotas">
          <div className="sectionLabel">
            <Gauge /> Subscription limits
          </div>
          {claude &&
            Object.entries(claude).map(([name, w]) => (
              <Meter
                key={name}
                label={"Claude · " + name.replace("_", " ")}
                used={pct(w.utilization * 100)}
                note={
                  w.resetsAt
                    ? "resets " +
                      new Date(w.resetsAt * 1000).toLocaleString([], {
                        weekday: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                      })
                    : ""
                }
              />
            ))}
          {quota?.antigravity?.map((q, i) => (
            <Meter
              key={i}
              label={q.group + " · " + q.window.replace(" Limit Remaining", "")}
              used={100 - pct(parseFloat(q.remaining))}
              note={
                q.resets
                  ? "resets " +
                    new Date(q.resets).toLocaleString([], {
                      weekday: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                    })
                  : ""
              }
            />
          ))}
        </div>
      )}
      {model?.cli && (
        <small>
          {model.name} runs through your subscription. Limits are shared with
          that app.
        </small>
      )}
    </div>
  );
}
function Meter({ label, used, note }) {
  return (
    <div className="meter">
      <div className="row">
        <span className="grow ellipsis">{label}</span>
        <b>{Math.round(100 - used)}% left</b>
      </div>
      <div className={"bar " + (used > 85 ? "hot" : "")}>
        <i style={{ width: used + "%" }} />
      </div>
      {note && <small>{note}</small>}
    </div>
  );
}

const services = [
  ["drive", HardDrive, "Drive"],
  ["mail", Mail, "Gmail"],
  ["calendar", CalendarDays, "Calendar"],
  ["youtube", Video, "YouTube"],
];
const cliInfo = [
  [
    "claude",
    "Claude Code",
    "Claude Opus, Sonnet and Haiku on your Claude plan",
  ],
  ["agy", "Antigravity", "Gemini 4 and Claude 5.5 on your Google AI plan"],
  ["gemini", "Gemini CLI", "Only for Google Cloud accounts"],
];
function Lectures({ host, busy, work, attach, close }) {
  const [lectures, setLectures] = useState(null),
    [needle, setNeedle] = useState("");
  return (
    <>
      {host?.sun ? (
        lectures ? (
          <>
            <input
              className="field"
              value={needle}
              onChange={(e) => setNeedle(e.target.value)}
              placeholder={`Find a course or date · ${lectures.length} lectures`}
            />
            <p>
              Attach a cleaned transcript or build a local study brief. Nothing
              is sent until you submit the message.
            </p>
            <div className="options picks tall">
              {lectures
                .filter((l) =>
                  [l.title, l.course, l.time]
                    .join(" ")
                    .toLowerCase()
                    .includes(needle.toLowerCase()),
                )
                .map((l) => (
                  <button
                    key={l.id}
                    title="Attach cleaned transcript"
                    onClick={() =>
                      work("lecture", async () => {
                        const body = await api("host.lecture", { id: l.id });
                        attach({
                          name: l.title + ".md",
                          body,
                          source: "Sunflower",
                        });
                        close();
                      })
                    }
                  >
                    <GraduationCap />
                    <span className="ellipsis">
                      {l.title}
                      <small className="ellipsis">
                        {[l.course, l.time && relative(Date.parse(l.time))]
                          .filter(Boolean)
                          .join(" · ")}
                      </small>
                    </span>
                  </button>
                ))}
            </div>
          </>
        ) : (
          <button
            className="secondary full"
            onClick={() =>
              work("lectures", async () =>
                setLectures(await api("host.lectures")),
              )
            }
          >
            {busy === "lectures" ? (
              <LoaderCircle className="spin" />
            ) : (
              <GraduationCap />
            )}{" "}
            Browse transcripts
          </button>
        )
      ) : (
        <p>No Sunflower transcripts found on this computer.</p>
      )}
    </>
  );
}
function Updates({ host, busy, work }) {
  const [feed, setFeed] = useState(""),
    [patchSrc, setPatchSrc] = useState("");
  const savedFeed = host?.update?.feed || "",
    savedSource = host?.localPatch?.source || "";
  useEffect(() => setFeed(savedFeed), [savedFeed]);
  useEffect(() => setPatchSrc(savedSource), [savedSource]);
  return (
    <>
      <div className="sectionLabel">
        <Download /> Signed updates
      </div>
      <p>{host?.update?.status || "…"}</p>
      <div className="row">
        <input
          className="field"
          placeholder="HTTPS release folder (optional)"
          value={feed}
          onChange={(e) => setFeed(e.target.value)}
        />
        <button
          className="secondary"
          onClick={() =>
            work("update", () =>
              api("update.configure", {
                feed,
                auto: host?.update?.auto !== false,
              }),
            )
          }
        >
          Save
        </button>
        <button
          className="secondary"
          onClick={() => work("update", () => api("update.check"))}
        >
          {busy === "update" ? (
            <LoaderCircle className="spin" />
          ) : (
            <RefreshCw />
          )}{" "}
          Check
        </button>
      </div>
      <div className="stat">
        <span>Automatic updates</span>
        <Toggle
          label="Automatic updates"
          value={host?.update?.auto !== false}
          onChange={(auto) =>
            work("update", () => api("update.configure", { feed, auto }))
          }
        />
      </div>
      <small>
        Only releases signed by the embedded public key are accepted. Windows
        applies verified updates on exit. With no URL, the app checks{" "}
        {host?.update?.local || "the local update folder"}.
      </small>
      {host?.update?.ready && (
        <button className="secondary full" onClick={() => api("update.reveal")}>
          Show verified installer
        </button>
      )}
      <div className="sectionLabel">
        <RefreshCw /> Local runtime update
      </div>
      <p>{host?.localPatch?.status || "…"}</p>
      <div className="row">
        <input
          className="field"
          placeholder={
            host?.localPatch?.detected ||
            "Local pi-desktop folder (auto-detected from WSL)"
          }
          value={patchSrc}
          onChange={(e) => setPatchSrc(e.target.value)}
        />
        <button
          className="secondary"
          onClick={() =>
            work("patch", () =>
              api("localPatch.configure", { source: patchSrc }),
            )
          }
        >
          Save
        </button>
        <button
          className="secondary"
          onClick={() => work("patch", () => api("localPatch.check"))}
        >
          {busy === "patch" ? <LoaderCircle className="spin" /> : <RefreshCw />}{" "}
          Check
        </button>
      </div>
      {host?.localPatch?.sample?.length > 0 && (
        <small>
          Changed: {host.localPatch.sample.join(", ")}
          {host.localPatch.count > host.localPatch.sample.length
            ? ` (+${host.localPatch.count - host.localPatch.sample.length} more)`
            : ""}
        </small>
      )}
      <button
        className="secondary full"
        disabled={!host?.localPatch?.ready || busy === "patch"}
        onClick={() => work("patch", () => api("localPatchApply"))}
      >
        <RefreshCw /> Apply local runtime update &amp; restart
        {host?.localPatch?.count
          ? ` (${host.localPatch.count} file${host.localPatch.count === 1 ? "" : "s"})`
          : ""}
      </button>
      <small>
        Copies build/ and desktop/ into the installed Windows runtime with a
        timestamped backup. Does not change the version number or replace signed
        0.2.x releases.
      </small>
    </>
  );
}
export function Connections({
  info,
  close,
  openTerminal,
  attach,
  access,
  setAccess,
  prefs,
  change,
  chooseFolder,
  refreshModels,
  toastMsg,
}) {
  const [host, setHost] = useState(null),
    [windows, setWindows] = useState(null),
    [wanted, setWanted] = useState(["drive"]),
    [busy, setBusy] = useState(""),
    [error, setError] = useState("");
  const load = () =>
    api("host.info")
      .then((h) => {
        setHost(h);
      })
      .catch((e) => toastMsg(e.message));
  useEffect(() => {
    load();
    const off = window.desktop.listen(({ event, data }) => {
      if (event === "update") setHost((h) => h && { ...h, update: data });
      if (event === "localPatch")
        setHost((h) => h && { ...h, localPatch: data });
    });
    return off;
  }, []);
  async function work(label, fn) {
    setBusy(label);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(
        e.message.replace(/^Error invoking remote method .*?: Error: /, ""),
      );
    } finally {
      setBusy("");
    }
  }
  return (
    <Dialog
      title="Connections"
      close={() => {
        if (busy === "google") api("google.cancel");
        close();
      }}
      wide
    >
      <div className="settingsScroll connections">
        <div className="sectionLabel">
          <Sparkles /> Subscription models
        </div>
        <p>
          Choose these in the model menu. Each keeps its own session, and any
          model can continue the thread.
        </p>
        {cliInfo.map(([key, name, sub]) => (
          <div className="agent" key={key}>
            <div className={"vendor " + key}>
              {key === "claude" ? "✳" : "✦"}
            </div>
            <div className="grow">
              <strong>{name}</strong>
              <small>{info.agents[key] ? sub : "CLI not found"}</small>
            </div>
            {info.agents[key] && (
              <button
                className="secondary"
                onClick={() => {
                  close();
                  openTerminal(key);
                }}
              >
                <LogIn /> Sign in
              </button>
            )}
          </div>
        ))}
        <button
          className="secondary full"
          onClick={() => work("models", refreshModels)}
        >
          {busy === "models" ? (
            <LoaderCircle className="spin" />
          ) : (
            <RefreshCw />
          )}{" "}
          Refresh model list
        </button>
        <div className="sectionLabel">
          <ShieldCheck /> What the agent can use
        </div>
        <div className="stat">
          <span title="Terse answers, compact worker reports and tighter tool excerpts when history compression is enabled">
            Token economy
          </span>
          <Toggle
            label="Token economy"
            value={prefs.lean !== false}
            onChange={(lean) => change({ lean })}
          />
        </div>
        <div className="stat">
          <span title="Pause background animations, quota polling, timers and idle local models when inactive">
            Auto-hibernate
          </span>
          <Toggle
            label="Auto-hibernate"
            value={prefs.hibernate !== false}
            onChange={(hibernate) => change({ hibernate })}
          />
        </div>
        <div className="stat">
          <span title="Shorten large historical tool results in Plan and Code. Original text stays in the session.">
            Compact tool history · Pi models
          </span>
          <Toggle
            label="Compact tool history"
            value={prefs.optimize !== false}
            onChange={(optimize) => change({ optimize })}
          />
        </div>
        <div className="stat">
          <span>Web search and page reading</span>
          <Toggle
            label="Web access"
            value={prefs.web !== false}
            onChange={(web) => change({ web })}
          />
        </div>
        <div className="stat">
          <span>Control the embedded browser panel</span>
          <Toggle
            label="Browser control"
            value={!!access.browser}
            onChange={(browser) => setAccess({ ...access, browser })}
          />
        </div>
        <div className="stat">
          <span>See one shared window{host?.shared ? " · sharing" : ""}</span>
          <button
            className="secondary"
            onClick={() =>
              work("windows", async () => setWindows(await api("host.windows")))
            }
          >
            <AppWindow /> {host?.shared ? "Change" : "Choose"}
          </button>
        </div>
        {windows && (
          <div className="options picks">
            <button
              onClick={async () => {
                await api("host.share", { id: null });
                setAccess({ ...access, window: false });
                setWindows(null);
                load();
              }}
            >
              <X /> Stop sharing
            </button>
            {windows.map((w) => (
              <button
                key={w.id}
                onClick={async () => {
                  await api("host.share", { id: w.id });
                  setAccess({ ...access, window: true });
                  setWindows(null);
                  load();
                }}
              >
                <AppWindow />
                <span className="ellipsis">{w.name}</span>
              </button>
            ))}
          </div>
        )}
        <div className="stat">
          <span>
            Google{" "}
            {host?.google?.length
              ? "· " + host.google.join(", ")
              : "· read-only"}
          </span>
          {host?.google?.length ? (
            <div className="row">
              <Toggle
                label="Let the agent use Google"
                value={!!access.google}
                onChange={(google) => setAccess({ ...access, google })}
              />
              <button
                className="secondary"
                onClick={() =>
                  work("google", async () => {
                    await api("google.disconnect");
                    setAccess({ ...access, google: false });
                    await load();
                  })
                }
              >
                Disconnect
              </button>
            </div>
          ) : null}
        </div>
        {!host?.google?.length && (
          <>
            <div className="row wrap">
              {services.map(([id, Icon, label]) => (
                <button
                  key={id}
                  className={
                    "secondary " + (wanted.includes(id) ? "active" : "")
                  }
                  onClick={() =>
                    setWanted(
                      wanted.includes(id)
                        ? wanted.filter((s) => s !== id)
                        : [...wanted, id],
                    )
                  }
                >
                  <Icon /> {label}
                </button>
              ))}
              <button
                className="primary"
                disabled={!wanted.length || busy === "google"}
                onClick={() =>
                  work("google", async () => {
                    const ok = await api("google.login", { services: wanted });
                    if (ok?.length) setAccess({ ...access, google: true });
                    await load();
                  })
                }
              >
                {busy === "google" ? <LoaderCircle className="spin" /> : null}{" "}
                Connect
              </button>
            </div>
            <small>
              Uses your own Google Cloud “Desktop app” OAuth client JSON. Tokens
              stay in the OS vault.
            </small>
          </>
        )}
        <SourceBrowser
          services={host?.google || []}
          attach={attach}
          close={close}
        />
        <div className="sectionLabel">
          <GraduationCap /> Sunflower lectures
        </div>
        <Lectures {...{ host, busy, work, attach, close }} />
        {host && Object.keys(host.apps).length > 0 && (
          <>
            <div className="sectionLabel">
              <AppWindow /> Desktop apps
            </div>
            {[
              ...new Set([
                "Engineering",
                "Electronics & PCB",
                "3D & CAD",
                "Drones & printing",
                "Code",
                "Documents",
                "Media",
                "Utilities",
                ...Object.values(host.apps).map((g) =>
                  typeof g === "string" ? g : "Apps",
                ),
              ]),
            ]
              .map((group) => [
                group,
                Object.entries(host.apps)
                  .filter(
                    ([, g]) => (typeof g === "string" ? g : "Apps") === group,
                  )
                  .map(([n]) => n),
              ])
              .filter(([, names]) => names.length)
              .map(([group, names]) => (
                <div key={group} className="appGroup">
                  <small>{group}</small>
                  <div className="chips">
                    {names.map((name) => (
                      <button
                        key={name}
                        className="secondary"
                        onClick={() =>
                          work(name, () => api("host.launch", { name }))
                        }
                      >
                        <Play /> {name}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
          </>
        )}
        {host && Object.keys(host.projects).length > 0 && (
          <>
            <div className="sectionLabel">
              <FolderOpen /> Projects
            </div>
            <div className="chips">
              {Object.entries(host.projects).map(([name, path]) => (
                <button
                  key={name}
                  className="secondary"
                  title={path}
                  onClick={() => {
                    close();
                    chooseFolder(path);
                  }}
                >
                  <FolderOpen /> {name}
                </button>
              ))}
            </div>
          </>
        )}
        {info.lab && Object.keys(info.lab).length > 0 && (
          <>
            <div className="sectionLabel">
              <FlaskConical /> Lab tools the agent can run
            </div>
            <div className="chips quiet">
              {Object.keys(info.lab).map((name) => (
                <span key={name}>{name}</span>
              ))}
            </div>
          </>
        )}
        <Updates {...{ host, busy, work }} />
      </div>
      <footer className="modalFoot">
        {error ? (
          <small className="error">{error}</small>
        ) : (
          <small>Changes apply to your next message.</small>
        )}
        <button
          className="primary"
          onClick={() => {
            if (busy === "google") api("google.cancel");
            close();
          }}
        >
          Done
        </button>
      </footer>
    </Dialog>
  );
}
