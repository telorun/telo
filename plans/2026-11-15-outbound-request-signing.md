---
status: draft
priority: medium
depends-on: [2026-11-06-auth-building-blocks.md]
packages: [modules/http-client, modules/http-signature, modules/http-server, modules/crypto, apps/authoring-agent, docs]
refinement: not-ready
---

# Outbound request signing: signed webhooks and RFC 9421 requests

## Problem

`Http.Credential` never sees the body of the request it authenticates, so an application cannot sign the webhooks it sends (an HMAC over the body, Standard Webhooks style) or sign a request under RFC 9421 with a `Content-Digest`. The receiving half — `Http.FromBodySignature`, `Http.FromMessageSignature`, `AuthSignature.Verifier` and the shared grammar module `http-signature` — exists, so an application can verify what a partner signs but cannot sign what it sends back.

## Constraints

None.

## Surface

**Added**
- `Http.MessageSignature` — RFC 9421 outbound credential: `key`, `components`, `label` (default `sig1`), `expiresIn`.
- `Http.BodySignature` — webhook outbound credential: `key`, `base`, `signature: { header, prefix?, encoding }`, `timestamp?: { header, unit }`.
- `Crypto.SigningKey` — abstract signing key: input `{ input }`, output `{ signature }`, reading `{ algorithm, id? }`.
- `Crypto.HmacKey` — `{ id?, secret }`, publishing `algorithm: hmac-sha256`; re-exported as `Http.HmacKey`.
- `Crypto.Ed25519PrivateKey` — `{ id?, jwk }`, the private JWK (`d` required), publishing `algorithm: ed25519`; re-exported as `Http.Ed25519PrivateKey`.
- `ERR_HTTP_CREDENTIAL_BODY_STREAMED` — on `Http.Request`: a streamed body sent through a credential that reads the body.
- `ERR_HTTP_SIGNATURE_COMPONENT_MISSING` — on `Http.MessageSignature` and `Http.BodySignature`: a covered component the hop has no single value for, `data: { component, url }`.
- `HttpSignature.BodySignatureBase` — the base-part list of a body signature, requiring a `{ type: body }` part.
- `HttpSignature.SignatureEncoding` — `hex | base64 | base64url`.
- `HttpSignature.TimestampUnit` — `seconds | milliseconds`.

**Changed**
- `Http.Credential` input — `request.body` (`Telo.Bytes`, nullable, `x-telo-sensitive`) added; `request.url` is the URL exactly as the hop sends it.
- `Http.Credential` reading — may publish `readsBody: true`, the key `Http.CredentialSource` already publishes.
- `Http.Credential` application — applied per attempt and per same-origin redirect hop, never cross-origin; its headers and query replace same-named ones for every credential.
- `Http.Request` redirects — a hop after a 303, or after a 301/302 answering a POST, that the credential cannot sign is not sent; the redirect response is the call's result.
- `Http.FromBodySignature` — `base`, `signature.encoding` and `timestamp.unit` typed from the three `HttpSignature` shapes; no behaviour change.
- `http-signature`'s code exports — gain `writeContentDigest`, `writeMessageSignature`, `writeBodySignature` and the failure `SignatureComponentMissing` beside `SignatureMalformed`.

**Removed**
- None.

## Vocabulary

None. Every new term is a module kind (`http-client`, `crypto`), looked up on the hub; no built-in term is added or widened.

## Impact

- **Performance:** a signed request copies its body into the credential input and dispatches one key signature (plus one digest when `content-digest` is covered) per attempt and per same-origin hop. Every existing credential (`Http.BearerToken`, `Http.ApiKeyHeader`, `Http.BasicAuth`, `Http.QueryKey`, `OAuthClient.Credential`) is now dispatched per attempt and per same-origin hop rather than once per call — up to attempts × (1 + `maxRedirects`) times, each an OAuth token-cache or store read — and receives no body; a call with no retry and no redirect costs what it does today plus one cached reading lookup per client.
- **Complexity:** the request controller applies the credential inside its hop loop (attempt, redirect, 401 re-send) rather than once per call, with one branch returning a method-changing redirect whose next hop cannot be signed; `crypto` keeps a key abstract with two kinds; `http-signature` owns three more shapes and three writers; `http-client` gains import edges to `http-signature` and `crypto`, and its signing tests verify through `http-server` and `auth-signature`.

