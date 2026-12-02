# Round trip: exact steps

`<tool>` is the Boomerang folder, and `<data>` is the project's `.boomerang/` folder.

## Mirror the canvas

The export renders the board locally, so it needs the board, its `canvas.json`, and every upload it shows.

1. Read the board and the canvas index with Artifact `read`:
   - `url`: the canvas link
   - `paths`: `["project/<Board>.dc.html", "project/canvas.json"]`
   - `out_dir`: `<data>/canvases/<canvasId>`

   The files land at `<out_dir>/<published path>`. Saving outside the default scratchpad folder asks the user first,
   which is fine.
2. Find the uploads the board uses: every `/_blob/<id>` in the board's source (32 hex characters each).
3. Read each one with Artifact `read`:
   - `url`: the canvas link
   - `path`: `<id>`
   - `out_dir`: `<data>/canvases/<canvasId>/blobs`

   An asset is saved as `<id>.<ext>`, which is the name the local server looks for.
4. Components the board imports (`<x-dc>` hosts that name another `.dc.html`) need their files mirrored too, under
   the same `project/` paths.

## The runtime (once per machine)

1. Read `artifact-type/dc-runtime.js` from the canvas with Artifact `read` (`url`, `path`).
2. Run `node <tool>/boomerang.mjs runtime <saved file>`. It checks the file is the canvas runtime, then copies it to
   `<tool>/runtime/` with its hash.
3. Install it again when the canvas runtime changes: a render error that names `DCLogic` or `x-dc` is the sign.

## Export

```
node <tool>/boomerang.mjs export <data>/canvases/<canvasId> <Board.dc.html> --canvas-url <url> --canvas-title "<title>" --version <version id> [--layout auto]
```

- The id is the board's stem. A new export of the same board moves the old one to `<data>/history/<id>/`, which
  keeps the last 10, so a frame imported earlier still comes back.
- The output names the outbox folder and lists what the export could not draw (pseudo-elements, unsupported
  clip-paths). With `--layout auto` it also lists the containers it left absolute.

## Serve

`node <tool>/boomerang.mjs serve` runs in the background (`run_in_background`).
- It listens on `127.0.0.1:7621`, the only address the plugin may reach.
- It prints the pairing key, and a line for each frame Figma sends back.

## Apply

```
node <tool>/boomerang.mjs apply <id> --live <fresh copy of the board> [--stamp <inbox folder>] [--mode replace] [--no-settle]
```

It prints a JSON summary: `applied` (a count), `skipped`, `notes`, `uploads`, `check` (`over` = % of pixels that
differ from Figma's render), and `canvasBoard`. The result folder holds:

| File | What |
|---|---|
| `project/<Board>.dc.html` | the patched board, ready to publish |
| `upload/` | images new in Figma, named `fb-<hash>.<ext>` |
| `report.md` | applied, not applied and notes, in plain words |
| `canvas.png`, `diff.png` | the patched board rendered, and where it differs from `figma.png` (one folder up) |
| `result.json` | the manifest that `fill` reads; `canvasBoard` is set when the frame was resized in Figma |

When `canvasBoard` is set, also update that board's `w`/`h` in `project/canvas.json`. Read it live, change only those
two numbers, and publish it with the board.

## New images

1. Upload them with Artifact `publish`:
   - `url`: the canvas
   - `asset: true`
   - `file_paths`: every file in `result/upload/`, up to 25 per call

   Each result line pairs a file with `/_blob/<id>`.
2. Write `blobs.json` as `{"fb-<hash>": "/_blob/<id>", ...}`, keyed by file stem.
3. Run `node <tool>/boomerang.mjs fill <id> blobs.json`. It must print `stillMissing: false`. A
   `__FB_UPLOAD_…__` placeholder left in the board shows as a broken image.

## Publish

Use Artifact `publish`:
- `url`: the canvas
- `root`: the result folder
- `files`: `{"project/<Board>.dc.html": "project/<Board>.dc.html"}`, plus `project/canvas.json` when it changed

If the publish is refused because a file changed, the canvas moved on. Read the live board again, re-run `apply`
with `--live`, and publish that. Then tell the user which file was replaced.
