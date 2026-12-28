# I want to ship a new release without writing a database migration

`schema-evolution` is the second release of an app and what the database does about it. A renamed column, a removed column and a new enum are all applied from the declaration alone, with no migration written for any of them.

## What you'll see

Two runs against one SQLite file. Release 1 (`v1.yaml`) creates an `accounts` table and seeds two rows. Release 2 (`telo.yaml`) prints its schema's observed state: the rows with the renamed column, and what it tombstoned, revived or reclaimed.

## Run it

```sh
# release 1, seeds two rows
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/schema-evolution/v1.yaml
# release 2: renames, tombstones
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/schema-evolution/telo.yaml
# again: nothing left to do
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/schema-evolution/telo.yaml
```

Nothing else is needed. The database is `schema-evolution.db` in the working directory; delete it to start over.

## Try this

1. Run release 1 and see the two seeded accounts. [Test](tests/upgrades-release-one-in-place.yaml)
2. Run release 2 against the same file. `email` became `contactEmail` and both rows kept their values: the column was added and the values copied, not renamed in place. [Test](tests/upgrades-release-one-in-place.yaml)
3. Look for `signup_notes`: it is gone from the declaration but still in the table with its data, because dropping a column loses data. [Test](tests/upgrades-release-one-in-place.yaml)
4. Run release 2 a second time. It applies cleanly to the database it just produced and changes nothing. [Test](tests/upgrades-release-one-in-place.yaml)

## How it works

`SQLite.Schema` takes the tables and enums the app declares and keeps a ledger of what it declared last time. That ledger is what tells a removal apart from an object the schema never owned; nothing is discovered by diffing the database.

- **A rename is expand-contract.** `contactEmail: { renamedFrom: email }` adds the new column, copies the values and keeps the old column as a tombstone, so release 1 keeps working while both are deployed. A native `RENAME` would break it mid-rollout.
- **A removal is recorded, not applied.** `signup_notes` disappears from the declaration, and the schema marks it removed and leaves it in place. `reclaim:` says when it is dropped: enough releases (`afterVersions`) and enough time (`afterDuration`) have passed. The version it counts is `module.version`, the app's own `metadata.version`.
- **An enum is a constraint.** `plan` takes a declared enum. SQLite has no named types, so the values become a `CHECK` on the column; the same declaration on PostgreSQL creates a real type. The manifest states the constraint, not the DDL.

Every boot prints the schema's observed state, which `report` reads from the resource's `status` once it has run.

## Change it

- Watch a tombstone age out: bump this manifest's `metadata.version` to 3.0.0 and run it, then to 4.0.0 and run it again. On the second run the removals have outlived `afterVersions: 2` and are printed under `reclaimed`.
- Set `reclaim.afterDuration` to `30d`, as a deployment would, so a rollback stays possible. `0ms` disables the time backstop and `telo check` warns about it.
- Run the same declaration on PostgreSQL by changing the connection and schema imports.
