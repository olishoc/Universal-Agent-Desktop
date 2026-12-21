import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useCallback,
  useMemo,
} from "react";
import { usageTotals } from "./usage.mjs";
import { createRoot } from "react-dom/client";
import {
  Plus,
  Search,
  PanelLeft,
  PanelRight,
  ChevronsLeftRight,
  Settings2,
  Library,
  FolderOpen,
  ChevronDown,
  ArrowUp,
  ArrowDown,
  ArrowUpRight,
  Paperclip,
  Square,
  MessageSquare,
  Code2,
  Compass,
  Brain,
  Users,
  GitCompare,
  GitFork,
  FileDown,
  Ellipsis,
  Pin,
  Archive,
  ArchiveRestore,
  Pencil,
  X,
  BookOpen,
  FileText,
  Image,
  Layers3,
  Cpu,
  RefreshCw,
  SlidersHorizontal,
  TriangleAlert,
  ShieldCheck,
  Folder,
  Trash2,
  TerminalSquare,
  Lightbulb,
  ListChecks,
  ScanSearch,
  Feather,
  Keyboard,
  NotebookPen,
  Clock3,
  Settings,
  FileCode2,
  SendHorizontal,
  Zap,
} from "lucide-react";
import {
  api,
  IconButton,
  Transcript,
  Dialog,
  Picker,
  baseName,
  relative,
  pretty,
  number,
  Diff,
  renderBase,
} from "./components";
import { Inspector, Settings as SettingsView } from "./panels";
import "./style.css";
import { useJobs } from "./jobs";
import {
  Connections,
  Dock,
  Activity,
  Deck,
  Readout,
  vendorOf,
  refreshQuota,
} from "./workspace";
import {
  hibernationState,
  hasLocalGpuJob,
  sceneryBudget,
} from "./hibernate.mjs";
import { Globe, Blocks, Workflow, Sparkles, RotateCcw } from "lucide-react";
import "./light.css";
import "./finish.css";
import "./focus.css";
import "./atelier.css";
import "./fulgurite.css";
import "./fulgurite-chrome.css";
import "./polish.css";
import { Label, Mark, Strike, Folio, Placard, useShape } from "./Fulgurite";
import { sandURL } from "./fulgurite/ground.mjs";

import {
  Landscape,
  SceneControls,
  SCENERY_ORDER,
  LEGACY_SCENES,
} from "./horizon/Landscape";
import { documentFile, attachmentPrompt } from "./documents.js";
import { effortFor, presetFor } from "./effort.mjs";
import { withEfforts, rankedModels, noteUse } from "./model-picker.mjs";
import { contextUsage } from "./session-view.mjs";
import { RunPulse } from "./optics";
import { useSupergoals, SupergoalStrip, SupergoalDialog } from "./supergoals";
import { verdict } from "./supergoal.mjs";
import { wakeConfig } from "./tasks.mjs";
import { TeamDialog, Reports, defaultsFor, modeName } from "./crew";
import { InlineTaskBar } from "./in-chat-tasks";
import { ModelTunerDialog, latestSpeedFrom } from "./model-tuner";
import { Target, Download } from "lucide-react";
import { PopoutView } from "./popout";
import { SessionList } from "./sidebar";
const continuePrompt = (error) =>
  `Continue from where the conversation stopped${error ? ` (the last turn failed: ${error.slice(0, 240)})` : ""}. First check the current state of the files and what was already done, then carry on with the most recent unfinished request without redoing completed work.`;

const modes = {
  chat: {
    icon: MessageSquare,
    name: "Chat",
    sub: "Conversation only · no tools",
  },
  plan: {
    icon: Compass,
    name: "Plan",
    sub: "Inspect project files, no shell or file edits",
  },
  code: {
    icon: Code2,
    name: "Code",
    sub: "Edit files and run commands · full access unless the shield is on",
  },
};
const presets = [
  {
    title: "Explore a project",
    icon: ScanSearch,
    mode: "plan",
    text: "Explore this project without making changes. Map its architecture, key entry points, build commands, and the best place to start. Cite the files you inspect.",
  },
  {
    title: "Plan a feature",
    icon: ListChecks,
    mode: "plan",
    text: "Help me design a feature. Inspect the relevant code, identify constraints, and propose a staged implementation with tests. Ask about ambiguous requirements before making assumptions.\n\nFeature: ",
  },
  {
    title: "Fix a bug",
    icon: FileCode2,
    mode: "code",
    text: "Investigate the following issue. Find the root cause, propose the smallest safe fix, and verify it with a regression test.\n\nIssue: ",
  },
  {
    title: "Review changes",
    icon: GitCompare,
    mode: "plan",
    text: "Review the following changes. Prioritize correctness and missing test coverage. Report concrete findings with locations, severity and suggested fixes.\n\n",
  },
  {
    title: "Simplify code",
    icon: Feather,
    mode: "code",
    text: "Simplify the following code without changing its public behavior. Focus on readability, remove duplication, and validate with existing tests.\n\n",
  },
  {
    title: "Write a handoff",
    icon: NotebookPen,
    mode: "chat",
    text: "Write a concise handoff for another engineer: decisions, files changed, tests run, outstanding risks, and next steps. Distinguish confirmed facts from assumptions.",
  },
  {
    title: "Compare approaches",
    icon: Lightbulb,
    mode: "chat",
    text: "Compare three approaches to this problem. Evaluate trade-offs, cost, reversibility, and failure modes. End with one recommendation.\n\n",
  },
];
const shortcuts = [
  ["/continue", "Continue the interrupted turn"],
  ["/goal", "Normal goal: finish and verify in rounds", "supergoal"],
  [
    "/explore",
    "Persistent explorer: never stop, keep trying new angles",
    "explore",
  ],
  [
    "/supergoal",
    "Work toward a goal in rounds, across usage limits",
    "supergoal",
  ],
  ["/model", "Choose model", "models"],
  ["/terminal", "Open shell"],
  ["/browser", "Preview a page"],
  ["/connections", "Apps and services", "connections"],
  ["/plan", "Inspect without editing"],
  ["/code", "Use all coding tools"],
  ["/chat", "Disable all tools"],
  ["/team", "Manage reviewers"],
  ["/memory", "Project notes"],
  ["/prompts", "Open prompt library", "library"],
  ["/compact", "Summarize older messages", "compact"],
  ["/fast", "Switch to fast, low-usage model/effort"],
  ["/balanced", "Switch to balanced model/effort"],
  ["/deep", "Switch to deep reasoning model/effort"],
  ["/hibernate", "Hibernate now and unload idle local model"],
  ["/settings", "Connect providers", "settings"],
  ["/help", "Keyboard shortcuts", "keys"],
];
const defaults = {
  theme: "dark",
  ask: false,
  font: "Inter",
  palette: "aurora",
  accent: "ember",
  web: true,
  zoom: 1,
  fontSize: 15,
  density: "balanced",
  msgStyle: "editorial",
  chatWidth: "standard",
  radius: "sharp",
  animSpeed: 1,
  bgBlur: 0,
  showMeta: true,
  colorAccents: true,
  compactTools: true,
  enterToSend: true,
  autoScroll: true,
  notify: false,
  serif: false,
  reduce: false,
  live: true,
  quality: "auto",
  drafts: true,
  hibernate: true,
  instructions: "",
  level: "auto",
  mode: "code",
};
const read = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem("pi:" + key)) ?? fallback;
  } catch {
    return fallback;
  }
};
function persist(key, value) {
  try {
    if (value === undefined) localStorage.removeItem("pi:" + key);
    else localStorage.setItem("pi:" + key, JSON.stringify(value));
  } catch {
    window.dispatchEvent(new Event("storagefull"));
  }
}
function useSaved(key, initial) {
  const [value, set] = useState(() => {
    const saved = read(key, initial);
    if (key !== "prefs") return saved;
    const scene = LEGACY_SCENES[saved.scene] || saved.scene;
    return {
      ...defaults,
      ...saved,
      ...(scene ? { scene } : {}),
      ...(saved.ask === undefined ? { mode: "code", theme: "dark" } : {}),
    };
  });
  return [
    value,
    (next) => {
      persist(key, next);
      set(next);
    },
  ];
}
const clean = (e) =>
  String(e?.message || e).replace(
    /^Error invoking remote method .*?: Error: /,
    "",
  );
