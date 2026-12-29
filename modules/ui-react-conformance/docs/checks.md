# The checks

Both kinds are invocables taking no inputs and answering `{ problems }`, a
list of `{ check, subject, message }` — the named shape
`UiReactConformance.Problem`. An empty list means the theme or the set meets
the contract; a test asserts it with `Assert.Equals`.

## CheckTheme

```yaml
kind: Conformance.CheckTheme
theme: !ref Acme.theme
unstyled:
  - { part: table-detail, reason: "the renderer's layout is the whole look" }
```

| Field | | |
| --- | --- | --- |
| `theme` | required | the `UiReact.Theme` checked |
| `unstyled` | | parts the theme deliberately leaves to the renderer's layout, each with its reason |

It draws every scene of the contract with the renderer and the theme's control
sets, records every element after every step, and judges the theme's
stylesheets and its sets' stylesheets against what was drawn:

1. **Every part is styled.** A part counts as styled when a rule with at least
   one declaration matches it and does not match every element carrying a part,
   so `* { … }` and `[data-telo-part] { … }` style nothing. A rule counts in any
   state: `:hover`, `:active`, `:focus`, `:focus-visible`, `:focus-within` and
   pseudo-elements are taken out of its selector before it is matched; inside
   `:not(…)` a selector that held one of them is dropped. A nested rule is
   matched as its full selector, and rules under `@media`, `@supports`,
   `@layer` and `@container` count. A part neither styled nor listed in
   `unstyled` is `part-unstyled`.
2. **`unstyled` is current.** An entry naming a part the theme does style, or
   naming no part, is `unstyled-stale`.
3. **No reserved property is set.** A rule matching a part that declares one
   of the part's [reserved properties](https://hub.telo.run/module/oci/ghcr.io/telorun/ui-react/)
   — directly, through a shorthand (`inset`, `overflow`, `grid`, `grid-area`,
   `padding`, `margin`, `margin-block`, `background`, `mask`, `flex`,
   `flex-flow`, `place-items`, `place-self`, `gap`, `grid-gap`, `all`), through its logical name
   (`inset-block-end`, `block-size`, `min-block-size`, `max-inline-size`,
   `padding-inline-start`, `margin-block-start`), through a
   physical longhand (`padding-left`, `grid-column-start`, `grid-column-gap`) or through its
   prefixed one (`-webkit-mask-image`) — is `property-reserved`. A reservation
   qualified by a state (`data-fill="true"`) counts a rule only where, in some
   snapshot, it matched a part carrying that state — the named part, or any
   part when the reservation names none — so a rule written
   `:not([data-fill="true"])` keeps the property at rest. A reservation in a
   relation to a part counts a rule only where, in some snapshot, it matched a
   part in that relation: one holding the part as a child (a pressed card, a
   table's first `table-cell` holding the row's press), or one matching the
   reservation's interactive elements after the part, inside the element
   holding it (a `link` or a `row-edit` after a press).
4. **Every design token has a default.** Each name of the closed token set —
   read from `ui`'s `@telorun/ui` code entry (`DESIGN_TOKENS`) — is given a
   value by the theme's own `tokens`, or its custom property (spelled by
   `ui-react`'s `tokenProperty`, `color.accent` → `--telo-color-accent`) is
   declared in a `:root` rule of the theme's stylesheets, at the top level or
   inside `@layer`; a `:root` rule under `@media` or `@supports` is a
   variant, not a default. A token with neither is `token-default-missing`.
5. **Every design token is read.** Some `var()` of the theme's stylesheets —
   a fallback inside another `var()` included — reads the token's custom
   property; a token nothing reads is `token-unread`, since a brand setting it
   would change nothing. A token the renderer's own layer reads — the
   contract's `rendererTokens`: `width.page`, the measure of a contained page,
   `space.page`, the page inset, `width.sm`, `width.md` and `width.lg`, the
   widths of its surfaces and asides, `space.lg`, the cap of a grid's column
   gap, `control-height.xs` … `xl`, the
   units of its measures counted in controls, and `color.chart-1` … `color.chart-8`,
   `color.surface`, `color.text`, `color.muted` and `color.border`, the colours
   it paints a chart in — needs no `var()` of the theme's;
   it still needs a default.
6. **A theme sizes everything from tokens.** Over the theme's stylesheets and
   its control sets' stylesheets, a declaration may hold no absolute length
   (`px`, `rem`, `pt`, `pc`, `cm`, `mm`, `in`, `Q`) other than `0` and a
   one-pixel hairline (`1px`, `-1px`, in any property) — box metrics, spacing,
   gaps, insets, type size, radius, flex and grid tracks, transforms and the
   theme's own private custom properties — and no colour other than
   `transparent`, `currentColor` and `inherit`, which is `length-literal` and
   `color-literal`; a colour function is a literal unless it is written relative
   to a colour it reads (`rgb(from var(--telo-color-accent) r g b / 50%)`), so
   `rgb(0 0 0 / var(--alpha))` is one, and so is a CSS system colour (`Canvas`,
   `CanvasText`, `ButtonFace`, `Highlight`, …), which the viewer's settings
   choose. The one exemption is a design token's default: the value of a
   `--telo-*` custom property that is one of the closed token set, in a rule
   whose selector is `:root` (under a media query too). Any other `--telo-*`
   declaration — in another rule, or one the token set does not name — is held
   to the rules like a private property. Percentages, viewport and
   font-relative units (`em`, `ch`), border and outline widths and offsets,
   shadows (their colours excepted) and text decoration are not lengths here. A
   theme derives a step's metrics from `var(--telo-control-height-<step>)`, the
   type scale and the other tokens, or a `calc()` over them, a surface's or
   aside's width from `width.sm|md|lg`, and uses `space.*` for gaps, padding,
   margins and insets alone.
