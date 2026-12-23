# Replaying a session

Normative for every host that journals its sessions. How a host is given a journal is
the host's own configuration.

With a journal, a browser session survives the end of its browser: a crash, a restart
of the host, a deployment. The host records every step that changes the page, and at
the next call opens a new browser, performs the recorded steps again in order and then
runs the call. Nothing in the calling application changes.

**Replay really performs the steps again.** A form that was submitted is submitted
again, and a purchase is made again. Mark such a step `replay: false`: it is not
recorded, and a later step that depends on what it did may then diverge. Open the whole
session with `replay: false` when nothing in it may be repeated; it is lost with its
browser (`ERR_PLAYWRIGHT_SESSION_LOST`).

## What is recorded

A session is one key of a `RecordStream.Journal`. Its first record holds the session's
options, when it was opened, and the host's declared name and browser engine; each
later one a step, with its references already turned into locators.

- Reads (`GetContent`, `TakeSnapshot`, `FindElements`, `TakeScreenshot` and the lists) and
  `replay: false` steps are never recorded. `Evaluate` and `RunCode` always are, whatever
  their code does.
- **A step is recorded before it acts.** A step whose record cannot be written does not
  act, and answers `ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE`.
- A step that fails gets a second record saying so. So does one whose write was reported
  failed and turns out to have landed: it is recorded as withdrawn, and is never
  performed.
- **That a step succeeded is recorded only for the last one**, since the record of the
  next step says as much. It is written with the journal's next heartbeat (a third of
  `writerTimeout`), when the host stops, or before the session is replayed after its
  browser crashed. It counts toward no limit.
- **Every record is encrypted** with a 32-byte key of the host's, since a recorded login
  holds the password that was typed. The key of the session in the journal is the
  SHA-256 of its id. Neither the id nor anything typed or shown can be read from the
  store or its backups.

Every replica of a host must have the same encryption key. A host with another one
cannot read a session and answers `ERR_PLAYWRIGHT_SESSION_LOST`.

## What replay accepts

Performing the steps again may fail where it did not before, because the page changed:

- A step that had failed may fail again, or succeed.
- So may the last recorded step when nothing says how it ended: the process ended while
  it acted, or before it recorded the success. When it fails, the session goes on
  without it, and the host logs a warning with `playwright.session.digest`,
  `playwright.replay.step`, `playwright.replay.operation` and `playwright.replay.reason`.
  The reason is one of [failures.md](failures.md); the cause is not logged, since what a
  script threw may quote the page or what was typed.
- Any other failure ends the session: this call and every later one, on any replica,
  answers `ERR_PLAYWRIGHT_SESSION_DIVERGED` with the step, its operation and the cause,
  until the session is closed. It is never replayed again.

A one-time code typed during a login has usually expired by the time it is replayed,
and diverges. References from a snapshot taken before a replay are
`ERR_PLAYWRIGHT_SNAPSHOT_REF_STALE`; request indexes and cursors start anew.

Three cases remain in which a replayed session differs from the live one unnoticed, or
noted only by that warning:

- a step whose element vanished between being found and being acted on is recorded as
  failed, and may succeed when replayed;
- a step whose record landed although the store reported a failure is performed when the
  process dies before it could record the withdrawal;
- a last step that succeeded less than a heartbeat interval before a crash may fail when
  replayed without ending the session.

## Who replays

A replay belongs to the session, not to the call that caused it. It runs at the head of
the session's queue, and every call waits behind it within its own deadline. A caller
that gives up does not stop it: the next call finds the session ready.

**A session is replayed only once its browser cannot be alive**, so no step is repeated
because a request took another route. The replica holding a session's browser keeps
its key alive with a heartbeat; a call that reaches another one is answered:

| What the journal says | Answer |
|---|---|
| the holder was heard from within the journal's `writerTimeout` | `ERR_PLAYWRIGHT_SESSION_MISDIRECTED`, retryable |
| the holder has been silent longer, or released the session | the session is taken over and replayed |
| the session diverged | `ERR_PLAYWRIGHT_SESSION_DIVERGED` |
| the holder has been gone longer than the idle timeout, or the session is past its lifetime | it is removed: `ERR_PLAYWRIGHT_SESSION_NOT_FOUND` |
| the session is another host's, by name or by browser engine | `ERR_PLAYWRIGHT_SESSION_NOT_FOUND` |

- **Several replicas need affinity.** Route all calls of a session to one. Without it callers see
  `ERR_PLAYWRIGHT_SESSION_MISDIRECTED`, and no step is ever repeated.
- **A host that stops releases its sessions**, so the next call replays without waiting.
  A journal it cannot reach then does not hold up the stop: the session is replayed after
  `writerTimeout`.
  After a crash the key stays held for up to `writerTimeout`, 30 seconds by default.
- **A holder that cannot reach the journal** answers `ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE`,
  reads included, once it has not been heard from for `writerTimeout`, because another
  replica may hold the session by then. A step still acting at that moment is cut off
  and answers `ERR_PLAYWRIGHT_OUTCOME_UNKNOWN`. When the journal is back and nobody took
  the session, it goes on where it was.
- **Any replica may close a session**; its holder then drops the browser, and frees its
  place among the host's sessions, at its next heartbeat.
- **A replica that lost a session leaves it alone.** Only a caller's close ends a session
  another replica holds; a host's own idle timeout and lifetime end what is still its own.

## Ends and limits

A session ends when it is closed, when no call used it for the host's idle timeout, and
when it reaches the host's absolute lifetime, however busy it is. An ended session's id
is never opened again.

An end removes the session from the journal. When the journal cannot be reached, the
browser is closed all the same and the host tries the removal again at every heartbeat
and at every call to the session. Until then a call answers as for any ended session, or
`ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE` once the holder has not been heard from for
`writerTimeout`. A `CloseSession` whose removal failed answers
`ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE` and can be sent again. Only when the host itself ends
before the journal is back may a later call still replay the session.

Set the journal's `retention` to at least the idle timeout. A session whose host is gone
is an ended key to the journal, and a shorter retention removes it before it could be
taken over.

A session holds a bounded number of recorded steps and of uploaded bytes; past either,
steps answer `ERR_PLAYWRIGHT_SESSION_LIMIT` and the session must be reopened. There are no
checkpoints, because every step is replayed.

What one record may hold is bounded by the inputs of each kind: a typed text, a field's or
an option's value and each text dropped by 65536 characters, a script by 262144, a header's
value by 8192, a user agent by 1024, a file's name and media type by 255; at most 100
headers, fields, options, files or dropped texts go into one call. More is
`ERR_INPUT_INVALID` and reaches no browser.

## Observing it

| Name | What |
|---|---|
| span `playwright.replay` | one replay, with `playwright.replay.outcome` and `playwright.replay.steps` |
| metric `playwright.session.active` | sessions with a live browser |
| metric `playwright.replay.duration` | histogram, seconds, by `playwright.replay.outcome`: `completed`, `diverged`, `failed` or `cancelled` |
| metric `playwright.replay.steps` | steps performed again |

Spans and logs name a session by `playwright.session.digest`, the SHA-256 of its id.
