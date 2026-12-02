# Lessons

General rules learned from round trips. Each one says what goes wrong, why, and what to do instead.

## Before anything goes back

- **The canvas changes while the designer works.** Someone, Claude included, may edit the board after the export.
  Always apply with `--live` from a fresh read. The return lines each element up with the export by its tag, classes,
  text and image. An edit to an element that was removed on the canvas is listed, never forced.
- **A refused publish means the canvas moved on.** Re-read and re-apply. An old copy sent again would erase someone
  else's work.
- **Look before you publish.** The report says what was applied, and `canvas.png` shows it. A patch that applied but
  looks wrong (a translate that fights the layout, a text that wraps one line more) is fixed on the canvas, then
  published.

## Reading the result

- **A big pixel diff is usually reflow.** Outside auto layout, Figma keeps every layer where it was, while the canvas
  lays out again: longer text pushes what follows down, and a hidden or deleted element closes its gap. The Reflow
  note names the cause. Judge the edits themselves.
- **Text boxes in Figma are 1px wider than in the browser**, so Figma wraps the same lines. The return allows for
  that 1px, so don't report it as an edit.
- **Centred and right-aligned labels that hug their words** are placed at the centre or right edge of the browser's
  box, which is often wider than the words (a caption stretched by flex). The return compares that anchor, so a label
  retyped in Figma, which grows from its alignment, doesn't count as moved.
- **Fonts.** Generic families come out as the platform font the browser drew with. A family Figma lacks shows as
  Inter, and a weight it lacks shows as the nearest style. None of these counts as an edit, and the plugin warns
  about each.
- **Repeated items and component instances can't be patched from one copy.** A list comes from one template, and a
  component lives in its own file. Make those changes on the canvas, or ask the user which copy they meant.
- **A `{{value}}` text is computed by the board's logic.** Its new wording goes into the logic or the Tweaks, not the
  markup.

## Auto layout

- **It is opt-in.** Use `--layout auto` when the designer wants frames that reflow, such as editing texts that grow.
- **Expect some frames to stay absolute.** Bare text next to elements, uneven margins, `order` or reversed
  directions have no clean match, and the export lists them. Don't restructure the board just to get auto layout
  unless the user asks.
- **Inside auto layout, positions come from the layout.** Padding, spacing, alignment, sizing and reordering come
  back as CSS, and children are never translated.
- **Block stacks** (plain blocks with margins) build as auto layout, but their spacing lives in the children's
  margins. A spacing change made in Figma is listed as not applied.

## Images

- **New images must be uploaded and filled before publishing.** Otherwise the board keeps `__FB_UPLOAD_…__`
  placeholders. `fill` refuses anything but `/_blob/<id>` links.
- **Uploads the board already uses are mirrored by id.** A missing blob renders as a broken image in the export, and
  then in Figma.

## Running it

- **One server per machine, on port 7621.** If another process holds the port, `serve` fails. The plugin may only
  reach that port, so free it rather than moving the server.
- **The plugin knows where it was imported from.** Moving the tool folder means importing the manifest again.
- **Stop the server when the designer is done.** It only needs to run while Figma is in use.
- **Keep the project's `.boomerang/` out of git.** It holds renders, uploads and what came back from Figma.
