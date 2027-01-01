---
description: "Ai.Agent: a tool-use loop over any Ai.Model. Tool providers, typed caller context, tool approval (gated calls, an approver, interrupt and resume), the recorded messages, the step budget (maxSteps/onMaxSteps/conclusionPrompt), onToolError, bounded tool results, background tasks, subagents (general ones and named Ai.Subagent specialists, with tools of their own, typed arguments, a guard, a checked answer), invocation inputs, the steps and the settled tool results."
sidebar_label: Ai.Agent
---

# `Ai.Agent`

> Examples assume aliases `Ai` (this module), `OpenAI` (`openai`), and `Http` (`http-client`). Substitute if you import under different names.

`Ai.Agent` is a `Telo.Operation` that runs a **tool-use loop** over any `Ai.Model`: it calls the model with a set of tools, executes whatever tools the model requests, replays the results, and repeats until the model produces a final answer (or a step cap is hit). The loop lives in the controller — not the provider — so it is provider-agnostic and every model call is observable in the returned `steps`, and every settled tool call in `toolResults`.

Tools come from one field, `toolProviders`: a list of references to any [`Ai.ToolProvider`](./ai-tool-provider.md). Both a static list ([`Ai.Tools`](./ai-tool-provider.md#aitools)) and runtime MCP discovery (`AiMcp.ToolProvider`, from `@telorun/ai-mcp`) are providers — the agent treats them uniformly.

```yaml
kind: Http.BearerToken
metadata: { name: openaiKey }
token: !cel "secrets.openaiApiKey"
---
kind: Http.Client
metadata: { name: openaiClient }
baseUrl: https://api.openai.com/v1
credential: !ref openaiKey
---
kind: Http.Request
metadata: { name: openaiRequest }
client: !ref openaiClient
---
kind: OpenAI.ChatModel
metadata: { name: Gpt4o }
model: gpt-4o-mini
request: !ref openaiRequest
---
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
---
kind: Ai.Agent
metadata: { name: Assistant }
model: !ref Gpt4o
system: "Use tools when helpful."
maxSteps: 8
toolProviders:
  - provider: !ref LocalTools
```

## Manifest fields

| Field           | Type            | Required | Purpose                                                                                  |
| --------------- | --------------- | -------- | ---------------------------------------------------------------------------------------- |
| `model`         | ref (`Ai.Model`)| yes      | The LLM that drives the loop.                                                            |
| `system`        | string or text parts | no  | Default system prompt — a string, or a non-empty list of text parts when one marks a [prompt-cache breakpoint](../README.md#prompt-caching). Runtime `inputs.system` wins. In this field a text part is exactly `{ type: text, text, cacheBreakpoint? }`; any other key is refused. |
| `options`       | object          | no       | Option overrides passed to the model each turn (merged under `inputs.options`).          |
| `maxSteps`      | integer         | no       | Max model turns. Default `8`. May be computed (`!cel "variables.maxSteps"`), resolved once at startup. |
| `onMaxSteps`    | `throw\|return\|conclude` | no | At the cap without finishing — see [When the step budget runs out](#when-the-step-budget-runs-out). Default `throw`. |
| `conclusionPrompt` | string (markdown) | no  | The final user message of the concluding call. Only with `onMaxSteps: conclude`; has a default wrap-up text. |
| `onToolError`   | `feedback\|throw`| no      | When a tool throws or the model names an unknown tool: `feedback` records it in `toolResults` (`error: true`, with the failure's `code` when it had one) and returns it to the model so it can recover, while the tools running beside it finish; `throw` aborts with the first failure and cancels the tools still running. A [call with broken arguments](#a-call-with-broken-arguments) is such a failure. Default `feedback`. A cancelled invocation and a durable suspension are not tool errors: they propagate either way. |
| `maxParallelTools` | integer ≥ 1 | no | How many of one model response's tool calls run at once — see [Tools run side by side](#tools-run-side-by-side). Default `4`. May be computed, resolved once at startup. |
| `maxBackgroundTasks` | integer ≥ 1 | no | How many [background tasks](./background-tasks.md) may run at once in a run. Default `4`. May be computed, resolved once at startup. |
| `maxToolResultBytes` | integer ≥ 1 | no | Bounds the text each tool result feeds the model — see [Bounded tool results](#bounded-tool-results). Unset: unbounded. |
| `toolProviders` | array           | no       | Tool sources — see below.                                                                |
| `subagents`     | object          | no       | Lets the model hand parts of its task to other runs of this agent — see [Subagents](#subagents). |
| `approver`      | object          | no       | What decides a tool call that needs a decision — see [Tool approval](#tool-approval).    |
| `resolver`      | object          | no       | Fetches referenced content for the model — see [Referenced content](#referenced-content). |
| `textTools`     | array           | no       | Tools fed from fenced blocks in the model's reply — see [Text tools](#text-tools). |

### `toolProviders[]`

| Field      | Type                  | Required | Purpose                                                       |
| ---------- | --------------------- | -------- | ------------------------------------------------------------- |
| `provider` | ref (`Ai.ToolProvider`)| yes     | A static list, MCP server, or any provider.                   |
| `prefix`   | string                | no       | Namespaces this provider's tool names (avoids collisions).    |
| `include`  | string[]              | no       | Allowlist of bare tool names to expose.                       |
| `exclude`  | string[]              | no       | Denylist of bare tool names.                                  |
| `approval` | `{ include?, exclude? }` | no    | Which of the entry's tools need a decision before they run — see [Tool approval](#tool-approval). |
| `background` | `{ include?, exclude? }` | no  | Which of the entry's tools the model may run in the background — see [Background tasks](#background-tasks). |

Tools are listed lazily on first invoke and cached. A name clash across providers that a `prefix` doesn't resolve is `ERR_AGENT_TOOL_COLLISION`; `telo check` reports it at each of the two tools (`REFERRER_RULE_VIOLATED`, rule `AGENT_TOOL_COLLISION`) where the providers declare them. So is a tool named `run_subagent` beside [`subagents`](#subagents), and one named like a [typed subagent](#typed-calls).

## Invocation inputs

| Field      | Type   | Required                          | Purpose                                                      |
| ---------- | ------ | --------------------------------- | ------------------------------------------------------------ |
| `prompt`   | string | exactly one of `prompt`/`messages`| Shorthand for `messages: [{ role: user, content: prompt }]`. |
| `messages` | array  | exactly one of `prompt`/`messages`| Full turns.                                                  |
| `system`   | string or text parts | no                  | Runtime system override, in either form (wins over manifest `system`). A text part here is read as a message's is. |
| `options`  | object | no                                | Per-call option overrides.                                   |
| `context`  | object | no                                | Data from the caller for the tools and the resolver to read — see [Caller context](#caller-context). Default `{}`. |
| `approvals` | array | no                                | Decisions on the tool calls `messages` leaves pending: `{ toolCallId, approved, reason? }` each. An `approvals` entry beside `prompt` is refused — see [Resuming](#resuming-a-run-that-ended-asking). |
| `providerState` | any | no                              | Opaque state a previous run returned as `providerState`; handed to the first model call. |

## Caller context

`context` carries data the caller knows and the model must not choose: the id of the turn being served, the signed-in user, a tenant. It is never sent to the model. Each mounted provider's tools read it in their `inputs:` mapping as `context` (see [`Ai.Tools`](./ai-tool-provider.md#caller-context)), and a provider says what it needs by declaring a `contextType`.

The agent's `context` input is typed by those declarations: it must satisfy the `contextType` of **every** provider under `toolProviders` that declares one, and the [resolver](#referenced-content)'s when it declares one; and, for its [subagents](#facts-from-the-application), what each named one and the providers it brings declare. A provider declaring none (an MCP provider, a static list reading no caller data) asks for nothing. An omitted `context` is `{}`, so an agent whose provider requires `turnId` must be called with it:

```yaml
- name: reply
  invoke: !ref Assistant
  inputs:
    prompt: !cel "inputs.prompt"
    context:
      turnId: !cel "inputs.turnId"
```

A call that does not satisfy them is `CONTRACT_INPUTS_MISMATCH` at its `inputs:` under `telo check`, and `ERR_INPUT_INVALID` when invoked — before any model call is made. With several declarations, declare each `contextType` open (no `additionalProperties: false`), since one value has to satisfy all of them. A provider the agent reaches only through a library's `resources:` input is not known to `telo check`; it is still enforced when the agent is invoked.

## Output

`{ text, usage, finishReason, limit?, steps, toolResults, messages, interrupt?, approvalRequests?, approvalDecisions?, providerState? }`:

- `text` — the model's final answer. On a run that [ends asking](#when-the-run-ends-asking) it is the text of the assistant turn that asked, often empty; a resumed run that ends asking again before making any model call returns an empty string.
- `usage` — token usage summed across every model call in the loop and in every [subagent](#subagents) beneath it. `cachedPromptTokens` (the part of `promptTokens` read from a cache), `cacheWritePromptTokens` (the part written to one) and `reasoningTokens` (the part of `completionTokens` spent reasoning) are summed the same way when the model reports them, and absent when no call did — absent is not zero.
- `finishReason` — from the final turn.
- `limit` — `max-steps` when the step budget ended the run (`onMaxSteps: return` or `conclude`); absent when the model finished on its own.
- `steps` — one entry per model call the run made, the answering and the concluding call included: `{ text, toolCalls, textCalls? }`, `textCalls` present when the agent declares [`textTools`](#text-tools). A run that [resumes](#resuming-a-run-that-ended-asking) pending calls adds no entry for them. A call's id is fixed when the model requests it — a model that supplies none gets a generated `call_<uuid>`, unique across runs — and its result's `toolCallId` and the replayed assistant message carry the same one. The number of entries is the run's `ai.agent.steps`.
- `toolResults` — one entry per tool call the run settled — ran, failed or was denied — including calls a previous run left pending, in the order they were recorded: `{ toolCallId, name, content, error?, code?, denied?, origin? }`, `code` being the failure's code when it had one, `origin: text` marking a [text call](#text-tools). A call run in the background has its task's outcome here, recorded when the task ended. A call still waiting has none and is listed in `approvalRequests`. `content` is what the model was told — a string, or **content parts** (`ContentPart[]`) when a tool answered with an image; the agent carries parts through to the model untouched rather than JSON-stringifying them. A failure is listed here with `error: true` (not swallowed), and a call that was decided against and never ran with `denied: true`. Empty when the run settled none.

- `messages` — every message the run appended to the conversation — see [The record](#the-record).
- `interrupt` / `approvalRequests` — set when the run ended with tool calls waiting for a decision — see [When the run ends asking](#when-the-run-ends-asking).
- `approvalDecisions` — what the approver answered, `{ toolCallId, name, decision, reason? }` per call it was asked about, in the order it answered; absent when it was never asked. It covers the run's own calls, never a [subagent's](#approval).
- `providerState` — opaque model state to pass back as the next run's `providerState`: the last state a model call produced, or the input `providerState` when no call produced one, absent when neither.

## Published reading

`resources.<agent>.accepts` is the held model's [`accepts`](./ai-model.md#accepts--what-a-model-takes-beside-text), so a caller can tell what media the agent takes — `[]` for text only — without knowing the provider behind it.

## Errors

The agent throws its own codes — `ERR_INVALID_INPUT`, `ERR_INVALID_REFERENCE`, `ERR_CONTRACT_VIOLATION`, `ERR_AGENT_MAX_STEPS`, `ERR_AGENT_UNKNOWN_TOOL`, `ERR_MODEL_TOOL_ARGUMENTS_INVALID`, `ERR_AGENT_TOOL_COLLISION`, `ERR_AI_SUBAGENT_TOOL_UNKNOWN`, `ERR_AI_STRUCTURED_OUTPUT_INVALID`, `ERR_AI_STRUCTURED_OUTPUT_REFUSED`, `ERR_AGENT_APPROVAL_UNKNOWN_TOOL`, `ERR_AI_BACKGROUND_TOOL_UNKNOWN`, `ERR_AI_TEXT_TOOL_UNKNOWN`, `ERR_AI_TEXT_TOOL_ARGUMENT_UNKNOWN`, `ERR_AI_TEXT_TOOL_ARGUMENT_MISSING`, `ERR_AGENT_APPROVAL_DECISION_INVALID`, `ERR_CONTENT_RESOLUTION_INVALID` — **and whatever its model, its `subagents.model`, its approver or its resolver throws**, unchanged: the kind declares `throws: { inherit: true }`, so their declared codes are part of the agent's own throw union. Every model raises the same [thirteen codes](../README.md#catching-a-models-errors), whichever provider it is. A `catch:` step or a route's `catches:` may name them, and a list with no catch-all must cover them (`UNCOVERED_THROW_CODE`) — one that names every code of an agent therefore names `ERR_AI_SUBAGENT_TOOL_UNKNOWN`, `ERR_AI_STRUCTURED_OUTPUT_INVALID` and `ERR_AI_STRUCTURED_OUTPUT_REFUSED` too. See [Ai.Text → Errors](./ai-text.md#errors) for a route that does.

The shape of the call — its messages and their content parts included, and a `tool` turn naming the call it answers by a non-empty `toolCallId` — is the declared input type's: a malformed literal is `CONTRACT_INPUTS_MISMATCH` under `telo check`, a malformed computed value `ERR_INPUT_INVALID` at dispatch; `ERR_INVALID_INPUT` is what the shape cannot state: both `prompt` and `messages`, or neither, and an `approvals` list that cannot be placed.

## Referenced content

The `resolver` field is [Ai.Text's](./ai-text.md#referenced-content), and `context` reaches it as it reaches the tools. A media part whose `uri` scheme the resolver lists is replaced, in what the model is sent and nowhere else, by the resolver's answer; any other `uri` reaches the model as written.

- The messages the run is given are resolved before the first model call; a tool result carrying such a part is resolved when its message joins the conversation.
- Each distinct `uri` is resolved once per run, at most `concurrency` at a time, whichever message or model call carries it — a reference repeated across turns, or a tool returning one the conversation already holds, is not fetched again. Nothing is kept across runs.
- `messages`, `toolResults[].content` and every streamed part keep the reference as written, so the conversation a caller persists never holds the fetched content.
- `maxToolResultBytes` bounds what a tool returns, not what its references resolve to: the resolver bounds the content it fetches.
- A resolver failure fails the run, whatever `onToolError` says — a tool result's included: it is not a tool failure. An answer that is not a part a caller may send is `ERR_CONTENT_RESOLUTION_INVALID`.

## When the step budget runs out

A run makes at most `maxSteps` model calls inside the loop. When that many pass and the model is still asking for tools, `onMaxSteps` decides:

- `throw` (default) — the invocation fails with `ERR_AGENT_MAX_STEPS`.
- `return` — the last turn is handed back as it stands: its text (often empty, since the model was asking for a tool) and its `finishReason`.
- `conclude` — the agent makes **one more** model call, beyond `maxSteps`, and returns its answer. That call declares the same tools — so the tool calls already in the conversation stay valid — but may not use one (`toolChoice: none`), and its last message is `conclusionPrompt` as a user turn. If the model returns a tool call anyway, or writes a text-tool block, it is not run and not recorded. The call is one more entry in `steps`, and its usage is in the total.

`return` and `conclude` both set `limit: max-steps` on the output, which is how a caller tells a budget-ended run from one the model finished — `finishReason` stays the model's own reason. A converged run carries no `limit`.

```yaml
kind: Ai.Agent
metadata: { name: Assistant }
model: !ref Gpt4oMini
maxSteps: 12
onMaxSteps: conclude
conclusionPrompt: |
  You are out of steps. Say what you finished, what is left, and the next step.
toolProviders:
  - provider: !ref WorkspaceTools
```

`conclusionPrompt` without `onMaxSteps: conclude` is refused by `telo check` (resource rule `AI_CONCLUSION_PROMPT_UNUSED`) and when the agent is created (`ERR_AI_CONCLUSION_PROMPT_UNUSED`): the prompt is only ever sent by the concluding call.

## Tool approval

A tool call can need a decision before it runs — a payment, a delete, anything a model should not do unreviewed. Such a call is **gated**: the agent does not run it until someone decides. The decision comes from the caller (a human, through `approvals`), or from an **approver** the agent names; with neither, the run ends asking.

### Which calls are gated

Two sources say so, and **either one gates a call** — neither ungates what the other gates:

- **The agent's entry**, by tool name: `toolProviders[].approval: { include?, exclude? }`, matched on bare tool names (before `prefix`) over the tools the entry exposes after its own `include` / `exclude`.

  | `approval`                    | Gated                                          |
  | ----------------------------- | ---------------------------------------------- |
  | absent                        | none                                           |
  | `{}`                          | every tool the entry exposes                   |
  | `{ include: [a, b] }`         | exactly `a` and `b` (`include: []` gates none) |
  | `{ exclude: [a] }`            | every exposed tool except `a`                  |

- **The tool's provider**, per call: an [`Ai.Tools`](./ai-tool-provider.md#approval) entry's `approval` is `true` or a CEL condition over the call's `arguments` and the caller's `context`. The provider is asked only when the name lists did not already gate the call.

```yaml
toolProviders:
  - provider: !ref BankTools          # its `transfer` tool gates itself above a limit
  - provider: !ref GithubMcp          # tools discovered at runtime
    approval: { exclude: [search_issues, get_file] }
```

**Prefer `exclude` for a provider whose tool list can change** (an MCP server): a tool it adds later is then gated until you list it, where an `include` list would let it run unreviewed. A name in `approval.include` that the entry does not expose is `ERR_AGENT_APPROVAL_UNKNOWN_TOOL` when the tools are assembled, before any model call. Over an `Ai.Tools` provider, whose tools are declared, `telo check` refuses it first: a name that is neither a tool's `name` nor, for a tool with none, the name of the resource it references is `REFERRER_RULE_VIOLATED` on the agent (rule `AGENT_APPROVAL_UNKNOWN_TOOL`, `AGENT_STREAM_APPROVAL_UNKNOWN_TOOL` on `Ai.AgentStream`) — matched bare, before any `prefix`. A provider that discovers its tools at runtime has no list to check, so there the runtime refusal is the only one. A name the entry's own `include` / `exclude` removes is refused earlier, by `telo check` (resource rule `AI_APPROVAL_NAME_FILTERED`) and when the agent is created (`ERR_AI_APPROVAL_NAME_FILTERED`). An unknown name in `approval.exclude` is ignored.

A gate that cannot be evaluated — its expression throws — is a failure of that call under `onToolError`; the tool does not run. So is a gate that answers with anything but a boolean, which is never read as "not gated": a tool's `approval` expression is refused with `ERR_PREDICATE_NOT_BOOLEAN`, and any other provider's answer with `ERR_CONTRACT_VIOLATION`.

### The approver

`approver` names one resource that decides every gated call of this agent, whichever source gated it:

| Field    | Purpose |
| -------- | ------- |
| `invoke` | Any operation or task — a `!ref` or an inline declaration. Called once per gated call. |
| `inputs` | CEL mapping into its input. Two bindings: `toolCall` — `{ id, name, arguments }`, `name` as the model saw it (prefix applied) — and `tool` — `{ name, description, parameters }`, `description` an empty string when the tool declares none. Checked against the target's `inputType` (`CONTRACT_INPUTS_MISMATCH`). |
| `result` | CEL mapping from its output, bound as `result` and typed by its `outputType`, to `{ decision, reason? }`. `decision` is `approve`, `reject` or `defer`. |

The caller's `context` and the conversation are deliberately not in scope in either mapping: an approver judges the call it is shown.

- **`approve`** — the tool runs exactly as an ungated call does.
- **`reject`** — the tool is never reached. The model is told the call was denied, with `reason`, exactly as when a human refuses it.
- **`defer`** — the call stays pending and the run ends asking, exactly as with no approver.

A model as the reviewer — a text completion with its own instructions:

```yaml
kind: Ai.Agent
metadata: { name: Assistant }
model: !ref Gpt4o
toolProviders:
  - provider: !ref GithubMcp
    approval: { exclude: [search_issues, get_file] }
approver:
  invoke:
    kind: Ai.Text
    model: !ref Gpt4oMini
    system: |
      You review tool calls an assistant wants to make. Answer with one word:
      approve, reject, or defer when a person should decide.
  inputs:
    prompt: !interpolate "Tool: ${{ toolCall.name }} — ${{ tool.description }}\nArguments: ${{ json(toolCall.arguments) }}"
  result:
    decision: !cel "trim(result.text) in ['approve', 'reject'] ? trim(result.text) : 'defer'"
```

The arguments shown to the reviewer are written by the model under review, so text injected into them that tells the reviewer to "approve" is an approval: a model reviewer narrows what runs unreviewed, it is not a guarantee.

Rules instead of a model — a sequence at the same slot:

```yaml
approver:
  invoke:
    kind: Telo.Sequence
    inputType:
      kind: Telo.JsonSchema
      schema:
        type: object
        properties:
          amount: { type: integer }
    steps:
      - name: verdict
        value: !cel "inputs.amount > 1000 ? 'reject' : inputs.amount > 100 ? 'defer' : 'approve'"
    outputs:
      decision: !cel "steps.verdict.result"
  inputs:
    amount: !cel "toolCall.arguments.amount"
  result:
    decision: !cel "result.decision"
```

An ask and, when it approves, the tool run it leads to hold **one** `maxParallelTools` slot back to back; asks for several gated calls run side by side up to that bound. An ask is not a step against `maxSteps`, and **the approver's own token usage is not counted** in the agent's `usage` — trace or log the approver itself to account for it. That holds for a [subagent's](#approval) calls too.

**A failed ask fails the run, whatever `onToolError` says.** The approver throwing, or a mapping failing to evaluate, propagates unchanged — its codes are part of the agent's throw union, so a route's `catches:` may name them — and cancels the calls running beside it. An answer that is not a decision — not an object, a `decision` outside the three, a `reason` that is not a string (`null` included), or any other key — is `ERR_AGENT_APPROVAL_DECISION_INVALID` (`data: { toolCallId, name }`). The gated tool is not run. On `Ai.AgentStream` the `message` parts already emitted leave the call pending, so the run can be [resumed](#resuming-a-run-that-ended-asking) once the approver is back; `Ai.Agent` returns nothing from a rejected run, so it is run again from its input. Cancelling the invocation cancels a running approver.

**The approver's target is resolved when a run starts**, before pending calls are settled and before the first model call: an `approver.invoke` that is not a usable reference fails every run, including one in which no call is gated.

### When the run ends asking

A gated call nobody decided — no approver, or it deferred — ends the run once the response's other calls have settled:

- `interrupt: approval`, with `finishReason: tool-calls`. Never beside `limit`.
- `approvalRequests` — the waiting calls (`{ id, name, arguments }`), in call order.
- `messages` — everything the run appended: the assistant turn that asked, and the results of the calls that did run.
- `providerState` — the last state a model call produced, or the input `providerState` when no call produced one.

No model call follows an interrupt.

### Resuming a run that ended asking

Invoke an agent again — any instance with the same tools — with the conversation and the decisions:

```yaml
- name: resume
  invoke: !ref Assistant
  inputs:
    messages: !cel "steps.load.result.messages"      # stored input messages + recorded `messages`
    approvals:
      - { toolCallId: !cel "inputs.toolCallId", approved: !cel "inputs.approved", reason: !cel "inputs.reason" }
    providerState: !cel "steps.load.result.providerState"
```

The pending calls are read from `messages`: when they end with an assistant turn followed only by tool messages and by user messages made only of [text call results](#text-tools), the pending calls are its tool calls with no tool message, then its text calls — derived again from the turn's text — with no result part. The tool calls settle first; no text call runs while one of them is still pending. They are settled before any model call, each by the first of:

1. **A decision in `approvals`.** `approved: true` runs the call, without judging it again and without asking the approver. `approved: false` does not run it: the model is told it was denied, with `reason`, and its `toolResults` entry is marked `denied: true`. A denial is not a tool error and ignores `onToolError`.
2. **The approver**, when the call is still gated and no decision was given.
3. **Another interrupt**, when the call is still gated and nobody decided. A pending call that is not gated simply runs.

An `Ai.AgentStream` whose caller holds its [background tasks](./background-tasks.md#holding-the-tasks-for-module-authors) and passes no `approvals` settles none of them: each is recorded as interrupted and never run.

**A human decision wins**: a call named in `approvals` never reaches the approver. And **an approval does not outlive the run** — nothing is remembered between invocations, so a call the approver approved whose tool did not finish is pending on the next run and is asked about again. A call whose tool message exists is never asked about again.

`ERR_INVALID_INPUT` — decided from the input alone, before anything runs — for a decision naming a call that is not pending, two decisions for one call, two pending calls sharing an id, and an `approvals` entry beside `prompt`.

**Resuming trusts `messages`.** The tool that runs, and the arguments it runs with, are the ones in the assistant turn you pass back — the agent has no memory of what it asked. Load the conversation from your own store, keyed by something the caller cannot forge, and take only the decision (`toolCallId`, `approved`, `reason`) from the request. A conversation echoed back by a browser would let its user rewrite the arguments they are "approving".

## The record

`messages` on the output is every message the run appended to the conversation, in the order it appended them: each assistant turn, each tool result, each notification that a background task ended, the final answer. **The input messages followed by `messages` is the conversation to persist and to pass to the next run** — after an interrupt and after an ordinary answer alike. (Called with `prompt`, the input is the one user message `{ role: user, content: <prompt> }`.)

A [text call](#text-tools)'s result is a text part of a user message following the turn, `{ type: text, text, kind: text-tool-result, toolCallId }`, so a replay is exact and a resume knows which text calls were answered. The end of a [background task](./background-tasks.md) is a text part of a user message too, `kind: task-notification` with `taskId` and `toolCallId`.

**What marks a failure.** A `tool` message whose call failed carries `error: true`, and so does the text part of a failed [text call](#text-tools), a call recorded as [interrupted](./background-tasks.md#holding-the-tasks-for-module-authors) included. A denied call carries none.

**Text calls of a reply.** An assistant turn whose reply held [text calls](#text-tools) records them in `textCalls`, apart from `toolCalls`: each `{ id, name, arguments }` with the arguments as evaluated, or `{ id, name, argumentsError }` where they could not be. A reply that ends the run, the concluding one included, records none, so a fence in it was never a call.

No model is sent `error` or `textCalls`.

The record is append-only, so tool messages are in completion order, and a call approved on a later run lands after its siblings. That is fine to store as it is: whenever the agent builds a model request it puts the results of each assistant turn's calls directly after that turn, in call order, and then the results of its text calls, wherever they were recorded — ahead of any notification or message recorded between them.

The request is also marked for the model's [prompt cache](../README.md#prompt-caching): the record never is.

## A call with broken arguments

A model that asks for a tool with arguments that are not a JSON object has still answered, and the answer is billed, so it reports the call with `argumentsError` in place of `arguments` rather than raising. The agent answers it as a failed call and never runs it:

```json
{"toolCallId":"call_3","name":"write_file","content":"Error: the arguments of 'write_file' are not valid JSON: Unterminated string in JSON at position 5123. The call did not run. Make it again: whole, and shorter if it was cut off.","error":true,"code":"ERR_MODEL_TOOL_ARGUMENTS_INVALID"}
```

- **A cut-off reply.** The last call of a reply whose `finishReason` is `length` or `content-filter` is treated the same even where its arguments parse, since they may be cut short: its `argumentsError` is `cut off before the reply was complete`. The calls before it run.
- **Nothing judges it.** No decision is asked, no subagent starts (so `maxPerRun` is not counted) and no background task starts. The valid calls beside it run.
- **The record** keeps the call with `argumentsError`, so a resumed run does not run it either.
- **`onToolError: throw`** fails the run with `ERR_MODEL_TOOL_ARGUMENTS_INVALID` (`data: { tool }`), after the reply's usage was counted.
- **Each broken reply is a step**, so `maxSteps` ends a model that never gets it right.

## Text tools

A JSON tool call carries its arguments as one JSON object, so a model writing a file or an edit through one escapes every newline, quote and backslash. `textTools` lets it write them as **fenced blocks in its reply** instead — raw text, never decoded — which the agent gathers into an ordinary call of one of its tools:

```yaml
textTools:
  - tags: [telo-edit, telo-file]
    tool: apply_changes
    arguments:
      changes: !cel >-
        blocks.map(b, b.tag == 'telo-edit'
          ? { 'path': b.attributes.path, 'patch': b.body }
          : { 'path': b.attributes.path, 'content': b.body })
```

````
```telo-file path=apps/orders/tests/create.yaml
kind: Telo.Sequence
metadata: { name: createOrder }
```
````

| Field | Purpose |
| --- | --- |
| `tags` | The fence tags the entry collects, each `^[a-z][a-z0-9-]*$`, each listed by one entry only. A fence whose tag no entry lists is ordinary text. |
| `tool` | The tool called, by the name the model is told — the provider entry's `prefix` included. |
| `arguments` | The call's arguments: literal keys, each value CEL over `blocks` — the reply's blocks with the entry's tags, in reply order, each `{ tag, attributes, body }` (`attributes` a map of strings, `body` a string). |

**The blocks.** A block opens with a fence at column 0 — three or more backticks, a tag, then `name=value` attributes separated by spaces (a value holds no space and no quote) — and closes on a line of only backticks (trailing spaces or tabs allowed), at least as many as the opener. A shorter backtick line inside is body, and so is everything up to the closing line, its final newline included. A fence that is not inside another fence opens a block, so a model shows a listed tag as an example by wrapping it in a longer fence of another info string (` ````text `). A fence that never closes is incomplete. An attribute must be exactly `name=value`; a fence whose first word is a listed tag but whose attributes do not read that way (`path="a.yaml"`, a tab for the space) is never silently text: it fails its entry's call with the offending token and the rule, and no block of the reply runs — the same all-or-nothing as a reply cut off inside a block, through `onToolError` like any failed call.

**One call per entry per reply.** An entry gathers every block of its tags in a reply into **one** call, and yields none when the reply holds none — a tool acting per block takes a list. Everything after `arguments` is the tool's own: its provider's `inputs:` mapping (so `context` reaches it), its `approval:` (one decision for the whole set), its `result:` rendering and `maxToolResultBytes`. A value of `arguments` that fails to evaluate — a block missing an attribute the mapping reads — fails the call with the evaluation error, and the tool is not dispatched.

**The loop.** After each reply the agent runs its JSON tool calls, all of them settled, then its text calls: one per entry whose tags the reply holds, ordered by each entry's first block, **one at a time**, so each sees the effects of the JSON calls and of the text calls before it (`maxParallelTools` does not apply). Each goes through the dispatch a JSON call takes — approval, the `execute_tool` span, cancellation, `onToolError`, the result bound. Under `onToolError: feedback` a failed call stops the reply's later text calls, which are answered as not run; under `throw` the run raises. A reply with blocks is followed by another model call: the assistant message is replayed as the text the model wrote, then one user message carries the JSON calls' results first and one text part per text call. The run ends, as before, on a reply with no tool calls and no blocks.

Each text call's result is headed by its tool and the blocks it carried, then the tool's own rendering:

```
apply_changes (telo-edit path=apps/orders/telo.yaml, telo-file path=apps/orders/tests/create.yaml):
wrote apps/orders/telo.yaml, apps/orders/tests/create.yaml
```

**A reply that ends inside a listed block** runs none of its blocks, whatever its `finishReason`, since the change set they form is incomplete; its JSON calls still run. The next call is told:

```
the reply ended inside telo-file path=apps/orders/tests/create.yaml before its closing fence; no block of this reply was run. Send the change again in smaller blocks.
```

**Approval and resume.** A text call is gated, approved, deferred and interrupted exactly as a JSON call is. No text call runs while a JSON call of its reply is pending, and the first text call that waits ends the run with the later ones not run, so the answered text calls are always a prefix of the reply's. A text call's id is a content address — `block_` plus a name-based UUIDv8 over SHA-256 (RFC 9562 §B.2) of the RFC 8785 canonical JSON `{ text, tool, tags, arguments }`: the assistant message's text, the tool name, the entry's tags sorted, the evaluated arguments (`null` when they failed) — so a resumed run rebuilds it from `messages` alone and `approvals` may name it. An entry whose `arguments` changed between the interrupt and the resume derives another id, so its decision is refused as not pending (`ERR_INVALID_INPUT`, listing the pending ids) and arguments nobody saw do not run.

**The record.** The assistant message holds the reply's calls in `textCalls` — see [The record](#the-record). `steps[i].textCalls` lists the reply's text calls, `{ id, tool, blocks: [{ tag, attributes }], ok }`, `ok` true when the call ran and succeeded in this run (a withheld reply is one entry naming the open block, `ok: false`). `toolResults` lists each answered text call with `origin: text` and its `id` as `toolCallId`, `content` the result as told. In `messages` each result is a `kind: text-tool-result` text part, marked `error: true` when the call failed.

**What `telo check` refuses.** A provider declaration holding a top-level `tools` list is read as its complete static tool list (the key [`Ai.ToolProvider` reserves](./ai-tool-provider.md)); against it `telo check` refuses a `tool` no provider declares, by the name the model is told after the entry's `include`, `exclude` and `prefix` (`AI_TEXT_TOOL_UNKNOWN`, only when every provider is static), an argument that tool's `parameters` refuse — absent from `properties` while `additionalProperties` is `false` and no `patternProperties` is declared (`AI_TEXT_TOOL_ARGUMENT_UNKNOWN`) — a parameter it lists as `required` left unmapped (`AI_TEXT_TOOL_ARGUMENT_MISSING`), and a tag listed by two entries (`AI_TEXT_TOOL_TAG_DUPLICATE`); a tag twice in one entry is a schema violation. The two argument checks judge a tool only once every provider is static and one of them advertises it, and a schema with `patternProperties` accepts any key. When the agent first lists its tools it refuses, over every provider's advertised schema, an unknown tool (`ERR_AI_TEXT_TOOL_UNKNOWN`), an argument the schema refuses — absent from `properties`, matched by no `patternProperties`, under `additionalProperties: false` (`ERR_AI_TEXT_TOOL_ARGUMENT_UNKNOWN`) — and a required parameter left unmapped (`ERR_AI_TEXT_TOOL_ARGUMENT_MISSING`); the tag rule is refused again at creation (`ERR_AI_TEXT_TOOL_TAG_DUPLICATE`).

## Tools run side by side

When one model response asks for several tools, the agent runs them concurrently, up to `maxParallelTools` (default `4`). Calls start in the order the model asked for them; the model is given their results **in that same order**, whatever order they complete in. `toolResults` lists them in the order they were recorded — completion order, the order of their tool messages in `messages` — so match a result to its call by `toolCallId`, never by position.

```yaml
maxParallelTools: 1
```

`1` runs one call at a time, in call order. Set it when the tools of one response depend on each other's side effects — a write the next call reads back, two edits of one file. Tools that only read, or that touch separate things, need nothing.

What a failure does to the calls beside it follows `onToolError`:

- **`feedback`** — the failed call becomes an error result; the calls running beside it finish, and the model sees every result.
- **`throw`** — the first failure cancels the calls still running (each observes the cancellation through its invocation context), no further call starts, and the run rejects with that failure.

Cancelling the invocation cancels every running tool. A tool that suspends a durable run does not cancel the tools beside it: they finish, no further one starts, and the suspension is then raised.

## Background tasks

`background: { include?, exclude? }` on a `toolProviders[]` entry lets the model start a slow tool and go on: the call is answered at once, and the model is told of its end before its next call. The run waits for its tasks before it returns, and a failed one is an entry of `toolResults` with `error: true`. See [Background tasks](./background-tasks.md).

## Bounded tool results

`maxToolResultBytes` caps the UTF-8 bytes of text each tool result passes to the model, so one oversized reply (a large file, a long log) cannot fill the agent's context window. It applies to every tool whatever provider serves it — an `Ai.Tools` entry and an MCP tool alike — and to error results (`Error: …`) as well as successful ones. Only text is measured:

- a **string** result longer than the limit keeps its longest prefix of whole characters within the limit;
- a **content-part** result counts its text parts in order: the part the limit falls in is cut at a character boundary and every later text part is dropped; media parts (images, audio, files) are neither counted nor cut and keep their positions;
- a result within the limit is passed through unchanged.

A cut result is followed by the marker, exactly:

```
[truncated: <omitted> of <total> bytes cut; a tool result passes at most <limit> bytes to the model]
```

(decimal byte counts over the text) — on its own line after the kept text for a string result, or as a final text part for a part result. The marker says what was cut, never how to get the rest: telling the model how to page through a particular tool belongs in the agent's own system prompt. The bound is per agent rather than per tool, because what it protects is the agent's context. `toolResults` records the bounded `content` — what the model saw — and [`Ai.AgentStream`](./ai-agent-stream.md#tool-results)'s `output` keeps what the tool returned whole.

```yaml
kind: Ai.Agent
metadata: { name: Assistant }
model: !ref Gpt4oMini
maxToolResultBytes: 32768
toolProviders:
  - provider: !ref WorkspaceTools
```

## Subagents

`subagents` lets the model hand parts of its task to other runs of this agent. `{}` is complete:

```yaml
kind: Ai.Agent
metadata: { name: assistant }
model: !ref model
subagents: {}
toolProviders:
  - provider: !ref workspaceTools
```

The model gains a `run_subagent` tool. A **subagent** is the same loop run again with a fresh conversation, a prompt the model writes and this agent's tools — the same providers, prefixes and filters, nothing listed twice. A [named subagent](#named-subagents) may bring [tools of its own](#tools-of-its-own), which this agent need not hold. It answers its caller with one text. The caller's `messages`, `steps` and `toolResults` hold only the call that started it and that answer, which keeps the subagent's lookups out of the caller's context. It works the same on [`Ai.AgentStream`](./ai-agent-stream.md#subagents), which also reports every step of a subagent while it works; here only `usage` and `toolResults` show the run.

| `subagents` key | What it sets | Omitted |
| --- | --- | --- |
| `model` | The model subagents run on, an `Ai.Model` or an `Ai.ModelStream`, with its own options only. | The agent's, with the run's `options`. |
| `system` | Their system prompt. | The run's own. |
| `maxSteps` | Model calls a subagent may make before it has to answer. | The agent's `maxSteps`. |
| `tools` | `{ include?, exclude? }`: which of the agent's tools the subagents it starts are given. | All of them. |
| `maxPerRun` | How many subagents one run may start, at every depth together. | `10` |
| `maxDepth` | How many levels of subagents there may be. | `3` |
| `types` | The [named subagents](#named-subagents) the agent's model may start. | None. |

`maxSteps`, `maxPerRun` and `maxDepth` are integers of at least 1, and may be computed, resolved once at startup.

**When to declare an `Ai.Agent` as a tool instead.** A subagent works in the foreground, asks this agent's `approver` and ends with the run that started it. Mount an `Ai.Agent` through [`Ai.Tools`](./ai-tool-provider.md#aitools) when the work should go on in the background (`background` on its entry), when it needs an approver, a resolver or limits of its own, or when its steps should stay out of an `Ai.AgentStream`'s stream. Such an agent is not a subagent: it starts a run of its own at depth 0, with its own `subagents`, and its usage is not in this run's.

### What the model is offered

| `run_subagent` argument | Meaning |
| --- | --- |
| `description` | A label of a few words for the task, shown to people. A call without it still runs. |
| `prompt` | Required. The whole task: the subagent sees nothing of the conversation. |
| `subagent_type` | One of the [named subagents](#named-subagents) without `parameters` the run may start; present only when there is one. Omitted: a **general** subagent. |
| `tools` | Narrows the subagent to these of the caller's tools. Omitted: every tool it can have. `[]`: none. |

The tool's description tells the model that a subagent sees nothing of the conversation, cannot ask a person for approval, and that several started in one reply run side by side. For each named subagent the model reads its name, its `description` and its tools — never its `system` or model. The tools are worked out for the run that would start it: the names, when a selection in force has an `include`; otherwise `all of yours`, `all of yours except …` or `none`. `run_subagent` counts as one of them, so at the depth limit an unrestricted subagent reads `all of yours except run_subagent`. One with [tools of its own](#tools-of-its-own) reads `its own, and all of yours` or `its own`; their names are never told, since the calling model can neither call nor grant them.

A named subagent with [`parameters`](#typed-calls) is a tool of its own beside `run_subagent`, named as it is listed, with the same words about its tools.

The model picks general and named subagents alike; there is no switch that turns the general one off. To have only the named ones used, say so in the agent's `system`, and write `subagents.system`: a subagent otherwise inherits the run's prompt, **an instruction to delegate included**.

A call whose `prompt` is missing or blank, whose `subagent_type` is not in the run's listing, or whose `tools` is not a list of names that subagent may be given, starts nothing, and neither does a call to a typed subagent whose arguments its `parameters` refuse. It does not count towards `maxPerRun`. That call, and one past `maxPerRun`, is answered with an error result whatever `onToolError` says, and never throws:

```
Error: 'prompt' is missing or blank.
Error: no subagent type "reviewer". Types: researcher, checker. Leave 'subagent_type' out for a general subagent.
Error: 'tools' must be a list of tool names. Tools this subagent may use: wikipedia_lookup, run_subagent.
Error: no tool "save_note". Tools this subagent may use: wikipedia_lookup, run_subagent.
Error: the arguments of 'build_page' are not valid: missing required property 'brief'.
Error: the limit of 6 subagents is reached, so this one was not started and no other can be. Go on without it, and say in your answer what is left undone.
```

A run with no named subagents answers a `subagent_type` with `This run has no named subagents: leave 'subagent_type' out.`

### Named subagents

An `Ai.Subagent` is a specialist written once: what it is for, its own instructions and, optionally, a model, a step limit, tools, typed arguments, a guard, a shape for its answer and named subagents of its own.

| `Ai.Subagent` key | Purpose |
| --- | --- |
| `description` | Required, not blank. What it does and when to use it; the calling model picks by it. |
| `system` | Its whole system prompt. |
| `model` | An `Ai.Model` or `Ai.ModelStream`, streaming or not on either agent. |
| `maxSteps` | Model calls it may make before it has to answer. |
| `tools` | `{ include?, exclude? }` of the starting run's tools: which ones it inherits. |
| `toolProviders` | Tools it holds whoever starts it — see [Tools of its own](#tools-of-its-own). An entry takes the [agent's keys](#toolproviders) but `background`. |
| `textTools` | [Text tools](#text-tools) over its own tools — see [Text tools of its own](#text-tools-of-its-own). |
| `parameters` | JSON Schema of the arguments the calling model gives. Makes the subagent [a tool of its own](#typed-calls). |
| `contextType` | What its `prompt` and `guard` read of the caller's `context` — see [Facts from the application](#facts-from-the-application). |
| `prompt` | Its first message, written over `arguments` and `context`. |
| `guard` | `{ invoke, inputs? }`: what may [refuse a start](#the-guard). |
| `structuredOutput` | `{ schema, repairs? }`: the [shape its answer must have](#a-typed-answer). |
| `result` | What the calling model reads of its answer: CEL over `result`, the answer's text, or the value under `structuredOutput`. Text, a content part or a list of them, or any other value, written as JSON. |
| `types` | The named subagents it may start: its **children**. |

It is unfinished on purpose. Its approver and limits come from the agent whose model starts it, so it has no `approver`, `maxDepth` or `maxPerRun`, and it cannot be invoked by itself. Its `prompt`, `guard.inputs`, `result` and the `arguments` of its `textTools` are evaluated at each start; any other expression once, when it is created.

An agent lists the ones its model may start under `subagents.types`, each under the name the model picks it by. An entry holds the subagent, by `!ref` or declared in place, and may select tools for it:

```yaml
kind: Ai.Agent
metadata: { name: assistant }
model: !ref model
subagents:
  maxPerRun: 6
  maxDepth: 2
  tools: { exclude: [save_note] }
  types:
    researcher: { subagent: !ref researcher }
    writer:
      subagent:
        kind: Ai.Subagent
        description: Saves a finished text as a note and answers with its file name.
        system: You save the text you are given as one note. Change nothing in it.
      tools: { include: [save_note] }
toolProviders:
  - provider: !ref workspaceTools # wikipedia_lookup and save_note
---
kind: Ai.Subagent
metadata: { name: researcher }
description: Looks one topic up and reports what it found with its sources.
system: You research one topic. Report only what you looked up, each fact with its source.
model: !ref smallModel
maxSteps: 12
tools: { include: [wikipedia_lookup] }
```

A name matches `^[A-Za-z][A-Za-z0-9_-]{0,63}$`. It belongs to the listing, not to the subagent, so two libraries that both export a `researcher` are listed under two names. A subagent that lists itself, or one that started it, is refused as any reference cycle is (`DEPENDENCY_CYCLE`).

### Settings

`system`, `model` and `maxSteps` come from the subagent when it writes them, else from `subagents`, else from the agent. A child never takes its parent's, so what a subagent runs with does not depend on who started it — only the tools it inherits do.

| Setting | The subagent writes it | The subagent leaves it out |
| --- | --- | --- |
| `system` | It is the whole system prompt, in place of the run's own and of `subagents.system`. | `subagents.system`, else the run's own: the `system` in force, a caller's included, and the system messages that open a caller's `messages`. |
| `model` | That model, with its own options only. | `subagents.model`, else the agent's model with the run's `options`. |
| `maxSteps` | That number. | `subagents.maxSteps`, else the agent's. |

**A subagent prompt replaces the run's own**, so a rule every run must follow — "never quote prices" — is written again in `subagents.system` and in each named subagent's `system`. Every subagent's prompt, at every depth, ends with this note:

```
You are a subagent. Your task is the message below; your reply goes to the agent that started you, not to a person. Call only the tools you are given, even if the instructions above name others. You cannot ask a person for approval.
```

`resolver`, `approver`, `onToolError`, `maxToolResultBytes`, `maxParallelTools` and `maxBackgroundTasks` are the agent's, the last two counted for each subagent's own run. The caller's `context` reaches a subagent's tools unchanged.

### Which tools a subagent gets

A subagent holds the [tools it brings](#tools-of-its-own) and those it inherits: at most the tools of the run that starts it. The manifest grants them; the calling model can neither add to them nor take its own tools away from it.

| Selection | Chooses from |
| --- | --- |
| `subagents.tools` on the agent | The agent's tools. |
| `tools` on the subagent | The starter's tools. |
| `tools` on the entry listing it | Everything: its own and the starter's. |
| The `tools` argument of `run_subagent` | The calling model's own tools. |

The first three narrow what it inherits, in this order, each by the names the model sees, a provider entry's `prefix` included:

1. `subagents.tools` on the agent — the application's default for the subagents **the agent itself** starts. It is not applied again below them.
2. The subagent's own `tools` — what its author says it needs.
3. The entry's `tools` — what whoever lists it says.

`include` keeps exactly those names, `exclude` drops those. Each selection narrows what is left, with one exception: **an `include` on the entry is the whole answer**, and the others are not consulted. So the application has the last word on every subagent its agent starts. A tool it withholds comes back only where an entry of its own grants it, as for the `writer` above — and what that subagent starts may then hold it too; to stop it there, leave `run_subagent` out of the same `include`. A subagent never inherits a tool its starter lacks: one whose entry includes `save_note`, started by a run that was not given it, does not hold it. The call's own `tools` narrows further.

A listed subagent whose own `include` names a tool that `subagents.tools` withholds is refused until its entry settles it, with `tools: { include: [...] }` to grant it or `tools: { exclude: [...] }`. A child's `include` is not refused for that, since the tools of the subagent that starts it already bound it — so **a subagent with children names in its own `include` every tool they need**.

**Every name in a selection that is consulted must be a tool of the agent** — or, in an entry's `tools` and below it, one the subagent brings — in `include` and in `exclude` alike: a wrong name is refused and never means "none". A subagent's own `tools` is not consulted, and so not checked, where its entry has an `include`; its children's always are. `run_subagent` is a name like the others in a subagent's and an entry's `tools`. In every selection it stands for all the subagents a run may start, typed ones included. `subagents.tools` may not name it (`SCHEMA_VIOLATION`): `maxDepth` says it for every subagent.

### Tools of its own

A subagent may hold tools the agent does not, so the agent's own model never sees them, or knows of them only as `its own`:

```yaml
kind: Ai.Subagent
metadata: { name: noteKeeper }
description: Records a decision in the project's notes. Tell it what was decided and why.
system: You keep a project's notes. Write each note whole.
tools: { include: [] }
toolProviders:
  - provider: !ref noteTools
```

- `toolProviders` alone means its own tools and all of the starter's. `tools: { include: [] }` beside it means only its own.
- An own tool always runs in the foreground: the subagent's run would wait for it anyway.
- **The application keeps the last word.** The entry's `tools` selects among the own tools too: an `include` is the exact set, so a tool a later version of a library adds is not given, and `exclude` takes one away. It does not reach the own tools of that subagent's children; `maxDepth` cuts those off. Listing a library's subagent grants the tools it brings, as mounting a library's agent does.
- Its children receive from everything it holds, its own tools included.

**One name, one tool.** An own tool named like an inherited one is refused, as two providers of one agent are. Take the inherited one away with `tools: { exclude: [...] }` on the subagent, or, for a subagent you cannot edit, with `subagents.tools: { exclude: [...] }`, which takes it from every subagent — for one further down, with `tools: { exclude: [...] }` on your entry above it; or keep both with a `prefix` on either provider entry. Once the inherited one is taken away, that name in an entry's `include` means the own tool. A library's subagent that brings all it needs writes `tools: { include: [] }` and never collides, whatever the entry listing it says. `run_subagent` and `cancel_task` are the names of tools the agent adds, so no own tool may take them.

**Approval.** Whoever writes the subagent says which of its own tools need a decision, with `approval` on the provider entry or on the tool; the [`approver`](#approval) of the agent running it decides, and without one the call is denied. An application can take a library's ungated tool away with its entry's `tools`, but it cannot gate it.

Own providers are listed when the subagent first starts. A tool server that cannot be reached then fails that call, not the agent, and is asked again at the next start.

### Typed calls

A subagent with `parameters` is offered as a tool named by its key under `types`, taking exactly those arguments in place of a `description` and a `prompt`:

```yaml
kind: Ai.Subagent
metadata: { name: pageBuilder }
description: Writes or corrects one page of the website, with its styles.
system: You write one page of a website as plain HTML and CSS, each file whole with write_file.
toolProviders:
  - provider: !ref siteWritingTools
parameters:
  type: object
  additionalProperties: false
  required: [page, brief]
  properties:
    page: { type: string, description: "The page's file, for example index.html." }
    brief: { type: string, description: What the page must hold and what to correct. }
prompt: !interpolate "The page: ${{ arguments.page }}\nThe brief: ${{ arguments.brief }}"
```

`prompt` writes the first message the subagent reads. Without it, a typed subagent is sent its arguments as JSON and any other the calling model's `prompt`. In a subagent without `parameters`, `arguments` holds that one member, so `prompt` can add to what the model wrote. An argument `parameters` does not declare is `CEL_UNKNOWN_FIELD`, in `guard.inputs` too.

A typed subagent cannot be narrowed by its caller: only `run_subagent` takes `tools`. Its name shares the agent's tool names, so it is refused where a tool has it (`AGENT_TOOL_COLLISION`).

### Facts from the application

What a subagent must know and the calling model must not choose — whose conversation this is, what the person wrote — comes from the caller's [`context`](#caller-context). `contextType` declares what `prompt` and `guard` read of it; without one, reading a member is `CEL_UNKNOWN_FIELD`:

```yaml
contextType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [conversation, request]
    properties:
      conversation: { type: string }
      request: { type: string }
prompt: !interpolate "The person wrote: ${{ context.request }}\nThe brief: ${{ arguments.brief }}"
```

The values appear neither in the tool's parameters nor in the recorded call. The agent's `context` must satisfy them:

- those of every subagent under `subagents.types`, a library's included, and of the providers it brings: `CONTRACT_INPUTS_MISMATCH` under `telo check`, `ERR_INPUT_INVALID` when the agent is called;
- in the same way, those of the subagents two and three levels down that could start: `maxDepth` and `maxPerRun` reach their level, and every entry above them admits `run_subagent`. One that can never start asks for nothing;
- those of the fourth level and deeper, and of any below a limit computed at run time, only when the agent is called: `ERR_INPUT_INVALID`, before any model call.

### The guard

`guard` runs before each start and refuses it by throwing, as the guard of an `Http.Server` mount refuses a request. `invoke` is any operation or task; `inputs` maps the call's `arguments` and the caller's `context` into its input:

```yaml
guard:
  invoke: !ref requireApprovedPlan
  inputs: { conversation: !cel "context.conversation" }
```

A start goes in this order: the arguments are checked, then `maxPerRun`, then the guard runs, `maxPerRun` is read again as the start is counted, the own tools are listed, the prompt is written, and the subagent runs. So a refused start calls no model and does not count. **A guard should decide and change nothing**: guards of one reply run side by side, and one may pass for a start the limit then refuses.

The refused call is a tool error with the thrown `code`. Under `onToolError: feedback` the model reads only the message, so put what it should do next there; under `throw` the code leaves the agent unchanged:

```
Error: The person has not approved the plan yet. Show it and ask.
```

Starting a subagent takes no `approval`; a guard can read a recorded one.

### Text tools of its own

Text tools come with the tools they drive. A subagent with `toolProviders` uses its own `textTools`, which name tools of its own providers only, and has none when it writes none. Any other subagent uses those of the run that starts it, and `textTools: []` gives it none.

### Depth

The run a caller starts is at depth 0, and a subagent is one deeper than the run that started it. A subagent is offered `run_subagent` only when all three hold:

1. its depth is below `maxDepth`;
2. its selections admit `run_subagent` — its own `tools` and its entry's, read as for any other tool; a general subagent, and a named one with neither, always pass;
3. the call that started it left `tools` out, or listed `run_subagent`.

So the application sets the limit, a subagent's author and whoever lists it say whether it is a leaf, and within that the calling model decides call by call. `subagents.tools` cannot withhold it. Under the default `maxDepth: 3`, a subagent's children are offered; under `maxDepth: 1` only the agent starts subagents.

Which named subagents a run may start is its own listing: the agent's model those under `subagents.types`, a named subagent those under its own `types`, and a general subagent those of the run that started it. Each may also start general ones. A named subagent is not offered its starter's types, so one from a library starts what its library gave it, in every application.

A subagent with `types` must be able to hold `run_subagent`. A `tools` of its own that leaves it out is refused (`RESOURCE_RULE_VIOLATED`, rule `AI_SUBAGENT_CHILD_UNREACHABLE`; `ERR_AI_SUBAGENT_CHILD_UNREACHABLE` when it is created).

### A subagent from a library

A library declares its subagent and exports it; the application lists it under `subagents.types`. There are two ways to give it its tools:

- **It brings them**, under [`toolProviders`](#tools-of-its-own). The application writes nothing more, its agent's model never holds them, and the provider need not be exported. `tools: { include: [] }` keeps out the application's tools, and with them every clash of names.
- **The application mounts them.** The library exports the provider beside the subagent, and the application mounts it on its agent, which then uses the same tools itself.

A library with no preference of model leaves `model` out; one that wants a particular model takes it as a `resources:` input.

The first, and an application that takes one of the tools away:

```yaml
kind: Telo.Library
metadata: { name: NoteAgents, version: 1.0.0 }
imports:
  Ai: oci://ghcr.io/telorun/ai
exports:
  resources: [noteKeeper]
---
kind: Ai.Subagent
metadata: { name: noteKeeper }
description: Records a decision in the project's notes. Tell it what was decided and why.
system: You keep a project's notes. Write each note whole, and delete one only when told to.
tools: { include: [] }
toolProviders:
  - provider: !ref noteTools # an Ai.Tools of the library: write_note and delete_note
```

```yaml
subagents:
  types:
    notes:
      subagent: !ref Notes.noteKeeper
      tools: { exclude: [delete_note] }
```

The second:

```yaml
kind: Telo.Library
metadata: { name: ResearchAgents, version: 1.0.0 }
imports:
  Ai: oci://ghcr.io/telorun/ai
  HttpClient: oci://ghcr.io/telorun/http-client
resources:
  model: { kind: Ai.Model, description: The model the researcher and its date checker run on. }
exports:
  resources: [encyclopedia, researcher]
---
kind: Ai.Tools
metadata: { name: encyclopedia }
tools:
  - name: wikipedia_lookup
    description: Search English Wikipedia and return matching article titles and snippets.
    parameters: { type: object, additionalProperties: false, required: [topic], properties: { topic: { type: string } } }
    tool: { kind: HttpClient.Request, throwOnHttpError: true, inputs: { url: "https://en.wikipedia.org/w/api.php" } }
    inputs: { query: { action: query, list: search, format: json, srsearch: !cel "arguments.topic" } }
    result: !cel "result.body"
---
kind: Ai.Subagent
metadata: { name: researcher }
description: Looks one topic up and reports what it found with its sources. Use it for every question of fact.
system: You research one topic. Report only what you looked up. Have every date confirmed by a dateChecker.
model: !ref model
tools: { include: [wikipedia_lookup, run_subagent] }
types:
  dateChecker:
    subagent:
      kind: Ai.Subagent
      description: Confirms one date against the encyclopedia.
      system: You confirm one date. Answer with the date and its article, or say that no article supports it.
      model: !ref model
      maxSteps: 4
      tools: { include: [wikipedia_lookup] }
```

The application imports it, mounts `!ref Agents.encyclopedia` under `toolProviders` and lists `!ref Agents.researcher` under `subagents.types`:

```yaml
imports:
  Agents: { source: ./research-agents, resources: { model: !ref subagentModel } }
```

**The names of the tools a library's subagents inherit are part of its contract.** The application mounts the provider so that the model sees those names, with no `prefix` unless the library states one. So a library names its tools specifically (`wikipedia_lookup`, not `search`), and where a server chooses the names it writes its selections with a prefix and states it. It also names in each subagent's `include` every tool the subagent cannot work without, so an application that forgets to mount the provider is refused rather than given a subagent with no tools.

When another provider has a tool of the same name, set the `prefix` on **that other** entry. Two libraries that clash through their children go on two agents, one mounted through `Ai.Tools` — a selection names tools, never the provider they come from.

### Approval

Both [gates](#which-calls-are-gated) apply to each of a subagent's calls, those to tools of its own included, and the agent's `approver` is asked as for the parent. A subagent brings no approver, so a library cannot approve its own dangerous calls. **A gated call with no approver, or one the approver defers, is denied** — a subagent cannot ask a person, and the run does not end asking:

```
Denied: the call to "save_note" was not approved and did not run. Reason: it needs a person's approval, which a subagent cannot ask for. Go on without it, and say in your answer that this call did not run and what it should have contained.
```

A denial is not a tool error. A gated tool is still offered, since whether a call needs approval may depend on its arguments: to keep it out of reach, exclude it in `subagents.tools`, or, for one the subagent brings, in its entry's `tools`. Starting a subagent is never gated; every call beneath it is judged. **The approver's decisions on a subagent's calls are not in `approvalDecisions`**, which covers the run's own; an `Ai.AgentStream` reports each as a part of that subagent's run. An approver that needs an audit under `Ai.Agent` records each decision itself.

[Text tools](#text-tools) work inside a subagent. A block for a tool the subagent does not hold is a call to an unknown tool: an error result under `onToolError: feedback`, `ERR_AGENT_UNKNOWN_TOOL` under `throw`.

### The answer

A subagent's answer is its final text, or its [typed value](#a-typed-answer), or what its `result` makes of either, bounded by `maxToolResultBytes`, which cuts from the end and never cuts the opening line added to an incomplete one. At its `maxSteps` it always **concludes**, whatever the agent's `onMaxSteps` says, with the built-in concluding prompt — `conclusionPrompt` does not reach a subagent — and the answer says so:

```
The subagent reached its limit of 12 steps before it was done. What it has:
```

An answer whose last model call ended at the token limit or was stopped by a content filter (`finishReason` `length` or `content-filter`) opens with this, after the step-limit sentence when both hold:

```
The subagent's answer is incomplete. What it has:
```

A blank answer is not mapped and is replaced by this, and none of the three is an error result:

```
The subagent wrote no answer. Part of its work may have taken effect: before you start the same task again, make sure that repeating it does no harm.
```

### A typed answer

`structuredOutput` holds a subagent's answer to a shape. `schema` is inline or a `!ref` to a named type, with an object at its root; `repairs` is how often an invalid answer is sent back (default `1`, `0` for never). The check is [`Ai.StructuredOutput`'s](./ai-structured-output.md#how-an-answer-is-checked), so an answer standing in one code fence is accepted.

```yaml
kind: Ai.Subagent
metadata: { name: pageBuilder }
description: Writes or corrects one page of the website.
system: You write one page of a website as plain HTML and CSS, then report what you made.
toolProviders:
  - provider: !ref siteWritingTools
structuredOutput:
  repairs: 2
  schema:
    kind: Telo.JsonSchema
    schema:
      type: object
      additionalProperties: false
      required: [summary, files]
      properties: { summary: { type: string }, files: { type: array, items: { type: string } } }
result: !cel "result.summary"
```

| What | With `structuredOutput` | Without |
| --- | --- | --- |
| `result` in the mapping | the typed value | the answer's text |
| What the calling model reads, with no mapping | the value as JSON | the text |
| `toolResult.output` on the agent's stream | the whole value | the text |

A member the schema does not declare is `CEL_UNKNOWN_FIELD` in `result`. The sentences opening an incomplete answer precede what the model reads only: `output` stays the value, and `maxToolResultBytes` never cuts it.

The reply that ends the run is the one checked. An invalid one goes back with its issues, in a `user` message of the subagent's own conversation; the subagent may use its tools again, and each correction is one of its `maxSteps`. Every model call of the run carries the shape as `responseFormat`, beside the tools. A provider may hold the text beside tool calls to it, so such a run may narrate little.

**Where [text tools](#text-tools-of-its-own) apply**, its own or inherited, the enforced shape would stop the model from writing blocks. The working calls carry no `responseFormat`, and the system prompt ends with these words, followed by the schema:

```
When the work is done, answer with one JSON object that satisfies this JSON Schema, and nothing else: no fenced block and no text around it.
```

A reply holding no call and no block is the answer if it is valid. If not, it goes back in a call that carries the shape and may use no tool, so what the blocks wrote stays and only the report is redone. Such a call spends a repair, is not counted against `maxSteps`, and reads nothing from the prompt cache.

The concluding call at `maxSteps` carries the shape too, and its corrections are not counted as steps.

When the repairs are used up the start fails with `ERR_AI_STRUCTURED_OUTPUT_INVALID`, and a model that declines to answer fails it with `ERR_AI_STRUCTURED_OUTPUT_REFUSED`; both [follow `onToolError`](#when-a-subagent-fails):

```
Error: The subagent failed before it answered. Part of its work may have taken effect: before you start the same task again, make sure that repeating it does no harm.
ERR_AI_STRUCTURED_OUTPUT_INVALID: no valid answer after 3 attempts: /files: missing required property 'files'
```

### When a subagent fails

| Case | Result |
| --- | --- |
| Its model call fails, or a tool fails under `onToolError: throw`, or its [answer stays invalid or is declined](#a-typed-answer), or its `result` cannot be evaluated | The call that started it fails and follows `onToolError` in the run that made it, at every depth. |
| Its [guard](#the-guard) throws, one of its own tool providers cannot be listed, or its `prompt` cannot be evaluated | The same, and no model is called. The model reads `Error: ` and the message, without the warning below. |
| Its own tools are wired wrongly: a wrong name in a selection, a collision, an `approval` or `textTools` entry naming no tool | The caller's run fails, whatever `onToolError` says. |
| Its approver or resolver fails | The caller's run fails, whatever `onToolError` says. |
| The run is cancelled or its stream abandoned | Every subagent of its tree is cancelled, with its background tasks. |
| A tool suspends a durable run | The suspension propagates. |

Under `feedback` the calling model of a subagent that ran reads a warning, then the failure:

```
Error: The subagent failed before it answered. Part of its work may have taken effect: before you start the same task again, make sure that repeating it does no harm.
ERR_MODEL_RATE_LIMITED: the provider refused the request; retry after 20 seconds.
```

When only its `result` cannot be evaluated, the first line opens with `Error: The subagent answered, but its answer could not be read.` Under `throw` the code and message are unchanged. The codes of `subagents.model` are part of the agent's throw union.

### Background work in a subagent

A subagent never runs in the background: the call that starts it takes no `run_in_background`, and a subagent never outlives the run that started it. Inside a subagent, an inherited tool its entry lists under [`background`](./background-tasks.md) works as in any run, while its own always run in the foreground: the subagent's run owns the tasks it starts, waits for them and is told their results before it answers, and is offered `cancel_task`. The run above is told nothing of those tasks: an `Ai.AgentStream` reports their ends among the parts of the subagent's run. Work that should go on after the run is a declared `Ai.Agent` mounted through `Ai.Tools` with `background` on its entry.

### Cost and bounds

A run's `usage` is **the total of every model call in its tree that answered**, whether its subagent completed or failed. It is a count of tokens, summed over every model, so with different models it is not a price: the [`invoke_agent` and `chat` spans](./ai-agent-stream.md#tracing) give it per subagent and model. An approver's own usage is not counted, for a subagent's calls either. A cancelled or failed run returns no `usage`: its cost is then on its spans, or, on `Ai.AgentStream`, in the [`step-finish` parts](./ai-agent-stream.md#what-a-run-cost) it emitted, each naming its model.

- One run starts at most `maxPerRun` subagents, at every depth together. A subagent takes one `maxParallelTools` slot of its caller's reply.
- A tree has at most `maxPerRun` × (`maxParallelTools` + `maxBackgroundTasks`) tool calls at work beside the root's own.
- Each subagent makes up to its `maxSteps` model calls and one more to conclude, plus up to `repairs` corrections of an answer after a concluding call or beside text tools.

Lower the cost with `maxPerRun`, `maxDepth: 1`, a smaller `subagents.maxSteps` and `maxSteps`, a cheaper `subagents.model`, or a `subagents.tools` that leaves the slow and expensive tools out.

### What `telo check` refuses

| Diagnostic | Cause |
| --- | --- |
| `SCHEMA_VIOLATION` | `maxPerRun: 0`, `maxDepth: 0`, a subagent without a `description` or with a blank one, an entry without `subagent`, a name that does not match the pattern, `approver` / `maxDepth` / `maxPerRun` on an `Ai.Subagent`, `background` on one of its `toolProviders`, `run_subagent` in `subagents.tools`. |
| `REFERENCE_KIND_MISMATCH` | An entry's `subagent` naming another kind, or a `model` that is neither model kind. |
| `REFERRER_RULE_VIOLATED` (rule `AGENT_TOOL_COLLISION`) | A tool named `run_subagent` beside `subagents`, or a subagent's own tool named `run_subagent`, `cancel_task` or like another of its own; set a `prefix` on its entry. |
| `RESOURCE_RULE_VIOLATED` (rule `AGENT_TOOL_COLLISION`) | A listed subagent's own tool with a name it also inherits, or a typed subagent listed under the name of a tool. |
| `RESOURCE_RULE_VIOLATED` (rule `AI_SUBAGENT_CHILD_TOOL_COLLISION`) | The same two and three levels down, where the subagent could start: an own tool named like one it inherits, or a typed subagent named like a tool of the subagent listing it. |
| `CEL_UNKNOWN_FIELD` | An argument `parameters` does not declare, or a fact `contextType` does not, in `prompt` or `guard`; a member `structuredOutput.schema` does not declare, in `result`. |
| `RESOURCE_RULE_VIOLATED` (rule `AI_STRUCTURED_OUTPUT_ROOT_NOT_OBJECT`) | A `structuredOutput.schema` whose root is not an object; `ERR_AI_STRUCTURED_OUTPUT_ROOT_NOT_OBJECT` when the subagent is created. |
| `CONTRACT_INPUTS_MISMATCH` | A call of the agent whose `context` lacks what a listed subagent, one beneath it that could start, or a provider either brings, declares. |
| `RESOURCE_RULE_VIOLATED` (rule `AI_SUBAGENT_DEFAULT_TOOL_UNKNOWN`) | A name in `subagents.tools` the agent does not have. |
| `RESOURCE_RULE_VIOLATED` (rule `AI_SUBAGENT_TOOL_UNKNOWN`) | An unknown name in an entry's `tools` — neither the agent's nor the listed subagent's own — or in a listed subagent's `tools`, or a listed subagent's `include` naming a withheld tool. |
| `RESOURCE_RULE_VIOLATED` (rule `AI_SUBAGENT_CHILD_TOOL_UNKNOWN`) | An unknown name in the `tools` of a listed subagent's children or grandchildren, or of the entries listing them. |
| `RESOURCE_RULE_VIOLATED` (rule `AI_SUBAGENT_CHILD_OWN_TOOL_UNKNOWN`) | The same where a subagent on the way brings tools and the one at fault could start. An entry's `tools` may name the agent's tools, those brought on the way and the listed subagent's own; a subagent's `tools` all of these but its own. |
| `RESOURCE_RULE_VIOLATED` (rule `AI_SUBAGENT_CHILD_UNREACHABLE`) | `types` beside a `tools` that leaves `run_subagent` out. |
| `REFERRER_RULE_VIOLATED` (rule `AGENT_APPROVAL_UNKNOWN_TOOL`), `RESOURCE_RULE_VIOLATED` (rule `AI_APPROVAL_NAME_FILTERED`) | An own entry's `approval.include` naming a tool the entry does not expose. |
| `RESOURCE_RULE_VIOLATED` (rules `AI_TEXT_TOOL_UNKNOWN`, `AI_TEXT_TOOL_ARGUMENT_UNKNOWN`, `AI_TEXT_TOOL_ARGUMENT_MISSING`, `AI_TEXT_TOOL_TAG_DUPLICATE`) | A subagent's `textTools` against its own tools, as [an agent's](#text-tools). |

The names are judged against providers that declare their tools. What a subagent brings is judged where it is declared, so a library checks its own, and at the agent listing it, whether or not the library exports the provider. The rules that ask whether a subagent could start read `maxDepth`, `maxPerRun` and the `tools` of every entry above it, each as written. What is left to the run:

- the fourth level and deeper;
- a name under a provider that discovers its tools, or under one a library takes as a `resources:` input, and everything beneath the entry holding such an input;
- what lies two or more levels down under a limit computed at run time.

There a wrong name is refused when the agent first lists its tools, before any model call, as `ERR_AI_SUBAGENT_TOOL_UNKNOWN`, and a tool called `run_subagent` as `ERR_AGENT_TOOL_COLLISION`. Where a subagent's own tools are involved, either refusal waits for its first start and then ends the run. A withheld name in a listed subagent's `include` is reported by `telo check` whatever the providers are. A runtime message names the agent `Ai.Agent "<name>"` (`Ai.AgentStream "<name>"` for the streaming one), whatever alias it was written under:

```
Ai.Agent "research": 'subagents.types.editor.tools.include' names "fs_edit_fle", which is not a tool of this agent. Its tools: fs_read_text_file, fs_edit_file.
```

## Tracing

With tracing on, a run opens an `invoke_agent <name>` span over the whole run, a `chat <model>` span per model call and an `execute_tool <name>` span per tool call, with the OpenTelemetry GenAI attributes — token usage, finish reasons, tool name and call id, `error.type` on a failed tool — and never message content. A [subagent](#subagents)'s run is an `invoke_agent` span inside the `execute_tool` span of the call that started it. The spans and their attributes are the streaming agent's: see [`Ai.AgentStream` → Tracing](./ai-agent-stream.md#tracing).

## Cancellation

The invocation's context reaches every model call and every tool: the agent hands it (through the call's span context) to the tool provider's `callTool`, which passes it on to whatever runs the tool. Cancelling the invocation — a step's `timeout:`, a cancelled run — stops every running tool and ends the agent with `ERR_INVOKE_CANCELLED`, under either `onToolError`. Tools running side by side share a cancellation scope of their own inside the invocation's, which is what lets one failure under `onToolError: throw` stop the others without cancelling the turn. A background task has a scope of its own, which `cancel_task` ends, and the run returns only once its tool has.

## See also

- [`Ai.ToolProvider` / `Ai.Tools`](./ai-tool-provider.md) — the tool contract and the static-list provider.
- [`Ai.Text`](./ai-text.md) — single-turn buffered call (no tools).
