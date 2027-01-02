---
description: "Ai.ToolProvider: the abstract every agent tool source implements (listTools + callTool, optionally toolRequiresApproval), and Ai.Tools, the built-in static-list provider wrapping any Telo.Operation, with typed caller context for its tools and a per-tool approval gate."
sidebar_label: Ai.ToolProvider
---

# `Ai.ToolProvider` & `Ai.Tools`

> Examples assume the alias `Ai` (this module).

## `Ai.ToolProvider`

`Ai.ToolProvider` is a `Telo.Abstract` (`extends: Telo.Mount`) — the single contract every source of agent tools implements. An [`Ai.Agent`](./ai-agent.md) *mounts* providers the same way an `Http.Server` mounts `Http.Api`s, then drives them through two runtime-instance methods. An [`Ai.Subagent`](./ai-agent.md#tools-of-its-own) mounts them too, for tools only it holds; what is said here of an agent holds for a run of such a subagent:

```ts
interface AiToolProviderInstance {
  listTools(): Promise<ToolDescriptor[]> | ToolDescriptor[]; // { name, description?, parameters }
  callTool(
    name: string,
    args: Record<string, unknown>,
    ctx?: InvokeContext,
    context?: Record<string, unknown>,
  ): Promise<unknown>;
  // Optional: the same call, with the tool's own result beside what the model is told.
  callToolWithOutput?(
    name: string,
    args: Record<string, unknown>,
    ctx?: InvokeContext,
    context?: Record<string, unknown>,
  ): Promise<{ output: unknown; result: unknown }>;
  // Optional: whether this call needs a decision before it runs.
  toolRequiresApproval?(
    name: string,
    args: Record<string, unknown>,
    context?: Record<string, unknown>,
  ): Promise<boolean> | boolean;
}
```

The agent calls `listTools()` to learn what to advertise to the model and `callTool()` to dispatch a model-requested call. `ctx` is the context of the call's `execute_tool` span, opened on the agent run's context: a provider hands it to whatever runs the tool, so cancelling the agent's turn stops the tool, and whatever the tool dispatches nests under the span. A provider that maps a tool's result into what the model sees implements `callToolWithOutput` too, so the agent can report the unmapped result as the stream part's `toolResult.output`; without it, the one value `callTool` returns is both. `context` is the agent's `context` input — data its caller passed for the tools to read, never shown to the model; a provider whose tools take none ignores it. A tool that ends because of that cancellation (`ERR_INVOKE_CANCELLED`) or suspends a durable run (`ERR_DURABLE_SUSPENDED`) ends the agent too, whatever its `onToolError` says. It never learns which concrete provider it has — so MCP, a static list, or a future OpenAPI/registry source all compose without the agent changing.

A provider that knows which of its calls are sensitive implements `toolRequiresApproval(name, args, context)`: `true` means the call needs a decision before it runs ([`Ai.Agent` → Tool approval](./ai-agent.md#tool-approval)). It is optional — a provider without it gates nothing itself — and it is only one of two sources: the agent mounting a provider can gate its tools by name (`toolProviders[].approval`) whatever the provider says, which is how the tools of a provider with no approval method of its own are gated. Either source gates a call; neither ungates what the other gates, and the provider is asked only when the agent's lists did not already gate the call. Throwing from it fails that call, as the tool throwing would, and the tool does not run. So does answering with anything but a boolean (`ERR_CONTRACT_VIOLATION`): a truthy string or a missing answer is never read as a decision either way.

`callTool` may return a plain value (written back to the model as plain JSON — a CEL value JSON has no form for in its plain encoding, such as a duration as `"5400s"` or a timestamp as RFC 3339 text in UTC), a string, or **multimodal content parts** — a `ContentPart[]` (`{ type: "text", text }` and/or `{ type: "image", data, mediaType }`). When a tool answers with content parts the agent carries them through the `tool` message untouched, so a vision tool can hand the model an image. An image part's `data` is raw bytes (`Uint8Array`, what a rasterizer/overlay tool result produces) or a base64 string; provider translation normalizes either to its wire shape.

A value is a content part **exactly when it satisfies [`Ai.ContentPart`](./ai-model.md#modality-lives-in-the-parts)** — for a media part: a `mediaType`, exactly one of `data` or `uri`, a `uri` that is absolute and not `data:`, and no key the shape does not declare. Anything else — a media-looking object with a relative `uri`, with both `data` and `uri`, or with an extra key — is data, and reaches the model as JSON text. So a value recognised as a part is never refused by the next model call's contract. Whether the model can *carry* the part is still its provider's answer.

**`tools` is a reserved key.** A provider declaration holding a top-level `tools` list states its complete, static tool list in `Ai.Tools`' entry shape (`name`, else the `tool` resource's name; `parameters`). `telo check` reads such a provider's tools to judge the [`textTools`](./ai-agent.md#text-tools) and tool selections of the agent or subagent mounting it — a tool no provider declares — so a provider of another shape must not declare a `tools` key. Arguments are judged against the advertised parameters when the agent first lists its tools, as is every provider without a `tools` key.

Implementing one: declare `extends: Ai.ToolProvider` (use `Self.ToolProvider` from inside `@telorun/ai` itself) and return an instance exposing `listTools`/`callTool`. Two ship today — `Ai.Tools` (below) and [`AiMcp.ToolProvider`](https://hub.telo.run/module/oci/ghcr.io/telorun/ai-mcp/).

## `Ai.Tools`

`Ai.Tools` is the built-in provider: a **static list** of tools, each wrapping a `Telo.Operation`. A task answers nothing, so it cannot be a tool. A `Telo.Sequence` (an operation with its own inputs and outputs) can wrap a multi-step pipeline — fetch → render → annotate → return an image — as one tool the model calls.

```yaml
kind: Telo.Value
metadata: { name: Multiplier }
inputType:
  kind: Telo.JsonSchema
  schema: { type: object, required: [a, b], properties: { a: { type: number }, b: { type: number } } }
value: { product: !cel "inputs.a * inputs.b" }
---
kind: Ai.Tools
metadata: { name: LocalTools }
tools:
  - tool: !ref Multiplier
    name: multiply
    description: Multiply two numbers.
    parameters:
      type: object
      additionalProperties: false
      required: [a, b]
      properties: { a: { type: number }, b: { type: number } }
```

### Fields

| Field         | Type                | Required | Purpose                                                                          |
| ------------- | ------------------- | -------- | -------------------------------------------------------------------------------- |
| `contextType` | type (`!ref`, or inline) | no  | The shape of the caller data the tools' `inputs:` read as `context` — see [Caller context](#caller-context). |
| `tools`       | array               | yes      | The tools, below.                                                                |

### `tools[]` fields

| Field         | Type                   | Required | Purpose                                                                          |
| ------------- | ---------------------- | -------- | -------------------------------------------------------------------------------- |
| `tool`        | ref (`Telo.Operation`) | yes | Any operation — `Telo.Value`, `Http.Client.Request`, `Sql.Selection`, another `Ai.Text`, a `Telo.Sequence` pipeline, … |
| `name`        | string                 | no       | Tool name the model sees. Defaults to the referenced resource name.              |
| `description` | string                 | no       | What the tool does (the model reads this).                                       |
| `parameters`  | JSON Schema            | yes      | The schema the model produces arguments against.                                 |
| `inputs`      | CEL object             | no       | Maps the model's `arguments`, and the caller's `context`, into the invocable's input. Omit to forward `arguments` verbatim. |
| `result`      | CEL                    | no       | Shapes the invocable's `result` into the value fed back — a string, or content parts (`{ type: "image", data: result.image, mediaType: result.mediaType }`) to hand the model an image. Omit to write the output as plain JSON. |
| `approval`    | boolean, or CEL        | no       | Whether a call to this tool needs a decision before it runs — see [Approval](#approval). Default `false`. |

By default the model's arguments forward straight to the tool — under the agent's `execute_tool` span context, so cancelling the turn cancels the tool — and the output is written back to the model as plain JSON.

Each call is dispatched through the kernel's traced dispatch, exactly as an `Http.Api` route dispatches its handler: the tool resource has its own dispatch span (nested under `execute_tool`, carrying any `x-telo-span-attribute` its contract marks) and emits its `<name>.Invoked` / `InvokeRejected` / `InvokeFailed` events like any other dispatch. `Ai.Tools` implements `callToolWithOutput`: the tool's result before `result:` is the stream part's `output`. The optional `inputs:`/`result:` mappings bridge invocables whose call shape differs from what the model produces:

```yaml
tools:
  - tool: !ref Greeter     # main({ target })
    name: greet
    parameters:
      type: object
      properties: { who: { type: string } }
      required: [who]
    inputs:
      target: !cel "arguments.who"              # model `who` → invocable `target`
    result: !cel "result.greeting"              # shape output into a string
```

Inside `inputs:`, the `arguments` variable is typed from the entry's `parameters` and `context` from the provider's `contextType`; inside `result:`, the `result` variable is typed from the invocable's declared output type when it has one (otherwise open). `parameters` is always declared explicitly — it is not derived from the invocable's `inputType`, because most invocables don't declare one.

### Caller context

A tool often needs something the model must not choose — the id of the turn it is serving, the signed-in user. The agent's caller passes that as the agent's `context` input, and a tool's `inputs:` mapping reads it as `context`, beside `arguments`. The provider declares the shape it reads once, as `contextType`:

```yaml
kind: Ai.Tools
metadata: { name: WorkspaceTools }
contextType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [turnId]
    properties:
      turnId: { type: string }
tools:
  - tool: !ref WriteFile
    name: write_file
    parameters:
      type: object
      required: [path, content]
      properties: { path: { type: string }, content: { type: string } }
    inputs:
      path: !cel "arguments.path"
      content: !cel "arguments.content"
      turnId: !cel "context.turnId"      # from the agent's caller, not the model
```

`contextType` takes the forms an `outputType` does — a `!ref` to a named `Telo.JsonSchema`, or an inline one. It does two things:

- **It types `context` inside `inputs:`.** `context.turnId` type-checks against it, and a misspelled field is `CEL_UNKNOWN_FIELD`. With no `contextType`, `context` is an empty object, so reading any field of it is `CEL_UNKNOWN_FIELD` at the mapping — caller data is declared before it is read.
- **It becomes part of every agent mounting the provider**, or listing a [subagent](./ai-agent.md#facts-from-the-application) that does. The agent's `context` input must satisfy it ([`Ai.Agent` → Caller context](./ai-agent.md#caller-context)), so a call that leaves `turnId` out is refused before the model is asked anything rather than failing inside a tool.

The model-visible `parameters` are unchanged: `context` never appears in what the model is told.

### Approval

`approval` says whether a call to the tool needs a decision before it runs: `true` for every call, or a CEL condition evaluated for each call. The expression sees what `inputs:` sees — `arguments`, typed from the entry's `parameters`, and `context`, typed from `contextType` — and must be a boolean:

```yaml
tools:
  - tool: !ref Transfer
    name: transfer
    parameters:
      type: object
      required: [amount, to]
      properties: { amount: { type: integer }, to: { type: string } }
    approval: !cel "arguments.amount > 100 || !context.trustedPayee"
  - tool: !ref DeleteAccount
    name: delete_account
    parameters: { type: object, properties: {} }
    approval: true
```

`telo check` types it like the mapping beside it: an argument the `parameters` do not declare is `CEL_UNKNOWN_FIELD`, a non-boolean result `CEL_TYPE_ERROR`, and `context.<field>` with no `contextType` `CEL_UNKNOWN_FIELD`. At run time an expression of undeclared type that produces something other than a boolean is `ERR_PREDICATE_NOT_BOOLEAN`, naming the tool's `approval` — a failure of that call, which does not run.

A gated call does not run until it is decided — by the agent's `approver`, or by the agent's caller after the run ends asking. What decides it, and how a run is resumed, is the agent's: [`Ai.Agent` → Tool approval](./ai-agent.md#tool-approval). An agent may gate further tools of this provider by name; it cannot ungate one this field gates. Because the list is declared, `telo check` holds those names to it: an agent's `toolProviders[].approval.include` naming a tool this provider does not declare — by its `name`, or by the name of the resource it references when it has none — is `REFERRER_RULE_VIOLATED` on the agent (rule `AGENT_APPROVAL_UNKNOWN_TOOL`, or `AGENT_STREAM_APPROVAL_UNKNOWN_TOOL` on `Ai.AgentStream`). Names are matched bare, before the entry's `prefix`. A [subagent's own entries](./ai-agent.md#tools-of-its-own) are held to the same.

### In the background

An agent's entry may let the model run some of a provider's tools in the background, by name: `toolProviders[].background`. Nothing changes for the provider. The argument the model asks with, `run_in_background`, is the agent's and never reaches the tool, its `inputs:` mapping or its `approval`. A tool that declares a parameter of that name keeps it and always runs in the foreground. A subagent's own entry has no `background`. See [Background tasks](./background-tasks.md).

## See also

- [`Ai.Agent`](./ai-agent.md) — the loop that consumes providers, and the [subagents](./ai-agent.md#subagents) that bring their own.
- [`AiMcp.ToolProvider`](https://hub.telo.run/module/oci/ghcr.io/telorun/ai-mcp/) — discover an MCP server's tools.
