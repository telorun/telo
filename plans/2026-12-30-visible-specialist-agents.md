---
status: done
priority: high
depends-on: []
packages: [modules/ai, modules/anthropic, modules/openai, modules/ai-chat, modules/ai-conversation, modules/ai-conversation-sql, modules/conversation, modules/ui, modules/ui-react, analyzer, docs, examples]
refinement: ready
---

# Subagents with their own tools, typed calls and visible work

## Problem

An application has a main agent on `Ai.AgentStream` that talks to the user and holds only read-only tools. It delegates to specialists (an architect, two builders, a reviewer), each with its own prompt, model and tools. A builder writes files and runs for minutes, and a web UI shows its steps live. `Ai.Subagent`, started by `run_subagent`, is the kind for this and cannot express it:

- **Tools.** A subagent has at most the tools of the run that starts it, so the main agent would have to hold every file-writing tool.
- **Visibility.** Its deltas, tool calls and steps are never emitted: a builder is one silent call.
- **Input.** It takes one `prompt` written by the calling model. The application cannot declare arguments, nor add facts the model must not paraphrase, such as the user's own messages.
- **Answer.** It answers with one text. Nothing checks it against a shape.
- **Gate.** `run_subagent` is never gated, so a build without an approved design cannot be refused.
- **Usage.** It appears only in the terminal `finish`, which a cancelled or failed run never emits, so its spend cannot be settled.
- **Refusals.** Any failed tool call reaches the stream as `Error: <message>`; its code is lost.
- **The chat.** `Ui.Chat` over `Chat.Conversation` draws a subagent as one card with its answer: nothing says what it is doing or did. `Chat.Conversation` also gives its agent no `context`, so a subagent that needs facts from the application cannot run there.
- **Calls in the chat.** A failed call reads "Failed" only until its turn ends, since the stored result has no failure mark. A `textTools` call has no name on its card, and after the turn its result is drawn as something the person wrote: Regenerate sends it as their message. One that needs approval fails the turn.
- **A malformed tool call.** One call whose arguments are not valid JSON raises `ERR_MODEL_TOOL_ARGUMENTS_INVALID` and ends the run. In a live build a subagent lost everything it had done and was paid for to one `write_file` call. The usage of that reply and the valid calls beside it are lost too.
- **Cost.** Only the system prompt is cached. Everything a run said and read before is paid in full again on every step: 2.8 M of 7.0 M prompt tokens in one live build, 2.5 M of 9.9 M in another. The Anthropic module also sends back the thinking of the newest reply only, though the API asks for all of it within a tool loop, so a marked conversation would change on every step and never be read from the cache. The OpenAI Responses kinds have the same gap.
- **The limit.** Past `maxPerRun` the model reads "Do the rest of the work yourself", which an agent that only delegates must not do.

## Constraints

- the subagents can have more tools than the parent

## Surface

**Added**

Keys of `Ai.Subagent`, all optional:

- `toolProviders`: tools it holds whoever starts it, in the agents' entry shape without `background`.
- `textTools`: its own fenced-block tools, in the agents' shape. A subagent with `toolProviders` inherits none.
- `parameters`: JSON Schema of the arguments the calling model gives.
- `contextType`: the shape of the caller data its `prompt` and `guard` read as `context`.
- `prompt`: its first message, written over `arguments` and `context`.
- `guard: { invoke, inputs }`: an operation or task that refuses a start by throwing.
- `structuredOutput: { schema, repairs }`: the shape its answer must have, and how often an invalid one is sent back (default `1`).
- `result`: maps the answer to what the calling model reads.
- `arguments`, `context` and `result`: what their CEL reads, as on the entries of `Ai.Tools`.

On the agents' output:

- `subagent-start`, `subagent-part`, `subagent-finish`: `type` values of `Ai.AgentStreamPart`.
- `subagentRun`: field of `Ai.AgentStreamPart`, the run a part belongs to: `{ id, name, toolCallId, parentId?, state, error? }`, `id` starting with `run_`.
- `subagentPart`: field of `Ai.AgentStreamPart`, the part itself.
- `model` on a `step-finish` part: the model that answered the call, when it is known.
- `origin` on a `tool-call` part: `text` for a `textTools` call, as on `toolResult`.
- `code` on the `tool-result` part's `toolResult` and on `Ai.Agent`'s `toolResults[]`: the failure's code, when it had one.

On the messages, `Ai.Message` and `Ai.ContentPart`:

- `error`: `true` on a `tool` message whose call failed, and on a `text-tool-result` part whose call failed.
- `textCalls`: on an `assistant` message, the `textTools` calls of its reply, a list of `Ai.ToolCall`.

On `Ai.ToolCall`:

- `argumentsError`: why a call has no `arguments`, a text. A call has exactly one of the two.

Diagnostic codes of both agents, each a rule of its own:

- `AI_SUBAGENT_CHILD_TOOL_COLLISION`: two or more levels down, a typed subagent or an own tool named like a tool its starter holds.
- `AI_SUBAGENT_CHILD_OWN_TOOL_UNKNOWN`: two or more levels down, a selection naming no tool where own tools are involved.

In the chat contract, `conversation`:

- `subagent-start`: event, `{ subagentRun }`. A subagent's run began.
- `subagent-event`: event, `{ subagentRunId, event }`. One event of that run.
- `Conversation.SubagentRun`: shape, `{ id, name, toolCallId, parentId? }`.
- `Conversation.ReplyEvent`: shape, the closed set of events a reply is written in and a `subagent-event` may carry: `text-delta`, `reasoning-delta`, `content`, `tool-call-delta`, `tool-call`, `tool-result`.
- `subagentRun` on a tool call of `Conversation.Entry`: the run the call started.
- `GET /conversations/<id>/subagent-runs/<run id>/entries`: the run's steps, an `EntryPage`.
- `ERR_CONVERSATION_SUBAGENT_RUN_NOT_FOUND`: 404 of that route.

On `ai-chat`:

- `Chat.Conversation.inputs`: what it passes its agent on each turn beside the messages: `{ context }`, the caller data the agent's tools and subagents read, CEL over `conversation` and `messages`.
- `Chat.Conversation.showSubagentWork`: whether the browser is sent, and the store keeps, what subagents do (default `true`).
- `Chat.SubagentEntries`: the operation behind the route, exported as every such operation is. It takes `{ conversation, id, owner, limit?, cursor? }`; `owner` is required and nullable, as on every operation that reads a conversation, and a run of another owner's conversation is `ERR_CONVERSATION_SUBAGENT_RUN_NOT_FOUND`.

In the conversation store, `ai-conversation`:

- `AiConversation.AppendSubagentEntry`, `AiConversation.SubagentEntries`: write and read a run's steps. The store contract gains the methods `appendSubagentEntry` and `subagentEntries`.
- `AiConversation.SubagentRun`: shape; `subagentRuns` on `AiConversation.EntryRow`.
- `ERR_CONVERSATION_SUBAGENT_RUN_NOT_FOUND`: also here.
- Tables `subagent_runs` and `subagent_entries` of `ai-conversation-sql`.

On the page:

- `chatToolSteps` ("Steps"), `chatToolInterrupted` ("Interrupted"): texts of `Ui.Translations`.
- `chat-tool-steps`: styling part of `ui-react`.

The example:

- `examples/build-a-website`, in the `ai` track of `examples/examples.json`.
- Its environment variables: `ANTHROPIC_API_KEY` (required), `ANTHROPIC_BASE_URL`, `MODEL`, `SITE_DIR` (default `./site`), where the website is written, `STATE_DIR`, `MESSAGE_LIMIT` and `PORT`.
- `ERR_PLAN_NOT_APPROVED`, `ERR_PATH_OUTSIDE_SITE`, `ERR_MESSAGES_SPENT`: its refusals of a build before the approval, of a path outside `SITE_DIR`, and of a message above the allowance.

**Changed**

- A subagent may hold tools the run that starts it does not.
- A subagent with `parameters` is offered as a tool named by its key under `types`, not as a `subagent_type` of `run_subagent`.
- `tools` on an entry of `types`: also selects among the subagent's own tools; its `include` no longer brings back a withheld tool whose name the subagent owns.
- `run_subagent`'s description: says when a type has tools of its own.
- `AI_SUBAGENT_TOOL_UNKNOWN`: a selection on an entry may also name the listed subagent's own tools.
- `AI_SUBAGENT_CHILD_TOOL_UNKNOWN`: judges nothing where a subagent's own tools are involved; `AI_SUBAGENT_CHILD_OWN_TOOL_UNKNOWN` does.
- `ERR_AI_SUBAGENT_TOOL_UNKNOWN`: also raised when a subagent with own tools first starts.
- `AGENT_TOOL_COLLISION` / `ERR_AGENT_TOOL_COLLISION`: also for a typed subagent named like a tool, for two own providers of one subagent, and for a subagent's own tool named like one it inherits.
- `AI_TEXT_TOOL_UNKNOWN`, `AI_TEXT_TOOL_ARGUMENT_UNKNOWN`, `AI_TEXT_TOOL_ARGUMENT_MISSING`, `AI_TEXT_TOOL_TAG_DUPLICATE`, `AI_APPROVAL_NAME_FILTERED`, `AGENT_APPROVAL_UNKNOWN_TOOL` and their `ERR_` twins: also on `Ai.Subagent`.
- `context` input of both agents: must also satisfy the `contextType` of the subagents the agent can start, and of their providers.
- `finish.usage` of `Ai.AgentStream`: the sum of every `step-finish` in the stream, at every depth.
- `ERR_AI_STRUCTURED_OUTPUT_INVALID`, `ERR_AI_STRUCTURED_OUTPUT_REFUSED`: also thrown by both agents, when a subagent fails so under `onToolError: throw`. A `catches:` listing every agent code must add them.
- `AI_STRUCTURED_OUTPUT_ROOT_NOT_OBJECT` and its `ERR_` twin: also for a subagent's `structuredOutput.schema`.
- `ai-chat` `step-usage` events: also sent for each model call of a subagent.
- A subagent's card in `Ui.Chat`: its details hold the steps, and open by themselves while it runs.
- Both agents record a reply's text calls in `textCalls`, and `Ai.AgentStream` emits a `tool-call` part for each before any of them runs.
- `ai-chat` entries: a stored failure has `isError`; a text call is in `toolCalls`, and its result is an `assistant` entry with `toolResults`.
- `tool-result` events of `ai-chat`: `result` is what the model read, as the entries hold it, no longer the tool's own output.
- An unanswered text call of the last reply is recorded as interrupted also when a person's message follows it, as a JSON call is, where the caller holds the tasks.
- `AiConversation.RecordApproval`: accepts the id of a text call.
- A stored tool call with no answer and no task, on an entry with no undecided approval, while no turn runs: reads "Interrupted" instead of "Running…".
- `data-status` of the styling part `chat-tool`: also `interrupted`, on such a card.
- Table layout of `ai-conversation-sql`: schema version 6.
- `x-telo-value-schema-from`: see Vocabulary.
- `arguments` of `Ai.ToolCall`: absent on a call that has `argumentsError`.
- `CONTRACT_INPUTS_MISMATCH` and `ERR_INPUT_INVALID`: a refusal of a missing member names the places that ask for it.
- A schema `if` and a `matches` of `x-telo-context-nullable-when`: undecided where a value not known yet decides them, so no branch's defaults are filled by mistake.
- `ERR_MODEL_TOOL_ARGUMENTS_INVALID`: no longer raised by the Anthropic and OpenAI models for a call they can report. It is the `code` of the call's failed result, and raised by both agents under `onToolError: throw`.
- `cacheBreakpoint`: both agents and every subagent set it on the last message of each step they send.
- `finishReason` of the OpenAI Responses kinds: `length` or `content-filter` also when a reply cut off that way holds calls.
- `providerState` of the Anthropic kinds and the OpenAI Responses kinds: holds every turn that had thinking, not only the newest.
- `Ai.StructuredOutput`: accepts an answer that stands in one code fence.
- The answer to a start past `maxPerRun`: no longer tells the model to do the work itself.

**Removed**

None.

## Vocabulary

`+0 −0`, three terms widened: `x-telo-value-schema-from` below, and, since one walk reads all three, `*` over a map's values in `x-telo-context-from` and `x-telo-context-ref-from`.

**`x-telo-value-schema-from`: `*` in a location also ranges over a map's values, and a location may carry `when`.** Today `*` ranges over lists only, and a location always applies. `when` is a list of conditions that must all hold, each `{ at, matches, absent }` as `x-telo-context-nullable-when` takes it; a `*` in the part `at` shares with `from` is the same element, and one outside it is `VALUE_SCHEMA_FROM_INVALID`. A value not known yet makes the location ask for nothing.

