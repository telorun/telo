# The SQL dashboard store

`DashboardSql.Store` implements the `Dashboards.Store` contract (see the `dashboard` module's [store contract](https://hub.telo.run/module/oci/ghcr.io/telorun/dashboard/)) over two tables of the application's own database. It issues no DDL: each table is a resource declared with the engine module's table kind and listed in the engine `Schema`, which must be a target so that it creates them.

## Tables

| Slot | Holds |
| --- | --- |
| `dashboards` | one row per name: the current version's number, digest, title and tags, the owner, and who created and last saved it and when |
| `versions` | one row per version: the document as it was saved, its digest, who saved it and when |

Every column is internal to the store. Instants are milliseconds since the Unix epoch, handed to the store by the catalog; the title, tags and actors are JSON text. A name is unique in its table, so catalogs that must not share names keep their dashboards in tables of their own.

Removing a dashboard deletes its versions. Its row stays, emptied but for the name, the last number, and who removed it and when, since a dashboard created later under that name goes on counting.

## Transactions

A save or a removal is one transaction on `connection`: a savepoint where the caller has one open there, so the change commits or rolls back with the caller's.

The dashboard's row is read `FOR UPDATE` where the engine has row locks. An engine with a single writer takes its write lock before the first read. Either way the version compared is the version replaced, and two saves racing at one version end with one `saved` and one `conflict`. Two saves creating one name meet at the unique name.

## What is refused

| Written | By `telo check` | When the application starts |
| --- | --- | --- |
| a `schema` that runs on another connection than `connection` | `DASHBOARD_SCHEMA_CONNECTION_MISMATCH` | `ERR_DASHBOARD_SCHEMA_CONNECTION_MISMATCH` |
| a `dashboards` or `versions` table the schema's `tables` does not list | `DASHBOARD_TABLE_NOT_IN_SCHEMA` | an error naming the schema and the table |

The two codes of `telo check` name rules: the diagnostic is `RESOURCE_RULE_VIOLATED`, with the rule in its `data.rule`.

Connections are compared as declarations. Two connections that share a name in two modules are two connections, and one a library was handed as an input is the application's own, whatever the library calls it. Where a library is handed its connection, schema or tables, `telo check` reports `RESOURCE_RULE_SKIPPED` inside it, and the connection is compared when the application starts.

A second connection to the same database needs a `Schema` of its own on that connection, listing the same tables. Only one of the two has to be a target.

A schema of an engine module too old to say which connection it runs on, or whether it locks rows, is refused when the store is created, naming the schema and its kind.
