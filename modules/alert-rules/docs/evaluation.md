# Evaluation

Rules are managed and evaluated by two resources:

- **`AlertRules.Ruler`** holds what every rule is read and posted through: the `store`, the `alertmanagers`, the `sources` and `recordTargets` a saved rule names by key, and `resendDelay`. It performs no work of its own and starts nothing: the runtime-group operations and previews call it, so an application that only saves, lists and previews groups declares a ruler and no evaluator.
- **`AlertRules.Evaluator`** takes a `ruler` and evaluates every group the ruler declares and every group saved on its store. It is a service: list it in `targets:` (or start it from a `Telo.Sequence`'s `targets:`). While it runs it keeps the application running, so an application whose only target is an evaluator stays up until it is stopped. Stopping it cancels the pass in flight, waits for that pass to settle, releases the leases it still holds — so an evaluator started again over the same store evaluates at once — and only then lets the application exit.

```yaml
kind: AlertRules.Ruler
metadata: { name: ruler }
store: !ref rules
alertmanagers: [{ kind: Alerting.PostAlerts, manager: !ref manager }]
---
kind: AlertRules.Evaluator
metadata: { name: evaluator }
ruler: !ref ruler
```

Any number of evaluators may run over one store, in one process or many; each group is evaluated by one of them at a time.

## When a group runs

A group is due at instants that are whole multiples of its `interval` (an interval of `1m` runs at `:00` of every minute, whenever the group was declared). An evaluator leases a due group, evaluates it at the latest such instant at or before now, and reads every source at that instant less `queryOffset`. If evaluation falls behind, instants are skipped rather than replayed.

Rules run in order, one at a time, so a recording rule's output is visible to the rules after it.

## The state of a series

The store keeps, for each alerting rule and label set, whether the alert is pending or firing, when it became active and when it fired. That state is what makes `for` and `keepFiringFor` hold across evaluations, replicas and restarts: an evaluator started again over the same store resumes every pending and firing alert where it was.

## Posting alerts

After each evaluation the evaluator posts to every `alertmanagers` entry of its ruler:

- every alert that started firing, with `startsAt` the instant it fired;
- every firing alert last posted `resendDelay` or more ago, with the same `startsAt`;
- every alert that stopped firing, with `endsAt` the instant it resolved.

A firing alert's `endsAt` is four times the larger of `resendDelay` and the group's `interval` ahead, so an alert manager resolves it on its own if evaluation stops. A manager that fails is told again at the next evaluation; the others are not affected.

## Replicas

Each group is claimed under a lease with a fencing token. An evaluation commits its state only while its lease is still the one it took, so an evaluator that outlived its lease cannot overwrite a newer one's work, and two evaluators never evaluate one group at the same instant.

## Declared groups

A group declared in the manifest belongs to it. Every operation reads it through the ruler whether or not an evaluator has run: `ListGroups` lists it with the ids it keeps once evaluated, and every change to it is refused (see [runtime groups](runtime-groups.md)). Evaluators write it to the store, identified by its name and versioned by a digest of what it says, syncing at their start and every 5 seconds after, so a changed declaration takes effect once an evaluator running it starts, and an unchanged one keeps its state.

Each evaluator also holds the stored group for its declaration: the hold lasts 2 minutes and is renewed whenever less than half remains, independently of the evaluations in flight. A declared group removed from every manifest is deleted, and each of its firing alerts posted resolved, by any running evaluator once every hold has expired — within 2 minutes after the last evaluator declaring it stops, plus the next sync of a running evaluator. Until then it keeps its state, so an application that stops declaring it while another replica still does takes nothing from that replica.

An evaluator evaluates only the groups it can: every saved group, and a declared group only when its own ruler declares it. A group declared in another application on the same store is never leased by an evaluator that does not declare it, so it is never marked failed there.

A group declared differently by two running replicas — a deployment rolling from one manifest to the next — keeps its state too. Each declaration holds the group separately, and the stored group follows the newest one: its digest, interval and rules are the declaration whose first evaluator started last, until that declaration's hold lapses, when the older one takes the group back. Whichever replica claims it evaluates it by its own declaration (its rules and query offset) at the stored interval, recording health only for the rules the stored group lists. Its stored declaration is rewritten only to add or renew a hold (about once a minute per declaration) or to follow the newest declaration, and each evaluator logs a line when a group of its starts or stops being declared differently elsewhere.

A group saved at run time is kept on the store as it was saved.
