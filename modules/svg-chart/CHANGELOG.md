# Changelog

## 0.5.0 - 2026-12-31
### Added
* `SvgChart.Render` draws any chart of the visualization module as SVG and replaces every other kind, which must be rewritten.

  - `SvgChart.Pie` and `Donut` are removed: write a `Plot` with a `SectorMark` in `PolarCoordinates`.
  - `SvgChart.Bar`, `Line`, `Area` and `Scatter` are removed: write a `Plot` with a `BarMark`, `LineMark`, `AreaMark` or `PointMark`; `series` is the mark's `color`.
  - The abstracts `SvgChart.Chart` and `Cartesian` are removed without a replacement.
  - `inputType` is required and `rows` is a path into it, `!path "inputs.rows"`.
  - The chart reads the inputs of the call as `data`, so an axis can follow a period and a rule a target given with it.
  - `title` is read out by a screen reader and no longer drawn above the plot.
  - `locale`, `timeZone`, `weekStart`, `width`, `height`, `title` and `description` can be computed per call.
  - `height` left out is the chart's own, at most 360 pixels.
  - `overlays` draw rows of another list over the same axes.
  - A chart too large to draw, or whose expressions cost too much, fails the call with `ERR_VISUALIZATION_LIMIT_EXCEEDED`.
  - A legend with more entries than it has room for ends in a count of the rest, such as `+12`.
  - `drawSvg` from `@telorun/svg-chart` writes a prepared chart as SVG in a controller.

## 0.4.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.4.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.3.4 - 2026-11-29
### Fixed
* The README says why an interactive chart for a browser is a different vocabulary: its accessors would be evaluated in the client, per interaction, which this module's kinds do not declare.

## 0.3.3 - 2026-11-22
### Security
* Refreshed locked dependency versions within their declared ranges, as part of a workspace-wide refresh that clears known security advisories.

## 0.3.2 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.3.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.3.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.2.2 - 2026-10-05
### Fixed
* A time axis and a time-keyed mark read a Telo timestamp. An instant arrives as the CEL value it is — seconds plus nanoseconds — rather than as a host date object, so a row whose accessor yields one is drawn at its epoch milliseconds and a key naming one is labelled as RFC 3339 text in UTC with its fraction trimmed.

## 0.2.1 - 2026-10-04
### Fixed
* A time axis and a time-keyed mark read a Telo timestamp. An instant arrives as the CEL value it is — seconds plus nanoseconds — rather than as a host date object, so a row whose accessor yields one is drawn at its epoch milliseconds and a key naming one is labelled as RFC 3339 text in UTC with its fraction trimmed.

## 0.2.0 - 2026-08-26
### Added
* Charts as SVG, and a typeface as a resource.

`modules/svg-chart` renders rows to SVG markup — pie, donut, bar, line, area
and scatter, each its own kind over two shared abstracts. Every mapping is an
expression over the row checked against a declared row shape, so a misspelled
column is a startup error rather than an empty chart. Zero rows renders an
empty chart; a null, a non-finite value or a duplicate of a key the chart draws
one mark per is an error naming the row and the accessor.

`modules/font` declares a typeface once — `Font.Family` for its name and face
bytes, `Font.Measure` for how wide a batch of strings renders in it. A family
with no bytes is a valid declaration and measures by estimate, which the result
reports.

BREAKING: `PdfMake.Document`'s `fonts:` map now takes a reference to a
`Font.Family` instead of four inline byte fields, so a document embeds the same
typeface a chart measured against and a page serves. Roboto stays built in and
needs no entry. Embedded fonts also now reach pdfmake as base64 rather than raw
bytes, which is what its virtual filesystem reads — the inline form never
rendered.
