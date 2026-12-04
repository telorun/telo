# MCP Client

Model Context Protocol (MCP) client resource kinds for Telo: Streamable HTTP and stdio transports, transport-agnostic `tools/call` and `tools/list` dispatch, and `prompts/list` / `prompts/get` on the client itself.

## Why use this

- **Transport-agnostic dispatch** — `Mcp.ToolsCall` and `Mcp.ToolsList` reference any concrete client; HTTP, stdio, and future transports are interchangeable.
- **Self-managed session lifecycle** — `Mcp.HttpClient` handshakes lazily, caches `Mcp-Session-Id`, and re-handshakes transparently on session-invalid responses.
- **Pluggable session providers** — supply MCP session IDs from secrets, SQL, Vault, or OIDC by declaring an `Mcp.SessionProvider` implementation; no controller code required.
- **Long-lived stdio children** — `Mcp.StdioClient` spawns and supervises a child MCP server with a clean shutdown grace period.
- **Closed error contract** — a stable, enumerated set of `ERR_MCP_*` codes for `catches:` blocks.

## Kinds

| Kind | Purpose |
| --- | --- |
| `Mcp.Client` | Abstract JSON-RPC request contract every transport satisfies: `{ method, params }` in, the `result` payload out, for `tools/call`, `tools/list`, `prompts/list` and `prompts/get`. |
| `Mcp.HttpClient` | Streamable HTTP transport with lazy handshake, session caching, and DELETE on teardown. |
| `Mcp.StdioClient` | Child-process stdio transport with spawn, handshake, and clean teardown. |
| `Mcp.SessionProvider` | Abstract provider for externally-managed MCP session IDs (HTTP-only). |
| `Mcp.ToolsCall` | Dispatches `tools/call` through a referenced `Mcp.Client`. |
| `Mcp.ToolsList` | Dispatches `tools/list` through a referenced `Mcp.Client`. |

## Example

```yaml
kind: Telo.Application
metadata: { name: my-mcp-app, version: 1.0.0 }
imports:
  McpClient: oci://ghcr.io/telorun/mcp-client@0.7.0
  Run: oci://ghcr.io/telorun/run@0.13.0
targets: [ !ref GetWeather ]
secrets:
  MCP_TOKEN: { env: MCP_TOKEN, type: string }
---
kind: McpClient.HttpClient
metadata: { name: RemoteMcp }
url: https://mcp.example.com/mcp
headers:
  authorization: !interpolate "Bearer ${{ secrets.MCP_TOKEN }}"
clientInfo: { name: my-mcp-app, version: 1.0.0 }
---
kind: McpClient.ToolsCall
metadata: { name: CallGetWeather }
client: !ref RemoteMcp
---
kind: Run.Sequence
metadata: { name: GetWeather }
steps:
  - name: Call
    inputs:
      name: get_weather
      arguments: { city: Atlantis }
    invoke: !ref CallGetWeather
```

## Prompts

A server's prompts are reached through the client directly — invoke any `Mcp.Client` with `method: prompts/list` (optionally `params: { cursor }`) or `method: prompts/get` with `params: { name, arguments }`, and the step's result is the server's `result` payload unchanged: `{ prompts, nextCursor? }` for a list, `{ description?, messages }` for a render. Both transports carry both methods.

```yaml
kind: Run.Sequence
metadata: { name: RenderReview }
steps:
  - name: render
    invoke: !ref RemoteMcp
    inputs:
      method: prompts/get
      params: { name: code_review, arguments: { language: Rust } }
```

The `method` set is closed — `tools/call`, `tools/list`, `prompts/list`, `prompts/get` — so `telo check` refuses any other at the call site (`CONTRACT_INPUTS_MISMATCH`). To hand a server's prompts to an agent as tools, use `AiMcp.PromptToolProvider` from `ai-mcp`.

## Reference

- [`Mcp.HttpClient`](docs/http-client.md) — Streamable HTTP transport, handshake, session cache.
- [`Mcp.StdioClient`](docs/stdio-client.md) — child-process spawn, env, shutdown grace.
- Both clients take compile-time CEL in their connection fields (the endpoint, headers, command, arguments and environment); `Mcp.HttpClient`'s `url` must be an http(s) address.
- [`Mcp.ToolsCall`](docs/tools-call.md) — request/response shape, error mapping.
- [`Mcp.ToolsList`](docs/tools-list.md) — listing the tools an MCP server advertises.
- [Session providers](docs/session-providers.md) — externally-managed MCP session IDs.

## Error Contract

`Mcp.ToolsCall`, `Mcp.ToolsList` and a client invoked directly surface a closed error union via `InvokeError`s so `catches:` blocks have a stable code surface:

| Code | When |
| --- | --- |
| `ERR_MCP_TRANSPORT` | Network failure, non-2xx HTTP, unexpected Content-Type, child-process exit. An `Mcp.HttpClient` with `retry:` re-attempts a network failure and a 502/503/504 first. |
| `ERR_MCP_PROTOCOL` | Malformed JSON-RPC envelope (missing `jsonrpc`, neither `result` nor `error`). |
| `ERR_MCP_JSON_RPC_ERROR` | Server returned a JSON-RPC error envelope (`error.code`, `error.message`). |
| `ERR_MCP_TOOL_ERROR` | Server returned `isError: true` in the success envelope (soft tool failure). |
| `ERR_MCP_SESSION_INVALID` | HTTP-only: server rejected the session after the client's internal retry. |

A response with `isError: true` is converted to `ERR_MCP_TOOL_ERROR` so the success path never observes it — the `outputType` of `Mcp.ToolsCall` does not include an `isError` field.

## Cancellation

Every request honours its invocation's cancellation — a step `timeout:`, a cancelled run, an agent turn that is stopped. `Mcp.ToolsCall` and `Mcp.ToolsList` hand the invocation on to their client, and a cancelled request is aborted, the server is sent `notifications/cancelled` naming its request id, and the call rejects with `ERR_INVOKE_CANCELLED` (reported as `ERR_STEP_TIMEOUT` when a step's bound is what elapsed). Both transports behave the same way; a response the server sends after the cancellation is ignored.

## What is logged

`Mcp.StdioClient` logs its connection at `info` and **bridges the child server's stderr into records**, one per line — a stdio server owns a stream nothing can inject a logger into, so replacement is impossible and bridging is the sanctioned fallback.

The bridge **maps the server's own level**, so a line beginning `ERROR:`, `[warn]` or `WARNING -` becomes a record at that severity with the original spelling preserved in `severity_text`. That is what makes a server's `ERROR: connection lost` visible at the default threshold — exactly when it is needed. A line with no recognisable level token stays at `debug`.

Teardown reports two things that otherwise happen with nobody to tell, since teardown has no caller to throw to:

- the **SIGKILL escalation** when the server does not exit within `shutdownGraceMs` (`warn`) — a server ignoring `SIGTERM` is losing whatever it had not flushed;
- a **close failure** (`warn`), which is deliberately not rethrown so it cannot block shutdown.

## Out of Scope for v1

- `resources/*`, `sampling`, server notifications (including `notifications/prompts/list_changed`), roots — the client carries `tools/call`, `tools/list`, `prompts/list` and `prompts/get`.
- Per-tool typing of `structuredContent` (open shape in v1).
- Dynamic / rotating header values (future `headerProvider:` slot).
- Bidirectional / long-lived subscriptions exposed as kernel-level abstractions.
