# Changelog

## 0.8.0 - 2026-12-31
### Fixed
* The label columns of the tables show each label as `name=value`; their expression could not be evaluated in a browser.

## 0.7.0 - 2026-12-29
### Added
* Its screens and docs write page nodes as `ui` kinds (`Ui.Value`, `Ui.QueryView`, `Ui.NavigationPage`), so they need the `ui` release that declares them.

## 0.6.0 - 2026-12-26
### Added
* Works with `ui` pages held by routers; break: `requires.telo` is raised to the first telo release after 0.149.0.

## 0.5.0 - 2026-12-21
### Added
* Breaking: its drawn kinds are `Telo.Component`s, placed as before and refused as a step, boot target or route (REFERENCE_KIND_MISMATCH).
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.2.0 - 2026-12-07
### Added
* AlertingUi.Admin, an alert console page composite — filter bar by label and state, alert groups, alerts with acknowledge and unacknowledge, an alert timeline, a silence form with a preview of the alerts it would mute, silences with expire, receivers and the notification log — over AlertingUi.Api, a mount serving its JSON routes from an Alerting.StoredManager and acting as the request principal.
