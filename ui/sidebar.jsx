import { memo, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Folder,
  Pin,
  RefreshCw,
} from "lucide-react";
import { IconButton, relative } from "./components";
import { dayGroups } from "./session-groups.mjs";

const PAGE = 40;

const Row = memo(function Row({ item, selected, state, on }) {
  return (
    <div className={"session " + (selected ? "selected" : "")}>
      <button
        onClick={() => on.open(item)}
        onPointerEnter={() => on.prefetch(item)}
        onPointerLeave={on.leave}
        title={item.title + "\n" + item.cwd}
      >
        {state && (
          <span className="sessionDot" data-state={state} aria-hidden="true" />
        )}
        <span className="ellipsis">{item.title}</span>
        {item.stalled && !item.stalled.byUser && state !== "running" ? (
          <small
            className="stall"
            title={item.stalled.error || "No reply to the last message yet"}
          >
            {item.stalled.error ? "failed" : "waiting"}
          </small>
        ) : (
          <small>{relative(item.modified)}</small>
        )}
      </button>
      <IconButton
        disabled={state === "running"}
        label={"Options for " + item.title}
        onClick={() => on.options(item)}
      >
        <Ellipsis />
      </IconButton>
    </div>
  );
});

// Kept apart from the composer: typing and streaming must not touch hundreds of rows.
export const SessionList = memo(function SessionList({
  history,
  archived,
  pins,
  showArchived,
  filter,
  cwd,
  currentId,
  running,
  cooling,
  day,
  on,
}) {
  const [shown, setShown] = useState(PAGE);
  const [tests, setTests] = useState(false);
  const { pinned, recent, testing } = useMemo(() => {
    const away = new Set(archived),
      pin = new Set(pins);
    const all = history.filter(
      (i) => away.has(i.id) === showArchived && (!filter || i.cwd === cwd),
    );
    const main = all.filter((i) => !i.folder);
    return {
      pinned: main.filter((i) => pin.has(i.id)),
      recent: main.filter((i) => !pin.has(i.id)),
      testing: all.filter((i) => i.folder),
    };
  }, [history, archived, pins, showArchived, filter, cwd]);
  const groups = useMemo(
    () => dayGroups(recent.slice(0, shown)),
    [recent, shown, day],
  );
  const live = new Set(running ? running.split("|") : []);
  const row = (item) => (
    <Row
      key={item.id}
      item={item}
      on={on}
      selected={currentId === item.id}
      state={live.has(item.id) ? "running" : cooling[item.id] ? "cooling" : ""}
    />
  );
  const tools = (
    <>
      <div className="grow" />
      <IconButton
        label={filter ? "Show all folders" : "Filter to this folder"}
        onClick={on.filter}
      >
        <Folder className={filter ? "accent" : ""} />
      </IconButton>
      <IconButton label="Refresh sessions" onClick={on.reload}>
        <RefreshCw />
      </IconButton>
    </>
  );
  return (
    <>
      {pinned.length > 0 && (
        <>
          <div className="sectionLabel">
            <Pin />
            Pinned
          </div>
          {pinned.map(row)}
        </>
      )}
      {!groups.length && (
        <div className="sectionLabel">
          {showArchived
            ? "Archived"
            : filter
              ? "This folder"
              : "Recent sessions"}
          {tools}
        </div>
      )}
      {groups.map((g, i) => (
        <section key={g.name} aria-label={g.name}>
          <div className="sectionLabel">
            {showArchived && i === 0 ? "Archived · " : ""}
            {g.name}
            {i === 0 && tools}
          </div>
          {g.items.map(row)}
        </section>
      ))}
      {recent.length > shown && (
        <button
          type="button"
          className="moreSessions"
          onClick={() => setShown((n) => n + 80)}
        >
          Show older · {recent.length - shown}
        </button>
      )}
      {testing.length > 0 && (
        <>
          <button
            type="button"
            className="testFolderToggle"
            aria-expanded={tests}
            onClick={() => setTests((v) => !v)}
          >
            {tests ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <Folder size={12} />
            <span>Test sessions · {testing.length}</span>
          </button>
          {tests && testing.slice(0, 200).map(row)}
        </>
      )}
      {!pinned.length && !recent.length && !testing.length && (
        <div className="noSessions">
          {showArchived
            ? "Your archive is empty."
            : "Your conversations will appear here."}
        </div>
      )}
    </>
  );
});
