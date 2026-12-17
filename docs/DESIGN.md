# Optical Bench — design plan

> **Superseded.** Fulgurite (`docs/FULGURITE.md`) is the whole interface since 0.2.27, in every
> ground. This plan describes what it replaced and is kept for history.

Hand-off doc for whoever continues this (including GPT-6.3 Astra). It covers the concept, the
rendering design, every surface, motion, the feature map, and what is still open. Section 9 lists
the files.

---

## 1. Concept: the agent is light, the interface is optics

Most AI desktop apps are flat panels on a gradient. This one is an **optical bench** seen from
above: a dark machined breadboard with real lit glass instruments standing on it.

- **The agent is a lamp.** One real light source hovers over the bench. It follows your attention:
  it eases toward the pointer, rests over the composer when idle, and moves toward the newest
  output while the agent works. When it is busy it brightens, and caustics crawl across the bench.
- **The model's colour is the lamp's colour.** Each model family has its own colour temperature,
  and switching model re-tints the room. You can tell which model is "in the room" without
  reading a label.

  | Source       | Colour                                     | Character           |
  | ------------ | ------------------------------------------ | ------------------- |
  | Claude       | 2900 K amber filament                      | warm, slightly soft |
  | Gemini       | 7200 K with a violet LED edge              | cool, crisp         |
  | GPT          | 5200 K neutral with a faint green phosphor | white, clinical     |
  | Local models | 1900 K ember                               | red-orange, dim     |

- **Every surface is an optical material**:

  | UI part                  | Physical object                  | What you see                                                                    |
  | ------------------------ | -------------------------------- | ------------------------------------------------------------------------------- |
  | Sidebar, inspector, dock | thick frosted borosilicate slabs | visible edge thickness, bevel glints, soft shadow on the bench                  |
  | Composer                 | an optical flat with a lens      | the send button is a coated lens element with anti-reflection iridescence       |
  | Messages                 | thin acrylic plates              | the left edge is a light guide glowing in the colour of the model that wrote it |
  | Tool calls               | small prisms                     | each tool family has a spectral signature (table below)                         |
  | Context usage            | a glass vessel                   | luminous liquid fills it; the readout says how full                             |
  | Recalled memories        | motes of light                   | they drift into the composer when a turn recalls them                           |
  | Orchestration            | extra lamps                      | one small coloured light per worker CLI                                         |
  | Permissions              | an iris diaphragm                | open = full access, stopped down = approvals required                           |

  Tool spectral signatures: read/search = cyan 490 nm, edit/write = amber 590 nm,
  shell = green 530 nm, web/browser = violet 420 nm, sub-agents = magenta, errors = deep red 650 nm.

- **Nameless.** No logo and no product name anywhere in the interface. The window title is the
  folder and session. The lamp is the identity. The Windows executable still needs an icon, so
  it is an unmarked glass tile.

**Light theme ("daylight bench").** The same physics with different values: a white ceramic
breadboard, clear acrylic panels, the key light as low sun from the upper left, crisp short
shadows and almost no haze.

---

## 2. Light model: real light, cheap

The DOM layout becomes the 3D scene. Panel rectangles (sidebar, composer, deck plates, dock,
inspector) are measured with a ResizeObserver and passed to the shader as uniforms, up to 12
rounded boxes. Each box has a height above the bench, so the shader knows where the real glass
is and lights it correctly.

### Background pass (canvas behind the DOM)

1. **Backdrop.** GPT-6.3 Astra's revision replaced the aluminium breadboard with **refracted
   silk**:
   - Three ruled ribbons fold over a deep blue field (a pale sky in the light theme). Their fine
     fibres are filtered with `fwidth`, so they stay clean at any render scale.
   - A sparse, slightly parallaxed star plane appears in dark mode only.
   - The lamp tints the third ribbon and the glow around it.
   - A 2D canvas "filament" (a twisted torus, `ui/optics.jsx`) sits above the start heading.
     Each orchestration worker adds an orbiting dot.
2. **Shadows from the real panel rectangles. Analytic, no ray march:**
   - For each bench pixel, project toward the lamp onto each panel's height plane, then evaluate
     the rounded-rectangle SDF there.
   - Penumbra width = height × lamp radius / lamp distance, so shadows harden near the panel and
     soften further out, as in a contact-hardening soft shadow.
   - Cost: about 12 SDF evaluations per pixel.
3. **Caustics through glass.** Light passing through each panel focuses into a caustic net on the
   bench inside the shadow footprint:
   - an iterated sine warp of the projected coordinates
   - R, G and B sampled at slightly different projections, which gives real dispersion fringes
   - intensity rises with agent energy
4. **Lamp.**
   - inverse-square falloff with a physical radius
   - Lambert on the bench and GGX-like specular on the anodised surface
   - visible as a small bloomed emitter only when it is not hidden behind a panel
