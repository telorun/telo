# Store contract

This page is normative for a **storage backend**: a kind extending `AlertRules.Store`. Its instance is written against the TypeScript interfaces the module ships through its `exports.code` specifier:

```ts
import { isAlertRulesStore, type AlertRulesStore, type AlertRulesTransaction } from "@telorun/alert-rules";
```

Importing them is optional: the ruler recognises a store by its methods alone (`isAlertRulesStore`).

## The division of labour

**A store stores.** When a group is due, which instant it is evaluated at, what a series' state becomes, what is posted and when, and every error code are decided by the evaluator, once, for every backend. A store method answers data or an outcome, never an error code; a failure of the storage itself is thrown, and the evaluator logs it and tries again at its next pass.

**A store reads no clock.** Every instant it is handed is the caller's, in milliseconds since the Unix epoch, read from the kernel's clock. A store comparing against its own clock would break a shifted clock (`TELO_HOST_CLOCK_START`) and disagree across replicas.

**A store keeps what it is handed whole.** Groups, rule records and series states are written and read back as the values the evaluator gave; a backend may spread them over columns or keep a document, but answers them unchanged.

## The store

- `transaction(zone, body, ctx?)` — runs `body` in one transaction and answers what it returns.
  - A throw from `body` rolls back every write it made through the transaction.
  - `zone` is the zone a caller opened around a change, absent outside one. A store whose writes ride a database connection **binds the transaction to that zone**, so a handler announced from inside `body` through the zone's context runs its own statements in the same transaction; such a store kind declares `x-telo-zone-enlists: /connection` on its connection reference, so the zone is keyed on the connection too. A kind of this module that announces a change keys the zone it provides on the store it names.
  - A call made while a zone this store bound is ambient in `ctx` (find it with `ctx.zonesFor(this, ctx)`) joins that transaction instead of opening a new one.
  - Rows read with `lock: true` are held until the transaction ends: another transaction reading them locked waits. That is what makes a lease's fenced commit happen once across replicas.

