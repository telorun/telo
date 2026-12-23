# The Playwright.Host contract

Normative. A host is an instance an operation references through its `host:` slot. It is
recognised by its methods, never by its class, so it may live in any module. The
interface ships as `PlaywrightHost` under the code specifier `@telorun/playwright`.

A host that runs browsers itself is written over [the session engine](session-engine.md),
which implements this contract. One that forwards to browsers elsewhere implements the
methods directly.

## Generation

`abi()` answers `playwright_host-1` (`PLAYWRIGHT_HOST_ABI`), the generation of this
document the host implements. Every operation asks it first; a host answering another
one, or having no `abi()`, is refused with `ERR_PLAYWRIGHT_HOST_ABI_UNSUPPORTED`. Code
holding a `Playwright.Host` slot of its own resolves it with `resolvePlaywrightHost`,
which does the same.

## Methods

Each takes the invocation context last. When its cancellation is asked for, `open` and
`perform` stop waiting and reject with the cancellation; a `close` that was begun is
finished, so that no session is left half closed.

- **`open({ session, options }, ctx)`** opens a session and answers `{ tabs }`, one blank
  selected tab, `t1`. The caller mints `session` with `mintSessionId()` and passes the
  same id on every retry. `options` is what the author wrote of
  `Playwright.SessionOptions`. An id open with the same options, judged after defaults
  and with header names in lower case, answers that session as it is; other options, or
  an id that has ended, are `ERR_PLAYWRIGHT_SESSION_CONFLICT`. An open whose caller goes
  away, or that fails with a code not saying that nothing was opened, may still have
  opened the session: the caller closes the id ([failures.md](failures.md)).
- **`close({ session }, ctx)`** ends the session and answers nothing. An id naming no
  session is `ERR_PLAYWRIGHT_SESSION_NOT_FOUND`.
- **`perform({ session, operation, inputs, replay }, ctx)`** runs one operation and
  answers its output. `inputs` holds everything the kind takes but `session` and
  `replay`; `replay` is true when absent and means nothing to an operation that is not
  journaled.

A host applies its own `timeout` where `inputs` has none, and refuses an answer larger
than `maxBytes` (10485760 when absent).

## Operations

`operations.json`, exported as `OPERATIONS`, lists every operation of an open session as
`{ operation, kind, journaled }`. `operation` is the kind's name in kebab-case, used by
`perform`, by a host's own wire and in error data. A `journaled` operation changes the
page: a journaling host records it before it acts, and a host that forwards it sends it
exactly once. `OperationContracts` types the inputs and the answer of each.

Values in `inputs` are what the kinds' contracts hold: a URL may be a `Telo.Url` or text,
an integer a bigint or a number, and `timeout` a duration. In answers, addresses are
text (the kinds build the `Telo.Url`), content is a `Uint8Array`, `duration` a duration,
and every member is present, null where the contract allows it.

## Failures

A host raises the codes of [failures.md](failures.md) with exactly the `data` given
there, through the constructors `@telorun/playwright` exports (`operationFailed`,
`sessionNotFound`, …). Three rules hold for all of them:

- A code listed as "nothing ran" is raised only when that is certain. A call that may
  have reached the browser is `ERR_PLAYWRIGHT_OUTCOME_UNKNOWN`.
- `cause` is one line that quotes no typed text, no file content and no header. Of a script
  it is what the script threw, which a host cannot vouch for: a log or a span gives the
  `reason`, never the `cause`.
- No message, log, span or address holds a session id; it is in `data` alone. Name the
  session by `sessionDigest(session)` there, the lowercase hexadecimal SHA-256 of the id.
