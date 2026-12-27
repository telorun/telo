# AgentApp

An AI assistant served over HTTP, from one declaration. Pick the model, write
what the assistant is told, list the tools it may call; the chat endpoints, the
conversation store and the tool-use loop come with the blueprint.

```yaml
imports:
  AgentApp: oci://ghcr.io/telorun/blueprints/agent-app@<version>
  AuthBearer: oci://ghcr.io/telorun/auth-bearer@<version>
  Http: oci://ghcr.io/telorun/http-server@<version>
  RateLimit: oci://ghcr.io/telorun/rate-limit@<version>
  CacheMemory: oci://ghcr.io/telorun/cache-memory@<version>
  OpenAI: oci://ghcr.io/telorun/openai@<version>
targets:
  - !ref assistant
secrets:
  assistantToken: { env: ASSISTANT_TOKEN, type: string, minLength: 16 }
ports: { http: { env: PORT, protocol: http, default: 8854 } }
variables:
  history: { env: CONVERSATIONS_FILE, type: string, x-telo-type: { name: Telo.HostPath, entry: file }, default: .telo/conversations.sqlite }
---
kind: AgentApp.App
metadata:
  name: assistant
port: !cel "ports.http"
history: !cel "variables.history"
authentication:
  verifiers:
    - verifier:
        kind: AuthBearer.DeclaredTokens
        tokens: [{ token: !cel "secrets.assistantToken", subject: shop }]
      from: { kind: Http.FromAuthorization, schemes: [Bearer] }
rateLimit: { kind: RateLimit.Guard, store: { kind: CacheMemory.Store }, limit: 20, window: 1m }
model: !ref gpt4oMini
system: You are the support assistant of a small online shop.
tools:
  - tool: !ref orderStatus
    name: order_status
    description: Where an order is, by its order number.
    parameters:
      type: object
      required: [orderId]
      properties:
        orderId: { type: string }
```

## Fields

| Field | Meaning |
|---|---|
| `port` | TCP port the server listens on. |
| `title` | Title of the generated OpenAPI document (default `Assistant`). |
| `authentication` | Who may use the assistant — required, the `Http.Authentication` of a server's mount: `verifiers`, each with where it reads its credential, `anonymous` and `throttle`. An open app says so with `{ anonymous: allow }`. |
| `authorization` | Optional, the `Http.Authorization` of a mount: a `policy` and its `inputs`, evaluated per request (`!cel "request.method + ' ' + request.path"`). A denial is a `403`. |
| `rateLimit` | Optional, a `RateLimit.Guard`: how many messages one caller may send within its window. |
| `maxMessageLength` | The most characters one message may have (default `8000`); a longer one is a `400`. |
| `maxHistoryMessages` | How many of a conversation's latest messages the model is given, the new one included (default `50`). |
| `model` | The model that answers — any `Ai.Model` implementation, declared inline or as `!ref`. |
| `system` | What the assistant is told before every conversation. |
| `tools` | What the assistant may call. Each entry is an `Ai.Tools` entry: `tool` (any invocable), `name`, `description`, `parameters` (JSON Schema of the arguments), and optional `inputs` / `result` mappings. Default: none. |
| `maxSteps` | How many model turns one message may take, tool calls included (default `8`). A message that needs more fails with `ERR_AGENT_MAX_STEPS`. |
| `history` | SQLite file the conversations are kept in — required, an absolute path. Pass it from your application's own variable declared `x-telo-type: { name: Telo.HostPath, entry: file }` (default e.g. `.telo/conversations.sqlite`), which resolves it against the working directory. |

## Endpoints

| Endpoint | Answer |
|---|---|
| `POST /conversations/{id}/messages` | `200 { reply }` for `{ message }`. The message is stored, the assistant answers from the conversation's latest messages, and its reply is stored too. An empty message, or one over `maxMessageLength`, is `400`; one over the `rateLimit` is `429`. |
| `GET /conversations/{id}/messages` | `200 { messages }` — every `{ role, content }` turn of the caller's conversation, oldest first; empty for an id they never used. |

Tool calls and their results are part of one answer and are not stored as turns
of their own. A conversation survives restarts.

## Whose conversation it is

A conversation is identified by its owner and its id. The owner is the caller's
`issuer` and `subject` together, so two callers using one id have two
conversations, and so do two people of one subject at two issuers. Both
endpoints read and write only the caller's own: another person's id reads as an
empty conversation, which says nothing about whether it exists. Verifiers with
no issuer, such as `AuthBearer.DeclaredTokens`, share one set of subjects, so
give their callers different ones.

**Anonymous callers share one owner.** With `anonymous: allow`, whoever knows a
conversation's id reads and continues it, so the id is the only thing keeping two
anonymous people apart: have the client make an unguessable one (a random UUID),
never a counter or a name, and treat it as a secret.

A database written before conversations had owners is migrated when the app
starts. Its conversations belong to the anonymous owner, so an authenticated
caller does not see them.

## What a message may cost

- **How many.** With a `rateLimit`, each message is counted before it is stored,
  per authenticated caller or, for an anonymous one, per client address
  (`request.ip`; behind a proxy every client is that proxy, so authenticate
  there). One over the limit is a `429` problem of code
  `ERR_AGENT_APP_RATE_LIMITED` with `data: { retryAfter }` and a `Retry-After`
  header, and neither storage nor the model is reached. The guard's store
  decides how far the limit reaches: `CacheMemory.Store` counts in one process, a
  store the replicas share counts for all of them. Reading a conversation, and a
  message refused with `400`, are not counted.
- **How long.** `maxMessageLength`, refused before anything is stored or called.
  A request body over 1 MiB is a `413` whatever the limit says.
- **How much context.** The model is given the latest `maxHistoryMessages`,
  oldest first. A conversation given to a model starts with the person, so when
  the oldest of them is a reply it is left out: with an even limit, a
  conversation whose every message was answered gives one fewer.
- **How many turns.** `maxSteps`.

`telo check` warns `AGENT_APP_ANONYMOUS_UNLIMITED` (carried by
`RESOURCE_RULE_VIOLATED`) for an app that allows anonymous callers and has no
`rateLimit`: anyone who reaches the port could then spend on the model without
a bound.

## What it builds

An `Ai.Agent` over `model` with the tools mounted, a SQLite database holding
every conversation's turns (its table created before the server starts), and
one `Http.Server` on `port` serving the two endpoints with an OpenAPI document
titled `title`.

See [`example/`](./example/telo.yaml) for a shop assistant on OpenAI and
[`tests/`](./tests) for the endpoints driven over a model that echoes.
