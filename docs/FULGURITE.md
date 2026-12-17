# Fulgurite — the house style

When lightning strikes sand it melts the silica along its path and leaves a fulgurite: a hollow,
branching tube of glass, crusted with fused grains outside. Every UAD session leaves one. Its
shape comes from what the session actually did, so no two are alike and nothing in the scene is
decoration.

Since 0.2.27 Fulgurite is the whole interface, not one scene among others. The grounds (Sand,
Tide, Summit, Erg) change only what lies behind the room; chrome, type and details are the same
everywhere. The app should feel like a place that has been kept for a long time: a collection
with accession numbers, a placard by the door, catalogue entries and a ledger of times, lit by
one lamp. It never says so.

## How work maps to glass

| The session                                                        | The specimen                                                                 |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Time                                                               | The main channel, from the broken top end (where it entered) down to its tip |
| A place the agent worked: a top-level folder, a command, a website | A branch, rooted at the middle of that place's activity                      |
| Files and subfolders inside that place                             | Twigs on the branch                                                          |
| Edits                                                              | Thickness, and dark vitrified glass where the most energy went               |
| A failed tool call                                                 | A short spur ending in a dark bead                                           |
| A web request                                                      | A branch that leaves the frame                                               |
| Each of your messages                                              | A joint in the main channel                                                  |
| Anything else (agents, checks)                                     | A nub on the main channel                                                    |

The fine jaggedness comes from a seed on the session id, so a finished session's specimen never
changes.

## Rules

- **One object, one light.** The light always comes from the left, for the specimen and for the
  few shadows in the interface.
- **Orange means heat, nothing else:** the composer caret, the tip of a running session, and glass
  cooling for a minute after a session finishes. No other accent colour.
- **Two typefaces.** Source Serif 4 for language: the agent in roman, your prompts in italic, like
  a printed interview. JetBrains Mono for facts: labels, numbers, paths, controls, code.
- **Nothing loops.** Motion happens only for an event: a branch grows when a tool runs, the
  strike when the studio first opens, the cooling when a session ends. The ground is a still
  image; no GPU work at rest.
- **Never explain the metaphor in the interface.** No captions, no headline. Sessions are
  "sessions", not specimens.
- **Hairlines, not boxes.** Square corners (2 px at most on small controls), 1 px rules, no
  blur, no glow, no gradients on controls, no colour dots. Floating sheets (dialogs, menus,
  toasts) are the only things with a shadow, and it falls to the right.
- **Every detail is a fact.** Accession numbers, counts, durations, dates, times, places. If a
  mark cannot be traced back to session data, it does not belong.

## Surfaces

- **Ground:** sand under the light from the left (`ui/fulgurite/ground.mjs`): a seamless tile
  developed once per theme, a pool of light at the left edge, falling away to the right. Over
  a landscape the same room sits on veils of the ground colour instead.

- **Home:** the room's placard (project, how many sessions, since when), the latest session's
  specimen, its museum label (accession number, title, facts, place, date), and the composer.
  Over a landscape the placard and label rest in a pool of shade at the lower left.
- **Conversation:** a transcript. It opens on its folio (the catalogue entry, kept current).
  Time codes stand in the left margin when the window is wide enough; in the right margin the
  session's trace grows level with each tool call. Each tool row carries a twig drawn from its
  calls in the same grammar (failed call: a dark bead; running: a hot tip). Message tools
  (copy, note, branch) appear on hover.
- **Chrome:** the top bar is a line of type; toggles carry a small square, filled when on.
  The session's silhouette sits beside its title, in the sidebar and in search results.
  Switches are a slide with a square block; the send key is a square of ink.
- **Sidebar:** an index in text (no icons except on New session); each session's silhouette
  next to its title, with an ember at the tip while it runs.
- **Mark and icon:** a cross-section of the tube, a rough ring of fused sand around an
  off-centre hollow (`markPath` in `grow.mjs`). The app icon is the same ring, lit from the
  left.
- **First opening (once per house, about 3 seconds, any key skips it):** two faint flickers from above the
  frame, one frame of sand lit from the side, then heat cooling at the specimen's broken end.
  Skipped entirely with reduced motion.

## Files

- `desktop/shape.mjs` — reads a stored session into `[time, tool, target, failed]` entries
  (engine method `shape`).
- `ui/fulgurite/grow.mjs` — events → specimen geometry; label facts; sidebar silhouettes.
- `ui/fulgurite/paint.mjs` — the photograph: height field, fused grains, melt, shadow. A
  generator, so the UI develops it in slices of a few milliseconds.
- `ui/Fulgurite.jsx` — `Specimen`, `Label`, `Placard`, `Folio`, `Twig`, `Glyph`, `Trace`,
  `Strike`, `Mark`, `Tray`.
- `ui/fulgurite.css` — tokens, ground, and the objects (specimen, label, glyph, trace, strike,
  tray, thin section).
- `ui/fulgurite-chrome.css` — the room: every app surface in every ground, and the mapping of
  the older stylesheets' tokens onto this palette. Loaded last.
- `ui/fulgurite/ground.mjs` — the sand tile under the light from the left.
- `scripts/specimen.mjs` — render any stored session as a still:
  `node scripts/specimen.mjs <session.jsonl> out.png [--light] [--size 1600x1000]`.

The Optical Bench plan (`docs/DESIGN.md`) describes the previous default and still applies to
the parts it covers that this file doesn't.