## Solution

**The credential contract (`http-client`).**
- The input of `Http.Credential` gains `request.body` (`Telo.Bytes`, nullable, `x-telo-sensitive`; null when the hop has no body). The abstract documents that its reading may publish `readsBody: true`, with the promise it has on `Http.CredentialSource`: the component receives the request's whole body. The client reads each credential instance's published reading once and fills `body` only when it publishes `readsBody`.
- **A credential is applied to every request the client sends to the call's origin**: each attempt, each same-origin redirect hop and the 401 re-send, each time over the request exactly as that hop sends it — the method, the URL in its WHATWG serialization without a fragment, the serialized body and every header. A 301/302 POST or 303 that becomes a bodiless GET is signed again over the new method and an empty body. A cross-origin hop gets no credential, and a hop back to the original origin does not restore it. `forceRefresh` is true only on the first application of the 401 re-send, which fires only when the 401 answered a request the credential was applied to.
- **A credential's headers and query parameters replace same-named ones**, for every credential: a signature is valid only when no header it covers changes after it is computed. Existing credentials receive no body; a per-call `Authorization` on a client with `Http.BearerToken` (or a per-call header or query parameter an `Http.ApiKeyHeader` / `Http.QueryKey` writes) is now replaced by the credential's value, and a call needing another token uses a second client.
- A streamed body sent through a credential publishing `readsBody` is refused before any byte is sent, with `ERR_HTTP_CREDENTIAL_BODY_STREAMED` declared in `Http.Request`'s `throws:`, since a signature needs every byte before the first is sent. It is runtime-only, like `ERR_HTTP_BODY_NOT_REPLAYABLE`: the body's type is not known where the client is declared.
- **A covered component the hop has no single value for is refused before that hop is sent**, with `ERR_HTTP_SIGNATURE_COMPONENT_MISSING` (`data: { component, url }`, `url` the hop's, userinfo redacted), declared in the `throws:` of both signing credentials: an absent covered header, an `@query-param` absent or repeated, or a `{ type: header }` base part absent or not matching its `pattern`. RFC 9421 has the signer fail here, and signing over less, or over an empty value, is refused by the receiver with no pointer to the manifest. `content-digest`, the `timestamp` header and the derived components always have a value. The refusal is terminal (`retry` never re-attempts it) and runtime-only, since headers and query are per call.
- **A redirect hop the credential cannot sign is never sent**, and the outcome follows what the server has done. After a method-changing redirect (303, or a 301/302 answering a POST) the server has acted, so the redirect response is the call's result, as `maxRedirects: 0` returns it, judged by the call's `success`: a failure here would make a queue redelivery or a retry send the completed POST again. After a method-preserving redirect (307, 308, or a 301/302 of anything but POST) the server has done nothing, and the call fails `ERR_HTTP_SIGNATURE_COMPONENT_MISSING`. The request controller recognises the code from any credential that raises it, never by kind, and the `Http.Credential` docs say so.
- `created` and the webhook timestamp are read from the runtime's clock, so a test pins them.

**Signing keys (`crypto`).** `Crypto.SigningKey` is an abstract `Telo.Invocable` taking `{ input: Telo.Bytes }` (the word `Crypto.Hmac` and `Crypto.Digest` use for the bytes they process) and returning `{ signature: Telo.Bytes }`; its reading publishes `{ algorithm, id? }`, `algorithm` in the RFC 9421 names `AuthSignature.Verifier` uses. `input` is the signature base, which holds the body, so the abstract declares it `x-telo-sensitive` and every key kind inherits that. Two kinds implement it: `Crypto.HmacKey { id?, secret }` (`hmac-sha256`; `secret` text or bytes) and `Crypto.Ed25519PrivateKey { id?, jwk }` (`ed25519`; an OKP / Ed25519 JWK with `d` required). `secret` and `jwk` are `x-telo-sensitive` and never published. `http-client` lists `Crypto.HmacKey` and `Crypto.Ed25519PrivateKey` in its `exports.kinds`, re-exporting them as `Http.HmacKey` / `Http.Ed25519PrivateKey`, so the `Http` import is the only one an author writes. Another algorithm, or a key held in a KMS, is another kind in the same slot.

**Two credential kinds** sit beside `Http.BearerToken` and the others, each taking a `key` slot typed `Crypto.SigningKey`:
- `Http.MessageSignature { key, components, label, expiresIn? }` writes `Content-Digest` when `content-digest` is covered (the digest of the empty body when there is none), then `Signature-Input` and `Signature`, with `keyid` from the key's `id` and `alg` from its `algorithm`. `components` takes the entries `Http.FromMessageSignature` accepts. `label` defaults to `sig1`, and `created` is always stated. It publishes `readsBody: true` only when `components` names `content-digest`, so a streamed upload signed over `["@method", "@target-uri"]` is sent.
- `Http.BodySignature { key, base, signature, timestamp? }` mirrors `Http.FromBodySignature` and always publishes `readsBody: true`.
  - `base` is an `HttpSignature.BodySignatureBase` — a list of `HttpSignature.BasePart`s holding a `{ type: body }` part — the shape `Http.FromBodySignature`'s `base` now references too.
  - `signature: { header, prefix?, encoding }` names the header written; its value is `prefix` followed by the signature encoded as `encoding` (an `HttpSignature.SignatureEncoding`; `prefix` as on `Http.ApiKeyHeader`).
  - `timestamp: { header, unit }` (`unit` an `HttpSignature.TimestampUnit`), when given, is written to `header` before `base` is evaluated, so a `{ type: header }` part reads it, as it reads headers the caller already set, such as `webhook-id`.
  - A sender whose one header carries both timestamp and signature (Stripe's own format) is not supported: every other target (Standard Webhooks `v1,`, Slack `v0=`, GitHub `sha256=`, unprefixed) is a prefix plus the signature.

**Dependencies:** `http-client` → `http-signature`, the same grammar `http-server` reads with, so what a credential signs cannot drift from what the matching source reads; `http-signature` gains `writeContentDigest` (hashes the body and writes the `sha-256` field) and `writeMessageSignature` (the counterpart of `readMessageSignature`: from the request, the covered components, `label`, `created`, `expires`, the key's `id` and `algorithm` and its signing call, it builds the signature base and answers the `Signature-Input` and `Signature` values, raising `SignatureComponentMissing` for a covered component with no value). It also gains `writeBodySignature`, the counterpart of `readBodySignature`: from the request, `base`, `signature`, `timestamp`, the signing time and the key's signing call, it writes the timestamp header, evaluates `base` and answers the headers to write, raising `SignatureComponentMissing` for an absent or non-matching `{ type: header }` part. The read functions map that failure to `malformed`, so inbound behaviour is unchanged. The webhook shapes are shared, not mirrored: `HttpSignature.BodySignatureBase`, `HttpSignature.SignatureEncoding` and `HttpSignature.TimestampUnit` type both `Http.FromBodySignature` and `Http.BodySignature`, while `signature` and `timestamp` stay declared per side (`pattern` inbound, `prefix` outbound) with `x-telo-eval: compile` on each kind's field. `http-client` holds no signature-base, structured-field, encoding or timestamp implementation of its own. `http-client` → `crypto` for the key; neither imports `http-client`.

## Examples

**What a credential receives**, before and after (an `Http.BodySignature`, which publishes `readsBody`; an `Http.BearerToken` still receives the first form):

```json
{ "request": { "method": "POST", "url": "https://hooks.acme.test/events", "headers": { "content-type": "application/json", "webhook-id": "evt_1" } } }
```

```json
{ "request": { "method": "POST", "url": "https://hooks.acme.test/events", "headers": { "content-type": "application/json", "webhook-id": "evt_1" }, "body": "eyJ0eXBlIjoib3JkZXIuY3JlYXRlZCJ9" } }
```

**Signing RFC 9421 requests and a Standard Webhooks delivery.** The partner accepts requests through `Http.FromMessageSignature` over `["@method", "@target-uri", content-digest]` and the matching public key; the partner client is named because two steps use it. The timestamp header is written before `base` is evaluated, and the caller sets `webhook-id` itself:

```yaml
kind: Telo.Application
metadata: { name: Sender }
imports:
  Http: ../../modules/http-client
targets: [!ref deliver]
secrets:
  signingJwk:
    env: SIGNING_JWK
    type: object
    required: [kty, crv, x, d]
    additionalProperties: false
    properties: { kty: { const: OKP }, crv: { const: Ed25519 }, x: { type: string }, d: { type: string } }
  hookSecret: { env: HOOK_SECRET, type: string }
---
kind: Http.Client
metadata: { name: partner }
baseUrl: https://partner.acme.test
credential:
  kind: Http.MessageSignature
  key: { kind: Http.Ed25519PrivateKey, id: partner, jwk: !cel "secrets.signingJwk" }
  components: ["@method", "@target-uri", content-digest]
  label: sig1
  expiresIn: "5m"
---
kind: Telo.Sequence
metadata: { name: deliver }
steps:
  - name: order
    invoke: { kind: Http.Request, client: !ref partner }
    inputs: { url: /partner/orders, method: POST, body: { orderId: o_1 } }
  - name: lookup
    invoke: { kind: Http.Request, client: !ref partner }
    inputs: { url: /partner/orders/o_1, method: GET }
  - name: event
    invoke:
      kind: Http.Request
      client:
        kind: Http.Client
        baseUrl: https://hooks.acme.test
        credential:
          kind: Http.BodySignature
          key:
            kind: Http.HmacKey
            secret: !cel "bytesFromBase64(secrets.hookSecret.substring(6))"
          timestamp: { header: webhook-timestamp, unit: seconds }
          base:
            - { type: header, header: webhook-id }
            - { type: literal, value: . }
            - { type: header, header: webhook-timestamp }
            - { type: literal, value: . }
            - { type: body }
          signature: { header: webhook-signature, prefix: "v1,", encoding: base64 }
    inputs: { url: /events, method: POST, headers: { webhook-id: evt_1 }, body: { type: order.created } }
```

What it sends. The partner moved the orders path, so the first request is redirected with a 308 and signed again over the new target; the bodiless `GET` covers the digest of the empty body:

```
POST /partner/orders HTTP/1.1
Host: partner.acme.test
Content-Type: application/json
Content-Digest: sha-256=:Pz8LBMtt3gVgPUhb2IJAEsy3n2QyuP7Tx2v1tC3dUjM=:
Signature-Input: sig1=("@method" "@target-uri" "content-digest");created=1763200800;expires=1763201100;keyid="partner";alg="ed25519"
Signature: sig1=:wqcAqbmYJ2ji2glfAMaRy4gruYYnx2nEFN2HN6jrnDnQCK1u02Gb04v9EDgwUPiu4A0w6vuQv5lIp5WPpBKRCw==:

{"orderId":"o_1"}

HTTP/1.1 308 Permanent Redirect
Location: /v2/partner/orders

POST /v2/partner/orders HTTP/1.1
Host: partner.acme.test
Content-Type: application/json
Content-Digest: sha-256=:Pz8LBMtt3gVgPUhb2IJAEsy3n2QyuP7Tx2v1tC3dUjM=:
Signature-Input: sig1=("@method" "@target-uri" "content-digest");created=1763200800;expires=1763201100;keyid="partner";alg="ed25519"
Signature: sig1=:Hc4D1vY8nqgYw0sZ2m6Kp9rT3xLbE7uQfJ5aN1oWcVdS8iR2kM4yP6tB0gXzA9eUhC3jL7nF5qO1vD8sK2wGBw==:

{"orderId":"o_1"}

GET /partner/orders/o_1 HTTP/1.1
Host: partner.acme.test
Content-Digest: sha-256=:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=:
Signature-Input: sig1=("@method" "@target-uri" "content-digest");created=1763200801;expires=1763201101;keyid="partner";alg="ed25519"
Signature: sig1=:Tq9mB2xV7cK4nW1sE8hR3pY6uL0aZ5fD2gJ9oN4iX7bC1vM6kS3wQ8eA5tH0yU2rG9lP4jF7dO1zB6nK3xLCwQ==:

POST /events HTTP/1.1
Host: hooks.acme.test
Content-Type: application/json
webhook-id: evt_1
webhook-timestamp: 1763200801
webhook-signature: v1,K5oZfzN95Z9UVu1EsfQmfVNQhnkZ2pj9o9NDN/H/pI4=

{"type":"order.created"}
```

**A method-changing redirect the credential cannot sign is the result.** With the partner client's `components` set to `["@method", "@target-uri", content-type, content-digest]`, the `order` step's POST is answered 303; the GET it would become carries no `content-type`, so it is not sent and the step's result is the 303, judged by its `success`:

```
POST /partner/orders HTTP/1.1
Host: partner.acme.test
Content-Type: application/json
Content-Digest: sha-256=:Pz8LBMtt3gVgPUhb2IJAEsy3n2QyuP7Tx2v1tC3dUjM=:
Signature-Input: sig1=("@method" "@target-uri" "content-type" "content-digest");created=1763200800;expires=1763201100;keyid="partner";alg="ed25519"
Signature: sig1=:Mz7pQ2vK9sL4dW1nE6hT8rY3uB0aF5cJ2gX9oN4iV7bC1kM6wS3eQ8tA5yH0zU2rG9lP4jD7fO1xB6nK3wLCQ==:

{"orderId":"o_1"}

HTTP/1.1 303 See Other
Location: /partner/orders/o_1
```

```json
{ "url": "https://partner.acme.test/partner/orders", "status": 303, "headers": { "location": "/partner/orders/o_1" }, "body": "" }
```

**A credential's headers win.** A call setting a header its credential writes:

```yaml
kind: Telo.Application
metadata: { name: Override }
imports:
  Http: ../../modules/http-client
targets: [!ref call]
secrets:
  apiToken: { env: API_TOKEN, type: string }
  otherToken: { env: OTHER_TOKEN, type: string }
---
kind: Telo.Sequence
metadata: { name: call }
steps:
  - name: me
    invoke:
      kind: Http.Request
      client:
        kind: Http.Client
        baseUrl: https://api.acme.test
        credential: { kind: Http.BearerToken, token: !cel "secrets.apiToken" }
    inputs:
      url: /me
      method: GET
      headers: { authorization: !interpolate "Bearer ${{ secrets.otherToken }}" }
```

Before, the per-call value reached the wire; after, the credential's does:

```
GET /me HTTP/1.1
Host: api.acme.test
Authorization: Bearer <OTHER_TOKEN>
```

```
GET /me HTTP/1.1
Host: api.acme.test
Authorization: Bearer <API_TOKEN>
```

**Refused at `telo check`:** a key without its private part, and a `base` with no `{ type: body }` part:

```yaml
kind: Telo.Application
metadata: { name: BrokenSender }
imports:
  Http: ../../modules/http-client
targets: [!ref deliver]
secrets:
  hookSecret: { env: HOOK_SECRET, type: string }
---
kind: Telo.Sequence
metadata: { name: deliver }
steps:
  - name: order
    invoke:
      kind: Http.Request
      client:
        kind: Http.Client
        baseUrl: https://partner.acme.test
        credential:
          kind: Http.MessageSignature
          key:
            kind: Http.Ed25519PrivateKey
            id: partner
            jwk: { kty: OKP, crv: Ed25519, x: 11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo }
          components: ["@method", "@target-uri", content-digest]
    inputs: { url: /partner/orders, method: POST, body: { orderId: o_1 } }
  - name: event
    invoke:
      kind: Http.Request
      client:
        kind: Http.Client
        baseUrl: https://hooks.acme.test
        credential:
          kind: Http.BodySignature
          key: { kind: Http.HmacKey, secret: !cel "secrets.hookSecret" }
          base: [{ type: header, header: webhook-id }]
          signature: { header: webhook-signature, prefix: "v1,", encoding: base64 }
    inputs: { url: /events, method: POST, headers: { webhook-id: evt_1 }, body: { type: order.created } }
```

```
$ telo check ./broken-sender.yaml
broken-sender.yaml: deliver.steps[0].invoke.client.credential.key.jwk: [SCHEMA_VIOLATION] must have required property 'd'
broken-sender.yaml: deliver.steps[1].invoke.client.credential.base: [SCHEMA_VIOLATION] must contain at least 1 valid item(s)
```

**A covered header the call does not carry is refused before sending.** The webhook client covers `webhook-id`, and this call forgets to set it:

```yaml
kind: Telo.Application
metadata: { name: Notifier }
imports:
  Http: ../../modules/http-client
targets: [!ref notify]
secrets:
  hookSecret: { env: HOOK_SECRET, type: string }
---
kind: Telo.Sequence
metadata: { name: notify }
steps:
  - name: event
    invoke:
      kind: Http.Request
      client:
        kind: Http.Client
        baseUrl: https://hooks.acme.test
        credential:
          kind: Http.BodySignature
          key: { kind: Http.HmacKey, secret: !cel "secrets.hookSecret" }
          timestamp: { header: webhook-timestamp, unit: seconds }
          base:
            - { type: header, header: webhook-id }
            - { type: literal, value: . }
            - { type: header, header: webhook-timestamp }
            - { type: literal, value: . }
            - { type: body }
          signature: { header: webhook-signature, prefix: "v1,", encoding: base64 }
    inputs: { url: /events, method: POST, body: { type: order.created } }
```

```
$ telo run ./notifier.yaml
Error: [ERR_HTTP_SIGNATURE_COMPONENT_MISSING] notify.steps.event: the signed component 'webhook-id' has no value in the request to https://hooks.acme.test/events; set it on the call or stop covering it
```

**A streamed body is refused at the call**, since a body signature needs every byte before the first is sent:

```yaml
kind: Telo.Application
metadata: { name: ExportSender }
imports:
  Http: ../../modules/http-client
  Blob: ../../modules/blob
  BlobFs: ../../modules/blob-fs
targets: [!ref deliver]
variables:
  exportsRoot:
    env: EXPORTS_ROOT
    type: string
    x-telo-type: { name: Telo.HostPath, entry: directory }
    default: exports
secrets: { hookSecret: { env: HOOK_SECRET, type: string } }
---
kind: Telo.Sequence
metadata: { name: deliver }
steps:
  - name: read
    invoke:
      kind: Blob.Get
      store: { kind: BlobFs.Store, root: !cel "variables.exportsRoot" }
    inputs: { key: daily.json }
  - name: send
    invoke:
      kind: Http.Request
      client:
        kind: Http.Client
        baseUrl: https://hooks.acme.test
        credential:
          kind: Http.BodySignature
          key: { kind: Http.HmacKey, secret: !cel "secrets.hookSecret" }
          base: [{ type: body }]
          signature: { header: x-signature, prefix: "sha256=", encoding: hex }
    inputs:
      url: /exports
      method: POST
      body: !cel "steps.read.result.output"
```

```
$ telo run ./export-sender.yaml
Error: [ERR_HTTP_CREDENTIAL_BODY_STREAMED] deliver.steps.send: Http.BodySignature reads the body it signs, and the request body is a stream; send a buffered body
```

Reading the file buffered, bounded by `maxBytes`, sends it signed:

```yaml
kind: Telo.Application
metadata: { name: ExportSender }
imports:
  Http: ../../modules/http-client
  Fs: ../../modules/fs
targets: [!ref deliver]
variables:
  exportsRoot:
    env: EXPORTS_ROOT
    type: string
    x-telo-type: { name: Telo.HostPath, entry: directory }
    default: exports
secrets: { hookSecret: { env: HOOK_SECRET, type: string } }
---
kind: Telo.Sequence
metadata: { name: deliver }
steps:
  - name: read
    invoke: { kind: Fs.File, cwd: !cel "variables.exportsRoot" }
    inputs: { path: daily.json, maxBytes: 10485760 }
  - name: send
    invoke:
      kind: Http.Request
      client:
        kind: Http.Client
        baseUrl: https://hooks.acme.test
        credential:
          kind: Http.BodySignature
          key: { kind: Http.HmacKey, secret: !cel "secrets.hookSecret" }
          base: [{ type: body }]
          signature: { header: x-signature, prefix: "sha256=", encoding: hex }
    inputs:
      url: /exports
      method: POST
      headers: { content-type: application/json }
      body: !cel "steps.read.result.content"
```

**A streamed upload signed without `content-digest` is sent.** `Http.MessageSignature` reads the body only when it covers `content-digest`, so a stream signed over the method and target goes out as it is read:

```yaml
kind: Telo.Application
metadata: { name: ArchiveUploader }
imports:
  Http: ../../modules/http-client
  Blob: ../../modules/blob
  BlobFs: ../../modules/blob-fs
targets: [!ref upload]
variables:
  archiveRoot:
    env: ARCHIVE_ROOT
    type: string
    x-telo-type: { name: Telo.HostPath, entry: directory }
    default: archive
secrets:
  signingJwk:
    env: SIGNING_JWK
    type: object
    required: [kty, crv, x, d]
    additionalProperties: false
    properties: { kty: { const: OKP }, crv: { const: Ed25519 }, x: { type: string }, d: { type: string } }
---
kind: Telo.Sequence
metadata: { name: upload }
steps:
  - name: read
    invoke:
      kind: Blob.Get
      store: { kind: BlobFs.Store, root: !cel "variables.archiveRoot" }
    inputs: { key: 2026-11.tar }
  - name: send
    invoke:
      kind: Http.Request
      client:
        kind: Http.Client
        baseUrl: https://partner.acme.test
        credential:
          kind: Http.MessageSignature
          key: { kind: Http.Ed25519PrivateKey, id: partner, jwk: !cel "secrets.signingJwk" }
          components: ["@method", "@target-uri"]
    inputs:
      url: /archives/2026-11
      method: PUT
      headers: { content-type: application/x-tar }
      body: !cel "steps.read.result.output"
```

## Bookkeeping

- **Docs:** `http-client` credential docs (the two kinds, the key slot, `readsBody`, that a credential is applied per attempt and per same-origin hop over the request as sent and its headers and query win, the streamed-body and missing-component refusals), with `Http.Client.credential`'s and the abstract's output descriptions rewritten for the new precedence; `crypto` docs and README for the signing keys; `auth-signature`'s Standard Webhooks recipe gains its sending half; `http-signature`'s code-API docs list `writeContentDigest`, `writeMessageSignature`, `writeBodySignature` and `SignatureComponentMissing`, and its webhook-signature docs the three shapes; `Http.Request`'s `maxRedirects` description states the method-changing-redirect rule.
- **Primer and guides:** the primer (`apps/authoring-agent/chat/primer.md`) and `modules/CLAUDE.md`'s outbound-authentication paragraph describe body-signing credentials, the signing key, and per-hop application with credential headers winning.
- **Ledger entry** in `docs/guides/what-you-get.md`, under Standard library, auth: signing outbound webhooks and HTTP message signatures, beside the verifying entry.
- **Release:** `Added` fragments for `http-client` (stating the break: a credential's headers and query now replace per-call ones; a call needing another token uses a second client), `http-signature`, `http-server` and `crypto`.
- **Floors:** the new vocabulary is added to the modules' own kinds, so it needs no floor for exposing it; `telo release floor` measures any manifest writing it.

## Verify

- A request signed by `Http.MessageSignature` verifies through `Http.FromMessageSignature` and `AuthSignature.Verifier` with the matching public key, with a body and without one; changing one body byte after signing fails as `signature`.
- A webhook signed by `Http.BodySignature` with `prefix: "v1,"` verifies through the Standard Webhooks recipe of `Http.FromBodySignature`, and a GitHub-style one (`base: [{ type: body }]`, no `timestamp`, `prefix: "sha256="`, `encoding: hex`) through the GitHub recipe.
- A same-origin 308 of a signed POST arrives signed over the new `@target-uri` with the `Content-Digest` of the replayed body and verifies; a 303-to-GET hop is signed over an empty body; a cross-origin hop carries no `Signature`, `Signature-Input` or credential header.
- A URL written with characters WHATWG serialization normalizes verifies at the receiver.
- A retried signed request carries a fresh `created` and timestamp; a 401 re-send applies the credential with `forceRefresh` exactly once.
- A per-call `authorization` on a client with `Http.BearerToken`, a per-call query parameter named like `Http.QueryKey`'s, and a per-call `content-digest` beside an `Http.MessageSignature` covering it each reach the wire as the credential's value.
- A streamed body through `Http.BodySignature`, or through `Http.MessageSignature` over `content-digest`, is `ERR_HTTP_CREDENTIAL_BODY_STREAMED` with nothing sent; the same stream through `Http.MessageSignature` over `["@method", "@target-uri"]` is signed and sent; the same body buffered is signed and sent.
- A GET through `Http.MessageSignature` covering `content-type`, and an `Http.BodySignature` call without the `webhook-id` its `base` reads, each fail with `ERR_HTTP_SIGNATURE_COMPONENT_MISSING` naming the component, with nothing sent and no `retry` attempt; a covered `@query-param` absent or repeated fails the same way; the inbound sources still answer malformed for a request lacking a covered header.
- A signed POST covering `content-type` (through either credential) answered 303 returns the 303 with its `location`, the server recording exactly one request, also with `retry` configured; a 303 whose `Location` drops a covered `@query-param` returns the 303; a 307 whose `Location` drops one fails `ERR_HTTP_SIGNATURE_COMPONENT_MISSING`, `data.url` naming the 307 target, which receives nothing.
- Neither `http-client`'s nor `http-server`'s manifest declares the encoding or unit enum or the body-part rule; both `base` fields reference `HttpSignature.BodySignatureBase`, and the `BrokenSender` `base` reports the same `contains` violation on both kinds. A webhook written by `writeBodySignature` reads back through `readBodySignature` for each encoding and unit.
- An existing credential (`Http.BearerToken`) receives no `body`, and is applied once per attempt and per same-origin hop of a retried, redirected call.
- A key kind declared in a test fixture module is accepted at `key` on both credentials with no change to `http-client` or `crypto`; a key's published reading holds no `secret` or `jwk`.
- No trace span or inspect payload of a signed request holds its body or key material.
- `http-client` contains no signature-base or structured-field implementation; it resolves `http-signature`.
