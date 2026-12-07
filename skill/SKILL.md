---
name: boomerang
description: Round-trips a Claude Design canvas artboard through Figma with the Boomerang tool (github.com/eternal-crave/boomerang). It builds the artboard in Figma as real layers (optionally with auto layout), and brings a designer's Figma edits back onto the same artboard as minimal source changes. Use it whenever the user wants to send a canvas artboard, board or screen to Figma, pull or sync a design back from Figma ("the designer changed it in Figma", "pull the new design", "they pressed Send back"), keep a canvas and a Figma frame in step, or set up or fix the Boomerang plugin, server, pairing key or canvas runtime. Not for editing a Figma file directly, and not for Figma files that never came from a canvas.
metadata:
  version: "2026-12-07"
---

# Boomerang

Boomerang throws a canvas artboard into Figma and catches the edits on the way back. It has two halves:
- **Export:** the artboard is rendered in headless Chrome, walked into a layer tree, and built in Figma by a local
  development plugin.
- **Return:** the edited frame comes back. Each layer is matched to its source element by the runtime's template
  index, and only what changed is written into the artboard's `.dc.html`: inline styles, text splices, swapped images,
  removed or added elements, and layout properties. Markup, classes, flex layout and logic stay as they were.

`<tool>` below is the Boomerang checkout. Find it in this order:
1. `BOOMERANG_HOME`, when it is set;
2. the folder above this `skill/` folder, when it holds `boomerang.mjs`;
3. `~/.boomerang/tool`:
   - if it's missing, run `git clone https://github.com/eternal-crave/boomerang ~/.boomerang/tool`;
   - if it's there, run `git -C ~/.boomerang/tool pull --ff-only`.

Run the tool as `node <tool>/boomerang.mjs <command>`. The user guide is `<tool>/README.md`. Its "What comes back" and "Limits"
sections are what to promise the user.

## Before the first run on a machine

Run `node <tool>/boomerang.mjs status` and fix what it shows:
- **`node_modules` missing:** run `npm install` in `<tool>`. The tool needs Node 18+ and Google Chrome.
- **`runtime: null`:** the canvas runtime is the canvas's own code, so it is not in the repo. Read
  `artifact-type/dc-runtime.js` from the user's canvas with Artifact `read` (`url` = the canvas, `path`), then run
  `node <tool>/boomerang.mjs runtime <saved file>`.
- **The Figma plugin:** the user imports `<tool>/plugin/manifest.json` once in Figma desktop (Plugins → Development →
  Import plugin from manifest…). Tell them the exact path. If `<tool>` moves, they import it again.
- **Pairing:** `serve` prints a pairing key and stores it in `~/.boomerang/key`. The user pastes it into the plugin
  once. Show it only to the user. Never write it into a project file, a commit, a page or a message to anyone else.

Each project keeps its data in `<project root>/.boomerang/` (or `BOOMERANG_DATA`). Check that the project's
`.gitignore` lists `.boomerang/`, and add it if not.

## Send an artboard to Figma

1. **Mirror the canvas** into `.boomerang/canvases/<canvasId>/`: the board, `canvas.json`, and every `/_blob/<id>`
   upload the board uses. The exact Artifact calls are in `references/round-trip.md`.
2. **Export:** `node <tool>/boomerang.mjs export <mirror dir> <Board.dc.html> --canvas-url <url> --canvas-title <title> --version <version id>`.
   - Add `--layout auto` when the user wants Figma auto layout. It is opt-in for now; `<tool>/TODO.md` has the status.
   - The board can be given with or without `.dc.html`.
   - The export prints the containers it left absolute and why.
   - `renderErrors` lists what the render couldn't load. `404 /_blob/<id>` means the mirror lacks that upload:
     copy it into the mirror and export again, or the frame comes out with a blank image.
   - It also checks itself. `notTranslated` lists CSS it has no Figma match for. `preflight` redraws the exported
     layers and names every area that will look different in Figma (`preflight.png` shows where). Tell the user about
     each one before they import. A named area is a gap in the tool: fix it there, with a test, not in Figma by hand.
3. **Serve:** start `node <tool>/boomerang.mjs serve` in the background, and keep it running while the user works in
   Figma.