const empty = { rows: [], title: "New session" };
const NONE = [];
// Handlers that keep one identity for the life of the window but always run the latest closure.
// Memoized panels can then ignore keystrokes.
function useHandlers(latest) {
  const ref = useRef(latest);
  useLayoutEffect(() => {
    ref.current = latest;
  });
  return useMemo(
    () =>
      Object.fromEntries(
        Object.keys(latest).map((k) => [
          k,
          (...args) => ref.current[k](...args),
        ]),
      ),
    [],
  );
}
const newProject = { agents: [], notes: [], useMemory: true };
function projectPath(p, backend) {
  if (backend !== "wsl") return p;
  if (/^[a-z]:\\/i.test(p))
    return "/mnt/" + p[0].toLowerCase() + p.slice(2).replaceAll("\\", "/");
  return p
    .replace(/^\\\\(?:wsl\$|wsl\.localhost)\\[^\\]+/i, "")
    .replaceAll("\\", "/");
}
// biome-ignore lint/complexity/noExcessiveLinesPerFunction: grandfathered, to be split
function App() {
  const [prefs, setPrefs] = useSaved("prefs", defaults),
    [backend, setBackend] = useSaved("backend", "native"),
    [pins, setPins] = useSaved("pins", []),
    [archived, setArchived] = useSaved("archived", []),
    [templates, setTemplates] = useSaved("templates", []);
  const [system, setSystem] = useState({}),
    [info, setInfo] = useState(),
    [connection, setConnection] = useState("starting"),
    [problem, setProblem] = useState("");
  const [history, setHistory] = useState([]),
    [baseSession, setCurrent] = useState(empty),
    [project, setProject] = useState(newProject),
    [cwd, setCwd] = useState(""),
    [selected, setSelected] = useState(""),
    [mode, setMode] = useState(prefs.mode),
    [level, setLevel] = useState(prefs.level);
  const [sidebar, setSidebar] = useState(true),
    [tab, setTab] = useState(() => read("inspectorTab", "")),
    [modal, setModal] = useState(null),
    [staged, setStaged] = useState(null),
    [localPatch, setLocalPatch] = useState(null),
    [updateInfo, setUpdateInfo] = useState(null),
    [powerAction, setPowerAction] = useState(""),
    [toast, setToast] = useState(""),
    [warmCli, setWarmCli] = useState(0),
    [error, setError] = useState(""),
    [focused, setFocused] = useState(false),
    [showArchived, setShowArchived] = useState(false),
    [showTests, setShowTests] = useState(false),
    [filter, setFilter] = useState(false);
  const [slashIndex, highlight] = useState(0);
  const [text, setText] = useState(""),
    [files, setFiles] = useState([]),
    [reading, setReading] = useState(""),
    [dock, setDock] = useState(""),
    [terminal, setTerminal] = useState(null),
    [browserUrl, setBrowserUrl] = useState(""),
    [access, setAccess] = useState({}),
    [team, setTeam] = useState(""),
    [approvals, setApprovals] = useState([]),
    [loginTask, setLoginTask] = useState(""),
    [auth, setAuth] = useState(),
    [login, setLogin] = useState(false),
    [find, setFind] = useState(null),
    [atBottom, setAtBottom] = useState(true),
    [flash, setFlash] = useState(0),
    [memCount, setMemCount] = useState(0);
  const attachmentJob = useRef(null);
  const input = useRef(),
    fileInput = useRef(),
    scroll = useRef(),
    timer = useRef(),
    draftTimer = useRef(),
    follow = useRef(true),
    requestId = useRef(0),
    draftId = useRef("");
  const change = (patch) => setPrefs({ ...prefs, ...patch });
  const model = info?.models.find((m) => m.key === selected),
    Mode = modes[mode].icon;
  const [shipDefault, saveShip] = useSaved("defaultAdvisor", true);
  // What this view uses. Only an explicit choice changes the default for later sessions.
  const [orchestration, setOrchestration] = useState(shipDefault);
  const chooseShip = (on) => {
    saveShip(on);
    setOrchestration(on);
  };
  const [savedCrew, saveCrew] = useSaved("teamRoutes", null);
  const [liveCrew, setLiveCrew] = useState(null);
  const crew = useMemo(() => {
    const base =
      liveCrew || savedCrew || defaultsFor(info?.models || [], selected);
    return base?.strategy === "auto" ? base : { ...base, strategy: "auto" };
  }, [liveCrew, savedCrew, info?.models, selected]);
  const [autoSupervisor, setAutoSupervisor] = useSaved(
    "supervisorEveryTurn",
    false,
  );
  const supervisor = info?.models.find(
    (m) => m.key === team && m.key !== selected,
  );
  const canSupervise = !!model && mode !== "chat";
  useEffect(() => {
    if (
      team &&
      (!canSupervise || !supervisor || (model?.cli && !autoSupervisor))
    )
      setTeam("");
  }, [team, canSupervise, supervisor, model?.cli, autoSupervisor]);
  function chooseSupervisor() {
    if (busy) return toastMsg("Wait for the current turn to finish.");
    if (!canSupervise) return toastMsg("Choose a lead in Plan or Code first.");
    show("supervisor");
  }
  function quickStartGoal() {
    const existing = supergoals.goals.find(
      (g) => g.id && g.id === current.id && g.state !== "done",
    );
    if (existing) {
      if (existing.state === "paused" || existing.state === "blocked") {
        supergoals.resume?.(existing.key);
        toastMsg("Goal resumed");
      } else {
        supergoals.pause?.(existing.key, () => stopGoal(existing));
        toastMsg("Goal paused · click Target to resume");
      }
      return;
    }
    const lastUser =
      current.rows
        ?.findLast?.((r) => r.role === "user" && r.body?.trim())
        ?.body?.trim() || "";
    const goalText = text.trim() || lastUser;
    if (!goalText) {
      input.current?.focus();
      toastMsg("Type your goal, then click Target");
      return;
    }
    if (!model) return show(info.models.length ? "models" : "settings");
    if (mode === "chat") setMode("code");
    if (!orchestration) setOrchestration(true);
    const cfg = {
      goal: goalText,
      id: current.id || undefined,
      cwd: current.cwd || cwd,
      model: selected,
      level: effortFor(model, level, goalText, current.rows),
      fallback: null,
      resumeAt: null,
      stopAt: null,
      pause: 0,
      retry: 20,
      persistent: true,
      maxRounds: 0,
      orchestration: true,
      crew: { ...crew, strategy: "auto" },
      autoSupervisor,
      supervisor:
        (!model.cli || autoSupervisor) && supervisor?.key !== selected
          ? supervisor?.key
          : undefined,
      mode: "code",
    };
    supergoals.start(cfg);
    if (text.trim()) updateDraft("");
    toastMsg("Goal on · " + goalText.slice(0, 48));
  }
  const dark =
    prefs.theme === "dark" || (prefs.theme === "system" && system.dark);
  function openDock(kind, url = "", cli = "") {
    if (kind === "terminal" && (!terminal || cli || terminal.cwd !== cwd)) {
      setTerminal({ cwd, stamp: Date.now() });
      setLoginTask(cli);
    }
    if (kind === "browser" && url) setBrowserUrl({ href: url });
    setTab("");
    setDock(kind);
  }
  const toastMsg = useCallback((msg, ms = 3600) => {
    setToast(msg);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(""), ms);
  }, []);
  const fail = (e) => toastMsg(clean(e));
  const close = () => {
    if (login) api("loginAnswer", {});
    setModal(null);
  };
  const show = (type, params = {}) => setModal({ type, ...params });
  const update = (patch) => {
    const next = { ...project, ...patch };
    setProject(next);
    persist("project:" + backend + ":" + cwd, next);
  };
  const putCard = (item) => {
    const { rows, usage, ...entry } = item;
    if (rows) {
      const last = rows.at(-1);
      entry.provider =
        rows.findLast((r) => r.role === "assistant" && r.provider)?.provider ||
        entry.provider ||
        "";
      entry.stalled =
        last && (last.role === "user" || last.role === "toolResult")
          ? { waiting: true }
          : last?.role === "assistant" && last.error
            ? { error: last.error }
            : null;
    }
    setHistory((prev) => [entry, ...prev.filter((i) => i.id !== item.id)]);
  };
  const usageKey = "modelsUsed:" + backend;
  const modelStats = () => read(usageKey, { recent: [], counts: {} });
  useEffect(() => {
    persist("inspectorTab", tab);
  }, [tab]);
  const jobs = useJobs({
    scheduleWake: (config) => supergoals.start(config),
    models: info?.models,
    recordUse: (key) => persist(usageKey, noteUse(modelStats(), key)),
    setCurrent,
    putCard,
    toastMsg,
    setError,
    notify: prefs.notify,
    draftId,
    backend,
    persist,
    restoreDraft: (txt, attached) => {
      if (txt) updateDraft(text ? txt + "\n\n" + text : txt);
      if (attached?.length)
        setFiles((prev) => [...attached, ...prev].slice(0, 12));
    },
  });
  const active = jobs.active,
    busy = !!active,
    current = active?.snapshot || baseSession,
    status = active?.status,
    stream = active?.stream || "",
    reviews = active?.reviews || {},
    tools = active?.tools || NONE,
    queues = active?.queues || NONE,
    forced = active?.forced || null,
    stop = () => jobs.stop();
  // Supergoal rounds reuse the normal run path with explicit options; see ui/supergoals.jsx.
  async function runRound(goal, prompt, key, canLaunch) {
    const chosen = info?.models.find((m) => m.key === key);
    if (!chosen) return { error: "Model " + key + " is not connected" };
    let base = { rows: [], title: goal.goal.slice(0, 90) };
    if (goal.id) {
      try {
        base = await api("load", { id: goal.id, limit: 80 });
      } catch (e) {
        return { error: e.message };
      }
    }
    if (!canLaunch()) return { cancelled: true };
    const proj = read("project:" + backend + ":" + goal.cwd, newProject);
    const effort = effortFor(chosen, goal.level, goal.goal, base.rows);
    const opts = {
      id: goal.id,
      cwd: goal.cwd,
      mode: goal.mode || "code",
      model: key,
      level: effort,
      adaptive: goal.level === "auto",
      lean: prefs.lean !== false,
      optimize: prefs.optimize !== false,
      jobCheck: !!goal.jobLog,
      jobWake: !goal.oneShot && !chosen.cli && prefs.jobWake !== false,
      overlap: !goal.oneShot && !chosen.cli && prefs.jobWake !== false,
      simulation: goal.simulation,
      simulations: goal.simulations,
      ask: prefs.ask === true || goal.ask === true,
      orchestration: !!goal.orchestration,
      crew: goal.crew,
      autoSupervisor: goal.autoSupervisor,
      northStar: goal.northStar || goal.goal,
      goalRound: goal.oneShot ? 0 : goal.round,
      supervisor:
        (!chosen.cli || goal.autoSupervisor) && goal.supervisor !== key
          ? goal.supervisor
          : undefined,
      agents: proj.agents,
      prompt,
      images: [],
      web: prefs.web !== false,
      google: access.google,
      window: !!access.window,
      browser: false,
      autoMemory: proj.useMemory,
      memory: proj.useMemory ? proj.notes.join("\n\n") : "",
      instructions: prefs.instructions,
      compact: false,
    };
    // Shown live only when you are already looking at that session and nothing else runs.
    const foreground =
      !jobs.active &&
      (goal.id
        ? current.id === goal.id
        : goal.round === 1 &&
          !current.id &&
          !current.rows.length &&
          goal.cwd === cwd &&
          !goal.resumeAt);
    return jobs.launch(base, opts, null, {
      background: !foreground,
      tag: goal.key,
    });
  }
  const supergoals = useSupergoals({
    backend,
    ready: connection === "ready" && !!info,
    runRound,
    notify: (title, body) =>
      api("notify", { title, body, always: true }).catch(() => {}),
  });
  const stopGoal = (g) => {
    const j = jobs.all.find((x) => x.tag === g.key);
    if (j) jobs.stop(j);
  };
  const openGoal = (g) => {
    const j = jobs.all.find((x) => x.tag === g.key);
    if (j) {
      resetView(j.snapshot, j.opts.cwd);
      jobs.focus(j);
      setSelected(j.opts.model);
      setLevel(j.opts.adaptive ? "auto" : j.opts.level);
      setMode(j.opts.mode);
      setTeam(j.opts.supervisor || "");
      setOrchestration(!!j.opts.orchestration);
      setLiveCrew(j.opts.crew || null);
    } else if (g.id) open({ id: g.id });
  };
  const [clock, setClock] = useState(Date.now());
  const [hibernating, setHibernating] = useState(false);
  const [manualHibernating, setManualHibernating] = useState(false);
  const manualSleep = useRef(false);
  const lastActivity = useRef(Date.now());
  const activeCount = jobs.all.length;
  const prevActive = useRef(0);
  useEffect(() => {
    if (prevActive.current > 0 && activeCount === 0) refreshQuota();
    prevActive.current = activeCount;
  }, [activeCount]);
  useEffect(() => {
    if (connection === "ready" && info)
      api("hibernate", {
        idleMinutes: prefs.hibernate !== false ? 8 : 0,
      }).catch(() => {});
  }, [connection, info, prefs.hibernate]);
  useEffect(() => {
    let timer = null;
    const evaluate = () => {
      clearTimeout(timer);
      timer = null;
      const st = hibernationState({
        enabled: prefs.hibernate !== false,
        activeJobs: activeCount,
        hidden: document.hidden,
        focused: document.hasFocus(),
        sinceActivity: Date.now() - lastActivity.current,
        manual: manualSleep.current,
      });
      setHibernating((prev) => {
        if (prev && !st.sleeping) setClock(Date.now());
        return st.sleeping;
      });
      if (st.nextCheckMs != null) timer = setTimeout(evaluate, st.nextCheckMs);
    };
    const touch = () => {
      manualSleep.current = false;
      setManualHibernating(false);
      lastActivity.current = Date.now();
      evaluate();
    };
    const onVis = () => {
      if (!document.hidden) {
        manualSleep.current = false;
        setManualHibernating(false);
      }
      lastActivity.current = Date.now();
      evaluate();
    };
    evaluate();
    addEventListener("pointerdown", touch, { passive: true });
    addEventListener("keydown", touch, { passive: true });
    addEventListener("focus", touch);
    addEventListener("blur", evaluate);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearTimeout(timer);
      removeEventListener("pointerdown", touch);
      removeEventListener("keydown", touch);
      removeEventListener("focus", touch);
      removeEventListener("blur", evaluate);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [prefs.hibernate, activeCount]);
  const hibernateNow = useCallback(() => {
    if (activeCount > 0)
      return toastMsg("Finish active tasks before hibernating");
    manualSleep.current = true;
    setManualHibernating(true);
    setHibernating(true);
    api("hibernate", { unloadLocal: true, closeCli: true })
      .then((r) => {
        const parts = ["Hibernating"];
        if (r?.closedCli) parts.push(`closed ${r.closedCli} warm CLI`);
        if (r?.unloaded) parts.push(`unloaded ${r.unloaded.split("/").pop()}`);
        toastMsg(parts.join(" · "));
      })
      .catch(() => toastMsg("Hibernating"));
  }, [activeCount, toastMsg]);
  useEffect(() => {
    if (hibernating) return;
    const t = setInterval(() => {
      if (!document.hidden) setClock(Date.now());
    }, 30000);
    return () => clearInterval(t);
  }, [hibernating]);
  const welcome = !busy && !current.rows.length;
  const scenery = SCENERY_ORDER.includes(prefs.scene);
  // Sessions that just finished stay warm for a minute: their glass is still cooling.
  const runningIds = jobs.all.map((j) => j.session).filter(Boolean);
  const [cooling, setCooling] = useState({});
  const wasRunning = useRef([]);
  useEffect(() => {
    const ended = wasRunning.current.filter((id) => !runningIds.includes(id));
    wasRunning.current = runningIds;
    if (!ended.length) return;
    const at = Date.now();
    setCooling((c) => ({
      ...c,
      ...Object.fromEntries(ended.map((id) => [id, at])),
    }));
    setTimeout(
      () =>
        setCooling((c) =>
          Object.fromEntries(
            Object.entries(c).filter(([, t]) => Date.now() - t < 60000),
          ),
        ),
      61000,
    );
  }, [runningIds.join("|")]);
  // The home screen shows the glass from the latest session in this project.
  const latest = useMemo(
    () =>
      history
        .filter((s) => s.cwd === cwd && !archived.includes(s.id))
        .sort((a, b) => b.modified - a.modified)[0],
    [history, cwd, archived],
  );
  const latestRunning = !!(latest && runningIds.includes(latest.id));
  const homeShape = useShape(
    welcome ? latest?.id : null,
    latest
      ? latestRunning
        ? Math.floor(latest.modified / 20000)
        : latest.modified
      : 0,
  );
  const accession = latest
    ? history.filter(
        (s) =>
          s.cwd === cwd &&
          (s.created || s.modified) <= (latest.created || latest.modified),
      ).length
    : 1;
  const currentItem = current.id
    ? history.find((s) => s.id === current.id)
    : null;
  const currentNumber = current.id
    ? currentItem
      ? history.filter(
          (s) =>
            s.cwd === currentItem.cwd &&
            (s.created || s.modified) <=
              (currentItem.created || currentItem.modified),
        ).length
      : history.filter((s) => s.cwd === (current.cwd || cwd)).length + 1
    : 0;
  // The strike plays once per house: again when the whole room changed (0.2.27).
  const [struck, setStruck] = useState(() => read("struck2", false));
  const collection = useMemo(() => {
    const mine = history
      .filter((s) => s.cwd === cwd)
      .sort((a, b) => (a.created || a.modified) - (b.created || b.modified));
    return mine.map((s, i) => ({ ...s, number: i + 1 })).reverse();
  }, [history, cwd]);
  const [cinema, setCinema] = useState(false);
  const [pausedScene, setPausedScene] = useState(false);
  const [sceneFallback, setSceneFallback] = useState(false);
  const [showDeck, setShowDeck] = useState(false);
  useEffect(() => {
    if (!welcome || !scenery || modal || approvals.length) setCinema(false);
  }, [welcome, scenery, modal, approvals.length]);
  renderBase.cwd = current.cwd || cwd;
  useEffect(() => {
    // Chat links: messages from the renderer pieces that live outside React state.
    const onToast = (e) => toastMsg(String(e.detail));
    const onBrowse = (e) => {
      const url = String(e.detail);
      openDock("browser", url);
    };
    addEventListener("pi:toast", onToast);
    addEventListener("pi:browse", onBrowse);
    const onGlobalPaste = (e) => {
      if (e.target?.closest?.("input,textarea")) return;
      const dt = e.clipboardData;
      const dropped = [...(dt?.files || [])];
      if (!dropped.length && dt?.items) {
        for (const item of dt.items) {
          if (item.kind === "file") {
            const f = item.getAsFile();
            if (f) dropped.push(f);
          }
        }
      }
      if (dropped.length) {
        e.preventDefault();
        attach(dropped);
        return;
      }
      const plain = dt?.getData?.("text/plain") || "";
      if (!plain) {
        api("clipboardImage")
          .then((img) => {
            if (!img?.data) return;
            setFiles((prev) =>
              prev.length >= 12
                ? (toastMsg("Attach up to 12 files per message"), prev)
                : [
                    ...prev,
                    {
                      name: img.name,
                      image: {
                        type: "image",
                        mimeType: img.mimeType,
                        data: img.data,
                      },
                    },
                  ],
            );
          })
          .catch(fail);
      }
    };
    addEventListener("paste", onGlobalPaste);
    return () => {
      removeEventListener("pi:toast", onToast);
      removeEventListener("pi:browse", onBrowse);
      removeEventListener("paste", onGlobalPaste);
    };
  }, [toastMsg]);
  const slash =
    !busy && /^\/\w*$/.test(text)
      ? shortcuts.filter(
          ([cmd]) => cmd.startsWith(text) && (cmd !== "/compact" || current.id),
        )
      : [];
  function chooseShortcut([cmd, , dialog]) {
    updateDraft("");
    if (dialog) show(dialog);
    else if (cmd === "/continue") resume();
    else if (cmd === "/fast" || cmd === "/balanced" || cmd === "/deep") {
      const p = presetFor(info?.models || [], selected, cmd.slice(1));
      if (p) {
        setSelected(p.model);
        setLevel(p.level);
        toastMsg(
          `${cmd.slice(1)} · ${p.model.split("/").pop()}${p.level && p.level !== "off" ? " · " + p.level : ""}`,
        );
      }
    } else if (cmd === "/hibernate") hibernateNow();
    else if (cmd === "/terminal" || cmd === "/browser") openDock(cmd.slice(1));
    else if (cmd === "/memory" || cmd === "/team")
      setTab(cmd === "/team" ? "Agents" : "Memory");
    else setMode(cmd.slice(1));
  }
  function updateDraft(value) {
    highlight(0);
    setText(value);
    if (prefs.drafts && draftId.current) {
      const key = draftId.current;
      clearTimeout(draftTimer.current);
      if (!value) persist(key, undefined);
      else draftTimer.current = setTimeout(() => persist(key, value), 250);
    }
  }
  function flushDraft() {
    clearTimeout(draftTimer.current);
    draftTimer.current = null;
    if (prefs.drafts && draftId.current)
      persist(draftId.current, text || undefined);
  }
  function loadDraft(item, where, engine) {
    clearTimeout(draftTimer.current);
    draftId.current = `draft:${engine}:${item.id || where}`;
    setText(prefs.drafts ? read(draftId.current, "") : "");
  }
  function resetView(item, where, engine = backend) {
    setCwd(where);
    setCurrent(item);
    setProject(read("project:" + engine + ":" + where, newProject));
    loadDraft(item, where, engine);
    attachmentJob.current = null;
    setReading("");
    setFiles([]);
    setError("");
    setFind(null);
    jobs.focus(null);
    setOrchestration(read("defaultAdvisor", true));
    setLiveCrew(null);
    follow.current = true;
    setAtBottom(true);
    persist("cwd:" + engine, where);
    setTimeout(() => input.current?.focus(), 50);
  }
  async function reload() {
    try {
      setHistory(await api("list"));
    } catch (e) {
      fail(e);
    }
  }
  async function connect(engine) {
    if (
      jobs.all.length ||
      login ||
      supergoals.goals.some((g) => g.state === "running")
    ) {
      toastMsg("Stop running sessions before switching engines");
      return;
    }
    setDock("");
    setTerminal(null);
    setAccess({});
    setBackend(engine);
    setConnection("starting");
    setProblem("");
    setHistory([]);
    setInfo(null);
    setModal(null);
    try {
      const data = await api("connect", { backend: engine });
      setInfo({ ...data, models: withEfforts(data.models) });
      const target = read("model:" + engine, data.preferred);
      const hasModel = (key) => data.models.some((m) => m.key === key);
      // Never redirect a saved local-only selection to a hosted provider.
      setSelected(
        hasModel(target)
          ? target
          : target?.startsWith("desktop-")
            ? ""
            : [data.preferred, "openai/gpt-6.3-astra"].find(hasModel) ||
              data.models[0]?.key ||
              "",
      );
      const folder = read("cwd:" + engine, data.base);
      const where =
        folder === data.base
          ? folder
          : await api("folder", { cwd: folder }).catch(() => data.base);
      resetView(empty, where, engine);
      setConnection("ready");
      reload();
      if (data.warning) toastMsg(data.warning);
    } catch (e) {
      setProblem(clean(e));
      setConnection("error");
    }
  }
  function selectModel(key) {
    if (active) {
      active.nextModel = key;
      jobs.updateQueued((o) => ({
        ...o,
        model: key,
        supervisor:
          (o.autoSupervisor || !info.models.find((m) => m.key === key)?.cli) &&
          key !== supervisor?.key
            ? supervisor?.key
            : undefined,
        orchestration: orchestration && o.mode !== "chat",
      }));
      toastMsg(
        "Model changed for the next message. The running turn keeps its model.",
      );
    }
    setSelected(key);
    persist("model:" + backend, key);
  }
  function onModels(list, provider) {
    setInfo((prev) => ({ ...prev, models: withEfforts(list) }));
    const choices = list.filter((m) => m.provider === provider);
    if (!choices.length) {
      toastMsg(
        "No models found for that provider. Check your Pi configuration.",
      );
      return;
    }
    selectModel(
      (choices.find((m) => m.id === "gpt-6.3-astra") || choices[0]).key,
    );
    show("models");
  }
  async function signIn() {
    setAuth({});
    setLogin(true);
    try {
      onModels(await api("signIn"), "openai");
    } finally {
      setLogin(false);
    }
  }
  useEffect(() => {
    const off = window.desktop.listen(({ event, data, runId }) => {
      switch (event) {
        case "theme":
          setSystem((prev) => ({ ...prev, dark: data }));
          break;
        case "approve":
          setApprovals((prev) => [...prev, { ...data, runId }]);
          break;
        case "answered":
          setApprovals((prev) => prev.filter((a) => a.id !== data));
          break;
        case "warmCli":
          setWarmCli(Number(data) || 0);
          break;
        case "models":
          setInfo((prev) =>
            prev ? { ...prev, models: withEfforts(data) } : prev,
          );
          break;
        case "memory":
          toastMsg(data, 15000);
          api("notify", { title: "Memory", body: data }).catch(() => {});
          break;
        case "offline":
          setWarmCli(0);
          setConnection("error");
          setProblem(data);
          setModal(null);
          break;
        case "auth":
          setAuth((prev) => ({ ...prev, ...data }));
          if (data.type === "auth_url")
            api("link", { url: data.url }).catch(fail);
          break;
        case "update":
          setUpdateInfo(data);
          if (data?.ready)
            api("stagedUpdate")
              .then(setStaged)
              .catch(() => {});
          break;
        case "localPatch":
          setLocalPatch(data);
          break;
        case "sessionTitle":
          if (data?.id && data?.title) {
            setHistory((h) =>
              h.map((it) =>
                it.id === data.id ? { ...it, title: data.title } : it,
              ),
            );
            setCurrent((c) =>
              c.id === data.id ? { ...c, title: data.title } : c,
            );
          }
          break;
        case "sessionFolder":
          if (data?.id) {
            setHistory((h) =>
              h.map((it) =>
                it.id === data.id
                  ? { ...it, folder: data.folder || undefined }
                  : it,
              ),
            );
            setCurrent((c) =>
              c.id === data.id ? { ...c, folder: data.folder || undefined } : c,
            );
          }
          break;
      }
    });
    const storageFull = () =>
      toastMsg("Local storage is full. Changes may not persist.");
    window.addEventListener("storagefull", storageFull);
    api("system").then((sys) => {
      setSystem(sys);
      connect(sys.windows ? backend : "native");
    });
    const checkUpdate = () => {
      api("stagedUpdate")
        .then(setStaged)
        .catch(() => {});
      api("localPatchStatus")
        .then(setLocalPatch)
        .catch(() => {});
    };
    checkUpdate();
    const updateTimer = setInterval(checkUpdate, 10 * 60e3);
    return () => {
      off();
      clearInterval(updateTimer);
      window.removeEventListener("storagefull", storageFull);
    };
  }, []);
  useEffect(() => {
    if (!prefs.drafts) {
      for (const k of Object.keys(localStorage))
        if (k.startsWith("pi:draft:")) localStorage.removeItem(k);
    }
  }, [prefs.drafts]);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = dark ? "dark" : "light";
    root.dataset.scene = prefs.scene || "studio";
    root.dataset.palette = prefs.palette || "aurora";
    root.dataset.accent = prefs.accent || "ember";
    root.dataset.density = prefs.density || "balanced";
    root.dataset.msgStyle = prefs.msgStyle || "editorial";
    root.dataset.radius = prefs.radius || "subtle";
    root.dataset.chatWidth = prefs.wideChat
      ? "full"
      : prefs.chatWidth || "standard";
    root.dataset.colorAccents = prefs.colorAccents === false ? "off" : "on";
    root.dataset.showMeta = prefs.showMeta === false ? "off" : "on";
    const fontMap = {
      Inter: 'Inter, system-ui, -apple-system, "Segoe UI", sans-serif',
      Manrope: "Manrope, Inter, system-ui, sans-serif",
      "Space Grotesk": '"Space Grotesk", Inter, system-ui, sans-serif',
      "Source Serif 4": '"Source Serif 4", Georgia, serif',
      Newsreader: "Newsreader, Georgia, serif",
      Mono: 'Mono, "JetBrains Mono", ui-monospace, monospace',
    };
    const chosenFont = fontMap[prefs.font] || fontMap.Inter;
    root.style.setProperty("--serif", chosenFont);
    root.style.setProperty(
      "--chat-size",
      `${Math.max(12, Math.min(20, Number(prefs.fontSize) || 15))}px`,
    );
    const blurPx = Math.max(0, Math.min(24, Number(prefs.bgBlur) || 0));
    root.style.setProperty("--bg-blur", `${blurPx}px`);
    root.dataset.bgBlur = blurPx > 0 ? "1" : "0";
    root.style.removeProperty("--ui");
    try {
      const sand = `url(${sandURL(dark, window.devicePixelRatio)})`;
      root.style.setProperty("--sand", sand);
      root.style.setProperty("--sand-plate", sand + " 0 0 / 160px");
    } catch {}
    api("theme", { dark: !!dark });
  }, [
    dark,
    prefs.scene,
    prefs.font,
    prefs.palette,
    prefs.accent,
    prefs.fontSize,
    prefs.density,
    prefs.msgStyle,
    prefs.radius,
    prefs.chatWidth,
    prefs.wideChat,
    prefs.colorAccents,
    prefs.showMeta,
    prefs.bgBlur,
  ]);
  useEffect(() => {
    api("zoom", { value: prefs.zoom });
  }, [prefs.zoom]);
  useLayoutEffect(() => {
    const s = scroll.current;
    if (prefs.autoScroll !== false && follow.current && s)
      s.scrollTop = s.scrollHeight;
  }, [
    current,
    stream,
    busy,
    tools,
    status,
    tab,
    prefs.wideChat,
    prefs.autoScroll,
  ]);
  useLayoutEffect(() => {
    const view = scroll.current;
    if (!view) return;
    const resize = new ResizeObserver(() => {
      if (follow.current) view.scrollTop = view.scrollHeight;
    });
    resize.observe(view);
    return () => resize.disconnect();
  }, [welcome, connection]);
  useEffect(() => {
    if (connection !== "ready" || !cwd) return;
    api("memory", { cwd }).then(
      (list) => setMemCount(list.length),
      () => setMemCount(0),
    );
  }, [cwd, connection, jobs.all.length]);
  const fresh = (where = cwd) => {
    requestId.current++;
    setMode(prefs.mode);
    setLevel(prefs.level);
    resetView(empty, where);
    setShowArchived(false);
  };
  const sessionCache = useRef(new Map());
  const prefetching = useRef(new Set());
  const cachePut = (key, data) => {
    const m = sessionCache.current;
    m.delete(key);
    m.set(key, data);
    if (m.size > 32) m.delete(m.keys().next().value);
  };
  const applyLoaded = (loaded) => {
    resetView(loaded, loaded.cwd);
    if (info.models.some((m) => m.key === loaded.model))
      setSelected(loaded.model);
    else if (loaded.model) {
      setSelected("");
      toastMsg("Previous model unavailable. Choose a model before sending.");
    }
    setLevel(prefs.level === "auto" ? "auto" : loaded.level || prefs.level);
  };
  const hover = useRef(0);
  const prefetch = (item) => {
    clearTimeout(hover.current);
    hover.current = setTimeout(() => prefetchNow(item), 90);
  };
  const prefetchNow = (item) => {
    if (!item?.id || jobs.lookup(item.id)) return;
    const key = `${item.id}@${item.modified || 0}`;
    if (sessionCache.current.has(key) || prefetching.current.has(key)) return;
    prefetching.current.add(key);
    api("load", { id: item.id, limit: 80 })
      .then((loaded) => cachePut(key, loaded))
      .catch(() => {})
      .finally(() => prefetching.current.delete(key));
  };
  async function open(item) {
    const token = ++requestId.current;
    const live = jobs.lookup(item.id);
    if (live) {
      resetView(live.snapshot, live.opts.cwd);
      jobs.focus(live);
      setMode(live.opts.mode);
      setSelected(live.nextModel || live.opts.model);
      setLevel(live.opts.adaptive ? "auto" : live.opts.level);
      setTeam(live.opts.supervisor || "");
      setOrchestration(!!live.opts.orchestration);
      setLiveCrew(live.opts.crew || null);
      return;
    }
    const key = `${item.id}@${item.modified || 0}`;
    const cached = sessionCache.current.get(key);
    if (cached) {
      applyLoaded(cached);
      return;
    }
    try {
      const loaded = await api("load", { id: item.id, limit: 80 });
      cachePut(key, loaded);
      if (token !== requestId.current) return;
      applyLoaded(loaded);
    } catch (e) {
      fail(e);
    }
  }
  const loadMore = async (all = false) => {
    if (!current.id || !current.truncated) return;
    const id = current.id;
    try {
      // Older rows come in pages; only a search needs the whole transcript.
      const more = await api(
        "load",
        all ? { id } : { id, limit: current.rows.length + 400 },
      );
      setCurrent((c) =>
        c.id === id
          ? {
              ...c,
              rows: more.rows,
              truncated: !!more.truncated,
              totalRows: more.totalRows || more.rows.length,
            }
          : c,
      );
    } catch (e) {
      fail(e);
    }
  };
  useEffect(() => {
    if (find !== null && current.truncated && !busy) loadMore(true);
  }, [find !== null, current.id, current.truncated]);
  async function fork(entry) {
    if (!current.id || busy) return;
    try {
      const next = await api("fork", { id: current.id, entry });
      putCard(next);
      resetView(next, next.cwd);
      toastMsg("Branch created · original unchanged");
    } catch (e) {
      fail(e);
    }
  }
  function compose(value, nextMode) {
    if (nextMode) setMode(nextMode);
    updateDraft(text ? text + "\n\n" + value : value);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(9999999, 9999999);
    });
  }
  function editNote(index, initial = "") {
    show("edit", {
      title: index === undefined ? "New project memory" : "Edit project memory",
      value: project.notes[index] || initial,
      multi: true,
      limit: 12000,
      save: (v) => {
        const notes = project.notes.slice();
        notes[index ?? notes.length] = v;
        if (notes.join("\n\n").length > 12000)
          throw Error("Project memory exceeds 12,000 characters.");
        update({ notes });
        setTab("Memory");
      },
    });
  }
  function rename(item) {
    show("edit", {
      title: "Rename session",
      value: item.title,
      save: async (title) => {
        await api("rename", { id: item.id, title });
        setHistory((h) =>
          h.map((it) => (it.id === item.id ? { ...it, title } : it)),
        );
        if (current.id === item.id) setCurrent((c) => ({ ...c, title }));
      },
    });
  }
  function archive(item) {
    setArchived(
      archived.includes(item.id)
        ? archived.filter((id) => id !== item.id)
        : [item.id, ...archived],
    );
    if (item.id === current.id) fresh();
  }
  function pin(item) {
    setPins(
      pins.includes(item.id)
        ? pins.filter((id) => id !== item.id)
        : [item.id, ...pins],
    );
  }
  async function exportChat() {
    const markdown = [
      "# " + current.title,
      ...current.rows
        .filter((r) => ["user", "assistant"].includes(r.role) && r.body)
        .map(
          (r) =>
            `## ${r.role === "user" ? "You" : r.model || "Assistant"}\n\n${r.body}`,
        ),
    ].join("\n\n");
    try {
      if (await api("export", { markdown })) toastMsg("Markdown exported");
    } catch (e) {
      fail(e);
    }
  }
  async function chooseFolder(p) {
    const path = projectPath(p, backend);
    const canonical = await api("folder", { cwd: path });
    fresh(canonical);
    setFilter(true);
  }
  async function pickFolder() {
    try {
      const p = await api("pick");
      if (p) {
        await chooseFolder(p);
        close();
      }
    } catch (e) {
      fail(e);
    }
  }
  async function attach(list) {
    if (attachmentJob.current)
      return toastMsg("Wait for the current document to finish.");
    const token = (attachmentJob.current = {});
    const progress = (value) => {
      if (attachmentJob.current === token) setReading(value);
    };
    try {
      const added = [];
      for (const file of list) {
        if (attachmentJob.current !== token) return;
        progress(file.name);
        if (files.length + added.length >= 12)
          throw Error("Attach up to 12 files per message");
        if (/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
          if (file.size > 5 * 1024 * 1024) throw Error("Image limit is 5 MiB");
          const data = await new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(r.result.split(",")[1]);
            r.onerror = reject;
            r.readAsDataURL(file);
          });
          added.push({
            name: file.name,
            image: { type: "image", mimeType: file.type, data },
          });
        } else {
          added.push(await documentFile(file, progress));
        }
      }
      if (attachmentJob.current === token)
        setFiles((prev) => [...prev, ...added]);
    } catch (e) {
      if (attachmentJob.current === token) fail(e);
    } finally {
      if (attachmentJob.current === token) {
        attachmentJob.current = null;
        setReading("");
      }
    }
  }
  async function send({
    compact = false,
    queued,
    using,
    session,
    where,
    force = false,
  } = {}) {
    if (attachmentJob.current && !queued) return toastMsg("Reading document…");
    if (
      !queued &&
      !compact &&
      /^\/(supergoal|goal|explore)(\s|$)/i.test(text.trim())
    ) {
      const m = text.trim().match(/^\/(supergoal|goal|explore)\s*([\s\S]*)$/i);
      show(m[1].toLowerCase() === "explore" ? "explore" : "supergoal", {
        goal: m[2].trim(),
        kind: m[1].toLowerCase(),
      });
      return;
    }
    const base = session || current,
      dir = where || cwd,
      proj =
        where && where !== cwd
          ? read("project:" + backend + ":" + where, newProject)
          : project;
    const chosen = using ? info.models.find((m) => m.key === using) : model;
    const attached = queued ? [] : files;
    if (busy && (compact || (!(queued || text).trim() && !attached.length)))
      return;
    if (!chosen) {
      show(info.models.length ? "models" : "settings");
      return;
    }
    const message = queued || text;
    if (!compact && !message.trim() && !attached.length) return;
    const images = compact
      ? []
      : attached.filter((f) => f.image).map((f) => f.image);
    if (
      attached.length > 12 ||
      images.reduce((n, i) => n + i.data.length, 0) > 20000000
    )
      return toastMsg(
        "Limit: 12 files and 15 MB of images per message. Remove some or send in batches.",
      );
    if (images.length && !chosen.vision) {
      toastMsg(
        chosen.cli
          ? "Save the image in the project and mention its path — CLI models read files."
          : "Choose a vision model or remove the image.",
      );
      return;
    }
    let prompt;
    try {
      prompt = attachmentPrompt(message, attached, chosen);
    } catch (e) {
      return toastMsg(e.message);
    }
    if (!compact && prompt.length > 350000) {
      toastMsg("Attachments and message exceed 350,000 characters.");
      return;
    }
    const effort = effortFor(
      chosen,
      level,
      message,
      base.rows,
      attached.length,
    );
    const opts = {
      id: base.id,
      cwd: dir,
      mode,
      model: chosen.key,
      jobWake: prefs.jobWake !== false && !chosen.cli && mode === "code",
      overlap:
        !where &&
        orchestration &&
        prefs.jobWake !== false &&
        !chosen.cli &&
        mode === "code",
      level: effort,
      adaptive: level === "auto",
      lean: prefs.lean !== false,
      optimize: prefs.optimize !== false,
      ask: prefs.ask === true,
      orchestration: !where && orchestration && mode !== "chat",
      crew: !where && orchestration ? crew : undefined,
      autoSupervisor,
      supervisor:
        !where &&
        !compact &&
        canSupervise &&
        (autoSupervisor || !chosen.cli) &&
        chosen.key !== supervisor?.key
          ? supervisor?.key
          : undefined,
      agents: proj.agents,
      prompt,
      images,
      web: prefs.web !== false,
      google: access.google,
      window: !!access.window,
      browser: access.browser && dock === "browser",
      autoMemory: proj.useMemory,
      memory: proj.useMemory ? proj.notes.join("\n\n") : "",
      instructions: prefs.instructions,
      compact,
    };
    if (busy) {
      const ok = force
        ? jobs.forceNow(prompt, opts, message, attached)
        : jobs.enqueue(prompt, opts, message, attached);
      if (ok && !queued) {
        updateDraft("");
        setFiles([]);
      }
      return;
    }
    requestId.current++;
    follow.current = true;
    setFind(null);
    setError("");
    if (!compact && !queued) {
      updateDraft("");
      setFiles([]);
    }
    setFlash((n) => n + 1);
    jobs.launch(base, opts, () => {
      if (!compact && !queued) {
        setText((prev) => (prev ? message + "\n" + prev : message));
        setFiles(attached);
      }
    });
  }
  const claudeChoice =
    info?.models.find((m) => m.key === "claude-code/claude-opus-5-6") ||
    info?.models.find((m) => m.key === "claude-code/opus") ||
    info?.models.find((m) => m.provider === "claude-code");
  const geminiChoice =
    info?.models.find((m) => m.key === "antigravity/gemini-4-neon-high") ||
    info?.models.find(
      (m) => m.provider === "antigravity" && /gemini/i.test(m.id),
    );
  const lastRow = current.rows.at(-1);
  const interrupted =
    !busy &&
    !!current.id &&
    !!lastRow &&
    (lastRow.role === "user" ||
      lastRow.role === "toolResult" ||
      (lastRow.role === "assistant" && !!lastRow.error));
  function resume(using) {
    if (busy) return;
    if (!current.id) {
      toastMsg("Open a session to continue it.");
      return;
    }
    if (using) selectModel(using);
    send({
      queued: continuePrompt(
        lastRow?.role === "assistant" ? lastRow.error : "",
      ),
      using: using || selected,
    });
  }
  async function continueSession(item, using) {
    try {
      const loaded = await api("load", { id: item.id, limit: 80 });
      resetView(loaded, loaded.cwd);
      const key =
        using ||
        (info.models.some((m) => m.key === loaded.model)
          ? loaded.model
          : selected);
      if (key) selectModel(key);
      const last = loaded.rows.at(-1);
      send({
        queued: continuePrompt(last?.role === "assistant" ? last.error : ""),
        using: key,
        session: loaded,
        where: loaded.cwd,
      });
    } catch (e) {
      fail(e);
    }
  }
  const continueBar = interrupted && (
    <div className="resumeBar">
      <span>
        <b>
          {lastRow.error
            ? "The last turn didn’t finish"
            : "Waiting for a reply"}
        </b>
        {lastRow.error
          ? lastRow.error.slice(0, 160)
          : "Pick up from the last message with any model."}
      </span>
      {model && (
        <button className="primary" onClick={() => resume()}>
          <RotateCcw /> Continue
        </button>
      )}
      {claudeChoice && claudeChoice.key !== selected && (
        <button
          className="vendorBtn claude"
          onClick={() => resume(claudeChoice.key)}
          title={claudeChoice.name}
        >
          Continue with Claude
        </button>
      )}
      {geminiChoice && geminiChoice.key !== selected && (
        <button
          className="vendorBtn gemini"
          onClick={() => resume(geminiChoice.key)}
          title={geminiChoice.name}
        >
          Continue with Gemini
        </button>
      )}
    </div>
  );
  function commandItems() {
    return [
      ["New session", Plus, () => fresh(), "Ctrl N"],
      ["Switch project", FolderOpen, () => show("folders")],
      ["Change model", Cpu, () => show("models")],
      ["Change permissions", ShieldCheck, () => show("mode")],
      ["Prompt library", Library, () => show("library")],
      ["Team and agents", Users, () => setTab("Agents")],
      ["Project memory", Brain, () => setTab("Memory")],
      ["View changes", GitCompare, () => setTab("Changes")],
      ["Settings", Settings2, () => show("settings"), "Ctrl ,"],
      ["Toggle sidebar", PanelLeft, () => setSidebar(!sidebar), "Ctrl B"],
      ["Keyboard shortcuts", Keyboard, () => show("keys")],
      ...(current.id
        ? [
            ["Rename session", Pencil, () => rename(current)],
            ["Branch session", GitFork, () => fork()],
            ["Export Markdown", FileDown, exportChat],
            [
              "Compact conversation · makes a model call",
              Layers3,
              () => show("compact"),
            ],
          ]
        : []),
    ].map(([label, icon, action, hint]) => ({ label, icon, action, hint }));
  }
  useEffect(() => {
    const key = (e) => {
      if (
        e.target.closest?.(".xterm") &&
        !((e.ctrlKey || e.metaKey) && ["`", ","].includes(e.key))
      )
        return;
      if (document.querySelector(".imageViewer[open]")) return;
      if (e.key === "Escape" && !modal && !approvals.length) {
        if (slash.length) updateDraft("");
        else if (find !== null) setFind(null);
        else if (busy) stop();
        else if (tab) setTab("");
        else input.current?.focus();
        return;
      }
      if (
        !(e.ctrlKey || e.metaKey) ||
        modal ||
        approvals.length ||
        connection !== "ready"
      )
        return;
      const fn = {
        k: () => show("search"),
        "`": () => (dock === "terminal" ? setDock("") : openDock("terminal")),
        n: () => fresh(),
        b: () => setSidebar(!sidebar),
        ",": () => show("settings"),
        f: () => !welcome && setFind(""),
        "/": () => show("keys"),
        l: () => input.current?.focus(),
        o: () => show("folders"),
        m: () => show("models"),
      }[e.key.toLowerCase()];
      if (fn) {
        e.preventDefault();
        fn();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const runningModel =
    info?.models.find((m) => m.key === active?.opts.model) || model;
  // Release 100% of the shared GPU while any local model, supervisor, or team worker runs.
  const reduceForLocal = prefs.reduce || hasLocalGpuJob(jobs.all);
  const liveBg = prefs.live !== false;
  const scenerySleep = liveBg ? manualHibernating : hibernating;
  const sceneryAnimates =
    scenery &&
    !prefs.reduce &&
    !scenerySleep &&
    !pausedScene &&
    sceneryBudget({
      hero: welcome || cinema,
      cinema,
      quality: prefs.quality || "auto",
      local: reduceForLocal && !prefs.reduce,
      chatOpacity: prefs.chatOpacity ?? 86,
    }).fps > 0;
  useEffect(() => {
    window.desktop
      ?.call("liveBackground", { on: liveBg && sceneryAnimates })
      .catch(() => {});
  }, [liveBg, sceneryAnimates]);
  const usage = useMemo(
    () => contextUsage(current, runningModel, busy),
    [current, runningModel, busy],
  );
  useEffect(() => {
    document.documentElement.dataset.scene = prefs.scene || "studio";
    document.documentElement.dataset.still = String(!!prefs.reduce);
  }, [prefs.scene, prefs.reduce]);
  useEffect(() => {
    api("backgroundMode", { enabled: !!prefs.backgroundMode }).catch(() => {});
  }, [prefs.backgroundMode]);
  const totals = useMemo(() => usageTotals(current.rows), [current.rows]);
  const latestSpeed = useMemo(
    () => latestSpeedFrom(active, current.rows),
    [active?.speed, current.rows],
  );
  const unarmedWait = useMemo(() => {
    if (busy || !current.id || !current.rows.length) return null;
    if (
      supergoals.goals.some(
        (g) =>
          g.id === current.id &&
          ["running", "ready", "sleeping", "limited"].includes(g.state),
      )
    )
      return null;
    const last = current.rows.findLast(
      (r) => r.role === "assistant" && !r.live && !r.error,
    );
    const v = last ? verdict(last) : null;
    return v?.kind === "wait" ? v : null;
  }, [busy, current.id, current.rows, supergoals.goals]);
  const scrolled = (e) => {
    const el = e.currentTarget;
    follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 75;
    setAtBottom(follow.current);
  };
  const on = useHandlers({
    open,
    prefetch,
    fork,
    loadMore: () => loadMore(),
    reload,
    compose,
    update,
    editNote,
    leave: () => clearTimeout(hover.current),
    note: (v) => editNote(undefined, v),
    options: (item) => show("session", { item }),
    filter: () => setFilter((v) => !v),
    chooseFolder: (p) => chooseFolder(p).catch(fail),
    openTeam: () => show("crew"),
    tuner: () => show("tuner"),
    compactNow: () => send({ compact: true }),
    hibernate: hibernateNow,
  });
  const activeLevel =
    model?.reasoning && level === "auto" ? "auto" : effortFor(model, level);
  // biome-ignore lint/complexity/noExcessiveLinesPerFunction: grandfathered, to be split
  function dialog() {
    if (!modal) return null;
    const item = modal.item || current;
    const pick = (title, items, placeholder, selected) => (
      <Picker
        key={modal.type}
        title={title}
        searchHistory={modal.type === "search"}
        items={items}
        placeholder={placeholder}
        selected={selected}
        close={close}
      />
    );
    switch (modal.type) {
      case "edit":
        return <EditDialog config={modal} close={close} />;
      case "keys":
        return (
          <Dialog title="Keyboard shortcuts" close={close}>
            {Object.entries({
              "Search and commands": "Ctrl K",
              "New session": "Ctrl N",
              "Choose folder": "Ctrl O",
              "Choose model": "Ctrl M",
              "Toggle sidebar": "Ctrl B",
              Terminal: "Ctrl `",
              "Find messages": "Ctrl F",
              "Focus composer": "Ctrl L",
              Settings: "Ctrl ,",
              "Send or queue": "Enter",
              "Force send (interrupt)": "Ctrl+Enter",
              "New line": "Shift Enter",
              "Stop or dismiss": "Esc",
              Shortcuts: "Ctrl /",
            }).map(([l, k]) => (
              <div key={k} className="stat">
                <span>{l}</span>
                <kbd>{k}</kbd>
              </div>
            ))}
          </Dialog>
        );
      case "search":
        return pick(
          "Search & commands",
          [
            ...commandItems(),
            ...history.map((s) => ({
              id: s.id,
              label: s.title,
              sub: s.cwd,
              hint: relative(s.modified),
              action: () => open(s),
            })),
          ],
          "Search sessions, folders and actions…",
        );
      case "crew":
        return (
          <TeamDialog
            models={info.models}
            selected={selected}
            initial={crew}
            enabled={orchestration}
            mode={mode}
            busy={busy}
            close={close}
            onHotSwap={(c, key) => {
              saveCrew(c);
              setLiveCrew(c);
              const activeGoal = supergoals.goals.find(
                (g) =>
                  g.id && (g.id === current.id || g.id === active?.session),
              );
              if (activeGoal)
                supergoals.swap(activeGoal.key, {
                  crew: c,
                  ...(key !== selected ? { model: key } : {}),
                });
              if (key !== selected) selectModel(key);
              jobs.updateQueued((o) => ({
                ...o,
                crew: c,
                orchestration: o.mode !== "chat",
              }));
              api("updateCrew", {
                runId: active?.runId,
                id: active?.session || current.id,
                patch: c,
              })
                .then((r) => {
                  const warn = r?.warnings?.length ? ` · ${r.warnings[0]}` : "";
                  const n = r?.swapped?.length || 0;
                  toastMsg(
                    (r?.live
                      ? `Hot-swapped ${n || "saved"} route${n === 1 ? "" : "s"} (sims running)`
                      : "Crew updated for next turn") + warn,
                  );
                })
                .catch(fail);
              close();
            }}
            save={(c, key) => {
              if (c) {
                saveCrew(c);
                setLiveCrew(c);
                if (key !== selected) selectModel(key);
                if (mode === "chat") setMode("plan");
              }
              chooseShip(!!c);
              close();
              toastMsg(
                c
                  ? `${modeName(c)} enabled · send a message`
                  : "Orchestration off",
              );
            }}
          />
        );
      case "supervisor":
        return pick(
          "Supervisor · advice only",
          [
            ...(!model?.cli
              ? [
                  {
                    label: autoSupervisor
                      ? "Every message ✓ · switch to on demand"
                      : "On demand ✓ · switch to every message",
                    sub: "Every message sends the current prompt and team evidence for advice before the lead answers. Choose a model below.",
                    icon: Brain,
                    action: () => {
                      setAutoSupervisor(!autoSupervisor);
                      setTimeout(chooseSupervisor, 50);
                    },
                  },
                ]
              : []),
            ...(supervisor
              ? [
                  {
                    label: "Turn off Supervisor",
                    icon: Brain,
                    action: () => setTeam(""),
                  },
                ]
              : []),
            ...info.models
              .filter((m) => m.key !== selected)
              .map((m) => ({
                id: m.key,
                label: m.variants
                  ? `${pretty(m)} · ${m.id.split("-").at(-1)}`
                  : pretty(m),
                icon: m.cli ? Sparkles : Brain,
                sub:
                  model?.cli || autoSupervisor
                    ? `${m.provider} · every message · prompt and team evidence before the lead answers`
                    : m.cli
                      ? `${m.provider === "claude-code" ? "Claude plan via Claude Code" : "Google AI plan via Antigravity"} · receives chat, notes & tool output on request`
                      : `${m.provider} · receives chat, notes & tool output on request`,
                keywords: `${m.key} ${m.provider}${m.cli ? " subscription claude gemini" : ""}`,
                action: () => {
                  if (model?.cli) setAutoSupervisor(true);
                  setTeam(m.key);
                  toastMsg(`Supervisor: ${pretty(m)} · advice only`);
                },
              })),
            {
              label: "Connect another model",
              sub: "Choose any connected Pi or subscription CLI model different from the worker.",
              icon: Plus,
              action: () => show("settings"),
            },
          ],
          "Search models · text context only",
          supervisor?.key,
        );
      case "vision":
      case "models":
        return pick(
          modal.type === "vision" ? "Choose a vision model" : "Choose model",
          [
            ...rankedModels(
              info.models.filter((m) => modal.type !== "vision" || m.vision),
              selected,
              modelStats(),
            ).map(({ m, section }) => ({
              section,
              id: m.key,
              label: pretty(m),
              sub: m.cli
                ? `${m.provider === "claude-code" ? "Claude plan via Claude Code" : "Google AI plan via Antigravity"} · ${number(m.window)} context · continues any session`
                : `${m.provider} · ${number(m.window)} context${m.vision ? " · vision" : ""}`,
              keywords: [
                m.id,
                m.provider,
                /^muse-glimmer(-team)?$/.test(m.id)
                  ? `Muse 1.5 Muse Glimmer 1.5 ${m.id.endsWith("-team") ? "Team" : "Solo"}`
                  : "",
                ...Object.values(m.variants || {}),
                m.cli ? "subscription" : "",
              ].join(" "),
              icon: m.cli ? Sparkles : Cpu,
              action: () => selectModel(m.key),
            })),
            {
              label: "Connect a model",
              sub: "ChatGPT, API key or local server",
              icon: Plus,
              action: () => show("settings"),
              section: "Connections",
            },
          ],
          "Search models and providers…",
          selected,
        );
      case "mode":
        return pick(
          "Permission mode",
          Object.entries(modes).map(([id, m]) => ({
            id,
            label: m.name,
            sub: m.sub,
            icon: m.icon,
            action: () => {
              setMode(id);
              change({ mode: id });
            },
          })),
          null,
          mode,
        );
      case "level":
        return pick(
          "Reasoning effort",
          ["auto", ...model.levels].map((v) => ({
            label:
              v === "auto"
                ? model.cli
                  ? "Auto · choose once per turn"
                  : "Auto · adapt to task and recent failures"
                : (model.id === "qwen4-gufo" ||
                      (model.provider === "swift" &&
                        /^muse-glimmer(-team)?$/.test(model.id))) &&
                    v === "minimal"
                  ? "Minimal · Low thinking, greedy decoding"
                  : v[0].toUpperCase() + v.slice(1),
            icon: Brain,
            id: v,
            action: () => {
              setLevel(v);
              change({ level: v });
            },
          })),
          null,
          activeLevel,
        );
      case "tuner":
        return (
          <ModelTunerDialog
            model={runningModel}
            speed={latestSpeed}
            recentSpeeds={active?.speeds || []}
            usage={usage}
            totals={totals}
            rows={current.rows}
            level={activeLevel}
            setLevel={(v) => {
              setLevel(v);
              change({ level: v });
              if (busy)
                jobs.updateQueued({
                  adaptive: v === "auto",
                  level: v === "auto" ? undefined : v,
                });
            }}
            prefs={prefs}
            changePrefs={change}
            info={info}
            busy={busy}
            canCompact={!!current.id && !busy}
            onCompact={() => send({ compact: true })}
            onBenchmark={() => {
              send({
                queued:
                  "Write a crisp 120-word technical summary of speculative decoding with zero tool calls.",
              });
            }}
            toastMsg={toastMsg}
            close={close}
          />
        );
      case "supergoal":
      case "explore":
        return (
          <SupergoalDialog
            initial={modal.goal ?? text.trim()}
            initialPersistent={modal.type === "explore"}
            effort={level}
            supervisor={supervisor?.key}
            autoSupervisor={autoSupervisor}
            crew={crew}
            occupied={supergoals.goals.some(
              (g) => g.id && g.id === current.id && g.state !== "done",
            )}
            folderGoal={supergoals.goals.find(
              (g) =>
                g.cwd === (current.cwd || cwd) &&
                g.id !== current.id &&
                g.state !== "done",
            )}
            models={info.models}
            selected={selected}
            orchestration={orchestration}
            agents={project.agents}
            ask={prefs.ask === true}
            cwd={current.cwd || cwd}
            session={
              current.id
                ? { id: current.id, title: current.title, cwd: current.cwd }
                : null
            }
            close={close}
            start={(config) => {
              supergoals.start(config);
              if (modal.goal != null || text.trim() === config.goal)
                updateDraft("");
              toastMsg("Supergoal started · " + config.goal.slice(0, 50));
            }}
          />
        );
      case "folders":
        return pick(
          "Switch project",
          [
            {
              label: "Choose folder…",
              icon: FolderOpen,
              action: pickFolder,
              hint: "Browse",
            },
            {
              label: "Enter a folder path",
              sub:
                backend === "wsl"
                  ? "Use a Linux path such as /home/user/code"
                  : "Use an absolute path",
              icon: TerminalSquare,
              action: () =>
                show("edit", {
                  title: "Open project",
                  limit: 1024,
                  value: cwd,
                  save: chooseFolder,
                }),
            },
            ...[...new Set([cwd, info.base, ...history.map((i) => i.cwd)])].map(
              (p) => ({
                id: p,
                label: baseName(p),
                sub: p,
                icon: Folder,
                action: () => chooseFolder(p).catch(fail),
              }),
            ),
          ],
          "Search projects…",
          cwd,
        );
      case "session":
        return pick(item.title, [
          { label: "Rename", icon: Pencil, action: () => rename(item) },
          {
            label: pins.includes(item.id) ? "Unpin" : "Pin session",
            icon: Pin,
            action: () => pin(item),
          },
          {
            label: item.folder
              ? "Move to main sessions"
              : "Move to Test sessions",
            icon: Folder,
            action: () => {
              const nextFolder = item.folder ? "" : "tests";
              api("setSessionFolder", { id: item.id, folder: nextFolder })
                .then(() =>
                  toastMsg(
                    nextFolder
                      ? "Moved to Test sessions"
                      : "Moved to main sessions",
                  ),
                )
                .catch(fail);
            },
          },
          {
            label: archived.includes(item.id)
              ? "Restore session"
              : "Archive session",
            icon: Archive,
            action: () => archive(item),
          },
          ...(item.id === current.id
            ? [
                {
                  label: "Branch session",
                  icon: GitFork,
                  action: () => fork(),
                },
                {
                  label: "Export Markdown",
                  icon: FileDown,
                  action: exportChat,
                },
                {
                  label: "Compact context",
                  icon: Layers3,
                  action: () => show("compact"),
                },
              ]
            : []),
        ]);
      case "compact":
        return (
          <Dialog title="Compact conversation?" close={close}>
            <p>
              Pi will use the selected model to summarize older messages. This
              makes a model request. The original session history stays on disk.
            </p>
            <button
              className="primary"
              onClick={() => {
                close();
                send({ compact: true });
              }}
            >
              Compact context
            </button>
          </Dialog>
        );
      case "library":
        return (
          <Dialog title="Prompt library" close={close} wide>
            <button
              className="secondary"
              onClick={() =>
                show("edit", {
                  title: "Save a prompt",
                  multi: true,
                  value: text,
                  limit: 12000,
                  save: (v) => setTemplates([v, ...templates]),
                })
              }
            >
              <Plus /> Save prompt
            </button>
            <div className="options">
              {[
                ...templates.map((text) => ({
                  text,
                  title: text.split("\n")[0].slice(0, 45),
                  custom: true,
                  icon: BookOpen,
                })),
                ...presets,
              ].map((p, i) => (
                <div className="row library" key={i}>
                  <button
                    onClick={() => {
                      close();
                      compose(p.text, p.mode);
                    }}
                  >
                    <p.icon />
                    <span className="ellipsis">
                      {p.title}
                      <small className="ellipsis">{p.text}</small>
                    </span>
                    <ArrowUpRight />
                  </button>
                  {p.custom && (
                    <IconButton
                      label="Remove template"
                      onClick={() =>
                        setTemplates(templates.filter((_, j) => j !== i))
                      }
                    >
                      <Trash2 />
                    </IconButton>
                  )}
                </div>
              ))}
            </div>
          </Dialog>
        );
      case "connections":
        return (
          <Connections
            {...{ info, close, access, setAccess, prefs, change, toastMsg }}
            openTerminal={(cli) => openDock("terminal", "", cli)}
            attach={(f) => setFiles((prev) => [...prev, f].slice(0, 12))}
            chooseFolder={(p) => chooseFolder(p).catch(fail)}
            refreshModels={async () => {
              const list = await api("models");
              setInfo((prev) => ({ ...prev, models: withEfforts(list) }));
              toastMsg(list.length + " models available");
            }}
          />
        );
      case "settings":
        return (
          <SettingsView
            {...{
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
            }}
            initial={modal.page}
          />
        );
    }
  }
  const approval = approvals[0];
  const instruments = [
    [
      "Terminal",
      TerminalSquare,
      () => openDock("terminal"),
      info?.wsl ? "wsl shell" : "shell",
    ],
    ["Browser", Globe, () => openDock("browser"), "preview · capture"],
    [
      "Memory",
      Brain,
      () => setTab("Memory"),
      project.useMemory ? "automatic" : "off",
    ],
    [
      "Connections",
      Blocks,
      () => show("connections"),
      "google · lectures · apps",
    ],
    ["Orchestrate", Workflow, () => show("crew"), orchestration ? "on" : "off"],
    [
      "Supervisor",
      Brain,
      chooseSupervisor,
      supervisor ? pretty(supervisor) : "off",
    ],
    ["Search", Search, () => show("search"), "by meaning"],
  ];
  // Redrawn by session, model and job changes (jobs.tick), never by typing.
  const panel = useMemo(
    () =>
      tab &&
      info && (
        <Inspector
          taskContext={{
            backend,
            cwd: current.cwd || cwd,
            id: current.id,
            model: runningModel?.key,
            level,
            mode,
            supergoals,
          }}
          {...{ tab, project, cwd, info, model, mode, busy, reviews, totals }}
          rows={current.rows}
          model={runningModel}
          usage={usage}
          recalled={current.recalled || []}
          chooseFolder={on.chooseFolder}
          update={on.update}
          compose={on.compose}
          editNote={on.editNote}
          orchestration={orchestration}
          crew={crew}
          openTeam={on.openTeam}
          steps={active?.steps || []}
          teamReports={
            active?.snapshot?.teamReports || current.teamReports || []
          }
          teamSwaps={active?.snapshot?.teamSwaps || current.teamSwaps || []}
          teamInterventions={
            active?.snapshot?.teamInterventions ||
            current.teamInterventions ||
            []
          }
          liveAgents={active?.liveAgents || []}
          runId={active?.runId || ""}
          activeSims={
            supergoals.goals.find(
              (g) => g.id && (g.id === current.id || g.id === active?.session),
            )?.simulations || []
          }
          show={setTab}
        />
      ),
    [
      tab,
      project,
      cwd,
      info,
      model,
      runningModel,
      mode,
      busy,
      totals,
      current,
      usage,
      orchestration,
      crew,
      level,
      backend,
      supergoals.goals,
      jobs.tick,
    ],
  );
  if (connection !== "ready")
    return (
      <main className="splash">
        <div className="drag" />
        <div className="signature">
          <Mark />
          <b>UAD</b>
        </div>
        {connection === "starting" ? (
          <div className="busy">
            Opening {backend === "wsl" ? "WSL" : "local"} workspace…
          </div>
        ) : (
          <>
            <p className="warning">{problem}</p>
            <div className="row">
              <button className="primary" onClick={() => connect(backend)}>
                Try again
              </button>
              {system.windows && (
                <button
                  className="secondary"
                  onClick={() => connect(backend === "wsl" ? "native" : "wsl")}
                >
                  Switch to {backend === "wsl" ? "Windows" : "WSL"}
                </button>
              )}
            </div>
          </>
        )}
      </main>
    );
  return (
    <div
      className={
        "app " +
        (prefs.serif ? "serif " : "") +
        (prefs.reduce ? "reduce " : "") +
        (tab ? "withPanel" : "")
      }
      data-local-gpu={reduceForLocal && !prefs.reduce ? "1" : undefined}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (!modal && e.dataTransfer?.files?.length)
          attach([...e.dataTransfer.files]);
      }}
    >
      {!struck && !scenery && (
        <Strike
          onDone={() => {
            persist("struck2", true);
            setStruck(true);
          }}
        />
      )}
      {scenery ? (
        <>
          <Landscape
            scene={prefs.scene}
            quality={prefs.quality}
            still={prefs.reduce}
            sleeping={scenerySleep}
            live={liveBg}
            welcome={welcome}
            cinema={cinema}
            dark={dark}
            chatOpacity={prefs.chatOpacity ?? 86}
            speed={prefs.animSpeed ?? 1}
            local={reduceForLocal && !prefs.reduce}
            paused={pausedScene}
            onFallback={setSceneFallback}
          />
        </>
      ) : (
        <div className="ground" />
      )}
      {sidebar && (
        <nav className="sidebar" data-glass="58">
          <header className="drag">
            <span className="wordmark">
              <Mark />
              UAD
            </span>
            {staged ? (
              <button
                className="updateNow"
                title={
                  "Close UAD, install " +
                  staged.version +
                  " and reopen it. Your sessions are kept."
                }
                onClick={() =>
                  api("updateNow").catch((e) => toastMsg(e.message))
                }
              >
                <Download size={12} />
                <span>Update {staged.version}</span>
              </button>
            ) : localPatch?.ready ? (
              <button
                className="updateNow"
                title={`Patch local runtime (${localPatch.count} file${localPatch.count === 1 ? "" : "s"} changed) and restart. Keeps version ${system.version}.`}
                onClick={() =>
                  api("localPatchApply").catch((e) => toastMsg(e.message))
                }
              >
                <RefreshCw size={12} />
                <span>
                  Local update{localPatch.count ? ` (${localPatch.count})` : ""}
                </span>
              </button>
            ) : updateInfo?.progress != null && updateInfo.progress < 100 ? (
              <span className="updateProgress" title={updateInfo.status}>
                {updateInfo.progress}%
              </span>
            ) : null}
            <IconButton
              label="Hide sidebar · Ctrl+B"
              onClick={() => setSidebar(false)}
            >
              <PanelLeft />
            </IconButton>
          </header>
          <div className="navigation">
            <button className="new" onClick={() => fresh()}>
              <Plus />
              New session <kbd>Ctrl N</kbd>
            </button>
            <button onClick={() => show("search")}>
              <Search />
              Search <kbd>Ctrl K</kbd>
            </button>
            <button onClick={() => show("library")}>
              <Library />
              Prompt library
            </button>
            <button onClick={() => setTab(tab === "Memory" ? "" : "Memory")}>
              <Brain />
              Memory
            </button>
            <button onClick={() => show("connections")}>
              <Blocks />
              Connections
            </button>
          </div>
          <div className="history" key={String(showArchived) + filter}>
            <Activity
              jobs={jobs.all}
              viewing={active?.runId}
              open={(j) => open({ id: j.runId })}
              stop={(j) => jobs.stop(j)}
            />
            <SessionList
              {...{
                history,
                archived,
                pins,
                showArchived,
                filter,
                cwd,
                cooling,
                on,
              }}
              currentId={current.id}
              running={runningIds.join("|")}
              day={new Date(clock).toDateString()}
            />
          </div>
          <div className="navigation bottom">
            <button onClick={() => setShowArchived(!showArchived)}>
              {showArchived ? <ArchiveRestore /> : <Archive />}
              {showArchived ? "Back to sessions" : "Archive"}
            </button>
            <button onClick={() => show("settings", { page: "Workspace" })}>
              <Settings />
              Settings <kbd>Ctrl ,</kbd>
            </button>
          </div>
          <button
            className="engine"
            onClick={() => show("settings", { page: "Workspace" })}
          >
            <span className="dot" />
            <span>
              {info.wsl ? "WSL · " + info.wsl : "Local engine"}
              <small>v{info.version}</small>
            </span>
            <SlidersHorizontal />
          </button>
        </nav>
      )}
      <main className="main">
        <header className="top drag">
          {!sidebar && (
            <>
              <IconButton label="Show sidebar" onClick={() => setSidebar(true)}>
                <PanelLeft />
              </IconButton>
              <IconButton label="New session" onClick={() => fresh()}>
                <Plus />
              </IconButton>
            </>
          )}
          <button
            className="folder"
            title={cwd}
            onClick={() => show("folders")}
          >
            <FolderOpen />
            <span className="ellipsis">{baseName(cwd)}</span>
            <ChevronDown />
          </button>
          <span className="divider">/</span>
          <span className="title">
            <span className="ellipsis">{current.title}</span>
          </span>
          {current.id && (
            <IconButton
              label="Session options"
              disabled={busy}
              onClick={() => show("session")}
            >
              <Ellipsis />
            </IconButton>
          )}
          <div className="grow" />
          <button
            className={"chip warn " + (prefs.ask ? "on" : "")}
            title={
              prefs.ask
                ? "Approvals on: edits, commands and CLI turns ask first. Click for full access."
                : "Full access: the agent acts without asking. Click to require approvals."
            }
            aria-pressed={!!prefs.ask}
            onClick={() => {
              const ask = !prefs.ask;
              change({ ask });
              api("guard", { ask }).catch(fail);
              jobs.updateQueued((o) => ({ ...o, ask }), true);
              toastMsg(
                ask
                  ? "Approvals on for new tool calls. Already running commands and CLI turns continue."
                  : "Full access · commands and edits run as your user.",
              );
            }}
          >
            <Iris closed={prefs.ask} />
            <span>{prefs.ask ? "Approvals" : "Full access"}</span>
          </button>
          <div
            className={
              "shipSwitch " + (orchestration && mode !== "chat" ? "on" : "")
            }
            role="group"
            aria-label="Ship"
          >
            <button
              className={
                "chip " + (orchestration && mode !== "chat" ? "on" : "")
              }
              disabled={!model}
              aria-label="Ship"
              aria-pressed={orchestration && mode !== "chat"}
              title={
                orchestration
                  ? "Ship is on: an advisor, researcher and workers help the lead model. Click for the lead model alone."
                  : "Ship is off: the lead model works alone. Click to bring in the crew."
              }
              onClick={() => {
                const next = !(orchestration && mode !== "chat");
                chooseShip(next);
                if (next && mode === "chat") setMode("code");
                toastMsg(
                  next
                    ? "Ship on · advisor, researcher and workers join the lead"
                    : "Ship off · lead model only",
                );
              }}
            >
              <Workflow />
              <span>Ship</span>
              <i className="modeLight" />
            </button>
            <button
              className="shipSettings"
              disabled={!model}
              aria-label="Choose crew models"
              title="Choose crew models"
              onClick={() => show("crew")}
            >
              <ChevronDown />
            </button>
          </div>
          <IconButton
            label="Terminal"
            onClick={() =>
              dock === "terminal" ? setDock("") : openDock("terminal")
            }
          >
            <TerminalSquare className={dock === "terminal" ? "accent" : ""} />
          </IconButton>
          <IconButton
            label="Browser"
            onClick={() =>
              dock === "browser" ? setDock("") : openDock("browser")
            }
          >
            <Globe className={dock === "browser" ? "accent" : ""} />
          </IconButton>
          <button
            className={
              "teamBtn " + (tab === "Team" || tab === "Agents" ? "active" : "")
            }
            title="Team telemetry: subagents, council talks, swaps & paths"
            onClick={() => setTab(tab === "Team" ? "" : "Team")}
          >
            <Users />
            <span>Team</span>
            {(active?.snapshot?.teamReports || current.teamReports)?.length >
              0 && (
              <b>
                {(active?.snapshot?.teamReports || current.teamReports).length}
              </b>
            )}
          </button>
          {!welcome && (
            <IconButton
              label={
                prefs.wideChat
                  ? "Standard conversation width"
                  : "Widen conversation"
              }
              aria-pressed={!!prefs.wideChat}
              onClick={() => change({ wideChat: !prefs.wideChat })}
            >
              <ChevronsLeftRight />
            </IconButton>
          )}
          <IconButton
            label="Changes and project panel"
            onClick={() => setTab(tab ? "" : "Overview")}
          >
            <PanelRight />
          </IconButton>
        </header>
        <div className="surface">
          <div
            className={
              "work " +
              (welcome ? "welcome" : prefs.wideChat ? "talk wideChat" : "talk")
            }
            style={
              scenery
                ? { "--reading": `${prefs.chatOpacity ?? 86}%` }
                : undefined
            }
          >
            {find !== null && (
              <div className="find row">
                <Search />
                <input
                  autoFocus
                  value={find}
                  placeholder="Filter this conversation"
                  onChange={(e) => setFind(e.target.value)}
                />
                <IconButton label="Close search" onClick={() => setFind(null)}>
                  <X />
                </IconButton>
              </div>
            )}
            {welcome && !scenery ? (
              <figure className="intro plate">
                <Placard project={baseName(cwd)} sessions={collection} />
                <Label
                  shape={homeShape}
                  number={accession}
                  title={latest?.title}
                  project={baseName(cwd)}
                />
              </figure>
            ) : welcome ? (
              <div className="intro overlook">
                <SceneControls
                  sleeping={scenerySleep}
                  {...{ prefs, change, cinema, setCinema }}
                  fallback={sceneFallback}
                  paused={pausedScene}
                  setPaused={setPausedScene}
                />
                <div className="caption">
                  <Placard project={baseName(cwd)} sessions={collection} />
                  <Label
                    shape={homeShape}
                    number={accession}
                    title={latest?.title}
                    project={baseName(cwd)}
                  />
                </div>
              </div>
            ) : (
              <div ref={scroll} className="scroll" onScroll={scrolled}>
                <div className="thread">
                  {current.id && current.rows.length > 0 && (
                    <Folio
                      rows={current.rows}
                      id={current.id}
                      cwd={current.cwd || cwd}
                      number={currentNumber}
                      title={current.title}
                      project={baseName(current.cwd || cwd)}
                    />
                  )}
                  <Transcript
                    key={current.id || "new"}
                    rows={current.rows}
                    totalRows={current.totalRows}
                    onLoadMore={
                      current.truncated && !busy ? on.loadMore : undefined
                    }
                    {...{ stream, busy, find, status, tools }}
                    fork={on.fork}
                    recalled={current.recalled?.length || 0}
                    compactTools={prefs.compactTools !== false}
                    live={info.models.find((m) => m.key === active?.opts.model)}
                    after={continueBar}
                    note={on.note}
                  />
                </div>
              </div>
            )}
            <div className="writer" data-lamp="rest">
              <SupergoalStrip
                session={current.id}
                cwd={current.cwd || cwd}
                activeKey={active?.tag}
                goals={supergoals.goals}
                actions={supergoals}
                open={openGoal}
                stopRun={stopGoal}
                onSwap={(g) => {
                  openGoal(g);
                  show("crew");
                }}
                now={clock}
              />
              {unarmedWait && (
                <div className="waitWakeBar" role="status">
                  <Clock3 size={13} />
                  <span className="ellipsis">
                    No wake armed · reply asked to wait {unarmedWait.minutes}m
                    {unarmedWait.note
                      ? ` (${unarmedWait.note.slice(0, 60)})`
                      : ""}
                  </span>
                  <button
                    type="button"
                    className="chip"
                    onClick={() => {
                      const cfg = wakeConfig({
                        id: current.id,
                        cwd: current.cwd || cwd,
                        model: runningModel?.key || selected,
                        level: activeLevel,
                        minutes: unarmedWait.minutes || 15,
                        marker: unarmedWait.marker,
                        goal: `Check the background work from the previous reply (${unarmedWait.note || "verify status"}). Report results or blockers.`,
                        ask: prefs.ask === true,
                      });
                      supergoals.start(cfg);
                      toastMsg(
                        `Wake armed · in ${unarmedWait.minutes || 15} min`,
                      );
                    }}
                  >
                    Arm wake
                  </button>
                </div>
              )}
              <Reports
                reports={active?.snapshot?.teamReports || current.teamReports}
                reviews={active?.reviews}
                open={() => show("crew")}
                enabled={orchestration && mode !== "chat"}
                crew={crew}
                busy={busy}
              />
              {!welcome && (
                <InlineTaskBar
                  backend={backend}
                  cwd={current.cwd || cwd}
                  rows={current.rows}
                  busy={busy}
                  onOpenBoard={() => setTab("Tasks")}
                />
              )}
              {active && (
                <RunPulse
                  job={active}
                  model={info.models.find((m) => m.key === active.opts.model)}
                  open={() => setTab("Overview")}
                />
              )}
              {!welcome && !atBottom && (
                <button
                  className="jump"
                  onClick={() => {
                    scroll.current.scrollTop = scroll.current.scrollHeight;
                    follow.current = true;
                  }}
                >
                  <ArrowDown />
                  Latest
                </button>
              )}
              {error && (
                <div className="warning">
                  {error}
                  <IconButton label="Dismiss" onClick={() => setError("")}>
                    <X />
                  </IconButton>
                </div>
              )}
              {(forced || queues.length > 0) && (
                <div className="queueStack">
                  {forced && (
                    <div className="queue row forced">
                      <Zap />
                      <span className="ellipsis">
                        Sending now · {forced.label}
                      </span>
                    </div>
                  )}
                  {queues.map((q, idx) => (
                    <div className="queue row" key={q.id}>
                      <Clock3 />
                      <span className="ellipsis">
                        {queues.length > 1
                          ? `Queued #${idx + 1} · `
                          : "Queued · "}
                        {q.label}
                      </span>
                      <button
                        type="button"
                        className="forceBtn"
                        title="Interrupt current turn and send this now"
                        onClick={() =>
                          jobs.forceNow(
                            q.prompt,
                            q.opts,
                            q.display,
                            q.files,
                            q.id,
                          )
                        }
                      >
                        <Zap size={12} />
                        Now
                      </button>
                      <IconButton
                        label="Return queued message to draft"
                        onClick={() => {
                          const item = jobs.removeQueue(q.id);
                          if (item?.display) compose(item.display);
                          if (item?.files?.length)
                            setFiles((prev) =>
                              [...prev, ...item.files].slice(0, 12),
                            );
                        }}
                      >
                        <Pencil />
                      </IconButton>
                      <IconButton
                        label="Remove queued message"
                        onClick={() => jobs.removeQueue(q.id)}
                      >
                        <X />
                      </IconButton>
                    </div>
                  ))}
                </div>
              )}
              {slash.length > 0 && focused && (
                <div className="slash">
                  {slash.map((item, i) => (
                    <button
                      className={i === slashIndex ? "active" : ""}
                      ref={(el) => {
                        if (i === slashIndex)
                          el?.scrollIntoView({ block: "nearest" });
                      }}
                      key={item[0]}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        chooseShortcut(item);
                      }}
                    >
                      <code>{item[0]}</code>
                      {item[1]}
                    </button>
                  ))}
                </div>
              )}
              <div
                className={"composer " + (focused ? "focused" : "")}
                data-glass="84"
              >
                {flash > 0 && <i key={flash} className="beam" />}
                {reading && (
                  <small className="ellipsis" role="status">
                    Reading locally · {reading}
                  </small>
                )}
                {files.some((f) => f.pages) && (
                  <div style={{ maxHeight: 115, overflow: "auto" }}>
                    {files.map(
                      (f, i) =>
                        f.pages && (
                          <label
                            className="row"
                            key={i}
                            style={{ fontSize: 12, padding: "4px 10px" }}
                          >
                            <span className="ellipsis grow">
                              {f.name} · {f.pages.length} {f.unit} ·{" "}
                              {f.pages
                                .reduce((n, s) => n + s.length, 0)
                                .toLocaleString()}{" "}
                              chars
                            </span>
                            {f.unit === "pages" && <small>Text only</small>}
                            {f.pages.length > 1 && (
                              <input
                                style={{ width: 115, padding: 4 }}
                                className="field"
                                aria-label={`${f.name} ${f.unit}`}
                                placeholder={`All ${f.unit} · 1-${f.pages.length}`}
                                value={f.range}
                                onChange={(e) => {
                                  const range = e.target.value;
                                  setFiles((prev) =>
                                    prev.map((a, j) =>
                                      i === j ? { ...a, range } : a,
                                    ),
                                  );
                                }}
                              />
                            )}
                          </label>
                        ),
                    )}
                  </div>
                )}
                {files.length > 0 && (
                  <div className="files">
                    {files.some((f) => f.image) && (
                      <button className="vision" onClick={() => show("vision")}>
                        <Image />
                        {files.filter((f) => f.image).length} ·{" "}
                        {model?.vision ? "Vision" : "Choose vision model"}
                      </button>
                    )}
                    {files.map((f, i) => (
                      <button
                        key={i}
                        title={"Remove " + f.name}
                        onClick={() =>
                          setFiles(files.filter((_, j) => i !== j))
                        }
                      >
                        {f.image ? (
                          <img
                            src={`data:${f.image.mimeType};base64,${f.image.data}`}
                            alt=""
                          />
                        ) : (
                          <FileText />
                        )}
                        <span className="ellipsis">{f.name}</span>
                        <X />
                      </button>
                    ))}
                  </div>
                )}
                <textarea
                  ref={input}
                  aria-label="Message"
                  rows="1"
                  value={text}
                  onChange={(e) => updateDraft(e.target.value)}
                  onFocus={() => setFocused(true)}
                  onBlur={() => {
                    setFocused(false);
                    flushDraft();
                  }}
                  placeholder={
                    busy
                      ? "Type a follow-up (Enter to queue · Ctrl+Enter to force send now)…"
                      : mode === "chat"
                        ? "Ask anything…"
                        : mode === "code"
                          ? "Describe a change to make…"
                          : "Explore, plan, or explain…"
                  }
                  onPaste={(e) => {
                    const dt = e.clipboardData;
                    const dropped = [...(dt?.files || [])];
                    if (!dropped.length && dt?.items) {
                      for (const item of dt.items) {
                        if (item.kind === "file") {
                          const f = item.getAsFile();
                          if (f) dropped.push(f);
                        }
                      }
                    }
                    if (dropped.length) {
                      e.preventDefault();
                      attach(dropped);
                      return;
                    }
                    // Windows Snipping Tool / PrintScreen often puts a bitmap only readable via Electron's native clipboard.
                    const plain = dt?.getData?.("text/plain") || "";
                    if (!plain) {
                      api("clipboardImage")
                        .then((img) => {
                          if (!img?.data) return;
                          setFiles((prev) =>
                            prev.length >= 12
                              ? (toastMsg("Attach up to 12 files per message"),
                                prev)
                              : [
                                  ...prev,
                                  {
                                    name: img.name,
                                    image: {
                                      type: "image",
                                      mimeType: img.mimeType,
                                      data: img.data,
                                    },
                                  },
                                ],
                          );
                        })
                        .catch(fail);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (
                      slash.length &&
                      ["ArrowUp", "ArrowDown"].includes(e.key)
                    ) {
                      e.preventDefault();
                      highlight(
                        (slashIndex +
                          slash.length +
                          (e.key === "ArrowDown" ? 1 : -1)) %
                          slash.length,
                      );
                      return;
                    }
                    const sendOnEnter = prefs.enterToSend !== false;
                    const wantSend = sendOnEnter
                      ? e.key === "Enter" && !e.shiftKey
                      : e.key === "Enter" && (e.ctrlKey || e.metaKey);
                    if (wantSend && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      if (busy && (e.ctrlKey || e.metaKey) && sendOnEnter)
                        send({ force: true });
                      else if (slash.length)
                        chooseShortcut(slash[slashIndex] || slash[0]);
                      else send();
                    }
                    if (e.key === "ArrowUp" && !text && !busy) {
                      const last = current.rows.findLast(
                        (r) => r.role === "user",
                      );
                      if (last) {
                        e.preventDefault();
                        updateDraft(last.body);
                      }
                    }
                  }}
                />
                <div className="controls">
                  <input
                    type="file"
                    ref={fileInput}
                    hidden
                    multiple
                    onChange={(e) => {
                      attach([...e.target.files]);
                      e.target.value = "";
                    }}
                  />
                  <IconButton
                    label="Attach PDF (50 MiB), DOCX/XLSX/PPTX/ODT/EPUB/RTF (20 MiB), text (10 MiB) or images"
                    disabled={!!reading}
                    onClick={() => fileInput.current.click()}
                  >
                    <Paperclip />
                  </IconButton>
                  {(() => {
                    const g = supergoals.goals.find(
                      (x) => x.id && x.id === current.id && x.state !== "done",
                    );
                    const on = g && !["paused", "blocked"].includes(g.state);
                    return (
                      <IconButton
                        label={
                          g
                            ? on
                              ? "Pause Goal (active)"
                              : "Resume Goal (paused)"
                            : text.trim()
                              ? "Start Goal from chat box (one click, no popup)"
                              : "Start Goal from last message"
                        }
                        onClick={quickStartGoal}
                      >
                        <Target className={on ? "accent" : ""} />
                      </IconButton>
                    );
                  })()}
                  <button
                    className={"mode " + mode}
                    title={modes[mode].sub}
                    onClick={() => show("mode")}
                  >
                    <Mode />
                    {modes[mode].name}
                    <ChevronDown />
                  </button>
                  <div className="grow" />
                  <button
                    className="chooseModel"
                    title={
                      busy
                        ? "Choose model for next message"
                        : "Choose model · Ctrl+M"
                    }
                    onClick={() =>
                      show(info.models.length ? "models" : "settings")
                    }
                  >
                    {model && <i className={"vdot " + vendorOf(model)} />}
                    <span className="ellipsis">
                      {!model && info.models.length
                        ? "Choose model"
                        : pretty(model)}
                    </span>
                    <ChevronDown />
                  </button>
                  {info.powerModels?.includes(model?.key) &&
                    ["load", "unload"].map((action) => (
                      <button
                        key={action}
                        className="level capitalize"
                        disabled={!!powerAction || !!busy}
                        title={
                          action === "load"
                            ? "Load this local model into memory"
                            : "Release this model from memory"
                        }
                        onClick={async () => {
                          setPowerAction(action);
                          try {
                            toastMsg(
                              await api("localPower", {
                                key: model.key,
                                action,
                              }),
                            );
                          } catch (e) {
                            fail(e);
                          } finally {
                            setPowerAction("");
                          }
                        }}
                      >
                        {powerAction === action
                          ? action === "load"
                            ? "Loading…"
                            : "Unloading…"
                          : action === "load"
                            ? "Load"
                            : "Unload"}
                      </button>
                    ))}
                  {model?.reasoning && (
                    <button
                      className="level capitalize"
                      title={
                        activeLevel === "auto"
                          ? (model.cli
                              ? "Auto once per turn · "
                              : "Adaptive reasoning · ") +
                            effortFor(
                              model,
                              level,
                              text,
                              current.rows,
                              files.length,
                            ) +
                            " for this draft"
                          : "Reasoning effort: " + activeLevel
                      }
                      onClick={() => show("level")}
                    >
                      <Brain />
                      <span>{activeLevel}</span>
                    </button>
                  )}
                  {busy && (text.trim() || files.length > 0) && (
                    <>
                      <IconButton
                        label="Queue follow-up · Enter"
                        onClick={() => send()}
                      >
                        <SendHorizontal />
                      </IconButton>
                      <IconButton
                        label="Force send now (interrupt current turn) · Ctrl+Enter"
                        onClick={() => send({ force: true })}
                      >
                        <Zap />
                      </IconButton>
                    </>
                  )}
                  {busy ? (
                    <button
                      aria-label="Stop"
                      className="send loading"
                      onClick={stop}
                    >
                      <Square size={14} fill="currentColor" />
                    </button>
                  ) : (
                    <button
                      aria-label={model ? "Send" : "Connect model"}
                      title={model ? "Send · Enter" : "Connect model"}
                      className="send magnetic"
                      disabled={
                        !!reading || (!!model && !text.trim() && !files.length)
                      }
                      onPointerMove={(e) => {
                        const r = e.currentTarget.getBoundingClientRect();
                        const dx = (e.clientX - (r.left + r.width / 2)) * 0.16;
                        const dy = (e.clientY - (r.top + r.height / 2)) * 0.16;
                        e.currentTarget.style.setProperty(
                          "--mag-x",
                          `${dx.toFixed(1)}px`,
                        );
                        e.currentTarget.style.setProperty(
                          "--mag-y",
                          `${dy.toFixed(1)}px`,
                        );
                      }}
                      onPointerLeave={(e) => {
                        e.currentTarget.style.setProperty("--mag-x", "0px");
                        e.currentTarget.style.setProperty("--mag-y", "0px");
                      }}
                      onClick={() =>
                        slash.length
                          ? chooseShortcut(slash[slashIndex] || slash[0])
                          : send()
                      }
                    >
                      <ArrowUp />
                    </button>
                  )}
                </div>
              </div>
              {welcome ? (
                <>
                  {!model && (
                    <div className="setup">
                      <div>
                        <strong>Connect a model</strong>
                        <small>
                          {info.models.length
                            ? "Choose Claude, Gemini, GPT or a local model."
                            : "Sign in to Claude Code or Antigravity, use ChatGPT, an API key, or a local model."}
                        </small>
                      </div>
                      <button
                        className="primary"
                        onClick={() => show("settings")}
                      >
                        Connect
                      </button>
                      {system.windows && backend !== "wsl" && (
                        <button
                          className="secondary"
                          onClick={() => connect("wsl")}
                        >
                          Use WSL engine
                        </button>
                      )}
                    </div>
                  )}
                  {scenery && (
                    <button
                      className="deckToggle"
                      aria-expanded={showDeck}
                      onClick={(e) => {
                        const work = e.currentTarget.closest(".work");
                        setShowDeck(!showDeck);
                        requestAnimationFrame(() =>
                          work.scrollTo({
                            top: showDeck ? 0 : work.scrollHeight,
                            behavior: prefs.reduce ? "instant" : "smooth",
                          }),
                        );
                      }}
                    >
                      <Blocks />{" "}
                      {showDeck ? "Hide shortcuts" : "Sessions, models & tools"}
                    </button>
                  )}
                  {scenery && showDeck && (
                    <Deck
                      {...{
                        info,
                        history,
                        archived,
                        selected,
                        selectModel,
                        open,
                      }}
                      resume={continueSession}
                      choose={() => show("models")}
                      start={(i) => compose(presets[i].text, presets[i].mode)}
                      memories={memCount}
                      tools={instruments}
                    />
                  )}
                </>
              ) : null}
            </div>
            <Readout
              usage={usage}
              totals={totals}
              model={runningModel}
              info={info}
              recalled={current.recalled?.length || 0}
              hibernating={hibernating}
              onHibernate={!busy ? on.hibernate : null}
              warmCli={warmCli}
              canCompact={!!current.id && !busy}
              onCompact={on.compactNow}
              speed={latestSpeed}
              onOpenTuner={on.tuner}
            />
          </div>
          {panel}
        </div>
        <Dock
          kind={dock}
          setKind={(k) => (k ? openDock(k) : setDock(""))}
          {...{ terminal, loginTask, browserUrl, setBrowserUrl, cwd, toastMsg }}
          hidden={!!modal || !!approvals.length}
          zoom={prefs.zoom}
          onCapture={(data) =>
            setFiles((prev) => [
              ...prev,
              {
                name: "browser.jpg",
                image: { type: "image", mimeType: "image/jpeg", data },
              },
            ])
          }
        />
      </main>
      {dialog()}
      {approval && (
        <Dialog
          key={approval.id}
          title={
            approval.tool === "ask_supervisor"
              ? "Ask Supervisor for guidance?"
              : approval.tool === "consult"
                ? "Send to reviewers?"
                : approval.tool === "cli_turn"
                  ? `Let ${approval.args.agent} work in this folder?`
                  : approval.tool === "implement_parallel"
                    ? "Start parallel implementations?"
                    : `Allow ${approval.tool}?`
          }
          close={() => api("approve", { id: approval.id, allow: false })}
          wide
        >
          <div className="hint">
            <TriangleAlert />
            {approval.tool === "ask_supervisor"
              ? `Send text from this conversation, project notes, instructions and tool results (including file contents) to ${approval.args.model}? ${approval.args.cli ? "Uses your CLI plan in read-only advice mode." : "This may incur model charges. The supervisor has no tools."}`
              : approval.tool === "consult" ||
                  approval.tool === "implement_parallel"
                ? "Vendor CLIs may send project files to their services and consume subscription quota."
                : approval.tool === "cli_turn"
                  ? "For this turn the CLI can edit files and run commands without asking. Switch the shield off to stop seeing this prompt."
                  : "Check the full operation. Commands can access files and network resources outside this folder."}
          </div>
          <p className="mono">{approval.cwd || cwd}</p>
          <Operation approval={approval} />
          <footer className="modalFoot">
            <button
              className="secondary"
              data-focus
              onClick={() => api("approve", { id: approval.id, allow: false })}
            >
              Deny
            </button>
            <button
              className="primary"
              onClick={() => api("approve", { id: approval.id, allow: true })}
            >
              Allow once
            </button>
          </footer>
        </Dialog>
      )}
      {toast && (
        <button role="status" className="toast" onClick={() => setToast("")}>
          {toast}
          <X />
        </button>
      )}
    </div>
  );
}
// Permissions toggle drawn as an iris diaphragm: open = full access, stopped down = approvals.
function Iris({ closed }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={"iris" + (closed ? " closed" : "")}
      aria-hidden="true"
    >
      <circle className="ring" cx="12" cy="12" r="10" />
      <circle className="hole" cx="12" cy="12" r="5.2" />
      <g className="blades">
        {[0, 60, 120, 180, 240, 300].map((a) => {
          const r = (a * Math.PI) / 180;
          return (
            <line
              key={a}
              x1={12 + Math.cos(r) * 10}
              y1={12 + Math.sin(r) * 10}
              x2={12 + Math.cos(r + 2.1) * 5.2}
              y2={12 + Math.sin(r + 2.1) * 5.2}
            />
          );
        })}
      </g>
    </svg>
  );
}
function Operation({ approval: { tool, args } }) {
  const readable = (s) =>
    String(s).replace(
      /[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,
      (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"),
    );
  if (tool === "edit" && Array.isArray(args.edits))
    return (
      <div className="approval">
        <strong>{readable(args.path)}</strong>
        {args.edits.map((e, i) => (
          <Diff
            key={i}
            text={
              "@@ Change " +
              (i + 1) +
              " @@\n-" +
              readable(e.oldText).replaceAll("\n", "\n-") +
              "\n+" +
              readable(e.newText).replaceAll("\n", "\n+")
            }
          />
        ))}
      </div>
    );
  const content =
    tool === "write"
      ? `Write ${args.path}\n\n${args.content}`
      : tool === "consult"
        ? `${args.reviewers.join(" + ")}\n\n${args.task}`
        : tool === "cli_turn"
          ? args.prompt
          : args.command || JSON.stringify(args, null, 2);
  return <pre className="approval">{readable(content)}</pre>;
}
function EditDialog({ config, close }) {
  const [value, set] = useState(config.value || ""),
    [error, setError] = useState("");
  const Input = config.multi ? "textarea" : "input";
  return (
    <Dialog title={config.title} close={close}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await config.save(value.trim());
            close();
          } catch (e) {
            setError(clean(e));
          }
        }}
      >
        <Input
          data-focus
          className="field"
          rows={7}
          maxLength={config.limit || 120}
          value={value}
          onChange={(e) => set(e.target.value)}
        />
        {error && <p className="warning">{error}</p>}
        <footer className="modalFoot">
          <button type="button" className="secondary" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={!value.trim()}>
            Save
          </button>
        </footer>
      </form>
    </Dialog>
  );
}
const isPopout = new URLSearchParams(window.location.search).has("popout");
createRoot(document.getElementById("root"), {
  onUncaughtError(error) {
    console.error("Workspace render error:", error);
    const fallback = document.createElement("main");
    fallback.className = "splash";
    const bar = document.createElement("div");
    bar.className = "drag";
    const msg = document.createElement("p");
    msg.textContent =
      "The workspace could not be displayed. Reload or close and reopen the app. Saved sessions remain on disk.";
    const detail = document.createElement("small");
    detail.style.opacity = "0.7";
    detail.textContent = String(error?.message || error || "").slice(0, 240);
    const btn = document.createElement("button");
    btn.className = "primary";
    btn.textContent = "Reload workspace";
    btn.onclick = () => location.reload();
    fallback.replaceChildren(bar, msg, detail, btn);
    document.body.replaceChildren(fallback);
    if (!isPopout) api("stop").catch(() => {});
  },
}).render(isPopout ? <PopoutView /> : <App />);
