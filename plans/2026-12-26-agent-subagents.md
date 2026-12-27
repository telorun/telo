---
status: draft
priority: medium
depends-on: [2026-12-26-agent-background-tasks.md]
packages:
  [
    modules/ai,
    modules/ai-conversation,
    modules/ai-conversation-sql,
    modules/ai-chat,
    modules/conversation,
    modules/ui,
    modules/ui-react,
    modules/ui-react-radix,
    examples/chat,
    apps/hub,
    docs,
  ]
refinement: not-ready
---

# Subagents an agent creates itself

## Problem

An agent can hand work to another agent only when the author declared that agent beforehand, as an `Ai.Agent` mounted through `Ai.Tools`, with its own prompt and its own list of tools:

```yaml
toolProviders:
  - provider: !ref workspaceTools
  - provider:
      kind: Ai.Tools
      tools:
        - name: research
          description: Researches a topic.
          parameters: { type: object, required: [topic], properties: { topic: { type: string } } }
          inputs: { prompt: !cel "arguments.topic" }
          result: !cel "result.text"
          tool:
            kind: Ai.Agent
            model: !ref model
            system: You research one topic.
            toolProviders: [{ provider: !ref workspaceTools }] # listed a second time
```

The author has to foresee every kind of help the model may want. A task that splits in a way nobody planned stays in one conversation, where every file read and every search result fills the context the model still needs for the answer.

Claude Code's agent tool removes the foresight: the model writes the prompt and picks the tools when it calls.

## Constraints

None.

## Surface

**Added**

- `subagents` on `Ai.Agent` and `Ai.AgentStream` — offers the model the `run_subagent` tool; `{}` is complete.
  - `model` — the model subagents run on, `Ai.Model` or `Ai.ModelStream` as the agent's own; default the agent's.
  - `system` — their system prompt; default the run's own.
  - `maxSteps` — integer of at least 1; default the agent's.
  - `maxPerRun` — how many one run may start, integer of at least 1; default 10.
- `run_subagent` (`prompt`, `description`, `tools`, `run_in_background`) — the tool the model sees.
- `subagents` on `Ai.Agent`'s output — always present, one `{ toolCallId, description, stepCount, usage, limit?, error? }` per subagent the run ran itself, and empty when there is none.
- Stream part `subagent-step`, with the member `subagentStep`.
- `ERR_AGENT_SUBAGENT_CALL_INVALID` — the model's call has no `prompt` or `description`, a blank one included, or its `tools` is not a list of names a subagent may be given.
- `ai.agent.subagent` — attribute, `true`, of a subagent's `invoke_agent` span.
- Turn event `subagent-step` (`toolCallId`, `description`, `step`, `calledTools`).
- Page text `chatSubagentStep`; renderer part `chat-subagent-step`.

**Changed**

- `usage` of both agents — includes every subagent the run ran itself.
- The `throws:` of both agents — include the codes of `subagents.model`.
- `cancel_task` — also offered when `subagents` is present.
- `AGENT_TOOL_COLLISION` / `ERR_AGENT_TOOL_COLLISION` — also raised for a tool named `run_subagent` or `cancel_task` beside `subagents`.
- `Ai.BackgroundTask`, `AiConversation.Task` and `Conversation.Task` — carry a subagent's `description`; for any other tool it is absent, and `null` on `AiConversation.Task`.
- `AiConversation.CreateTask` and the store's `createTask` — take an optional `description`.
- `AiConversationSql.Store` schema version — 4 becomes 5, additive: one nullable column on `<tablePrefix>tasks`.

**Removed**

None.

## Vocabulary

None.

## Impact

- **Performance:** none without `subagents`; with it each model request carries one more tool, and each subagent makes model calls of its own.
- **Complexity:** the agent loop becomes callable with another conversation, tool set and model, a report of denied calls, two rules for what `usage` counts, one progress part mapped to a turn event and drawn on the card, and one more column on a task with a migration.

## Solution

### What an author writes

