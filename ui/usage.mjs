import { cacheGap } from "../scripts/cache-gap.mjs";

export function percentLabel(value) {
  if (value == null || !Number.isFinite(value)) return "—";
  if (value > 0 && value < 0.05) return "<0.1%";
  return `${Number(value.toFixed(1))}%`;
}

function bucket() {
  return { input: 0, write: 0, hit: 0, output: 0, cost: 0, reports: 0 };
}

export function usageTotals(rows) {
  const totals = {
    ...bucket(),
    tokens: 0,
    calls: 0,
    omitted: 0,
    reasoning: 0,
    turn: bucket(),
    activeLosses: 0,
    idleLosses: 0,
    compacted: 0,
  };
  let previous,
    compacted = false;
  for (const row of rows) {
    if (row.role === "user") totals.turn = bucket();
    if (row.role === "summary") compacted = true;
    totals.tokens += row.tokens || 0;
    if (row.inference) {
      totals.calls++;
      totals.omitted += row.inference.omitted || 0;
      totals.reasoning += row.inference.reasoning || 0;
    }
    const m = row.meter;
    totals.cost += row.cost || 0;
    totals.turn.cost += row.cost || 0;
    if (!m) continue;
    for (const target of [totals, totals.turn]) {
      target.reports++;
      target.input += m.input || 0;
      target.write += m.cacheWrite || 0;
      target.hit += m.cacheRead || 0;
      target.output += m.output || 0;
    }
    const size = (m.input || 0) + (m.cacheRead || 0) + (m.cacheWrite || 0);
    if (!size) continue;
    const key = `${row.provider}/${row.model}`;
    const time = row.timestamp;
    const reason = cacheGap(previous, { ...m, key, time, compacted });
    if (reason === "active") totals.activeLosses++;
    if (reason === "idle") totals.idleLosses++;
    if (reason === "compaction") totals.compacted++;
    previous = { key, time, size, context: m.context };
    compacted = false;
  }
  return totals;
}
