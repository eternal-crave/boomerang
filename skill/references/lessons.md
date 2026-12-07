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

## Nothing is dropped silently

- **The tool checks itself at every step.** The walker lists CSS it has no Figma match for (`notTranslated`). The
  export redraws its own layers the way the plugin builds them and names every area that would look different
  (`preflight`). The return names every area where Figma and the result still differ and no change explains it.
  `check` compares a built frame with its export. Masked icons once reached Figma as solid squares, and a resized label
  came back as "0 changes", and both were found by eye: each would now be a named line.
- **A named area is a gap in the tool.** Fix the walker, export or patch, and add a test that fails without the fix.
  Don't patch the Figma frame or the canvas by hand to hide it.
- **Figma and Chrome draw glyph edges a fraction of a pixel apart.** The checks ignore 1px shifts, so a pixel diff of
  about 0.5 % on an untouched frame is normal; only a named area is a finding.

## Reading the result

- **A big pixel diff is usually reflow.** Outside auto layout, Figma keeps every layer where it was, while the canvas
  lays out again: longer text pushes what follows down, and a hidden or deleted element closes its gap. The Reflow
  note names the cause. Judge the edits themselves.
- **Text boxes in Figma are 1px wider than in the browser**, so Figma wraps the same lines. The return allows for
  that 1px, so don't report it as an edit.
- **Centred and right-aligned labels that hug their words** are placed at the centre or right edge of the browser's
  box, which is often wider than the words (a caption stretched by flex). The return compares that anchor, so a label
  retyped in Figma, which grows from its alignment, doesn't count as moved.
- **A label the designer gave a fixed width** (it hugged its words before, now it wraps) comes back as a width on its
  element, wrapping turned on, and a fixed height grown to the new lines. On boards where the text sits in a box of its
  own (a converted app screen), the patch lands on the inner text element with a translate; the cleaner edit is the
  same width, height and wrapping on the outer box, so check the render and tidy it before publishing.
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
- **Tinted icons drawn with a CSS mask** (a colour cut out by a picture) go to Figma as that picture in that colour,
  and a mirrored image (`scaleX(-1)`, `scaleY(-1)`) as the picture drawn flipped, since Figma has neither. Change
  either on the canvas: a new picture or colour on a masked icon is listed, not applied.
- **9-slice pictures** (`border-image`, and `mask-box-image` / `mask-border` cutting a tinted frame or panel out of
  the element's colour) go to Figma as one picture the export draws at the element's own size, corners kept and edges
  stretched or tiled as the browser does. Chrome only knows the prefixed mask longhands (`-webkit-mask-box-image-*`),
  so the walker reads those. Read without the 9-slice, a frame came out as a box of plain colour over the icon inside
  it, and a border-image tag as nothing at all. Change either on the canvas.
- **A text-shadow is a drop shadow on the text layer.** Figma draws it from the glyphs, as the browser does, and a
  drop shadow changed on a text comes back as `text-shadow`.
- **Importing a board again adds a new frame** next to the old one. Put it where the old one was and delete the old
  one, so the page keeps its order.
- **Uploads the board already uses are mirrored by id.** A missing blob renders as a broken image in the export, and
  then in Figma.

## Running it

- **One server per machine, on port 7621.** If another process holds the port, `serve` fails. The plugin may only
  reach that port, so free it rather than moving the server.
- **The plugin knows where it was imported from.** Moving the tool folder means importing the manifest again.
- **A re-import builds a new frame; the old one stays.** Put the new frame where the old one was (same parent,
  position and layer order) and delete the old one, after checking that both names are the board's. The page keeps
  one frame per board and its layout holds. Leave every frame that didn't come from the canvas alone.
- **Stop the server when the designer is done.** It only needs to run while Figma is in use.
- **Keep the project's `.boomerang/` out of git.** It holds renders, uploads and what came back from Figma.
