# alert-rules-ui

A rule manager page for `ui` pages, over an `alert-rules` ruler.

- `AlertRulesUi.Admin` — a composite: the rule groups with version and health, every rule with its health, last error and pending and firing alerts and enable and disable buttons, a chosen rule's version history, a preview of a rule over a past range, and forms editing a rule or adding one, its source's arguments entered as one nested record. Groups declared in a manifest are shown read-only.
- `AlertRulesUi.Api` — the JSON routes the page reads and writes, mounted on an `Http.Server`: listing, switching, versions, preview, reading and writing one group or one rule under the group's version as its ETag, adding a rule, and the ruler's source and record-target keys as option lists.

Imports `alert-rules`, `ui` and `http-server`; no core module imports it.

Docs: [the page](docs/admin.md), [API routes](docs/api.md), [mounting](docs/mounting.md), [who acts](docs/actor.md).
