import Tasks from "./Tasks.jsx";
import { artifacts } from "./session-view.mjs";
import { useState, useEffect, useMemo } from "react";
import {
  X,
  Plus,
  Trash2,
  RefreshCw,
  Cpu,
  Brain,
  GitCompare,
  Users,
  ArrowRight,
  Check,
  SlidersHorizontal,
  Monitor,
  Sun,
  Moon,
  ExternalLink,
  Cloud,
  HardDrive,
  ShieldCheck,
  LoaderCircle,
  Pencil,
  FolderOpen,
  ArrowUpRight,
  Activity,
  Package,
  ListChecks,
  Image as ImageIcon,
  FolderSearch,
} from "lucide-react";
import {
  api,
  openLocal,
  Dialog,
  Toggle,
  IconButton,
  pretty,
  baseName,
  agentNames,
  Diff,
  number,
  relative,
  pictureURL,
} from "./components";
import { Usage, vendorOf } from "./workspace";
import { WorktreeList } from "./optics";
import { QualityLabPanel } from "./quality-lab";
import { SCENERY_ORDER } from "./horizon/Landscape";

function AutoMemory({ cwd, enabled, busy, recalled }) {
  const [items, setItems] = useState(null),
    [query, setQuery] = useState(""),
    [sure, confirm] = useState(false),
    [revision, reload] = useState(0);
  async function load(forget) {
    if (forget === "all" && !sure) {
      confirm(true);
      return;
    }
    await api("memory", { cwd, forget });
    confirm(false);
    reload((n) => n + 1);
  }
  useEffect(() => {
    let stale = false;
    const timer = setTimeout(
      () =>
        api("memory", { cwd, q: query })
          .then((list) => {
            if (!stale) setItems(list);
          })
          .catch(() => {
            if (!stale) setItems([]);
          }),
      query ? 140 : 0,
    );
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [cwd, busy, query, revision]);
  if (!items) return <LoaderCircle className="spin" />;
  return (
    <>
      <div className="sectionLabel">
        {query ? "Matches" : "Learned"} · {items.length}
        {!query && items.length > 0 && (
          <button
            onClick={() => load("all")}
            title="Forget everything learned in this folder"
          >
            {sure ? "Confirm clear" : "Clear"}
          </button>
        )}
      </div>
      <input
        className="field memoryQuery"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          confirm(false);
        }}
        placeholder="Search memories by meaning…"
      />
      <small className="vectorTag">
        Hybrid · meaning + keywords + symbols · on device
      </small>
      {!enabled && <p>Automatic memory is off for this folder.</p>}
      {query && !items.length && <p>No matching memory.</p>}
      {items.slice(0, 60).map((m) => (
        <div className="memoryItem" key={m.id}>
          <div className="grow">
            <p>{m.body}</p>
            <small>
              {relative(m.time)}
              {recalled.includes(m.id) ? " · recalled" : ""}
              {m.exact
                ? " · text match"
                : m.symbol
                  ? " · symbol match"
                  : m.keyword
                    ? " · keyword match"
                    : m.score != null
                      ? " · similarity " + m.score.toFixed(2)
                      : ""}
              {Object.keys(m.fields || {}).length
                ? " · " + Object.keys(m.fields).join(" / ")
                : ""}
            </small>
          </div>
          <IconButton label="Forget this" onClick={() => load(m.id)}>
            <Trash2 />
          </IconButton>
        </div>
      ))}
      {!items.length && !query && enabled && (
        <div className="empty">
          <Brain />
          <strong>Nothing learned yet</strong>
          <p>
            Short excerpts of finished text turns are embedded here
            automatically. No manual entry needed.
          </p>
        </div>
      )}
    </>
  );
}

const PICTURE = /\.(png|jpe?g|gif|webp|svg|bmp)$/i;
// Split a unified Git diff into per-file sections with line counts.
export function diffFiles(text = "") {
  const out = [];
  for (const chunk of text.split(/^(?=diff --git )/m)) {
    if (!chunk.trim()) continue;
    const name =
      chunk.match(/^diff --git a\/(.+?) b\//)?.[1] ||
      chunk.match(/^\+\+\+ b\/(.+)$/m)?.[1] ||
      "changes";
    let add = 0,
      del = 0;
    for (const l of chunk.split("\n")) {
      if (l.startsWith("+") && !l.startsWith("+++")) add++;
      else if (l.startsWith("-") && !l.startsWith("---")) del++;
    }
    out.push({ name, add, del, text: chunk });
  }
  return out;
}
// Latest markdown checklist the model wrote (- [ ] / - [x]), shown as a live plan.
export function planItems(rows = []) {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r.role !== "assistant" || !r.body) continue;
    const items = [...r.body.matchAll(/^\s*[-*]\s+\[([ xX])\]\s+(.+)$/gm)].map(
      (m) => ({ done: m[1] !== " ", text: m[2].trim() }),
    );
    if (items.length) return items;
  }
  return [];
}
const TABS = [
  ["Overview", Activity],
  ["Tasks", ListChecks],
  ["Artifacts", Package],
  ["Changes", GitCompare],
  ["Agents", Users],
  ["Memory", Brain],
];

