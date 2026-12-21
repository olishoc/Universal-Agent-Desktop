# Universal Agent Desktop (UAD)

Use **Claude Code, Google Antigravity, ChatGPT and local models** in one desktop workspace, with a harness built to finish verified tasks with as few tokens as possible. UAD is an independent, open-source [Pi](https://pi.dev) desktop client (Electron + React + the Pi SDK). It is not an official Pi, OpenAI, Anthropic or Google product.

[Releases](https://github.com/olishoc/Universal-Agent-Desktop/releases) · [Issues](https://github.com/olishoc/Universal-Agent-Desktop/issues) · [Roadmap](docs/ROADMAP.md) · [Changelog](CHANGELOG.md)

![UAD in Orbit, with a draft prompt for an interactive solar system atlas](docs/gallery/orbit.webp)

|                                  Erg · desert dunes                                   |                                  Tide · softer reflections (preview)                                   |
| :-----------------------------------------------------------------------------------: | :----------------------------------------------------------------------------------------------------: |
| [![UAD workspace against sunlit dunes](docs/gallery/erg.webp)](docs/gallery/erg.webp) | [![UAD workspace at sunset with the redesigned ocean](docs/gallery/tide.webp)](docs/gallery/tide.webp) |

**Before opening a project:** Code mode defaults to full access as your OS user. Click **Full access** to turn on approvals. Only open trusted projects. CLI providers use your own accounts and quotas.

## Install

**Windows x64 preview:** download `UAD-<version>-preview-windows-x64.zip` from the latest [release](https://github.com/olishoc/Universal-Agent-Desktop/releases) (under Assets), check it against the `.sha256` file, extract and run `Pi Desktop.exe`. The build is unsigned, so Windows SmartScreen may warn.

## What it does

- **One thread, many models.** Switch between Pi SDK models (ChatGPT, API keys, local OpenAI-compatible servers) and subscription CLIs (Claude Code, Antigravity) mid-conversation. Tool calls, results and status look the same for every provider.
- **Adaptive reasoning.** Choose **Auto**: reasoning effort is re-chosen before _every_ model request inside a task. High for planning, failures and loops, lower for mechanical steps such as running the check after an edit.
- **Token economy.** Terse prose, compact worker reports, folding of old tool output into recoverable references (`recall_output`), version deltas for re-read files, cache-stable system prompts and 3-tier cold decay for very long sessions.
- **Teams.** Turn on **Ship** and an advisor, a researcher and parallel workers help the lead model; the arrow beside it picks each role's model. Or use Supervisor: a second model advises only when asked. Apply or release worktrees with one click.
- **Goals.** `/goal` runs rounds until the model reports DONE. `/explore` keeps planning new work until you stop it.
- **Workspace.** Terminal, built-in browser (full screen, screenshot to chat), PDF/DOCX/XLSX/PPTX/EPUB attachments, clipboard screenshots, image gallery, YouTube transcripts, local semantic memory, artifacts and per-file diffs in the side panel.

## First launch

1. **Already use Pi in WSL?** Select **Use WSL Pi** on the welcome screen, or **Settings → Workspace → WSL · existing Pi**. This uses your default WSL distro, its Node 22.19+ and its managed Pi installation under `~/.pi/agent/install`. Tested with Ubuntu and Pi 1.9.1. An npm-only WSL installation without that layout is not supported. WSL is optional; Windows is the initial engine. You can switch back in Workspace. Prefer WSL for Linux projects.
2. **Connect an orchestrator.** The app reads the selected engine's Pi model catalog, user `models.json` and credentials. When available, it uses Pi's configured default, falling back to GPT-6.3 Astra if listed, then another available model. Click the model name or press **Ctrl+M** to change. Model availability depends on your account. A saved local-server choice that is missing will require reconnection rather than silently switching to a cloud provider.
3. **New account?** Select **Connect** or **Settings → Models**. Sign in through Pi's browser-based ChatGPT flow (saved by Pi; replaces an existing OpenAI login), supply a temporary API key for this process, or discover a local server. Keys entered in the temporary key field aren't stored by the app. Other Pi logins can be set up with `pi` and `/login` outside the app, then restart the engine. Do not share `auth.json`.
4. **Choose a project.** Use **Ctrl+O**. In WSL you can enter `/home/username/project` or select a Windows folder, mapped to `/mnt/<drive>/…`. Only choose trusted projects. New sessions default to a separate `Pi Workspace` under your home if you haven't selected a folder. Existing sessions open in their recorded directory. Open the same session for writing in only one client at a time.
5. **Choose access.** Chat has no tools. Plan enables project inspection. Code adds edits, writes and shell commands; approvals are optional. Code uses PowerShell on Windows, Bash on Linux. Install Git for the changes view; Pi may obtain its own `rg`/`fd` binaries for search if missing. Tool availability depends on your environment.

## Supervisor

In **Plan** or **Code**, choose a tool-capable Pi worker, click **Supervisor** beside **Orchestrate**, and select any different connected Pi or subscription CLI model (such as Claude Code or Antigravity). Supervisor and Orchestrate can run together, including in Supergoal. See [Experiment teams](CREW.md). Click **Supervisor** again to switch advisors or turn it off.

The worker calls `ask_supervisor` only when it needs guidance. Unless `briefOnly` is requested, each call sends a bounded text snapshot of the active conversation, project instructions, notes, recalled memory, tool calls and results to the selected provider. This can include file contents. Images and private thinking are omitted. With approvals on, each call asks first. The supervisor runs in read-only advice mode and returns guidance to the worker, which stays responsible for changes. Normal provider usage charges or CLI plan quotas may apply.

## Claude Code & Google Antigravity

Install `claude` or `agy` in the selected engine environment, then open **Connections → Subscription models → Sign in**. Finish the vendor login in the terminal, refresh the list and press **Ctrl+M** to pick a model. Detection is not proof of access. Antigravity is separate from the legacy Gemini CLI; a working `agy` login does not enable `gemini`.

For example, choose a local tool-capable worker in Code and enable Claude Code as Supervisor for difficult decisions. Alternatively, use Antigravity directly for a second opinion. Context sent to either provider leaves your computer. No subscription is bundled.

The app invokes the vendors' headless CLIs, not an unofficial API bridge. It does not import browser cookies, intercept tokens or convert subscriptions to API credits.

- Install [Claude Code](https://code.claude.com/docs/en/setup) and/or [Gemini CLI](https://geminicli.com/docs/get-started/installation/) **in the same environment as the engine**. For WSL use a terminal in the default distro. Run `claude` and `gemini` interactively and follow each sign-in flow. Claude also supports `claude auth status`. Confirm each works independently. Restart Pi Desktop after installing a CLI.
- **Agents** shows executable detection, not login, quota or subscription eligibility. Enable one or both for the current folder, choose **Plan** or **Code**, then select **Draft team review** and add the question. Example: `Use consult with both reviewers to compare the caching strategies in src/cache. Identify disagreements, then recommend one.`
- The orchestrator chooses whether to call `consult`; a model needs tool-calling support. Turn on approvals before running if you want to review requests. Both reviewers can run in parallel, each in vendor plan mode, with a 4-minute timeout and bounded output. They do not automatically receive the Pi transcript, but can read project material, run configured vendor integrations and send data to the vendor. A reviewer may include project contents in its answer to the orchestrator. Review the task before allowing it. Only the orchestrator has desktop edit tools.
- Your plan must support the CLI and headless usage. Vendor sign-in, policies, quotas and any charges remain separate. The adapter omits common API-key variables to favor CLI logins, but cannot control all vendor-side configuration. Only enable integrations you trust.

## Local models

Start LM Studio (1234), Ollama (11434), llama.cpp (8080) or another compatible local server. Enable its OpenAI-compatible `/v1/models` and streaming `/v1/chat/completions` endpoints. Choose **Settings → Models**, set the port and context size, and select **Discover**. The optional WSL gateway checkbox targets the Windows host instead of WSL localhost; it does not change server bindings or firewall rules. Use only trusted local services. Discovery is explicit for each launch; it does not start, download or verify models. For authenticated endpoints or vision metadata configure Pi's `models.json`. Local discovery assumes text input. Choose Chat if a model cannot call tools. Disable external reviewers for local-only work.

### Muse Glimmer 1.5 on the ROG Flow Z13

[Connect Muse Glimmer to UAD](docs/muse-glimmer.md) using the [Windows Radeon 8060S Gufo patches](https://github.com/olishoc/Muse-Glimmer-1.5-8060s-Optimisation). The optional `swift` profiles support Solo and Team, task-aware Auto reasoning and manual effort levels. The desktop does not bundle Gufo, a model server or weights.

## Daily use

- **Ctrl+K** searches actions, titles, paths and recent conversation text (3+ characters, bounded in-memory index). **Ctrl+F** filters messages in the open thread. The last 80 entries render initially; load earlier entries on demand. Pin, rename, archive/restore, refresh or filter the sidebar by folder. Archive only hides the entry in this app, not Pi's JSONL.
- **Ctrl+N** new session, **Ctrl+B** sidebar, **Ctrl+L** focus, **Ctrl+,** settings, **Ctrl+/** shortcuts. Type `/` for commands. Enter sends, Shift+Enter inserts a line, Up recalls the last prompt in an empty composer, Esc stops generation or dismisses a panel. During generation Enter queues follow-ups (FIFO, with files); Ctrl+Enter forces the message now.
- Paste, drop or select up to 12 files: images (5 MiB each), PDF (50 MiB, page ranges), Office/OpenDocument/EPUB and text (10 MiB). Click the Vision chip to filter models. Double-click a transcript image to fill the window; Escape closes it.
- In a conversation, use the width button next to Agents to switch between standard and wide layouts. Completed turns show elapsed time and an expandable tool summary. The side panel's **Artifacts** tab lists files from successful writes, edits and local Markdown links, with image previews. It is not a filesystem monitor; unlinked shell output is not tracked. Estimated context is marked with ~.
- Supergoal: choose a round limit, optionally expand Schedule & limits, then press Ctrl+Enter. Click the round counter for history, other goals and controls. Pause before editing a goal, save, then resume.
- Expand tool rows, copy code, branch from a reply or use the session menu to branch the current conversation, compact context or export Markdown. Branching copies conversation state, **not files**. Compaction makes a model request. Export contains user and assistant text, not the full tool log or image bytes. Inspect before sharing.
- **Project memory** includes local semantic retrieval and editable notes per folder/engine. When enabled, relevant saved context can be sent to the selected model. Add notes or save a response, then choose whether to include notes in new requests. Notes are not independently summarized or uploaded in the background. Removing notes doesn't remove copies from past model requests or session files. Global personal instructions are in Settings → Workspace.
- **Changes** shows Git status and a bounded tracked-file diff against HEAD. Untracked files are not included in the diff. **Draft diff review** puts the diff into the composer so you can inspect it before sending. Large diffs may be truncated.

## Data and trust

The renderer runs sandboxed with context isolation, local assets and no Node access. A restricted IPC bridge forwards requests to the separate Pi engine. The engine uses Pi's SDK, native session format and user credentials. It deliberately doesn't autoload CLI extensions, project packages, MCP servers or instruction files. The terminal Pi packages are independent of the desktop tool set. There is no shared network daemon.

The engine, shell and vendor CLIs run as **your OS user**, not in a container. Tool approvals and path checks are not a security boundary. Treat repositories, model instructions and output as untrusted. Keep backups; use an isolated environment for untrusted projects. Switching models or enabling reviewers can disclose context to additional providers.

Pi typically stores sessions under `~/.pi/agent/sessions` and credentials under `~/.pi/agent/auth.json` on the engine side. Desktop preferences, pins, templates, drafts and project notes live locally in Chromium profile storage on the UI side and are **not encrypted by this app**. Turning off draft saving clears desktop text drafts. Uninstall retains user data. To reset the UI, close the app and back up then remove its Pi Desktop profile under `%APPDATA%` or `~/.config`. Do not remove the separate Pi directory unless you intend to lose Pi data.

## License

UAD source is available under [Apache-2.0](LICENSE). Third-party assets and dependencies retain their original licenses, including the [MIT-licensed Potion embedding model](assets/MODEL-LICENSE.txt). External model services, CLI software and accounts are not included.

## Development and release

Use Node 22.19+ and npm. `npm ci`, `npm start`. `npm test` runs the real Pi SDK against an isolated loopback fixture and fake reviewer executables (Linux). `npm run smoke` launches Electron with Playwright, a temporary profile and loopback fixture; no paid requests are needed. Screenshots are written to `release/preview/`. `node test/smoke.mjs <absolute-executable> <screenshots-dir>` tests a packaged application. Optional `--check-wsl` on Windows checks your actual WSL catalog, CLI detection and session count without sending a prompt.

Build on Linux with NSIS 3 (`makensis`), `dpkg-deb` and Electron system libraries. Run `npm run dist:win` and `npm run dist:linux` in sequence. `scripts/package.mjs` verifies the Electron archive, stages an allowlist of desktop files, Pi's published Node bundle, theme assets and Photon WASM, then creates the installer and SHA-256 sidecar. `scripts/installer.nsi` defines Windows installation. Revalidate the upstream bundle's externals and API when changing the pinned Pi version. For the portable ZIP use `npm run build`, `node scripts/package.mjs win32 --preview` and `python3 scripts/preview.py` (Python 3.11+). Output: `release/preview-build/`.
