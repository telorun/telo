# Changelog

## 0.7.0 - 2026-12-31
### Added
* PDFs are laid out in worker threads, headers and footers number pages, missing glyphs are reported, and `ERR_INVALID_FONT` is now `ERR_FONT_FACE_MISSING`.

  - A long document no longer stops the application, and a step `timeout` now ends its drawing.
  - `ERR_RENDER_LIMIT_EXCEEDED` past 300 s or 1,024 MiB, `ERR_RENDER_OVERLOADED` past 100 waiting calls.
  - `@telorun/pdfmake` exports `openPdfRenderer` for controllers that draw PDFs.
  - `header` and `footer` read `page` and `pageCount`.
  - The answer adds `missingCharacters`, also logged as a warning.
  - `telo check` refuses a `fonts` family without faces as `FONT_FACE_MISSING`.
  - Write `ERR_FONT_FACE_MISSING` where `ERR_INVALID_FONT` was written.
  - A `style` that `styles` lacks, and three `pageMargins`, are now refused.
  - One `pageMargins` value now applies to all four sides.

## 0.6.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.6.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.5.0 - 2026-12-07
### Added
* Docs: one typeface shared by a chart and the PDF page it is drawn into.

## 0.4.4 - 2026-11-22
### Security
* Refreshed locked dependency versions within their declared ranges, as part of a workspace-wide refresh that clears known security advisories.

## 0.4.3 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.4.2 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.4.1 - 2026-10-23
### Fixed
* PdfMake.Document lays out a table's 'headerRows', 'keepWithHeaderRows', a cell's 'colSpan' / 'rowSpan' and an ordered list's 'start' supplied as a 64-bit integer — what any !cel integer expression produces — as it does the same literal, instead of failing with a BigInt arithmetic error or numbering the list from 1.

## 0.4.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.3.0 - 2026-08-26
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

## 0.2.0 - 2026-08-23
### Added
* A new module for authoring PDF documents: pages, styled text, tables, columns, stacks, lists, images, SVG artwork and vector canvas, with named styles, page backgrounds, headers and footers, and embedded brand fonts. Field names mirror pdfmake's document definition verbatim, so an example from its documentation pastes in and is checked before anything runs. Content expressions are evaluated per invocation, so one document resource is a report template rendered once per subject. Where pdfmake takes a callback — table layout — the binding declares data instead, and a row that must look different is a row carrying a different style. A document narrows its own parameter list with `inputType:`, which is what makes the template claim checkable — a caller passing the wrong argument name is a `telo check` error rather than an empty field in the rendered PDF. Named styles are closed, so a misspelled style key is reported rather than silently ignored at render.
