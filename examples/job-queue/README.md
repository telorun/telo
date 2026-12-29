# I want to run background jobs and watch them succeed, retry, fail and recover

`job-queue` is a control room for a durable job queue. You post jobs, and a worker runs them one at a time: each waits the time you ask, fails as many times as you ask, is retried with backoff, and ends up done or failed. The jobs live in a SQLite file in the app's state directory.

## What you'll see

A page with an "Add a job" form: a job type chosen from a list (report, export, email), how many seconds the job takes, and how many times it should fail first. Under it a strip of counts (queued, running, done, failed) and a list of jobs with each one's status, attempts and last error. A queued job has a Cancel action and a failed job a Requeue action. The page re-reads the queue every 5 seconds. `/docs` is the API reference.

## Run it

```sh
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/job-queue/telo.yaml
```

Nothing else is needed. The queue is a SQLite file in the app's durable directory (under `.telo/state` in the workspace). `PORT` changes the port.

## Try this

1. Add a job that takes a few seconds and watch it run, then finish in one attempt. [Test](tests/runs-a-job.yaml)
2. Add a job that fails twice. It is retried after 1s and 2s and completes on its third attempt, with the last error still shown. [Test](tests/retries-a-failing-job.yaml)
3. Add a job that fails ten times. The policy allows four attempts, so it lands in failed with its last error. Press Requeue and it goes back to the queue with its attempts reset. [Test](tests/requeues-a-failed-job.yaml)
4. Add a slow job, then another behind it, and press Cancel on the second while it is queued. The first still finishes. [Test](tests/cancels-a-queued-job.yaml)
5. Add a slow job and a second one behind it, stop the app, start it again. The second job is still queued and runs. [Test](tests/survives-a-restart.yaml)

The restart test starts the application twice over the same durable directory, which is what a restart is.

## How it works

The form posts to `/api/jobs`. A route runs a sequence that enqueues the message `{ jobType, seconds, failFirst }` on a `QueueSqlite.Queue` under an id made of the job type and a random suffix. The queue is one named queue in a table the application declares and lists in its `SQLite.Schema`, which creates it. Its identity is its `name`, not the resource name.

A `QueueSqlite.Worker` claims one message at a time and runs a sequence: it waits `seconds`, then throws while `delivery.attempt` is no greater than `failFirst`. The worker's `retry` policy decides what a failure means: three re-attempts after the first try, waiting 1s, 2s and 4s. The wait is stored as the message's visibility time, not slept, so any worker may run the retry. A job that fails the last allowed attempt is marked dead, which the page calls failed. Delivery is at least once, so a handler with effects outside the queue should record `delivery.messageId`.

The page reads one route, `GET /api/jobs`. It combines `QueueSqlite.Stats` (queued, running and failed counts) with a `QueueSqlite.List` of each state. Cancel and Requeue post the job id to `QueueSqlite.Cancel` and `QueueSqlite.Requeue`. The page reads the store, not the process, so it stays right with any number of copies of the app. The done count and the list of finished jobs show at most the last 100.

When the app stops, the worker lets a running job finish for `shutdownGrace` (2s here), then hands it back without counting the attempt. A queued job is a row in the database, so it waits for the next start.

## Change it

- Run two workers: add a second `QueueSqlite.Worker` on the same queue, or raise `concurrency`, and add two slow jobs.
- Change the retry policy: `attempts`, `initialDelay`, `factor`, or a `retryAfter` rule that reads the failure.
- Move to PostgreSQL: import `queue-postgres` and `postgres` instead of the SQLite modules, and replace the connection, schema and table kinds with their PostgreSQL ones.
