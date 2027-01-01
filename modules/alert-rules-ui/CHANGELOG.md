# Changelog

## 0.8.0 - 2026-12-31
### Fixed
* Importing the module passes `telo check` where the analyzer reads the nullable `version` its handlers answer; the `ETag` header is unchanged.
* The label columns of the tables show each label as `name=value`; their expression could not be evaluated in a browser.

## 0.7.0 - 2026-12-29
### Added
* Its screens and docs write page nodes as `ui` kinds (`Ui.Value`, `Ui.QueryView`, `Ui.NavigationPage`), so they need the `ui` release that declares them.

## 0.6.0 - 2026-12-26
### Added
* Requires the next telo release, because the modules it imports now mark their retryable failures and repeated hazards.

## 0.5.0 - 2026-12-21
### Added
* Breaking: its drawn kinds are `Telo.Component`s, placed as before and refused as a step, boot target or route (REFERENCE_KIND_MISMATCH).
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.2.0 - 2026-12-07
### Added
* New module `alert-rules-ui`: `AlertRulesUi.Admin`, a rule manager page composite naming an `AlertRulesUi.Api` as `api`, showing the rule groups with version and health, every rule with its health, last error and pending and firing alerts and enable and disable buttons, a chosen rule's version history, a preview over a past range, and per ruler source a form editing a rule and one adding a rule — `type`, `name`, the source's arguments as one nested `inputs` record, the alerting fields with labels and annotations as key–value rows, and a recording rule's target chosen among the ruler's — with groups declared in a manifest shown read-only. `sources: { <key>: { fields } }` supplies field kinds for a source's arguments, then `"*"` enters the rest; an unknown key is `ALERT_RULES_UI_SOURCE_UNKNOWN`. `AlertRulesUi.Api` serves the JSON routes it reads and writes, mounted over an `AlertRules.Ruler` (`ruler:`) and acting as the request's principal: `GET`/`PUT`/`DELETE /groups/{group}` and `/groups/{group}/rules/{rule}` guarded by the group's version as `ETag` / `If-Match` (412 when stale, 409 when an unconditional write loses a race), `POST /groups/{group}/rules` adding a rule (409 `RULE_EXISTS` for a taken name), and `GET /sources` and `/record-targets` listing the ruler's keys as collection rows.
