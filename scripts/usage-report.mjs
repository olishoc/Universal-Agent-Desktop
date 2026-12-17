// Usage report from real Pi session files. Read-only; nothing leaves the machine.
// node scripts/usage-report.mjs [--days 7] [--model astra] [--dir ~/.pi/agent/sessions]
// "weighted" approximates plan usage: fresh input + 10% of cached input + output (provider weights vary).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { cacheGap } from "./cache-gap.mjs";
const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const dir = arg("--dir", join(homedir(), ".pi/agent/sessions")),
  days = +arg("--days", 7),
  filter = arg("--model", "");
const since = Date.now() - days * 864e5,
  rows = new Map();
for (const sub of readdirSync(dir))
  for (const f of readdirSync(join(dir, sub)).filter((f) =>
    f.endsWith(".jsonl"),
  )) {
    const file = join(dir, sub, f);
    if (statSync(file).mtimeMs < since) continue;
    let previous,
      compacted = false;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (entry.type === "compaction") compacted = true;
      const m = entry.message;
      if (m?.role !== "assistant" || !m.usage || (m.timestamp || 0) < since)
        continue;
      const model = `${m.provider}/${m.model}`;
      const u = m.usage,
        r = rows.get(model) || {
          calls: 0,
          fresh: 0,
          cached: 0,
          write: 0,
          output: 0,
          reasoning: 0,
          active: 0,
          idle: 0,
          cold: 0,
          aggregate: 0,
          growth: 0,
          small: 0,
          compaction: 0,
          maxCtx: 0,
        };
      const fresh = u.input || 0,
        cached = u.cacheRead || 0,
        ctx = u.context || fresh + cached + (u.cacheWrite || 0);
      r.calls++;
      r.fresh += fresh;
      r.cached += cached;
      r.write += u.cacheWrite || 0;
      r.output += u.output || 0;
      r.reasoning += u.reasoning || 0;
      r.maxCtx = Math.max(r.maxCtx, ctx);
      r.ctx = (r.ctx || 0) + ctx;
      if (!ctx) continue;
      r[
        cacheGap(previous, { ...u, key: model, time: m.timestamp, compacted })
      ]++;
      previous = {
        key: model,
        time: m.timestamp,
        size: ctx,
        context: u.context,
      };
      compacted = false;
      if (filter && !model.includes(filter)) continue;
      rows.set(model, r);
    }
  }
const k = (n) =>
  n >= 1e6
    ? (n / 1e6).toFixed(2) + "M"
    : n >= 1e3
      ? Math.round(n / 1e3) + "k"
      : String(n);
const out = [...rows]
  .sort((a, b) => b[1].calls - a[1].calls)
  .map(([model, r]) => ({
    model,
    calls: r.calls,
    avgContext: k(Math.round(r.ctx / r.calls)),
    maxContext: k(r.maxCtx),
    fresh: k(r.fresh),
    cached: k(r.cached),
    hit: Math.round((100 * r.cached) / Math.max(1, r.fresh + r.cached)) + "%",
    output: k(r.output),
    suspectedActive: r.active,
    after5m: r.idle,
    postCompact: r.compaction,
    largeGrowth: r.growth,
    cold: r.cold,
    excludedAggregate: r.aggregate,
    weighted: k(Math.round(r.fresh + 0.1 * r.cached + r.output)),
  }));
console.table(out);
