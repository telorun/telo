# dashboard-pdf

A dashboard as a PDF, with no browser: the same dashboard your users open, mailed every morning or filed every month. Charts are vector drawings, tables are text whose header repeats on every page, and the report is drawn as one caller, who sees in it what they would see on the page.

Import it as `DashboardPdf`:

```yaml
imports:
  DashboardPdf: oci://ghcr.io/telorun/dashboard-pdf@<version>
```

## Why use this

- **No second report to write.** Panels, titles, filters, permissions and translations are the dashboard's own.
- **A report is a schedule, an operation and a mail.** No headless browser, no screenshot.
- **Paper that reads well.** A grid row is never split across pages unless it is taller than one, and a failed panel says why in its place.
- **A long report does not stop the application.** Pages are laid out in a worker thread, with bounds on table lines, time and memory.
- **Selectable text**, in the typeface you give it, with charts measured in that same type.
- **Your header and footer**, numbering the pages: `footer: [{ text: !interpolate "${{ page }} / ${{ pageCount }}", alignment: center }]`.
- **No silent boxes.** A language the typeface cannot write is refused, and a single character without a glyph is answered in `missingCharacters`.

## Kinds

| Kind | What it is |
| --- | --- |
| `DashboardPdf.Render` | Draws one dashboard of a `Dashboards.Catalog` and answers the PDF's `bytes`, `missingCharacters` and `truncated` |
| `DashboardPdf.Translations` | The report's own three sentences in one language; fourteen languages ship with the module |

## Example

```yaml
kind: Schedule.Cron
metadata: { name: morningReport }
cron: "0 7 * * *"
timezone: Europe/Warsaw
invoke:
  kind: Telo.Sequence
  steps:
    - name: report
      invoke:
        kind: DashboardPdf.Render
        catalog: !ref catalog
        pageSize: A4
        pageOrientation: landscape
        footer: [{ text: !interpolate "${{ page }} / ${{ pageCount }}", alignment: center }]
      inputs: { dashboard: operations, principal: null, timeZone: Europe/Warsaw }
    - name: send
      invoke: !ref mail
      inputs:
        from: reports@example.com
        to: oncall@example.com
        subject: Operations this morning
        text: The dashboard is attached.
        attachments: [{ filename: operations.pdf, content: !cel "steps.report.result.bytes" }]
```

[Rendering a report](./docs/rendering-a-report.md) has every field, how pages break and what a report cannot show.
