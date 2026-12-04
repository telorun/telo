# API routes

`AlertRulesUi.Api` serves, below the path it is mounted at, the routes the rule
manager reads and writes. Every answer is JSON; durations are written as text
(`3600s`) and instants as RFC 3339 text.

| Request | Answers |
|---|---|
| `GET /groups` | `{ groups: [{ name, declared, version, interval, lastEvaluatedAt, rules, health }] }` — `version` null for a declared group, `rules` the rule count |
| `GET /rules` | `{ rules: [{ group, rule, declared, enabled, health, lastError, lastEvaluatedAt, pending, firing }] }` — `lastError` empty when there is none |
| `POST /rules/enable`, `/rules/disable` | body `{ group, rule }`; `{ changed }`, the rules that were in the other state |
| `GET /versions?group=&rule=` | `{ versions: [{ version, savedAt, savedBy, source, condition, for }] }` — the versions among the group's newest 50 that changed the rule, newest first; empty for a declared group |
| `POST /preview` | body `{ group, rule, start, end }`; `{ evaluations, failed, lastError, truncated, alerts: [{ labels, value, activeAt, firedAt, resolvedAt }] }` |
| `GET /sources`, `GET /record-targets` | the ruler's `sources` and `recordTargets` keys as a collection list: `{ rows: [{ key }], total, next: null }`, filtered by `key.in` (repeated) |
| `POST /groups/{group}/rules` | body a rule definition; adds it to the group, refusing a name the group holds (`RULE_EXISTS`); `201` with `{ version, changed }`, `ETag` the new version |
| `GET /groups/{group}` | `AlertRules.GetGroup`'s answer for the current version — `{ id, declared, version, digest, savedAt, actor, group }`, `group` the definition `SaveGroup` takes, null for a declared group; `ETag` the version |
| `PUT /groups/{group}` | body `{ interval, queryOffset?, limit? }`; creates the group with no rules, or sets these on it and keeps its rules; `{ version, changed }`, `ETag` the new version |
| `DELETE /groups/{group}` | removes a saved group; `{ group, version }`, the version it was at |
| `GET /groups/{group}/rules/{rule}` | the rule's definition as `SaveGroup` takes it; `ETag` the group's version |
| `PUT /groups/{group}/rules/{rule}` | body a rule definition; replaces the rule named in the path — renaming it when the body names another — or adds it when the group has none by that name; `{ version, changed }`, `ETag` the new version |
| `DELETE /groups/{group}/rules/{rule}` | removes one rule, keeping the group's settings; `{ version, changed }` |

## Editing one rule

Each write to a group or a rule reads the group at the version the request's
`If-Match` names (the current one without it), changes the one setting or rule,
and saves the whole group expecting that version — a strong ETag, `"3"`, as the
read answered it. The version is the group's, so a write to any rule of a group
makes every rule's validator stale: the next write naming the old one is
refused with `412`, and is sent again over a fresh read. A write without
`If-Match` that loses a race with another write is refused with `409`, so no
saved change is lost silently. `DELETE /groups/{group}` takes no `If-Match`: a
removal is unconditional.

A rule's `inputs` are the source's arguments, written whole as the rule's form
holds them — an expression argument as its tree.

`savedBy` is `<kind>:<id>` of the actor. A preview evaluates the rule as it is
now at the group's interval; see `AlertRules.Preview` for how pending and firing
are simulated and capped.

A refusal is the default problem (`application/problem+json`) with the
operation's code and a status:

| Code | Status |
|---|---|
| `PREVIEW_INVALID` | 400 |
| `RULE_INVALID` from a rule write or add, its `data.issues` pointers within the edited rule rebased onto `/body` (`/body/condition`) | 400 |
| `GROUP_READ_ONLY` — a write to, or a rule read of, a declared group | 403 |
| `GROUP_NOT_FOUND`, `RULE_NOT_FOUND`, `VERSION_NOT_FOUND` | 404 |
| `VERSION_CONFLICT` — a write without `If-Match` lost a race | 409 |
| `RULE_EXISTS` — an added rule's name is taken, `data { group, rule }` | 409 |
| `PRECONDITION_FAILED` — the group is no longer at the version `If-Match` names | 412 |
| `RULE_INVALID` from a group write | 422 |

A body or query the route's schema refuses is the server's 400 problem,
`ERR_INPUT_INVALID`.
