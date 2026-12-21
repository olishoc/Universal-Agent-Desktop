import { useEffect, useState } from "react";
import { RefreshCw, ExternalLink, Activity } from "lucide-react";
import { api, baseName } from "./components";
import { TeamTelemetry } from "./team-telemetry";
import "./crew.css";

const ROLE_LABELS = {
  team: "Team Telemetry",
  captain: "Captain",
  advisor: "Advisor",
  king: "King · North Star",
  research: "Researcher",
  worker: "Workers",
};

export function PopoutView() {
  const params = new URLSearchParams(window.location.search);
  const role = params.get("popout") || "team";
  const initialSession = params.get("session") || "";
  const initialRunId = params.get("runId") || "";
  const initialCwd = params.get("cwd") || "";

  const [state, setState] = useState({
    busy: false,
    sessionId: initialSession,
    runId: initialRunId,
    cwd: initialCwd,
    routes: null,
    northStar: "",
    liveAgents: [],
    slots: [],
    reports: [],
    swaps: [],
    interventions: [],
    reviews: {},
  });
  const [models, setModels] = useState([]);
  const [swapping, setSwapping] = useState("");

  async function hydrate() {
    try {
      const [st, list] = await Promise.all([
        api("teamState", { runId: initialRunId, id: initialSession }).catch(
          () => null,
        ),
        api("models").catch(() => []),
      ]);
      if (Array.isArray(list)) setModels(list);
      if (st?.ok) setState((prev) => ({ ...prev, ...st }));
    } catch {}
  }

  useEffect(() => {
    document.documentElement.dataset.theme = "dark";
    hydrate();
    const off = window.desktop.listen(({ event, data, runId }) => {
      if (
        initialRunId &&
        runId &&
        runId !== initialRunId &&
        !["teamIntervention", "slotDone"].includes(event)
      )
        return;
      setState((prev) => {
        switch (event) {
          case "teamReports":
            return {
              ...prev,
              reports: Array.isArray(data) ? data : prev.reports,
            };
          case "teamLive":
            return { ...prev, liveAgents: Array.isArray(data) ? data : [] };
          case "crewSwapped":
            return {
              ...prev,
              routes: data?.routes || prev.routes,
              swaps: [...prev.swaps, ...(data?.swapped || [])].slice(-60),
            };
          case "teamIntervention":
            if (!data) return prev;
            return {
              ...prev,
              interventions: [
                ...prev.interventions.filter((x) => x.id !== data.id),
                data,
              ].slice(-80),
            };
          case "review": {
            const reviews = { ...prev.reviews, [data.name]: data.status };
            const liveAgents =
              data.status === "running"
                ? [
                    ...prev.liveAgents.filter((a) => a.name !== data.name),
                    { ...data, startedAt: data.startedAt || Date.now() },
                  ]
                : prev.liveAgents.filter((a) => a.name !== data.name);
            return { ...prev, reviews, liveAgents };
          }
          case "slotDone":
            return { ...prev, slots: data?.all || prev.slots };
          default:
            return prev;
        }
      });
    });
    const poll = setInterval(() => {
      if (!document.hidden)
        api("teamState", { runId: initialRunId, id: initialSession })
          .then((st) => st?.ok && setState((p) => ({ ...p, ...st })))
          .catch(() => {});
    }, 4000);
    return () => {
      off();
      clearInterval(poll);
    };
  }, []);

  const currentModel = state.routes?.[role] || state.routes?.advisor || "";

  async function swapRoleModel(nextKey) {
    if (!nextKey || !["worker", "research", "advisor", "king"].includes(role))
      return;
    setSwapping(nextKey);
    try {
      const res = await api("updateCrew", {
        runId: state.runId || initialRunId,
        id: state.sessionId || initialSession,
        patch: { [role]: nextKey },
      });
      if (res?.routes) setState((prev) => ({ ...prev, routes: res.routes }));
    } catch {}
    setSwapping("");
  }

  return (
    <div className="popoutShell">
      <header className="popoutHead drag">
        <div className="popoutTitle">
          <Activity size={14} className={state.busy ? "ttOk" : ""} />
          <strong>{ROLE_LABELS[role] || role}</strong>
          <small>
            {state.cwd ? baseName(state.cwd) : "Live"}
            {state.sessionId ? ` · #${state.sessionId.slice(0, 8)}` : ""}
          </small>
        </div>
        <div className="popoutControls no-drag">
          {["worker", "research", "advisor", "king"].includes(role) &&
            models.length > 0 && (
              <select
                value={currentModel}
                disabled={!!swapping}
                title={`Hot-swap ${role} model live without stopping simulations`}
                onChange={(e) => swapRoleModel(e.target.value)}
              >
                {!models.some((m) => m.key === currentModel) &&
                  currentModel && (
                    <option value={currentModel}>{currentModel}</option>
                  )}
                {models.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.key}
                  </option>
                ))}
              </select>
            )}
          <button
            type="button"
            className="secondary ttSwapBtn"
            onClick={hydrate}
            title="Refresh state"
          >
            <RefreshCw size={12} />
          </button>
          {role !== "team" && (
            <button
              type="button"
              className="secondary ttSwapBtn"
              title="Open full Team window"
              onClick={() =>
                api("openPopout", {
                  role: "team",
                  sessionId: state.sessionId,
                  runId: state.runId,
                  cwd: state.cwd,
                })
              }
            >
              <ExternalLink size={12} />
            </button>
          )}
        </div>
      </header>
      {state.northStar && (
        <div className="popoutStar">
          <b>North Star</b>
          <span>{state.northStar.slice(0, 220)}</span>
        </div>
      )}
      <main className="popoutBody">
        <TeamTelemetry
          reports={state.reports}
          swaps={state.swaps}
          interventions={state.interventions}
          liveAgents={state.liveAgents}
          reviews={state.reviews}
          crew={state.routes || {}}
          model={currentModel ? { key: currentModel } : undefined}
          orchestration={!!state.routes}
          busy={state.busy}
          cwd={state.cwd}
          sessionId={state.sessionId}
          runId={state.runId}
          activeSims={state.slots}
          compact
          initialRole={role === "team" ? "advisor" : role}
          openTeam={() => {}}
        />
      </main>
    </div>
  );
}
