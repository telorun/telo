# The application's defaults

`Ui.Defaults` is what an application sets for the presentation members an
element leaves out. A manifest writes an element's `size`, `frame` or `side`
only where that one element differs; the rest follow the application, so a whole
application is made compact, or its dialogs wider, in one place. What a step, a colour or a corner *measures* is the brand's, in
[the design tokens](design-tokens.md), and a stylesheet is the last resort after
both.

```yaml
defaults:
  size: sm
  elements:
    button: { size: md }
    listing: { rowActionsDisplay: menu, show: { count: false } }
    dialog: { size: lg }
    page: { width: contained }
```

It is a closed shape and every member is optional. A renderer's application
resource holds one, so a key outside it is refused (`SCHEMA_VIOLATION`).

## Members

`size` at the top is the control step of every control-sized element nothing else
sets ([control sizes](sizes.md)). Beneath `elements`, one entry per element
holds the same keys the element writes itself:

| Entry | Keys | Documented default |
| --- | --- | --- |
| `button`, `badge`, `menu`, `tabs`, `markdown`, `form`, `prompt`, `filters`, `chat`, `navigationPane` | `size` | `md` |
| `listing` | `size`, `rowActionsDisplay`, `show.count` | `md`, `auto`, `true` |
| `list` | `size`, `rowActionsDisplay` | `md`, `auto` |
| `listLayout` | `frame` | `framed` |
| `cardLayout` | `size` (a width) | `md` |
| `dialog` | `size` (a width, `sm`, `md`, `lg` or `full`) | `md` |
| `drawer` | `side`, `size` (a width) | `end`, `md` |
| `panel` | `side`, `size` (a width) | `end`, `md` |
| `popover` | `side`, `align` | `bottom`, `start` |
| `aside` | `side`, `size` (a width), `frame` | `start`, `md`, `flush` |
| `time` | `relative` | `false` |
| `page` | `width` | `full` |

`dialog` and `drawer` are what every dialog and drawer takes: one written
directly, one an opened page or a picker field opens when it names no surface, a
`compact` dialog, an overlay filter placement's dialog, and the drawers a
navigation placement and an aside fold into (whose `side` the placement or the
aside decides).

## Who fills what

The kinds in `ui` leave a member the application decides `null` in what they
deliver, and the renderer's application resource fills it from its `defaults`
before a page is sent; an element that writes the member keeps its own value. A
member with a value is never replaced, and `false` is a value.

A control `size` resolves through the element's own, the holder's step, its
entry and `defaults.size`, then `md` ([control sizes](sizes.md)); every other
member through its own value, its entry, then the documented default in the
table — no holder and no top-level value. The top-level `size` is a `Ui.Size`,
so it reaches only control steps and never a dialog's, drawer's, panel's,
aside's or card layout's width.
