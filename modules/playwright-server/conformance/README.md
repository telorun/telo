# The wire's vectors

`wire.json` pins [the wire](../docs/wire.md) for both of its ends: one server and one client
that run it agree with each other. It is `{ description, rows, refusals, foreign }`.

**`rows`** are calls both ends run. Each has a `session` of its own, repeated only where the
same call is made twice.

| Member | What it is |
|---|---|
| `call` | the call of the browser host contract: `{ open: <options> }`, `{ close: {} }` or `{ perform: <operation>, inputs, replay }` |
| `request` | `method`, `path` below the mount, `headers`, and `json`, or `multipart: { arguments, files }` with each part's bytes |
| `response` | `status` with `json`, a `problem`, or `bytes` under a `mediaType`; null when the connection ends without one |
| `outcome` | what the call comes to: `{ answer }`, null for a close, or `{ failure: { code, message, data } }` |

- A **server** is sent `request` over a host that answers `call`, and only that call, with
  `outcome`; it answers `response`. Where that is null, the caller hangs up once the host
  has the call, and the host sees it cancelled.
- A **client** makes `call` against a server that answers `response`; it sends `request`
  once and comes to `outcome`. It runs with a retry policy set. Only a request answered
  `421` may arrive a second time, unchanged.

`headers` is the session's alone; the content type follows from the body. No `path` holds a
session id.

**`refusals`** are for a server alone: a `request` its host is never asked about, and the
`status`, `code` and `data` it answers. One leaves `headers` out.

**`foreign`** is for a client alone: a `response` no `row` gives to a call, and the
`outcome` it comes to, the `data` of an `ERR_PLAYWRIGHT_*` failure holding `session` besides
what is written. The call is a step unless `call` names another.

Bytes are base64url text and durations are text throughout. Texts for people (`title`,
`message`) are equal between a row's response and outcome; a refusal has none.
