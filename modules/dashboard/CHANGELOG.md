# Changelog

## 0.2.0 - 2026-12-31
### Added
* New module: dashboards on a grid with `parameters`, `controls` and `filters`, checked whole by `telo check`, which an application's users can also save, restore and remove.

  - `Dashboard` holds the panels under a fixed `title`, and `Catalog` offers dashboards and names the datasets, composites, marks and charts a saved one may use.
  - `SaveDashboard`, `RestoreVersion` and `RemoveDashboard` keep every version, refuse one with errors as `ERR_DASHBOARD_INVALID` and never overwrite another's save.
  - `GetDashboard`, `ListDashboards` and `ListVersions` read what the catalog's `policy` lets the caller view.
  - `RenderDashboard` draws a dashboard for a report or an email: each panel's place, chart as SVG, rows and texts, a failing panel saying why.
  - A controller serving pages draws an open dashboard with `pageControls`, `pageChart`, `pageElement`, `note` and `writeText`, and publishes the catalog's `assets()`.
  - An editor asks the catalog's `palette` for the kinds and entries a caller may use, each field with its `title` and `type`, and `mayEdit` whether they may change a dashboard or create one.
  - A `SectionPanel` folds under its title, `open` or not at first, and a `RepeatPanel` sets its values side by side with `columns`.
  - Two controls writing one parameter are refused as `DASHBOARD_PARAMETER_CONTROL_DUPLICATE`.
  - A period control without `presets` offers a common list, from `last60Minutes`, `last4Hours` and `last24Hours` to `lastYear`.
  - `ListDashboards` and `RenderDashboard` take `locale`, the language they are answered in; omitted, the application's own.
  - A `Dashboards.Store` of your own implements six methods and keeps each dashboard's `title` whole, with its `context`.
  - An expression that costs too much fails its own panel, and nothing said of a document or by a `cursor` names what its reader may not see or use.
  - A saved one holds 256 KiB, 30,000 values, 5,000 expressions, 200 panels and 300 questions, and a drawing 500 panels, 100,000 rows and 4 MiB of texts; past them is `ERR_DASHBOARD_LIMIT_EXCEEDED`.
  - `RepeatPanel.limit` is at most 100, and a `ChartPanel` takes at most 10 `overlays`.
  - What fails in the application itself shows as `ERR_DASHBOARD_PART_FAILED` at its panel, and only the log says why.
