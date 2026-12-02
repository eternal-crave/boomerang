# Boomerang

*A [SkillForge](https://github.com/eternal-crave) shard.*

Canvas ↔ Figma round trip for Claude Design canvases.

Takes a Claude Design canvas artboard into Figma as real layers (frames, text, vectors, images), lets you edit it by
hand, and brings the edits back onto the **same** artboard as small changes to its source. The artboard keeps its
markup, classes, flex layout and logic, so it stays a normal canvas artboard that Claude can keep working on.

No Figma MCP calls are used: a local development plugin talks to a local server on this computer.

## Setup (once per machine)

- Node 18+, Google Chrome, and `npm install` in this folder. Rendering uses a throwaway headless Chrome context with
  model downloads switched off.
- The canvas runtime: it belongs to the Design canvas and is not in this repo. Read `artifact-type/dc-runtime.js` from
  any canvas with the Artifact tool, save it, then `node boomerang.mjs runtime <saved file>`.
- Figma **desktop**: Plugins → Development → Import plugin from manifest… → `plugin/manifest.json`. The plugin may
  only reach `http://localhost:7621`. If this folder moves, import the manifest again from its new place.
- Data lives in `<project root>/.boomerang/` (the nearest folder with `.boomerang/` or `.git/`; or `BOOMERANG_DATA`):
  - `canvases/<canvasId>/project/*` and `canvases/<canvasId>/blobs/<blobId>.<ext>`: the local mirror of a canvas.
  - `outbox/<id>/`: exports waiting for Figma (`bundle.json`, `img/`, `source.dc.html`, `ref.png`).
  - `inbox/<id>/<stamp>/`: what Figma sent back, and `result/`.

## The round trip

1. **Mirror the canvas.** Read the live files with Artifact `read` (`project/<Board>.dc.html`, `project/canvas.json`)
   into `canvases/<canvasId>/project/`, and put every upload the board uses in `canvases/<canvasId>/blobs/` named by
   its blob id (`/_blob/<id>` → `blobs/<id>.png`).
2. **Export** the artboard:
   `node boomerang.mjs export <mirror dir> <Board.dc.html> --canvas-url <url> --canvas-title <title> --version <version id>`
3. **Serve**: `node boomerang.mjs serve` (keep it running while you work in Figma).
4. **In Figma**: run Boomerang → **Import**. Edit freely. Select the frame (or any layer in it) → **Send back**.
5. **Apply**: read the artboard from the canvas again (the canvas may have changed meanwhile), then
   `node boomerang.mjs apply <id> --live <that file>`. The result is in `inbox/<id>/<stamp>/result/`:
   `project/<Board>.dc.html`, `upload/` (images that are new in Figma), `report.md` (applied, not applied, notes),
   `canvas.png` / `diff.png` (the patched artboard against Figma's own render).
6. **New images**: upload `result/upload/*` as canvas assets, turn the results into `blobs.json`
   (`/_blob/<id>` per name or hash, as JSON), then `node boomerang.mjs fill <id> blobs.json`.
7. **Publish** `result/project/<Board>.dc.html` to the canvas (`url`, `root` = the result folder). If the publish is
   refused because the canvas changed, read the live file again and re-run `apply --live`; never resend an old copy.

`node boomerang.mjs status` lists what is waiting in the outbox and inbox. `apply` picks the newest return by its time
stamp; `--stamp <folder>` picks another.

## What comes back (patch mode, the default)

| Edit in Figma | Change on the canvas |
|---|---|
| Text typed, styled in parts (font, size, weight, colour, line height, letter spacing, case, decoration) | The text and inline styles (spans for partial styles); line heights that scale with the size stay relative |
| Fill, gradient, border, corner radius, shadow, blur, opacity, clipping | The element's own style |
| Move, resize | An offset (`translate`) and `width`/`height`; then a settle pass re-renders and corrects against the parent |
| Hide / delete | `display: none` / the element removed |
| New layer | Inserted as an absolutely positioned element in its parent |
| Image swapped | New upload, `src` (or a class with the background image) |
| Icon (SVG) redrawn | The inline SVG replaced |
| Clip-path shape (a star): fill changed | The element's `background` |
| Background image drawn at its own size (an icon on a round button): moved, resized, swapped | `background-position`, `background-size`, `background-image` |

`--mode replace` instead rebuilds the whole artboard from the Figma frame with absolute positions (it drops flex
layout, classes and logic). Use it only for a frame made from scratch in Figma.

## Limits (each is named in the report when it happens)

- `::before`/`::after` decorations are not drawn in Figma; they stay on the canvas.
- Repeated items (`<sc-for>`) and component instances: changes are listed as not applied.
- Text moved inside its own box: not applied (move the box, or change the padding on the canvas).
- Layer order (z-order) changes are ignored.
- **Reflow.** Figma keeps every layer where it was; the canvas lays the content out again: longer text pushes what
  follows down, a hidden element closes its gap, a centred card re-centres. The report's Reflow note says what moved
  and why, and the pixel diff counts that shift.
- **Fonts.** Generic families show as the platform font Chrome used (Segoe UI on Windows, SF Pro on a Mac). A family
  Figma lacks falls back to Inter, and a weight a font lacks (a faked bold) shows as its nearest style. The plugin
  warns about both, and neither counts as an edit.
- Spacing around inline elements inside a text shows as letter spacing.
- `clip-path`: only `polygon()` is drawn; a shape edit or move on it is not applied (change the element instead).
- A background image in a layered background (several images on one element) can't be changed from Figma.

## Checks

- `npm test`: exports the sample board in `test/fixtures/canvas/` and runs fake Figma returns through the return path.
- `node test/fidelity.mjs <id>`: draws an exported tree back as HTML and diffs it against the original render.

## Files

| File | Role |
|---|---|
| `boomerang.mjs` | CLI: export, serve, status, apply, fill, runtime |
| `lib/walk.js` | runs in the rendered artboard; turns the live DOM into the layer tree |
| `lib/export.mjs`, `lib/render.mjs`, `lib/server.mjs` | rendering through a local copy of the canvas runtime |
| `lib/patch.mjs`, `lib/source.mjs`, `lib/css.mjs` | the minimal source edits for a return |
| `lib/apply.mjs` | the return path: patch or replace, settle, visual check, report |
| `lib/fig2html.mjs` | a Figma tree as an absolutely positioned artboard (replace mode, tests) |
| `plugin/` | the Figma development plugin (manifest, code, UI) |
| `runtime/` | the canvas runtime for local renders (installed per machine, not in git) |
| `test/` | the sample board, the scenarios and their runner |

## License

MIT. The canvas runtime that `boomerang runtime` installs is not part of this repository or its license.