```yaml
kind: Ai.Agent
metadata: { name: assistant }
model: !ref model
subagents: {}
toolProviders:
  - provider: !ref workspaceTools
```

A subagent is the same agent's loop, run again with a fresh conversation and a subset of the tools the agent has already assembled: same providers, prefixes and filters. Nothing is listed twice, and nothing refers back to the agent, so there is no reference cycle. Each setting can be given for subagents alone:

```yaml
subagents:
  model: !ref smallModel # the agent's model when omitted
  system: You look one thing up and answer in at most five sentences. # the run's own when omitted
  maxSteps: 12 # the agent's when omitted
  maxPerRun: 6 # 10 when omitted
```

### What the model sees

`run_subagent` takes:

| Argument | Meaning |
| --- | --- |
| `prompt` | Required. The whole task; the subagent sees nothing of the conversation. |
| `description` | Required. A short label, shown to people. Past 100 characters it is cut, ending in `…`; the call's `arguments` keep it whole. |
| `tools` | Optional. Names from the parent's own tools. Omitted: every tool the parent holds. `[]`: none. |
| `run_in_background` | Optional, as on any background tool. |

```json
{ "name": "run_subagent",
  "description": "Hand a self-contained task to a subagent. It sees nothing of this conversation and answers with one text. It cannot ask the person for approval, so make calls that need approval yourself. Start several in one reply to run them side by side.",
  "parameters": { "type": "object", "additionalProperties": false, "required": ["prompt", "description"],
    "properties": {
      "prompt": { "type": "string", "description": "The whole task, with everything the subagent needs to know." },
      "description": { "type": "string", "description": "A label of a few words, shown to people." },
      "tools": { "type": "array", "items": { "type": "string" }, "description": "Names of the tools it may use, from your own. Leave out for all of them." },
      "run_in_background": { "type": "boolean", "description": "Set to true to start this and go on without waiting. You are told automatically when it ends; do not wait for it or call it again." } } } }
```

`run_subagent` and `cancel_task` are not among the names a subagent may be given.

The answer is the subagent's final text, bounded by `maxToolResultBytes`. A call whose `prompt` or `description` is missing or blank, or whose `tools` is not a list of names a subagent may be given, starts nothing, in the background too, and does not count towards `maxPerRun`. It fails with `ERR_AGENT_SUBAGENT_CALL_INVALID`, and `onToolError` applies. A call past `maxPerRun` is an error result telling the model to do the work itself, and never throws.

### What a subagent may do

A subagent can do nothing its parent could not do itself.

- Its tools are a subset of the parent's, by the names the parent's model sees.
- Both kinds of approval gate apply to each of its calls, and the approver is asked as for the parent.
- A gated call with no approver, or one the approver defers, is **denied**. The subagent is told that the call needs a person's approval it cannot ask for. The parent's result opens with the denied calls, name and arguments, so the parent can make the call itself, which asks the person as usual. Such a tool is still offered: whether a call needs approval may depend on its arguments.

  What the subagent is told, and how its answer then reaches the parent:

  ```
  Denied: the call to "save_note" was not approved and did not run. Reason: it needs a person's approval, which a subagent cannot ask for. Do without it, or put what is needed in your answer.
  ```

  ```
  Not run, because each needs a person's approval. Make the call yourself if it is still wanted:
  - save_note {"filename":"bicycle","content":"The safety bicycle of 1885 made cycling popular."}

  I wrote the note but could not save it. The safety bicycle of 1885 made cycling popular.
  ```
- The caller's `context` reaches its tools unchanged, and a `textTools` entry works when the subagent holds its tool.
- `run_subagent` itself is never gated: it has no effect of its own, and every call beneath it is judged.

### What it runs with

| Setting | A subagent gets |
| --- | --- |
| Conversation | One user message, `prompt`. |
| System prompt | `subagents.system`, else the run's own (a caller's `system` included), then the fixed note below. |
| `options` | The run's, on the agent's model. With `subagents.model`, only that model's own. |
| `maxSteps` | At the limit it always concludes, with the built-in concluding prompt and never the agent's `conclusionPrompt`, and the answer opens by saying so. |
| `resolver`, `approver`, `onToolError`, `maxToolResultBytes` | The agent's. |
| `maxParallelTools` | The agent's number, for the calls of each of its own replies. |

