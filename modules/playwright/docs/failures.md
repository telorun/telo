# Failures and retries

Every operation raises codes from one list. `data` is exactly what the table names.

| Code | Raised when | `data` | Nothing ran |
|---|---|---|---|
| `ERR_PLAYWRIGHT_SESSION_MISDIRECTED` | another replica holds the session, or did until its journal's `writerTimeout` passes | `session` | yes |
| `ERR_PLAYWRIGHT_SESSION_OVERLOADED` | the session's queue is full | `session`, `maxQueued` | yes |
| `ERR_PLAYWRIGHT_HOST_OVERLOADED` | the host holds as many sessions as it may | `maxSessions` | yes |
| `ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE` | the session's journal could not be reached | `session` | yes |
| `ERR_PLAYWRIGHT_HOST_UNREACHABLE` | no connection to a remote host was made | `session` | yes |
| `ERR_PLAYWRIGHT_HOST_REFUSED` | a remote host's server refused the request | `session`, `status` | yes |
| `ERR_PLAYWRIGHT_OPERATION_FAILED` | the browser could not do it, and may have done part of it | `session`, `tab`, `operation`, `reason`, `cause` | no |
| `ERR_PLAYWRIGHT_OUTCOME_UNKNOWN` | the call may have run: its answer was lost, or its browser went while it ran | `session` | no |
| `ERR_PLAYWRIGHT_CONTENT_TOO_LARGE` | the answer is larger than `maxBytes`; a step that changed the page stands | `session`, `operation`, `maxBytes` | no |
| `ERR_PLAYWRIGHT_SNAPSHOT_REF_STALE` | the reference is not in the tab's latest snapshot, or predates a replay | `session`, `target` | yes |
| `ERR_PLAYWRIGHT_ORIGIN_REFUSED` | the host does not allow the address's origin | `origin` | no |
| `ERR_PLAYWRIGHT_EGRESS_DENIED` | the page was led to a destination its host may not connect to; the address refused is in the host's log only | `url`, `host` | no |
| `ERR_PLAYWRIGHT_RUN_CODE_DISABLED` | the host's server accepts no code to run | | yes |
| `ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE` | no browser could be started, the browser ended before the call ran, or the host is stopping | | yes |
| `ERR_PLAYWRIGHT_SESSION_NOT_FOUND` | the id names no session of this host: never opened, closed or expired | `session` | yes |
| `ERR_PLAYWRIGHT_SESSION_LOST` | the browser is gone and the session cannot be replayed | `session` | no |
| `ERR_PLAYWRIGHT_SESSION_DIVERGED` | replaying the session failed at `step`, the page having changed | `session`, `step`, `operation`, `cause` | yes |
| `ERR_PLAYWRIGHT_SESSION_LIMIT` | the session reached `limit`: `maxSteps` or `maxUploadBytes` | `session`, `limit` | yes |
| `ERR_PLAYWRIGHT_SESSION_CONFLICT` | an open names an id that exists with other options, or has ended | `session` | yes |
| `ERR_PLAYWRIGHT_RESPONSE_MISSING` | `RenderPage` alone: no response loaded the page, so it has no status to answer | `url` | no |
| `ERR_PLAYWRIGHT_HOST_ABI_UNSUPPORTED` | the host implements another generation of the host contract | `abi`, `supported` | yes |

A host that journals its sessions is refused at creation with
`ERR_PLAYWRIGHT_ENCRYPTION_KEY_MISSING` when it has no key to encrypt them with.
`ERR_PLAYWRIGHT_SESSION_RELEASED` is only ever a journal entry
([replay.md](replay.md)); no call raises it.

A value that has not the shape of `valueType` is `ERR_OUTPUT_INVALID`, and an input
that breaks its schema, a too long text included, `ERR_INPUT_INVALID`, as for any kind.

**`data.session` is the session's id, a credential.** An application that answers its own
clients with these failures passes on `code` and leaves `data.session` out. What a debugger
is shown of a call has the id redacted from inputs and outputs, but not from a failure's
`data`.

## Reasons

`reason` of `ERR_PLAYWRIGHT_OPERATION_FAILED`:

