# The scene

A chart is laid out as a scene: groups, paths, rectangles and texts, with every position and colour decided. Whatever draws it, a page or a server writing a file, needs to know those four and nothing about charts, so the same chart looks the same in both.

## Laying a chart out

`prepareChart` in `@telorun/visualization` works in two steps, because only the one drawing knows how wide a text is in its font:

```ts
import { prepareChart } from "@telorun/visualization";

const prepared = prepareChart(input);
const scene = prepared.layout(prepared.texts.map(({ text, weight }) => measure(text, weight)));
```

`input` holds the chart, its `rows` with the JSON Schema of one `row`, the size in pixels, the `theme`, and the viewer's `locale`, `timeZone` and `weekStart`, none of which has a default. `now` is what `clock.now` reads, and `words` the words the engine writes itself, in the viewer's language; those under `phrases` hold a value, such as `Up {$change} from {$before}`. A chart that draws with a published function or with outlines is given them by `drawingOf` and `shapesOf`. The same input and widths always give the same scene. `layout` may be called again when the font has loaded.

The `height` of the input is the most the chart may take. `naturalHeight(widths)` says how much of it the chart wants, in whole pixels: a chart that is a figure or a table is as high as what it holds, any other as high as it is offered. Hand it to `layout`, or leave it out where the height is given:

```ts
const widths = prepared.texts.map(({ text, weight }) => measure(text, weight));
const scene = prepared.layout(widths, prepared.naturalHeight(widths));
```

A chart that cannot be drawn throws a `ChartFailure`, with a `code` where it has one and `data`. It is raised by either step, and is to be shown in place of the chart.

## What a chart may cost

A chart past one of these bounds is refused with `ERR_VISUALIZATION_LIMIT_EXCEEDED`. Its `data` holds the `limit`, its `maximum` and, where it was counted, the `actual` number:

| `limit` | Most | Of |
| --- | --- | --- |
| `panels` | 400 | a `Plot` with a `facet` |
| `things` | 1,000 | a `Network` |
| `places` | 100,000 | a `Plot` or a `PivotTable` |
| `evaluation` | 1,000,000 units, and 1,000 more for each row | all expressions of the chart: channels, labels, ends of a domain and the marks drawn over it |

The first three are counted from the rows before anything is laid out. The last is counted in the units of CEL's cost meter, about one for each name, member and call; an ordinary channel takes a few per row. The bounds are the engine's own and depend on neither the size nor what the viewer hid, so a chart drawn on a page is drawn in a report too.

## What is drawn

`scene.children` is drawn in order, the later over the earlier. Lengths are pixels, `x` to the right and `y` down.

| `type` | Members |
| --- | --- |
| `path` | `d`, SVG path data |
| `rectangle` | `x`, `y`, `width`, `height` |
| `text` | `text`, `x`, `y` on the baseline, `anchor` (`start`, `middle`, `end`), `size`, `weight` (400 or 600), `rotate` in degrees clockwise, `fill`, `opacity` |
| `group` | `children`, moved by `x` and `y`, cut off at `clip` |

A path and a rectangle are painted with `fill`, `stroke`, `strokeWidth`, `strokeDash` and `opacity`. One without a `fill` is not filled, so an SVG renderer writes `fill="none"`.

A text is drawn with every space it holds, as it was measured. SVG draws several as one and none at an end, so its renderer writes `xml:space="preserve"` where `keepsSpaces(text)` says so.

A group the engine made says in `part` what it holds: `grid`, `axis-x`, `axis-y`, `marks`, `overlay`, `facet`, `legend` or `legend-entry`. The label of a rule belongs to `marks` or `overlay` with its rule, though it stands outside the panel, and the rule is drawn on to it.

## What a viewer reads

| Member | |
| --- | --- |
| `data` | each thing to point at: its accessible `name`, the `fields` of its tooltip, a value on an axis without a heading having no `title`, where the tooltip stands, its `rows`, and in `selection` what pressing it writes. A node's `datum` is an index into it |
| `reading` | the keyboard's order: groups of data, each in the order of its axis |
| `legend` | the title and entries. Laying the chart out again with an entry's `series` in `hidden` leaves that series out, the others keeping their colours. The picture holds the first entries as `legend-entry` groups, and a text such as `+12` for those it has no room for: a renderer with room of its own lists them |
| `pointer(x, y)` | the datum meant at a point, and the values the axes hold there |
| `across(channel, value)` | the line across the plot where an axis holds a value, for one brushed to or hovered on a chart beside |
| `tables()` | every row as text, the alternative to the picture |
| `cells()` | of a `Table` or `PivotTable`, all its headings and lines, for a renderer that draws a table of its own; null for any other chart |

## A table

The scene of a `Table` or a `PivotTable` holds as many lines and columns as its size has room for, and says in words how many more there are. Only those are measured. `cells()` answers all of them: `head`, lines of headings each over `span` columns; `headings`, how many columns at the start of a line name it; `aligns`, one per column; and `lines`, each cell with its `text`, its `value` and the `rows` it is of.

## Outlines of a map

`GeographicShapes` is held like a published function: `provide()` answers the GeoJSON as `bytes` with its `mediaType`, its `digest` and the `key` property naming an outline. The digest is the same for the same bytes, so a page serves them once under it and keeps them. `readOutlines(text, key)` reads them for `shapesOf`; read once, they serve every layout.

## A drawing function

The function of a `MarkExport` is called with one object, on every layout:

| Member | |
| --- | --- |
| `rows` | one object per row, holding each channel by the name it was given. A row with no value for `x` or `y` is left out |
| `scales` | `x` and `y` give the position of a value and hold the `bandwidth` of a category; `color` gives a colour, `size` a radius |
| `props` | the settings of the mark |
| `width`, `height` | the area to draw in, its top left corner at 0,0 |
| `color` | the mark's colour, where no `color` channel says one |
| `theme` | the colours and the font size of the chart |
| `write(channel, value)` | a value as the chart writes it, in the viewer's language and the channel's format |
| `center` | the centre in polar coordinates, `scales.x` then being an angle in radians clockwise from the top and `scales.y` a radius; otherwise null |

The function of a `ChartExport` has no axes: it gets `rows`, `props`, `width`, `height`, `theme` and `write`, and as `color` a function giving a category its colour.

It answers a list of the four nodes above. Nothing is cut off at the edge of the area: a group with a `clip` does that.

- **`datum` is an index into `rows`.** It gives the row a tooltip, a place in the keyboard's order and a press. On a group it holds for everything inside. A node naming none is decoration.
- **A shape painted with nothing** is filled with the mark's colour, and a text with the theme's.
- **Anything else is refused**: an unknown `type` or key, `part` and `series`, a number that is not finite, a colour naming an address. The failure holds the place in `data.pointer`.
- **What it throws is a failure of the chart** as well. It names the function and the mark, and holds the error as its `cause`.

It reads no clock, no random source and no page, so that a chart drawn twice is the same.

The types are exported by `@telorun/visualization`: `DrawMark`, `DrawChart`, `MarkDrawing`, `ChartDrawing` and `SceneNode`.
