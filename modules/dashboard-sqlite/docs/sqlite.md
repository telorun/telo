# Dashboards on SQLite

```yaml
imports: { DashboardSqlite: oci://ghcr.io/telorun/dashboard-sqlite@<version>, SQLite: oci://ghcr.io/telorun/sqlite@<version> }
targets: [!ref appSchema]
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.databaseFile"
---
kind: DashboardSqlite.DashboardTable
metadata: { name: dashboardsTable }
---
kind: DashboardSqlite.VersionTable
metadata: { name: versionsTable }
---
kind: SQLite.Schema
metadata: { name: appSchema }
connection: !ref db
tables: [!ref dashboardsTable, !ref versionsTable]
---
kind: DashboardSqlite.Catalog
metadata: { name: catalog }
datasets: { sales: !ref sales }
store: { kind: DashboardSqlite.Store, connection: !ref db, schema: !ref appSchema, dashboards: !ref dashboardsTable, versions: !ref versionsTable }
```

The two tables stand in the schema beside the application's own. An application with two catalogs that must not share names gives the second pair of tables its own `table` names.

SQLite has one writer at a time, so a save takes the write lock before it reads what it replaces, and a second save waits for it. Names are listed in code-point order, which is how SQLite compares text.
