# Chart vectors

What a chart and its rows are drawn as, for given widths of its texts. An engine in any language runs every vector and answers the stated members; a renderer draws every scene in them. To fix a vector itself, change it and say so in review.

`defaults.json` is the input every vector starts from. Each other file is a list of vectors:

| Member | |
| --- | --- |
| `id`, `about` | the name, and the behaviour the vector states |
| `input` | what replaces the defaults, member by member: `chart`, `row`, `rows`, `previous`, `formats`, `domains`, `overlays` as a chart's node carries them, `roots`, the calendar, the size, the theme, `words`, `hidden`, and for a map `shapes`, the GeoJSON as `data` and the `key` naming an outline |
| `counted` | in place of the `rows` of the input or of an overlay: how many `rows` there are, each property of one holding its place, counted from 0 and starting over at the number `modulo` gives the property |
| `drawing` | in a vector with a custom mark or chart, what its function answers |
| `texts` | every text the engine asks to have measured, in order: `[text, weight, width]`, the width being the answer it is given. Left out where the rows are counted: every text is then 10 wide |
| `expected` | the members of the drawn chart the vector is about |

Every length is in pixels, rounded to hundredths, half up; the engine rounds the scene so itself. Members of `expected`:

| Member | |
| --- | --- |
| `children` | the scene: groups, paths, rectangles and texts, in the order drawn. `datum` is an index into `data` |
| `data` | what a viewer can point at: its accessible `name`, the `x` and `y` its tooltip stands at, the `rows` it is of, and where there is one its `overlay`, its `series` and the `selection` pressing it writes |
| `fields` | the lines of each datum's tooltip as `[title, text]`, the title empty for an axis without a heading |
| `naturalHeight` | how high the chart wants to be, at most the `height` of its input. A vector stating it is drawn at that height |
| `legend` | the title, the entries, or the ends of a ramp of colours |
| `reading` | the keyboard's order: groups of data, each in the order of its axis |
| `tables` | the table alternative: columns as `[title, align]`, rows as texts |
| `cells` | of a table, its cells: lines of headings as `[text, span, align]`, how many `headings` start a line, the `aligns` of its columns, and every line as texts |
| `selections` | what pressing and brushing write |
| `pointer` | what a pointer `at` a point `means` |
| `across` | the line across each panel where an axis holds a value |
| `given` | what the drawing function was called with: its rows, size and colour, and what `scales.x`, `scales.y`, `write` and a chart's `color` answer for each |
| `failure` | in place of the rest, why nothing is drawn: `code` and `data`, and `message` where the engine words it |

A vector in `limits.json` that is drawn states that much alone: it is as large as a chart may be, and the one after it is refused for one step more.

`network` in `flows.json` pins where a set number of steps of sums, products, quotients and square roots end, so an engine takes the same steps in the same order: `nodejs/src/force-layout.ts` states them.

The zone rules of the machine decide the vectors in `time.json`; each reads dates whose rules are published.
