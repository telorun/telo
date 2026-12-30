# The session engine

`SessionEngine`, exported by `@telorun/playwright`, is a `Playwright.Host` over any
browser: it queues each session's calls, bounds and ends sessions, and journals and
[replays](replay.md) them. A host module supplies a **driver**, which knows a browser and
nothing else.

## Using it

```ts
import { SessionEngine } from "@telorun/playwright";
import { isVersionedJournal } from "@telorun/record-stream";

init(ctx) {
  return ctx.effect("browser sessions", async () => {
    this.engine = new SessionEngine(ctx, {
      host: { kind: "Acme.Host", name: this.resource.metadata.name },
      driver: new AcmeDriver(),
      journal: ctx.resolveRef(this.resource.journal, isVersionedJournal, () => "'journal'", "RecordStream.Journal"),
      encryptionKey,
    });
    return { result: undefined, inverse: () => this.engine.stop() };
  });
}
```

The host forwards `abi`, `open`, `close` and `perform` to the engine. `stop()` admits
nothing more, cuts off calls and replays, closes every browser context, records a last
step that had succeeded and releases the journaled sessions; it does not close the browser itself, which is the driver's owner's
to do afterwards.

| Setting | Meaning | Default |
|---|---|---|
| `host` | `kind` and `name` of the host resource; `name` is recorded with each session | |
| `driver` | the browser | |
| `journal` | a `RecordStream.Journal`; sessions are kept in memory without one | |
| `encryptionKey` | 32 bytes, required with `journal` (`ERR_PLAYWRIGHT_ENCRYPTION_KEY_MISSING`) | |
| `idleTimeoutMs` | how long an unused session is kept | 30 minutes |
| `absoluteLifetimeMs` | how long any session is kept | 24 hours |
| `maxSessions` | sessions held at once | 16 |
| `maxQueued` | calls waiting on one session, the one a replay runs for included; at least 1 | 8 |
| `maxSteps` | recorded steps of one session | 1000 |
| `maxUploadBytes` | bytes of all files a session's recorded steps carry | 10485760 |
| `timeoutMs` | how long one operation may take when it names no `timeout` | 30 seconds |

The engine reads the time, arms its timers, logs, traces and measures through the
resource context it is given. It runs the journal's expiry pass from its first call, detached from that call, so what the pass logs belongs to no request or message.

Sessions with no journal, or opened with `replay: false`, are known to one process
only: whether their id was opened with other options, or has ended, is judged there, and
an ended id is remembered for the idle timeout.

## The driver

A `BrowserDriver` has an `engine` name, recorded with each session so that another
browser never replays it, and `openContext(options, signal)`, which starts the browser
when needed and answers a `BrowserContext` holding one blank selected tab, `t1`.

The engine makes one call at a time on a context:

- **`resolve(operation, inputs, call)`** judges a call without acting and answers its
  inputs ready to be performed on this page or a replayed one: `tab` filled in, every
  snapshot reference replaced by a locator that finds the same element after a reload.
  Unknown tabs, stale references, refused origins and a dialog that blocks the page are
  raised here, before anything is recorded.
- **`perform(operation, inputs, call)`** does it, with inputs `resolve` answered now or
  in an earlier browser.
- **`tabs()`** lists the tabs in id order. Exactly one is selected, however a tab ended:
  when the selected one goes, the next, else the one before, else a new blank tab with
  the next ordinal.
- **`onLost(listener)`** calls the listener once when the context is gone and `close()`
  was not called: a crash, a killed process.
- **`close()`** closes the context; a call in progress is then rejected.

`call.timeoutMs` bounds a call, and is the driver's to enforce. When `call.signal`
aborts, the driver settles without waiting for the browser.

The engine turns URLs to text and integers to numbers before a call, takes `timeout`
out, refuses addresses longer than 8192 characters, holds answers to `maxBytes` and
turns the `value` of `evaluate` and `run-code` into JSON. The driver keeps the last 1000
console messages and requests of each tab and pages them, binding a cursor to its tab,
its filters and its context; it cuts their texts and addresses at 8192 characters.

Everything a driver raises is a `BrowserFailure`:

| `detail` | Becomes |
|---|---|
| `{ type: operation, reason, tab }` | `ERR_PLAYWRIGHT_OPERATION_FAILED` |
| `{ type: snapshotRefStale, target }` | `ERR_PLAYWRIGHT_SNAPSHOT_REF_STALE` |
| `{ type: originRefused, origin }` | `ERR_PLAYWRIGHT_ORIGIN_REFUSED` |
| `{ type: egressDenied, url }` | `ERR_PLAYWRIGHT_EGRESS_DENIED`, any userinfo in `url` replaced; raised only for the page itself |
| `{ type: browserUnavailable }` | `ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE`; during a replay, not a divergence |

The first line of its message is what callers and the journal see as `cause`, so it
quotes no typed text, file content or header. Any other error is reported as reason
`other`, with that error as its cause.
