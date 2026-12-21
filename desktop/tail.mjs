// Where to start showing a transcript: at a user message when one is near the limit. One endless
// turn (a supergoal round can hold tens of thousands of rows) must never defeat the limit.
export function tailStart(rows, limit) {
  if (!(limit > 0) || rows.length <= limit) return 0;
  const wanted = rows.length - limit,
    floor = Math.max(0, rows.length - limit * 2);
  for (let i = wanted; i >= floor; i--) if (rows[i].role === "user") return i;
  let start = wanted;
  while (start < rows.length - 1 && rows[start].role === "toolResult") start++;
  return start;
}
