import { useState } from "react";
import { Dialog, pretty } from "./components";
import "./crew.css";

export const modeName = () => "Auto";

// One nice, automatic configuration out of the box:
// - Fast local workers (if available) do parallel heavy lifting free
// - Fast reader handles grounded research
// - Strong distinct model acts as King (North Star always on)
// - Advisor stabilizes every substantive move
export function defaultsFor(models, selected) {
  const has = (k) => models.some((m) => m.key === k);
  const pick = (prefs, fallback) => prefs.find(has) || fallback;
  const fallback = selected || models[0]?.key || "";
  const local = pick(["swift/muse-glimmer-team"], fallback);
  const fast = pick(
    [
      "claude-code/haiku",
      "antigravity/gemini-helium-low",
      "antigravity/gemini-hydrogen-low",
      "swift/muse-glimmer-team",
    ],
    fallback,
  );
  const smart = pick(
    [
      "claude-code/claude-opus-5-6",
      "claude-code/opus",
      "claude-code/sonnet",
      "antigravity/gemini-helium-high",
      "openai/gpt-6.3-astra",
    ],
    fallback,
  );
  const advisor = selected || smart;
  const king = smart !== local ? smart : fast !== advisor ? fast : advisor;
  const advisors = [...new Set([advisor, king].filter(Boolean))].slice(0, 4);
  return {
    strategy: "auto",
    thinking: "auto",
    budget: 12,
    count: 3,
    worker: local,
    research: fast,
    advisor,
    king,
    advisors,
  };
}

