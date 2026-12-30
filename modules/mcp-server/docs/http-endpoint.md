---
description: "Mcp.HttpEndpoint — Telo.Mount exposing MCP over Streamable HTTP at a path on Http.Server. Stateless by default; opt in to per-session state with `stateful: true`."
sidebar_label: Mcp.HttpEndpoint
---

# `Mcp.HttpEndpoint`

> Examples below assume `mcp-server` is imported as `Mcp` and `http-server` as `Http`.

Mounts an MCP Streamable-HTTP listener at a path on an `Http.Server`. One
endpoint serves multiple concurrent clients. By default the endpoint runs in
**stateless** mode: every request is independent, no session is tracked, and
the deployment scales horizontally without sticky routing. Set `stateful: true`
to opt in to per-session SDK `Server` instances keyed by the `Mcp-Session-Id`
header.

## Schema

```yaml
kind: Mcp.HttpEndpoint
metadata: { name: <EndpointName> }
serverInfo:
  name: <advertised-server-name>
  version: <semver>
instructions: |                              # optional — primer for the client's LLM
  Free-form text surfaced on `initialize`.
stateful: false                              # optional — default false (stateless)
tools: [<Mcp.Tools bundle names>]
resources: [<Mcp.Resources bundle names>]
prompts: [<Mcp.Prompts bundle names>]
```

`serverInfo` is a CEL slot, so the advertised version can come from the module's
own metadata instead of being restated:

```yaml
serverInfo:
  name: my-mcp
  version: !cel "module.version"
```

That keeps one version in the manifest rather than two that have to be kept in
sync by hand.

### `instructions`

Optional free-form string carried on the SDK `Server`'s `instructions` option.
Compatible MCP clients (Claude Desktop, etc.) surface it to the LLM as system
context on every session. Use it to teach the model what your server is, what
its tools mean, and how to use them — onboarding without requiring the LLM to
call a separate "help" tool first. The same string is returned on every
`initialize` against the endpoint.

### `stateful`

Selects between the two session models below. Defaults to `false` because the
overwhelming majority of MCP endpoints expose tools-only surfaces that don't
benefit from sessions, and the stateless default is the only one that survives
horizontal scaling without bespoke load-balancer configuration.

## Mounting on `Http.Server`

```yaml
kind: Http.Server
metadata: { name: Web }
listen:
  port: 8080
mounts:
  - { path: /v1, type: <App>.Rest }     # your existing REST API
  - { path: /mcp, type: <App>.McpHttp } # the MCP endpoint
```

`Mcp.HttpEndpoint` duck-types the `register(app, prefix, requestScope)` signature
that `Http.Server`'s mount loop already calls on `Http.Api`, so it integrates
with zero changes to the host server. A REST API and an MCP endpoint can share
the same port without either being aware of the other.

Each tool call runs on the context of the HTTP request that carried it, so its
span sits under that request's span and a client that disconnects cancels it;
mounted with no request scope, the endpoint refuses every request
(`ERR_MCP_REQUEST_SCOPE_MISSING`) rather than root a separate trace.

A call is part of that HTTP request's [unit of work](#what-a-requests-record-says):
the endpoint opens none of its own, and every line logged while a tool runs carries
the request's `telo.unit.id`.

## Session model

### Stateless (default)

Every POST builds a fresh SDK `Server` + `StreamableHTTPServerTransport`,
handles the request, and disposes both. The transport runs with
`sessionIdGenerator: undefined`, so it never mints an `Mcp-Session-Id` and
ignores any header the client echoes.

| Request                          | Behaviour                                                                               |
| -------------------------------- | --------------------------------------------------------------------------------------- |
| Any POST/GET/DELETE              | Independent: build → handle → dispose. No session map, no affinity required.            |
| Client echoes an `Mcp-Session-Id`| Ignored. The header is treated as informational; nothing is validated against it.       |

This is the right model for tools-only servers and for any deployment running
behind a load balancer without sticky sessions — the discovery hub behind
`telo.sh` runs in this mode for exactly this reason.

`request.session.id` (available in tool `inputs:` CEL) is the empty string in
stateless mode. Tools that branch on session identity belong on a stateful
endpoint.

### Stateful (`stateful: true`)

The endpoint maintains an in-memory map keyed by `Mcp-Session-Id`. Each entry
owns its own SDK `Server` + transport for the lifetime of the session.

| Request                                                           | Behaviour                                                                                                                         |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| POST without `Mcp-Session-Id` AND body is an `initialize` request | Mint session UUID, build fresh SDK Server + transport, register in session map, return UUID via `Mcp-Session-Id` response header. |
| POST/GET/DELETE with known `Mcp-Session-Id`                       | Route to that session's transport.                                                                                                |
| Any request with unknown `Mcp-Session-Id`                         | 404 with a JSON-RPC -32001 error envelope.                                                                                        |
| POST without `Mcp-Session-Id` and not an `initialize` request     | 400 with a JSON-RPC -32000 error envelope.                                                                                        |