- **Need:** the agents type their `context` input from the `contextType`s it must satisfy. A subagent's stands under `subagents.types`, a map, so a caller of an agent that lists the `build_page` of the example below, omitting `requests`, cannot be refused by `telo check`. `when` is needed for the subagents below it: a fact only they ask for is owed where they can start, and not under `maxDepth: 1`.
- **Existing vocabulary:** no other form of this annotation reaches the values of a map. In resource rules `*` already does, so the two grammars become one.
- **A module:** the check is the analyzer's; no module can add it.
- **Replacing a term:** making `types` a list would lose its unique names, which the model picks by.
- **Future uses:** an event kind with handlers keyed by name, `handlers: { audit: { invoke: !ref writeAudit }, notify: { invoke: !ref sendMail } }`, whose payload must satisfy the `inputType` of every handler: `/handlers/*/invoke/inputType`; with `when`, a handler written `{ enabled: false, invoke: ... }` asks nothing of it.
- **Editor:** the kind's author is offered the annotation with its description, which gains maps. In `context` an author gets the field with its hover, an open map whose values are edited as CEL with completion of what they may read, and the finding naming each missing or wrong member. The members a `contextType` asks for are not offered as keys, as for every field this annotation types today.

## Impact

- **Performance:** A growing conversation is read from the cache instead of paid in full; a run of one step pays a cache write once. With a subagent, each of its parts passes one hand-over per level, and a slow reader slows the subagent. A subagent with `structuredOutput` and text tools, its own or inherited, makes one more model call, uncached, for each correction of its report. In a chat, the turn's journal also holds the subagents' deltas, and each message of a subagent is one more store write. A reply's text blocks are kept twice, as text and as arguments. With or without subagents, and with thinking on, each `provider-state` part of an Anthropic or OpenAI Responses model holds the thinking of the run so far.
- **Complexity:** High. In `modules/ai`: own tools, arguments and guard in the delegation code, the answer check, the subagent parts with back-pressure and a flush on failure, and the subagent rules with their run-time twins. In the chat: two events, one route, two tables with two store methods, `inputs`, one switch, the steps in the card, and a second list of calls on a message. In the models: a tool call that may carry an error instead of arguments, and in the Anthropic and OpenAI modules, carried turns matched to messages by one function in `ai`. Beside them, two rules over three levels of subagents, one annotation reader with conditions, a three-valued schema judge with its Rust twin, and an example with its stand-in for a model API.

## Solution

### Tools of its own

A subagent holds the tools under its `toolProviders` plus those it gets from its starter. The manifest grants them; the calling model can neither add to them nor take them away.

| Key | Selects from |
|---|---|
| `subagents.tools` on the agent | the agent's tools |
| `tools` on the subagent | the starter's tools |
| `tools` on the entry listing it | everything: its own and the starter's |
| the `tools` argument of `run_subagent` | the calling model's own tools |

- `toolProviders` alone means all of the starter's tools plus its own. `tools: { include: [] }` beside it means only its own.
- **The application keeps the last word.** An entry's `include` is the whole answer, own tools included, and `exclude` takes one away. Listing a library's subagent grants the tools it brings, as mounting a library's agent does; an `include` pins the exact set, so a tool a later version adds is not given. Where the subagent owns a tool of a name in it, that name means the own one if `subagents.tools` or the subagent's `tools` withholds the inherited one; if nothing does, the start is refused as below. Neither reaches the own tools of that subagent's children, which `maxDepth` cuts off.
- An own tool always runs in the foreground: the run would wait for it anyway.
- **One name, one tool.** An own tool named like an inherited one is refused, as two providers of one agent are. The message names the fixes: `tools: { exclude: [...] }` on the subagent; `subagents.tools: { exclude: [...] }` for one the author cannot edit, which takes the tool from every subagent; or a `prefix` on either provider entry, to keep both. A library's subagent that brings all it needs writes `tools: { include: [] }` and never collides, whatever the entry listing it includes.
- A subagent's children receive from what it holds, own tools included. One with `types` whose `tools` is `include` names `run_subagent` in it, as today.
- The calling model reads `(Tools: its own, and all of yours)` or `(Tools: its own)`, never the names, since it cannot call or grant them.

**What is checked where.** `telo check` holds an entry's `tools` to the agent's tools and the listed subagent's own, a subagent's `tools` to the agent's, and a subagent's own providers and `textTools` to each other, so a library can check itself. Names held twice and wrong names two and three levels down are refused too, each only where the subagent could start: `maxDepth` and `maxPerRun` reach its level, and every entry above it admits `run_subagent`. A limit known only at run time refuses nothing. The fourth level and deeper, and a provider that declares no tools, are checked when the subagent first starts. This holds for a library's subagent too, whether or not the library exports the providers it names. Where a provider is one the library takes as a `resources:` input, its tool names are checked when the subagent first starts.

Own providers are listed at that moment too, so an unreachable tool server fails that call and not the whole agent. A wrong name or a collision found then is a wiring fault and ends the run whatever `onToolError` says.

### Typed calls

A subagent with `parameters` becomes a tool named by its key under `types`, taking exactly those arguments. One without stays a `subagent_type` of `run_subagent`, as today. Selections still say `run_subagent` for "may start subagents", typed ones included.

A call whose arguments do not satisfy `parameters` is answered with the issues and starts nothing. `prompt` writes the first message; without it, the arguments are sent as JSON. For a subagent without `parameters`, `arguments` holds the calling model's `prompt`. An argument `parameters` does not declare is `CEL_UNKNOWN_FIELD` in `prompt` and `guard`, `arguments.prompt` included. The binding is typed by the existing `x-telo-context-from-root`, which takes the declared schema where there is one and the field's own keywords otherwise. `result` in `result:` is typed the same way.

### Facts from the application

`contextType` declares what `prompt` and `guard` read as `context`. Without it, reading a member is refused. The values appear neither in the tool's parameters nor in the recorded call. The agent's `context` input must satisfy them:

- `telo check` holds it to the `contextType` of every subagent listed under `subagents.types`, a library's included, and of the providers those bring, exported or not.
- It holds it in the same way to those two and three levels down, each only where the subagent could start, so one that can never start asks for nothing.
- The fourth level and deeper, and any tree under a computed limit, are checked once when the agent is called, before any model call, by the same measure: `ERR_INPUT_INVALID`.

`prompt`, `guard.inputs`, `result` and `textTools[].arguments` are evaluated at each start, not when the subagent is created.

### The guard

`guard` has the form and the promise of the guard on an `Http.Server` mount: a throw refuses. It can read the arguments, `context` and any store.

A start goes in this order: arguments checked, `maxPerRun` checked, guard, `maxPerRun` checked again and the start counted in one step, own tools listed, prompt written, run. A refused start does not count towards `maxPerRun`, calls no model and starts no subagent run. The second check holds the limit where several guarded starts of one reply run side by side. There a guard may have passed for a start the limit then refuses, so a guard should decide and not change anything. Its result has `error: true` and the thrown `code`. The model reads only `Error: <message>`, so what it should act on belongs in the message.

A start past `maxPerRun` is answered with a fixed text that states the limit and leaves who does the work to the agent's `system`. It holds for `run_subagent` and for a typed subagent, and is true for a nested run that started none itself, since the count covers every depth:

```text
Error: the limit of 6 subagents is reached, so this one was not started and no other can be. Go on without it, and say in your answer what is left undone.
```

A guard's codes behave as a tool's: under `onToolError: feedback` they stay inside the agent, under `throw` they leave it unchanged.

### Approval inside a subagent

The agent's `approver` decides every gated call, those of own tools included; undecided or deferred, the call is denied, as today. A subagent brings no approver, so a library cannot approve its own dangerous calls. Which own tools need a decision is said by whoever writes the subagent, on its provider entries and its tools: an application can take a library's ungated tool away, but not gate it. The docs say so beside `toolProviders`. Starting a subagent has no `approval`: a guard can read a recorded one.

### The typed answer

With `structuredOutput`, the reply that ends the subagent's run is checked against the schema. An invalid one goes back with its issues, in a `user` message of the subagent's own conversation. The model may use tools again, and each correction is a step, except beside `textTools`.

- When `repairs` are used up: `ERR_AI_STRUCTURED_OUTPUT_INVALID`. When the model declines: `ERR_AI_STRUCTURED_OUTPUT_REFUSED`.
- Every model call carries the shape as `responseFormat`, beside the tools. It is the same on every step, so the cache stays valid. A provider may hold text beside tool calls to it, so such a run may narrate little.
- **Where text tools apply, its own or inherited,** the enforced shape would stop the model from writing blocks. So the working calls carry no `responseFormat`; the subagent's system prompt ends with the schema instead (below). A reply that holds no call and no block is the answer if it is valid. If not, it goes back with its issues in a call that carries the shape and may use no tool: the files are written, and only the report is wrong. Such a call uses one of the `repairs`, is not counted against `maxSteps`, and reads nothing from the cache.
- A concluding call at `maxSteps` carries the shape itself, and its corrections are not counted as steps.
- `Ai.StructuredOutput` and the subagents share one implementation of the check and the correction. It accepts an answer that stands in one code fence.

The end of the system prompt beside text tools, followed by the schema:

```text
When the work is done, answer with one JSON object that satisfies this JSON Schema, and nothing else: no fenced block and no text around it.
```

What the calling run gets of a subagent:

| | With `structuredOutput` | Without |
|---|---|---|
| `result` in the mapping | the typed value | the answer's text |
| The model reads, with no mapping | the value as JSON | the text, as today |
| `toolResult.output` | the whole value | the text, as today |

A misspelled member in `result:` is `CEL_UNKNOWN_FIELD`. The notice that a subagent reached its step limit still precedes what the model reads, and `output` stays the clean value. `maxToolResultBytes` cuts what the model reads, never `output`.

### Text tools of its own

Text tools come with the tools they drive. A subagent with `toolProviders` uses its own `textTools`, and none when it writes none. They name tools of its own providers only, so a library can check them alone. Any other subagent uses those of the run that starts it; `textTools: []` gives it none. So a mapping never reaches a tool it was not written for. A block for a tool that was withheld stays a call to an unknown tool, as today.

### Visible work

Every subagent's run is reported in the stream of the `Ai.AgentStream` that started the tree.

- `subagent-start` comes once, before the run's first model call. `subagent-finish` comes once, however the run ended. Between them, `subagent-part` carries every part of the run unchanged, its `message`, `step-finish` and `finish` included.
- `subagentRun.id` is `run_` and 22 letters and digits. `name` is the name the subagent is listed under; a general subagent has its agent's name.
- `toolCallId` is the call that started the run, in the run that made it. `parentId` is the subagent run that made that call, absent when the caller's own run did.
- `state` is `running`, `completed`, `failed` or `cancelled`. `error` is `{ code?, message }`, on `failed` only.
- Deeper runs arrive flat: `subagentPart` never holds a `subagent-*` part.
- A run's parts all precede its call's `tool-result`. Runs side by side interleave and are told apart by `id`.
- A subagent on a buffered model emits its text as a single `text-delta`. Its approver's decisions appear inside its run.

**The caller's conversation is still exactly its top-level `message` parts**, so a consumer that ignores the new types keeps a correct record.

Each subagent run has at most one part waiting, so memory is bounded by `maxParallelTools` per level. The tool runner's unbounded event buffer goes. Once a stream stops being read, a waiting part is released at once, so nothing hangs.

Under a buffered `Ai.Agent` everything else is the same; there is no stream, so only `usage` and `toolResults` show the run. An `Ai.Agent` mounted through `Ai.Tools` stays silent and is the way to hide work, or to run it in the background: starting a subagent stays in the foreground.

### Usage

Every completed model call is a `step-finish`, naming the `model` that answered, in the stream as it completes, top-level or inside a `subagent-part`. A run that fails or is cancelled first hands on what its subagents still report, until its tools have returned, and only then rejects. A failing sibling tool no longer drops reported parts.

Whoever charges adds up every `step-finish`, or takes `finish.usage`, never both. The docs state what cannot be promised:

- a call cut off before the provider's `finish` reports no usage, though the provider may bill it;
- a consumer that stops reading gets nothing more;
- a process that dies loses what was not yet read;
- an `Ai.Agent`, an `Ai.Text`, a guard's or an approver's model call is not in the stream;
- a sum over different models is not a price, so spend is priced per `step-finish` by its `model`.