A SQL backend opens the transaction on its connection and binds it in one step (`connection.runInTransaction(bind => { bind(zone); … })`), reads `lock: true` rows `FOR UPDATE` (or under the database's equivalent serialization), and passes over rows another transaction holds when leasing (`SKIP LOCKED`). [`alert-rules-sql`](https://hub.telo.run/module/oci/ghcr.io/telorun/alert-rules-sql/) is that backend for SQLite and PostgreSQL.

## The transaction

- `groups({ ids?, names?, lock? })` — the groups matching every given criterion; none given answers every group.
- `putGroups(groups)` — writes each group whole, replacing the row of the same `id`.
- `insertGroups(groups)` — writes each group whole only when no row of its `id` exists; an existing row is left untouched, without error. A row read absent under `lock: true` holds no lock, so a write of one is this, never `putGroups`.
- `deleteGroups(ids)` — deletes the groups, their versions and their series.
- `leaseGroups({ owner, now, leaseMs, limit, declaredNames })` — leases up to `limit` eligible groups due at `now` (`dueAt <= now`, and no lease or one with `expiresAt <= now`), earliest `dueAt` first, then by `id`. **A store leases every saved row, plus a declared row only when its `name` is in `declaredNames`** — the names of the groups the caller's ruler declares, so an evaluator never leases a group it cannot evaluate. The list may be long: a backend must not be limited by its length. Each leased row's `lease` becomes `{ owner, token, expiresAt: now + leaseMs }`, `token` being the previous token plus one (1 for a row never leased), and the rows are answered as leased. A row another transaction holds locked is passed over.
- `nextDueAt({ declaredNames })` — the earliest instant any group eligible as `leaseGroups` judges it becomes due or its lease expires (the later of the two for a leased row), or `undefined` with none.
- `groupVersions({ group, versions? })` / `putGroupVersions(versions)` — the versions of a saved group, ascending, optionally of the numbers given; a version is written once and never changed.
- `series({ group, rules? })` — the series states of a group, optionally of some of its rules only.
- `putSeries(series)` — writes each series state whole, replacing the one with the same `group`, `rule` and `fingerprint`.
- `deleteSeries(keys)` — deletes the series states named by `{ group, rule, fingerprint }`.

## What is stored

- **A group** — `id` (`rgp_…`: a declared group's derived from its name, a saved group's minted when it is first saved, so a group removed and saved again is a new one), `name` (unique on the store), `declaration` (`{ holds: [{ digest, generation, expiresAt }] }` for a group declared in a manifest — the holds below — and `null` for a saved one), `version` (a saved group's number from 1, `null` for a declared one), `digest` (of what the group says, not of whether a rule is enabled; for a declared group, the newest live declaration's), `definition` (a saved group's definition, `null` for a declared one), `intervalMs`, `dueAt`, `lease` (`{ owner, token, expiresAt }` or `null`), `lastEvaluation` (`{ at, durationMs }` or `null`), `rules` (one record per rule, in order) and `createdAt` / `updatedAt`.
  **`declaration` is `null` exactly when `version` is not**: a store may tell a saved row from a declared one by either.
- **A rule record** — `name`, `id` (`rul_…`: a declared rule's derived from its group and name, a saved rule's minted when its name first appears in the group and kept while the name stays), `enabled`, `health` (`unknown` | `ok` | `error`), `lastError`, `lastEvaluatedAt` and `durationMs`.
- **A version** — `group`, `version`, `digest`, `definition`, `savedAt` and `actor` (`{ kind: user | system, id }`).
- **A definition** — `{ name, interval, queryOffset, limit, rules }`, every default filled and every duration as CEL duration text (`"0.1s"`); each rule `{ type: alerting, name, source, inputs, condition?, for, keepFiringFor, labels, annotations, onNoData, onError }` or `{ type: recording, name, source, inputs, record }`, `source` and `record` naming keys of the ruler's `sources` and `recordTargets`. A store keeps it as JSON and never reads inside it.
- **A series state** — `group`, `rule`, `fingerprint` (the key), `labels`, `annotations`, `value` (a number, or `NaN`, `+Inf`, `-Inf`), `state` (`pending` | `firing`), `activeAt`, `firedAt`, `lastActiveAt`, `lastSentAt`, and the `version` and `digest` it was last evaluated under.

## Declared rows and their holds

A declared group's row is written by evaluators, never by an operation, and is held for the rulers declaring it — one hold per declaration, a declaration being what one manifest says of the group, identified by its digest. A hold is `{ digest, generation, expiresAt }`:

- The first sync of a digest on the row adds its hold with `generation` one more than the highest on the row, so a later declaration has a higher generation.
- Every running evaluator of that declaration renews its hold to 2 minutes ahead whenever less than half of that remains.
- The **newest live declaration** is the unexpired hold with the highest `generation`. The row's `digest`, `intervalMs` and rule records follow it.

A stored row is **live** unless it is declared, the reading ruler does not declare it, and every hold has expired. A row that is not live reads as absent to every operation on every replica, and only such a row is ever deleted — by the next evaluator to sync, whichever ruler it runs over. So a declared group removed from every manifest disappears within the hold after the last evaluator declaring it stops, while one another replica still declares is never deleted under it. Two declarations of one group — a deployment rolling from one manifest to the next — do not fight over the row: the newer holds it until its hold lapses, and the older then takes it back.

## How the evaluator uses it

At its start and every 5 seconds after, apart from its passes and whatever they are evaluating, an evaluator syncs its ruler's declared groups:

1. Reads every group, then — only when something is to change — in one transaction reads the changing rows locked by `names` and judges them again. For each group its ruler declares it writes the row only when:
   - there is no row (written from its declaration, with its hold, by `insertGroups`: a row another replica created since is left as it is, and the next sync judges it);
   - its declaration holds none on the row (its hold is added);
   - its hold has less than half its time left (renewed);
   - its hold is the newest live one and the row's `digest` is not its own: the row adopts its declaration — `digest`, `intervalMs` and the rule records (a record kept by rule name, a new name's record fresh), `dueAt` reset only if the interval changed.

   Every write drops the expired holds and keeps the row's lease and evaluation state; nothing else writes. The same transaction deletes every declared row that is not live, with its series.
2. After that transaction, posts the deleted rows' firing alerts resolved.
3. Logs one line naming the groups that gained or lost another live declaration since its last sync.

Each pass:

1. Reads every group, to release what it prepared for a saved version no longer stored.
2. In one transaction, leases due groups with a fresh owner id per evaluator instance and `declaredNames` the names its ruler declares; when it leases fewer than it may, asks `nextDueAt` with the same names.
3. Evaluates each leased group, reads its series and posts alerts, outside any transaction. A saved group is prepared from its `definition` once per version per evaluator. A declared group is evaluated by its ruler's own declaration — its rules and `queryOffset` — even while the row holds another declaration, at the row's `intervalMs`. A leased declared row its ruler does not declare comes only from a store breaking `leaseGroups`' eligibility: the evaluator logs it as that violation and commits nothing.
4. In one transaction per group, reads the row locked and — only if its lease is still the one taken (`owner` and `token` equal) — writes the series (stamped with the digest of the declaration it evaluated), sets `dueAt` to the evaluated instant plus the row's interval, clears the lease and records each rule's health in the record of that name the row holds; it never adds or removes a record. A lease taken over meanwhile discards the evaluation.

When it stops, after the pass in flight settles, an evaluator reads the rows it still holds leased and, in one transaction, reads them locked by `ids` and writes each with `lease: null`, so an evaluator started again over the store need not wait for the lease to lapse.

## How the operations use it

Every operation reaches the store through the ruler it names, and reads a name's group as the ruler sees it: a saved row; for a group the ruler declares, its own declaration — digest, interval and rules in order — with each rule's record taken by name from the stored row where one exists (unknown health where none does), whether or not a row is stored; else a live declared row as stored; else none. Each that changes a saved group runs as **one** `transaction` opened with the zone its announcing slot provides, so the domain-event handlers run inside it and a handler that throws rolls the change back:

- `SaveGroup` — `groups({ names: [name] })` before validating; then `groups({ names: [name], lock: true })`; over a declared row that is not live, `series({ group })` and `deleteGroups([id])`; then, unless a saved row's `digest` already equals the new one, `putGroups` with the next `version` and `putGroupVersions` with that version. The deleted row's firing alerts are posted resolved after the transaction.
- `RemoveGroup` — `groups({ names: [name], lock: true })`, `series({ group })`, `deleteGroups([id])`.
- `Enable` / `Disable` — `groups({ names: [name], lock: true })`, then `putGroups` with the rule records' `enabled` changed; `version` and `digest` stay.

`ListGroups` reads `groups({})` and each group's `series`; `GetRuleVersion` reads `groups({ names })` and `groupVersions({ group, versions: [n] })`; `Preview` reads `groups({ names })` and writes nothing. Two saves racing at one version are decided by the locked read: the second sees the first's version.
