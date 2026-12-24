# Provisioner protocol

The protocol a **provisioner** serves: an ordinary `Telo.Application` that makes what a need type asks for (a database and its role) when a host calls it. A host registers the provisioner's environment as an **offering**; each need it supplies is a **claim**. The host's side of that (offerings, claims, their states and deletion) is the deploy protocol's, in [`../deploy-protocol/README.md`](../deploy-protocol/README.md) section 13.1. This document is the normative spec of the calls between them.

The key words MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

- [`provisioner-protocol-schema.json`](provisioner-protocol-schema.json): the bodies, as JSON Schema.
- [`conformance/`](conformance/README.md): the vectors every reader is held to.
- [`src/`](src): the Rust crate `telorun-provisioner-protocol`: the shapes and the readers a host uses. It does no I/O, holds no client and reads no clock. There is no Node twin, as there is none for `http-transport`: no Node code consumes the protocol.

## 1. Transport and admission

HTTP/1.1 with JSON bodies (`Content-Type: application/json`), on the one port of the provisioner's application declared `protocol: telo.run/provisioner+http` (`transport: tcp`, `exposure: network`).

The caller is the agent of the target that hosts the offering's environment, on that target's own network. **The protocol has no credentials: the caller's network admission is its authentication.** Nothing else may reach the port, and a host MUST NOT route a port of protocol `telo.run/provisioner+http` in any environment, registered as an offering or not; a public address need that names one fails with `routing_unavailable`. A provisioner MUST NOT hold the port open to a network it does not trust, and MUST NOT rely on the request for who is calling.

## 2. Calls

### 2.1 `GET /v1/offering`

Answers 200 `Offering`:

| Member | Type | Meaning |
|---|---|---|
| `type` | `{ module, name }` | The need type supplied. `module` is its location as `telo needs report` prints it: a ref with no version and no pin. |
| `version` | string | The version of what the provisioner runs. |
| `features` | string[] | The need features it carries. |
| `external` | boolean | Whether claims get an `external` value set (section 2.4). |

### 2.2 `PUT /v1/claims/{claimId}`

Ensures the claim. The body is `ClaimRequest`:

| Member | Type | Meaning |
|---|---|---|
| `need.path` | string | The need's path in the claimant. |
| `need.version` | string or null | The version range the claimant asks for. |
| `need.features` | string[] | The features it asks for. |
| `need.parameters` | object | The need's `parameters`, as the claimant declares them. |
| `addresses` | `{ <port>: { host, port } }` | For each other `exposure: network` port of the provisioner's environment, where claimants on the hosting target reach it. `{}` when there is none. |

It answers 200 `ClaimValues { internal, external }` when the claim is ready, or 202 `Pending { message }` while the work runs, with an optional `Retry-After`. `internal` and `external` are maps from the need type's field names to text. A value is text of at most 32 KiB; types beyond text are the claimant's to read.

PUT is an **upsert**: the same id with a changed `need` or `addresses` binds again, and the same request again is the poll for a claim still being made. A provisioner MUST answer the same request the same way each time it is ready; it MUST NOT make a second database for a second call.

### 2.3 `DELETE /v1/claims/{claimId}`

Removes the claim and what it holds. 204 when it is gone **or was never there**; 202 `Pending` while it is going. Idempotent by claim id.

### 2.4 `external`

`external` is the value set for claimants on other targets. Its address is the provisioner's own to make and know, such as a load balancer it creates. A provisioner that makes none answers `external: false` on its offering and `external: null` on its claims; a reader takes an absent `external` as null.

### 2.5 Refusals

A refusal is a 4xx with `Content-Type: application/problem+json`. Only `detail` is read: it is shown as the claim's message. 422 is a need the provisioner cannot supply (a feature, a version, a parameter beyond what it gives), its `detail` naming what. A provisioner starting up answers 202 or 503, **never a 4xx**: a 4xx is a refusal (section 4).

## 3. Claim ids

