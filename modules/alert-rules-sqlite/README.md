# Alert rules — SQLite

Scheduled alerting and recording rules kept in the SQLite database beside the application's own data: groups, saved versions, leases and each series' pending and firing state survive restarts, and any number of replicas share one schedule. This is the SQLite engine of [`alert-rules-sql`](https://hub.telo.run/module/oci/ghcr.io/telorun/alert-rules-sql/), which owns the implementation; one import of this module also gives the rules, the ruler and evaluator and the runtime group operations of [`alert-rules`](https://hub.telo.run/module/oci/ghcr.io/telorun/alert-rules/) and every domain event.

## Why use this

- **One import** — `RuleGroup`, `AlertingRule`, `RecordingRule`, `Ruler`, `Evaluator`, `SaveGroup`, `RemoveGroup`, `Enable`, `Disable`, `Preview`, `ListGroups`, `GetRuleVersion` and `GetGroup` are re-exported, with the shapes and events.
- **Your own database** — two tables you declare and list in the `SQLite.Schema`, which creates and migrates them.
- **Any number of replicas** — groups are leased under fenced tokens; one writer at a time: a transaction takes the write lock when it opens.

## Kinds

| Kind | Capability | Purpose |
| --- | --- | --- |
| `AlertRulesSqlite.GroupTable` | Provider | A `SQLite.Table` holding rule groups, their leases and saved versions: `table`. Every column and index is internal. |
| `AlertRulesSqlite.StateTable` | Provider | A `SQLite.Table` holding each series' pending and firing state: `table`. |
| `AlertRulesSqlite.Store` | Provider | The store: `connection`, `schema`, `groups` and `state`. |

See [docs/sqlite.md](docs/sqlite.md) and [`alert-rules-sql`'s documentation](https://hub.telo.run/module/oci/ghcr.io/telorun/alert-rules-sql/).
