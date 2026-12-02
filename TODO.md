# TODO: auto layout

**Status (2026-12-02):** flex, block stacks, grids, patch-mode layout edits and replace mode are built and covered by
`npm test` (Chrome stands in for Figma). What is left: test B in real Figma, then making `--layout auto` the default,
then repeated items as components.

Goal: build the artboard's flex and grid layout as Figma auto layout, so Figma reflows like the canvas: text that
grows pushes what follows down, and a hidden layer closes its gap. Replace mode runs the same mapping backwards, so a
frame drawn in Figma with auto layout comes back as flex instead of absolute positions.

## Done

- **Proposals** (`lib/walk.js`, `--layout auto`): flex rows and columns, block stacks and grids with plain tracks get
  `al`. Their children get `sz` (FIXED / HUG / FILL), `abs` or `gc`. Each proposal is checked against the measured
  boxes; the containers left absolute are listed with the reason in `stats.layout.skipped`.
- **Build, then verify** (`plugin/code.js` `applyLayout`): every child's laid-out box is compared with the canvas, and
  a frame more than 1px off falls back to absolute positions. The baseline goes to pluginData: `alb` on the frame,
  `szb` on each child.
- **Return** (`readNode`): `lay` and `alb` on frames; `sz`, `szb`, `abs`, `gc` and `gcb` on children.
- **Patch mode** (`lib/patch.mjs`):
  - padding, gap, alignment, direction, wrap and grid gaps/tracks become CSS;
  - a child's sizing becomes `flex` / `align-self` / a size;
  - reordered children are swapped in the source (by their render tag);
  - children placed by auto layout are never translated, and the settle pass skips them.
- **Reflow note**: skips laid-out layers, and counts deleted layers as causes.
- **Replace mode** (`lib/fig2html.mjs`): auto layout frames become flex or grid containers.

## Next

### Test B: does auto layout keep fidelity in Figma? (go / no-go for the default)

1. Export the sample board twice, with `--layout absolute` and with `--layout auto`. Import both in Figma.
2. Note the plugin's auto layout line: how many frames were built, and which fell back and why.
3. Send each back with no edits and run `apply --live`. Compare the reports' "Visual check vs Figma's render". Go
   only if auto is no more than 0.1 points worse than absolute.
4. In Figma, lengthen the card paragraph and send it back. The card's children must not get a `translate`, and the
   diff should stay close to the untouched one.
5. Check the grid build (cells, spans, FLEX columns, HUG rows): it is the part with the least test cover.

Then make `auto` the default in `boomerang.mjs` and `lib/export.mjs`, and update the README.

### Later: repeated items as components

Build the copies of an `<sc-for>` list as one main component and its instances. An edit to the main component then
maps back to the list's single template, which removes the "Repeated items" limit.

### Smaller

- Wrapping flex rows on more than one line, `order`, reversed directions and auto margins stay absolute.
- Block stacks: a spacing or alignment change from Figma could become margins.
- Bare text next to elements (a count after an icon) keeps its row absolute.

## Mapping (CSS → Figma; replace mode reads it backwards)

| CSS | Figma |
|---|---|
| `display: flex`, `flex-direction: row` / `column` | `layoutMode: HORIZONTAL` / `VERTICAL` |
| block children stacked with even spacing | `VERTICAL`; the first child's margin becomes padding (block kind) |
| `display: grid` with px tracks | `layoutMode: GRID`; equal columns filling the width → `FLEX`, rows hugging a child → `HUG`, else `FIXED` |
| measured spacing between children; grid `column-gap`, `row-gap` | `itemSpacing`; `gridColumnGap`, `gridRowGap` |
| `padding` + border width | `paddingTop/Right/Bottom/Left` (a CSS border takes space; a Figma stroke does not) |
| `justify-content: flex-start / center / flex-end / space-between` | `primaryAxisAlignItems: MIN / CENTER / MAX / SPACE_BETWEEN` |
| `align-items: flex-start / center / flex-end / baseline` | `counterAxisAlignItems: MIN / CENTER / MAX / BASELINE` (baseline in rows only) |
| a child that is stretched across | `layoutSizing…: FILL` on the cross axis |
| `flex-grow > 0` | `FILL` on the main axis (children that grow must end up the same size) |
| a set width or height | `FIXED` |
| sized by its content (the size stays when set to `auto`) | `HUG` |
| `position: absolute` child, a background image drawn at its own size, a clip-path shape | `layoutPositioning: ABSOLUTE` |
| `flex-wrap: wrap` on one line | `layoutWrap: WRAP`, `counterAxisSpacing` = `row-gap` |
| `row-reverse`, `column-reverse`, `space-around`, `space-evenly`, `order`, uneven margins, bare text runs | absolute (no clean match) |

## Ideas not taken (compared 2026-12-02)

- **Builder.io Import** (a URL, or the Chrome extension's Copy Layout):
  - Its layers have no tpl/role/file/idx tags, so the patcher treats every layer as new.
  - A URL import can't reach a private artifact or localhost.
  - Copy Layout sends the page through Builder's extension and plugin, and its credit cost is unclear.
  - Its auto layout import is in beta.
- **Builder.io Visual Copilot** for new Figma frames:
  - The output still has to be rewritten into a `.dc.html`.
  - Images live on Builder's CDN.
  - It costs credits, and the design goes to a third party.
  - Replace mode covers frames drawn with auto layout for free.
- **Figma MCP `get_design_context`** for the same job:
  - It returns React + Tailwind by default, so the same rewrite is needed.
  - It takes at least one call per frame against a small monthly quota.
  - Keep it for a rare manual check.
