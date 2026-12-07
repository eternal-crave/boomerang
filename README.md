# Boomerang

*A SkillForge shard.*

Throw a Claude Design canvas artboard into Figma, edit it there, and it comes back.

Boomerang builds a canvas artboard in Figma as real layers: frames, text, vectors and images, and optionally auto
layout. A designer edits it by hand. The edits then come back onto the **same** artboard as small changes to its
source. The artboard keeps its markup, classes, flex layout and logic, so it stays a normal canvas artboard that Claude
can keep working on.

It uses no Figma API quota and no Figma MCP: a local development plugin talks to a local server on your computer.
Claude runs the canvas side through the skill in [`skill/`](skill/SKILL.md).

## Setup (once per machine)

1. Node 18+, Google Chrome, and `npm install` in this folder. Renders use a throwaway headless Chrome context with
   Chrome's model downloads switched off.
2. **The canvas runtime.** It is the Design canvas's own code, so it is not in this repository. Read
   `artifact-type/dc-runtime.js` from any canvas with the Artifact tool, save it, then run
   `node boomerang.mjs runtime <saved file>`.
3. **The Figma plugin**, in Figma **desktop**: Plugins → Development → Import plugin from manifest… →
   `plugin/manifest.json`. The plugin can only reach `http://localhost:7621`. If this folder moves, import the manifest
   again from its new place.
4. **Pairing.** `node boomerang.mjs serve` prints a pairing key (it lives in `~/.boomerang/key`). Paste it into the
   plugin once. Every API call carries it, so other pages open in your browser can't read or write your artboards.
   Ten wrong keys lock the API for a minute.

Each project keeps its data in `<project root>/.boomerang/`. That is the nearest folder holding `.boomerang/` or
`.git/`, or wherever `BOOMERANG_DATA` points. Add `.boomerang/` to the project's `.gitignore`.

| Folder | What |
|---|---|
| `canvases/<canvasId>/` | the local mirror of a canvas: `project/*` and `blobs/<blobId>.<ext>` |
| `outbox/<id>/` | an export waiting for Figma: `bundle.json`, `img/`, `source.dc.html`, `ref.png` |
| `history/<id>/<stamp>/` | earlier exports of the same artboard (the last 10), so an older Figma frame still comes back |
| `inbox/<id>/<stamp>/` | what Figma sent back, and the `result/` of applying it |

## Using it with Claude

