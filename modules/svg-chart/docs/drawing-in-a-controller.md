# Drawing in a controller

A controller that lays out a chart itself, to place several in one document, draws it with `drawSvg` from `@telorun/svg-chart`:

```ts
import { timestampMillis } from "@telorun/sdk";
import { drawSvg } from "@telorun/svg-chart";
import { chartTheme, chartWords, prepareChart } from "@telorun/visualization";

const fontSize = 12;
const chart = prepareChart({
  chart, row, rows, overlays: [],
  width: 480, height: 260,
  locale: "pl", timeZone: "Europe/Warsaw", weekStart: "monday", now: timestampMillis(ctx.now()),
  theme: chartTheme({ fontSize }),
  words: chartWords("pl"),
});
const { svg, width, height } = await drawSvg(chart, { fontSize, title: "Revenue by region" });
```

| Option | |
| --- | --- |
| `fontSize` | the size of the theme the chart was prepared with |
| `height` | how high it is drawn, at most the `height` given to `prepareChart`. Omitted, the chart's own height: a `Stat`, a table, a `Funnel` and a `Gauge` are as high as what they hold, every other chart as high as it is offered |
| `measure` | measures its texts: called with `strings`, `size` and `style` (`normal` or `bold`), at most once per style, it answers `family` and `widths`. This is what `Font.Measure` takes and answers, so a held one can be passed on. Omitted, average widths and `sans-serif` |
| `title`, `description` | what a screen reader says of it |

The module's `imports` name `svg-chart` and `visualization`. What `prepareChart` is given is described by its types; `chartTheme` and `chartWords` are the colours and the words `SvgChart.Render` draws with.

What an axis covers where its scale writes no `domain` can be given by the property its channels read, as `domains: { orderedAt: { min: "2026-01-01T00:00:00Z", max: null } }`. A null end is the data's own.

A value with no place on its scale throws a `ChartFailure`, out of `prepareChart` or `drawSvg`, with the `code` and `data` of the failure.
