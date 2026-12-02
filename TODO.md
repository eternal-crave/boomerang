# TODO: auto layout in the bridge

**Status: postponed (decided 2026-12-02). Don't start until the user says so.**

Goal: build the artboard's flex (later grid) layout as Figma auto layout, so Figma reflows like the canvas: text that
grows pushes what follows down, and a hidden layer closes its gap. Run the same mapping backwards in replace mode, so a
frame drawn in Figma with auto layout comes back as flex instead of absolute positions.

Why this route: it is the only one of the four ideas compared on 2026-12-02 that keeps the pluginData round trip
(tpl/role/file/idx), keeps fidelity under our control, and costs nothing. See "Ideas not taken" below.

## Steps

### 1. Prototype flex only, behind a flag (about 1½–2 days)

- `lib/walk.js`: for every flex container, record its layout next to the box: direction, wrap, row/column gap,
  padding, justify-content, align-items, align-content. For each flex item, record flex-grow/shrink/basis,
  align-self, margins and order. Today it only marks an item with `fi`.
- `plugin/code.js` `buildNode`: when the flag is on and the container maps cleanly (see the table), set `layoutMode`
  and its properties, then the children's sizing (`FIXED` / `HUG` / `FILL`) and `layoutPositioning: 'ABSOLUTE'` for
  absolutely positioned children.
- **Check, then fall back:** after building a container, compare each child's laid-out position and size with the
  bundle's x/y/w/h. If any child is off by more than 1px, set `layoutMode = 'NONE'` and place the children
  absolutely as today. Count the fallbacks and show them in the plugin's warnings.
- Mark auto layout frames in pluginData (e.g. `al=1`) so the return knows which positions come from layout.

### 2. Test B: does auto layout keep fidelity? (the go / no-go)

1. Export one board. Import it twice in Figma: once with the flag off (absolute) and once with it on.
2. Send each back with no edits and run `apply --live`. The report's "Visual check vs Figma's render" is the
   real number. `test/fidelity.mjs` can't measure this, because it redraws the tree in Chrome, not in Figma.
3. Go on only if the auto layout number is close to the absolute one. Agree the threshold before starting, e.g. no
   more than 0.1 points worse.
4. In Figma, lengthen a paragraph inside a stack and send it back. The Reflow note should be gone, and the diff
   should stay close to the untouched one.

### 3. Patch mode learns layout edits (about 1½–2 days)

- `lib/patch.mjs` `diffNode` (the x/y check near line 241) turns any position change into a `translate`. For children
  of an auto layout frame, ignore x/y: siblings move when one grows. Absolutely positioned children
  (`layoutPositioning: 'ABSOLUTE'`) still move as today.
- `plugin/code.js` `readNode`: send the layout properties back (layoutMode, itemSpacing, counterAxisSpacing, padding,
  primary/counter axis alignment, wrap, each child's sizing and layoutPositioning).
- New diffs: spacing → `gap`, padding → `padding`, alignment → `justify-content` / `align-items`, a child set to
  Fill → `flex: 1 1 0` (or `align-self: stretch` on the cross axis), Hug → auto size, Fixed → `width`/`height` +
  `flex: none` (already done for resizes).
- Order changes (a child dragged within the stack): move the element in the source with a splice. Until that
  works, list it under "Not applied".
- `lib/apply.mjs`: the settle loop and `reflowNote` should only look at layers that are not laid out by auto layout.
- `test/simulate.mjs`: add edits that lengthen a text inside a stack, change a gap, change a padding and swap
  two items.

### 4. Replace mode keeps Figma auto layout (about 1–1½ days)

- `readNode` already sends the layout properties after step 3.
- `lib/fig2html.mjs` `nodeHtml`: for an auto layout frame, write `display: flex` and its properties (the table,
  backwards) and let the children flow. Use `position: absolute` only for frames without auto layout and for
  absolutely positioned children.
- Update the README: replace mode then keeps flex wherever the designer used auto layout.

### 5. Grid (about 1–2 days, after flex is solid)

- Map `display: grid` to Figma's grid auto layout for fixed and `fr` tracks and row/column spans. Check the current
  plugin API names first. Fall back to absolute for auto-fill/auto-fit, `minmax()`, named areas and implicit
  tracks.

### 6. Later: repeated items as components

- Build the copies of an `<sc-for>` list as one main component and its instances. An edit to the main component then
  maps back to the list's single template. This removes the README limit "Repeated items (`<sc-for>`): changes are
  listed as not applied".

## Mapping (CSS → Figma; replace mode reads it backwards)

| CSS | Figma |
|---|---|
| `display: flex`, `flex-direction: row` / `column` | `layoutMode: HORIZONTAL` / `VERTICAL` |
| `gap` / `column-gap`, `row-gap` (with wrap) | `itemSpacing`, `counterAxisSpacing` |
| `padding` | `paddingTop/Right/Bottom/Left`. A CSS border takes space: add its width to the padding, or turn on `strokesIncludedInLayout` |
| `justify-content: flex-start / center / flex-end / space-between` | `primaryAxisAlignItems: MIN / CENTER / MAX / SPACE_BETWEEN` |
| `align-items: flex-start / center / flex-end / baseline` | `counterAxisAlignItems: MIN / CENTER / MAX / BASELINE` (baseline in rows only) |
| `align-items: stretch`, `align-self: stretch` | the child fills the cross axis (`layoutSizing…: FILL`) |
| `flex-wrap: wrap` | `layoutWrap: WRAP` |
| `flex-grow > 0` | the child fills the main axis (`layoutSizing…: FILL`) |
| a set width/height | `FIXED` |
| sized by its content | `HUG` |
| `position: absolute` child | `layoutPositioning: ABSOLUTE` |
| `row-reverse`, `column-reverse`, `space-around`, `space-evenly`, `order`, child margins, flex-shrink, % widths, block flow with collapsing margins | no clean match: build absolute (the fallback) |

## Done when

- An untouched round trip with auto layout is as close to Figma's render as the absolute build (test B).
- Lengthening a text in Figma moves the content below it in Figma too, and the patch adds no `translate` to
  the siblings.
- Gap, padding and alignment edits made in Figma come back as those CSS properties.
- A new frame drawn with auto layout comes back from replace mode as flex.
- The README "Limits" and "What comes back" sections are updated.

## Ideas not taken (compared 2026-12-02)

- **Builder.io Import** (URL or the Chrome extension's Copy Layout): its layers have no tpl/role/file/idx tags, so
  the patcher treats every layer as new. URL import can't reach a private artifact or localhost. Copy Layout sends
  the page through Builder's extension and plugin, and its credit cost is unclear. Its auto layout import is beta
  (Builder's own blog). Optional test A, only as a reference for the mapping: import a throwaway public flex/grid
  page and check whether gap/padding/alignment come back as auto layout and whether lengthened text pushes the
  row below it down.
- **Builder.io Visual Copilot** for new Figma frames: the output still has to be rewritten into a `.dc.html`, and
  images live on Builder's CDN. It costs credits: the free plan is 15 a day, up to 60 a month, per Builder's docs
  in 2026-12. The game UI goes to a third party. Step 4 covers frames drawn with auto layout for free.
- **Figma MCP `get_design_context`** for the same job: React + Tailwind by default, so the same rewrite is needed.
  It takes at least one call per frame, more for large ones, against about 20 calls a month. Keep it for a rare
  manual check only (optional test C: one call on a small frame with one auto layout stack and one freely placed
  group).
