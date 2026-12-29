# Dashboards on PostgreSQL

```yaml
imports: { DashboardPostgres: oci://ghcr.io/telorun/dashboard-postgres@<version>, Postgres: oci://ghcr.io/telorun/postgres@<version> }
targets: [!ref appSchema]
---
kind: Postgres.Connection
metadata: { name: db }
access: !ref databaseAccess
---
kind: DashboardPostgres.DashboardTable
metadata: { name: dashboardsTable }
---
kind: DashboardPostgres.VersionTable
metadata: { name: versionsTable }
---
kind: Postgres.Schema
metadata: { name: appSchema }
connection: !ref db
tables: [!ref dashboardsTable, !ref versionsTable]
---
kind: DashboardPostgres.Catalog
metadata: { name: catalog }
datasets: { sales: !ref sales }
store: { kind: DashboardPostgres.Store, connection: !ref db, schema: !ref appSchema, dashboards: !ref dashboardsTable, versions: !ref versionsTable }
```

The two tables stand in the schema beside the application's own. An application with two catalogs that must not share names gives the second pair of tables its own `table` names.

Any number of replicas save at once: a save locks the row of its dashboard alone. The name column has the `C` collation, so names are listed in code-point order whatever the database's own.
