# Dashboard storage — PostgreSQL

Dashboards users build, kept in the PostgreSQL database beside the application's own data: every version with who saved it and when, the owner and the tags. This is the PostgreSQL engine of [`dashboard-sql`](https://hub.telo.run/module/oci/ghcr.io/telorun/dashboard-sql/), which owns the implementation; one import of this module also gives the dashboards, the catalog and its operations of [`dashboard`](https://hub.telo.run/module/oci/ghcr.io/telorun/dashboard/).

## Why use this

- **One import** — `Catalog`, `Dashboard`, the panels and controls, and `SaveDashboard`, `GetDashboard`, `ListDashboards`, `ListVersions`, `RestoreVersion` and `RemoveDashboard` are written under this module's alias.
- **Your own database** — two tables you declare and list in the `Postgres.Schema`, which creates and migrates them.
- **Every version kept** — two people saving at once never overwrite each other, and a number is never used twice for one name.

## Kinds

| Kind | Role | Purpose |
| --- | --- | --- |
| `DashboardPostgres.DashboardTable` | Provider | A `Postgres.Table` holding a row per dashboard: `table`, `dashboards` unless given. |
| `DashboardPostgres.VersionTable` | Provider | A `Postgres.Table` holding a row per version with its document: `table`, `dashboard_versions` unless given. |
| `DashboardPostgres.Store` | Provider | The store: `connection`, `schema`, `dashboards` and `versions`. |

See [docs/postgres.md](docs/postgres.md), [`dashboard-sql`'s documentation](https://hub.telo.run/module/oci/ghcr.io/telorun/dashboard-sql/) and [saving dashboards](https://hub.telo.run/module/oci/ghcr.io/telorun/dashboard/).