`StreamableHTTPServerTransport.onclose` removes the session from the map. On
`Http.Server` shutdown, the endpoint's `onClose` hook closes every active
session.

> **Horizontal scaling note.** Sessions live in process memory only — they are
> not replicated across instances. If you scale a stateful endpoint to ≥2
> replicas, you must configure header-based session affinity at your load
> balancer (NGINX Plus, AWS ALB, Cloudflare Load Balancing, and most ingress
> controllers all support hashing on the `Mcp-Session-Id` request header).
> Without affinity, follow-up requests will land on instances that don't know
> the session and the client receives -32001 errors. If you don't need session
> state, leave `stateful` at the default and avoid the problem entirely.

## When to opt in to stateful

Reach for `stateful: true` when you actually need session-bound behaviour:

- Server-pushed notifications (logs, progress) over the SSE stream.
- Resource subscriptions or prompt subscriptions that update over time.
- Tool inputs that depend on `request.session.id` to scope handler state.
- Per-session capabilities negotiation that handlers consume.

A discovery-style server (only `tools/list` + `tools/call` against pure-read
tools) needs none of those; stateless is the right default.

## v1 limits

- **No idle session GC** (stateful only). Sessions live until `Http.Server` closes. Long-running endpoints will accumulate sessions over time. Idle expiry / max-sessions cap is v2 work.
- **No resource subscriptions or `listChanged` notifications.** The tool, resource and prompt listings are fixed at boot.

## Authentication

Authentication is the host mount's: give the `Http.Server` mount an `authentication:` with a verifier such as `AuthBearer.Jwt` ([Http.Server authentication](https://hub.telo.run/module/oci/ghcr.io/telorun/http-server/)). An MCP client learns where to sign in from the resource's metadata (RFC 9728), so an endpoint served behind authentication that denies anonymous callers needs the mount's `protectedResource:`:

```yaml
mounts:
  - path: /mcp
    mount: !ref endpoint
    authentication:
      verifiers:
        - verifier:
            kind: AuthBearer.Jwt
            keys: { kind: Jose.RemoteKeySet, url: https://login.example.com/jwks.json }
            issuer: https://login.example.com/
            algorithms: [RS256]
            audience: !cel "[resource]"
          from: { kind: Http.FromAuthorization, schemes: [Bearer] }
    protectedResource: { scopesSupported: [tools] }
```

The issuer is written once, on the verifier. The client's first request is a 401 whose `WWW-Authenticate` carries `resource_metadata`, naming `/.well-known/oauth-protected-resource/mcp`; that document lists the issuer as its `authorization_servers`.

Two refusals keep an endpoint from being served undiscoverable:

- `MCP_PROTECTED_RESOURCE_MISSING` — `telo check` reports a server mounting the endpoint with authentication whose `anonymous` is not `allow` unless the mount declares `protectedResource:` and at least one of its verifiers declares an `issuer` (an `Auth.Issuer`, as `AuthBearer.Jwt` and `AuthBearer.Introspection` do). A verifier of any module counts, but one without an `issuer`, such as `Auth.TrustedHeader`, does not: the metadata would name no authorization server.
- `ERR_MCP_PROTECTED_RESOURCE_MISSING` — raised when the server mounts the endpoint, for the same two causes, with a message for each.

## Soft vs hard failures

The same distinction as `Mcp.StdioServer` applies — see [Mcp.Tools](./tools.md):

- `result.isError: true` — handler succeeded but content describes an upstream failure (LLM reads it as natural language).
- `catches:` — handler threw an `InvokeError`; the entry maps it to a JSON-RPC error response.

## What a request's record says

The HTTP server writes one `http.server.request` record per POST. For the one
JSON-RPC request it carries, the endpoint adds `mcp.method.name` (for a served
method) and `gen_ai.tool.name` / `gen_ai.prompt.name` (when the name matched a
declared entry), and reports every failure it answers with, though the status is
200: the thrown error, `tool_error` for a tool's `isError: true`, and the JSON-RPC
code (or its own, such as `ERR_MCP_UNKNOWN_TOOL`) for an unknown method or name
and invalid params. An unknown name, invalid params, a `catches:` match and
`isError: true` leave the record at `info`; a throw nothing matched makes it
`error`, also under a mount at `level: warn` — the same classification
[`Mcp.StdioServer`](./stdio-server.md#one-record-per-request) uses. A POST
carrying several requests names no method or tool, and its last failure decides
the record.

## Error events

A failure while closing a session is emitted as an `<endpoint>.SessionCloseFailed` event whose `error` is the failure's error value as a log line writes it: `type`, `message`, the Telo `stack` and `frames`, and a `hostStack` only for an uncoded failure.
