# The subscription

`Broadcast.Subscription` is a `Telo.Service`: live, and holding nothing once it
stops. Like every service it starts only when `targets:` (or a scope's `targets:`)
names it, and it holds a kernel hold while subscribed.

```yaml
kind: Broadcast.Subscription
metadata: { name: dropOnChange }
channel: !ref cacheEvents
topics: [tenants.*.cache]
invoke: !ref dropCacheEntry
inputs: { key: !cel "message.key" }
concurrency: 1
buffer: 256
onGap:
  invoke: !ref reloadAll
onError:
  invoke: !ref noteFailure
  inputs: { code: !cel "error.code" }
```

## The handler

`invoke` is any operation or task, run for each message whose topic matches, with its
`inputs:` evaluated over `topic` (null when none was sent) and `message` (the
channel's `messageType`). Without `inputs:` the handler is invoked with `{}`. The
map is held to the handler's `inputType` by `telo check`, so a handler requiring
`key` with no `inputs:`, or `inputs: { key: !cel "message.kye" }`, is refused
before the app runs; a handler receives exactly the mapped object. At most `concurrency` messages are
handled at once (default 1, so in order); up to `buffer` more wait (default 256).
A message finding the buffer full drops the whole backlog and itself, and raises
a gap; messages after it are handled normally.

## Failures

Nothing stops a subscription:

- A handler that fails, or a received message that is not of the channel's
  `messageType` (`ERR_BROADCAST_MESSAGE_INVALID`, from a publisher on another
  version), writes its delivery's record at `error` with the failure.
- `onError`, when written, then runs with `inputs` evaluated over `error`
  (`{ code, message, data? }`), `topic` (null when none or unreadable) and
  `message` (null when it could not be read as one of the channel). A failure of
  the hook is logged as a record of its own. A failed message is not retried:
  there is nothing to retry for an at-most-once hint.
- A gap — the buffer overflowed, or the backend's connection dropped — runs
  `onGap` when written, with `inputs` evaluated over `reason`; without it the gap
  is logged at warning level. A consumer that must stay correct re-reads its
  source of truth there.

## One record per delivery and gap

Each delivery, each unreadable payload and each gap handled by `onGap` is one unit
of work. It writes one record when it ends, `error` when it failed and `debug`
otherwise:

| Unit | Span name | `event_name` | Attributes |
| --- | --- | --- | --- |
| A delivery | `<subscription> deliver` | `broadcast.delivery` | `telo.broadcast.topic` |
| A payload that is no message of the channel | `<subscription> receive` | `broadcast.delivery` | `telo.broadcast.topic` when readable |
| A gap with an `onGap` hook | `<subscription> gap` | `broadcast.gap` | `telo.broadcast.gap` |

Beside those, the record carries `telo.unit.id`, `telo.unit.outcome`,
`telo.unit.duration`, `error.type` on a `rejected` or `failed` unit, the failure
as `err`, and what the handler added with `Log.setUnitAttributes`; every line
logged during the delivery carries the same `telo.unit.id`.

A delivery settles before its `onError` runs, so a hook that hangs never hides
the failure. `onError` runs on the delivery's context under a `<subscription>
error` span beneath the delivery's; its lines carry the delivery's
`telo.unit.id`, and `Log.setUnitAttributes` there does nothing, since the record
is written: put such fields on a `Log.emit` in the hook.

When the subscription stops, the channel stops delivering, queued messages are
dropped and handlers still running are cancelled.

Each delivery and each handled gap dispatches under a context of its own,
cancelled when the subscription stops and released when its handler, and its
`onError`, returned. So a handler whose `with:`-scoped resource answers a stream the
subscription does not read has its scope torn down at its return, once per message,
rather than holding it until the subscription stops.
