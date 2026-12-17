# UAD harness plan (after 0.2.14)

North star: **verified tasks per token**. A cheap wrong answer counts as a failure. Every phase ships with a measurement, not just a feature.

## Where we are (measured 2026-12-13)

| Area                           | Evidence                                                                                           | Gap                                                                        |
| ------------------------------ | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Adaptive reasoning (Pi models) | Gufo bug-fix A/B, all pass: reasoning tokens 145 fixed-high → 98 Auto → 38 Auto+economy (n=1 each) | n=1; no quality score on harder tasks; CLI providers are vendor-controlled |
| Economy prose                  | Haiku output tokens 1846 → 1334 with economy (n=1)                                                 | No repeated-trial statistics                                               |
| Context folding                | Offline replay 80% fewer characters; 250-turn needle test 36/36                                    | Characters, not billed tokens                                              |
| CLI context meter              | Fixed in 0.2.14 (was the turn-summed cache)                                                        | Antigravity value is an average estimate                                   |

## Phase A: measurement first (1–2 days)

1. **Benchmark suite** `test/bench/`: 12 fixed tasks (bug fix, refactor, feature, multi-file game, doc question, flaky-test diagnosis) with machine-checkable pass criteria.
2. **Runner** that repeats each task N=5 per config and reports pass rate, input/output/reasoning tokens, cache hit, wall time and interventions, as mean ± spread.
3. **Configs**: fixed-high, Auto, Auto+economy, plus each new idea behind a flag. Nothing becomes a default unless its pass rate holds within noise and tokens drop.
4. **Bench tab** in Settings that shows the last run table.

## Phase B: reasoning where it matters

1. **Plan-then-execute split**: the first request plans at high effort and writes a short checklist (shown in the Overview panel). Later steps run at execution effort and escalate when a step fails or the plan changes.
2. **Confidence signal**: let the model attach `next_phase: diagnose|routine` to any tool call (already supported for Pi), and add it to CLI system prompts so Claude Code and Antigravity can request a model or effort switch on the next turn.
3. **Learned table**: store `(provider, step kind, effort) → success` locally and pick the cheapest effort with ≥ 95% success. This replaces the hand-written thresholds once there is enough data.
4. **CLI effort per turn**: set Claude `--effort` / Antigravity tier per user turn from the router's last decision.

## Phase C: stop at the right time

1. **Completion check**: when the plan's checklist is done and the last check is green, end the run with a 3-line report and no extra exploration.
2. **Stall detector**: no file change and no new information in 4 steps means a forced diagnose step or ask the user, so loops do not burn the budget.
3. **Budget guard**: per-task token/time budget in the composer, with a warning at 80% and a summary at 100%.

## Phase D: context that stays small

1. **Session ledger**: a structured, always-current summary (goal, decisions, files touched, open issues) kept as one pinned message, replacing raw history beyond the cache window.
2. **Local compressor**: an optional small local model summarizes folded tool output into 2–3 lines plus the recall id. Only when the local model is idle.
3. **Symbol-level reads**: route `read` of large code files through `locate_symbol` slices automatically.
4. **Cross-provider handoff packet**: when switching models, send the ledger and the last N turns, not the transcript.

## Phase E: subagents without friction

1. **Task cards**: one-line brief + paths + acceptance check. Workers return a diff + check result + ≤ 5 lines. Already partly done; make it the only format.
2. **Auto-merge on green**: when a worker's check passes and the diff applies cleanly, merge it automatically (approval toggle respected) and show it in Changes.
3. **Cheapest capable worker**: route by the learned table (local → Haiku/Hydrogen → larger).
4. **Live worker cards** in the Agents tab: streaming status, diff size, one-click open.

## Phase F: professional polish

Signed installer (NSIS + code-signing identity: needs the owner's decision), auto-update from GitHub releases with signature check, crash recovery, first-run wizard, a CI job that runs `npm test` + the Electron smoke on each push, and issue templates.

## Order

A → B1/C1 → D1 → E2 → B3 → rest. Each step is one revertible commit with a bench table in CHANGELOG.
