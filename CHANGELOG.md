# Changelog

## 0.2.34

- **Local update no longer downgrades the app.** After installing a release, the button could offer an older source folder and copy its code over the new version. Older folders are now refused, with the reason shown in Settings.

## 0.2.33

Measured on a real profile with 276 sessions (254 MB), development build before and after:

|                                                    | Before               | After  |
| -------------------------------------------------- | -------------------- | ------ |
| Launch to usable composer (after the first launch) | 6.8 s                | 0.6 s  |
| Session list                                       | 4.2 s                | 0.05 s |
| Engine load of a 33,000-entry session              | 6.8 s, all rows sent | 0.5 s  |
| Keystroke in a long chat (median)                  | 108 ms               | 23 ms  |
| Frame time while a reply streams (95th percentile) | 50 ms                | 21 ms  |

- **A runaway command can no longer freeze the computer.** Under WSL one command could take half of the machine's memory while Windows was already nearly full, which locked up both. UAD now watches free memory on both sides and stops the agent command that is using it up, tells the agent why, and shows you a notice. Steady long runs and your own programs are left alone.
- **Large sessions no longer freeze the window.** One endless turn could defeat the 80-entry limit and send tens of thousands of rows, even on hover. Limits now always hold, older entries load in pages, and engine messages are read in linear time.
- **Less typing lag.** Typing and streaming redraw only what changed. The local-update check no longer blocks the window while WSL is busy.
- **Ship remembers your choice** when you open another session. The arrow beside it opens the crew: one row per role, models grouped by provider, and a note when the advisor is the same model as the lead.
- **Sidebar by day**, cleaner automatic titles, old smoke tests filed under Test sessions, and "failed" shown only for real failures, not for turns you stopped.
- **Search puts matching titles first.** A match inside an old conversation can no longer jump ahead of the session you typed the name of.
- **Attachments fold** into a file row instead of filling your message. Repeated errors are shown once.
- **Guards for long runs.** Whole-disk searches, which cross into the Windows drive under WSL, are refused with a better suggestion. A command with a timeout of five minutes or more is pointed to `run_background` first.
- Ending a goal also cancels its simulation when only one is running.
- Teams work when the engine runs directly on Windows; their local channel failed to open there.
- Old update backups are removed automatically; the newest two are kept.
- Orchestration crew with live model swaps, a Team panel and pop-out windows. See [CREW.md](CREW.md).
- Goals with up to four background simulation slots, checkpoints and wake-up on completion.
- Model tuner with live tokens per second, AI-written session titles and a local runtime update button.

## 0.2.32

- Worktree changes are applied atomically and committed worker changes are kept; incomplete snapshots stop instead of losing work.
- Stricter browser, sandbox and update checks. Windows paths, browser discovery and the Quality Lab runner work on Windows.
- Managed background jobs that wake the chat, and automated checks on Windows and Linux.

## 0.2.31

- Replaced the 5 flat 2D extra background shaders (Aurora, Nebula, Rain, Ember, Canopy) with 5 high-resolution 3D relief WebGL2 vistas baked with 2×2 supersampled raymarching and animated live with depth parallax, water/rain reflections, drifting mist, aurora, magma flow, and GPU particles: **Fjord**, **Orbit**, **Shrine**, **Caldera**, and **Karst** (with automatic migration from old scene names and real `.webp` preview plates in Settings).
- Styled default user messages as crisp square CLI-style prompt bars matching the "Stopped" and "The last turn didn't finish" bars (monochrome 1px left ink rule, subtle rectangular fill, `>` prompt, zero colored accent bar).
- Removed the colored focus highlight/glow on the chat composer bar and restored the neutral ink send key; default corner roundness is now Sharp.
- Fixed tool-call checkmarks sitting mid-row (CSS `flex: 1` override from `.tool summary span`) and flipping upside down when expanded; moved the rotating disclosure chevron to the left so the status checkmark/icon stays flush at the far right end of every tool row.

## 0.2.30

- Instant loading for large chats: the engine caches parsed session snapshots by file mtime/size and slices initial opens to the latest 80 entries (aligned to user turns), while the sidebar prefetches sessions on hover and caches recently opened chats in memory. Older entries load seamlessly on demand or when searching.
- Replaced the sharp Source Serif 4 chat font with Inter (normal weight, non-italic user messages) for cleaner, softer readability.
- Expanded Appearance and Workspace customisability in Settings (accent colors, 3×3 background scene selector, animation speed, background blur, transcript opacity, font/size/density/width/corner/message-style controls, reset to defaults, and default mode/effort/send-shortcut/auto-scroll options) and polished the live run and inline tool-use bars.

## 0.2.29

- Removed the Fulgurite branching visuals across the interface: the home specimen and branch inspector tray, sidebar/header/search silhouette glyphs, tool-row twigs, and the conversation margin trace. Running and recently finished sessions in the sidebar now show a minimal status dot instead.

