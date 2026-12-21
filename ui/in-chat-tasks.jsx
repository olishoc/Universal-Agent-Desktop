import { useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Circle,
  AlertTriangle,
  LoaderCircle,
  ListChecks,
  ExternalLink,
} from "lucide-react";
import { keyFor, readBoard, change, edit } from "./tasks.mjs";

const STATUS_MAP = {
  " ": "open",
  ">": "active",
  "!": "blocked",
  x: "done",
  X: "done",
};

// Parse the latest assistant reply's Markdown checklist (- [ ] / [>] / [!] / [x]).
export function parseReplyChecklist(rows = []) {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r.role !== "assistant" || !r.body) continue;
    const items = [];
    let fence = false;
    for (const line of r.body.split("\n")) {
      if (/^\s*(```|~~~)/.test(line)) {
        fence = !fence;
        continue;
      }
      if (fence) continue;
      const m = line.match(/^(\s*)[-*]\s+\[([ >xX!])\]\s+(.+)$/);
      if (!m) continue;
      items.push({
        id: `md-${i}-${items.length}`,
        depth: Math.min(3, Math.floor(m[1].length / 2)),
        state: STATUS_MAP[m[2]] || "open",
        title: m[3].trim(),
        fromReply: true,
      });
    }
    if (items.length) return items;
  }
  return [];
}

function StateIcon({ state }) {
  if (state === "done") return <Check size={12} className="tDone" />;
  if (state === "active")
    return <LoaderCircle size={12} className="tActive spin" />;
  if (state === "blocked")
    return <AlertTriangle size={12} className="tBlocked" />;
  return <Circle size={11} className="tOpen" />;
}

export function InlineTaskBar({
  backend,
  cwd,
  rows = [],
  busy = false,
  onOpenBoard,
}) {
  const boardKey = keyFor(backend, cwd);
  const [board, setBoard] = useState(() => {
    try {
      return readBoard(boardKey);
    } catch {
      return { items: [], enabled: false };
    }
  });
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const refresh = () => {
      try {
        setBoard(readBoard(boardKey));
      } catch {}
    };
    window.addEventListener("uad-board", refresh);
    window.addEventListener("storage", refresh);
    refresh();
    return () => {
      window.removeEventListener("uad-board", refresh);
      window.removeEventListener("storage", refresh);
    };
  }, [boardKey]);

  const replyItems = useMemo(() => parseReplyChecklist(rows), [rows]);
  const useBoard = board?.enabled && board.items.length > 0;
  const items = useBoard ? board.items : replyItems;
  if (!items.length) return null;

  const doneCount = items.filter((t) => t.state === "done").length;
  const blockedCount = items.filter((t) => t.state === "blocked").length;
  const activeItem =
    items.find((t) => t.state === "active") ||
    items.find((t) => t.state === "blocked") ||
    items.find((t) => t.state !== "done") ||
    items[items.length - 1];
  const pct = Math.round((doneCount / Math.max(1, items.length)) * 100);
  const allDone = doneCount === items.length;

  const cycle = (item) => {
    if (!useBoard || item.fromReply) return;
    const next =
      item.state === "done"
        ? "open"
        : item.state === "open"
          ? "active"
          : "done";
    try {
      change(boardKey, (b) => ({ ...b, items: edit(b.items, item.id, next) }));
    } catch {}
  };

  return (
    <div
      className={`inlineTasks${open ? " open" : ""}${allDone ? " allDone" : ""}`}
      role="region"
      aria-label="Task checklist"
    >
      <button
        type="button"
        className="inlineTasksHead"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="inlineTasksGlyph" aria-hidden="true">
          {allDone ? (
            <Check size={13} className="tDone" />
          ) : busy && activeItem?.state === "active" ? (
            <LoaderCircle size={13} className="tActive spin" />
          ) : (
            <ListChecks size={13} />
          )}
        </span>
        <span className="inlineTasksTitle ellipsis">
          {allDone ? "All tasks completed" : activeItem?.title || "Tasks"}
        </span>
        <span className="inlineTasksMeta">
          <span className="inlineTasksBar" aria-hidden="true">
            <i style={{ width: `${pct}%` }} />
          </span>
          <b>
            {doneCount}/{items.length}
          </b>
          {blockedCount > 0 && (
            <em className="tBlocked">{blockedCount} blocked</em>
          )}
        </span>
        {open ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
      </button>
      {open && (
        <div className="inlineTasksBody">
          <ul>
            {items.slice(0, 24).map((t) => (
              <li
                key={t.id}
                className={`itRow ${t.state}`}
                style={{
                  paddingLeft: `${Math.min(3, t.depth || 0) * 14 + 8}px`,
                }}
              >
                {useBoard && !t.fromReply ? (
                  <button
                    type="button"
                    className="itToggle"
                    title={`Mark ${t.title} as ${t.state === "done" ? "to do" : "next state"}`}
                    onClick={() => cycle(t)}
                  >
                    <StateIcon state={t.state} />
                  </button>
                ) : (
                  <span className="itToggle" aria-hidden="true">
                    <StateIcon state={t.state} />
                  </span>
                )}
                <span className="itText">{t.title}</span>
                {t.state === "blocked" && (
                  <small className="tBlocked">blocked</small>
                )}
                {t.state === "active" && (
                  <small className="tActive">active</small>
                )}
              </li>
            ))}
          </ul>
          {onOpenBoard && (
            <div className="inlineTasksFoot">
              <small>
                {useBoard ? "Synced with project board" : "From latest reply"}
              </small>
              <button type="button" className="linkBtn" onClick={onOpenBoard}>
                Open board <ExternalLink size={11} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
