# Alert rules — PostgreSQL

Scheduled alerting and recording rules kept in the PostgreSQL database beside the application's own data: groups, saved versions, leases and each series' pending and firing state survive restarts, and any number of replicas share one schedule. This is the PostgreSQL engine of [`alert-rules-sql`](https://hub.telo.run/module/oci/ghcr.io/telorun/alert-rules-sql/), which owns the implementation; one import of this module also gives the rules, the ruler and evaluator and the runtime group operations of [`alert-rules`](https://hub.telo.run/module/oci/ghcr.io/telorun/alert-rules/) and every domain event.

## Why use this

- **One import** — `RuleGroup`, `AlertingRule`, `RecordingRule`, `Ruler`, `Evaluator`, `SaveGroup`, `RemoveGroup`, `Enable`, `Disable`, `Preview`, `ListGroups`, `GetRuleVersion` and `GetGroup` are re-exported, with the shapes and events.
- **Your own database** — two tables you declare and list in the `Postgres.Schema`, which creates and migrates them.
- **Any number of replicas** — groups are leased under fenced tokens; row locks: rows read for change are locked `FOR UPDATE` and leasing skips rows another replica holds.

## Kinds

| Kind | Capability | Purpose |
| --- | --- | --- |
| `AlertRulesPostgres.GroupTable` | Provider | A `Postgres.Table` holding rule groups, their leases and saved versions: `table`. Every column and index is internal. |
| `AlertRulesPostgres.StateTable` | Provider | A `Postgres.Table` holding each series' pending and firing state: `table`. |
| `AlertRulesPostgres.Store` | Provider | The store: `connection`, `schema`, `groups` and `state`. |

See [docs/postgres.md](docs/postgres.md) and [`alert-rules-sql`'s documentation](https://hub.telo.run/module/oci/ghcr.io/telorun/alert-rules-sql/).
