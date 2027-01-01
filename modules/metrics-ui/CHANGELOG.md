# Changelog

## 0.7.0 - 2026-12-31
### Added
* The chart of `MetricsUi.Explorer` can be read from the keyboard, shown as a table and saved as CSV or SVG.
### Fixed
* The label columns of the tables show each label as `name=value`; their expression could not be evaluated in a browser.

## 0.6.0 - 2026-12-29
### Added
* Its screens and docs write page nodes as `ui` kinds (`Ui.Value`, `Ui.QueryView`, `Ui.NavigationPage`), so they need the `ui` release that declares them.
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.5.0 - 2026-12-26
### Added
* Works with `ui` pages held by routers; break: `requires.telo` is raised to the first telo release after 0.149.0.

## 0.4.0 - 2026-12-21
### Added
* Breaking: its drawn kinds are `Telo.Component`s, placed as before and refused as a step, boot target or route (REFERENCE_KIND_MISMATCH).
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.3.0 - 2026-12-13
### Added
* `MetricsUi.ExpressionField` states its rule once over the model it is called with, so it is judged in a form, a prompt, an object field and a listing's inline fields alike; the code `METRICS_UI_EXPRESSION_PROPERTY_INVALID` is unchanged.

## 0.2.0 - 2026-12-07
### Added
* A form or prompt enters one object property through `Ui.ObjectField`: a nested field list over a model of its own, validated, held unsaved, reset and given a 400's issues at `/body/<property>/<rest>` as one record, every field-fit check firing one level down; `UI_FIELD_MODEL_MISMATCH` refuses a model its property does not admit, and the wire field gains `type: object`.
* A metrics explorer for ui pages from one declaration: MetricsUi.Explorer shows PromQL results, label names and values, metric metadata and exemplars with trace links, served by MetricsUi.Api over any metrics source. MetricsUi.ExpressionField shows a property holding a Metrics.Expression as PromQL text in a form, through the API's POST /expression/parse and /expression/format, and places a syntax error on the field.
