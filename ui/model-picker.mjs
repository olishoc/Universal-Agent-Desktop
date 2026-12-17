// Keep exact provider keys for stored sessions, presets and in-flight jobs.
const order = ["low", "medium", "high", "xhigh", "max"];
export function withEfforts(models) {
  const groups = new Map();
  for (const m of models) {
    if (m.provider !== "antigravity") continue;
    const match = m.id.match(/^(.+)-(low|medium|high|xhigh|max)$/);
    if (!match) continue;
    const family = `${m.provider}/${match[1]}`;
    if (!groups.has(family)) groups.set(family, {});
    groups.get(family)[match[2]] = m.key;
  }
  return models.map((m) => {
    const family = m.key.replace(/-(low|medium|high|xhigh|max)$/, "");
    const variants = groups.get(family);
    if (
      !variants ||
      Object.keys(variants).length < 2 ||
      !Object.values(variants).includes(m.key)
    )
      return m;
    return {
      ...m,
      family,
      variants,
      reasoning: true,
      levels: order.filter((l) => variants[l]),
      name: (m.name || m.id)
        .split(" · ")[0]
        .replace(
          /(?:\s*\((?:low|medium|high|xhigh|max)\)|-(?:low|medium|high|xhigh|max))$/i,
          "",
        ),
    };
  });
}

export function noteUse(stats, key) {
  return {
    recent: [key, ...stats.recent.filter((k) => k !== key)].slice(0, 5),
    counts: { ...stats.counts, [key]: (stats.counts[key] || 0) + 1 },
  };
}

export function rankedModels(models, selected, stats) {
  const unique = new Map();
  for (const m of models) {
    const id = m.family || m.key;
    if (!unique.has(id) || m.key === selected) unique.set(id, m);
  }
  const current = models.find((m) => m.key === selected);
  const recent = [...new Set([...stats.recent, current?.family || selected])];
  return [...unique]
    .map(([id, m]) => {
      const index = recent.indexOf(id),
        count = stats.counts[id] || 0;
      return {
        m,
        index,
        count,
        section: index >= 0 ? "Recent" : count ? "Most used" : "All models",
      };
    })
    .sort(
      (a, b) =>
        (a.index < 0 ? Infinity : a.index) -
          (b.index < 0 ? Infinity : b.index) || b.count - a.count,
    );
}

export function routeEffort(opts, models) {
  const m = models.find((m) => m.key === opts.model);
  const model = m?.variants?.[opts.level];
  return model ? { ...opts, model } : opts;
}
