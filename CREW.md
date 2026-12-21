# UAD experiment teams

Choose **Code → Orchestrate** (or **Agents → Draft experiment team**). For long projects enable **Supergoal → Orchestrate**, set a stop time, and keep the desktop open and awake. New shell: `uad` shows examples. This installation uses `~/.local/bin/uad`, Node, `~/pi-desktop`, `~/.local/share/desktop-lab`, the user systemd manager, `~/.config/systemd/user/uad-lab.slice` and bubblewrap. CLI leads need permission to use shell commands. Don't grant blanket permission just to avoid a prompt.

- **Astra lead → Helium workers:** decompose into separate questions with `delegate_agent`. Give one worker the control and another the candidate; make the lead choose the metric before seeing proposals. Supervisors can coexist with delegation. Use `ask_supervisor` with `briefOnly:true`, `question`, `evidence` and `decision` (`direction`, `allocation`, or `audit`). This native tool needs a Pi lead. CLI leads can delegate an advisor instead.
- **Helium or Haiku lead → Glimmer workers:** use `uad agents` below. No project-specific CLI configuration needed. Cloud providers use account quotas and receive delegated context. Use approved providers only.
- **Local only:** select **Glimmer Team** as lead; explicitly request only `glimmer` workers and no cloud fallback/supervisor. Three fresh workers plus the lead share four model sessions. Don't alternate with single-session Glimmer/Qwen: they share a server port. Configure the Team launcher and model registry together. 98,304 is capacity per slot, not a guarantee of full-window throughput. Model memory and GPU are separate from experiment quotas.

```sh
uad agents --concurrency 2 --tasks '[{"target":"glimmer","role":"auditor","task":"Check leakage","handoff":"Public loss matches the hidden router"},{"target":"glimmer","role":"experimenter","task":"Propose a matched sham"}]'
uad agents --survey glimmer --depth wide --question 'Which competing explanations are testable?'
uad agents --survey glimmer --depth deep --question 'What would falsify causal introspection?'
uad agents --compare helium,haiku,glimmer --judge glimmer --question 'Design a matched public-loss control.'
```

Wide runs three perspectives concurrently. Deep runs research → audit → experiment design with bounded handoffs. Both finish with a separate synthesis. Comparison gives the same brief to all workers, then supplies lettered excerpts to the judge. These are not independent replications or guaranteed web searches. Check sources and rerun measurements. Reviews are the default; for edit work use Git worktrees and inspect diffs. Workers return reports to the lead, not to one another automatically.

## Isolated CPU experiments

Use `experiment_batch` with `jobs` in Pi Code, or pipe JSON to `uad lab`. No host project mount; pass small inputs in the code. Standard library, NumPy and SciPy are available. Results are bounded stdout/stderr JSON lines in completion order. A nonzero exit means at least one failed. Temporary files disappear. Example:

```sh
uad lab <<'JSON'
[{"name":"control","units":1,"seconds":30,"code":"print(sum(i*i for i in range(11)))"},{"name":"formula","units":1,"seconds":30,"code":"print(10*11*21//6)"}]
JSON
```

One unit is up to 1 CPU and 1 GiB, with a global 4-unit slice. Eight jobs per batch maximum. Units are ceilings, not reservations of physical cores. Queue time is outside job runtime. Host services, CLI tools, agent shells and GPU inference are **not** sandboxed by this mode. Never run untrusted host commands. Lab jobs are separate systemd services; stopping the client may leave a job running until its limit. No automatic fallback to unrestricted execution.

## Overnight handoff

Use one falsifiable decision per round. Before launching, compare the effective masks, datasets, seeds and costs, not just configuration names. Write `SUPERGOAL.md` and `EVIDENCE: effective test key | result, path and decision` followed by `SUPERGOAL: CONTINUE — next test`. While the batch runs, prepare analysis or ask for an independent critique. Use `WAIT` when results are required. Pi can watch one background batch at a time; CLI leads must manage shell waits/markers. Keep an explicit stop time. Repeated or missing keys trigger redirection and eventually a block. Matching is textual, not semantic. A new key isn't proof of progress. Six recent entries are carried across rounds, and direction is revisited every fourth round. Use `DONE` for an ordinary completed goal, `BLOCKED` for a real blocker. Persistent mode keeps exploring after milestones. Review a blocked goal before resuming.

Example brief: **Test whether a hidden-state routing signal adds held-out value beyond the strongest matched public-loss policy. Freeze the evaluation split. Include a shuffled-state sham, equalize cost, and report uncertainty across seeds. Reject the claim if the intervention fails. Do not train a larger model just to rescue a negative result.**
