# Boomerang

Canvas ↔ Figma round trip for Claude Design canvases: `boomerang.mjs` (CLI), `lib/` (render, walk, patch, apply),
`plugin/` (the Figma development plugin), `test/` (the sample board and scenarios). README.md is the user guide; `skill/` is the
`boomerang` Claude skill: how Claude runs the round trip, plus its references (round trip, lessons, troubleshooting).
Other skills fetch this repository on demand and read `skill/SKILL.md`, so keep it working from a fresh clone.

## Rules

- Project-agnostic, public, MIT. Never commit a user's canvas, board, screenshots, data folder (`.boomerang/`) or any
  project name from where the tool was used. Test with the sample board in `test/fixtures/canvas/` only.
- Never commit the canvas runtime (`runtime/dc-runtime.js`): it is the Design canvas's own code.
- The Figma plugin code is plain ES2017 (no optional chaining, no `??`): it must run in every Figma plugin sandbox.
- `npm test` before every commit; add a scenario to `test/scenarios.mjs` for every new kind of edit that comes back.
- A change to what comes back from Figma updates README "What comes back" / "Limits" and `skill/references/`.
- Everything here is public. Skill notes and lessons are general rules (what breaks, why, what to do instead), with
  examples from the sample board only: no names, accounts, folder paths, project names or chat history.