| Reason | Meaning |
|---|---|
| `targetNotFound` | nothing matched `target` in time |
| `timeout` | something matched, but the operation did not finish in time |
| `targetAmbiguous` | more than one element matched |
| `targetInvalid` | `target` is no selector, or the element cannot take the operation |
| `tabNotFound` | the session has no such tab |
| `requestNotFound` | the tab sent no request with this index, or it is no longer kept |
| `cursorInvalid` | the cursor belongs to another tab, other filters or an earlier browser |
| `dialogOpen` | a dialog blocks the page: answer it first |
| `noDialog` | no dialog is open to answer |
| `noFileChooser` | no `target` was given and no file chooser is open |
| `navigationFailed` | the address could not be loaded, or is longer than 8192 characters |
| `scriptFailed` | the script threw, or returned what is not JSON |
| `other` | anything else; `cause` says what |

`operation` is the operation in kebab-case (`take-snapshot`). `RenderPage` runs several
against one `timeout`, and names the one that was cut off: `open-session` (only here),
`navigate` or `get-content`. Where time runs out between two tries to open, it raises the
last try's failure instead.

`cause` is the first line of what the browser reported, at most 1024 characters. It
never holds typed text or file content, except that of `scriptFailed`, which is whatever
the script threw: it may quote the page, so log `reason` instead.

## Retrying

A step whose code guarantees that nothing ran can always be sent again. These codes carry
that guarantee, and a `retry:` re-attempts a step written `replay: false` after them and
no other: `SESSION_MISDIRECTED`, `SESSION_OVERLOADED`, `HOST_OVERLOADED`,
`JOURNAL_UNAVAILABLE`, `BROWSER_UNAVAILABLE` and `HOST_UNREACHABLE`. Give it a backoff; a
`SESSION_MISDIRECTED` after a crash lasts up to the journal's `writerTimeout`.
`HOST_REFUSED` guarantees the same and does not pass by itself: the credentials or the
address are wrong.

`OPERATION_FAILED`, `OUTCOME_UNKNOWN`, `CONTENT_TOO_LARGE` and `SESSION_LOST` do not: the
browser may have acted. A step that must not happen twice is written `replay: false` with
a plain `retry:`, which repeats only the failures after which nothing ran:

```yaml
- name: buy
  invoke: { kind: Pw.Click, host: !ref browser }
  inputs: { session: !cel "resources.shop.status.session", target: "#buy", replay: false }
  retry: { attempts: 5, initialDelay: 1s }
```

A step that leaves `replay` at its default is performed again after any failure the policy
does not exclude, but for `ERR_PLAYWRIGHT_ORIGIN_REFUSED` and `ERR_PLAYWRIGHT_EGRESS_DENIED`:
the host refuses the address again, so a `retry:` raises them at once.

Where something else repeats the step, `telo check` refuses `replay: false` unless the
repeat is that step's own `retry:`: inside a queue handler (the message is delivered
again), in a durable body (a re-run performs it again) and in a `retry:` around a
`Telo.Sequence` holding it. Put the `retry:` on the step itself, or leave `replay` at
`true` and accept that the step is performed again.

After `SESSION_LOST`, `SESSION_DIVERGED` or `SESSION_LIMIT` the session is of no more
use: close it and open a new one.

## Opening and closing a session

`Playwright.Session` opens its session before the scope's first step, asking again under
the same id, with a growing pause, while the host answers `OUTCOME_UNKNOWN`,
`SESSION_MISDIRECTED` or `JOURNAL_UNAVAILABLE`. Any other failure is final at once.
`openTimeout` bounds these tries together; when it passes, the last failure is raised, or
`OUTCOME_UNKNOWN` while a try was still running. `RenderPage` opens its session the same
way, within its own `timeout`. `OpenSession` asks once: a retry policy on its step opens
another session.

**`openTimeout` bounds one attempt, not the start of the scope.** The runtime attempts a
resource that failed to start at least once more, and each attempt opens a session with
an id of its own, so a scope whose session cannot be opened may take a multiple of
`openTimeout` to fail.

**A failed open leaves no session behind.** The id is closed before the failure is raised,
unless every try failed with `HOST_ABI_UNSUPPORTED`, `HOST_UNREACHABLE`, `HOST_REFUSED` or
`HOST_OVERLOADED`, after which there is nothing to close. When that close fails too, it is
logged as a warning, and the host ends the session once it is idle.

A scope whose session cannot be opened fails as a whole, with one error naming every
resource that could not be created: its `code` is not the session's, whose message it
quotes. Where a step has to tell the codes apart, open the session with
`Playwright.OpenSession`.

Closing takes at most 30 seconds, and a session its host no longer knows counts as
closed. Any other failure of the close fails the end of a scope; after a `RenderPage` it is
only logged, since the page was answered.
