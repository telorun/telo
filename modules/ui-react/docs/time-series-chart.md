# The time series chart

A [`time-series-chart` node](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) is drawn as one SVG plot with a legend above it and a readout under it. It uses no charting library: the plot is plain SVG elements, each carrying the [part](styling.md#time-series-chart) it is.

- **Data.** `series` is evaluated like any delegated value; a failing one draws the inline `value-error`, a value that is no list or holds no finite number in the range draws `time-series-empty`. A point value is a gap unless it is a finite number (`NaN`, `±Inf`, `null`, text that spells no number), and a gap breaks the line; a run of one point is a `circle` part.
- **Range.** The range is, in order: a zoom the viewer made, the node's `from` and `to`, the earliest and latest point. A change of `from` or `to` drops the viewer's zoom.
- **Zoom.** A drag across the plot (a pointer move of at least four pixels) zooms; `+` and `-` zoom from the keyboard. With `zoom: { from, to }` the zoom is written to those query parameters of the page address, replacing the entry (`host.navigate(…, { replace: true })`), as RFC 3339 instants, and Reset removes them; a reset button is drawn while the chart holds a zoom or the address holds the parameters.
- **Readout.** The pointer, or `←` `→` `Home` `End` on the focused plot, picks the instant nearest among the points of the shown series; every shown series' own value at it is listed, a gap as the word for no value, formatted in the node's `format` in the viewer's language and the delivered time zone. Stacked charts list each series' own value, not the running total.
- **Series.** A legend entry is a button with `aria-pressed`; hiding a series removes it from the plot, the stack, the axis and the readout. A series' colour is `data-series` (`0` to `7`, by its place in the list), drawn from the design tokens by the theme.
- **Size.** The plot is as wide as its container (it follows the container's width) and 260 pixels high.
