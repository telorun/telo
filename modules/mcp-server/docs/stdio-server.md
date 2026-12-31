---
description: "Mcp.StdioServer — Telo.Service that owns an MCP SDK Server bound to stdin/stdout. One process, one client, one implicit session."
sidebar_label: Mcp.StdioServer
---

# `Mcp.StdioServer`

> Examples below assume `mcp-server` is imported as `Mcp`.

Owns an MCP SDK `Server` bound to a `StdioServerTransport` over the
controller's `stdin`/`stdout`. Designed for desktop clients (Claude Desktop,
Cursor, …) that spawn the server as a child process.

## Lifecycle

- `init()` — resolves every bundle ref in `tools:` / `resources:` / `prompts:`, validates entries (within-bundle and cross-bundle uniqueness), builds one SDK Server and registers each entry as a handler.
- `run()` — connects the SDK Server to a `StdioServerTransport`, mints a synthetic session UUID (so `request.session.id` is always defined for CEL inputs), and acquires a kernel hold via `ctx.acquireHold()` so the process stays up.
- Both return their effects, so unwinding closes the transport and then the SDK Server. The hold is disposed on its own once the connection has closed (see below) rather than waiting for the resource to unwind.

The connection closes, and with it the hold, when:

- **stdin ends** (the client closed the pipe) and every request read from it has been
  answered. Requests still running get **one second** to answer; what is left then is
  cancelled. With nothing running it closes at once.
- **stdout fails**, because the client is gone: at once, what is running cancelled.
- **stdin fails**, or a message is larger than 10 MiB: at once, with one `error` record, what is running cancelled.
- **the server stops** (`SIGTERM`, teardown): at once, also while a closed stdin is
  being waited out.

With nothing else holding it, the application then exits with code 0, also when
requests were cut or the client closed the pipe it read stderr from. One that serves something else too, such as HTTP, keeps running.

So a client that writes its requests and closes the pipe reads the answers of quick
tools:

```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"shell","version":"1"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_weather","arguments":{"city":"Warsaw"}}}' \
  | telo run ./telo.yaml
```

**A tool that takes longer than a second needs stdin kept open until its answer has
been read.** A client that spawns the server does that already.

## Schema

```yaml
kind: Mcp.StdioServer
metadata: { name: <ServerName> }
serverInfo:
  name: <advertised-server-name>
  version: <semver>
instructions: |                              # optional — primer for the client's LLM
  Free-form text surfaced on `initialize`.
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

The server advertises the `resources` and `prompts` capabilities only when the
matching array lists at least one bundle — see [Mcp.Resources](./resources.md)
and [Mcp.Prompts](./prompts.md).

### `instructions`

Optional free-form string carried on the SDK `Server`'s `instructions` option.
Compatible MCP clients (Claude Desktop, etc.) surface it to the LLM as system
context. Use it to teach the model what your server is, what its tools mean,
and how to use them — onboarding without requiring the LLM to call a separate
"help" tool first.

## Minimal example

```yaml
kind: Telo.Application
metadata: { name: MyStdioMcp, version: 1.0.0 }
imports:
  Mcp: oci://ghcr.io/telorun/mcp-server@<version>
targets: [!ref server]
---
kind: Mcp.StdioServer
metadata: { name: server }
serverInfo: { name: my-stdio-mcp, version: 1.0.0 }
tools: [!ref WeatherTools]
---
kind: Mcp.Tools
metadata: { name: WeatherTools }
entries:
  - name: get_weather
    description: Get current weather for a city.
    argumentsSchema:
      type: object
      properties: { city: { type: string } }
      required: [city]
    handler: !ref getWeather
    inputs: { city: !cel "request.arguments.city" }
    result:
      content:
        - { type: text, text: !cel "result.summary" }
---
kind: Telo.Value
metadata: { name: getWeather }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    properties: { city: { type: string } }
    required: [city]
value:
  summary: !interpolate "Sunny in ${{ inputs.city }}"
```

## One record per request

Each JSON-RPC request — `initialize`, lists and unknown methods included,
notifications not — is one unit of work. It is opened when the request is read and
ends when its response is handed to the transport, when the client cancels it
(`notifications/cancelled`) or when the connection closes, writing one
`mcp.server.operation` record; every line logged while it is served carries the
same `telo.unit.id`. While tracing is on the request is also a span named after
the method, plus the tool or prompt name when it matched a declared entry.

The record carries `mcp.method.name` for a served method, `gen_ai.tool.name` or
`gen_ai.prompt.name` when the name matched, `telo.unit.id`, `telo.unit.outcome`,
`telo.unit.duration`, `error.type`, the failure as `err`,
`telo.cancellation.reason` when it was cancelled, and what the handler added with
`Log.setUnitAttributes`.

| How it was answered | Outcome | Severity |
| --- | --- | --- |
| A result | `ok` | `debug` |
| Not at all: the client left before its answer (`telo.cancellation.reason: client-disconnect`) | `cancelled` | `info` |
| Not at all: cancelled by the client (`mcp request cancelled`), its id reused (`mcp request id reused`), or the server stopped (`mcp transport closed`) | `cancelled` | `debug` |
| An unknown method, tool, prompt or resource, or invalid params | `rejected` | `info` |
| A thrown error a `catches:` entry matched | `rejected` | `info` |
| A tool result with `isError: true` (`error.type: tool_error`, no `err`) | `rejected` | `info` |
| A throw nothing matched, an invalid result included | `rejected` for a coded error, `failed` otherwise | `error` |

## Differences from `Mcp.HttpEndpoint`

| Aspect             | `Mcp.StdioServer`                      | `Mcp.HttpEndpoint`                       |
| ------------------ | -------------------------------------- | ---------------------------------------- |
| Role               | `Telo.Service` (owns transport + run) | `Telo.Mount` (mounts on `Http.Server`)   |
| Lifecycle          | Lives until stdin ends and its requests are answered, one second at most | Sessions live until `Http.Server` closes |
| Sessions           | One implicit, synthetic UUID           | Per-client, header-routed                |
| SDK Server cardinality | One per process                    | One per session                          |
