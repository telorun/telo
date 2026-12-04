# AlertRulesHttp.Api

A mount over an `AlertRules.Ruler`. Grafana lists the rules from it as it
would from a Prometheus server; the management routes let a person or tool
save, switch and preview rule groups.

```yaml
kind: AlertRulesHttp.Api
metadata: { name: rulesApi }
ruler: !ref ruler
---
kind: Http.Server
metadata: { name: server }
listen: { port: 9090 }
mounts:
  - { path: /, mount: !ref rulesApi, authentication: { anonymous: allow } }
```

Declare the mount at the top level and mount it by `!ref`: a mount written
inline in `mounts:` cannot validate a saved group (the load's analysis does not
hold its declaration), and every save is refused with an internal error.

## Prometheus API

`GET /api/v1/rules` and `GET /api/v1/alerts` answer Prometheus' envelope
(`{ status, data }`). Filters `type` (`alert`, `record`), `rule_name[]`,
`rule_group[]`, `file[]` and `exclude_alerts`; a filter that cannot be read is
answered 400 in the same envelope, `{ status: error, errorType: bad_data, error }`.
Declared groups have `file: declared` and saved ones `file: saved`; a saved
rule's `query` is its source key, a declared rule's is empty. Each group also
carries `id`, `declared` and `version`, and each rule its `id` and `enabled`.
Groups are listed as the ruler reads them: a group its manifest declares is
listed before any evaluator has written it, its rules not yet evaluated.

## Group management

Under `/api/v1/rule-groups`, with JSON bodies:

| Request | Does |
|---|---|
| `GET /` | Lists groups with versions. |
| `POST /` | Saves `{ group, expectedVersion? }`, `group` an `AlertRules.GroupDefinition`. |
| `POST /preview` | Previews a rule, the body an `AlertRules.PreviewInput`. |
| `GET /{group}?version=` | Reads a group whole at a version (omitted, the current one): `AlertRules.GetGroup`'s answer, `group` null for a declared group. |
| `DELETE /{group}` | Removes a saved group. |
| `POST /{group}/rules/enable`, `/disable` | Switches rules, body `{ rules: [name] }`. |
| `GET /{group}/rules/{rule}?version=` | Reads a rule at a version. |

Every value is written in its plain encoding — a duration as `"30s"`, an
instant as RFC 3339 text — and each body is read against the shape named above
before any operation runs: one it refuses is the server's 400 problem, code
`ERR_INPUT_INVALID`, each finding in `data.issues` with its pointer into the
request (`/body/group/interval`). The API reference of a server declaring
`openapi:` lists those shapes. A rule's `inputs` are its source's arguments and
are read against that source's contract by the save itself, so text the source
cannot read is `RULE_INVALID` at its place in the group
(`/group/rules/0/inputs/window/span`).

Answers are the operation's output; a refusal is the default problem
(`application/problem+json`) with the operation's code, its `data` and a status:

| Code | Status |
|---|---|
| `PREVIEW_INVALID` | 400 |
| `GROUP_READ_ONLY` | 403 |
| `GROUP_NOT_FOUND`, `RULE_NOT_FOUND`, `VERSION_NOT_FOUND` | 404 |
| `VERSION_CONFLICT` | 409 |
| `RULE_INVALID` | 422 |

Any other refusal — the server's own authentication and authorization ones
included — keeps the status the server gives it.

The actor of each change is the request's principal (`user`, or `system` for a
service), else `{ kind: system, id: http }`.
