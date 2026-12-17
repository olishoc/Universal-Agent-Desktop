export function contextUsage(session, model, live) {
  const window = model?.window;
  const measured = session.usage;
  if (
    !live &&
    window &&
    measured?.tokens > 0 &&
    measured.tokens <= window &&
    measured.contextWindow === window &&
    session.model === model?.key
  )
    return measured;
  if (!window) return null;
  // The most recent assistant request, not the cumulative session total.
  const last = session.rows.findLast((r) => r.role === "summary" || r.meter);
  const m = last?.meter;
  if (!m || (m.cli && !m.context)) return null;
  // CLI rows carry the last call's context; their summed meter counts the cache once per internal call.
  const tokens =
    m.context ||
    (m.input || 0) + (m.output || 0) + (m.cacheRead || 0) + (m.cacheWrite || 0);
  if (tokens > window) return null;
  return tokens
    ? {
        tokens,
        contextWindow: window,
        percent: Math.min(100, (tokens * 100) / window),
        estimated: true,
      }
    : null;
}

export function turns(rows, busy) {
  const byRow = new Map();
  let turn;
  for (const row of rows) {
    if (!turn || row.role === "user")
      turn = {
        start: row.role === "user" ? row.timestamp : null,
        calls: [],
        results: new Map(),
      };
    byRow.set(row, turn);
    if (row.role === "assistant") {
      turn.end = row;
      turn.calls.push(...(row.calls || []));
    }
    if (row.call) turn.results.set(row.call, row);
  }
  if (busy && turn) turn.running = true;
  return byRow;
}

export function elapsed(turn) {
  const ms = turn.end?.finished - turn.start;
  if (!turn.start || !(ms >= 0)) return "";
  const s = Math.round(ms / 1000);
  return s < 60 ? (s ? `${s}s` : "<1s") : `${Math.floor(s / 60)}m ${s % 60}s`;
}

export function artifacts(rows) {
  const files = new Map();
  const add = (path, kind) => {
    if (
      typeof path !== "string" ||
      !path ||
      (/^(?:[a-z]+:|\/\/)/i.test(path) && !/^[a-z]:[\\/]/i.test(path))
    )
      return;
    const key = path.replaceAll("\\", "/").replace(/^\.\//, "");
    if (kind === "Linked" && files.has(key)) return;
    files.delete(key);
    files.set(key, { path, kind });
  };
  const calls = new Map();
  for (const row of rows) {
    if (row.role === "user") calls.clear();
    if (row.role === "assistant") {
      for (const c of row.calls || [])
        if (
          /^(write|edit|multiedit|write_to_file|replace_file_content|create_file)$/i.test(
            c.name,
          )
        )
          calls.set(c.id, c);
      for (const [, raw] of (row.body || "").matchAll(/\]\(([^)\n]+)\)/g)) {
        try {
          add(decodeURI(raw), "Linked");
        } catch {}
      }
    }
    const call = calls.get(row.call);
    if (call && !row.failed) {
      try {
        const a = JSON.parse(call.args);
        add(
          call.path || a.path || a.file_path || a.AbsolutePath || a.TargetFile,
          /edit|replace/i.test(call.name) ? "Edited" : "Written",
        );
      } catch {
        add(call.path, "Written");
      }
    }
  }
  return [...files.values()].reverse();
}
