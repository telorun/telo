# I want to be emailed when my application's queue backs up

`monitoring` is an application that monitors itself. It reports the depth of a job queue as a metric, keeps the metric in SQLite, evaluates an alert rule over it and emails the on-call address when the rule fires, all on the `Monitoring` blueprint.

## What you'll see

The console opens at `/alerts`, with a dashboard of the application, the metrics explorer and the rule editor beside it. Within about half a minute the queue is above the rule's threshold (25), the `QueueBacklog` alert fires and an email appears at <http://127.0.0.1:8081/messages>. That address is a stand-in mail server the example starts itself: it keeps messages in memory and sends nothing anywhere.

## Run it

```sh
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/monitoring/telo.yaml
```

Nothing else is needed. `PORT` changes the console's port (`8080`), `MAILBOX_PORT` the stand-in mailbox's (`8081`), and `DB_FILE` the database file (`monitoring.db` in the working directory).

## Try this

1. Wait for the email. `curl localhost:8081/messages` lists one message to `oncall@example.com` with the subject `[firing] QueueBacklog`. [Test](tests/alert-reaches-the-mailbox.yaml)
2. Open `/alerts` and `/rules`. The alert reads `Queue orders holds 40 messages`, and the `queue` group is shown read-only because the application declares it. [Test](tests/alert-reaches-the-mailbox.yaml)
3. Open `/dashboard`. Without a line written for it, it shows the calls the application made in the last 60 minutes, the share that failed (`0%` while none has), how long they took, the busiest resources and the process's memory. [Test](tests/dashboard-starts-at-the-last-hour.yaml)

## How it works

The metric is `example.queue.depth`, an observable gauge whose value is the `QUEUE_DEPTH` variable (`40`). The Application's `metrics.sinks` lists a store sink that writes the gauge to the blueprint's metrics store every `RECORD_EVERY` (`5s`).

The rule is `QueueBacklog`, declared with `AlertRules.RuleGroup` on the blueprint's rule store, and watches a figure: the `queues` dataset defines `depth` once, over the gauge, and `SemanticLayer.Evaluate` reads it per queue, as a chart would. It is evaluated every `EVALUATE_EVERY` (`15s`). A declared group is the application's, so the console shows it but cannot edit it. Before the first point is stored the figure has no data, and `onNoData: ok` keeps that from being an alert.

A firing alert goes to the blueprint's alert manager, which waits `GROUP_WAIT` (`10s`) for more alerts and then emails `RECIPIENT` (`oncall@example.com`) through the stand-in mail server.

`targets:` names the blueprint's `stack`, which creates its tables and starts its workers and console, then the stand-in mail server, then opens the console. The blueprint takes `ports.http` as its port, the one the public address need is declared on.

## Change it

- Mount the same dashboard in an application of your own, behind sign-in: [Test](tests/mounts-the-dashboard-in-another-app.yaml)
- Run with `QUEUE_DEPTH=3` and the alert resolves on the next evaluation.
- Lower `EVALUATE_EVERY` and `GROUP_WAIT` to see the email sooner.
- Add a second rule to the `queue` group, for example a critical one above 100, with its own `severity` label.