A subagent run through `Ai.RunTask` gets the agent's own `system` and `options`, because that operation is not given those a caller passed to the run. A chat passes neither.

The note, and the opening of an answer that ran out of steps:

```
You are a subagent. Your reply goes to the agent that started you, not to a person. Your tools: wikipedia_lookup, save_note. You cannot ask a person for approval.
```

```
The subagent reached its limit of 12 steps before it was done. What it has:

The safety bicycle of 1885 made cycling popular. I did not reach the years before 1860.
```

### Bounds and cost

A subagent is never offered `run_subagent`: one level, and no depth setting. A foreground subagent holds one `maxParallelTools` slot; a background one counts against `maxBackgroundTasks`. Each runs up to `maxParallelTools` tools of its own, so with the defaults four foreground and four background subagents can have 32 tool calls at work. `maxParallelTools: 2` makes that 12. With `1`, foreground subagents run one after another, each with one tool at a time. `maxPerRun` bounds the total; in a chat a run is one turn, so with `maxUnattendedTurns` at its default of 10 one message can lead to 11 turns and 110 subagents, each making up to `maxSteps` model calls, and one more to conclude. `maxPerRun` and `maxUnattendedTurns` lower that.

A run's `usage` counts every subagent it ran itself, in the foreground or background, whether it completed, failed or was cancelled, and `Ai.Agent` itemises each. A subagent run through `Ai.RunTask`, as every background one in a chat is, is in no run's `usage`: its tokens are on its own `invoke_agent` span.

### In the background

`subagents` is enough; no `background` entry is needed. A background subagent is an ordinary task: same id, start answer, states, notification and `cancel_task`, and in a chat the same survival past the turn, unattended turn, Stop button and `tasks.timeout`, which bounds it as a whole, all its steps included. A cancelled one is told and causes no model call. Its task carries the `description`, so three running subagents can be told apart. The agent sets it, already cut, so whoever holds or shows a task needs to know no tool's arguments.

```json
{ "id": "tsk_7Qm2xVb0LrT9sKdYfHwN3a", "state": "completed", "description": "Bicycle history",
  "toolCall": { "id": "call_1", "name": "run_subagent", "arguments": { "prompt": "Summarise the history of the bicycle in five sentences, with sources.", "description": "Bicycle history", "tools": ["wikipedia_lookup"], "run_in_background": true } },
  "content": "The safety bicycle of 1885 made cycling popular." }
```

The same task while it runs, in the `tasks` of `GET /conversations/{id}`. Before, it has no `description`:

```json
{ "id": "tsk_7Qm2xVb0LrT9sKdYfHwN3a", "toolCallId": "call_1", "name": "run_subagent", "description": "Bicycle history", "state": "running", "startedAt": "2026-12-26T10:03:58Z", "endedAt": null }
```

Inside a subagent every tool runs in the foreground. It is not offered `run_in_background` or `cancel_task`. Several calls in one reply still run side by side.

### When it fails

| Case | Result |
| --- | --- |
| Its model call fails, or a tool fails under `onToolError: throw` | The `run_subagent` call fails and follows the parent's `onToolError`. |
| Its approver or resolver fails, in the foreground | The parent's run fails, as for its own calls. |
| Any failure, in the background | A `failed` notification. |
| The run is cancelled or its stream abandoned | Foreground subagents, and background ones the run holds, are cancelled. |
| A tool suspends a durable run | Propagates, as from the parent's own tool. |

The model errors of `subagents.model` join the agent's declared throws, so a route's `catches:` may name them.

### What is visible

The parent's `messages`, `steps` and `toolResults` hold only its own call and the answer. That is the point: the subagent's work stays out of the parent's context.

