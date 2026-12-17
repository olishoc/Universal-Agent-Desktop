// Estimate overlap lost between adjacent SDK requests. Never infer prefix
// reuse from CLI turns: their usage can sum multiple internal requests.
export function cacheGap(previous, current) {
  const { input = 0, cacheRead = 0, cacheWrite = 0 } = current;
  if (current.context || previous?.context) return "aggregate";
  if (input + cacheWrite < 20000) return "small";
  if (!previous || previous.key !== current.key) return "cold";
  const lost = Math.min(input + cacheWrite, previous.size - cacheRead);
  if (lost < 20000) return "growth";
  if (current.compacted) return "compaction";
  return current.time - previous.time > 300000 ? "idle" : "active";
}