7. **Every control step is styled.** Each of `xs`, `sm`, `md`, `lg` and `xl`
   that no rule of the theme or its sets selects through `[data-size="<step>"]`
   (not under `:not()`) is `size-unstyled`, since a control drawn at it would
   look like the default.

A stylesheet the parser cannot parse, or a selector the window cannot match, is
`stylesheet-unparseable`. A scene whose own expectations fail while drawn with
the theme's controls is `scene-failed`; and each of the theme's sets is checked
as `CheckControls` checks it.

One scene draws each inline control — a table column's `field` and a record's `fields` — and opens an inline object field's and key–value field's popover, so a theme is held to styling `row-field`, `row-fields` and `row-field-trigger`, and the popover they open, like every other part.

The scenes are what catch controls that work alone and fail together. Every
layer on a page comes from one implementation — a set implementing any of the
eleven [layer controls](https://hub.telo.run/module/oci/ghcr.io/telorun/ui-react/) implements
all of them, which `ui-react` refuses otherwise (`UI_CONTROLS_LAYERS_PARTIAL`)
— so what the scenes hold is how that one stack composes: a list opened in a
dialog, a drawer or a popover, the confirmation over a dialog or a drawer, the
menu in a filter overlay, a tooltip over a surface or over a menu node's
navigation panel, Escape closing only the top layer, and a press outside
reaching the layers beneath the top one as far as the first shielding layer
([composition within the stack](https://hub.telo.run/module/oci/ghcr.io/telorun/ui-react/)) —
and how the toaster stays out of it: Escape in a modal dialog closing the
dialog and leaving the toast, F8 reaching the toaster from inside the dialog,
Escape there dismissing only the focused toast and giving the focus back to
the dialog, and the toaster neither `inert` nor `aria-hidden` under it.

## CheckControls

```yaml
kind: Conformance.CheckControls
controls: !ref Acme.controls
```

Every vector of every control the set implements is run against the set's own
component: the exact intents and values it reports, where the focus is after
each step, the semantics forwarded to the element carrying `id`, only its
documented parts and states, its overlay drawn outside the application in a
layer whose root carries `data-telo-layer`, a modal one trapping Tab and
returning the focus, closing only through `onOpenChange` with its reason. A vector that fails is `vector-failed`; a set whose entry does
not load, or lacks a control it implements, is `controls-load-failed`.

## Problems

| `check` | `subject` | Means |
| --- | --- | --- |
| `part-unstyled` | the part | no rule of the theme styles it, and `unstyled` does not list it |
| `unstyled-stale` | the part | `unstyled` lists a part the theme styles, or no part at all |
| `property-reserved` | `<part>: <property>`, `<part>[<state>]: <property>`, `[<state>]: <property>` for a reservation naming no part, or `holding <part>: <property>` / `after <part>: <property>` for one in a relation to a part | a rule matching the part — while it carries the state, when one is named — sets a property the renderer's layout depends on |
| `token-default-missing` | the token's dotted name | neither the theme's `tokens` nor a `:root` rule of its stylesheets gives the token a value |
| `token-unread` | the token's dotted name | no `var()` of the theme's stylesheets reads the token |
| `length-literal` | `<property>: <length>` | a declaration outside a design token's default holds an absolute non-zero length other than a one-pixel hairline |
| `color-literal` | `<property>: <colour>` | a declaration outside a design token's default holds a colour other than `transparent`, `currentColor` and `inherit`, a system colour or a colour function not written relative to a colour |
| `size-unstyled` | the step (`xs` … `xl`) | no rule of the theme or its sets selects the step through `data-size` |
| `stylesheet-unparseable` | the stylesheet's absolute path | it does not parse, or one of its selectors cannot be matched |
| `vector-failed` | `<Control>: <vector>` | the control does not meet that behaviour vector; the message gives each failed step |
| `scene-failed` | the scene's name | a scene breaks while drawn with the theme's controls |
| `controls-load-failed` | the set (`UiReact.Controls '<name>'`) | its entry did not load, or does not export a control it implements |

`CheckControls` answers only `vector-failed` and `controls-load-failed`.

## The window

Each check runs in a worker of its own, re-entering this module's bundle, and
the worker is stopped once it answers. The worker opens a
[happy-dom](https://github.com/capricorn86/happy-dom) window — the version the
workspace pins once, the same one `ui-react`'s own tests prove the built-ins in,
so the DOM implementation and its version are part of the oracle — and stages
the built entries it loads in a directory of its own, removed when it is done:

- `ui-react`'s four React entries, once, so the renderer and every set bind
  one React;
- the renderer, beside generated packages supplying `react`,
  `react/jsx-runtime`, `react-dom`, `react-dom/client` and `@telorun/cel`, the
  running telo's CEL engine the renderer evaluates expressions with
  (`ctx.resolveBuiltinBrowserEntry`);
- each set's entry, beside generated packages supplying exactly what
  `ui_react_controls-7` supplies — `react`, `react/jsx-runtime`, `react-dom` —
  so an entry reaching anything else, `@telorun/ui-react` included, does not
  load.

The renderer loads each set through its own module loader, from the scene's
application document naming it in `controls.sets`, as it would in a browser.
A failure of the window itself — not a problem of the theme — fails the call
with `ERR_UI_CONFORMANCE_WINDOW_FAILED`. What the page, React or a control
writes to the console is logged by the check at debug level, one line at a
time, and never reaches the host's own output.

Stylesheets are parsed with css-tree. A nested rule its block parser misses
(one led by a combinator or an attribute selector) is parsed again on its own,
and is unparseable only if it fails there too.