- `Ai.AgentStream` emits `subagent-step` when a subagent the run holds starts (`step: 0`) and after each of its model calls that answered: `{ toolCallId, description, step, text, toolCalls, usage }`, `usage` is that call's own, absent at step 0. A model call that failed emits no part. One run through `Ai.RunTask` emits none.
  ```json
  { "type": "subagent-step", "subagentStep": { "toolCallId": "call_1", "description": "Bicycle history", "step": 1, "text": "", "toolCalls": [{ "id": "call_a", "name": "wikipedia_lookup", "arguments": { "topic": "safety bicycle" } }], "usage": { "promptTokens": 640, "completionTokens": 32, "totalTokens": 672 } } }
  ```
- `Ai.Agent` lists each one in its output:

  ```json
  { "subagents": [{ "toolCallId": "call_1", "description": "Bicycle history", "stepCount": 4, "usage": { "promptTokens": 5120, "completionTokens": 310, "totalTokens": 5430 } },
    { "toolCallId": "call_2", "description": "Typewriter history", "stepCount": 13, "limit": "max-steps", "usage": { "promptTokens": 20480, "completionTokens": 900, "totalTokens": 21380 } },
    { "toolCallId": "call_3", "description": "Sewing machine history", "stepCount": 1, "error": true, "usage": { "promptTokens": 0, "completionTokens": 0, "totalTokens": 0 } }] }
  ```
  The list is always there, empty when no subagent ran. In a stream, the `usage` of a subagent is the sum over its `subagent-step` parts, and its failure is on its `tool-result` or `task-finish` part. `stepCount` is how many model calls it made, a failed one and the concluding one included. `error` is `true` when it failed or was cancelled; the text is in the `toolResults` entry with the same `toolCallId`.
- A chat's turn carries the event:

  ```json
  { "type": "subagent-step", "toolCallId": "call_1", "description": "Bicycle history", "step": 1, "calledTools": ["wikipedia_lookup"] }
  ```

  `calledTools` names each tool that step called once, and is empty when it called none.
- Traces nest `execute_tool run_subagent`, then `invoke_agent`, then the subagent's own spans. The prompt and the description are never recorded.
- `Ui.Chat` keeps the tool's name as the card's title. While a foreground subagent runs, the card shows its description, step and the tools it called: `chatSubagentStep` is `{$description}, step {$step}`, followed by the names in `calledTools`, and at step 0 the description stands alone. A background one shows its description beside its state, on the card and in the list of running tasks, also after a reload, and no steps. A client without the feature ignores the event and the member.

### Documentation and release

- A "Subagents" section on both agents' docs, saying when to declare an `Ai.Agent` as a tool instead, what `usage` counts and leaves out, and that `Ai.RunTask` uses the agent's own `system` and `options`; the 32 tool calls and the 110 subagents above, and the settings that lower them. `conclusionPrompt` not reaching a subagent, and `finish` in a stream summing the `subagent-step` usages too. Turns, the conversation contract, the ejected API fixture, `Ui.Chat` and its renderer.
- `docs/authoring-primer.md`, `apps/hub/guides/build-ui.md`, and an entry in `docs/guides/what-you-get.md`.
- `examples/chat`: a question that splits into two subagents, with its "Try this" step and test.
- `Added` fragments through `telo release add`; floors through `telo release floor`.

## Decisions

