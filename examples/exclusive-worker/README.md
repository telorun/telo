# I want periodic work to run on one copy of my app at a time

`exclusive-worker` runs a piece of periodic work that must never overlap, however many copies of the app are running. Every copy ticks on a schedule and asks for one shared lease. The copy that gets it does the run, and the others are told who holds it and skip. Nothing is elected and no coordinator is deployed.

## What you'll see

A control room on `/`. A strip shows this copy's name, the current lease holder, the number of runs so far and the number of overlapping runs, which is always 0. A "Run now on this copy" button makes the same attempt the schedule makes, and answers whether it got the lease or who holds it. Under the strip are the runs per copy and a log of the last runs: who did each, when it started and finished, and whether it is done, working or abandoned. The page re-reads the database every 5 seconds. `/docs` is the API reference.

## Run it

```sh
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/exclusive-worker/telo.yaml
```

Nothing else is needed. The database is a SQLite file in the app's durable directory (under `.telo/state` in the workspace). `PORT`, `INSTANCE_ID` (the copy's name, `a` by default), `TICK_EVERY`, `WORK_SECONDS` and `LEASE_SECONDS` change the defaults.

## Try this

1. Open the page and watch a run start and finish. The log names the copy that did it. [Test](tests/runs-on-a-schedule.yaml)
2. Start a second copy in another terminal, on another port, over the same database, and open its page:

   ```sh
   PORT=8052 INSTANCE_ID=b telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/exclusive-worker/telo.yaml
   ```

   Start it once the first copy is up. Both pages show the same holder, and the log never shows two runs at once. [Test](tests/only-one-copy-works.yaml)
3. Press "Run now" on the copy that is not working. It is refused, and the answer names the copy that holds the lease. [Test](tests/only-one-copy-works.yaml)
4. Stop the copy that is working (`kill -9` it for a crash). Within `LEASE_SECONDS` the other copy takes the lease over and does the next run; the stopped copy's unfinished run shows as abandoned. [Test](tests/another-copy-takes-over.yaml)

The tests start the copies with `App.Instance` over one durable directory, which is what two terminals are.

## How it works

`worker`, a `Schedule.Interval`, fires the `tick` sequence on every copy. `tick` calls a `Lease.Critical` wrapped around the run sequence, with a fixed key and the copy's `INSTANCE_ID` as the holder. The lease is a conditional write in a table of the shared database, made through a `KvStoreSql.Store`, so exactly one copy takes a free key and every other is told who holds it. Losing is a result, `acquired: false` with the holder, never an error.

The run sequence knows nothing about the lease. It inserts a row into `runs` naming its copy, waits as long as real work takes, and stamps the row finished. Those rows are the log. Because the lease is held exactly while the body runs, the holder shown on the page is the copy with a run in progress. A run that is still open after the lease time was left by a copy that died: the lease freed itself and the page calls the row abandoned.

The lease does not renew while the body runs, so its time-to-live (`LEASE_SECONDS`) has to be longer than the work. Where the store is shared decides how far exclusion reaches: this database excludes across processes on one machine, and the same manifest over PostgreSQL would exclude across machines.

The page reads one route, `GET /api/board`, which counts the rows of `runs` and lists the latest. It reads the store, not the process, so it is right with any number of copies. The button posts to `/api/tick`, which runs the same `tick` sequence.

## Change it

- Raise `WORK_SECONDS` above `LEASE_SECONDS` and watch two copies overlap, then see why the time-to-live has to cover the work.
- Start a third copy with `INSTANCE_ID=c` on another port.
- Change `TICK_EVERY` to make a lost lease more or less frequent.
- Replace `KvStoreSql.Store` with `kv-store-memory` and see the copies stop excluding each other, because that store reaches one process only.
