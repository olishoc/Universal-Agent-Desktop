// Resolve per request using multi-signal complexity scoring, without asking a second model.
export function effortFor(
  model,
  choice,
  task = "",
  rows = [],
  attachments = 0,
) {
  const levels = model?.levels || [];
  if (!model?.reasoning || !levels.length) return "off";
  const pick = (...options) =>
    options.find((v) => levels.includes(v)) || levels[0];
  if (choice !== "auto")
    return pick(
      choice,
      ...(model.variants ? [model.id.split("-").at(-1)] : []),
      "medium",
      "low",
    );
  const trimmed = String(task || "").trim();
  if (
    /^(hi|hello|bonjour|salut|thanks|merci|ok|okay|yes|no|test)[.!?\s]*$/i.test(
      trimmed,
    )
  )
    return pick("off", "minimal", "low");
  const recent = rows.slice(rows.findLastIndex((r) => r.role === "user"));
  const failures = recent.filter((r) => r.error || r.failed).length;
  const hard =
    /\b(architect\w*|concurrency|deadlock|race condition|migration|security audit|root cause|intermittent|régression|architecture|preuve|proof|derive|nonlinear|eigen\w*|compaction|optimis\w*.*context|stress.?test)\b/i;
  const medium =
    /\b(debug|implement|refactor|design|build|develop|analyse|analyze|conçois|implémente|développe|benchmark|compare|diagnos\w*|optimi[sz]\w*|integrat\w*|fix\b.*bug)\b/i;
  let score = 0;
  if (failures >= 2) score += 2;
  else if (failures === 1) score += 1;
  if (hard.test(trimmed)) score += 2;
  else if (medium.test(trimmed)) score += 1;
  if (attachments > 0) score += 1;
  if (trimmed.length > 320 || /```/.test(trimmed)) score += 1;
  if ((trimmed.match(/(?:^|\n)\s*(?:\d+[.)]|[-*•])\s+/g) || []).length >= 3)
    score += 1;
  if (score >= 2) return pick("high", "medium", "low");
  if (score >= 1) return pick("medium", "low", "high");
  return pick("low", "minimal", "medium");
}

// Pick the best fast / balanced / deep model + effort preset within the current provider (or across connected models).
export function presetFor(models = [], currentKey = "", tier = "balanced") {
  const cur = models.find((m) => m.key === currentKey) || models[0];
  if (!cur) return null;
  const same = models.filter((m) => m.provider === cur.provider);
  const findBy = (list, patterns) => {
    for (const re of patterns) {
      const hit = list.find((m) => re.test(m.id));
      if (hit) return hit;
    }
    return null;
  };
  const levelFor = (m, want) => {
    if (!m?.reasoning) return "off";
    const lv = m.levels || [];
    for (const c of want) if (lv.includes(c)) return c;
    return lv[0] || "off";
  };
  if (cur.provider === "claude-code") {
    const target =
      tier === "fast"
        ? findBy(same, [/^haiku$/i, /haiku/i]) || cur
        : tier === "deep"
          ? findBy(same, [/^opus$/i, /opus/i]) || cur
          : findBy(same, [/^sonnet$/i, /sonnet/i]) || cur;
    return {
      model: target.key,
      level: levelFor(
        target,
        tier === "fast"
          ? ["low"]
          : tier === "deep"
            ? ["high", "medium"]
            : ["medium", "low"],
      ),
    };
  }
  if (cur.provider === "antigravity") {
    const target =
      tier === "fast"
        ? findBy(same, [/hydrogen-low/i, /carbon-low/i, /-low$/i]) || cur
        : tier === "deep"
          ? findBy(same, [/neon-high/i, /opus.*high/i, /-high$/i]) || cur
          : findBy(same, [
              /carbon-medium/i,
              /neon-medium/i,
              /sonnet.*medium/i,
              /-medium$/i,
            ]) || cur;
    return {
      model: target.key,
      level: target.variants ? target.id.split("-").at(-1) : "off",
    };
  }
  const target =
    tier === "fast"
      ? findBy(same, [/luna/i, /mini/i, /nano/i, /flash/i, /haiku/i]) || cur
      : tier === "deep"
        ? findBy(same, [/astra/i, /pro/i, /opus/i, /5\./i]) || cur
        : cur;
  const want =
    tier === "fast"
      ? ["low", "minimal", "off"]
      : tier === "deep"
        ? ["high", "xhigh", "medium"]
        : ["medium", "low"];
  return {
    model: target.key,
    level: target.reasoning
      ? tier === "balanced"
        ? "auto"
        : levelFor(target, want)
      : "off",
  };
}

export function currentTier(model, level = "auto") {
  if (!model) return "balanced";
  const id = model.id || "";
  if (model.provider === "claude-code") {
    if (/haiku/i.test(id) || level === "low") return "fast";
    if (/opus/i.test(id) && ["high", "xhigh", "max"].includes(level))
      return "deep";
    return "balanced";
  }
  if (model.provider === "antigravity") {
    if (/hydrogen|(-low)$/i.test(id)) return "fast";
    if (/neon-high|opus.*high|(-high|-xhigh)$/i.test(id)) return "deep";
    return "balanced";
  }
  if (
    /luna|mini|nano|flash/i.test(id) ||
    level === "low" ||
    level === "minimal"
  )
    return "fast";
  if (["high", "xhigh", "max"].includes(level)) return "deep";
  return "balanced";
}
export const nextTier = (tier) =>
  tier === "fast" ? "balanced" : tier === "balanced" ? "deep" : "fast";