- **A key on the agent, not a tool provider kind.** A provider would have to reference the agent that mounts it, which is a cycle, or list the tools again.
- **Denied, not passed up.** Resuming an approval reads the pending call from the stored conversation, and a subagent's conversation is not in it; every caller and store would have to keep a second one nested in a call.
- **No list of tools forbidden to subagents.** The parent's model can call each of them directly, so a restriction would protect nothing.
- **It inherits the system prompt.** Otherwise a rule such as "never quote prices" would stop applying as soon as the model delegates. A module that holds tasks sets such a rule on the agent, not in the run's `system`.
- **It concludes at its step limit whatever the agent's `onMaxSteps` says.** Under `throw`, one step too many would lose all of its work. The agent's `conclusionPrompt` is written for whoever reads the agent's own answer.
- **One level.** Cost multiplies per level, and the parent can plan two levels as two calls. A declared agent mounted as a tool may have `subagents` of its own, which the author can see.
- **`maxParallelTools` stays a limit per reply.** A pool for the whole run would not protect a server that several conversations share, and could not cover a subagent run through `Ai.RunTask`.
- **`tools` is not an enum.** It would repeat every tool name in each request and be empty, which is invalid, for an agent with no tools; a wrong name is answered with the valid ones.
- **Gated tools are still offered.** Leaving them out would need every tool provider to say whether a gate always applies.
- **No named presets.** A preset with its own prompt, model and tools is a declared `Ai.Agent` mounted through `Ai.Tools`.
- **A run counts what it runs.** Whoever limits a run's spending reads its `usage`. A chat's background subagent belongs to no turn: two branches may be told of it, and the usage of an interrupted one is unknown.
- **A plan of its own.** Background tasks are complete and useful without it.

## Complete example after the change

### A chat

Asked to compare two topics, the assistant can start a subagent for each on the cheaper model, keep talking, and answer when both are done. `save_note` still asks the person, because only the assistant itself can raise that request. Before, without the `subagents` block, it reads every search result itself, one topic after the other, and the user waits.

```
user       Compare the history of the bicycle and the typewriter, and save it as a note.
assistant  → run_subagent { description: "Bicycle history", prompt: "Summarise the history of the bicycle in five sentences.", run_in_background: true }
           → run_subagent { description: "Typewriter history", prompt: "Summarise the history of the typewriter in five sentences and save it as a note.", run_in_background: true }
           Both are under way.        [run_subagent  Bicycle history: running, Stop]
                                      [run_subagent  Typewriter history: running, Stop]
———————    run_subagent finished      the bicycle one
———————    run_subagent finished      the typewriter one; its answer opens with "Not run, because each needs a person's approval": save_note
assistant  → save_note { filename: "comparison", content: "The typewriter came first." }        [Approve] [Reject]
```