## 0.2.27

- One house instead of four skins. Fulgurite is now the whole interface on every ground: Sand, Tide, Summit and Erg change what lies behind the room and nothing else. The old rounded glass panels, pills, chat bubbles, vendor colours and the "What do you see?" headline are gone.
- Square, hairline chrome throughout: sidebar, top bar, composer (a square send key), dialogs, inspector, toasts, switches and the context gauge. Icons are drawn thin. Floating sheets cast their shadow to the right, away from the one light.
- Two typefaces only: Source Serif 4 with optical sizes for language, JetBrains Mono for facts. The Typography, Light palette and Serif replies settings are removed.
- The glass is everywhere, quietly: every tool row carries the twig its calls grew, the session's silhouette sits beside its title and in search results, and the margin trace grows in every ground.
- Every conversation opens on its folio (accession number, title, facts, place, date). In wide windows, the transcript keeps time codes in the left margin while the glass grows in the right; message tools appear when you reach for them.
- The home shows the room's placard (project, how many sessions, since when). Over a landscape, the museum label rests in a pool of shade.
- The ground is sand lit from the left, developed once as a still tile. Spinners and pulses are replaced by steady heat.
- New app icon and in-app mark: a cross-section of the tube. Window controls and the window's first paint match the ground.
- The first-opening strike plays once more for this release; any key skips it.
- Fixed: the search palette marked every command as selected.

## 0.2.26

- Select a branch or choose Inspect to see a cross-section, review its activity and failures, and reopen the session. Use the arrow keys to browse and Escape to return.

- New default scene, Fulgurite: every session leaves the glass its work formed. The home screen shows the latest one with its museum label; the sidebar shows each session's silhouette; a trace grows in the margin of a conversation as tools run.
- Two typefaces (Source Serif 4 for language, JetBrains Mono for facts) and one accent colour that only marks heat: the caret, a running session, glass cooling after a session ends.
- Nothing animates at rest in the default scene: the optical background no longer runs during conversations.
- `node scripts/specimen.mjs <session.jsonl> out.png` renders any stored session's specimen as a still.

## 0.2.25

- Added Erg, a desert wallpaper with wind-blown sand, heat shimmer and a depth-rendered 4K landscape.
- Independent wind and music controls in Erg, muted by default. Volume is remembered; sound fades out on pause, hide or leaving the scenery.

## 0.2.15 – 0.2.24

- Added live WebGL2 scenery (`Tide` and `Summit`), motion/cinema controls, adjustable transcript opacity, and automatic pausing during local GPU jobs.
- Added prefix-stable context folding, cache-gap diagnostics, fixed Antigravity usage accounting, CLI conversation rotation with compact handoffs, bounded economy history replay, and slimmer Claude Code economy tool schemas.
- Added Quality Lab: deterministic dev/holdout fixture suite, sequential AB/BA runner with crash-safe resume, and inspectable run cards in Settings (`lab/`), plus bounded `verify_artifact` checks for HTML, PDF, and data.
- Added recency/frequency ranking in the model picker, per-turn CLI effort routing, tool-call loop and truncation guards, project-job wake handling for sleeping goals, and a one-click Update flow for installing staged Windows builds after close.
- Stabilized chat links, added a detachable expanded browser panel and gallery controls, and warned when `WAIT` is emitted outside a goal scheduler.

## 0.2.14

- Context meter for Claude Code / Antigravity now reports the last request size instead of the turn-summed cache reads (fixes readings like 1.8M / 200k).
- Adaptive reasoning router: high effort for planning, failures, loops and model `diagnose` hints; one level below baseline for execution; low after a green check, read-only steps and edits in economy mode.
- Right panel: Overview (context, live plan from checklists, activity or last run), Artifacts with image previews and Show in folder, per-file Changes with +/- counts.
- Built-in browser full-screen toggle (Esc exits).
- Removed the speed-tier pill beside the model picker; `/fast`, `/balanced`, `/deep` remain.
- `test/live-adaptive.mjs`: opt-in A/B of fixed vs Auto vs Auto+economy on a real bug-fix task.

## 0.2.12 · Reliable multi-message queue, Force Send interrupt & parallel local GPU teams

- **Reliable FIFO queuing & Force Send (`Ctrl+Enter` / `⚡ Now`)**: queue up to 8 follow-up messages (preserving original draft text and attached files cleanly across turns, model switches, and approval toggles); click **⚡ Force send** (or `Ctrl+Enter`, or **⚡ Now** on any queued item) to immediately interrupt the active turn and send in the same session; stopping or errors restore undrained queued drafts & files automatically instead of losing them.
- **Local models as first-class parallel subagents & teams**: enable **Local parallel team** in the Agents panel so local models can orchestrate up to 4 simultaneous local workers in isolated Git worktrees (`implement_parallel`) or multi-perspective parallel reviews (`consult`), mix freely with Claude Code / Antigravity, or be called directly by external CLI agents via `desktop/local-worker.mjs` (`lab_inventory(topic="local_team")`).