`claimId` matches `^[a-z][a-z0-9]{7,31}$`. That is at once a Kubernetes object name with room for a suffix, an unquoted SQL identifier and a URL user, so a provisioner MAY use it for any of them unchanged. The host mints it, never reuses it, and it is **opaque**: a provisioner reads no meaning into it and derives no second name from it. The control plane's id is `clm_` and 26 lowercase characters (`c` and 25 random base-36 ones, at least 128 bits); the protocol's `claimId` is the part after `clm_`. A host never sends an id that does not match; a provisioner MAY refuse one with 400.

## 4. Calls, retries and time

- **One in flight.** At most one call per claim is in flight, and at most 4 per offering. A provisioner can rely on the first without locking.
- **Each call is bounded at 30 seconds.** A timeout is an unknown outcome and the same request is sent again.
- **When a claim is called.** The host sends `PUT` again when the request it would send, `need` or `addresses`, differs from the one last answered 200, and once after each deployment of the offering's environment. A ready claim is otherwise not called. `GET /v1/offering` is read when the offering is created, retried as a claim is, and after each deployment of the environment.
- **Retry, by answer.**

| Answer | Meaning | Host's action |
|---|---|---|
| 200 / 204 as the call's answer | done | none |
| 202 | the work is running | claim `pending`; sent again after the wait |
| 408, 429, 5xx | transient | claim `pending` (a claim being deleted stays `deleting`), the same |
| refused or reset connection, timeout | transient | the same |
| any other 4xx | a **refusal** | a claim being made is `failing` with the message; sent again at a changed request, else at the next deployment of the offering's environment, else every 10 minutes |
| any other status, or a 2xx that is no answer to the call | malformed | the same as a transient failure, the message saying what is wrong |

  A refusal's message is the `detail` of an `application/problem+json` body, else a message naming the status. A claim being deleted stays `deleting` whatever is answered, the answer its message, and is called again the same way.
- **The wait** before a call is sent again is 5 seconds after the first failure in a row, doubling to 60. `Retry-After` is honoured within that range: delta-seconds, clamped to 5..=60. An HTTP-date is read as absent, since a reader holds no clock.
- **Malformed answers.** A 200 whose body is not JSON, is not the shape of section 2, holds a value over 32 KiB or is over 64 KiB, a 202 without a `message`, and a 200 to `DELETE` or 204 to `PUT` are never swallowed and never taken as ready: they are retried as transient failures, carrying a message that names where the body is wrong (`/internal/port: must be a string, it is a number`) and never its value, since a value may be a credential.

## 5. Bounds

A response body is at most 64 KiB; a field value at most 32 KiB (bytes of UTF-8). A reader refuses a body over its bound without reading it as JSON; the bound for a refusal's body is the same, and one over it gives the message naming the status.

## 6. Versioning

Within `/v1` members are only added. A provisioner ignores request members it does not know, and a host reads responses open: members it does not know are ignored. Nothing is removed or changes meaning. A `/v2` is a new path; a provisioner MAY serve both.

## 7. The Rust crate

`telorun-provisioner-protocol` (all of it pure):

- `Offering`, `ClaimRequest`, `ClaimValues`, `Pending`: the shapes, with `from_slice` readers whose errors are a `ShapeError` (a JSON Pointer and a problem, never a value). `ClaimValues` prints no value in `Debug`.
- `ClaimId`: parses section 3 and the control plane's `clm_` form.
- `classify(call, answer, attempt)` and `classify_transport(failure, attempt)`: the outcome a host acts on: `Offering`, `Ready`, `Gone`, `Pending { reason, message, delay }` or `Refused { message }`. `attempt` counts the pending outcomes in a row before it.
- `backoff`, `retry_after`, `delay_after`, and the bounds as constants.

`cargo test -p telorun-provisioner-protocol` runs the vectors. An author checks a provisioner with a test manifest (`docs/extend/need-provisioners.md`), not with this crate.