5. **Volumetric haze.** Analytic in-scattering integral along the view ray for the lamp: a closed
   form, costing about two `atan` calls per pixel.
6. **Grade.** ACES filmic tone map, blue-noise dither (no banding), vignette.

### Foreground pass (separate canvas over the DOM, `pointer-events: none`, additive blend)

Only the panel **edges**:

- bevel normal taken from the SDF gradient
- Fresnel specular rim from the lamp
- chromatic dispersion fringe: R, G and B rims offset by 0.6 px along the normal
- small glints on corners where the bevel curvature faces the lamp

Pixels far from any edge exit early, so this pass is almost free.

### Performance budget

Target: under 2 ms of GPU time on integrated graphics at 40 fps, and **0 % when idle and unfocused**.

- **Adaptive resolution.** The background renders at 20–60 % of device pixels. The scale follows
  _frame delivery_ (raw rAF intervals against the display's refresh), not the engine's own pacing:
  it drops by 15 % when frames are being dropped and recovers in 6 % steps. Bench holes are
  anti-aliased against the current scale, so they stay clean when it drops. Measured on the Radeon
  8060S at DPR 2: it settles at 0.56 with no dropped frames.
- **Frame pacing.** Up to 60 fps while the pointer moves or a send flashes, 30 while the agent
  works, 20 at rest, 8 unfocused, nothing when hidden.
- **Reduced motion.** One still frame, refreshed once a second so shadows follow layout changes.
- **CSS light variables.** `--lx/--ly/--le` move in about 1 % steps, written only when they change,
  because each write repaints every glass panel.
- **Fallback.** When WebGL2 is unavailable (or GPU disabled), a static gradient with the same
  palette.

---

## 3. Layout: aired out

- **The window is the bench.** Every panel floats 10–14 px from the window edges and from each
  other. Nothing is flush, so you always see the lit bench between instruments.
- **Left rail** (256 px, glass slab):
  - folder switcher
  - new session and search
  - running jobs with live timers
  - sessions; each row carries a dot in its last model's colour and a red marker when it
    stopped mid-turn
  - bottom row: settings, engine, connections
- **Top strip** (no panel, text straight on the bench):
  - left: folder / session title
  - right: iris (permissions), Orchestrate, Terminal, Browser, Inspector
- **Centre column**, max 820 px:
  - The thread reads as a stack of plates with depth: older plates sit lower and slightly hazier
    (mask gradient into the haze).
  - When the model changes between turns, a **handoff divider** appears:
    "Claude Opus continued from GPT-6.3 Astra".
- **Composer**: an optical flat floating above the bench (it has the tallest shadow). The lens
  send button sits on the right; above it is a hairline readout of folder · model · access
  · memory.
- **Start screen.** No title, no logo. The lamp hangs over the composer. Underneath are three
  plates:
  1. **Stopped mid-way.** Sessions whose last turn failed or never got a reply, with one-click
     **Claude** / **Gemini** continue buttons.
  2. **Light sources.** Claude / Gemini / Claude-via-Antigravity / GPT, each with a live quota
     meter (Claude rate-limit windows, Antigravity weekly quota). Click one to make it the lamp.
  3. **Instruments.** Terminal, Browser, Memory (count learned), Connections, Orchestrate,
     Worktrees.
- **Readout strip** along the bottom of the window, in small mono like oscilloscope text:
  - context %, session tokens, API-equivalent cost
  - Claude window left, Gemini weekly left
  - memories recalled for this turn
  - engine (WSL / local) and version

---

## 4. Materials (CSS side)

- **Glass panel:**
  - translucent base, `backdrop-filter: blur(18px) saturate(1.4)`
  - a fixed-attachment radial highlight at `var(--lx) var(--ly)`, so the face brightens on the
    side facing the lamp
  - inner top-edge 1 px highlight
  - outer 1 px dark line for thickness
  - the shadow comes from the WebGL pass, not CSS `box-shadow`, so it matches the light direction
- **Etched labels.** Uppercase mono at 10.5 px with 0.14 em tracking and a faint inner glow, like
  laser-etched instrument markings.
- **Light guides.** The left edge of each assistant plate is a 2 px line in the model's colour.
  It brightens while that message streams.
- **Lens button.**
  - conic-gradient thin-film coating (purple → green → gold), rotated by the light angle
  - concentric rings and a specular dot at the light position
- **Iris toggle.** An SVG with 6 blades; they rotate and close when approvals are on.
- **Fonts** (all bundled and offline):
  - Newsreader italic for rare poetic moments (empty states)
  - Manrope for UI text
  - JetBrains Mono for readouts, labels and code

---

## 5. Motion

- **Send.** A thin beam (gradient line) travels from the lens up into the thread in 380 ms. The
  lamp flashes brighter for 600 ms.
- **Streaming.** The light guide of the current plate pulses gently. Caustic speed doubles.
- **Tool start.** The prism chip shows a moving spectral sheen.
- **Tool end.** The sheen freezes into a static spectral line.
- **Turn ends.** The lamp eases back toward the composer.
- **Error.** The light guide turns deep red, and the "Stopped mid-way" marker appears on the
  session row.
- All motion uses `transform`/`opacity` or the shader. No layout thrash.
- `prefers-reduced-motion` and the app's own Reduce-motion setting freeze everything to a still
  frame.

---

## 6. Feature map

From the original request list. The left column is the request; the right is where it lives now.

| Request                                                         | Where it lives                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude / Gemini usable directly, continue from the last message | `desktop/cli.mjs` runs Claude Code / Antigravity per turn (stream-json). The handoff transcript carries the session across vendors; `--resume` / `--conversation` are reused when the same CLI continues. UI: model picker, start-deck continue buttons, the resume bar under a failed turn, `/continue`.                                                                                                                                                                                                    |
| Automatic semantic memory, never entered by hand                | `desktop/memory.mjs`: local Model2Vec embeddings, captured after every reply and recalled by meaning. The Memory tab lists, forgets and clears; pinned notes are optional.                                                                                                                                                                                                                                                                                                                                   |
| Semantic session search                                         | `engine.mjs` `vectorize`/`meaning`: Ctrl+K finds sessions by meaning.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Parallel implementation in isolated git worktrees               | `desktop/worktrees.mjs` (`implement_parallel` tool, Orchestrate on + Code mode).                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Integrated terminal, embedded browser preview                   | `ui/workspace.jsx` Dock (xterm + node-pty; WebContentsView browser with capture → attachment).                                                                                                                                                                                                                                                                                                                                                                                                               |
| Signed automatic updates                                        | `desktop/updates.cjs` (ed25519 manifest, `release-public.pem`; set the feed under Connections).                                                                                                                                                                                                                                                                                                                                                                                                              |
| Sunflower lectures, installed simulation and lab software       | `desktop/host.cjs` (lectures, apps, windows), `desktop/lab.mjs` (`lab_inventory`, `applications`, `window_view` tools).                                                                                                                                                                                                                                                                                                                                                                                      |
| Orchestration as a mode, off by default                         | Top-strip Orchestrate toggle. Worker CLIs are chosen in Agents.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Permissions off by default, one button to turn approvals on     | Iris toggle (`prefs.ask`); CLI turns also respect it (`cli_turn` approval).                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| See and show images, browser, usage understanding               | Image tool results render inline (`pictures`); `browser_view`, `window_view` and `usage` tools. The readout strip and inspector show quotas.                                                                                                                                                                                                                                                                                                                                                                 |
| Web access                                                      | `web_read` tool (`lab.mjs`), the Web toggle in Connections.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Nameless, no icon                                               | Done in the UI. The exe icon is an unmarked glass tile.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Work through usage limits, overnight (`/supergoal`)             | `ui/supergoal.mjs` (pure scheduling: verdicts, limit waits, fallback model, pacing, time parsing, the round prompt) and `ui/supergoals.jsx` (15 s ticker, strip, dialog). Each round ends with `SUPERGOAL: CONTINUE / WAIT <min> / DONE / BLOCKED`. A limited model is retried every N minutes (a refused request costs no quota); ChatGPT's limit error carries no reset time, so the dialog also takes a start time. `keepAwake` (power-save blocker + no background throttling) while any goal is active. |
| Parallel workers outside Git                                    | `implement_parallel` tasks may each own one existing subfolder (`folder`), edited in place; overlaps are refused. Workers run 5–60 min; a worker that hits its limit reports `limited`.                                                                                                                                                                                                                                                                                                                      |
| The model can show anything it makes                            | `ui/components.jsx` markdown: local images through the `pi-file:` protocol, paths and folders as links (with reveal), `.html/.svg/.pdf` and localhost links in the built-in browser (`host.allowFile` roots), runnable files only revealed. `recall_memory` tool for searching memory by meaning.                                                                                                                                                                                                            |
| Copy                                                            | Electron `clipboard` over IPC (`copy`); the renderer's clipboard permission is denied on purpose.                                                                                                                                                                                                                                                                                                                                                                                                            |
| Claude / Gemini narrate                                         | CLI turns are stored with `segments`, so text and tool rows interleave; Claude text blocks get paragraph breaks; both CLIs are told to say what they do before tools.                                                                                                                                                                                                                                                                                                                                        |
| Background stays live                                           | Settings → Appearance toggle (`prefs.live` → `liveBackground`).                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Desktop apps                                                    | `desktop/apps.cjs`: grouped catalog (Program Files and per-user installs, `C:\tools` zips, WinGet packages) plus an allowlist of Start Menu shortcuts. `lab_inventory` lists the command-line side (Octave, LTspice batch, KiCad CLI, Arduino CLI, VSPAERO, CalculiX, PrusaSlicer, CuraEngine, OpenSCAD, Inkscape, clang++, CMake, Godot console…).                                                                                                                                                          |

**New in this pass:**

- stalled-session detection (`engine.mjs` `tailState`)
- vendor-coloured session dots
- handoff dividers
- recalled-memory chips on turns
- quota-aware continue buttons
- the readout strip

---

## 7. Still open — where to push further

1. **Lamp targeting.** Partly done: while busy, the lamp drifts to the last `[data-lamp='work']`
   element (the streaming plate or the busy line). Still to do: follow the plate's growth smoothly,
   and add a hold-still mode while the user selects text.
2. **Per-worker lamps during orchestration.** Up to 3 extra point lights, coloured per vendor,
   orbiting the lead lamp while `consult` / `implement_parallel` run.
3. **Temporal accumulation.** Reproject the previous frame and blend in jittered samples. That
   would allow ray-marched glass blobs (the earlier prototype) at almost no cost, giving true
   refraction through the composer.
4. **Glass vessel for context.** A small dedicated canvas in the inspector: a ray-marched cylinder
   with a liquid level equal to the context percentage, and caustics underneath.
5. **Memory motes.** When `recalled.length > 0`, spawn N motes in the shader that travel from the
   screen edges to the composer.
6. **Vendor lamp colours, seen for real.** `test/look.mjs` only has the fixture's local model
   (1900 K, very orange). Check the Claude (2900 K), Gemini (7200 K + violet) and GPT lamps against
   real sessions and tune `sources` in `raylight.js`. Gemini on the light theme needs a look.
7. **Prompt caching and pi packages.** Check `~/.pi/agent/settings.json` packages. Make sure
   prompt caching is on for Anthropic/OpenAI providers in the Pi SDK, and expose a cache-hit
   readout (`usage.cacheRead`) in the readout strip.
8. **Supergoal, seen for real.** Unit-tested and screenshot-tested, not yet through a real ChatGPT
   limit cycle or a full night. Watch the first overnight run: the round prompt, the WAIT lengths the
   model chooses, and whether the fallback hands back to the primary model on time.
9. **Installer.** `makensis` is missing on this machine. `scripts/install-unpacked.ps1` installs
   `release/win-unpacked` over the current install and keeps a backup. Installing NSIS
   (`MAKENSIS=/path`) restores the Setup.exe.

---

## 8. Checks

- `npm test`: engine with a fake OpenAI server, approvals, branches, consultants.
  `test/features.test.mjs` covers:
  - semantic memory recall by meaning (paraphrases, not keywords), plus the "don't remember"
    opt-out
  - worktree listing
  - rejection of tampered or foreign-signed update manifests
  - CLI cancellation
  - the Antigravity argument limit
- `node test/cli-live.mjs <model> [--code]`: real Claude Code / Antigravity turns, resume,
  cross-vendor handoff, file edits. Uses an isolated `PI_CODING_AGENT_DIR`.
- `node test/handoff-preview.mjs <session.jsonl>`: shows what a CLI model receives when it takes
  over a session.
- Smoke: Electron does not run inside this WSL (missing `libnspr4`). Run the smoke from Windows
  node against `release/win-unpacked/Pi Desktop.exe`:

  ```
  node \\wsl.localhost\ubuntu\home\username\pi-desktop\test\smoke.mjs "<exe>" "<shots dir>"
  ```

- Look: `test/look.mjs "<exe>" "<shots dir>"` drives the real app with the GPU on. It saves
  screenshots of the start deck (lamp in two positions), a conversation, the terminal dock and
  the light theme. It prints the rAF rate, the bench's render size, the GPU name and any page
  errors.

---

## 9. File map

| File                 | Role                                                                                      |
| -------------------- | ----------------------------------------------------------------------------------------- |
| `ui/raylight.js`     | WebGL2 light engine: background bench pass and foreground edge pass                       |
| `ui/workspace.jsx`   | Light component, start deck, dock (terminal and browser), connections, usage              |
| `ui/light.css`       | Optical-bench materials and layout. Loaded after `style.css`, which holds the base layout |
| `ui/app.jsx`         | App shell, send/continue logic, top strip, readout strip                                  |
| `ui/components.jsx`  | Transcript (plates, handoff dividers, tool prisms), picker, dialogs                       |
| `ui/panels.jsx`      | Inspector (Agents/Usage, Memory, Changes) and Settings                                    |
| `desktop/cli.mjs`    | Claude Code / Antigravity as direct models                                                |
| `desktop/engine.mjs` | Pi SDK engine: runs, sessions, CLI runs, memory, search, stalled detection                |