## 0.2.11 · Clipboard paste, smart file links, Antigravity vision, image gallery, Computer Use & external-tool recipes

- **Frictionless chat composer**: `Ctrl+V` pastes screenshots directly from the Windows clipboard (`clipboardImage` IPC + global paste listener); attaching, dropping, pasting, and queuing files now works while the assistant is still streaming.
- **Smart file link resolution**: clicking relative or bare filenames in chat (such as `` `review.mjs` ``) resolves cleanly inside the workspace (`findRelativeFile` bounded BFS) instead of showing raw Electron IPC errors.
- **Antigravity native vision**: Antigravity models (`agy`) accept attached images directly without switching models by saving attachments locally (`0o600`) and passing them to `read_file`.
- **Chat-wide Image Lightbox Gallery**: clicking any image in a chat opens a full lightbox with `←`/`→` switching across all chat images, thumbnail filmstrip, zoom (`+`/`-`), and Open / Show-in-folder actions.
- **Built-in Computer Use (`web_browse`) & verified simulation recipes (`lab_inventory(topic)`)**: headless Playwright browser with numbered `[#ref]` interactive clicking, typing, scrolling, native vision screenshots, and HTML→A4 PDF export; runtime-verified simulation recipes (XFoil `PLOP G F` + WSL `xfoil.exe` detection, Gmsh, CalculiX, OpenFOAM, code_aster, FEniCSx, PyMuPDF) + WSL Windows tool discovery (`23 → 65` tools) and fixed `youtube_read` `--no-simulate` subtitle extraction.

## 0.2.10 · Hard-task Arena fixes (subagents, small-model output guard & lean supervisor)

- **Headless CLI subagents unblocked**: `agy` worktree workers now pass `--dangerously-skip-permissions` and `--print-timeout` (fixing headless command stalls), `claude` worktree workers gain `Bash` for in-worktree verification, and partial worker edits on timeout are preserved with inline diffs instead of discarded.
- **Small-`maxTokens` local model guard**: models with `≤ 8192` output tokens (such as local Gufo 4096) receive a chunked-write guardrail and automatically step reasoning down (`output budget`) after a failed `write`/`edit` instead of escalating into an infinite `<think>` truncation loop.
- **Readable lean code & lighter supervisor**: `Token economy` preserves normal code indentation/newlines while keeping prose terse; `ask_supervisor` summarizes large `write`/`edit` payloads and passes `lean` flags (`32 KB` budget vs `96 KB`).

## 0.2.9 · Persistent Explorer goals, code shortcuts, rich media/YouTube & tiered long-context

- **Normal Goal & Persistent Explorer (`/goal`, `/explore`)**: choose between goal-directed rounds that finish cleanly on `DONE` or **Persistent Explorer ∞** which never stops on `DONE`, invents new plans, uses image vision/benchmarks/new mediums, and runs until paused, stopped, or stop time.
- **AI code shortcuts (`locate_symbol`, `project_map`)**: fast mtime-cached symbol definition, body extraction and caller lookup in 1 tool call instead of multi-step `find`/`grep`/`read`.
- **Rich mediums & YouTube (`youtube_read`)**: extracts **XLSX, PPTX, ODS, ODP, EPUB, RTF** alongside PDF/DOCX/ODT (CLI attachment budget raised to 220 KB via stdin streaming); `youtube_read` searches YouTube and reads video metadata, chapters and timestamped transcripts.
- **Upgraded auto-reasoning & 3-tier long-context decay**: multi-signal complexity scoring, loop-breaking escalation on repeated tool calls, green-test step-down, and 3-tier cold archiving (tool outputs, resolved errors, large `write`/`edit` payloads, old attachments & cold replies) with pinned fact anchors and 100% branch-reload `recall_output` recovery.

## 0.2.8 · One-click tier cycling, batch worktrees & universal CLI `/compact`

- **Universal `/compact`**: works across Pi models, Claude Code, and Antigravity — summarizes active CLI threads in-context into a Pi compaction checkpoint, resets the CLI conversation, and shows a 1-click `compact` chip in the readout once context reaches 72%.
- **Fluid controls**: 1-click `fast / balanced / deep` tier cycle pill next to the model selector, live `warm N` badge in the readout when persistent CLI processes are ready, and batch **Apply all** / **Release all** buttons in the Agents panel for parallel worker branches.

## 0.2.7 · Persistent warm CLI sessions, long-context archiving & tier presets