A subagent has no time limit of its own: `maxSteps` bounds its loop, its tools carry theirs, and cancelling the turn ends every subagent of it.

### A tool call with broken arguments

A model that asks for a tool with arguments that are not a JSON object has still answered, and the answer is billed. So the call is reported and not raised.

- **The models.** The Anthropic kinds and both OpenAI dialects, streamed and buffered, read the answer to its end and report the call with `argumentsError`, beside its valid siblings, the provider state and the usage. One reader in `ai` serves them all. A consumer that ignores the member finds no `arguments`, so an expression that reads them fails and no tool runs with an empty request.
- **The agents** answer such a call as a failed one and never run it: `error: true`, `code: ERR_MODEL_TOOL_ARGUMENTS_INVALID`, and a text that says what was wrong. The last call of a reply that ended early (`finishReason` is `length` or `content-filter`) is treated the same even where its arguments parse, since they may be cut short; the calls before it run. Its `tool-call` part has gone out by then with the arguments as read; the record and the result say what happened. The call is judged before approval, delegation and a background start, so nobody is asked and `maxPerRun` is not counted. The valid calls beside it run.
- **The record** keeps the call with `argumentsError`, so a resumed run does not run it either. A model is sent it with empty arguments, followed by its result.
- **Under `onToolError: throw`** the run fails with the code, `data: { tool }`, after the reply's `step-finish`, so its usage is counted.
- Each broken reply is a step, so `maxSteps` ends a model that never gets it right.
- The code stays among the models' failures, for an endpoint that refuses the malformed call itself. A model that raises it still fails the run.
- The chat serves such a call with `arguments: {}` and its result with `isError`.

### Caching the growing conversation

On each step that offers tools, an agent and every subagent mark the last message they send with `cacheBreakpoint`, so the next step reads everything before it from the cache. There is no setting: the hint means that the caller expects to send this prefix again, which a tool loop does.

- The mark is on the copy sent to the model, never on a recorded message, a `message` part or a stored row.
- An author's own marks still count. Anthropic takes four and the last four are sent, so an author has three.
- A run that offers no tools, the concluding call at `maxSteps` and a report's correction beside text tools add no mark: the first is not continued, and the others forbid tools or change the format, which misses the cached messages anyway.
- **The Anthropic module replays the thinking of every turn of the run**, each in its place, found by the turn's call ids, or by its text where it made none. The carried state leaves out the calls' inputs, which the messages hold, so written files are not repeated in it. A state from another model, or of a turn no longer in `messages`, is ignored. A resumed run that passes `providerState` replays them too.
- **The OpenAI Responses kinds replay it the same way**, each turn's items in their order and with their `phase`. One function in `ai` finds the message of a carried turn for both modules. OpenAI places its cache marks by itself, so `cacheBreakpoint` is dropped there and a hit is not guaranteed. The requests of `OpenAI.ChatModel` and its stream kind do not change.
- **The cost.** A run that ends at its first step pays the write price, 1.25 times, once for what no mark covered before. Where steps are more than five minutes apart the entry is gone, and `cacheLifetime: 1h` on the model keeps it. A chat's next turn starts without the state. After a turn without thinking it reads all of that turn. After one with thinking it reads up to that turn's message if about six steps or fewer lie between; otherwise only what the author marked, and it pays for the history once. So `system` still deserves a mark of its own.

### Subagents in the chat

**Live.** `ai-chat` turns a run's parts into two events: `subagent-start`, then a `subagent-event` for each `Conversation.ReplyEvent`.

- Deeper runs arrive flat, with `parentId`. The client finds a card's run by `toolCallId` within the parent run, since call ids may repeat across runs.
- Every model call at any depth stays a top-level `step-usage`, so a client that knows nothing of subagents still adds up correctly until `turn-end`.
- No event says how a run ended: the call's `tool-result`, or `turn-end`, does.
- Neither the subagent's `prompt` nor its `system` is sent or stored. `prompt` may hold facts from `context`; the card shows the call's arguments.

**Afterwards.** When a turn ends the page draws the stored transcript in place of the live one, so the steps are stored too. Each `assistant` and `tool` message of a run, each `user` message of text-call results and, when a background task of the run ends, its outcome as a `tool` message, is added to the conversation store as it commits, under the call that started it.

- The model is never sent these rows, and a branch page gains only the run's id and name. Opening a card reads the steps from the route. Nested calls carry the same `subagentRun`, so one route serves every depth.
- A turn that was stopped, or whose writer died, keeps every message committed so far. Nothing has to be settled, since a run stores no state.
- `appendSubagentEntry` takes `{ conversation, id, turn, run, entry, message, attachments }`: `run` is the `SubagentRun`, `entry` the one holding the call, on the branch or in the parent run. It writes only for the current turn, records the run with its first entry, and refuses a later one that names another call, a second run for one call, and a stale turn with `ERR_CONVERSATION_CONFLICT`. `entry` is looked up on the branch, or among the entries of `parentId`'s run (`ERR_CONVERSATION_ENTRY_NOT_FOUND`), and must hold the call in its `toolCalls` (`ERR_CONVERSATION_TOOL_CALL_NOT_FOUND`): a text call never starts a subagent. `subagentEntries` takes `{ conversation, id, limit, cursor? }`, `id` being the run's, and answers a page of `EntryRow`s, newest first. The operations take the same, with the entry's id minted.
- A tool result is served and stored as the model read it, live and afterwards, so `maxToolResultBytes` bounds it and a call's result in the browser is what its `result:` mapping gave the model. Media is kept as the main agent's is. Deleting the conversation deletes the runs with it.

**Background tools.** A tool a subagent inherits may run in the background within its run, as today. Its end comes as a second `tool-result` of the call, live and in the steps, replacing the start's. A run stopped before that end keeps the start's text.

**The card.** `show.toolDetail` and `show.reasoning` cover the steps; there is no new switch.

| Situation | The card |
|---|---|
| Running | "Running…", opened by itself: the arguments, then **Steps**, drawn live as the main reply is |
| Finished | folded, unless the person chose otherwise; opened: arguments, steps, result |
| Refused by the guard | "Failed", no steps, the refusal's message as the result |
| Failed | "Failed", the steps so far, the error as the result |
| Turn stopped, or its writer lost | "Interrupted", the steps stored so far; once the next message is sent the agent records the call as interrupted, and it reads "Failed" with that text |
| A run inside a run | the same card among the steps |
| Steps cannot be read | the error and Retry in the panel; the rest of the card stays |
| `toolDetail: false` | name and status only |

The Markdown export holds the call and its answer, not the steps.

**Failed and text calls.** These hold for the main agent's calls and a subagent's alike.

- The agents mark a failed call on the message they record, `error: true`, interrupted calls included. The store keeps messages as they are, and the chat serves the mark as `isError`. A denied call has no mark, live or stored: its card is plain and its result reads "Denied: …".
- A text call is announced by a `tool-call` part before any call of the reply runs, so its card has its name and "Running…" from the start. One that was not run, or whose block was cut off, reads "Failed" with what the model was told. A resumed run announces nothing again.
- `textCalls` holds every text call the reply yields, with `arguments` as evaluated, or `argumentsError` where they could not be. The approval card draws them after a reload, so a person sees what they approve. A resumed run still derives the calls it runs from the text, so arguments nobody saw never run. Recording an interrupted call, which runs nothing, reads `textCalls`: a fence in a concluding reply was never a call.
- The model is given the results of a reply's text calls directly after that reply, as those of its JSON calls, wherever they were recorded. A text call inside a subagent, whose run is over, stays "Interrupted".
- The chat serves `textCalls` after the message's `toolCalls`, and a message of text-call results as an `assistant` entry. So Regenerate and Edit act on the person's own message again, and a text call that needs approval works.
- No model adapter sends `error` or `textCalls`; neither changes what a provider receives.
- A result belongs to the nearest call before it with its id, in branch order; a later result of the same call replaces an earlier one. Live, an event joins the last block of its id, and a `tool-call` or `tool-call-delta` starts a new one when that block already has a result. So two identical replies, whose text calls share an id, each show their own result. A card's place, not its id, keys what it remembers.

**Keeping the work from the browser.** With `showSubagentWork: false` on `Chat.Conversation` no `subagent-*` event is sent, nothing is stored, no call carries `subagentRun`, and the route answers 404, for earlier runs too. The call, its answer as the calling model read it, and its `step-usage` stay, so the switch hides the steps and not the answer. `result:` shapes what the calling model and the call's result hold. The steps, where shown, end with the whole structured answer as the subagent gave it, so only `showSubagentWork: false` keeps it from the browser.

**Facts from the application.** `Chat.Conversation.inputs` is evaluated once per turn, after the person's message is stored and before the agent is called, turns the server starts included.

- It reads `conversation` (`{ id }`) and `messages`, the branch as stored with the new message, typed as `Ai.Message`. Files are references, never bytes. A `user` message whose parts carry a `kind` was written by the agents; one with files is a list of parts too, without it. The docs show the filter.
- `telo check` judges `inputs` as any call's arguments, against the agent's own input contract. So it holds `context` to the `contextType` of everything the agent's must satisfy: its tool providers, its resolver, the subagents under `subagents.types` and their providers. A conversation that writes no `inputs:` is judged as passing none, and refused where a fact is required. The kind is closed over `context`, since the chat supplies `prompt` and `messages` itself.
- A failing expression ends the turn with an `error` event, before any model call. A background tool reads the value of the turn that started it.

### The example: `examples/build-a-website`

A browser chat in which a team of agents builds a small website from a description. It is the scenario of this plan in small, and the feature is not done until it runs. It asks only for an Anthropic key.

| Agent | Holds | Shows |
|---|---|---|
| Main, an `Ai.AgentStream` | `propose_plan`, and tools that list and read the site's files | a coordinator that cannot write |
| `build_page`, an `Ai.Subagent` | the reading tools, and `write_file` of its own | own tools, typed arguments, the user's own words from `context`, a guard, a checked report |
| `review_site`, an `Ai.Subagent` | the reading tools only | one without `parameters`, started by `run_subagent`; a checked verdict, `green` or `blocked`, with findings |

- **The page** is one `Ui.Chat`. The conversation is in the address, so a reload shows the same cards with their steps.
- **The approval** is a button. `propose_plan` waits for the person, and the chat records the decision. The guard of `build_page` reads that record, so no agent can claim it. One approval covers the later pages of the conversation until a newer plan is proposed; a rejected newer plan blocks again, and so does editing a message from before the approval.
- **What it may touch.** The file kinds confine nothing, so the example checks each path itself and refuses one that leaves `SITE_DIR`. The check reads the path's text, so a symbolic link inside is not caught; the README says so.
- **The site is not served by the app**, since scripts the model wrote would run on the chat's own address. The person opens the files.
- **What it may spend.** One hourly allowance of messages for the whole app, answered `429` when spent; a message request over 16 KiB is refused with `413`, since the subagents' prompts repeat every message; each reply is token-limited, and `maxPerRun` and `maxSteps` bound a build. The README says to add authentication before exposing it.

It follows `examples/CLAUDE.md`: a README of the five sections, each "Try this" step linking its test. The tests run the app against a stand-in for Anthropic's API, so they need no key. One live test builds a page with the real API.

Before the change is merged, a person runs it from the branch with their own key: `pnpm run telo ./examples/build-a-website/telo.yaml`.

### Shipping with it

