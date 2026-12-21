// Sidebar sections by calendar day, newest first. Empty sections are left out.
export function dayGroups(items, now = Date.now()) {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const back = (n) => {
    const d = new Date(midnight);
    d.setDate(d.getDate() - n);
    return d.getTime();
  };
  const edges = [
    ["Today", back(0)],
    ["Yesterday", back(1)],
    ["This week", back(6)],
    ["This month", back(29)],
    ["Older", -Infinity],
  ];
  const groups = edges.map(([name]) => ({ name, items: [] }));
  for (const item of items)
    groups[
      edges.findIndex(([, from]) => (item.modified || 0) >= from)
    ].items.push(item);
  return groups.filter((g) => g.items.length);
}
// Splits a sent message into what was typed and the files that were pasted in with it.
export function splitAttachments(text = "") {
  const files = [];
  const body = text.replace(
    /(?:^|\n\n)--- Attached file: ([^\n]+) ---\n([\s\S]*?)\n--- End attachment ---/g,
    (_, name, content) => {
      files.push({ name, content });
      return "";
    },
  );
  return { body: files.length ? body.trim() : text, files };
}
// Palette order: titles that start with the query, titles that contain it, other visible text,
// then history matches. History results arrive late, so they must never displace a title.
export function rankChoices(items, query, matches = []) {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  const found = new Set(matches);
  const rank = (item) => {
    const label = item.label.toLowerCase();
    if (label.startsWith(q)) return 0;
    if (label.includes(q)) return 1;
    if (`${item.sub || ""} ${item.keywords || ""}`.toLowerCase().includes(q))
      return 2;
    return found.has(item.id) ? 3 : -1;
  };
  return items
    .map((item) => ({ item, rank: rank(item) }))
    .filter((row) => row.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map((row) => row.item);
}