- **Persistent warm CLI pool** (`claude` & `agy` `--input-format stream-json`): keeps up to 3 active CLI processes warm across follow-up turns (3.2x faster Antigravity T2 at 1.4s, 1.6x faster Claude Haiku T2 at 1.3s), auto-evicts on config change or 5-min idle timeout, and tears down cleanly on `/hibernate` or exit.
- **Long-context write & attachment archiving**: folds large older `write` toolCall payloads and older attached PDF/DOCX/text blocks under context pressure while keeping user questions verbatim and every byte recoverable from the session branch via `recall_output`.
- **Fluidity shortcuts**: `/fast`, `/balanced`, `/deep` slash commands switch model + effort cleanly per provider; `/compact` now supports active Antigravity sessions via `agy conversations compact`.

## 0.2.6 · Fast tiered subagents, 1-click worktrees & CLI streaming

- **Fast tiered subagents (`consult`, `implement_parallel`)**: defaults to fast/low-cost workers in economy mode (`claude` Haiku + low effort, `agy` Hydrogen Low), supports up to 4 parallel workers, returns inline diffs immediately, and auto-prunes empty worktrees.
- **1-click / 1-tool worktree management**: inspect diffs inline, safely apply patches (`git apply --check` + untracked files), or release worker branches from the Agents panel or via `manage_worktree`.
- **CLI fluidity & token savings**: streams Antigravity prompts over stdin (`--input-format stream-json`, lifting the 26 KB Windows argument limit to 260 KB), enables `--disable-slash-commands` / `--exclude-dynamic-system-prompt-sections` in lean mode, fixes Antigravity `cacheRead` double-counting, and tightens auto-memory capture/recall to prevent cross-project boilerplate bleed.

## 0.2.5 · Hibernation & cache stability

- **Auto-hibernate** (**Connections → Auto-hibernate**, on by default, or `/hibernate` / `sleep` in the bottom readout): pauses decorative WebGL/canvas loops, clock re-renders, browser bounds polling and background quota checks while inactive or hidden; unloads idle local Swift/Gufo models after 8 minutes of inactivity; replaces continuous 1.5s Supergoal polling with exact-wake timers.
- **Prompt-cache preservation**: keeps system prompts byte-identical across turns by injecting newly-recalled memories at turn boundaries (deduplicated per session), preserves cache-hit ratios across Pi turns, omits repeated `<workspace-context>` on resumed Antigravity turns, and compacts Supergoal follow-up round prompts.

## 0.2.4 · Token economy

**Connections → Token economy** defaults on. It requests brief answers unless detail is needed, compact worker reports and scoped checks. With Compact tool history enabled on Pi models, long successful command and search outputs can be excerpted immediately. This may omit relevant lines. Original text as received from the tool stays in the session; `recall_output` supports exact `find`, offset and limit. Errors flagged by tools, images and user messages are not shortened by this layer. Use `implement_parallel.shared` for common constraints; repeated identical assignments to the same worker and folder are removed within a batch. External CLI providers still control their own internal context. Reproduce the synthetic character comparison with `node test/economy-bench.mjs`; real costs depend on provider caching, retrieval and task quality.

## 0.2.2 development build · adaptive context

- Choose **Auto** on a reasoning-capable Pi model. The first request uses the task heuristic. On later requests within the same run, successful inspection steps can lower effort; repeated tool errors raise it. The model can also mark a built-in tool call `next_phase: routine` or `diagnose` without making a separate routing request. Manual effort disables automatic phase changes. Vendor-managed CLI loops do not expose this control.
- **Connections → Compact tool history** controls a separate optimization for Pi Plan and Code. It abbreviates repeated or superseded large text results and trims older successful observations under pressure. Expensive rewrites are delayed when recent cache reuse exceeds 70%. The latest matching file read is the basis for reverse deltas. This changes only the model view, not the stored session, and never skips tool execution.
- `recall_output` pages original tool text from the current branch using a content ID. The archive is the existing Pi session, not a second database. It cannot recover output already truncated by a tool. Normal SDK context limits and compaction still apply. Avoid assuming an old read represents the current disk state.
- Live activity shows the request number and effort. The Agents usage panel reports tracked Pi requests and cumulative characters omitted; these are not billable-token or monetary savings. `node --test test/adaptive.test.mjs` runs offline checks and a synthetic comparison.

## What's new in 0.2.1

- **Auto effort:** use the reasoning menu to enable a local heuristic based on the request, attachments, recent failures and the model's supported levels. It does not change provider, and manual settings override it. No additional classification request is made.
- **Recovery:** when a local provider stops with no visible output, UAD can continue once in the same session with reduced thinking. A successful subscription CLI turn that only reports completed tools may use one additional summary request against your plan. Interrupted streams are reported rather than blindly replayed.
- **Preview:** Linux/WSL Code mode detects supported Playwright Chromium headless-shell installations and supplies a sandboxed screenshot command. No package installation is attempted by the probe.