```yaml
kind: Telo.Application
metadata:
  name: DelegatingChat
  version: 1.0.0
  description: A chat whose assistant hands parts of a task to subagents it writes itself.
lang: en
imports:
  Http: ../../modules/http-server
  HttpClient: ../../modules/http-client
  Anthropic: ../../modules/anthropic
  AiConversationSql: ../../modules/ai-conversation-sql
  Chat: ../../modules/ai-chat
  RecordStreamSql: ../../modules/record-stream-sql
  BlobFs: ../../modules/blob-fs
  Fs: ../../modules/fs
  MediaType: ../../modules/media-type
  SQLite: ../../modules/sqlite
  Ui: ../../modules/ui
  UiReact: ../../modules/ui-react
targets: [!ref server]
ports: { http: { env: PORT, protocol: http, default: 8080 } }
variables:
  stateDir:
    env: STATE_DIR
    type: string
    x-telo-type: { name: Telo.HostPath, entry: directory }
    default: .data/delegating-chat
  model: { env: MODEL, type: string, default: claude-sonnet-5-5 }
  subagentModel: { env: SUBAGENT_MODEL, type: string, default: claude-haiku-5-5 }
secrets: { anthropicApiKey: { env: ANTHROPIC_API_KEY, type: string } }
---
kind: HttpClient.Request
metadata: { name: anthropicRequest }
client:
  kind: Anthropic.Client
  baseUrl: https://api.anthropic.com/v1
  credential: { kind: HttpClient.ApiKeyHeader, header: x-api-key, key: !cel "secrets.anthropicApiKey" }
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.stateDir.joinPath('chat.sqlite')"
---
kind: Chat.Conversation
metadata: { name: conversation }
agent:
  kind: Anthropic.AgentStream
  system: You are a concise research assistant. Never guess a fact you can look up.
  subagents: # new
    model: { kind: Anthropic.MessagesModelStream, model: !cel "variables.subagentModel", maxTokens: 4096, request: !ref anthropicRequest }
    maxSteps: 12
    maxPerRun: 6
  toolProviders:
    - provider:
        kind: Anthropic.Tools
        tools:
          - name: wikipedia_lookup
            description: Search English Wikipedia and return matching article titles and snippets.
            parameters:
              type: object
              additionalProperties: false
              required: [topic]
              properties: { topic: { type: string } }
            tool: { kind: HttpClient.Request, throwOnHttpError: true, inputs: { url: "https://en.wikipedia.org/w/api.php" } }
            inputs: { query: { action: query, list: search, format: json, srsearch: !cel "arguments.topic" } }
            result: !cel "result.body"
          - name: save_note
            description: Save a Markdown note. The user approves every save before it runs.
            approval: true
            parameters:
              type: object
              additionalProperties: false
              required: [filename, content]
              properties:
                filename: { type: string, pattern: "^[a-z0-9][a-z0-9-]{0,63}$", description: Lowercase file name without extension. }
                content: { type: string, description: The note, in Markdown. }
            tool: { kind: Fs.FileWrite, cwd: !cel "variables.stateDir.joinPath('notes')" }
            inputs: { path: !interpolate "${{ arguments.filename }}.md", content: !cel "arguments.content", createParents: true }
            result: !cel "'Saved ' + string(result.bytesWritten) + ' bytes.'"
  model: { kind: Anthropic.MessagesModelStream, model: !cel "variables.model", maxTokens: 4096, request: !ref anthropicRequest }
store: { kind: AiConversationSql.Store, connection: !ref db }
journal:
  kind: RecordStreamSql.Journal
  markerRetention: 24h
  store: { kind: RecordStreamSql.JournalStore, connection: !ref db, table: chat_journal }
blobs: { kind: BlobFs.Store, root: !cel "variables.stateDir.joinPath('attachments')" }
detector: { kind: MediaType.Detector }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - { path: /api/chat, mount: { kind: Chat.Api, conversation: !ref conversation } }
  - path: /
    mount:
      kind: UiReact.App
      title: Delegating chat
      theme: !ref UiReact.defaultTheme
      router:
        kind: Ui.PageRouter
        pages:
          - kind: Ui.Page
            path: /
            width: full
            children:
              - kind: Ui.Placement
                fill: true
                element:
                  kind: Ui.Chat
                  source: { kind: Ui.ConversationSource, conversation: !ref conversation, basePath: /api/chat }
                  conversation: { parameter: conversation }
```

### A plain agent

Before, without `subagents`, the agent does every lookup in its own context. After, it can hand each topic to a subagent, and the run's `usage` includes them:

```yaml
kind: Telo.Application
metadata:
  name: CompareTopics
  version: 1.0.0
  description: Compares two topics with a subagent for each, then prints the answer and what each subagent cost.
imports:
  HttpClient: ../../modules/http-client
  Anthropic: ../../modules/anthropic
  Console: ../../modules/console
variables:
  question: { env: QUESTION, type: string, default: "Which came first, the bicycle or the typewriter?" }
secrets: { anthropicApiKey: { env: ANTHROPIC_API_KEY, type: string } }
targets:
  - name: compare
    timeout: 10m
    inputs: { prompt: !cel "variables.question" }
    invoke:
      kind: Anthropic.Agent
      system: Hand each topic to a subagent, then answer in one paragraph.
      subagents: # new
        system: You look one topic up and answer in at most five sentences.
        maxSteps: 6
      model:
        kind: Anthropic.MessagesModel
        model: claude-sonnet-5-5
        maxTokens: 2048
        request:
          kind: HttpClient.Request
          client:
            kind: Anthropic.Client
            baseUrl: https://api.anthropic.com/v1
            credential: { kind: HttpClient.ApiKeyHeader, header: x-api-key, key: !cel "secrets.anthropicApiKey" }
      toolProviders:
        - provider:
            kind: Anthropic.Tools
            tools:
              - name: wikipedia_lookup
                description: Search English Wikipedia and return matching article titles and snippets.
                parameters:
                  type: object
                  additionalProperties: false
                  required: [topic]
                  properties: { topic: { type: string } }
                tool: { kind: HttpClient.Request, throwOnHttpError: true, inputs: { url: "https://en.wikipedia.org/w/api.php" } }
                inputs: { query: { action: query, list: search, format: json, srsearch: !cel "arguments.topic" } }
                result: !cel "result.body"
  - name: print
    invoke: !ref Console.writeLine
    inputs: { output: !cel "steps.compare.result.text" }
  - name: printCost # Bicycle history: 5430, Typewriter history: 4980
    invoke: !ref Console.writeLine
    inputs: { output: !cel "steps.compare.result.subagents.map(s, s.description + ': ' + string(s.usage.totalTokens)).join(', ')" }
```