const providers = {
  "claude-code": "Claude plan",
  antigravity: "Google plan",
  swift: "This computer",
  openai: "ChatGPT",
};
function Model({ title, note, models, value, onChange, optional = false }) {
  const groups = Map.groupBy(
    models,
    (m) => providers[m.provider] || m.provider,
  );
  return (
    <label className="crewRole">
      <span>
        {title}
        {note && <small>{note}</small>}
      </span>
      <select
        aria-label={title}
        value={value || ""}
        onChange={(e) => onChange(e.target.value)}
      >
        {optional && <option value="">Same as advisor</option>}
        {value && !models.some((m) => m.key === value) && (
          <option value={value} disabled>
            {value} · offline
          </option>
        )}
        {[...groups].map(([name, list]) => (
          <optgroup key={name} label={name}>
            {list.map((m) => (
              <option key={m.key} value={m.key}>
                {pretty(m)}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  );
}

export function CrewFields({ models, value: c, change, lead = "" }) {
  const set = (patch) => change({ ...c, strategy: "auto", ...patch });
  const board =
    Array.isArray(c.advisors) && c.advisors.length
      ? c.advisors
      : c.advisor
        ? [c.advisor]
        : [];
  const toggleAdvisor = (key) => {
    const has = board.includes(key);
    const next = has
      ? board.filter((k) => k !== key)
      : board.length < 4
        ? [...board, key]
        : board;
    set({ advisors: next.length ? next : [c.advisor || key] });
  };
  return (
    <section className="crewFields">
      <div className="crewRoles">
        <Model
          title="Advisor"
          note={
            lead && c.advisor === lead
              ? "Same model as the lead, so not an independent opinion"
              : "Reviews the plan before big moves"
          }
          models={models}
          value={c.advisor}
          onChange={(v) =>
            set({
              advisor: v,
              ...(!c.advisors?.length ? { advisors: [v] } : {}),
            })
          }
        />
        <Model
          title="King"
          note="Checks the work against your original goal"
          models={models}
          value={c.king || ""}
          onChange={(v) => set({ king: v || c.advisor })}
          optional
        />
        <Model
          title="Researcher"
          note="Reads files and the web"
          models={models}
          value={c.research}
          onChange={(v) => set({ research: v })}
        />
        <Model
          title="Workers"
          note={`Up to ${c.count} at once on separate tasks`}
          models={models}
          value={c.worker}
          onChange={(v) => set({ worker: v })}
        />
      </div>
      <details>
        <summary className="crewMore">Limits and extra advisors</summary>
        <div className="crewGrid" style={{ marginTop: 10 }}>
          <label>
            Concurrent workers
            <select
              value={c.count}
              onChange={(e) => set({ count: Number(e.target.value) })}
            >
              {[1, 2, 3].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label>
            Default thinking
            <select
              value={c.thinking ?? "auto"}
              onChange={(e) => set({ thinking: e.target.value })}
            >
              {["auto", "off", "low", "medium", "high"].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <label>
            Calls per turn
            <select
              value={c.budget ?? 12}
              onChange={(e) => set({ budget: Number(e.target.value) })}
            >
              {[4, 8, 12, 16, 24, 32].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="crewBoard" style={{ marginTop: 10 }}>
          <small>Extra advisors (optional panel, up to 4):</small>
          <div className="crewModes">
            {models.slice(0, 12).map((m) => (
              <button
                key={m.key}
                type="button"
                aria-pressed={board.includes(m.key)}
                onClick={() => toggleAdvisor(m.key)}
              >
                {pretty(m)}
              </button>
            ))}
          </div>
        </div>
      </details>
    </section>
  );
}

export function TeamDialog({
  models,
  selected,
  initial,
  enabled,
  mode,
  busy = false,
  close,
  save,
  onHotSwap,
}) {
  const normalized = { ...initial, strategy: "auto" };
  const [lead, setLead] = useState(selected),
    [c, set] = useState(normalized);
  const valid = [
    lead,
    c.worker,
    c.research,
    c.advisor,
    ...(c.king ? [c.king] : []),
  ].every((k) => models.some((m) => m.key === k));
  const submit = () => {
    const clean = { ...c, strategy: "auto" };
    if (busy && onHotSwap) onHotSwap(clean, lead);
    else save(clean, lead);
  };
  return (
    <Dialog title={busy ? "Swap crew models" : "Ship crew"} wide close={close}>
      <div className="crewConfig">
        <Model
          title="Lead"
          note="Talks with you and does the main work"
          models={models}
          value={lead}
          onChange={setLead}
        />
        <CrewFields models={models} value={c} change={set} lead={lead} />
        <p>
          {busy
            ? "Takes effect on the next call. Running agents and simulations continue."
            : mode === "chat"
              ? "Turning Ship on switches Chat to read-only Plan."
              : "Used for messages and goals while Ship is on. Each crew call uses that model’s quota."}
        </p>
        <footer className="modalFoot">
          {enabled && !busy && (
            <button className="secondary" onClick={() => save(null)}>
              Turn off
            </button>
          )}
          <span className="grow" />
          <button className="secondary" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={!valid} onClick={submit}>
            {busy ? "Swap live" : enabled ? "Save" : "Turn on"}
          </button>
        </footer>
      </div>
    </Dialog>
  );
}

export function Reports({ reports, reviews, open, enabled, crew, busy }) {
  const entries = Object.entries(reviews || {});
  if (!entries.length && !reports?.length && !(enabled && busy)) return null;
  const kingTag =
    crew?.king && crew.king !== crew.advisor
      ? ` · king ${crew.king.split("/").pop()}`
      : "";
  return (
    <div className="crewStrip">
      {enabled && busy && (
        <button
          onClick={open}
          title={
            busy
              ? "Swap models live without stopping simulations"
              : "Configure Ship models"
          }
        >
          Ship · change models{kingTag}
        </button>
      )}
      {entries.map(([k, v]) => (
        <span key={k}>
          {k} · {v}
        </span>
      ))}
      {!!reports?.length && (
        <details>
          <summary>
            Latest team reports · {reports.filter((r) => r.ok).length}/
            {reports.length} succeeded
          </summary>
          {reports.map((r, i) => (
            <article key={i}>
              <b>
                {r.id} {r.strategy} · {r.role} · {r.target}
                {!r.ok ? " · failed" : ""}
                {r.slop?.length ? ` · slop:${r.slop.join(",")}` : ""}
              </b>
              <div>
                {r.metrics?.requested} →{" "}
                {r.metrics?.trace
                  ?.map((t) => t.level)
                  .filter((v, i, a) => !i || v !== a[i - 1])
                  .join(" → ") ||
                  r.metrics?.level ||
                  "provider default"}{" "}
                · {(r.ms / 1000).toFixed(1)} s ·{" "}
                {r.metrics?.output != null
                  ? `${r.metrics.input ?? 0} in / ${r.metrics.output} out / ${r.metrics.cacheRead ?? 0} cached`
                  : "tokens unavailable"}
              </div>
              <p>{r.report}</p>
            </article>
          ))}
        </details>
      )}
    </div>
  );
}
