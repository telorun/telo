# The wire

Normative: what `PlaywrightServer.Api` serves and `PlaywrightClient.Host` speaks. A client
or a server in another language implements this page and runs
[the vectors](../conformance/README.md) that pin it.

It carries the browser host contract of the
[`playwright`](https://hub.telo.run/module/oci/ghcr.io/telorun/playwright/) module over
HTTP: each call of the contract is exactly one request. Operations, their arguments and
their answers are that module's; this page says how they are written.

## Requests

Paths are relative to where the API is mounted.

| Request | What it does | Answer |
|---|---|---|
| `PUT /sessions/{digest}` | opens the session; the body is a `Playwright.SessionOptions` | `200`, `{ session, tabs }` |
| `DELETE /sessions/{digest}` | closes it, on any replica; no body | `204` |
| `POST /sessions/{digest}/{operation}` | performs one operation; the body is its arguments | `200`, the operation's answer |

- **The session id travels in the header `Playwright-Session-Id`**, which every request
  has. It is `pws_` and 22 characters of `0-9A-Za-z`, minted at random by the caller.
  Whoever holds it may drive the session.
- **`{digest}`** is the lowercase hexadecimal SHA-256 of the id, so what logs an address
  or routes by it never holds the id. A request with no such header, one that is no id, or
  one whose digest is not the path's is refused with one issue at `/session` (`required`,
  `pattern` or `invalid`), and the host is not asked.
- **Opening is repeatable.** The same id with the same options answers the session that is
  there. With other options, `replay` included, or for a session that has ended, it is a
  conflict.
- **`{operation}`** is the kind's name in kebab-case (`take-snapshot`), one of the
  contract's operation table. There is no request that lists sessions.
- **A body is one JSON object**, `application/json`, holding everything the operation takes
  but `session`, which is refused. `replay` belongs only to an operation that changes the page. An omitted
  body is an empty object. A member the operation has not, or a value it does not take, is
  refused.

### Values JSON has no form for

| Value | Written as |
|---|---|
| a duration (`timeout`, a request's `duration`) | text in seconds, a fraction allowed: `"30s"`, `"0.25s"` |
| bytes (`requestBody`, `responseBody`) | base64url text without padding |
| an address | its text |
| `null` | `null`, which differs from a member left out |

### Files

An operation given files is sent as `multipart/form-data`: its arguments as JSON in a part
named `arguments`, and each file's bytes in a part of its own. An entry of `files` names
that part as `part`, in place of `content`.

```
POST /sessions/9b5c85cca8b085d92d763ec9ffc6ce14d437fce429e6239fbaa69bfdb938436c/upload-files HTTP/1.1
Playwright-Session-Id: pws_4kQ9xT2mZr7LbV1nCw8YdE
Content-Type: multipart/form-data; boundary=b1

--b1
Content-Disposition: form-data; name="arguments"

{ "target": "input[type=file]", "files": [{ "name": "invoice.txt", "mediaType": "text/plain", "part": "file0" }] }
--b1
Content-Disposition: form-data; name="file0"; filename="invoice.txt"
Content-Type: text/plain

Invoice 1042
--b1--
```

A file's part carries a `filename`; without one its content would be read as text. The
name and media type the page sees are those in `arguments`. `content` in JSON is refused.

## Answers

An answer is one JSON object, `application/json`, except that of **`take-screenshot`**, which
is the image itself under its own media type. A client ignores members it does not know.

## Failures

A failure is an `application/problem+json` document: `status`, the contract's `code`, a
`title` for people and, where the code has any, its `data`. An error of the server itself is
a `500` with no code of the contract.

```
HTTP/1.1 409 Conflict
Content-Type: application/problem+json

{ "status": 409, "code": "ERR_PLAYWRIGHT_SNAPSHOT_REF_STALE", "title": "The snapshot reference predates a replay; take a new snapshot.", "data": { "session": "pws_4kQ9xT2mZr7LbV1nCw8YdE", "target": "e14" } }
```

| Status | Codes |
|---|---|
| `400` | `ERR_INPUT_INVALID`, with `data.issues` |
| `403` | `ERR_PLAYWRIGHT_ORIGIN_REFUSED`, `ERR_PLAYWRIGHT_EGRESS_DENIED`, `ERR_PLAYWRIGHT_RUN_CODE_DISABLED` |
| `404` | `ERR_PLAYWRIGHT_SESSION_NOT_FOUND` |
| `409` | `ERR_PLAYWRIGHT_SESSION_CONFLICT`, `ERR_PLAYWRIGHT_SESSION_DIVERGED`, `ERR_PLAYWRIGHT_SNAPSHOT_REF_STALE` |
| `410` | `ERR_PLAYWRIGHT_SESSION_LOST` |
| `421` | `ERR_PLAYWRIGHT_SESSION_MISDIRECTED` |
| `422` | `ERR_PLAYWRIGHT_SESSION_LIMIT`, `ERR_PLAYWRIGHT_OPERATION_FAILED`, `ERR_PLAYWRIGHT_CONTENT_TOO_LARGE` |
| `502` | `ERR_PLAYWRIGHT_HOST_REFUSED` |
| `503` | `ERR_PLAYWRIGHT_HOST_OVERLOADED`, `ERR_PLAYWRIGHT_SESSION_OVERLOADED`, `ERR_PLAYWRIGHT_BROWSER_UNAVAILABLE`, `ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE`, `ERR_PLAYWRIGHT_HOST_UNREACHABLE` |
| `504` | `ERR_PLAYWRIGHT_OUTCOME_UNKNOWN` |

`502`, `504` and `ERR_PLAYWRIGHT_HOST_UNREACHABLE` come from a server whose own host is
remote. What each code means, its `data` and whether it says that nothing ran is on the
`playwright` module's page about
[failures and retries](https://hub.telo.run/module/oci/ghcr.io/telorun/playwright/).

Whatever stands in front of the API answers in its own way: `401` and `403` from
authentication, `404` for another path, `413` for a body over the server's limit.

## What a client does

- **An operation that changes the page is sent once.** No retry policy applies to it. The
  one exception is HTTP's own: a request answered `421` may be sent again over a new
  connection, since nothing ran.
- **Reading, opening and closing may be sent again.** A client that did so claims that
  nothing ran only when that holds for every try.
- **A failure with a code of the table is raised as that code**, with the same `data`. Its
  `title` is the message.
- **Any other end of a request** is one of three:

| What happened | Code |
|---|---|
| no connection was made: the name did not resolve, or the connection was refused, had no route, timed out or failed at TLS | `ERR_PLAYWRIGHT_HOST_UNREACHABLE` |
| another `4xx`, or a redirect, which is not followed | `ERR_PLAYWRIGHT_HOST_REFUSED` |
| the connection was lost, no answer came in time, another `5xx`, or an answer this page does not describe | `ERR_PLAYWRIGHT_OUTCOME_UNKNOWN` |

- **Closing the connection cancels the call.** The server stops the operation, or drops it
  from the session's queue. A close that has begun is finished, and so is a replay, which
  belongs to the session.
- **The session id stays out of messages and logs.** A client names a session by its
  digest there; the id is in the header, and in `session` of an open's answer and of a
  failure's `data`.