### Recording a description

`Chat.Conversation` does this itself. By hand, over the store:

```yaml
kind: Telo.Application
metadata:
  name: RecordSubagent
  version: 1.0.0
  description: Records a background subagent on a conversation and prints its label.
imports:
  AiConversationSql: ../../modules/ai-conversation-sql
  SQLite: ../../modules/sqlite
  Console: ../../modules/console
targets:
  - name: conversation
    invoke: { kind: AiConversationSql.Create, store: !ref store }
    inputs: { title: Bicycles }
  - name: admit
    invoke: { kind: AiConversationSql.Admit, store: !ref store }
    inputs: { conversation: !cel "steps.conversation.result.id", version: !cel "steps.conversation.result.version", turn: trn_1, attachments: [], expiredBefore: !cel "clock.now" }
  - name: asked
    invoke: { kind: AiConversationSql.Append, store: !ref store }
    inputs:
      conversation: !cel "steps.conversation.result.id"
      parent: null
      turn: trn_1
      message: { role: assistant, content: "", toolCalls: [{ id: call_1, name: run_subagent, arguments: { prompt: Summarise the history of the bicycle., description: Bicycle history, run_in_background: true } }] }
  - name: create
    invoke: { kind: AiConversationSql.CreateTask, store: !ref store }
    inputs: { id: tsk_7Qm2xVb0LrT9sKdYfHwN3a, conversation: !cel "steps.conversation.result.id", turn: trn_1, entry: !cel "steps.asked.result.id", toolCallId: call_1, name: run_subagent, description: Bicycle history } # description is new
  - name: read
    invoke: { kind: AiConversationSql.ReadTask, store: !ref store }
    inputs: { conversation: !cel "steps.conversation.result.id", id: tsk_7Qm2xVb0LrT9sKdYfHwN3a }
  - name: print # Bicycle history
    invoke: !ref Console.writeLine
    inputs: { output: !cel "steps.read.result.description != null ? steps.read.result.description : steps.read.result.name" }
---
kind: AiConversationSql.Store
metadata: { name: store }
connection: { kind: SQLite.Connection, file: ":memory:" }
```

### Refused

In the chat, a model that does not stream, `maxPerRun: 0` and `wikipedia_lookup` renamed to `run_subagent`:

```console
$ telo check ./telo.yaml
telo.yaml:49:12  error  Chat.Conversation (AiChat.Conversation)/conversation: reference at 'agent.subagents.model' → 'Anthropic.MessagesModel' (role 'Telo.Operation') does not implement 'AI.ModelStream' (known implementations: Anthropic.MessagesModelStream)  REFERENCE_KIND_MISMATCH
telo.yaml:51:16  error  Chat.Conversation (AiChat.Conversation)/conversation: /agent/subagents/maxPerRun must be >= 1  SCHEMA_VIOLATION
telo.yaml:56:13  error  Chat.Conversation (AiChat.Conversation)/conversation: exposes a tool as 'run_subagent', the name of the tool the agent adds for its subagents. Set a `prefix` on the entry.  AGENT_TOOL_COLLISION
```

A model's wrong call starts nothing. Under `onToolError: feedback` it is told one of the first three, and one start too many gets the last:

```
Error: 'prompt' is missing or blank.
Error: 'tools' must be a list of tool names. Tools a subagent may use: wikipedia_lookup, save_note.
Error: no tool "web_serch". Tools a subagent may use: wikipedia_lookup, save_note.
Error: this run already started 6 subagents. Do the rest of the work yourself.
```

For an agent with no tools the list reads `none`. Under `onToolError: throw` the first three fail the run, with the code:

```
ERR_AGENT_SUBAGENT_CALL_INVALID: no tool "web_serch". Tools a subagent may use: wikipedia_lookup, save_note.
```

## Verify

Manifest tests unless marked. An absence is asserted after a marker, never after a wait.

**`ai`**, on both agents where both apply

1. `subagents: {}`: the subagent is sent only the prompt, the inherited system prompt with the note, and the parent's tools.
2. `tools` limits it, `[]` gives none, and an unknown name, `run_subagent` included, starts nothing and is answered with the valid names. An agent with no tools can start a subagent. A missing and a blank `prompt`, the same for `description`, and `tools` given as one string each start nothing, with `run_in_background` too; under `throw` the run fails with the code.
3. An MCP provider's tools are offered by their prefixed names.
4. `subagents.model` runs without the agent's `options`; `subagents.system` replaces the prompt; a caller's `system` is inherited, and through `Ai.RunTask` the agent's own is used.
5. A gated call: the approver approves, rejects and defers; with no approver it is denied, its tool never runs, and the parent is told which call it was. The denial is a denied result, not an error, so it does not end the subagent under `onToolError: throw`.
6. The parent's own call afterwards ends the run asking.
7. `context` reaches a subagent's tool, and a text tool works inside one.
8. At `maxSteps`, the agent's or `subagents.maxSteps`, it concludes and says so, under a parent with `onMaxSteps: throw`. Under a parent with a `conclusionPrompt`, the subagent's concluding call ends with the built-in one.
9. A call past `maxPerRun` is an error result, under `onToolError: throw` too. With `maxParallelTools: 1`, two subagents started in one reply run one after the other; with `2`, both run at once and each runs two tools at once.
10. Neither `run_subagent` nor `cancel_task` is offered inside, and a `run_in_background` the model sends anyway is removed.
11. `usage` equals the sum of every model call, and `subagents` itemises it. A failed and a cancelled subagent are listed with `error: true`. `subagents` is an empty list for an agent without the key and for a run that started none. In a stream, `finish.usage` equals the `step-finish` and `subagent-step` usages together.
12. A failure under `feedback` and under `throw`; an approver failure fails the run.
13. In the background: started, told and cancelled; its usage is in the `usage` of a run that holds it, and absent from one given `tasks`.
14. The order and contents of `subagent-step`. A `description` of 101 characters is 100 characters ending in `…` in the part and in `Ai.Agent`'s output; one of 100 is unchanged.
15. A durable step holding an agent with a subagent completes after the subagent.
16. `SCHEMA_VIOLATION`, `REFERENCE_KIND_MISMATCH` and `AGENT_TOOL_COLLISION` under `telo check`, each with its runtime refusal.
17. Unit: abandoning the stream cancels the subagent's model call, and the spans nest.
18. (`ai-conversation-sql`) A schema 4 store with tasks upgrades to 5, and those tasks read `description: null`.

**`ai-chat`**

19. A foreground subagent's steps reach the turn's events, `calledTools` empty at step 0 and naming a tool called twice in one step once; a background one's description is on its task in the list, in the `task` event and on the entry's tool call, and a task of another tool has none.
20. A background subagent outlives its turn, and its answer starts the next one, where `maxPerRun` counts from zero again.
21. A gated call in a subagent never raises an approval request in the conversation.

**`conversation`, `ui-react`**

22. Unit: the shapes agree across modules, and a client without the feature keeps drawing the conversation.
23. Browser: the live step line, the reload, and two background subagents told apart in the list, before and after a reload.

**`examples/chat`**

24. A question that splits into two subagents is answered from both, against a stand-in model.