The `boomerang` skill in `skill/` tells Claude how to run the round trip. There are two ways to give it to Claude:
- **On demand.** Another skill clones this repository (or pulls it if it's already cloned) and reads
  `skill/SKILL.md`. The tool runs from that same clone. Set `BOOMERANG_HOME` to point those skills at a checkout you
  already have.
- **Installed.** Copy or link the `skill/` folder to `~/.claude/skills/boomerang/`. Claude then runs the tool from
  the checkout the link points to.

## The round trip

1. **Mirror the canvas.** Read the live files with Artifact `read` (`project/<Board>.dc.html`, `project/canvas.json`)
   into `canvases/<canvasId>/project/`. Put every upload the board uses in `canvases/<canvasId>/blobs/`, named by
   its blob id (`/_blob/<id>` → `blobs/<id>.png`).
2. **Export** the artboard:
   `node boomerang.mjs export <mirror dir> <Board.dc.html> --canvas-url <url> --canvas-title <title> --version <version id> [--layout auto]`
   The export checks itself: `notTranslated` lists CSS with no Figma match, and `preflight` redraws the exported
   layers and names every area that will look different in Figma (`preflight.png` shows where).
3. **Serve**: `node boomerang.mjs serve`. Keep it running while you work in Figma.
4. **In Figma**: run Boomerang → **Import**, or **Import all** when several artboards are waiting. With **Auto
   import** on, the open plugin builds them with no click (see below). Edit freely. Select the frame, or any layer in
   it → **Send back**. To check an imported frame, export it from Figma as a 1x PNG and run
   `node boomerang.mjs check <id> <frame.png>`: it names every area that came out different from the canvas.
5. **Apply**: read the artboard from the canvas again, since the canvas may have changed meanwhile. Then run
   `node boomerang.mjs apply <id> --live <that file>`. The result goes to `inbox/<id>/<stamp>/result/`:
   - `project/<Board>.dc.html`
   - `upload/`: images that are new in Figma
   - `report.md`: what was applied, what was not, and notes
   - `canvas.png` and `diff.png`: the patched artboard against Figma's own render. Every area where they still differ
     is named in the report: under Not applied when no change explains it, in the Layout note when the canvas reflowed
6. **New images**: upload `result/upload/*` as canvas assets and write the results into `blobs.json`: `/_blob/<id>`
   per name or hash, as JSON. Then run `node boomerang.mjs fill <id> blobs.json`.
7. **Publish** `result/project/<Board>.dc.html` to the canvas (`url`, `root` = the result folder). If the publish is
   refused because the canvas changed, read the live file again and re-run `apply --live`. Never resend an old copy.

`node boomerang.mjs status` lists what is waiting in the outbox and inbox. `apply` picks the newest return by its time
stamp; `--stamp <folder>` picks another.

**Many artboards at once.** Export each artboard, then press **Import all** in the plugin. It builds every entry the
list does not mark *in Figma*, one after another and in the list's order (newest export first). Each frame goes to the
right of the one before, as with **Import**.
- It shows its progress (3 / 34) and carries on past an artboard that fails. A failed artboard leaves nothing
  half-built on the page.
- At the end it lists the failures and the usual warnings: substituted fonts, missing weights, frames kept absolute.
  A warning that many artboards share is said once, with the artboards it came from. The new frames are then selected
  and in view.
- It stops early only when the server stops answering or the pairing key is refused. Press it again to build what is
  left: entries already in Figma are skipped.

**Import** on a single entry still builds that one, also a second time. An artboard exported again counts as not in
Figma. `status` shows `builtInFigma` for each entry, and `outbox/<id>/built.json` keeps that artboard's warnings.

**Auto import (opt-in).** Tick **Auto import** in the plugin. While the plugin stays open in Figma desktop, every new
outbox entry is built within a few seconds with no click, so `export` alone lands the artboard in Figma.
- It runs what **Import all** runs: the same order, placement and warnings. Built frames are marked *in Figma* the
  same way.
- It works in the background. It leaves your selection and view alone, and a Figma toast names what it built
  ("Boomerang: built Shop"). The summary and warnings appear in the plugin.
- When the switch is first turned on, everything not yet in Figma is built.
- An artboard that fails is not tried again until it is exported again, or the plugin is opened again. Press
  **Import** on it to try now.
- Untick the switch to stop after the artboard being built.
- The switch is remembered on this computer. Frames go into the file and page open at the time, so turn it off before
  you open the plugin in a file that should not get them.

The plugin has to be open: Figma runs development plugins only in the desktop app, and only while their window is
open.

**A designer in the loop.** The designer edits the Figma frame and presses **Send back**. You then ask Claude to
pull the new design in: Claude runs steps 5 to 7. A frame imported before a later export still comes back: it is
matched with the export it was built from. If the artboard changed on the canvas since then, `--live` lines its
elements up with that export, so each edit lands on its own element. An edit to an element that was removed on the
canvas is listed as not applied.

## Auto layout (`--layout auto`)

With `--layout auto`, the export looks for containers whose children sit exactly where Figma auto layout would put
them, and builds those as auto layout:
- flex rows and columns
- block stacks: block children stacked with even spacing
- grids with plain tracks: fixed sizes or equal `fr` columns, with one child per cell

Each child gets *hug*, *fill* or *fixed* sizing to match how the canvas sizes it. In Figma, a text that grows then
pushes its siblings along, as it does on the canvas.

The plugin checks every auto layout frame against the canvas render. If any child lands more than 1px from its canvas
place, that frame is built with absolute positions instead. The plugin lists those frames, and the export lists the
containers it left absolute and why: bare text next to elements, uneven spacing, `order`, a reversed direction, and so
on.

Absolute stays the default until auto layout has been measured in Figma itself (see TODO.md).

## What comes back

Patch mode is the default.

| Edit in Figma | Change on the canvas |
|---|---|
| Text typed, or part of it styled (font, size, weight, colour, line height, letter spacing, case, decoration) | The text and inline styles (spans for partial styles); line heights that scale with the size stay relative |
| Fill, gradient, border, corner radius, shadow, blur, opacity, clipping | The element's own style |
| Drop shadow on a text layer | The element's `text-shadow` |
| Move, resize | An offset (`translate`) and `width`/`height`; then a settle pass re-renders and corrects against the parent |
| Hide / delete | `display: none` / the element removed |
| New layer | Inserted as an absolutely positioned element in its parent |
| Image swapped | New upload, `src` (or a class with the background image) |
| Icon (SVG) redrawn | The inline SVG replaced (cleaned of scripts, handlers and outside links) |
| Clip-path shape (a star): fill changed | The element's `background` |
| Background image drawn at its own size (an icon on a round button): moved, resized, swapped | `background-position`, `background-size`, `background-image` |
| Auto layout padding, spacing, alignment, direction, wrap | `padding`, `column-gap`/`row-gap`, `justify-content`, `align-items`, `flex-direction`, `flex-wrap` |
| Grid spacing or tracks | `column-gap`/`row-gap`, `grid-template-columns`/`-rows` |
| A child set to fill, hug or a fixed size | `flex: 1 1 0px` / `align-self: stretch`, `auto`, or a px size |
| Children dragged into another order in a row or column | The elements reordered in the source |

Inside auto layout, a child's position comes from the layout, so it is never written as a `translate`.

`--mode replace` instead rebuilds the whole artboard from the Figma frame. Frames with auto layout become flex or grid
containers; everything else is absolutely positioned. It drops the artboard's classes and logic, so use it only for a
frame made from scratch in Figma.

## Limits

The report names each of these whenever it happens.

- `::before`/`::after` decorations are not drawn in Figma; they stay on the canvas.
- Repeated items (`<sc-for>`) and component instances: changes are listed as not applied.
- Text moved inside its own box: not applied. Move the box, or change the padding on the canvas.
- Layer order (z-order) changes are ignored, except for reordering children inside auto layout.
- Block stacks: their spacing and alignment come from margins and block flow on the canvas, so changes to those are
  not applied. Padding changes are.
- **Reflow.** Outside auto layout, Figma keeps every layer where it was, while the canvas lays the content out again:
  longer text pushes what follows down, a hidden or deleted element closes its gap, and a centred card re-centres. The
  report's Reflow note says what moved and why: grown, hidden or deleted layers. The pixel diff counts that shift.
- **Fonts.** Generic families show as the platform font Chrome used (Segoe UI on Windows, SF Pro on a Mac). A family
  Figma lacks falls back to Inter. A weight a font lacks (a faked bold) shows as its nearest style. The plugin warns
  about both, and neither counts as an edit.
- Spacing around inline elements inside a text shows as letter spacing.
- `clip-path`: only `polygon()` is drawn. A shape edit or move on it is not applied (change the element instead).
- CSS masks and 9-slice pictures (`mask-image`, `mask-box-image`, `border-image`) reach Figma as one picture drawn
  at the element's size: a tinted icon or frame in the element's colour, a border-image over the background. A new
  picture or colour on one is not applied (change it on the canvas). A border-image `outset` is drawn inside the box only.
- A text layer's inner shadow or blur is not applied: a text on the canvas only has drop shadows (`text-shadow`).
- A background image in a layered background (several images on one element) can't be changed from Figma.

**No headless import.** Frames are built only by the plugin, open in Figma desktop (by hand, or with Auto import).
Figma's remote MCP (`use_figma`) can't build them instead, because it does not allow `setPluginData`. Send back
depends on the plugin data every layer carries: the export it came from, template index, role, source file, item
index, icon fingerprint, clip path and auto layout baselines. A frame built without that data comes back as a new,
unmatched artboard.

## Security

- The server listens on `127.0.0.1` only. Every API call except `/api/hello` needs the pairing key, and repeated
  wrong keys lock the API.
- What comes back from Figma is treated as data:
  - SVGs lose scripts, event handlers, embedded HTML and outside links.
  - Image references must be canvas uploads or plain files on the canvas.
  - Image hashes and file names can't carry paths.
  - Oversized bodies are refused.

## Checks

- `npm test`: exports the sample board in `test/fixtures/canvas/` and runs fake Figma returns through the return path.
  It covers patch mode, auto layout proposals and edits, replace mode, stale frames, an artboard changed on the canvas,
  a hostile return, and pairing. The fake Figma render is the returned tree drawn in Chrome. Only a real round trip
  measures Figma itself.
- `node test/fidelity.mjs <outbox id>`: draws an exported tree back as HTML and diffs it against the original render.

## Files

| File | Role |
|---|---|
| `boomerang.mjs` | CLI: export, serve, status, apply, fill, check, runtime |
| `lib/walk.js` | runs in the rendered artboard; turns the live DOM into the layer tree and proposes auto layout |
| `lib/export.mjs`, `lib/render.mjs`, `lib/server.mjs` | rendering through a local copy of the canvas runtime |
| `lib/patch.mjs`, `lib/source.mjs`, `lib/css.mjs` | the minimal source edits for a return |
| `lib/apply.mjs` | the return path: patch or replace, settle, visual check, report |
| `lib/diff.mjs`, `lib/check.mjs` | pixel diffs that name the differing areas by layer; `check` for a built frame |
| `lib/snapshot.mjs` | export history, and lining up a changed artboard with the export |
| `lib/sanitize.mjs`, `lib/pairing.mjs` | cleaning what comes back; the pairing key |
| `lib/fig2html.mjs` | a Figma tree as an artboard: absolute, flex and grid (replace mode, tests) |
| `plugin/` | the Figma development plugin (manifest, code, UI) |
| `skill/` | the `boomerang` Claude skill: how Claude runs the round trip, with lessons and troubleshooting |
| `runtime/` | the canvas runtime for local renders (installed per machine, not in git) |
| `test/` | the sample board, the scenarios and their runner |

## License

MIT. The canvas runtime that `boomerang runtime` installs is not part of this repository or its license.