4. **Hand over:**
   - **Auto import on.** If the user keeps the plugin open in Figma with **Auto import** ticked, the export alone lands
     the frame in Figma within a few seconds: export, and the open plugin builds it. Run `status` once a little later:
     `builtInFigma` set means it is there.
   - **Otherwise** tell the user to open Boomerang in Figma and press **Import** on the artboard. When you exported
     several, they press **Import all** once instead. It builds every artboard not yet in Figma, one after another,
     and lists failures and warnings at the end. When the user expects many exports, mention Auto import (off by
     default; README "Auto import").
   - **Every import is a step for the user.** Before asking for one, settle anything still waiting on their answer
     that would change the boards, so one round carries it all. Then run `status` (or list the outbox entries without
     a `built.json`) and tell them how many frames Import all will build, and which. An old export still waiting
     there is built too.
   - **A board already in Figma comes in as a new frame** next to the old one. Move the new frame to the old one's
     place and delete the old one, after checking both names (`references/lessons.md`, "Running it").
   - Pass on the plugin's warnings: substituted fonts, missing weights, and frames kept absolute.
     `.boomerang/outbox/<id>/built.json` holds each artboard's warnings, so read them there instead of asking.
   - Figma's remote MCP (`use_figma`) is not a way to build the frame without the plugin: it can't write the plugin
     data that Send back needs (README "Limits").
5. **Verify the frame.** Export the built frame as a 1x PNG (with the Figma MCP, `exportAsync` at scale 1, or ask the
   user), then run `node <tool>/boomerang.mjs check <id> <frame.png>`. It names every area that came out different
   from the canvas (exit code 2). Report each one; don't rely on looking at the frame.

## Bring the edits back

The designer edits the frame in Figma and presses **Send back**. Then the user asks you to pull the new design in.

1. Run `status`. The artboard's id should have a new inbox stamp. If it doesn't, nothing came back yet.
2. **Read the live artboard** from the canvas again. The canvas may have changed since the export.
3. **Apply:** `node <tool>/boomerang.mjs apply <id> --live <that file>`.
4. **Check before publishing.** Read `result/report.md` (Applied, Not applied, Notes), and look at `result/canvas.png`
   next to `figma.png`, with `diff.png` for where they differ. Not applied also names every area where Figma and the
   result still differ and no change explains it ("moved or resized in Figma, but nothing in this return carries it",
   "nothing in this return explains it"). The Layout note lists areas that differ only because the canvas reflowed.
5. **New images:** upload `result/upload/*` as canvas assets, write `blobs.json` (`{"<file stem>": "/_blob/<id>"}`),
   then run `node <tool>/boomerang.mjs fill <id> blobs.json`. It must report `stillMissing: false`.
6. **Publish** `result/project/<Board>.dc.html` to the canvas. If the publish is refused because the canvas changed,
   read the live file again and re-run step 3. Never resend an old copy.
7. **Report** to the user, in plain words:
   - what was applied;
   - what was not, and how to do it on the canvas instead, including every area the check names;
   - the visual check number;
   - what any Reflow note means.

Read `references/round-trip.md` for the exact calls, and `references/troubleshooting.md` when a command fails.

## Rules

- **The canvas is the source of truth.** Every apply uses `--live` from a fresh read.
- **Patch mode for existing artboards.** `--mode replace` rebuilds the board from the Figma frame and drops its
  classes and logic. Use it only for a frame drawn from scratch in Figma, and ask first if a board with that name
  exists.
- **Edits that can't come back are named, not hidden.** For each item under "Not applied", tell the user and offer
  to make the change on the canvas directly.
- **A big pixel diff with a Reflow note is layout, not a broken patch.** Outside auto layout, Figma keeps layers where
  they were while the canvas reflows. Judge the edits in `canvas.png`.
- **Nothing from `.boomerang/`, the runtime or the pairing key goes into git.**
- **Stop the server** when the user is done in Figma.

## References

| File | Read it when |
|---|---|
| `references/round-trip.md` | doing a round trip: the Artifact calls for mirror, runtime, uploads and publish; command options and outputs |
| `references/lessons.md` | before a first round trip on a new board, and when a result looks wrong |
| `references/troubleshooting.md` | a command fails, or the plugin can't connect or pair |
| `<tool>/README.md` | what comes back, limits, auto layout, security |
| `<tool>/TODO.md` | the auto layout status and what is planned |
