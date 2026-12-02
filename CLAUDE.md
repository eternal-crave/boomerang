# Boomerang

Canvas ↔ Figma round trip for Claude Design canvases: `boomerang.mjs` (CLI), `lib/` (render, walk, patch, apply),
`plugin/` (the Figma development plugin), `test/` (the sample board and scenarios). README.md is the user guide; the
`boomerang` skill (in the user's skills folder) is how Claude runs the round trip and holds the notes and lessons.

## Rules

- Project-agnostic, public, MIT. Never commit a user's canvas, board, screenshots, data folder (`.boomerang/`) or any
  project name from where the tool was used. Test with the sample board in `test/fixtures/canvas/` only.
- Never commit the canvas runtime (`runtime/dc-runtime.js`): it is the Design canvas's own code.
- The Figma plugin code is plain ES2017 (no optional chaining, no `??`): it must run in every Figma plugin sandbox.
- `npm test` before every commit; add a scenario to `test/scenarios.mjs` for every new kind of edit that comes back.
- A change to what comes back from Figma updates README "What comes back" / "Limits" and the skill's notes.
