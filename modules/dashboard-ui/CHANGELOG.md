# Changelog

## 0.3.0 - 2027-01-02
### Fixed
* Each page of `DashboardUi.DashboardPages` draws one title; `DashboardUi.View` draws the dashboard's as the page's, so your page writes none.

## 0.2.0 - 2026-12-31
### Added
* New module: `DashboardUi.Api` serves the dashboards of a catalog as JSON, and `DashboardUi.DashboardPages` and `DashboardUi.View` draw them in the browser.

  - Pressing or brushing a chart re-reads only the panels that follow it, and the page's address keeps what was chosen.
  - `DashboardUi.Editor` builds, changes or, with `copy`, copies a dashboard by mouse or keyboard, with a form for every chart, the real picture, versions to restore and the whole as YAML.
  - `GET /kinds` answers what the caller may build a dashboard from, titled in the reader's language, and `POST /preview` draws a document that is stored nowhere, each mistake and failure at its panel.
  - The API reads, saves, restores and removes dashboards for the request's caller, says in `permissions` whether they may edit or create, and takes the version changed in `If-Match`.
  - Every failure is a problem document with its `ERR_DASHBOARD_*` or `ERR_SEMANTIC_LAYER_*` code, and a failing panel leaves the others drawn.
  - `telo check` refuses a `dashboard` the catalog does not declare, where nothing can be saved, as `DASHBOARD_UNKNOWN`.
  - Its texts are translated into fourteen languages, one `<language>Translations` export each.
  - The dashboard's controls stand above its panels: a period, a searched choice, a text, a number or a switch, each kept in the page's address.
  - An application served under a path prefix needs no setting, and a `to` or a link naming a page by `!ref` opens it where the application serves it.
  - `GET /dashboards` lists each title in the reader's language, in the words its page is headed by.
  - A dashboard or panel past what one may ask for is a 413 `ERR_DASHBOARD_LIMIT_EXCEEDED`, and a preview shows such a panel's failure beside the others.
### Fixed
* Importing the module passes `telo check` where the analyzer reads the nullable `version` its handlers answer; the `ETag` header is unchanged.
