# Changelog

## 0.7.0 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.5.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.2.0 - 2026-12-07
### Added
* A mount serving Alertmanager's v2 API (AlertingHttp.Api) and an alert manager reached over it (AlertingHttp.Manager), and a mount serving Prometheus' rules API with rule-group management (AlertRulesHttp.Api).
* `AlertRulesHttp.Api` and its Prometheus reads take `ruler:`, an `AlertRules.Ruler`, so an application serving the rules API and group management needs no evaluator to save and list groups.
* AlertRulesHttp.Api serves its routes through one Http.Api: each management body is read at the edge against AlertRules.GroupDefinition, AlertRules.PreviewInput or the switch body, its durations and instants written as text, and a body that does not read is the server's standard 400 problem with each finding in data.issues under /body/…; the API reference of a server declaring openapi: lists these shapes. A rules filter that cannot be read stays a 400 in Prometheus' envelope.
* `GET /api/v1/rule-groups/{group}?version=` reads a rule group whole at a version (the current one when omitted), with a declared group answering no definition.
* `GET /api/v1/rules` lists a group its manifest declares before any evaluator has written it, and a group saved under a declared name as the saved group; a save under a declared name is refused 403 `GROUP_READ_ONLY` before it is validated, no longer 422 `RULE_INVALID`.
