---
description: "DashboardPdf.Render: a dashboard as a PDF, with its page breaks, typeface, languages and failures"
sidebar_label: Rendering a report
---

# Rendering a report

> Examples assume the module is imported under the alias `DashboardPdf`, and `dashboard` under `Dashboards`.

`DashboardPdf.Render` draws one dashboard of a catalog, declared or saved, and answers the PDF.

```yaml
kind: DashboardPdf.Render
metadata: { name: monthly }
catalog: !ref catalog
pageSize: LETTER
pageOrientation: landscape
pageMargins: [36, 48]
header: [{ text: !cel "'Sales, ' + inputs.dashboard", alignment: right, margin: [0, 18, 36, 0] }]
footer: [{ text: !interpolate "${{ page }} / ${{ pageCount }}", alignment: center }]
```

## Fields

| Field | |
| --- | --- |
| `catalog` | the `Dashboards.Catalog` the dashboard is in |
| `pageSize` | `A0`–`A6`, `LETTER`, `LEGAL`, `TABLOID`, `EXECUTIVE`, or `{ width, height }` in points; default `A4` |
| `pageOrientation` | `portrait` (default) or `landscape` |
| `pageMargins` | `[left, top, right, bottom]`, `[horizontal, vertical]` or one number, in points; default 40. Three values are refused |
| `header`, `footer` | content nodes as [`PdfMake.Document`](https://hub.telo.run/module/oci/ghcr.io/telorun/pdfmake/) writes them, repeated on every page, inside the margins, evaluated for each over `inputs`, `page` (this page, from 1) and `pageCount`. A node takes no `style`, since a report declares none; its `font` is `Roboto` or the family's own `family` name |
| `font` | `size` in points (default 12) and `family`, a `Font.Family` |
| `locale` | the language numbers, dates and texts are written in; computed over `inputs`, the application's `lang` when omitted |

## Inputs and answer

The inputs are those of [`Dashboards.RenderDashboard`](https://hub.telo.run/module/oci/ghcr.io/telorun/dashboard/):

| Input | |
| --- | --- |
| `dashboard` | its `name` |
| `parameters` | by name; one left out has its default, null or an empty text clears one |
| `principal` | whose report it is: the catalog's `policy` is asked, and every dataset read, as them |
| `timeZone` | where days begin for a dashboard with none of its own; default `UTC` |

It answers `bytes`, the PDF, with the `dashboard`, `version`, `title` and `timeZone` it was drawn with, `missingCharacters` and `truncated`. The `title` is also the PDF's own.

`truncated` is true when a table or a repeat of the report leaves something out. To send no cut report, test `steps.report.result.truncated`.

## What stands on the page

The grid is the dashboard's: every panel in its row, as wide as its columns. `compactColumns` plays no part.

| Panel | In the report |
| --- | --- |
| Chart | its title, its description and a vector drawing, 220 points high, lower on a small page. A legend without room for every entry ends in a count of the others, such as `+12` |
| `Table` or `PivotTable` chart | a table of text with every column of it and every line up to [the report's 5,000](#how-much-a-report-holds), the header on each page it runs over |
| Text | its Markdown: headings, paragraphs, lists, tables, quotes, code and web links. An image is its alternative text, raw HTML stays text |
| Section, tabs | its title, then its grid; every tab, each under its name, folded sections too |
| Repeat | one grid, a cell for each value as wide as the repeat's `columns`, then how many are shown where its `limit`, or [the 500 panels one drawing holds](https://hub.telo.run/module/oci/ghcr.io/telorun/dashboard/), leave some out |
| Composite | a titled box saying it is only shown on the page |
| A panel that failed | a titled box with why, the message a page shows in its place; the others are drawn. Where something of the application failed, such as a data source, the box only says that this part cannot be shown (`ERR_DASHBOARD_PART_FAILED`), and the reason is in the application's log |

## How much a report holds

**5,000 lines of tables.** The body lines of `Table` and `PivotTable` charts count, each once; headings and the tables of a note do not. Every table is sure of its first 20 lines and the rest go to the tables in reading order; a report with more than 250 tables shares the 5,000 equally among them instead of 20 each. Under a cut table the report says how many of its lines it shows, such as "Only the first 4,980 of 6,000 rows are shown.", and `truncated` is true.

**What one drawing holds.** As on [`Dashboards.RenderDashboard`](https://hub.telo.run/module/oci/ghcr.io/telorun/dashboard/): at most 500 panels, 100,000 rows a panel and a report, and 4 MiB of texts and charts written by one answer. A panel past a bound says so in its place.

**Drawing.** The pages are laid out beside the application, which goes on serving requests meanwhile. Reports and `PdfMake.Document` share the same turns: one fewer than the processors at once, at least one and at most four.

| Bound | Past it |
| --- | --- |
| 300 s to lay out one PDF, waiting and reading data not counted | `ERR_RENDER_LIMIT_EXCEEDED` with `{ limit: time, maximum: 300 }` |
| 1,024 MiB of memory to lay out one PDF (not held on Bun, where the lines and the time still bound a report) | `ERR_RENDER_LIMIT_EXCEEDED` with `{ limit: memory, maximum: 1024 }` |
| 100 calls waiting for a turn | the next is refused at once with `ERR_RENDER_OVERLOADED` and `{ maximum: 100 }` |

A call waits after its viewer is judged and before any data is read. A step's `timeout:` ends the drawing too.

## Where pages break

- **A grid row is never split**, unless it is taller than a page together with the titles that stand over it. It then breaks between what is inside it: inner rows are kept whole the same way, a note breaks between paragraphs and list items, a table between its lines. Its columns each run over the pages on their own.
- **A repeat breaks between the rows of its grid**, so a page ends after a whole row of values and no chart is cut.
- A title stays with what stands under it, unless the titles there take more than half of a page.
- **A chart is never taller than a page**: it takes at most seven tenths of the room between the margins, so on a small page it is drawn lower rather than cut. Where the titles over it leave less than that, it is drawn smaller under them.
- The header of a table stands on each page the table runs over. One higher than half a page is written once.
- A table with more columns than the page holds is set as several tables, one under another, each starting with the columns that head a line.
- A paragraph or a table line taller than a page is cut between words, and one without a space, such as a token, between two characters. None of its text is lost.

## Typeface and languages

Without `font.family` a report is set in Roboto, which holds Latin, Greek and Cyrillic. The family needs face bytes (`faces.normal` at least), since a PDF embeds the type it is set in.

**A language the typeface cannot write is refused.** Where it holds no letter of the writing system of the report's language (`locale`, else the application's `lang`), as Roboto holds none of Chinese, Japanese, Korean, Hindi, Arabic or Hebrew:

- `telo check` reports `FONT_LANGUAGE_UNSUPPORTED` for a written `locale` without `font.family`;
- the application does not start where the language is written or is its own `lang`;
- a computed `locale` fails the call with `ERR_FONT_LANGUAGE_UNSUPPORTED`.

A tag naming the Latin script, such as `ja-Latn`, passes. Give such a language a `Font.Family` that holds it.

**Any other character without a glyph is drawn as a box, answered and logged.** A name written in another script in otherwise good data does not cost the report: `missingCharacters` holds the distinct characters drawn that way, wherever they stand (panels, charts, `header`, `footer`), and one warning names the dashboard, the typeface and the first twenty. To hold such a report back, test `size(steps.report.result.missingCharacters) > 0` before sending it.

```yaml
kind: Font.Family
metadata: { name: brand }
family: Brand Sans
faces:
  normal: !include-bytes assets/Brand-Regular.ttf
  bold: !include-bytes assets/Brand-Bold.ttf
---
kind: DashboardPdf.Render
metadata: { name: branded }
catalog: !ref catalog
font: { family: !ref brand, size: 10 }
```

The dashboard's texts are written through the application's `translations`, in `locale`. The report has three sentences of its own; list the catalog for each language it is written in:

```yaml
translations:
  catalogs: [!ref DashboardPdf.germanTranslations, !ref DashboardPdf.polishTranslations]
```

The message of a failed panel is the developer's and is not translated.

## Failures

| Code | |
| --- | --- |
| `ERR_DASHBOARD_NOT_FOUND`, `ERR_DASHBOARD_FORBIDDEN`, `ERR_DASHBOARD_INVALID`, `ERR_DASHBOARD_LIMIT_EXCEEDED` | as for `Dashboards.RenderDashboard` |
| `ERR_DASHBOARD_STORE_UNAVAILABLE`, `ERR_DASHBOARD_POLICY_UNAVAILABLE` | the store or the policy failed |
| `ERR_RENDER_FAILED` | the pages could not be laid out: margins that leave no room, a `header` or `footer` node with a `style`, a `locale` that is no language tag, a face that is no font file |
| `ERR_RENDER_LIMIT_EXCEEDED` | laying the report out took more than its time or memory. A retry does not help: ask for less. Its `displayMessage` is "This document is too large to draw." |
| `ERR_RENDER_OVERLOADED` | too many PDFs are waiting to be drawn, and nothing was read or drawn. A later call may succeed; answer it as `503` |
| `FONT_LANGUAGE_UNSUPPORTED`, `ERR_FONT_LANGUAGE_UNSUPPORTED` | the typeface holds no letter of the report's language |
| `FONT_FACE_MISSING`, `ERR_FONT_FACE_MISSING` | the `family` has no face bytes; found by `telo check`, and at start |