export function Inspector({
  taskContext,
  tab,
  show,
  project,
  update,
  cwd,
  info,
  model,
  mode,
  busy,
  reviews,
  compose,
  usage,
  rows,
  totals,
  editNote,
  recalled,
  chooseFolder,
  orchestration,
  setOrchestration,
  steps,
}) {
  const [git, setGit] = useState(null),
    [error, setError] = useState("");
  const [refresh, trigger] = useState(0);
  useEffect(() => {
    let done = false;
    if (tab === "Changes") {
      setGit(null);
      setError("");
      api("changes", { cwd })
        .then((g) => {
          if (!done) setGit(g);
        })
        .catch(() => {
          if (!done)
            setError(
              "Could not read this Git repository. Check the working folder and Git installation.",
            );
        });
    }
    return () => {
      done = true;
    };
  }, [tab, refresh, cwd, busy]);
  const files = useMemo(() => artifacts(rows), [rows]);
  const plan = useMemo(() => planItems(rows), [rows]);
  // When idle, show the last turn's tool calls so the panel is never empty after a run.
  const lastRun = useMemo(() => {
    const out = [],
      results = new Map();
    let i = rows.length - 1;
    while (i >= 0 && rows[i].role !== "user") i--;
    for (const r of rows.slice(i + 1)) if (r.call) results.set(r.call, r);
    for (const r of rows.slice(i + 1))
      for (const c of r.calls || []) {
        let hint = "";
        try {
          const a = JSON.parse(c.args);
          hint =
            a.path || a.file_path || a.command || a.pattern || a.query || "";
        } catch {}
        out.push({
          id: c.id,
          name: c.name,
          hint: String(hint).slice(0, 200),
          done: true,
          error: !!results.get(c.id)?.failed,
        });
      }
    return out;
  }, [rows]);
  const shown = steps.length ? steps : lastRun;
  const [errorsOnly, setErrorsOnly] = useState(false);
  const failures = shown.filter((s) => s.error);
  const pending = taskContext.supergoals.goals.filter(
    (g) =>
      g.id === taskContext.id &&
      ["ready", "running", "sleeping", "paused", "blocked", "limited"].includes(
        g.state,
      ),
  );
  const current = shown.find((s) => !s.done);
  const next = plan.find((p) => !p.done);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    setExpanded(false);
    setErrorsOnly(false);
  }, [taskContext.id, busy]);
  const parts = useMemo(() => diffFiles(git?.diff), [git]);
  return (
    <aside className="inspector" data-glass="60">
      <header>
        {TABS.map(([name, Icon]) => (
          <button
            key={name}
            title={name}
            className={tab === name ? "active" : ""}
            onClick={() => show(name)}
          >
            <Icon />
            {tab === name && name}
            {name === "Artifacts" && files.length > 0 && tab !== name && (
              <small className="count">{files.length}</small>
            )}
          </button>
        ))}
        <IconButton label="Close panel" onClick={() => show("")}>
          <X />
        </IconButton>
      </header>
      <div className="inspectScroll">
        {tab === "Tasks" && (
          <Tasks
            key={JSON.stringify([
              taskContext.backend,
              taskContext.cwd,
              taskContext.id,
            ])}
            {...taskContext}
            rows={rows}
            busy={busy}
            steps={steps}
          />
        )}
        {tab === "Overview" && (
          <>
            <section className="runOverview">
              <strong aria-live="polite">
                {busy
                  ? current
                    ? "Running · " + current.name
                    : "Working"
                  : pending.some((g) => g.state === "blocked")
                    ? "Needs attention"
                    : pending.some((g) => g.state === "sleeping")
                      ? "Sleeping"
                      : failures.length
                        ? "Review last run"
                        : "Ready"}
              </strong>
              {current?.hint && <small>{current.hint}</small>}
              {pending.map((g) => (
                <div key={g.key}>
                  <small>
                    {g.state} · {g.jobLog || g.goal.slice(0, 90)}{" "}
                    {g.state === "sleeping" &&
                      "· fallback " + new Date(g.wakeAt).toLocaleTimeString()}
                  </small>
                  {g.jobLog && g.state === "sleeping" && (
                    <button
                      onClick={() => taskContext.supergoals.remove(g.key)}
                    >
                      Cancel job & wake
                    </button>
                  )}
                </div>
              ))}
              {next && <small>Next · {next.text}</small>}
              <div>
                <button onClick={() => show("Tasks")}>Tasks</button>{" "}
                <button onClick={() => show("Changes")}>Changes</button>{" "}
                <button onClick={() => show("Artifacts")}>
                  Outputs · {files.length}
                </button>
              </div>
            </section>
            <div className="agent">
              <i className={"orb " + vendorOf(model)} />
              <div className="grow">
                <strong>{pretty(model)}</strong>
                <small>
                  {model?.provider || "Not connected"} ·{" "}
                  {model ? number(model.window) + " context" : "Select a model"}
                </small>
              </div>
            </div>
            <details className="runMetrics">
              <summary>Context & usage</summary>
              <Usage usage={usage} totals={totals} model={model} />
            </details>
            {plan.length > 0 && (
              <section className="plan">
                <div className="sectionLabel">
                  <ListChecks /> Plan · {plan.filter((p) => p.done).length}/
                  {plan.length}
                </div>
                <progress
                  value={plan.filter((p) => p.done).length}
                  max={plan.length}
                  aria-label="Plan completion"
                />
                {plan.map((p, i) => (
                  <div key={i} className={"row" + (p.done ? " done" : "")}>
                    {p.done ? (
                      <Check className="success" />
                    ) : (
                      <span className="todo" />
                    )}
                    <span>{p.text}</span>
                  </div>
                ))}
              </section>
            )}
            <section className="timeline">
              <div className="sectionLabel">
                {busy ? "Live activity" : "Last run"}
              </div>
              {!shown.length && (
                <small>Tool calls appear here while the agent works.</small>
              )}
              {!!failures.length && (
                <button
                  aria-pressed={errorsOnly}
                  onClick={() => setErrorsOnly(!errorsOnly)}
                >
                  {errorsOnly
                    ? "Show all"
                    : `Failed steps · ${failures.length}`}
                </button>
              )}
              {shown.length > 6 && (
                <button onClick={() => setExpanded(!expanded)}>
                  {expanded ? "Less" : "More activity"}
                </button>
              )}
              {(errorsOnly && failures.length ? failures : shown)
                .slice(expanded ? -40 : -6)
                .reverse()
                .map((s) => (
                  <div key={s.id} className="row">
                    {s.done ? (
                      <Check className={s.error ? "error" : "success"} />
                    ) : (
                      <LoaderCircle className="spin" />
                    )}
                    <strong>{s.name}</strong>
                    <span className="ellipsis" title={s.hint}>
                      {s.hint}
                    </span>
                  </div>
                ))}
            </section>
            {files.length > 0 && (
              <button
                className="secondary full"
                onClick={() => show("Artifacts")}
              >
                <Package /> {files.length} artifact{files.length > 1 ? "s" : ""}{" "}
                <ArrowRight />
              </button>
            )}
          </>
        )}
        {tab === "Artifacts" && (
          <>
            <div className="sectionLabel">
              Files from this session · {files.length}
            </div>
            {!files.length && (
              <div className="empty">
                <Package />
                <strong>No artifacts yet</strong>
                <p>
                  Files the agent writes or edits, and local files it links,
                  collect here.
                </p>
              </div>
            )}
            <div className="artifactGrid">
              {[...files].reverse().map(({ path, kind }) => (
                <div key={path} className="artifactCard">
                  {PICTURE.test(path) ? (
                    <button
                      className="thumb"
                      title={"Open " + path}
                      onClick={() => openLocal(path)}
                    >
                      <img
                        src={pictureURL(path)}
                        alt={baseName(path)}
                        loading="lazy"
                      />
                    </button>
                  ) : (
                    <button
                      className="thumb file"
                      title={"Open " + path}
                      onClick={() => openLocal(path)}
                    >
                      <span>
                        {(path.match(/\.(\w+)$/)?.[1] || "file").toUpperCase()}
                      </span>
                    </button>
                  )}
                  <div className="meta">
                    <strong className="ellipsis" title={path}>
                      {baseName(path)}
                    </strong>
                    <small>{kind}</small>
                  </div>
                  <IconButton
                    label="Show in folder"
                    onClick={() => openLocal(path, "reveal")}
                  >
                    <FolderSearch />
                  </IconButton>
                </div>
              ))}
            </div>
          </>
        )}
        {tab === "Agents" && (
          <>
            <div className="sectionLabel">Workers</div>
            <p>
              Enable for <b>{baseName(cwd)}</b>. With <b>Orchestrate</b>{" "}
              switched on in the top bar, the lead model can delegate reviews
              (Plan) or parallel implementations in separate Git worktrees
              (Code) to CLI workers or your local multi-slot GPU model.
            </p>
            {Object.entries(agentNames).map(([key, name]) => {
              const found = info.agents[key],
                enabled = project.agents.includes(key);
              const localName =
                key === "local" && info.localWorkerModel
                  ? info.localWorkerModel.split("/").pop()
                  : "";
              return (
                <div key={key} className="agent">
                  <div className={"vendor " + key}>
                    {key === "claude" ? "✳" : key === "local" ? "⬡" : "✦"}
                  </div>
                  <div className="grow">
                    <strong>{name}</strong>
                    <small>
                      {reviews[key] ||
                        (!found
                          ? key === "local"
                            ? "No local model connected"
                            : "CLI not found"
                          : enabled
                            ? key === "local"
                              ? `Parallel GPU · ${localName || "ready"}`
                              : "Available in " +
                                (mode === "chat" ? "Plan & Code" : mode)
                            : key === "local"
                              ? `Detected · ${localName || "local"}`
                              : "CLI detected")}
                    </small>
                  </div>
                  <Toggle
                    label={name}
                    value={enabled}
                    disabled={!found || busy}
                    onChange={(v) =>
                      update({
                        agents: v
                          ? [...project.agents, key]
                          : project.agents.filter((a) => a !== key),
                      })
                    }
                  />
                </div>
              );
            })}
            <button
              className="secondary full"
              disabled={!project.agents.length || busy || model?.cli}
              onClick={() => {
                setOrchestration(true);
                compose(
                  project.agents.length === 1 && project.agents[0] === "local"
                    ? "Use consult with agent='local' and 3 perspectives (e.g. architecture, correctness, performance) to run a parallel local review of the following. Compare findings and explain your recommendation.\n\n"
                    : `Use consult with ${project.agents.length >= 2 ? "both reviewers in parallel" : project.agents[0]} to independently review the following. Compare the findings and explain your recommendation.\n\n`,
                  "plan",
                );
              }}
            >
              <Users /> Draft team review <ArrowRight />
            </button>
            <button
              className="secondary full parallel"
              disabled={!project.agents.length || busy || model?.cli}
              onClick={() => {
                setOrchestration(true);
                compose(
                  project.agents.length === 1 && project.agents[0] === "local"
                    ? "Use implement_parallel to assign 2-4 independent tasks to local workers in parallel Git worktrees. Start from committed HEAD. Inspect, verify, and merge their results.\n\nGoal: "
                    : `Use implement_parallel to assign independent changes to ${project.agents.join(" and ")} in separate worktrees. Start from committed HEAD. Inspect and test their results and report the branch paths before integrating.\n\nGoal: `,
                  "code",
                );
              }}
            >
              Draft parallel implementation <ArrowRight />
            </button>
            {model?.cli && (
              <small>Choose an SDK model as the lead to orchestrate.</small>
            )}
            <WorktreeList cwd={cwd} busy={busy} chooseFolder={chooseFolder} />
            <div className="hint">
              <ShieldCheck />
              Workers use their own sign-ins and quotas. To talk to Claude or
              Gemini directly, pick them in the model menu instead. Sign in from
              Connections.
            </div>
          </>
        )}
        {tab === "Memory" && (
          <>
            <div className="sectionLabel">{baseName(cwd)}</div>
            <div className="stat">
              <strong>Automatic memory</strong>
              <Toggle
                label="Automatic memory"
                value={project.useMemory}
                onChange={(useMemory) => update({ useMemory })}
              />
            </div>
            <p>
              The workspace remembers what you worked on in this folder and
              recalls related past work by meaning. Embeddings stay local. Up to
              four matching excerpts go to the model you choose. Attachments and
              image turns are skipped.
            </p>
            <AutoMemory
              key={cwd}
              cwd={cwd}
              enabled={project.useMemory}
              busy={busy}
              recalled={recalled}
            />
            <div className="sectionLabel">Pinned notes</div>
            <button className="secondary full" onClick={() => editNote()}>
              <Plus /> Pin a note
            </button>
            {project.notes.map((note, i) => (
              <div className="note" key={i}>
                <p>{note}</p>
                <footer>
                  <IconButton label="Edit note" onClick={() => editNote(i)}>
                    <Pencil />
                  </IconButton>
                  <IconButton
                    label="Remove note"
                    onClick={() =>
                      update({ notes: project.notes.filter((_, j) => i !== j) })
                    }
                  >
                    <Trash2 />
                  </IconButton>
                </footer>
              </div>
            ))}
            {!project.notes.length && (
              <p>Optional. Pinned notes are always included.</p>
            )}
            <small>
              {project.notes.join("\n\n").length.toLocaleString()} / 12,000
              characters · stored on device
            </small>
          </>
        )}
        {tab === "Changes" && (
          <>
            <div className="sectionLabel">
              Git workspace{" "}
              <IconButton
                label="Refresh changes"
                onClick={() => trigger(refresh + 1)}
              >
                <RefreshCw />
              </IconButton>
            </div>
            {error ? (
              <p>{error}</p>
            ) : !git ? (
              <LoaderCircle className="spin" />
            ) : (
              <>
                <pre className="status">{git.status}</pre>
                {git.diff ? (
                  <>
                    <button
                      className="secondary full"
                      disabled={busy}
                      onClick={() =>
                        compose(
                          "Review the following Git diff. Focus on regressions, edge cases and missing tests. Cite the relevant files.\n\n```diff\n" +
                            git.diff +
                            "\n```",
                          "plan",
                        )
                      }
                    >
                      Draft diff review <ArrowUpRight />
                    </button>
                    <div className="sectionLabel">
                      {parts.length} file{parts.length === 1 ? "" : "s"} ·{" "}
                      <span className="add">
                        +{parts.reduce((n, f) => n + f.add, 0)}
                      </span>{" "}
                      <span className="del">
                        −{parts.reduce((n, f) => n + f.del, 0)}
                      </span>
                    </div>
                    {parts.map((f) => (
                      <details
                        key={f.name}
                        className="fileDiff"
                        open={parts.length <= 3}
                      >
                        <summary>
                          <span className="ellipsis" title={f.name}>
                            {f.name}
                          </span>
                          <small>
                            <span className="add">+{f.add}</span>{" "}
                            <span className="del">−{f.del}</span>
                          </small>
                        </summary>
                        <Diff text={f.text} />
                      </details>
                    ))}
                    {git.truncated && (
                      <small>Diff truncated at 180,000 characters.</small>
                    )}
                  </>
                ) : (
                  <p>
                    No tracked changes to show. Untracked files appear in status
                    only.
                  </p>
                )}
              </>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

// biome-ignore lint/complexity/noExcessiveLinesPerFunction: grandfathered, to be split
export function Settings({
  prefs,
  change,
  system,
  backend,
  connect,
  info,
  close,
  onModels,
  auth,
  signIn,
  busy,
  login,
  initial = "Models",
}) {
  const [page, setPage] = useState(initial),
    [key, setKey] = useState(""),
    [provider, setProvider] = useState("openai"),
    [redirect, setRedirect] = useState(""),
    [port, setPort] = useState(1234),
    [context, setContext] = useState(8192),
    [gateway, setGateway] = useState(false),
    [error, setError] = useState(""),
    [work, setWork] = useState(false);
  async function apply(fn) {
    setWork(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setWork(false);
    }
  }
  return (
    <Dialog title="Settings" close={close} wide>
      <div className="settingTabs">
        {[
          ["Models", Cpu],
          ["Workspace", FolderOpen],
          ["Appearance", SlidersHorizontal],
          ["Quality Lab", ListChecks],
        ].map(([title, Icon]) => (
          <button
            className={title === page ? "active" : ""}
            key={title}
            disabled={login}
            onClick={() => {
              setPage(title);
              setError("");
            }}
          >
            <Icon />
            {title}
          </button>
        ))}
      </div>
      <div className="settingsScroll">
        {page === "Models" && (
          <>
            <div className="sectionLabel">Accounts</div>
            <p>
              {info?.models?.length || 0} models available. Claude and Gemini
              through your subscriptions appear automatically when Claude Code
              or Antigravity is signed in (see Connections).
            </p>
            {login ? (
              <div className="inset">
                <p>{auth?.message || "Waiting for browser sign-in…"}</p>
                {auth?.url && (
                  <button
                    className="primary"
                    onClick={() => api("link", { url: auth.url })}
                  >
                    Open sign-in page <ExternalLink />
                  </button>
                )}
                <p>
                  If the callback doesn’t finish, paste the final redirect URL
                  below.
                </p>
                <div className="row">
                  <input
                    type="password"
                    className="field"
                    autoComplete="off"
                    placeholder="Redirect URL"
                    value={redirect}
                    onChange={(e) => setRedirect(e.target.value)}
                  />
                  <button
                    className="secondary"
                    disabled={!redirect}
                    onClick={() => api("loginAnswer", { value: redirect })}
                  >
                    Finish
                  </button>
                  <button
                    className="secondary"
                    onClick={() => api("loginAnswer", {})}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <button
                className="secondary"
                disabled={busy || work}
                onClick={() => apply(signIn)}
              >
                <Cloud /> Sign in with ChatGPT <ExternalLink />
              </button>
            )}
            <p>
              Sign-in is saved by Pi and can replace the current OpenAI login.
              Accounts and available models vary by plan.
            </p>
            <div className="sectionLabel">Temporary API key</div>
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                apply(async () => {
                  const models = await api("apiKey", { provider, key });
                  setKey("");
                  onModels(models, provider);
                });
              }}
            >
              <select
                className="field short"
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
              >
                {[
                  "openai",
                  "anthropic",
                  "google",
                  "openrouter",
                  "mistral",
                  "xai",
                  "deepseek",
                ].map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
              <input
                className="field"
                autoComplete="off"
                type="password"
                placeholder="Key for this launch"
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
              <button
                disabled={!key || busy || work || login}
                className="secondary"
              >
                Connect
              </button>
            </form>
            <div className="sectionLabel">Local model server</div>
            <p>
              Discover models using the OpenAI-compatible endpoint. Start your
              server first. Choose a context size it supports.
            </p>
            <div className="row">
              <button
                className={"secondary " + (port === 1234 ? "active" : "")}
                onClick={() => setPort(1234)}
              >
                LM Studio
              </button>
              <button
                className={"secondary " + (port === 11434 ? "active" : "")}
                onClick={() => setPort(11434)}
              >
                Ollama
              </button>
              <button
                className={"secondary " + (port === 8080 ? "active" : "")}
                onClick={() => setPort(8080)}
              >
                llama.cpp
              </button>
            </div>
            <div className="row end">
              <label>
                Port
                <input
                  className="field"
                  type="number"
                  min="1"
                  max="65535"
                  value={port}
                  onChange={(e) => setPort(Number(e.target.value))}
                />
              </label>
              <label>
                Context tokens
                <input
                  type="number"
                  className="field"
                  min="2048"
                  max="1048576"
                  value={context}
                  onChange={(e) => setContext(Number(e.target.value))}
                />
              </label>
              <button
                className="primary"
                disabled={work || busy || login}
                onClick={() =>
                  apply(async () => {
                    const data = await api("discover", {
                      port,
                      context,
                      host: gateway ? "gateway" : "127.0.0.1",
                    });
                    onModels(data.models, data.provider);
                  })
                }
              >
                {work ? <LoaderCircle className="spin" /> : <HardDrive />}{" "}
                Discover
              </button>
            </div>
            {info?.wsl && (
              <label className="row">
                <input
                  type="checkbox"
                  checked={gateway}
                  onChange={(e) => setGateway(e.target.checked)}
                />{" "}
                Use the Windows host gateway instead of WSL localhost
              </label>
            )}
          </>
        )}
        {page === "Workspace" && (
          <>
            <div className="sectionLabel">Engine</div>
            <p>
              Pi {info?.version || "—"} ·{" "}
              {info?.wsl || info?.platform || "Not connected"} · {info?.home}
            </p>
            {system.windows && (
              <>
                <div className="row">
                  {["native", "wsl"].map((type) => (
                    <button
                      key={type}
                      className={
                        "secondary " + (backend === type ? "active" : "")
                      }
                      disabled={busy}
                      onClick={() => {
                        close();
                        connect(type);
                      }}
                    >
                      {backend === type && <Check />}
                      {type === "native"
                        ? "Windows · bundled"
                        : "WSL · existing Pi"}
                    </button>
                  ))}
                </div>
                <p>
                  WSL uses your default distro’s Node and managed Pi
                  installation. Sessions, credentials, reviewers and paths stay
                  on that side. Restart the engine to refresh credentials or
                  installed CLIs.
                </p>
              </>
            )}
            <div className="sectionLabel">Personal instructions</div>
            <p>
              Appended to new requests in all projects. Do not store secrets
              here.
            </p>
            <textarea
              rows="4"
              className="field"
              maxLength="5000"
              placeholder="How should Pi work with you?"
              value={prefs.instructions}
              onChange={(e) => change({ instructions: e.target.value })}
            />
            <div className="sectionLabel">Defaults</div>
            <div className="stat">
              <span>Default mode</span>
              <div className="row" style={{ gap: 4 }}>
                {[
                  ["code", "Code"],
                  ["plan", "Plan"],
                  ["chat", "Chat"],
                ].map(([m, label]) => (
                  <button
                    key={m}
                    type="button"
                    className={
                      "secondary " +
                      ((prefs.mode || "code") === m ? "active" : "")
                    }
                    onClick={() => change({ mode: m })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="stat">
              <span>Default reasoning effort</span>
              <div className="row" style={{ gap: 4 }}>
                {[
                  ["auto", "Auto"],
                  ["low", "Low"],
                  ["medium", "Medium"],
                  ["high", "High"],
                ].map(([lvl, label]) => (
                  <button
                    key={lvl}
                    type="button"
                    className={
                      "secondary " +
                      ((prefs.level || "auto") === lvl ? "active" : "")
                    }
                    onClick={() => change({ level: lvl })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="stat">
              <span>
                Send with Enter
                <small>
                  When off, Enter adds a newline and Ctrl+Enter sends.
                </small>
              </span>
              <Toggle
                label="Send with Enter"
                value={prefs.enterToSend !== false}
                onChange={(enterToSend) => change({ enterToSend })}
              />
            </div>
            <div className="stat">
              <span>Auto-scroll while streaming</span>
              <Toggle
                label="Auto-scroll while streaming"
                value={prefs.autoScroll !== false}
                onChange={(autoScroll) => change({ autoScroll })}
              />
            </div>
            <div className="stat">
              <span>Notify when a background response finishes</span>
              <Toggle
                label="Notifications"
                value={prefs.notify}
                onChange={(notify) => change({ notify })}
              />
            </div>
            <div className="stat">
              <span>
                Background jobs · one follow-up on this model (SDK Code)
              </span>
              <Toggle
                label="Background commands"
                value={prefs.jobWake !== false}
                onChange={(jobWake) => change({ jobWake })}
              />
            </div>
            <div className="stat">
              <span>Save text drafts on this device</span>
              <Toggle
                label="Save drafts"
                value={prefs.drafts}
                onChange={(drafts) => change({ drafts })}
              />
            </div>
            <div className="hint">
              <ShieldCheck />
              Only open trusted projects. Code mode has full access to your user
              account by default. Use the shield in the top bar to require
              approval for edits, commands and CLI turns. Plan mode removes
              write and shell tools. Chat disables all tools. Project extensions
              are not loaded.
            </div>
          </>
        )}
        {page === "Appearance" && (
          <>
            <div className="sectionLabel">Theme</div>
            <div className="row">
              {[
                ["system", Monitor],
                ["light", Sun],
                ["dark", Moon],
              ].map(([name, Icon]) => (
                <button
                  key={name}
                  className={
                    "secondary capitalize " +
                    (prefs.theme === name ? "active" : "")
                  }
                  onClick={() => change({ theme: name })}
                >
                  <Icon />
                  {name}
                </button>
              ))}
            </div>

            <div className="sectionLabel">Accent color</div>
            <div
              className="accentSwatches"
              role="radiogroup"
              aria-label="Accent color"
            >
              {[
                ["ember", "Ember", "#ff7b2e"],
                ["cobalt", "Cobalt", "#4f8cff"],
                ["emerald", "Emerald", "#2ec48c"],
                ["violet", "Violet", "#9c72ff"],
                ["rose", "Rose", "#f06482"],
                ["gold", "Gold", "#e4b23c"],
                ["mono", "Monochrome", "#9b9286"],
              ].map(([id, label, swatch]) => (
                <button
                  key={id}
                  type="button"
                  className={
                    "swatchBtn " +
                    ((prefs.accent || "ember") === id ? "active" : "")
                  }
                  aria-pressed={(prefs.accent || "ember") === id}
                  onClick={() => change({ accent: id })}
                  title={label}
                >
                  <i style={{ background: swatch }} />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            <div className="sectionLabel">Background scene</div>
            <div className="scenes scenesGrid">
              {[
                ["studio", "Sand"],
                ["tide", "Tide"],
                ["summit", "Summit"],
                ["erg", "Erg"],
                ["fjord", "Fjord"],
                ["orbit", "Orbit"],
                ["shrine", "Shrine"],
                ["caldera", "Caldera"],
                ["karst", "Karst"],
              ].map(([scene, name]) => (
                <button
                  key={scene}
                  className={scene}
                  aria-pressed={(prefs.scene || "studio") === scene}
                  onClick={() => change({ scene })}
                >
                  <span>{name}</span>
                </button>
              ))}
            </div>
            {SCENERY_ORDER.includes(prefs.scene) ? (
              <>
                <div className="sectionLabel">Live rendering</div>
                <div className="row wrap">
                  {[
                    ["eco", "Eco · 30 fps"],
                    ["auto", "Fluid · 60 fps"],
                    ["high", "Cinema · 60 fps"],
                  ].map(([quality, label]) => (
                    <button
                      key={quality}
                      aria-pressed={(prefs.quality || "auto") === quality}
                      className={
                        "secondary " +
                        ((prefs.quality || "auto") === quality ? "active" : "")
                      }
                      onClick={() => change({ quality })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="sceneHelp">
                  Fluid frame pacing across welcome, conversations, and
                  unfocused windows. Resolution adapts automatically; local GPU
                  jobs and minimized windows pause rendering.
                </p>
                <div className="sectionLabel">
                  Animation speed ·{" "}
                  {Number(prefs.animSpeed ?? 1)
                    .toFixed(2)
                    .replace(/\.00$/, "")}
                  ×
                </div>
                <input
                  type="range"
                  aria-label="Animation speed"
                  min="0.25"
                  max="2"
                  step="0.25"
                  value={prefs.animSpeed ?? 1}
                  onChange={(e) =>
                    change({ animSpeed: Number(e.target.value) })
                  }
                />
                <div className="sectionLabel">
                  Transcript opacity · {prefs.chatOpacity ?? 86}%
                </div>
                <input
                  type="range"
                  aria-label="Transcript opacity"
                  min="50"
                  max="100"
                  value={prefs.chatOpacity ?? 86}
                  onChange={(e) =>
                    change({ chatOpacity: Number(e.target.value) })
                  }
                />
                <div className="sectionLabel">
                  Background blur · {prefs.bgBlur ?? 0}px
                </div>
                <input
                  type="range"
                  aria-label="Background blur"
                  min="0"
                  max="20"
                  step="2"
                  value={prefs.bgBlur ?? 0}
                  onChange={(e) => change({ bgBlur: Number(e.target.value) })}
                />
              </>
            ) : null}

            <div className="sectionLabel">Chat typography</div>
            <div className="row wrap">
              {[
                ["Inter", "Inter"],
                ["Manrope", "Manrope"],
                ["Space Grotesk", "Space Grotesk"],
                ["Source Serif 4", "Source Serif"],
                ["Newsreader", "Newsreader"],
                ["Mono", "JetBrains Mono"],
              ].map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={
                    "secondary " +
                    ((prefs.font || "Inter") === id ? "active" : "")
                  }
                  onClick={() => change({ font: id })}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="sectionLabel">
              Chat text size · {prefs.fontSize ?? 15}px
            </div>
            <input
              aria-label="Chat text size"
              type="range"
              min="13"
              max="18"
              step="0.5"
              value={prefs.fontSize ?? 15}
              onChange={(e) => change({ fontSize: Number(e.target.value) })}
            />
            <div className="sectionLabel">Reading density</div>
            <div className="row">
              {[
                ["compact", "Compact"],
                ["balanced", "Balanced"],
                ["relaxed", "Relaxed"],
              ].map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={
                    "secondary " +
                    ((prefs.density || "balanced") === id ? "active" : "")
                  }
                  onClick={() => change({ density: id })}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="sectionLabel">Chat layout &amp; surface</div>
            <div className="stat">
              <span>Message style</span>
              <div className="row" style={{ gap: 4 }}>
                {[
                  ["editorial", "CLI"],
                  ["cards", "Cards"],
                  ["minimal", "Minimal"],
                ].map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={
                      "secondary " +
                      ((prefs.msgStyle || "editorial") === id ? "active" : "")
                    }
                    onClick={() => change({ msgStyle: id })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="stat">
              <span>Conversation width</span>
              <div className="row" style={{ gap: 4 }}>
                {[
                  ["narrow", "Narrow"],
                  ["standard", "Standard"],
                  ["wide", "Wide"],
                  ["full", "Full"],
                ].map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={
                      "secondary " +
                      ((prefs.wideChat
                        ? "full"
                        : prefs.chatWidth || "standard") === id
                        ? "active"
                        : "")
                    }
                    onClick={() =>
                      change({ chatWidth: id, wideChat: id === "full" })
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="stat">
              <span>Corner roundness</span>
              <div className="row" style={{ gap: 4 }}>
                {[
                  ["sharp", "Sharp"],
                  ["subtle", "Subtle"],
                  ["rounded", "Rounded"],
                ].map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={
                      "secondary " +
                      ((prefs.radius || "subtle") === id ? "active" : "")
                    }
                    onClick={() => change({ radius: id })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="sectionLabel">
              Interface scale · {Math.round(prefs.zoom * 100)}%
            </div>
            <input
              aria-label="Interface scale"
              type="range"
              min="0.8"
              max="1.3"
              step="0.05"
              value={prefs.zoom}
              onChange={(e) => change({ zoom: Number(e.target.value) })}
            />

            <div className="sectionLabel">Chat &amp; window toggles</div>
            <div className="stat">
              <span>
                Color-coded tools &amp; vendor accents
                <small>
                  Adds subtle color cues to tool bars and model badges.
                </small>
              </span>
              <Toggle
                label="Color-coded tools and vendor accents"
                value={prefs.colorAccents !== false}
                onChange={(colorAccents) => change({ colorAccents })}
              />
            </div>
            <div className="stat">
              <span>
                Compact tool summaries
                <small>
                  Group finished tool calls into a single collapsible bar per
                  turn.
                </small>
              </span>
              <Toggle
                label="Compact tool summaries"
                value={prefs.compactTools !== false}
                onChange={(compactTools) => change({ compactTools })}
              />
            </div>
            <div className="stat">
              <span>Show timestamps &amp; token counts</span>
              <Toggle
                label="Show timestamps and token counts"
                value={prefs.showMeta !== false}
                onChange={(showMeta) => change({ showMeta })}
              />
            </div>
            <div className="stat">
              <span>
                Close to tray
                <small>
                  Use Quit in the tray menu to exit or install updates.
                </small>
              </span>
              <Toggle
                label="Close to tray"
                value={!!prefs.backgroundMode}
                onChange={(backgroundMode) => change({ backgroundMode })}
              />
            </div>
            <div className="stat">
              <span>Reduce motion</span>
              <Toggle
                label="Reduce motion"
                value={prefs.reduce}
                onChange={(reduce) => change({ reduce })}
              />
            </div>
            <div className="stat">
              <span>
                Keep the background animating when unfocused
                <small>
                  Smooth frame rate even behind other windows with no focus
                  flicker. Minimized windows still pause.
                </small>
              </span>
              <Toggle
                label="Keep animating in the background"
                value={prefs.live !== false}
                onChange={(live) => change({ live })}
              />
            </div>

            <div
              className="row"
              style={{ marginTop: 18, justifyContent: "flex-end" }}
            >
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  change({
                    theme: "dark",
                    accent: "ember",
                    scene: "studio",
                    quality: "auto",
                    animSpeed: 1,
                    chatOpacity: 86,
                    bgBlur: 0,
                    font: "Inter",
                    fontSize: 15,
                    density: "balanced",
                    msgStyle: "editorial",
                    chatWidth: "standard",
                    wideChat: false,
                    radius: "sharp",
                    zoom: 1,
                    colorAccents: true,
                    compactTools: true,
                    showMeta: true,
                    reduce: false,
                    live: true,
                  })
                }
              >
                Reset appearance to defaults
              </button>
            </div>
          </>
        )}
        {page === "Quality Lab" && <QualityLabPanel />}
        {error && (
          <p className="warning" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer className="modalFoot">
        <small>Workspace {system.version} · saved locally</small>
        <button className="primary" onClick={close}>
          Done
        </button>
      </footer>
    </Dialog>
  );
}