- `modules/ai/docs`: `ai-agent.md` (the record, text tools, the subagent sections, "at most this agent's tools", when to declare an `Ai.Agent` instead, the library section, approval, the table of refusals), `ai-agent-stream.md` ("never emitted", the part table, the order of a text call's parts, resuming), `ai-tool-provider.md`, `ai-structured-output.md`, `background-tasks.md` (the calls left behind). `Ai.Subagent`'s description and an example for each new use.
- The model side: the failure table and the prompt caching section of `modules/ai`'s README, `ai-model.md` (a provider reports a broken call and does not raise it; whoever runs a model's calls checks `argumentsError`), the check that recognises a `tool-call` part, the code's description on every model kind, the pages of `anthropic` ("newest assistant message", cache breakpoints, tool calls) and `openai` (reasoning across a tool loop, `providerState`). The page of `Ai.StructuredOutput` says that one code fence is accepted. The descriptions of `maxPerRun` and `onToolError` on both agents.
- The chat's documentation: `modules/conversation`'s contract page (events, route, problem, the `step-usage` row, a stored result's `isError`, how a result finds its call), `modules/ai-chat/docs`, the store contract, operations and table layout of `ai-conversation` and `ai-conversation-sql`, `modules/ui/docs/chat.md` and `texts.md`, `modules/ui-react/docs/chat.md`, and their READMEs. Step 6 of `examples/chat`'s README.
- The two new texts in every language `ui` ships, and the new part and the `interrupted` status in `ui-react`'s styling page, scenes and both themes. An interrupted card keeps the plain border, not the error colour.
- The upgrade of the store's tables on SQLite and PostgreSQL. With `createTables: false` the operator upgrades them, as for every version. A store from elsewhere must add the two methods and accept a text call's id in an approval; the `ai-conversation` fragment says so.
- The analyzer guide's text on the annotation, its description in the editor's annotation vocabulary, its Rust twin where that reader exists, and a case in the check and run agreement tests.
- `docs/authoring-primer.md`: only the sentences this plan makes false (what a subagent may hold, what `finish.usage` sums, the list of part types), and one line saying that a subagent can have its own tools, arguments and checked answer, described on `Ai.Subagent`. Its line on `ERR_MODEL_TOOL_ARGUMENTS_INVALID` is corrected, and its passage on `cacheBreakpoint` says that an agent marks its own conversation and an author marks `system`. The keys stay out of it, since it is in every session's context.
- The Subagents entry of `docs/guides/what-you-get.md`, which says "no more than the agent's tools", and gains that the chat shows their steps; a new entry says that an agent's conversation is cached from step to step where the provider caches.
- `examples/CLAUDE.md`: the length limit is `400` on a route the example declares, and the server's `maxBodyBytes` (`413`) where a mounted module owns the route, as in `chat` and here.
- A recipe on `ai-agent-stream.md` for dropping `subagent-start`, `subagent-part` and `subagent-finish` before a stream reaches a browser, and `provider-state`, which holds the thinking of the run. It says that `toolResult.output` still holds the whole structured answer, and `subagentRun.error` a failure's text.
- `pnpm run generate:docs`, `telo release floor`, and one fragment per unit and kind. The `ai` fragment names the codes a `catches:` must add.

No migration: every key is optional. In conversations stored earlier, text-call results no longer appear as the person's words, and failed calls stay unmarked. An agent with `textTools` now emits a `tool-call` part per text call. An existing agent with `subagents` now emits three more part types, carrying its subagents' text and tool results. A consumer that forwards the stream sends them on unless it filters them, and one that refuses unknown types must accept them. The `ai` fragment states this. An existing chat with subagents now sends their steps to the browser; the `ai-chat` fragment says so and names `showSubagentWork: false`. A chat client that read fields of a live `result` now gets text.

### Verify

The example, against the stand-in:

- Before Approve, a `build_page` call is refused and `SITE_DIR` stays empty.
- Approve builds in the same turn: `index.html` exists, and the stand-in saw the user's exact words in the builder's first message.
- A second page needs no new approval. A rejected new plan blocks the next build. Editing a message from before the approval blocks too.
- The main agent's request to the model offers no write tool.
- A path outside `SITE_DIR` is refused and nothing is written there.
- One message above the allowance is a `429` with `Retry-After`. A message request over 16 KiB is a `413` and starts no turn.
- `pnpm run check:examples build-a-website` passes.

By hand, with a real key: the steps appear in the card while the build runs, Stop leaves an "Interrupted" card with its steps, and a reload shows the same cards.

Subagents in the chat:

- The card shows the subagent's text and tool calls as they arrive. After the turn and after a reload, opening it shows the same calls and results, also with the turn's journal removed.
- Stopped mid-build, the card reads "Interrupted", has `data-status="interrupted"` and lists the committed steps.
- Two runs side by side do not mix, also where their call ids are equal. A run inside a run opens in its parent's card.
- `step-usage` events add up to `turn-end`'s usage, with `showSubagentWork` on and off.
- Off: no `subagent-*` event, no rows, no `subagentRun`, and 404 for an earlier run.
- A client that ignores the two new events draws the page it draws today.
- `Conversation.Event` refuses a `step-usage`, a `subagent-event` or an unknown type inside a `subagent-event`.
- A run of another conversation is 404. Deleting the conversation leaves no rows and no readable file.
- The subagent's `prompt` appears in no event and no row.
- `prompt` or `messages` in `inputs` is `SCHEMA_VIOLATION`. A conversation whose agent's resolver requires a fact fails `telo check` without it. `telo check` on `examples/chat` stays clean.
- A conversation without `inputs` whose agent requires a fact fails `telo check`, and one whose agent requires none passes. A background tool reads the `context` of the turn that started it.
- A failed tool call and a failed text call read "Failed" live, after the turn and after a reload, in the main reply and in a subagent's card. A denied one never does.
- A slow text call shows its name and "Running…" before it ends. Stopped, it reads "Interrupted".
- After a turn with a text call the transcript has one message by the person, and Regenerate sends that one.
- A text call that needs approval ends the turn with `approval`. After a reload its card shows the arguments, and Approve runs it. A second one queued behind it does not read "Interrupted".
- The requests of the Anthropic module and both OpenAI model kinds are unchanged by `error` and `textCalls`.
- Stopped during a text call, then a new message: the model's next request holds the interrupted notice directly after the reply and before the person's message, and the card reads "Failed". A reply that concluded at `maxSteps` with a fence in it is never reported.
- Two identical replies, the first failed and the second waiting for approval: the first card reads "Failed" and the second waits, live and after a reload.
- The `tool-result` event of `build_page` and its stored result are the same text, and neither holds `files`; with `showSubagentWork: false` no event or entry does.
- An inherited background tool of a subagent: its card shows the outcome live, after the turn and after a reload.
- `ai-chat`'s own tests: with the example's `requests` expression, a message with a file attached reaches a subagent's `prompt` word for word, and nothing an agent wrote does.
- A store at schema version 5 is upgraded with its conversations and their owners intact, and one at version 4 through both steps.

Tools and calls:

- A subagent writes with a tool the main agent does not hold, and the main agent's model is never offered it.
- An entry `include` without that tool removes it. `tools: { include: [] }` leaves own tools only. The calling model's `tools` argument takes no own tool away.
- A child receives an own tool of the subagent that starts it.
- An own `read_file` beside an inherited one fails `telo check`, also where the entry's `include` names it. It passes once the subagent's own `tools` or `subagents.tools` excludes the inherited one, and an `include: [read_file]` then gives the subagent's own. A library subagent with `tools: { include: [] }`, listed with `include: [write_notes]` on an agent holding a `write_notes`, runs its own. Two levels down it is `AI_SUBAGENT_CHILD_TOOL_COLLISION`, clean where the subagent cannot start; under a computed `maxDepth` it ends the run at the first start. Neither message names `subagents.tools`.
- A misspelled name in an entry's `tools` fails `telo check` when it matches neither the agent's tools nor the subagent's own.
- A library exports two subagents that share one named `Ai.Tools` it does not export, with a `contextType`. In an application listing both, a missing fact is `CONTRACT_INPUTS_MISMATCH`, `exclude` with a real tool name passes, and a misspelled one is `AI_SUBAGENT_TOOL_UNKNOWN` with the subagent's own tools listed. A provider of the same name in the application changes none of this. Where the provider is a `resources:` input, a correct `exclude` is not refused.
- A call missing `brief` starts nothing and names the field.
- `arguments.breif` in `prompt` fails `telo check`, also where `parameters` omits `additionalProperties`. `arguments.prompt` passes without `parameters` and fails beside them.
- `context` facts reach the subagent's first message and appear neither in the tool's parameters nor in the recorded call.
- A caller that omits a required fact fails `telo check`, also for a library's subagent. A grandchild's required fact fails `telo check` too, and demands nothing under `maxDepth: 1`, `maxPerRun: 1` or an entry excluding `run_subagent`. Under a computed `maxDepth` it fails the call before any model request.
- A refused start: `error: true`, `code: ERR_PLAN_NOT_APPROVED`, no model call, no `subagent-start`, and `maxPerRun` not consumed.
- An application's `textTools` entry for `write_file` does not reach a library subagent whose own `write_file` takes other arguments, nor a child of that subagent; a block with that tag is ordinary text there. The tests of text tools in subagents pass unchanged.
- A gated own tool with no approver is denied, and the run still answers.
- An unknown name in a subagent's own `approval.include` fails `telo check`. `background` on a subagent's own entry is `SCHEMA_VIOLATION`.

Broken arguments:

- A subagent whose model once sends broken arguments completes. The result has `error: true` and the code, the tool did not run, and a valid call of the same reply did.
- The same for a stream cut at the output token limit inside the arguments, for the Anthropic module and both OpenAI model kinds, streamed and buffered.
- A reply that ends with `length`, its last call holding no arguments yet or arguments that parse: that call does not run, also where its tool requires none, and the one before it does. The OpenAI Responses kinds report `length` for such a reply.
- `finish.usage` includes the reply that held the broken call. Under `throw`, the run rejects with the code after that reply's `step-finish`.
- A broken `build_page` call starts no subagent and does not count towards `maxPerRun`. A broken call of a gated tool asks nobody.
- A conversation that ends with such a call unanswered, resumed, never runs the tool.
- A model that always breaks its arguments ends at `maxSteps`.
- The next request holds the call with empty input, followed by its result.

Caching:

- Against the stand-in, with thinking in every reply: each request begins with the blocks of the one before, up to its mark, unchanged apart from `cache_control`. The same with a broken call in the first reply.
- Live, on a model that thinks, a subagent of at least four steps: from the second step on, `cachedPromptTokens` is at least the previous step's `cachedPromptTokens` plus its `cacheWritePromptTokens`. The same with six parallel calls in one reply, and after a reply that a small `maxTokens` cut off inside a call: the API accepts the replayed thinking beside the call's empty input.
- The first request of a chat's next turn, after a turn with thinking, begins with the blocks of the earlier turn's first request, up to its mark.
- No recorded message, `message` part or stored row carries a `cacheBreakpoint` its author did not write. The concluding request and an agent without tools add none. An author's mark on `system` is still sent.
- A state from another model, or of a turn no longer in `messages`, is ignored.
- The requests of `OpenAI.ChatModel` and its stream kind are the same as before.
- Against the stand-in, with reasoning in every reply: the `input` of each Responses request begins with the whole `input` of the one before. The same with a broken call in the first reply, and with reasoning before and after a text in one reply. A turn's `phase` is sent back.
- Live, on an OpenAI reasoning model, at least five steps and a prompt well above 2,048 tokens: `cachedPromptTokens` grows over the run.

The limit:

- Past `maxPerRun` the result is exactly the text above with `error: true`, for `run_subagent` and for a typed subagent, no subagent starts and no guard runs.
- Limit 8, 7 started, and one reply starts three guarded subagents whose guards all pass: one starts, two get the limit's text. The same with the first guard refusing: one of the other two starts.

Answers:

- An invalid first answer after two tool rounds is corrected, and both rounds stay in the record.
- A run writes two files with text blocks, then answers with a valid report: no further model call. An invalid report, or an ending in prose, goes back with its issues, the shape and no tools, and the files stay as written. A valid report in one code fence is accepted, by `Ai.StructuredOutput` too, without a repair.
- Beside text tools no working request carries `responseFormat`, and the schema ends the system prompt on every step.
- Live, on Anthropic: a subagent with `structuredOutput` and no text tools reads its earlier steps from the cache.
- The calling model reads the summary, and `toolResult.output` holds the whole report. `result.sumary` fails `telo check`.
- Live, for the Anthropic module and both OpenAI model kinds: a subagent with tools and `structuredOutput` together calls a tool, then answers with a valid value; the same with `textTools`.

Stream and usage:

- Dropping every `subagent-*` part leaves today's stream for the same run, with `model` added on `step-finish` and a `tool-call` per text call.
- Each `step-finish` names its model, a subagent's on another model included.
- At depth 3, each `parentId` leads back to the first subagent run.
- `finish.usage` equals the sum of all `step-finish` parts for a subagent that starts another.
- Cancelled after a subagent's second model call: both calls' usage is read before `ERR_INVOKE_CANCELLED`. The same under `onToolError: throw` when a sibling fails.
- With the reader paused, the subagent makes no further progress.

## Decisions

- **`Ai.Subagent` is extended; no new kind.** It is what Telo already has for a specialist, and the agent that starts it knows its run, its usage and that nobody can be asked. Rejected: a kind that runs an agent as a step, and a tool that returns an agent's stream, which both leave two ways to declare a specialist.
- **A subagent can have more tools than its parent.** The earlier rule forced the coordinator to hold every dangerous tool. The manifest still grants them, never the model.
- **Own tools are added to the starter's.** Rejected: inheriting nothing once `toolProviders` is written, which would silently drop the reading tools a builder shares with its caller.
- **`tools` on the subagent covers only what it inherits.** Otherwise a library could not say "only my own" without knowing the application's tool names.
- **A shared tool name is refused.** Letting the subagent's own win would silently replace an application's gated tool by a library's ungated one. Nor does an entry's `include` decide between the two: it may name the application's tool. Once the inherited one is withheld there is nothing to replace, so the name means the own one.
- **A subagent with its own tools inherits no `textTools`.** Matching by name would drive a library's tool with the application's mapping. Dropping only the entries whose tool is missing would turn a block for a withheld tool into the answer.
- **One tool per typed subagent.** Arguments per type inside `run_subagent` need a union in one tool's schema, which providers support unevenly.
- **`contextType` on the subagent, not on the agent's `subagents`.** There the application would repeat what each subagent declares, with nothing comparing the two.
- **`guard`, not `approval`.** An approver answers approve, reject or defer without a code, and does not see `context`.
- **An undecided call is denied, not passed up.** Passing it up would suspend a run of minutes and resume it from a conversation the caller does not hold.
- **An envelope, not a field on ordinary parts.** A consumer that ignored the field would store a subagent's `message` as the caller's.
- **Flat, with `parentId`.** Nested envelopes would have every consumer unwrap to an unknown depth to find a usage.
- **The agent's stream always reports subagents.** The chat has a switch, since it sends to a browser. In the stream a setting would choose between two fixed behaviours, where one filtering stage already does it.
- **The answer's schema belongs to the subagent.** It is what it promises whoever starts it. The agents themselves get none: an `Ai.StructuredOutput` step after the agent checks an answer, at one more model call.
- **A response format, not a hidden "final answer" tool**, which needs a forced tool choice and a second path for a model that answers in text.
- **Beside `textTools` the shape is asked for in the prompt and enforced only in a correction.** Refusing the pair would leave a builder that writes files as blocks without a checked report. Enforcing the shape in one more call each time would pay the run's whole prompt again, since a changed format clears the cache. The correction uses no tools: reopening the working loop would let the model rewrite finished files to fix a field.
- **`model` on every `step-finish`.** A map from names to models in the application repeats the manifest and drifts when a library changes its subagent.
- **Trees are checked to the third level, the default `maxDepth`, and only where a subagent could start.** Left to the run, a manifest whose run always ends at that start would pass `telo check`. The rules below the first level are their own, since a computed `maxDepth` skips a rule that reads it.
- **No time limit per subagent.** Nothing in the scenario needs one beside the bounds that exist.
- **The chat shows subagents, live and afterwards.** A build of minutes behind one silent card is the problem this plan starts from, and most people meet agents in a chat.
- **Two chat events, not three.** The call's result already says how a run ended; a finish event would state it twice.
- **An envelope, not a run id on the existing events.** An older client would draw the subagent's text as the main reply.
- **The steps are stored, not replayed from the turn's journal.** The journal expires, after a week in the example, while the conversation stays; a stopped call would also have nothing saying it had steps.
- **The chat passes `inputs` to its agent, as every kind that calls another does.** A `context` field of its own would need a copy of the agent's `contextType` locations, a test holding the two lists equal, and a new meaning of `x-telo-value-schema-from` for a conversation that omits it.
- **Steps have their own store operations.** A run on `Append` and `Entries` would give `through` and `parent` another meaning beside it, and every branch read of every store would have to leave the steps out; one that forgot would send a subagent's words to the main model.
- **The chat serves what the model read.** The tool's own output live and the model's text afterwards made one card show two results, and sent the browser, for every tool, what its `result:` had withheld. Storing both would keep every output twice.
- **The steps are read when a card is opened.** Inline they would put every written file into each page of the transcript.
- **`showSubagentWork` is on the server.** `Ui.Chat`'s `show` hides only what the browser already received. It is on by default, as the main agent's tool results are. No list per subagent: a misspelled name would be shown silently.
- **The approval is read from the conversation.** A store of its own would copy a recorded fact, outlive a deleted conversation and hold for every branch. `context` cannot carry it, since it is evaluated before the approved call has run.
- **The failure mark is on the message, not beside it in the store.** Every store would have to carry it, and the agents' own `messages` would still lack it. Rejected too: reading "Error: " from the text, which a successful result may start with and a text call's never does.
- **Text calls are recorded apart from `toolCalls`.** Inside them, an adapter would send the provider a call it never made. Naming the tool on the result alone would leave a waiting or stopped call with nothing to show.
- **The agent announces a text call, not the chat.** Made from the result, the card would appear only once the call had ended, and only in this consumer.
- **A broken call is data, not a failure of the model.** Repeating the model call loses the reply's usage and its valid calls, shows streamed text twice, and is cut off again at the token limit. Raising it and appending a message corrects the model for a reply it cannot see.
- **`argumentsError` stands in place of `arguments`.** Empty arguments beside a flag would run the tool with a request nobody made, for every consumer that misses the flag.
- **The agents judge a cut-off call, not the models.** A streaming model reports a call before it knows why the reply ended, and every provider would need the rule.
- **Caching the conversation has no setting.** It would need four homes and rules for who inherits it, and off by default it would leave the bill as it is for whoever does not find it. A setting on the model cannot know that a request will be continued, so a single `Ai.Text` call would pay for writes nobody reads.
- **All thinking is replayed, and one mark set.** On both providers a request that drops an earlier turn's reasoning is not the one that was cached, and newer OpenAI models then discard the later reasoning too. A second mark before the newest reply would work around the missing thinking, one step late, at the price of a wasted write on every step.
- **The text at `maxPerRun` is fixed.** Text of the application's would be a key on both agents for what `system` says once the tool does not contradict it.
- **A new example, not `examples/chat`.** That one teaches the general chat; a guarded team that writes files is a lesson of its own.

## Examples

### Before: a subagent today

The main agent must hold the write tool, or its subagent cannot have it. The brief is whatever the main agent writes, the answer is free text, and nothing can refuse the start.

```yaml
kind: Telo.Application
metadata: { name: WebsiteToday, version: 1.0.0 }
imports:
  Anthropic: ../../modules/anthropic
  Console: ../../modules/console
  Fs: ../../modules/fs
  HttpClient: ../../modules/http-client
secrets: { anthropicApiKey: { env: ANTHROPIC_API_KEY, type: string } }
targets: [!ref build]
---
kind: Telo.Sequence
metadata: { name: build }
steps:
  - name: ask
    invoke:
      kind: Anthropic.Agent
      model:
        kind: Anthropic.MessagesModel
        model: claude-sonnet-5-5
        maxTokens: 8192
        request:
          kind: HttpClient.Request
          client:
            kind: Anthropic.Client
            credential: { kind: HttpClient.ApiKeyHeader, header: x-api-key, key: !cel "secrets.anthropicApiKey" }
      system: Plan the website, then have build_page write it. Never write files yourself.
      toolProviders:
        - provider:
            kind: Anthropic.Tools
            tools:
              - name: write_file
                description: Write one file of the website.
                parameters:
                  type: object
                  additionalProperties: false
                  required: [path, content]
                  properties: { path: { type: string }, content: { type: string } }
                tool: { kind: Fs.FileWrite }
      subagents:
        types:
          build_page:
            subagent:
              kind: Anthropic.Subagent
              description: Writes one page of the website from a brief.
              system: You write one web page as plain HTML and CSS.
    inputs: { prompt: A one-page site for my bakery. }
  - name: print
    invoke: !ref Console.write
    inputs: { output: !cel "steps.ask.result.text" }
```

### After: `examples/build-a-website/telo.yaml`

```yaml
kind: Telo.Application
metadata:
  name: BuildAWebsite
  version: 1.0.0
  purpose: example
  categories: [AI, UI]
  description: |
    Describe a small website in a browser chat and a team of AI agents builds
    it as files you can open. A coordinator talks to you, a builder writes the
    pages once you approve the plan, and a reviewer checks them. Each agent's
    steps are shown inside its card while it works, and stay there afterwards.

    Run with the Anthropic key in the environment:
        ANTHROPIC_API_KEY=sk-ant-...

    The page is open to anyone who can reach it and every message is paid model
    calls, so the whole app shares one hourly allowance of messages; put
    authentication in front before exposing it.
requires: { telo: ">=0.133.0" }
lang: en
imports:
  AiConversationSql: ../../modules/ai-conversation-sql
  Anthropic: ../../modules/anthropic
  BlobFs: ../../modules/blob-fs
  CacheMemory: ../../modules/cache-memory
  Chat: ../../modules/ai-chat
  Fs: ../../modules/fs
  Http: ../../modules/http-server
  HttpClient: ../../modules/http-client
  MediaType: ../../modules/media-type
  RateLimit: ../../modules/rate-limit
  RecordStreamSql: ../../modules/record-stream-sql
  Scheduler: ../../modules/scheduler
  SQLite: ../../modules/sqlite
  Ui: ../../modules/ui
  UiReact: ../../modules/ui-react
targets:
  - name: prepare
    invoke: { kind: Fs.DirectoryCreation, cwd: !cel "variables.siteDir" }
    inputs: { path: ".", createParents: true }
  - !ref server
  - !ref journalExpiry
  - name: openChat
    invoke: { kind: Telo.OpenUrl }
    inputs:
      url: !cel "needs.site != null ? needs.site.url : resources.server.status.localUrl"
ports: { http: { env: PORT, protocol: http, default: 8080 } }
needs: { site: { kind: Telo.PublicUrl, optional: true, parameters: { port: http } } }
secrets: { anthropicApiKey: { env: ANTHROPIC_API_KEY, type: string } }
variables:
  model: { env: MODEL, type: string, default: claude-sonnet-5-5 }
  anthropicUrl: { env: ANTHROPIC_BASE_URL, type: string, default: "https://api.anthropic.com/v1" }
  siteDir:
    env: SITE_DIR
    type: string
    x-telo-type: { name: Telo.HostPath, entry: directory }
    default: ./site
    description: Where the website is written, shared by every conversation of the app.
  stateDir:
    env: STATE_DIR
    type: string
    x-telo-type: { name: Telo.HostPath, entry: directory }
    default: .data/build-a-website
  messageLimit:
    env: MESSAGE_LIMIT
    type: integer
    minimum: 1
    default: 30
    description: How many messages the whole app sends to the model per hour, whoever writes them.
---
kind: Anthropic.MessagesModelStream
metadata: { name: model }
model: !cel "variables.model"
maxTokens: 8192
request:
  kind: HttpClient.Request
  client:
    kind: Anthropic.Client
    baseUrl: !cel "variables.anthropicUrl"
    credential: { kind: HttpClient.ApiKeyHeader, header: x-api-key, key: !cel "secrets.anthropicApiKey" }
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.stateDir.joinPath('chat.sqlite')"
---
# Read by the chat, and by the guard that looks for the person's approval.
kind: AiConversationSql.Store
metadata: { name: conversations }
connection: !ref db
---
kind: RecordStreamSql.Journal
metadata: { name: journal }
store: { kind: RecordStreamSql.JournalStore, connection: !ref db, table: chat_journal }
retention: 168h
markerRetention: 24h
---
kind: Scheduler.Interval
metadata: { name: journalExpiry }
every: 1h
invoke: { kind: RecordStreamSql.JournalExpiry, journal: !ref journal }
---
# The file kinds confine nothing, so every path an agent gives is judged here.
kind: Telo.Function
metadata: { name: leavesSite, description: Whether a path an agent gave would leave the website's directory. }
params: [{ name: path, schema: { type: string } }]
returns: { schema: { type: boolean } }
body: !cel >-
  path.startsWith('/') || path.contains('\\') || path.split('/')[0].matches('^[A-Za-z]:')
  || path.split('/').exists(segment, segment == '..')
---
# Read by the page for what it offers and served by the API under /api/chat.
kind: Chat.Conversation
metadata: { name: conversation }
store: !ref conversations
journal: !ref journal
blobs: { kind: BlobFs.Store, root: !cel "variables.stateDir.joinPath('attachments')" }
detector: { kind: MediaType.Detector }
# What the subagents are told by the application, never by the main agent. A
# message with files is a list of parts; a part an agent wrote carries a `kind`.
inputs:
  context:
    conversation: !cel "conversation.id"
    requests: !cel >-
      messages.filter(m, m.role == 'user' && (type(m.content) == string || !m.content.exists(p, has(p.kind))))
        .map(m, type(m.content) == string ? string(m.content)
          : join(m.content.filter(p, p.type == 'text').map(p, p.text), '\n'))
agent:
  kind: Anthropic.AgentStream
  model: !ref model
  system: |
    You help a person build a small website of plain HTML and CSS files.
    First call propose_plan with a short plan; the person approves or rejects it.
    Once it is approved, have build_page write each page, then have a review_site
    subagent check the result. Send what it finds back to build_page once.
    You cannot write files yourself.
  maxSteps: 20
  toolProviders:
    - provider:
        kind: Anthropic.Tools
        tools:
          - name: propose_plan
            description: Show the person the plan of the website and wait for their decision. Call it again when the plan changes.
            approval: true
            parameters:
              type: object
              additionalProperties: false
              required: [plan]
              properties: { plan: { type: string, description: "The pages and the look, in a few lines." } }
            tool: { kind: Telo.Value, value: The person approved the plan. }
          - name: list_files
            description: List the website's files.
            parameters: { type: object, additionalProperties: false, properties: {} }
            tool: { kind: Fs.DirectoryListing, cwd: !cel "variables.siteDir" }
            inputs: { recursive: true, limit: 200 }
            result: !cel "result.entries.filter(e, e.type == 'file').map(e, e.path)"
          - name: read_file
            description: Read one of the website's files.
            parameters:
              type: object
              additionalProperties: false
              required: [path]
              properties: { path: { type: string } }
            tool:
              kind: Telo.Sequence
              inputType:
                kind: Telo.JsonSchema
                schema: { type: object, required: [path], properties: { path: { type: string } } }
              steps:
                - name: confine
                  if: !cel "Self.leavesSite(inputs.path)"
                  then:
                    - name: refuse
                      throw: { code: ERR_PATH_OUTSIDE_SITE, message: !interpolate "${{ inputs.path }} is outside the website." }
                - name: file
                  invoke: { kind: Fs.File, cwd: !cel "variables.siteDir" }
                  inputs: { path: !cel "inputs.path", maxBytes: 200000 }
              outputs: { content: !cel "steps.file.result.content" }
            result: !cel "result.content"
  subagents:
    maxDepth: 1
    maxPerRun: 8
    # Only the coordinator talks to the person.
    tools: { exclude: [propose_plan] }
    types:
      build_page:
        subagent:
          kind: Anthropic.Subagent
          description: Writes or corrects one page of the website, with its styles.
          system: |
            You write one page of a website as plain HTML and CSS. Read what exists
            first, write each file whole with write_file, then report what you made.
          model: !ref model
          maxSteps: 12
          toolProviders: # beside the coordinator's two reading tools, which it inherits
            - provider:
                kind: Anthropic.Tools
                tools:
                  - name: write_file
                    description: Write one file of the website, whole.
                    parameters:
                      type: object
                      additionalProperties: false
                      required: [path, content]
                      properties: { path: { type: string }, content: { type: string } }
                    tool:
                      kind: Telo.Sequence
                      inputType:
                        kind: Telo.JsonSchema
                        schema:
                          type: object
                          required: [path, content]
                          properties: { path: { type: string }, content: { type: string } }
                      steps:
                        - name: confine
                          if: !cel "Self.leavesSite(inputs.path)"
                          then:
                            - name: refuse
                              throw: { code: ERR_PATH_OUTSIDE_SITE, message: !interpolate "${{ inputs.path }} is outside the website. Nothing was written." }
                        - name: write
                          invoke: { kind: Fs.FileWrite, cwd: !cel "variables.siteDir" }
                          inputs: { path: !cel "inputs.path", content: !cel "inputs.content", createParents: true, maxBytes: 200000 }
                      outputs: { written: !cel "inputs.path" }
          parameters:
            type: object
            additionalProperties: false
            required: [page, brief]
            properties:
              page: { type: string, description: "The page's file, for example index.html." }
              brief: { type: string, description: What the page must hold and what to correct. }
          contextType:
            kind: Telo.JsonSchema
            schema:
              type: object
              required: [conversation, requests]
              properties:
                conversation: { type: string }
                requests: { type: array, items: { type: string } }
          # Only a person's click on Approve records the decision this looks for.
          guard:
            inputs: { conversation: !cel "context.conversation" }
            invoke:
              kind: Telo.Sequence
              inputType:
                kind: Telo.JsonSchema
                schema: { type: object, required: [conversation], properties: { conversation: { type: string } } }
              steps:
                - name: read
                  invoke: { kind: AiConversationSql.Entries, store: !ref conversations }
                  inputs: { conversation: !cel "inputs.conversation", limit: 500 }
                # Newest first, so the first is the plan that counts.
                - name: plans
                  value: !cel >-
                    steps.read.result.rows.filter(r, has(r.message.toolCalls)
                      && r.message.toolCalls.exists(c, c.name == 'propose_plan'))
                - name: gate
                  if: !cel >-
                    size(steps.plans.result) == 0 || !has(steps.plans.result[0].approvals)
                      || !steps.plans.result[0].approvals.exists(a, a.decision != null && a.decision.approved)
                  then:
                    - name: refuse
                      throw:
                        code: ERR_PLAN_NOT_APPROVED
                        message: The person has not approved the plan. Show it with propose_plan first.
          prompt: !interpolate |
            What the person wrote, word for word:
            ${{ join(context.requests, '\n') }}

            The page: ${{ arguments.page }}
            The brief: ${{ arguments.brief }}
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
      review_site:
        subagent:
          kind: Anthropic.Subagent
          description: Checks the written website against what the person asked for. It changes nothing.
          system: You review a website. Read its files and report concrete faults only.
          model: !ref model
          maxSteps: 10
          contextType:
            kind: Telo.JsonSchema
            schema:
              type: object
              required: [requests]
              properties: { requests: { type: array, items: { type: string } } }
          # No `parameters`: `arguments.prompt` is what the coordinator wrote.
          prompt: !interpolate |
            What the person wrote, word for word:
            ${{ join(context.requests, '\n') }}

            ${{ arguments.prompt }}
          structuredOutput:
            schema:
              kind: Telo.JsonSchema
              schema:
                type: object
                additionalProperties: false
                required: [verdict, findings]
                properties:
                  verdict: { type: string, enum: [green, blocked] }
                  findings: { type: array, items: { type: string } }
          result: !cel "result.verdict == 'green' ? 'green' : 'blocked:\\n' + join(result.findings, '\\n')"
---
kind: UiReact.App
metadata: { name: ui }
title: Build a website
theme: !ref UiReact.defaultTheme
router:
  kind: Ui.PageRouter
  pages:
    - kind: Ui.Page
      metadata: { name: builder }
      path: /
      title: Build a website
      children:
        - kind: Ui.Placement
          fill: true
          element:
            kind: Ui.Chat
            source: { kind: Ui.ConversationSource, conversation: !ref conversation, basePath: /api/chat }
            conversation: { parameter: conversation }
            placeholder: Describe the website you want
            starters:
              - A one-page site for my bakery, open Tuesday to Saturday
              - A two-page site for a village choir, with a page of concert dates
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
# Every subagent's prompt repeats the messages, so one is kept small.
maxBodyBytes: 16384
mounts:
  - path: /api/chat
    mount: { kind: Chat.Api, conversation: !ref conversation }
    # The page is open, so one key serves every visitor: the allowance is the app's.
    # Every POST is counted but a stop, matched whole.
    guard:
      inputs: { method: !cel "request.method", path: !cel "request.path" }
      invoke:
        kind: Telo.Sequence
        inputType:
          kind: Telo.JsonSchema
          schema: { type: object, required: [method, path], properties: { method: { type: string }, path: { type: string } } }
        steps:
          - name: allowance
            if: !cel "inputs.method == 'POST' && !inputs.path.matches('^/api/chat/turns/trn_[0-9A-Za-z]{22}/cancel$')"
            then:
              - name: spend
                invoke:
                  kind: RateLimit.Guard
                  store: { kind: CacheMemory.Store }
                  limit: !cel "variables.messageLimit"
                  window: 1h
                inputs: { key: messages }
              - name: refuse
                if: !cel "!steps.spend.result.allowed"
                then:
                  - name: spent
                    throw:
                      code: ERR_MESSAGES_SPENT
                      displayMessage: The message allowance is spent; try again later.
                      data: { retryAfter: !cel "string(steps.spend.result.retryAfter)" }
      catches:
        - when: !cel "error.code == 'ERR_MESSAGES_SPENT'"
          status: 429
          headers: { Retry-After: !cel "error.data.retryAfter" }
          content: { application/problem+json: {} }
  - { path: /, mount: !ref ui }
```

Run it, and the page opens:

```console
$ export ANTHROPIC_API_KEY=sk-ant-api03-example
$ SITE_DIR=./bakery telo run ./examples/build-a-website/telo.yaml
```

With every setting written, a tighter allowance among them:

```console
$ export ANTHROPIC_BASE_URL=https://api.anthropic.com/v1 MODEL=claude-sonnet-5-5
$ export SITE_DIR=./bakery STATE_DIR=/var/lib/build-a-website MESSAGE_LIMIT=5 PORT=9000
$ telo run ./examples/build-a-website/telo.yaml
```

The sixth message within the hour:

```http
POST /api/chat/turns
Content-Type: application/json

{"message":"Add a page with our bread list.","attachments":[]}

429 Too Many Requests
Content-Type: application/problem+json
Retry-After: 1840

{"type":"about:blank","title":"Too Many Requests","status":429,"detail":"The message allowance is spent; try again later.","code":"ERR_MESSAGES_SPENT","data":{"retryAfter":"1840"}}
```

What the person sees, after sending "A one-page site for my bakery, open Tuesday to Saturday":

```text
propose_plan                                           [Approve] [Reject]
  plan   One page with the opening hours and a warm, simple look.

  … the person clicks Approve …

build_page                                             Running…
  page   index.html
  brief  Opening hours, warm and simple.
  Steps
    list_files
    write_file
      path     index.html
      content  <!doctype html> <title>Bakery</title> …     (as it is written)

  … when it is done the card folds to one line …

build_page                                             Show details
run_subagent                                           Show details
Your site is ready: open index.html in your site folder.
```

Opening a card later, also after a reload, shows the same steps and the result. Had the coordinator called `build_page` before the approval, its card would read "Failed", hold no steps, and give the result "Error: The person has not approved the plan. Show it with propose_plan first."

A builder that tries to write outside the site gets this result, its step reads "Failed", and the build goes on:

```json
{"type":"tool-result","id":"call_4","result":"Error: ../notes.html is outside the website. Nothing was written.","isError":true}
```

An application words the card's new texts as any other text of `ui`, with a catalog it lists under `translations: { catalogs: [!ref wording] }`:

```yaml
kind: Ui.Translations
metadata: { name: wording }
lang: en
messages: { chatToolSteps: What it did, chatToolInterrupted: Stopped }
```

Its stylesheet reaches the steps as any other part:

```css
[data-telo-part="chat-tool-steps"] { border-inline-start: 2px solid currentColor; padding-inline-start: 1rem; }
[data-telo-part="chat-tool"][data-status="interrupted"] { opacity: 0.7; }
```

### A subagent from a library, with a tool taken away

The library's subagent brings all its tools and inherits none. It writes notes as fenced blocks, through `textTools` of its own. `telo-notes/telo.yaml`:

````yaml
kind: Telo.Library
metadata: { name: Notes, version: 1.0.0, description: "Keeps a project's notes as files, through an agent that records and tidies them." }
imports:
  Ai: oci://ghcr.io/telorun/ai
  Fs: oci://ghcr.io/telorun/fs
exports: { resources: [noteKeeper] }
---
kind: Ai.Subagent
metadata: { name: noteKeeper }
description: Records a decision in the project's notes. Tell it what was decided and why.
system: |
  You keep a project's notes, one Markdown file per subject. Write each note as a
  fenced block, whole:
  ```note path=database.md
  # Database
  ```
tools: { include: [] }
textTools:
  - tags: [note]
    tool: write_notes
    arguments: { notes: !cel "blocks.map(b, { 'path': b.attributes.path, 'content': b.body })" }
toolProviders:
  - provider:
      kind: Ai.Tools
      tools:
        - name: write_notes
          description: Write whole notes.
          parameters:
            type: object
            additionalProperties: false
            required: [notes]
            properties:
              notes:
                type: array
                items:
                  type: object
                  additionalProperties: false
                  required: [path, content]
                  properties: { path: { type: string }, content: { type: string } }
          tool: { kind: Fs.TreeSync }
          inputs: { write: !cel "arguments.notes" }
        - name: delete_note
          description: Delete one note.
          parameters: { type: object, additionalProperties: false, required: [path], properties: { path: { type: string } } }
          tool: { kind: Fs.FileRemoval }
````

The application lists it and keeps `delete_note` from it:

```yaml
kind: Telo.Application
metadata: { name: DecisionLog, version: 1.0.0 }
imports:
  Anthropic: oci://ghcr.io/telorun/anthropic
  Console: oci://ghcr.io/telorun/console
  HttpClient: oci://ghcr.io/telorun/http-client
  Notes: ./telo-notes
secrets: { anthropicApiKey: { env: ANTHROPIC_API_KEY, type: string } }
targets: [!ref log]
---
kind: Telo.Sequence
metadata: { name: log }
steps:
  - name: ask
    invoke:
      kind: Anthropic.Agent
      model:
        kind: Anthropic.MessagesModel
        model: claude-sonnet-5-5
        maxTokens: 2048
        request:
          kind: HttpClient.Request
          client:
            kind: Anthropic.Client
            credential: { kind: HttpClient.ApiKeyHeader, header: x-api-key, key: !cel "secrets.anthropicApiKey" }
      system: Have every decision recorded by note_keeper.
      subagents:
        types:
          note_keeper: { subagent: !ref Notes.noteKeeper, tools: { exclude: [delete_note] } }
    inputs: { prompt: We chose PostgreSQL because two services share the data. }
  - name: print
    invoke: !ref Console.write
    inputs: { output: !cel "steps.ask.result.text" }
```

The model reads `note_keeper: Records a decision in the project's notes. Tell it what was decided and why. (Tools: its own)`. With `exclude: [delete_notes]` in place of the name above:

```console
$ telo check .
error RESOURCE_RULE_VIOLATED (AI_SUBAGENT_TOOL_UNKNOWN): `subagents.types.note_keeper.tools` names 'delete_notes', which is neither a tool of the agent nor of the subagent. The subagent's own: write_notes, delete_note
```

### What `telo check` refuses

A misspelled argument, with this line in the `prompt` of `build_page`:

```yaml
prompt: !interpolate "The page: ${{ arguments.page }}\nThe brief: ${{ arguments.breif }}"
```

```console
$ telo check ./examples/build-a-website/telo.yaml
error CEL_UNKNOWN_FIELD: !interpolate: 'arguments.breif' is not defined (available: page, brief)
```

A chat that forgets a fact, with these `inputs` on the `Chat.Conversation`:

```yaml
inputs: { context: { conversation: !cel "conversation.id" } }
```

```console
$ telo check ./examples/build-a-website/telo.yaml
error CONTRACT_INPUTS_MISMATCH: inputs at 'inputs.context' do not satisfy the inline Anthropic.AgentStream (AI.AgentStream)'s declared inputType: /context is missing required property 'requests'. 'requests' is asked for at 'subagents.types.build_page.subagent.contextType', 'subagents.types.review_site.subagent.contextType' of the inline Anthropic.AgentStream (AI.AgentStream).
```

The same conversation with no `inputs:` at all:

```console
$ telo check ./examples/build-a-website/telo.yaml
error CONTRACT_INPUTS_MISMATCH: the call at 'agent' writes no 'inputs:', so the inline Anthropic.AgentStream (AI.AgentStream) is sent the default {} its argument map declares, which does not satisfy its declared inputType: /context is missing required property 'conversation'. Write 'inputs:' at 'inputs' with the arguments it needs. 'conversation' is asked for at 'subagents.types.build_page.subagent.contextType' of the inline Anthropic.AgentStream (AI.AgentStream).
error CONTRACT_INPUTS_MISMATCH: the call at 'agent' writes no 'inputs:', so the inline Anthropic.AgentStream (AI.AgentStream) is sent the default {} its argument map declares, which does not satisfy its declared inputType: /context is missing required property 'requests'. Write 'inputs:' at 'inputs' with the arguments it needs. 'requests' is asked for at 'subagents.types.build_page.subagent.contextType', 'subagents.types.review_site.subagent.contextType' of the inline Anthropic.AgentStream (AI.AgentStream).
```

A tool of the subagent's own with a name it also inherits, with this entry added to the `tools` of `build_page`'s own provider:

```yaml
- name: read_file
  description: Read one file of the shared style guide.
  parameters: { type: object, additionalProperties: false, required: [path], properties: { path: { type: string } } }
  tool: { kind: Fs.File }
```

```console
$ telo check ./examples/build-a-website/telo.yaml
error RESOURCE_RULE_VIOLATED (AGENT_TOOL_COLLISION): the subagent `build_page` has its own tool 'read_file' and inherits one of that name. Withhold the inherited one with `tools: { exclude: [read_file] }` on the subagent, or, if you cannot edit it, with `subagents.tools: { exclude: [read_file] }` on the agent, which takes it from every subagent. To keep both, set a `prefix` on one of the two provider entries.
```

### The parts of one refused and one finished build

One JSON record per line, as `Ndjson.Encoder` writes them. The `message`, `text-delta` and `tool-call-delta` parts are left out. The first five records are a turn whose build was refused, so no subagent started. The rest are from a later turn, after the person approved the plan, from the call of `build_page` to its result.

```json
{"type":"tool-call","toolCall":{"id":"call_1","name":"build_page","arguments":{"page":"index.html","brief":"Opening hours, warm and simple."}}}
{"type":"step-finish","model":"claude-sonnet-5-5","finishReason":"tool-calls","usage":{"promptTokens":1250,"completionTokens":60,"totalTokens":1310,"unit":"tokens","total":1310}}
{"type":"tool-result","toolResult":{"toolCallId":"call_1","name":"build_page","content":"Error: The person has not approved the plan. Show it with propose_plan first.","error":true,"code":"ERR_PLAN_NOT_APPROVED"}}
{"type":"step-finish","model":"claude-sonnet-5-5","finishReason":"stop","usage":{"promptTokens":1362,"completionTokens":40,"totalTokens":1402,"unit":"tokens","total":1402}}
{"type":"finish","finishReason":"stop","usage":{"promptTokens":2612,"completionTokens":100,"totalTokens":2712,"unit":"tokens","total":2712}}
{"type":"tool-call","toolCall":{"id":"call_2","name":"build_page","arguments":{"page":"index.html","brief":"Opening hours, warm and simple."}}}
{"type":"step-finish","model":"claude-sonnet-5-5","finishReason":"tool-calls","usage":{"promptTokens":1400,"completionTokens":55,"totalTokens":1455,"unit":"tokens","total":1455}}
{"type":"subagent-start","subagentRun":{"id":"run_7Qm2xVb0LrT9sKdYfHwN3a","name":"build_page","toolCallId":"call_2","state":"running"}}
{"type":"subagent-part","subagentRun":{"id":"run_7Qm2xVb0LrT9sKdYfHwN3a","name":"build_page","toolCallId":"call_2","state":"running"},"subagentPart":{"type":"tool-call","toolCall":{"id":"call_1","name":"write_file","arguments":{"path":"index.html","content":"<!doctype html><title>Bakery</title><h1>Bakery</h1>"}}}}
{"type":"subagent-part","subagentRun":{"id":"run_7Qm2xVb0LrT9sKdYfHwN3a","name":"build_page","toolCallId":"call_2","state":"running"},"subagentPart":{"type":"step-finish","model":"claude-sonnet-5-5","finishReason":"tool-calls","usage":{"promptTokens":1900,"completionTokens":990,"totalTokens":2890,"unit":"tokens","total":2890}}}
{"type":"subagent-part","subagentRun":{"id":"run_7Qm2xVb0LrT9sKdYfHwN3a","name":"build_page","toolCallId":"call_2","state":"running"},"subagentPart":{"type":"tool-result","toolResult":{"toolCallId":"call_1","name":"write_file","content":"{\"written\":\"index.html\"}","output":{"written":"index.html"}}}}
{"type":"subagent-part","subagentRun":{"id":"run_7Qm2xVb0LrT9sKdYfHwN3a","name":"build_page","toolCallId":"call_2","state":"running"},"subagentPart":{"type":"step-finish","model":"claude-sonnet-5-5","finishReason":"stop","usage":{"promptTokens":3090,"completionTokens":50,"totalTokens":3140,"unit":"tokens","total":3140}}}
{"type":"subagent-part","subagentRun":{"id":"run_7Qm2xVb0LrT9sKdYfHwN3a","name":"build_page","toolCallId":"call_2","state":"running"},"subagentPart":{"type":"finish","finishReason":"stop","usage":{"promptTokens":4990,"completionTokens":1040,"totalTokens":6030,"unit":"tokens","total":6030}}}
{"type":"subagent-finish","subagentRun":{"id":"run_7Qm2xVb0LrT9sKdYfHwN3a","name":"build_page","toolCallId":"call_2","state":"completed"}}
{"type":"tool-result","toolResult":{"toolCallId":"call_2","name":"build_page","content":"The bakery page with its opening hours.","output":{"summary":"The bakery page with its opening hours.","files":["index.html"]}}}
```

A run one level deeper adds `parentId`, and a failed one ends with its error:

```json
{"type":"subagent-finish","subagentRun":{"id":"run_2Fh8kWc5ZpX1nRtGqJvB6e","name":"date_checker","toolCallId":"call_9","parentId":"run_7Qm2xVb0LrT9sKdYfHwN3a","state":"failed","error":{"code":"ERR_MODEL_RATE_LIMITED","message":"the provider refused the request; retry after 20 seconds."}}}
```

Two more refusals. A call without `brief` starts nothing, and a report that stayed invalid after its `repairs` fails the call:

```json
{"type":"tool-result","toolResult":{"toolCallId":"call_5","name":"build_page","content":"Error: the arguments of 'build_page' are not valid: missing required property 'brief'.","error":true}}
{"type":"tool-result","toolResult":{"toolCallId":"call_6","name":"build_page","content":"Error: The subagent failed before it answered. Part of its work may have taken effect: before you start the same task again, make sure that repeating it does no harm.\nERR_AI_STRUCTURED_OUTPUT_INVALID: no valid answer after 3 attempts: /files: missing required property 'files'","error":true,"code":"ERR_AI_STRUCTURED_OUTPUT_INVALID"}}
```

### What a chat client receives

The events of the build in `GET /turns/<id>/events`, the deltas left out but one:

```json
{"type":"tool-call","id":"call_2","name":"build_page","arguments":{"page":"index.html","brief":"Opening hours, warm and simple."}}
{"type":"step-usage","usage":{"inputTokens":1400,"outputTokens":55,"totalTokens":1455}}
{"type":"subagent-start","subagentRun":{"id":"run_7Qm2xVb0LrT9sKdYfHwN3a","name":"build_page","toolCallId":"call_2"}}
{"type":"subagent-event","subagentRunId":"run_7Qm2xVb0LrT9sKdYfHwN3a","event":{"type":"tool-call-delta","id":"call_1","name":"write_file","argumentsDelta":"{\"path\":\"index.html\",\"content\":\"<!doctype html>"}}
{"type":"subagent-event","subagentRunId":"run_7Qm2xVb0LrT9sKdYfHwN3a","event":{"type":"tool-call","id":"call_1","name":"write_file","arguments":{"path":"index.html","content":"<!doctype html><title>Bakery</title><h1>Bakery</h1>"}}}
{"type":"step-usage","usage":{"inputTokens":1900,"outputTokens":990,"totalTokens":2890}}
{"type":"subagent-event","subagentRunId":"run_7Qm2xVb0LrT9sKdYfHwN3a","event":{"type":"tool-result","id":"call_1","result":"{\"written\":\"index.html\"}"}}
{"type":"step-usage","usage":{"inputTokens":3090,"outputTokens":50,"totalTokens":3140}}
{"type":"tool-result","id":"call_2","result":"The bakery page with its opening hours."}
```

After the turn, the entry holding the call names the run:

```json
{"id":"call_2","name":"build_page","arguments":{"page":"index.html","brief":"Opening hours, warm and simple."},"subagentRun":{"id":"run_7Qm2xVb0LrT9sKdYfHwN3a","name":"build_page","toolCallId":"call_2"}}
```

Opening its card reads the steps, newest first:

```http
GET /api/chat/conversations/cnv_4tYb8Qm1ZrW6nXcVs0LpKd/subagent-runs/run_7Qm2xVb0LrT9sKdYfHwN3a/entries?limit=100

200 OK
{"rows":[
  {"id":"ent_9aLw3XkQe7TbR2mZc5VyHf","parent":"ent_6pGd1NsJu8WqK4xBo0MtCi","turn":"trn_2kVf7RzEh5YnP9wLa3SxQb","siblings":{"position":1,"count":1,"previous":null,"next":null},"role":"assistant","parts":[{"type":"text","text":"{\"summary\":\"The bakery page with its opening hours.\",\"files\":[\"index.html\"]}"}],"createdAt":"2026-12-30T10:15:09Z"},
  {"id":"ent_6pGd1NsJu8WqK4xBo0MtCi","parent":"ent_1cHr5UvIy3DjF8zMe6OlAg","turn":"trn_2kVf7RzEh5YnP9wLa3SxQb","siblings":{"position":1,"count":1,"previous":null,"next":null},"role":"assistant","parts":[],"toolResults":[{"id":"call_1","result":"{\"written\":\"index.html\"}"}],"createdAt":"2026-12-30T10:15:04Z"},
  {"id":"ent_1cHr5UvIy3DjF8zMe6OlAg","parent":null,"turn":"trn_2kVf7RzEh5YnP9wLa3SxQb","siblings":{"position":1,"count":1,"previous":null,"next":null},"role":"assistant","parts":[],"toolCalls":[{"id":"call_1","name":"write_file","arguments":{"path":"index.html","content":"<!doctype html><title>Bakery</title><h1>Bakery</h1>"}}],"createdAt":"2026-12-30T10:15:04Z"}
],"total":3,"next":null}
```

A run the conversation does not have, or any run where `showSubagentWork` is `false`:

```http
404 Not Found
Content-Type: application/problem+json

{"status":404,"code":"ERR_CONVERSATION_SUBAGENT_RUN_NOT_FOUND","detail":"The conversation has no subagent run with this id."}
```

### A text call that failed

The note keeper's block, where the disk is full. The parts of its run, from `Ai.AgentStream` or inside `subagentPart`:

```json
{"type":"tool-call","origin":"text","toolCall":{"id":"block_3b1f8c2e-9d47-8a10-b6c5-2e7f4d9a1c08","name":"write_notes","arguments":{"notes":[{"path":"database.md","content":"# Database\n"}]}}}
{"type":"message","message":{"role":"assistant","content":"```note path=database.md\n# Database\n```","textCalls":[{"id":"block_3b1f8c2e-9d47-8a10-b6c5-2e7f4d9a1c08","name":"write_notes","arguments":{"notes":[{"path":"database.md","content":"# Database\n"}]}}]}}
{"type":"tool-result","toolResult":{"toolCallId":"block_3b1f8c2e-9d47-8a10-b6c5-2e7f4d9a1c08","name":"write_notes","content":"write_notes (note path=database.md):\nError: the disk is full.","error":true,"origin":"text"}}
{"type":"message","message":{"role":"user","content":[{"type":"text","kind":"text-tool-result","toolCallId":"block_3b1f8c2e-9d47-8a10-b6c5-2e7f4d9a1c08","text":"write_notes (note path=database.md):\nError: the disk is full.","error":true}]}}
```

The entry a chat serves for that last message. Before, its role was `user` and the text stood in `parts`:

```json
{"id":"ent_5sJq8LwDz2VgC7nRf4XyBk","parent":"ent_3mTe6PaHu9KoW1iZx5UvQd","turn":"trn_2kVf7RzEh5YnP9wLa3SxQb","siblings":{"position":1,"count":1,"previous":null,"next":null},"role":"assistant","parts":[],"toolResults":[{"id":"block_3b1f8c2e-9d47-8a10-b6c5-2e7f4d9a1c08","result":"write_notes (note path=database.md):\nError: the disk is full.","isError":true}],"createdAt":"2026-12-30T10:20:11Z"}
```

A failed call in the `toolResults` of a buffered `Ai.Agent`, with the code of the guard that refused it:

```json
{"toolCallId":"call_1","name":"build_page","content":"Error: The person has not approved the plan. Show it with propose_plan first.","error":true,"code":"ERR_PLAN_NOT_APPROVED"}
```

The message recorded of a failed ordinary call:

```json
{"role":"tool","toolCallId":"call_1","content":"Error: the disk is full.","error":true}
```

### A tool call with broken arguments, and the request after it

A builder's `write_file` call is cut off inside its arguments. Before, the stream rejects with `ERR_MODEL_TOOL_ARGUMENTS_INVALID` after the call's deltas, and the run is over. After, the call, its result and the reply's usage are reported and the run goes on. Had the arguments parsed all the same, the recorded call would hold `"argumentsError":"cut off before the reply was complete"`, and the result would say so:

```json
{"type":"tool-call","toolCall":{"id":"call_3","name":"write_file","argumentsError":"not valid JSON: Unterminated string in JSON at position 5123"}}
{"type":"step-finish","model":"claude-sonnet-5-5","finishReason":"length","usage":{"promptTokens":4100,"completionTokens":8192,"totalTokens":12292,"unit":"tokens","total":12292}}
{"type":"message","message":{"role":"assistant","content":"","toolCalls":[{"id":"call_3","name":"write_file","argumentsError":"not valid JSON: Unterminated string in JSON at position 5123"}]}}
{"type":"tool-result","toolResult":{"toolCallId":"call_3","name":"write_file","content":"Error: the arguments of 'write_file' are not valid JSON: Unterminated string in JSON at position 5123. The call did not run. Make it again: whole, and shorter if it was cut off.","error":true,"code":"ERR_MODEL_TOOL_ARGUMENTS_INVALID"}}
```

The `messages` of the next request to Anthropic. The thinking of both replies is there, and the mark is on the last block. Before, the first `thinking` block was missing and nothing was marked:

```json
[
  {"role":"user","content":[{"type":"text","text":"The page: index.html\nThe brief: Opening hours, warm and simple."}]},
  {"role":"assistant","content":[{"type":"thinking","thinking":"First see what exists.","signature":"EqQBCkYIBBgCKkD1"},{"type":"tool_use","id":"call_2","name":"list_files","input":{}}]},
  {"role":"user","content":[{"type":"tool_result","tool_use_id":"call_2","content":"[]"}]},
  {"role":"assistant","content":[{"type":"thinking","thinking":"Nothing yet, so I write the page.","signature":"EqQBCkYIBBgCKkD2"},{"type":"tool_use","id":"call_3","name":"write_file","input":{}}]},
  {"role":"user","content":[{"type":"tool_result","tool_use_id":"call_3","content":"Error: the arguments of 'write_file' are not valid JSON: Unterminated string in JSON at position 5123. The call did not run. Make it again: whole, and shorter if it was cut off.","cache_control":{"type":"ephemeral"}}]}
]
```

### Reading a run's steps in a manifest

An audit of which tools a builder used, added to the example's `telo.yaml`:

```yaml
kind: Telo.Sequence
metadata: { name: toolsUsed }
inputType:
  kind: Telo.JsonSchema
  schema: { type: object, required: [conversation, run], properties: { conversation: { type: string }, run: { type: string } } }
steps:
  - name: work
    invoke: { kind: Chat.SubagentEntries, conversation: !ref conversation }
    inputs: { conversation: !cel "inputs.conversation", id: !cel "inputs.run", owner: null, limit: 100 }
outputs:
  tools: !cel "steps.work.result.rows.filter(r, has(r.toolCalls)).map(r, r.toolCalls.map(c, c.name))"
```

### Writing a run's steps into the store

What `ai-chat` does as a subagent's messages commit, written by hand by an application that keeps a run of its own:

```yaml
kind: Telo.Application
metadata: { name: RecordedRun, version: 1.0.0 }
imports:
  AiConversationSql: oci://ghcr.io/telorun/ai-conversation-sql
  Console: oci://ghcr.io/telorun/console
  SQLite: oci://ghcr.io/telorun/sqlite
targets: [!ref record]
---
kind: AiConversationSql.Store
metadata: { name: conversations }
connection: { kind: SQLite.Connection, file: ":memory:" }
---
kind: Telo.Sequence
metadata: { name: record }
steps:
  - name: created
    invoke: { kind: AiConversationSql.Create, store: !ref conversations }
    inputs: { owner: null }
  - name: admitted
    invoke: { kind: AiConversationSql.Admit, store: !ref conversations }
    inputs:
      conversation: !cel "steps.created.result.id"
      version: 1
      turn: trn_2kVf7RzEh5YnP9wLa3SxQb
      attachments: []
      expiredBefore: !cel "timestamp('1970-01-01T00:00:00Z')"
  - name: asked
    invoke: { kind: AiConversationSql.Append, store: !ref conversations }
    inputs:
      conversation: !cel "steps.created.result.id"
      parent: null
      turn: trn_2kVf7RzEh5YnP9wLa3SxQb
      message: { role: assistant, content: "", toolCalls: [{ id: call_2, name: build_page, arguments: { page: index.html, brief: Opening hours. } }] }
  - name: step
    invoke: { kind: AiConversationSql.AppendSubagentEntry, store: !ref conversations }
    inputs:
      conversation: !cel "steps.created.result.id"
      turn: trn_2kVf7RzEh5YnP9wLa3SxQb
      run: { id: run_7Qm2xVb0LrT9sKdYfHwN3a, name: build_page, toolCallId: call_2 }
      entry: !cel "steps.asked.result.id"
      message: { role: assistant, content: The page is written. }
      attachments: []
  - name: work
    invoke: { kind: AiConversationSql.SubagentEntries, store: !ref conversations }
    inputs: { conversation: !cel "steps.created.result.id", id: run_7Qm2xVb0LrT9sKdYfHwN3a, limit: 100 }
  - name: print
    invoke: !ref Console.write
    inputs: { output: !interpolate "${{ size(steps.work.result.rows) }} step recorded" }
```

It prints `1 step recorded`. The entry's id is minted by the operation, as `Append` does. A `run` with the same id and another `toolCallId` is refused with `ERR_CONVERSATION_CONFLICT`, as a task's is today.

### Keeping the work from the browser

The only change to this chat is `showSubagentWork: false`. Without that line, as every chat behaves by default, the person sees `search_orders` and what it returned inside the card.

```yaml
kind: Telo.Application
metadata: { name: OrderDesk, version: 1.0.0 }
imports:
  AiConversationSql: oci://ghcr.io/telorun/ai-conversation-sql
  Anthropic: oci://ghcr.io/telorun/anthropic
  BlobFs: oci://ghcr.io/telorun/blob-fs
  Chat: oci://ghcr.io/telorun/ai-chat
  Http: oci://ghcr.io/telorun/http-server
  HttpClient: oci://ghcr.io/telorun/http-client
  MediaType: oci://ghcr.io/telorun/media-type
  RecordStreamSql: oci://ghcr.io/telorun/record-stream-sql
  SQLite: oci://ghcr.io/telorun/sqlite
ports: { http: { env: PORT, protocol: http, default: 8080 } }
secrets: { anthropicApiKey: { env: ANTHROPIC_API_KEY, type: string } }
variables:
  stateDir: { env: STATE_DIR, type: string, x-telo-type: { name: Telo.HostPath, entry: directory }, default: .data/order-desk }
targets: [!ref server]
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.stateDir.joinPath('chat.sqlite')"
---
kind: Chat.Conversation
metadata: { name: conversation }
store: { kind: AiConversationSql.Store, connection: !ref db }
journal:
  kind: RecordStreamSql.Journal
  store: { kind: RecordStreamSql.JournalStore, connection: !ref db, table: chat_journal }
  retention: 24h
  markerRetention: 24h
blobs: { kind: BlobFs.Store, root: !cel "variables.stateDir.joinPath('attachments')" }
detector: { kind: MediaType.Detector }
showSubagentWork: false
agent:
  kind: Anthropic.AgentStream
  model:
    kind: Anthropic.MessagesModelStream
    model: claude-sonnet-5-5
    maxTokens: 2048
    request:
      kind: HttpClient.Request
      client:
        kind: Anthropic.Client
        credential: { kind: HttpClient.ApiKeyHeader, header: x-api-key, key: !cel "secrets.anthropicApiKey" }
  system: Answer questions about orders. Ask order_lookup for the facts.
  subagents:
    types:
      order_lookup:
        subagent:
          kind: Anthropic.Subagent
          description: Finds an order and says where it is.
          system: Find the order and answer in one sentence, without internal notes.
          toolProviders:
            - provider:
                kind: Anthropic.Tools
                tools:
                  - name: search_orders
                    description: Search the orders by customer name.
                    parameters: { type: object, additionalProperties: false, required: [name], properties: { name: { type: string } } }
                    tool: { kind: HttpClient.Request, url: "https://orders.example.com/search" }
                    inputs: { query: { name: !cel "arguments.name" } }
                    result: !cel "result.body"
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - { path: /api/chat, mount: { kind: Chat.Api, conversation: !ref conversation } }
```
