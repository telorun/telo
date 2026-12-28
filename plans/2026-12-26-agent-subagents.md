---
status: done
priority: medium
depends-on: [2026-12-26-agent-background-tasks.md]
packages:
  [
    modules/ai,
    modules/ai-chat,
    examples/chat,
    docs,
  ]
refinement: ready
---

# Subagents: ones the agent writes itself, and named ones the author declares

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

Where the author does know the specialist wanted — a researcher on a cheaper model that may only look things up — writing it takes the block above for each one: a parameter schema, an input mapping, a result mapping and the tool list again. And the specialist shares nothing with the agent that calls it: not its tools, not a depth limit, not a count of what one request may start, not its `usage`. Claude Code's named agents are a name, a line on when to use it, a prompt and a selection of the caller's tools, started through the same agent tool.

Such a specialist is worth sharing. A team that has written a good researcher wants to publish it in a library and list it in every application, and a researcher that hands its date checks to a second specialist wants to ship that one with it.

## Constraints

- Subagents can also run subagents themselves, recursively.
- App author allows the model to create and run subagents and configures the depth limit for recursion.
- Agent can decide if subagents are allowed to run further subagents as long as it does not go beyond the configured depth limit.
- Beyond the configured depth limit, subagents do not see the tool to run subagents.
- Subagents inherit tools from parent agents, unless explicitly overridden.
- App author and agent can control which tools are available to subagents.
- App author can declare named subagents with specific prompts and tools. Those subagents can then be invoked by the model.
- Each named subagent can be declared in separate library.
- Each named subagent must be able to have child named subagents.

## Surface

**Added**

- `Ai.Subagent` — a named subagent: `description` (required), and optionally `system`, `model`, `maxSteps`, `tools` and `types`, its children.
- `Ai.SubagentTypes` — the shape of a `types` map, on the agents and on `Ai.Subagent`: a name to `{ subagent, tools? }`.
- `subagents` on `Ai.Agent` and `Ai.AgentStream` — offers the model the `run_subagent` tool; `{}` is complete.
  - `model` — the model subagents run on, an `Ai.Model` or an `Ai.ModelStream`; default the agent's.
  - `system` — their system prompt; default the run's own.
  - `maxSteps` — integer of at least 1; default the agent's.
  - `tools` — `{ include?, exclude? }`, which of the agent's tools the subagents it starts are given, unless an entry's `include` says otherwise; default all.
  - `maxPerRun` — how many one run may start, at every depth together, integer of at least 1; default 10.
  - `maxDepth` — how many levels of subagents there may be, integer of at least 1; default 3.
  - `types` — the named subagents the agent's model may start.
- `run_subagent` (`description`, `prompt`, `subagent_type`, `tools`) — the tool the model sees.
- Rules `AI_SUBAGENT_DEFAULT_TOOL_UNKNOWN` and `AI_SUBAGENT_TOOL_UNKNOWN`, reported as `RESOURCE_RULE_VIOLATED`, and `ERR_AI_SUBAGENT_TOOL_UNKNOWN` — a tool selection names a tool the agent does not have, or a subagent's `include` names one the agent withholds from subagents.
- Rule `AI_SUBAGENT_CHILD_TOOL_UNKNOWN`, reported as `RESOURCE_RULE_VIOLATED` — a name in the selections of a listed subagent's child or grandchild is not a tool of the agent.
- Rule `AI_SUBAGENT_CHILD_UNREACHABLE`, reported as `RESOURCE_RULE_VIOLATED`, and `ERR_AI_SUBAGENT_CHILD_UNREACHABLE` — a subagent declares `types` and a `tools` that leaves `run_subagent` out.
- `ai.agent.depth` — attribute of a subagent's `invoke_agent` span, an integer from 1.
- `gen_ai.agent.name` — attribute of every `invoke_agent` span, the name in its label.

**Changed**

- `usage` of both agents, and of the stream's `finish` part — includes every subagent of the run's tree.
- The `throws:` of both agents and of `Ai.RunTask` — include `ERR_AI_SUBAGENT_TOOL_UNKNOWN`; those of both agents also the codes of `subagents.model`.
- Rule `AGENT_TOOL_COLLISION`, reported as `REFERRER_RULE_VIOLATED`, and `ERR_AGENT_TOOL_COLLISION` — also raised for a tool named `run_subagent` beside `subagents`.
- `approvalDecisions` and the `tool-approval-decision` part — described as covering the run's own calls, never a subagent's.
- The `invoke_agent` span of a named subagent — labelled `invoke_agent <type>`.

**Removed**

None.

## Vocabulary

None.

## Impact

- **Performance:** none without `subagents`; with it each model request carries one more tool, whose text grows by one line per listed type, and each subagent makes model calls of its own. Before its first model call an agent checks the tool names of its whole tree of subagents once.
- **Complexity:** the agent loop calls itself with another conversation, tool set, model and depth, and drains a streaming model for a subagent; one more kind, held and never run; a tree of named subagents with up to two tool selections on each edge, and the application's default on the agent's own; three settings resolve from the subagent, then `subagents`, then the agent; a run's tree shares one record of starts and usage; four rules with runtime twins; the fixed texts of a cut-off, blank or failed answer.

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

That gives the model **general** subagents: the same agent's loop, run again with a fresh conversation, a prompt the model writes, and a subset of the tools the agent has already assembled, with the same providers, prefixes and filters. Nothing is listed twice, and nothing refers back to the agent, so there is no reference cycle.

A **named** subagent is a resource, `Ai.Subagent`: what it is for, its own system prompt, and optionally its model, step limit, a selection of tools and named subagents of its own. It is unfinished on purpose. Its tools, its approver and every limit come from the agent whose model starts it, so it has no `toolProviders`, `maxDepth` or `maxPerRun`, and it cannot be invoked by itself.

```yaml
kind: Ai.Subagent
metadata: { name: researcher }
description: Looks one topic up and reports what it found with its sources. Use it for every question of fact.
system: You research one topic. Report only what you looked up, each fact with the article it came from.
model: !ref smallModel
maxSteps: 12
tools: { include: [wikipedia_lookup] }
```

An agent lists the named subagents its model may start under `types`, each under the name the model will use. The entry holds the subagent, by reference or declared in place, and may select tools for it:

```yaml
subagents:
  maxPerRun: 6 # 10 when omitted
  maxDepth: 2 # 3 when omitted
  tools: { exclude: [save_note] } # every subagent this agent starts, unless its entry says otherwise
  types:
    researcher: { subagent: !ref researcher } # or !ref Agents.researcher, from a library
    writer:
      subagent:
        kind: Ai.Subagent
        description: Saves a finished text as a Markdown note and answers with its file name.
        system: You save the text you are given as one note. Change nothing in it.
      tools: { include: [save_note] }
```

A name matches `^[A-Za-z][A-Za-z0-9_-]{0,63}$`. It belongs to the listing, not to the subagent, so two libraries that both export a `researcher` are listed under two names.

**In a library.** A subagent a library declares is listed like any other, as `!ref <Alias>.<name>`, once the library exports it. A library that needs a tool exports its tool provider beside the subagent, and the application mounts it; a library that wants a particular model takes it as a `resources:` input, and one with no preference leaves `model` out. The tool names its subagents list are part of the library's contract: the application mounts the provider so that the model sees those names, with no `prefix` unless the library's README states one. A library therefore names its tools specifically (`wikipedia_lookup`, not `search`), and where a server chooses the names it writes its selections with a prefix and states it. When another provider has a tool of the same name, the application sets the `prefix` on that other entry. The complete pair is under "A subagent from a library".

**Children.** `types` on an `Ai.Subagent` lists the named subagents that subagent may start, in the same shape. A subagent with `types` must be able to hold `run_subagent`: a `tools` of its own that leaves it out is refused, because its children could never be started. A subagent that lists itself, or one that started it, is refused as any reference cycle is.

**Settings.** `system`, `model` and `maxSteps` come from the subagent when it writes them, else from `subagents`, else from the agent. A child never takes its parent's:

| Key | The subagent writes it | The subagent leaves it out |
| --- | --- | --- |
| `system` | It is the whole system prompt, in place of the run's own and of `subagents.system`. | `subagents.system`, else the run's own. |
| `model` | That model, streaming or not, with its own options only. | `subagents.model`, else the agent's with the run's `options`. |
| `maxSteps` | That number. | `subagents.maxSteps`, else the agent's. |

`maxPerRun` and `maxDepth` are written under the agent's `subagents` only: they bound the tree, and they are the application's.

**Tools.** A subagent has at most the tools of the run that starts it. Three selections narrow them, in this order, each by the names the model sees, a provider's `prefix` included. `include` keeps exactly those, `exclude` drops those:

1. `subagents.tools` on the agent: the application's default for the subagents the agent itself starts. It is not applied again below them.
2. The subagent's own `tools`: what its author says it needs.
3. The entry's `tools`: what whoever lists it says.

Each narrows what is left, with one exception: an `include` on the entry is the whole answer, and the others are not consulted. So the application has the last word on every subagent its agent starts, and through it on everything started below. A tool it withholds comes back only where an entry of its own grants it, as for the `writer` above, and what that subagent starts may then hold it too; to stop it there, leave `run_subagent` out of the same `include`. When a subagent the agent lists names a withheld tool in its own `include`, it is refused until its entry settles it either way. A child's `include` is not refused for that, because the tools of the subagent that starts it already bound it. A subagent with children therefore names in its own `include` every tool they need.

Every name in a selection that is consulted must be a tool of the agent, in `include` and in `exclude`, and in a library's subagent as in one declared in place: a wrong name is refused and never means "none". A subagent's own `tools` is not consulted, and so not checked, where its entry has an `include`; its children's always are. `run_subagent` is a name like the others in a subagent's and an entry's `tools`, where it decides whether that subagent can delegate (see Depth). `subagents.tools` may not name it, whatever the providers (`SCHEMA_VIOLATION`): for every subagent, `maxDepth` says it.

A specialist that must hold tools the agent itself does not hold stays a declared `Ai.Agent` mounted through `Ai.Tools`.

### What the model sees

`run_subagent` takes:

| Argument | Meaning |
| --- | --- |
| `description` | Required in the schema. A label of a few words for the task, shown to people. A call without one still runs. |
| `prompt` | Required. The whole task; the subagent sees nothing of the conversation. |
| `subagent_type` | Optional, and present only when the run's listing holds a named subagent. One of its names. Omitted: a general subagent. |
| `tools` | Optional. Narrows the subagent to these of the caller's own tools. Omitted: every tool it can have. `[]`: none. |

For the chat under "Named subagents in a chat", at depth 0:

```json
{ "name": "run_subagent",
  "description": "Hand a self-contained part of your task to a subagent, never the whole of it. It sees nothing of this conversation and answers with one text. It cannot ask a person for approval. Start several in one reply to run them side by side.",
  "parameters": { "type": "object", "additionalProperties": false, "required": ["description", "prompt"],
    "properties": {
      "description": { "type": "string", "description": "A label of a few words for the task, shown to people." },
      "prompt": { "type": "string", "description": "The whole task, with everything the subagent needs to know." },
      "subagent_type": { "type": "string", "enum": ["researcher", "checker"],
        "description": "The type of subagent to start:\n- researcher: Looks one topic up and reports what it found with its sources. Use it for every question of fact. (Tools: wikipedia_lookup)\n- checker: Checks a draft against its sources and lists every claim they do not support. (Tools: all of yours except save_note)\nLeave out for a general subagent. (Tools: all of yours except save_note)" },
      "tools": { "type": "array", "items": { "type": "string" }, "description": "Names of the tools it may use, from your own. Leave out to give it every tool it can have. Without run_subagent in the list it cannot start subagents of its own." } } } }
```

The model reads a type's name, its `description` and its tools, never its `system` or model. The tools are worked out for the run that would start it: the names it would get when a selection in force for it has an `include`, otherwise `all of yours`, `all of yours except …` or `none`. `run_subagent` counts as one of the caller's tools there, so at `maxDepth` an unrestricted subagent reads `all of yours except run_subagent`. The last sentence of the `tools` description is there only when a subagent started by this run could itself be offered `run_subagent`.

The answer is the subagent's final text, opened by a fixed line when it is incomplete, and bounded by `maxToolResultBytes`, which cuts from the end and so never cuts that line. A call whose `prompt` is missing or blank, whose `subagent_type` is not a name in the run's listing, or whose `tools` is not a list of names that subagent may be given, starts nothing and does not count towards `maxPerRun`. That call, and one past `maxPerRun`, is answered with an error result whatever `onToolError` says, and never throws.

On an agent with a `background` entry, `cancel_task` in the call's `tools` is accepted and changes nothing: a subagent has it whenever it holds a tool it may start in the background. It is in no `(Tools: …)` line and no list of valid names, and an author's selection does not name it.

### Depth

The run a caller starts is at depth 0, and a subagent is one deeper than the run that started it. A subagent is offered `run_subagent` only when all three hold:

1. Its depth is below `maxDepth`.
2. Its selection admits `run_subagent`: its own `tools` and its entry's `tools`, read as for any other tool. A general subagent, and a named one with neither, always pass.
3. The call that started it left `tools` out, or listed `run_subagent`.

The application sets the limit, a subagent's author and whoever lists it say whether it is a leaf, and within that the calling model decides, call by call.

Which named subagents a run may start is its own listing: an agent's model those under `subagents.types`, a named subagent those under its own `types`, and a general subagent those of the run that started it. Each may also start general subagents. So a subagent from a library starts what its library gave it, in every application, and recursion without a limit of names comes through general subagents.

Where the tool is withheld it is in no definition, and naming it in `tools` is answered with the valid names, which leave it out. In the chat under "Named subagents in a chat", where `researcher` is a leaf and `maxDepth` is 2:

```
depth 0  assistant   → run_subagent { description: "Bicycle history", subagent_type: "researcher", prompt: "When was the first bicycle built? Give the year and the article." }
                     → run_subagent { description: "Typewriter history", prompt: "Summarise the history of the typewriter in five sentences. Cover the Sholes patents.", tools: ["wikipedia_lookup", "run_subagent"] }
                     → run_subagent { description: "Sewing machine history", prompt: "Summarise the history of the sewing machine in five sentences.", tools: ["wikipedia_lookup"] }
depth 1  researcher  offered wikipedia_lookup only: its include does not list run_subagent
depth 1  general     the typewriter one: offered wikipedia_lookup and run_subagent, as its call listed
                     → run_subagent { description: "Sholes patents", subagent_type: "researcher", prompt: "List the typewriter patents of Christopher Sholes with their years." }
depth 1  general     the sewing machine one: offered wikipedia_lookup only, because its call left run_subagent out
depth 2  researcher  offered wikipedia_lookup only
```

An `Ai.Agent` declared as a tool is not a subagent: it starts a run of its own at depth 0, with its own `subagents`.

### What a subagent may do

A subagent can do nothing the run that started it could not do itself.

- Its tools are its caller's tools, narrowed by the selections under "What an author writes", then by the call's `tools`. Narrowing only adds up on the way down: a subagent at depth 2 never holds a tool the one at depth 1 was not given, whatever its type lists. A subagent whose entry includes `save_note`, started by a run that was not given `save_note`, does not hold it.
- Both kinds of approval gate apply to each of its calls, and the approver is asked as for the parent.
- A gated call with no approver, or one the approver defers, is **denied**, with the same text at every depth. Such a tool is still offered, because whether a call needs approval may depend on its arguments; an author who wants it out of reach excludes it.

  ```
  Denied: the call to "save_note" was not approved and did not run. Reason: it needs a person's approval, which a subagent cannot ask for. Go on without it, and say in your answer that this call did not run and what it should have contained.
  ```

  The parent's result is the subagent's answer and nothing more:

  ```
  I wrote the note but could not save it, because saving needs a person's approval. Its content: The safety bicycle of 1885 made cycling popular.
  ```
- The caller's `context` reaches its tools unchanged.
- Every `textTools` entry applies in a subagent. A block for a tool the subagent does not hold is answered as a call to an unknown tool, under `onToolError`: under `feedback` with the text below, under `throw` as `ERR_AGENT_UNKNOWN_TOOL`. It never passes as plain text into the answer.

  ```
  apply_changes (telo-file path=apps/orders/telo.yaml):
  Error: no such tool "apply_changes".
  ```
- `run_subagent` itself is never gated: it has no effect of its own, and every call beneath it is judged.

### What it runs with

| Setting | A subagent gets |
| --- | --- |
| Conversation | One user message, `prompt`. |
| System prompt | Its own `system`, else `subagents.system`, else the run's own: the `system` in force, a caller's included, and the system messages that open a caller's `messages`. Then the fixed note below. |
| Model and `options` | Its own `model` or `subagents.model`, streaming or not, with that model's own options only; else the agent's model with the run's `options`. |
| `maxSteps` | Its own, else `subagents.maxSteps`, else the agent's. At the limit it always concludes, with the built-in concluding prompt and never the agent's `conclusionPrompt`, and the answer opens by saying so. |
| `resolver`, `approver`, `onToolError`, `maxToolResultBytes` | The agent's. |
| `maxParallelTools`, `maxBackgroundTasks` | The agent's numbers, for its own run. |

A subagent's settings come from the manifest, never from the subagent that started it: a general subagent started by a `researcher` gets `subagents.system`, else the run's own, and never the researcher's. Only its tools depend on its caller.

A prompt written for subagents replaces the run's own, so a rule that must hold in every subagent, such as "never quote prices", is repeated in `subagents.system` and in each named subagent's `system`.

The note, the same at every depth and for every type, and the opening of an answer that ran out of steps:

```
You are a subagent. Your task is the message below; your reply goes to the agent that started you, not to a person. Call only the tools you are given, even if the instructions above name others. You cannot ask a person for approval.
```

```
The subagent reached its limit of 12 steps before it was done. What it has:

The safety bicycle of 1885 made cycling popular. I did not reach the years before 1860.
```

An answer whose last model call ended at the model's token limit or was stopped by a content filter (`finishReason` `length` or `content-filter`) opens the same way, after the step-limit sentence when both hold. A blank answer is replaced, whatever the reason. Neither is an error result:

```
The subagent's answer is incomplete. What it has:

The safety bicycle of 1885 made cycling popular. Before that, the
```

```
The subagent wrote no answer. Part of its work may have taken effect: before you start the same task again, make sure that repeating it does no harm.
```

### Bounds and cost

`maxPerRun` is one count for the whole tree under the run a caller started, at every depth and for every type: one run starts at most that many subagents, whatever `maxDepth` is. A subagent holds one `maxParallelTools` slot of its parent's reply, and its own run has the agent's `maxParallelTools` and `maxBackgroundTasks`, so a tree has at most `maxPerRun` × (`maxParallelTools` + `maxBackgroundTasks`) tool calls at work beside the root's own. Each subagent makes up to its `maxSteps` model calls, and one more to conclude. In a chat a run is one turn.

A run's `usage` is the total of every model call in its tree that answered, whether its subagent completed or failed. A run that is cancelled or fails returns no `usage`; the cost of its subagents is then on their spans only. Each `invoke_agent` span carries its own run's model calls only, so the spans of a tree add up to the same number and give the cost of each subagent and, by `gen_ai.agent.name`, of each type.

### In the background

`run_subagent` never runs in the background: it has no `run_in_background`, `subagents` adds no `cancel_task`, a `run_in_background` the model sends to it anyway is ignored, and `Ai.RunTask` does not dispatch it. A subagent never outlives the run that started it.

Inside a subagent a tool the agent's entry lists under `background` works as in any agent run. The subagent's run owns the tasks it starts, also when the run above it was given `tasks`: it waits for them, is told their results and only then answers, and it is offered `cancel_task` when it holds such a tool. Its tasks add no stream part, no turn event and no `Ai.RunTask` call to the run above. In a chat, a slow tool a subagent started in the background holds the turn open as it would in the foreground.

Delegated work that should go on after the turn is a declared `Ai.Agent` mounted through `Ai.Tools`, with `background` on its entry and `subagents` of its own.

### When it fails

| Case | Result |
| --- | --- |
| Its model call fails, or a tool fails under `onToolError: throw` | The `run_subagent` call fails and follows `onToolError` in the run that made it, at every depth. Under `feedback` the result is the text below; under `throw` the code and message are unchanged. |
| Its approver or resolver fails | The caller's run fails, as for its own calls. |
| The run is cancelled or its stream abandoned | Every subagent of its tree is cancelled, with the tasks each one started. |
| A tool suspends a durable run | Propagates, as from the parent's own tool. |

What the parent's model reads for a subagent that started and then failed. A call that started nothing carries no such sentence:

```
Error: The subagent failed before it answered. Part of its work may have taken effect: before you start the same task again, make sure that repeating it does no harm.
ERR_MODEL_RATE_LIMITED: the provider refused the request; retry after 20 seconds.
```

A named subagent's own model raises the closed list of codes every model raises, which the agent's own model already declares. The model errors of `subagents.model` join the agent's declared throws, and so does `ERR_AI_SUBAGENT_TOOL_UNKNOWN`, so a `catch:` step or a route's `catches:` may name them.

### What is visible

The parent's `messages`, `steps` and `toolResults` hold only its own call and the answer. That is the point: the subagent's work stays out of the parent's context. A subagent adds no stream part and no turn event; a failure's text is in the `toolResults` entry of its call, as for any tool. The approver's decisions on a subagent's calls are not in the run's output: `approvalDecisions` and `tool-approval-decision` cover the run's own calls, and an approver that needs an audit records each decision itself.

`Ui.Chat` draws a `run_subagent` call as any tool call: the tool's name, its state, and the arguments (`description`, `subagent_type`, `prompt`) under "Show details".

Traces nest `execute_tool run_subagent`, then `invoke_agent`, then the subagent's own spans. A named subagent's span is labelled with the name it is listed under, a general one's with the agent, and every `invoke_agent` span carries that name as `gen_ai.agent.name`. The prompt and the description are never recorded.

```
invoke_agent assistant                    gen_ai.agent.name: assistant
├ chat claude-sonnet-5-5
├ execute_tool run_subagent
│ └ invoke_agent researcher               gen_ai.agent.name: researcher   ai.agent.depth: 1
│   ├ chat claude-haiku-5-5
│   └ execute_tool wikipedia_lookup
└ execute_tool run_subagent
  └ invoke_agent assistant                gen_ai.agent.name: assistant    ai.agent.depth: 1
    ├ chat claude-haiku-5-5
    └ execute_tool run_subagent
      └ invoke_agent researcher           gen_ai.agent.name: researcher   ai.agent.depth: 2
        ├ chat claude-haiku-5-5
        └ execute_tool wikipedia_lookup
```

### Documentation and release

- A "Subagents" section on both agents' docs:
  - general and named subagents, and when to declare an `Ai.Agent` as a tool instead (tools the agent lacks, typed arguments, `background`);
  - `Ai.Subagent`: listing one, declaring one in a library with its tool provider and its model input, and its children; that the tool names a library's subagents list are its contract, which provider to prefix on a clash, the separate agent for two libraries that clash through their children, that a subagent with children names their tools in its own `include`, and that a library's subagent names in its `include` every tool it cannot work without, so a forgotten mount is refused;
  - the three levels a setting resolves through, the three tool selections and the entry's `include`, that the default applies to the agent's own starts only, and that a subagent prompt replaces the run's own, so shared rules are repeated;
  - depth and its default, how a subagent, an entry and a call each withhold `run_subagent`, that `subagents.tools` cannot, and which named subagents each run may start;
  - what the model is shown of each type;
  - a gated tool in a subagent being denied without an approver;
  - that an instruction to delegate in the agent's `system` is inherited by subagents unless a subagent prompt is written;
  - what `usage` counts, the bounds and the settings that lower them;
  - the fixed texts of an incomplete, blank and failed answer;
  - the approver's decisions being the approver's to record, and `conclusionPrompt` not reaching a subagent.
- The rule that `finish.usage` is the sum of the `step-finish` usages gains "plus those of the run's subagents"; the span table gains `gen_ai.agent.name` and `ai.agent.depth`.
- `docs/authoring-primer.md`, and an entry in `docs/guides/what-you-get.md`.
- `examples/chat`: a question that splits into subagents, with its "Try this" step and test.
- `Added` fragments through `telo release add`; floors through `telo release floor`.

## Decisions

- **A key on the agent, not a tool provider.** A tool provider offers tools and knows nothing of the agent it is mounted in, so any language or a remote server can be one. Starting a subagent runs that same agent again, with its tools, model, approver and counts. A provider could be handed all of that on each call, without a reference cycle, but then its entry's `prefix`, `approval` and `background` would have to be refused, two of them on one agent would mean two limits, and a library's own tool provider would still be mounted beside it. An agent that needs nothing from its caller is already a tool, through `Ai.Tools`.
- **A library's subagent and its tool provider are listed apart.** One grants tools to the agent, the other lets it start a subagent, and the application decides each.
- **A named subagent is a resource of its own kind, `Ai.Subagent`, not an entry written into the agent.** Only a resource can be declared in one library, exported and listed by another module's agent, and only a resource can list children that are themselves reusable.
- **Not an `Ai.Agent`.** An `Ai.Agent` is complete, so `telo check` can insist on its model and nothing it needs comes from outside. A subagent is unfinished on purpose: its tools, model, approver and limits come from whoever starts it. Listed as it is, an `Ai.Agent` could not inherit the caller's tools, would carry its own depth limit and approver beside the application's, and requires a model no library could leave to the application. With `model` made optional for the purpose, every agent loses the check that it has one, and a dozen keys mean something in only one of two uses. A complete agent mounted through `Ai.Tools` stays what it is.
- **It is a `Telo.Provider`.** It is held and never dispatched, as `HttpClient.Client` and `AiConversation.Store` are. `Telo.Type` has no runtime instance, and this one holds a model.
- **The name is the listing's key, not a field of the subagent.** Two libraries may both export a `researcher`, and whoever lists them must be able to tell them apart. A list of references with the name inside would need a refusal for two alike that the application could not rename away. The entry is an object so that the application has a place for its own tool selection.
- **No form without the kind.** A map of settings written straight into the agent would be a second spelling of an `Ai.Subagent` declared in place.
- **A subagent brings no tool providers.** With its own, a library would give its subagent powers the application never mounted, and they would need collision rules, a listing of discovered tools before the first call, and a `context` nobody could type-check. A library exports its provider and the application mounts it. The key can be added later without a break.
- **The model picks a named subagent with an argument, not a tool for each.** A tool each repeats the whole definition, adds names that can collide with real tools, and leaves several names that grant delegation.
- **`subagent_type` is an enum where `tools` is not.** The list of types is short, written by the author and the same at every depth. An enum of `tools` would repeat every tool name in each request; a wrong name is answered with the valid ones.
- **The general subagent stays beside the named ones, with no switch to turn it off.** It can do nothing the run could not do itself, and the agent's `system` can tell the model to use only the named ones.
- **A setting resolves from the subagent, then `subagents`, then the agent, and never from the subagent that started it.** Were the keys under `subagents` for general subagents only, a rule written there would vanish in every named one that wrote no prompt. Taken from its parent, what a subagent runs with would depend on who started it.
- **Every selection narrows; only an `include` on the application's entry overrides.** Were a subagent's own `include` to override the default, a library's next version could name a withheld tool and get it. Were nothing to override, "general subagents may not save, the writer may" could not be written. Were the entry's `tools` only one more filter, an `include` written for the writer would give an empty set and say nothing.
- **The application's default applies to the agent's own starts only.** Applied again below, it would take back from a library's child, or from a general subagent, the tool an entry had just granted its starter, and the application has no entry there to say otherwise. Nothing escalates: a subagent never holds more than its starter.
- **A name must exist in a library's subagent too, wherever its selection is consulted.** Passed over there, a mounted `prefix` or a typo leaves the subagent with no tools and nothing says so. An `include` on the entry replaces the subagent's own list, so that list is not judged.
- **`telo check` judges three levels of subagents.** That is the default `maxDepth`; a rule cannot follow references without a bound, and the run judges the whole tree.
- **A selection names tools, never the provider they come from.** A name lets the application supply its own tool in place of the library's. A provider reference would refuse that, add a second form to every list, and help only the libraries that used it. The application writes every provider entry, so it can prefix the other one; two libraries that clash through their children go on two agents, one mounted through `Ai.Tools`. The form can be added later without a break.
- **A named subagent starts its own children, not the list of whoever started it.** With the caller's list added, a library's subagent would behave differently in each application, and names could clash.
- **Listing children does not by itself give `run_subagent`.** That would be an exception to the tool rule, and the application could not turn delegation off with an entry's `include`. A subagent that lists children and leaves the tool out is refused instead.
- **A subagent's model may stream or not.** A subagent run adds no stream part, so the loop drains a stream; otherwise one library subagent would serve one agent kind only.
- **A text block for a tool a subagent lacks is an unknown-tool call.** With the entry dropped, the block would return to the parent as the answer and nothing would say it never ran.
- **A subagent never gets a tool its caller lacks.** Otherwise a subagent kept from a tool could reach it by starting a named one that lists it.
- **A subagent prompt replaces the run's own; it inherits only when the author wrote none.** Appended, a type's prompt would sit under instructions written for the main agent, such as "hand each topic to a subagent", which the author could not remove.
- **A subagent's or an entry's `tools` may withhold `run_subagent`; `subagents.tools` may not name it, and the schema says so.** There it would be a second spelling of `maxDepth: 1`, and an `include` written for another reason would stop every subagent from delegating without saying so. A rule could not refuse it under a provider that discovers its tools, though the mistake does not depend on them. A boolean on a subagent would be a second control beside its tool list.
- **The model is shown each named subagent's tools, in the short form.** Without them it hands one a task that needs a tool it lacks, or the author copies tool names into every description. Every name in full would repeat the tool set once per subagent in each request.
- **Depth is counted from the run a caller started, and defaults to 3.** Under a default of 1, the children of an imported subagent would never be offered and nothing would say so. `maxPerRun` bounds the whole tree whatever the depth, so nesting costs no more than the number says. A required key would make every author choose one before the first result; a limit derived from the tree would let a library's update raise a number that is the application's.
- **Delegating further is granted through the call's `tools`, not an argument of its own.** A second control over one fact could contradict the list, and a depth number would ask the model for arithmetic.
- **Tools are selected with `include` / `exclude`.** It is the selection `approval` and `background` already use. A key on each provider entry would mean nothing without `subagents`, and its absence would mean all where its siblings' means none. A plain list of allowed names cannot say "all but one" over a server whose tools are discovered.
- **A name the agent lacks is refused in `exclude` too.** Mistyped, it would hand subagents the tool the author withheld.
- **Denied, not passed up.** Resuming an approval reads the pending call from the stored conversation, and a subagent's conversation is not in it; every caller and store would have to keep a second one nested in a call.
- **No report of denied calls beside the answer.** Below depth 1 the parent it would reach cannot ask a person either. The denial tells the subagent to say so in its answer, and nothing runs unapproved either way.
- **It concludes at its step limit whatever the agent's `onMaxSteps` says.** Under `throw`, one step too many would lose all of its work. The agent's `conclusionPrompt` is written for whoever reads the agent's own answer.
- **One count of starts for a tree.** Counted per subagent, `maxPerRun: 10` at depth 3 would allow 1,110.
- **`maxParallelTools` stays a limit per reply.** A pool for the whole run would not protect a server that several conversations share.
- **Gated tools are still offered.** Leaving them out would need every tool provider to say whether a gate always applies.
- **A wrong call is answered, never raised.** One malformed call would end a run under `onToolError: throw`, where the agent's other built-in refusals do not.
- **An incomplete or blank answer says so in its text, and stays a result.** The parent's model reads only the text. Treating it as an error would fail complete answers from endpoints that report no finish reason.
- **A failed subagent's result warns that its work may have taken effect.** Nothing else the parent sees shows it. Saying it only after a tool ran needs a count that one miss turns into a false assurance.
- **Approver decisions on subagent calls stay out of the run's output.** Their `toolCallId` matches no call the caller holds, and a rejected call opens no span to carry one.
- **`usage` is the tree's total; no list per subagent and no progress part.** Spans and `toolResults` already carry what a list would repeat, and a nested subagent's call is in no message a client holds, so its steps have no place to be drawn.
- **A named subagent's span carries its type as the standard agent name.** An attribute of the module's own would be read by no trace tool, and without either every subagent reads `invoke_agent assistant`.
- **`run_subagent` never runs in the background.** `usage`, `maxPerRun` and cancellation are defined per tree, and a subagent that outlives its run leaves all three; in a chat it would also start unattended turns the author never asked for. The declared agent with `background` covers the case, and an opt-in key can be added later without a break.
- **A plan of its own.** Background tasks are complete and useful without it; it follows them because a subagent's tools may come from an entry with `background`.

## Complete example after the change

### General subagents

Before, without `subagents`, the agent does every lookup in its own context, and both search results stay there for the rest of the run. After, the model hands each topic to a subagent it writes itself (`subagents: {}` would do, were it not for the prompt), only the two answers come back, and the run's `usage` still counts everything:

```yaml
kind: Telo.Application
metadata:
  name: CompareTopics
  version: 1.0.0
  description: Compares two topics with a subagent for each, then prints the answer and what the whole run cost.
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
        system: You look one topic up yourself and answer in at most five sentences. # or a subagent would inherit "hand each topic to a subagent"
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
  - name: printCost # Tokens, subagents included: 12340
    invoke: !ref Console.writeLine
    inputs: { output: !cel "'Tokens, subagents included: ' + string(steps.compare.result.usage.totalTokens)" }
```

The run, as each model is asked:

```
run, depth 0
  system  Hand each topic to a subagent, then answer in one paragraph.
  user    Which came first, the bicycle or the typewriter?
  tools   wikipedia_lookup, run_subagent
  reply   → call_1 run_subagent { description: "Bicycle history", prompt: "When was the first bicycle built? Answer with the year and the article it is from." }
          → call_2 run_subagent { description: "Typewriter history", prompt: "When was the first practical typewriter built? Answer with the year and the article it is from." }

subagent of call_1, depth 1, side by side with call_2
  system  You look one topic up yourself and answer in at most five sentences.
          You are a subagent. Your task is the message below; your reply goes to the agent that started you, not to a person. Call only the tools you are given, even if the instructions above name others. You cannot ask a person for approval.
  user    When was the first bicycle built? Answer with the year and the article it is from.
  tools   wikipedia_lookup, run_subagent
  reply   → wikipedia_lookup { topic: "history of the bicycle" }
  reply   The first verifiable bicycle was Karl Drais's Laufmaschine of 1817 ("History of the bicycle").

run, depth 0, second request
  system  Hand each topic to a subagent, then answer in one paragraph.
  user    Which came first, the bicycle or the typewriter?
  tool    call_1  The first verifiable bicycle was Karl Drais's Laufmaschine of 1817 ("History of the bicycle").
  tool    call_2  The first practical typewriter was the Sholes and Glidden of 1873 ("Typewriter").
  reply   The bicycle came first: Drais's Laufmaschine dates from 1817, the Sholes and Glidden typewriter from 1873.
```

### A subagent from a library

The library declares a `researcher` with a child of its own, a `checker`, and the lookup tool both use. It takes the model its researcher runs on from whoever imports it:

```yaml
kind: Telo.Library
metadata:
  name: ResearchAgents
  version: 1.0.0
  description: Subagents an assistant hands research to — one looks a topic up and has its dates confirmed, one checks a draft against an encyclopedia — with the lookup tool they use.
imports:
  Ai: ../../modules/ai
  HttpClient: ../../modules/http-client
resources:
  model: { kind: Ai.Model, description: The model the researcher and its date checker run on. }
exports:
  resources: [encyclopedia, researcher, checker]
---
kind: Ai.Tools
metadata: { name: encyclopedia }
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
---
kind: Ai.Subagent
metadata: { name: researcher }
description: Looks one topic up and reports what it found with its sources. Use it for every question of fact.
system: You research one topic. Report only what you looked up, each fact with the article it came from. Have every date confirmed by a dateChecker before you report it.
model: !ref model
maxSteps: 12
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
---
kind: Ai.Subagent
metadata: { name: checker }
description: Checks a draft against its sources and lists every claim they do not support.
system: You check a draft. Look each claim up and list the ones the sources do not support.
tools: { include: [wikipedia_lookup] }
```

The application imports it, mounts its tool, lists its `researcher` beside a `writer` of its own, and decides what each may touch. General subagents may not save; the writer may, because the application's own entry grants it:

```yaml
kind: Telo.Application
metadata:
  name: DelegatingNotes
  version: 1.0.0
  description: Researches a question with a subagent from a library and saves the answer with one of its own.
imports:
  Agents: { source: ../research-agents, resources: { model: !ref subagentModel } }
  Anthropic: ../../modules/anthropic
  HttpClient: ../../modules/http-client
  Fs: ../../modules/fs
  Console: ../../modules/console
variables:
  question: { env: QUESTION, type: string, default: "Which came first, the bicycle or the typewriter? Save the answer as a note." }
  notesDir:
    env: NOTES_DIR
    type: string
    x-telo-type: { name: Telo.HostPath, entry: directory }
    default: .data/notes
secrets: { anthropicApiKey: { env: ANTHROPIC_API_KEY, type: string } }
targets:
  - name: answer
    timeout: 10m
    inputs: { prompt: !cel "variables.question" }
    invoke:
      kind: Anthropic.Agent
      system: Hand every question of fact to a researcher. When the answer is final, have the writer save it.
      model: { kind: Anthropic.MessagesModel, model: claude-sonnet-5-5, maxTokens: 4096, request: !ref anthropicRequest }
      subagents:
        maxDepth: 2
        tools: { exclude: [save_note] }
        types:
          researcher: { subagent: !ref Agents.researcher }
          writer:
            subagent:
              kind: Anthropic.Subagent
              description: Saves a finished text as a Markdown note and answers with its file name.
              system: You save the text you are given as one note. Change nothing in it.
            tools: { include: [save_note] }
      toolProviders:
        - provider: !ref Agents.encyclopedia
        - provider:
            kind: Anthropic.Tools
            tools:
              - name: save_note
                description: Save a Markdown note.
                parameters:
                  type: object
                  additionalProperties: false
                  required: [filename, content]
                  properties:
                    filename: { type: string, pattern: "^[a-z0-9][a-z0-9-]{0,63}$", description: Lowercase file name without extension. }
                    content: { type: string, description: The note, in Markdown. }
                tool: { kind: Fs.FileWrite, cwd: !cel "variables.notesDir" }
                inputs: { path: !interpolate "${{ arguments.filename }}.md", content: !cel "arguments.content", createParents: true }
                result: !cel "'Saved ' + string(result.bytesWritten) + ' bytes.'"
  - name: print
    invoke: !ref Console.writeLine
    inputs: { output: !cel "steps.answer.result.text" }
---
kind: HttpClient.Request
metadata: { name: anthropicRequest }
client:
  kind: Anthropic.Client
  baseUrl: https://api.anthropic.com/v1
  credential: { kind: HttpClient.ApiKeyHeader, header: x-api-key, key: !cel "secrets.anthropicApiKey" }
---
kind: Anthropic.MessagesModel
metadata: { name: subagentModel }
model: claude-haiku-5-5
maxTokens: 4096
request: !ref anthropicRequest
```

What each model is offered, and what it starts:

```
depth 0  assistant    tools: wikipedia_lookup, save_note, run_subagent
                      subagent_type: researcher (Tools: wikipedia_lookup, run_subagent), writer (Tools: save_note), general (Tools: all of yours except save_note)
                      → run_subagent { description: "Bicycle date", subagent_type: "researcher", prompt: "When was the first bicycle built? Give the year and the article." }
depth 1  researcher   tools: wikipedia_lookup, run_subagent
                      subagent_type: dateChecker (Tools: wikipedia_lookup), general (Tools: all of yours except run_subagent)
                      → run_subagent { description: "Confirm 1817", subagent_type: "dateChecker", prompt: "Was Karl Drais's Laufmaschine built in 1817?" }
depth 2  dateChecker  tools: wikipedia_lookup; run_subagent is not in its request
depth 0  assistant    → run_subagent { description: "Save the answer", subagent_type: "writer", prompt: "Save this as bicycle-first: The bicycle came first, in 1817." }
depth 1  writer       tools: save_note
```

The `researcher` is not offered `writer`, and the assistant is not offered `dateChecker`: each run starts the named subagents its own listing holds.

### Named subagents in a chat

Here both named subagents are declared in place, under a streaming agent. The `researcher` may only look things up and cannot delegate, and a `checker` that sets only its prompt and its model. Every subagent runs on the cheaper model unless its type says otherwise, and general ones get a prompt of their own, which repeats the assistant's rule. `maxDepth: 2` lets a general subagent split its topic once more. `save_note` needs a person's approval, which no subagent can ask for, so it is kept from all of them and the assistant saves.

```
user       Compare the history of the bicycle and the typewriter, and save it as a note.
assistant  → run_subagent { description: "Bicycle history", subagent_type: "researcher", prompt: "When was the first bicycle built, and what made it popular? Give each fact with its article." }
           → run_subagent { description: "Typewriter history", prompt: "Summarise the history of the typewriter in five sentences. Cover the Sholes patents and the electric typewriter." }
                 the general one starts a researcher for each of its two parts; the researcher is not offered run_subagent
           ← both answers, in the same turn
assistant  → run_subagent { description: "Check the draft", subagent_type: "checker", prompt: "Check this draft against Wikipedia: The typewriter came first." }
           ← "Not supported: the typewriter came first. Drais's bicycle dates from 1817, the Sholes and Glidden from 1873."
assistant  → save_note { filename: "comparison", content: "The bicycle came first." }        [Approve] [Reject]
```

```yaml
kind: Telo.Application
metadata:
  name: DelegatingChat
  version: 1.0.0
  description: A chat whose assistant hands parts of a task to a researcher, a checker and subagents it writes itself.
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
    system: You do one part of a research task. Never guess a fact you can look up. # replaces the prompt above, so its rule is repeated
    model: { kind: Anthropic.MessagesModelStream, model: !cel "variables.subagentModel", maxTokens: 4096, request: !ref anthropicRequest }
    maxSteps: 20
    maxPerRun: 6
    maxDepth: 2
    tools: { exclude: [save_note] }
    types:
      researcher:
        subagent:
          kind: Anthropic.Subagent
          description: Looks one topic up and reports what it found with its sources. Use it for every question of fact.
          system: You research one topic. Report only what you looked up, each fact with the article it came from.
          maxSteps: 12
          tools: { include: [wikipedia_lookup] }
      checker:
        subagent:
          kind: Anthropic.Subagent
          description: Checks a draft against its sources and lists every claim they do not support.
          system: You check a draft. Look each claim up and list the ones the sources do not support.
          model: { kind: Anthropic.MessagesModelStream, model: !cel "variables.model", maxTokens: 4096, request: !ref anthropicRequest }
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

What the `researcher` started by the general subagent is asked, at depth 2:

```
system  You research one topic. Report only what you looked up, each fact with the article it came from.
        You are a subagent. Your task is the message below; your reply goes to the agent that started you, not to a person. Call only the tools you are given, even if the instructions above name others. You cannot ask a person for approval.
user    List the typewriter patents of Christopher Sholes with their years.
tools   wikipedia_lookup
model   claude-haiku-5-5, at most 12 steps
```

### A subagent that may do what general subagents may not

Over a server that discovers its tools, general subagents may only read the documents, and the `editor` may change one, because its entry says so. The names are the prefixed ones the model sees:

```yaml
kind: Telo.Application
metadata:
  name: DocsResearch
  version: 1.0.0
  description: Answers a question from a folder of documents and fixes what it finds, with read-only subagents and one that edits.
imports:
  HttpClient: ../../modules/http-client
  Anthropic: ../../modules/anthropic
  Mcp: ../../modules/mcp-client
  AiMcp: ../../modules/ai-mcp
  Console: ../../modules/console
variables:
  question: { env: QUESTION, type: string, default: "Which of our guides still call the retry setting maxRetries? Rename it to retries in each." }
secrets: { anthropicApiKey: { env: ANTHROPIC_API_KEY, type: string } }
targets:
  - name: research
    timeout: 10m
    inputs: { prompt: !cel "variables.question" }
    invoke:
      kind: Anthropic.Agent
      subagents:
        tools: { include: [fs_list_directory, fs_read_text_file, fs_search_files] }
        types:
          editor:
            subagent:
              kind: Anthropic.Subagent
              description: Makes one described change to one file and reports the lines it changed.
              system: You change one file as the task says and nothing else. Read it first. Answer with the lines you changed.
            tools: { include: [fs_read_text_file, fs_edit_file] }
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
        - prefix: fs_
          provider:
            kind: AiMcp.ToolProvider
            client:
              kind: Mcp.StdioClient
              command: npx
              args: ["-y", "@modelcontextprotocol/server-filesystem", /srv/docs]
              clientInfo: { name: docs-research, version: 1.0.0 }
  - name: print
    invoke: !ref Console.writeLine
    inputs: { output: !cel "steps.research.result.text" }
```

`telo check` cannot know this server's tools, so `include: [fs_read_text_file, fs_edit_fle]` on the entry passes it and fails the run before its first model call:

```
ERR_AI_SUBAGENT_TOOL_UNKNOWN: Anthropic.Agent "research": 'subagents.types.editor.tools.include' names "fs_edit_fle", which is not a tool of this agent. Its tools: fs_read_file, fs_read_text_file, fs_read_media_file, fs_read_multiple_files, fs_write_file, fs_edit_file, fs_create_directory, fs_list_directory, fs_list_directory_with_sizes, fs_directory_tree, fs_move_file, fs_search_files, fs_get_file_info, fs_list_allowed_directories.
```

A second server, mounted under no `prefix`, that offers a tool named `run_subagent` fails the same way:

```
ERR_AGENT_TOOL_COLLISION: Anthropic.Agent "research": a tool provider exposes a tool as "run_subagent", the name of the tool the agent adds for its subagents — set a 'prefix' to disambiguate.
```

### Refused

In the chat: `maxPerRun: 0`, `maxDepth: 0`, `subagents.tools: { exclude: [save_note, run_subagent] }`, the `researcher` given `include: [wikipedia_lookups]`, and the `checker` without its `description`:

```console
$ telo check ./telo.yaml
telo.yaml:52:16  error  Chat.Conversation (AiChat.Conversation)/conversation: /agent/subagents/maxPerRun must be >= 1  SCHEMA_VIOLATION
telo.yaml:53:15  error  Chat.Conversation (AiChat.Conversation)/conversation: /agent/subagents/maxDepth must be >= 1  SCHEMA_VIOLATION
telo.yaml:54:34  error  Chat.Conversation (AiChat.Conversation)/conversation: /agent/subagents/tools/exclude/1 matches a shape that is not allowed here  SCHEMA_VIOLATION
telo.yaml:62:11  error  Chat.Conversation (AiChat.Conversation)/conversation at 'agent.subagents.types.researcher': the subagent lists 'wikipedia_lookups' in `include`, which is not a tool of this agent, so the name gives nothing. Its tools: wikipedia_lookup, save_note. If a `prefix` renamed it, put the prefix on the other provider instead.  RESOURCE_RULE_VIOLATED
telo.yaml:65:11  error  Chat.Conversation (AiChat.Conversation)/conversation: /agent/subagents/types/checker/subagent is missing required property 'description'  SCHEMA_VIOLATION
```

The hover text of `subagents.tools.exclude` gives the reason for the third line: "Tools withheld from the subagents this agent starts unless an entry's `include` names them, by the names the model sees, any `prefix` included. Not `run_subagent`: `maxDepth` says whether subagents may start subagents, and a subagent's or an entry's own `tools` may withhold it."

With `subagents.tools: { exclude: [save_notes] }` instead:

```console
$ telo check ./telo.yaml
telo.yaml:54:25  error  Chat.Conversation (AiChat.Conversation)/conversation at 'agent.subagents.tools': lists 'save_notes' in `exclude`, which is not a tool of this agent, so the name withholds nothing. Its tools: wikipedia_lookup, save_note.  RESOURCE_RULE_VIOLATED
```

With a third tool named `run_subagent` added after `save_note` instead:

```console
$ telo check ./telo.yaml
telo.yaml:96:11  error  at 'agent.toolProviders[0].provider.tools[2]': required by Anthropic.Tools (AI.Tools) where Chat.Conversation (AiChat.Conversation)/conversation references it at 'agent.toolProviders[0].provider' — exposes a tool as 'run_subagent', the name of the tool the agent adds for its subagents. Set a `prefix` on the entry.  REFERRER_RULE_VIOLATED
```

In the library, checked by itself: the `researcher` with `tools: { include: [wikipedia_lookup] }`, then its `dateChecker` entry written as `subagent: !ref researcher`:

```console
$ telo check ./research-agents/telo.yaml
telo.yaml:34:1  error  Ai.Subagent (AI.Subagent)/researcher: lists subagents under `types`, but its `tools` leaves out 'run_subagent', so none of them could ever be started. Add 'run_subagent' to `include`.  RESOURCE_RULE_VIOLATED
```

```console
$ telo check ./research-agents/telo.yaml
telo.yaml:36:3  error  Ai.Subagent (AI.Subagent)/researcher: circular dependency: researcher → researcher  DEPENDENCY_CYCLE
```

In the application, after the library's `researcher` adds `save_note` to its `include`:

```console
$ telo check ./telo.yaml
telo.yaml:32:11  error  DelegatingNotes at 'targets[0].invoke.subagents.types.researcher': the subagent's `include` names 'save_note', which `subagents.tools` withholds from subagents. Settle it on this entry: `tools: { include: [...] }` to grant it, or `tools: { exclude: [save_note] }`.  RESOURCE_RULE_VIOLATED
```

A model's wrong call starts nothing and is answered, under `onToolError: throw` too. One start too many gets the last:

```
Error: 'prompt' is missing or blank.
Error: no subagent type "reviewer". Types: researcher, checker. Leave 'subagent_type' out for a general subagent.
Error: 'tools' must be a list of tool names. Tools this subagent may use: wikipedia_lookup, run_subagent.
Error: no tool "save_note". Tools this subagent may use: wikipedia_lookup, run_subagent.
Error: this run already started 6 subagents. Do the rest of the work yourself.
```

The names are those the subagent being started may be given: for a `researcher` the list reads `wikipedia_lookup`, and with none it reads `none`. A run whose listing is empty answers a `subagent_type` with `This run has no named subagents: leave 'subagent_type' out.`

## Verify

Manifest tests unless marked. An absence is asserted after a marker, never after a wait.

**`ai`**, on both agents where both apply

1. `subagents: {}`: the subagent is sent only the prompt, the inherited system prompt with the note, and the parent's tools with `run_subagent`; with `maxDepth: 1` it is sent them without. The root's request carries `run_subagent` without `subagent_type` and without `run_in_background`, and no `cancel_task`; an author's own tool named `cancel_task` is accepted.
2. The call's `tools` limits it, `[]` gives none, and an unknown name starts nothing and is answered with the valid names. An agent with no tools can start a subagent. A missing and a blank `prompt`, and `tools` given as one string, each start nothing, and under `onToolError: throw` the run goes on. A call without `description` runs. A `run_in_background: true` sent to `run_subagent` runs in the foreground, and an `Ai.AgentStream` given `tasks` emits no `task-start` for it.
3. An MCP provider's tools are offered by their prefixed names.
4. With two listed subagents, the request carries `subagent_type` with both names in written order and a line for each with its description and tools: the names where the selection in force has an `include`, `all of yours except …` where it only excludes, `all of yours` for an unrestricted one below `maxDepth` and `all of yours except run_subagent` at it. The same subagent shown to a caller that lacks one of its tools omits that tool. With `types: {}` the argument is absent.
5. A named start is sent its own `system` with the note and nothing of the run's own, on its own model without the run's `options`, with its tools, and concludes at its own `maxSteps`. One with only a `description` runs as a general one does. One without `system` gets `subagents.system`, else the run's own; a caller's `system` and a system message that opens a caller's `messages` are inherited. A child without `model` runs on `subagents.model` while its parent has its own. A general subagent started by a named one gets `subagents.system`, not the named one's.
6. One exported `Ai.Subagent` is listed by an `Ai.Agent` and by an `Ai.AgentStream`, with a streaming and a non-streaming model on each; `subagents.model` takes either kind too. Two libraries' `researcher` listed under two names both start. An `Ai.Agent` without `model` is still `SCHEMA_VIOLATION`.
7. Tools, under `subagents.tools: { exclude: [save_note] }`:
   - a general subagent and a named one without `tools` lack `save_note`;
   - an entry with `include: [save_note]` gives exactly `save_note`, and the same subagent started by a run that lacks `save_note` does not hold it;
   - a subagent's own `exclude` and an entry's `exclude` each narrow further, and an entry with `tools: {}` equals one without `tools`;
   - a subagent whose own `include` names `save_note` is refused until its entry includes it or excludes it, and passes either way then;
   - a library subagent whose own `include` names a tool the application's `prefix` renamed is refused; an entry `include` with the prefixed name makes it pass and gives exactly that tool; its child naming the old name is still refused, by `telo check` (rule `AI_SUBAGENT_CHILD_TOOL_UNKNOWN`) and by the run before the first model call; with the prefix moved to the other provider, the subagent and its child both run on the library's tool;
   - under `subagents.tools: { include: [fs_read_text_file] }`, a library `researcher` whose entry has `include: [wikipedia_lookup, run_subagent]` and whose child has `include: [wikipedia_lookup]` passes `telo check`, runs, and its child is offered exactly `wikipedia_lookup`; the same under `subagents.tools: { exclude: [wikipedia_lookup] }`. With `maxDepth: 3` the researcher's model reads `dateChecker (Tools: wikipedia_lookup)` and general `(Tools: all of yours)`, and that general subagent holds `wikipedia_lookup` and `run_subagent`;
   - a general subagent at depth 1, and one it starts at depth 2, both lack `save_note`; a `writer` whose entry has `include: [save_note]` is not offered `run_subagent`; with `include: [save_note, run_subagent]` the general subagent it starts holds `save_note`, unless the call's `tools` leaves it out;
   - a listed subagent without `tools`, under `subagents.tools: { include: [fs_read_text_file] }`, whose child has `include: [wikipedia_lookup]`: the run is not refused and the child's line reads `(Tools: none)`; with an entry `include: [wikipedia_lookup, run_subagent]` on the parent, the child holds `wikipedia_lookup`;
   - narrowing with the call's `tools` works, and naming a tool the subagent lacks is answered with what it may have.
8. Depth, with `maxDepth: 2`: the request at depth 1 carries `run_subagent` and the one at depth 2 does not, for every subagent. Three general calls, `tools` omitted, listed without `run_subagent` and listed with it, give a subagent without the tool only in the second. A named subagent whose own or whose entry's `include` leaves `run_subagent` out is not offered it at depth 1; one that lists it is, unless the call withholds it; a general subagent under `subagents.tools: { include: [x] }` is. With `maxDepth` omitted a subagent's child is offered at depth 2, and with `maxDepth: 1` it is absent. With `maxDepth: 3`, a tool the call at depth 0 left out is absent at depths 2 and 3.
9. Listings: an agent's model is offered its own `types` and none of a listed subagent's children; a named subagent is offered its own `types` and none of the agent's; a general subagent is offered those of the run that started it. Each is offered general subagents.
10. An excluded prefixed MCP tool that no entry grants is absent at every depth and from the valid names.
11. An unknown `subagent_type`, and any `subagent_type` when the run's listing is empty, starts nothing, leaves `maxPerRun` untouched and does not end a run under `onToolError: throw`.
12. A gated call at depths 1 and 2: the approver approves, rejects and defers; with no approver it is denied with the text above, its tool never runs, and the parent's result is exactly the subagent's answer. The denial is a denied result, not an error, so it does not end the subagent under `onToolError: throw`. With an approver that records what it answers, an approved and a rejected call at depths 1 and 2 are in its record, the output has no `approvalDecisions` for them and the stream no `tool-approval-decision`, while a gated call of the parent in the same run is in both.
13. The parent's own call afterwards ends the run asking.
14. `context` reaches a subagent's tool, and a text tool works inside one. With the text tool removed by `subagents.tools`, by a subagent's `tools`, by an entry's `tools` and by the call's `tools`, a block gets the unknown-tool text, the tool never runs, the approver is not asked, and the subagent's next reply is the parent's result; under `onToolError: throw` the subagent fails with `ERR_AGENT_UNKNOWN_TOOL`, for a block and an ordinary call alike. An agent whose subagents are narrowed this way starts without `ERR_AI_TEXT_TOOL_UNKNOWN`.
15. At `maxSteps` a subagent concludes and says so, under a parent with `onMaxSteps: throw`. Under a parent with a `conclusionPrompt`, the subagent's concluding call ends with the built-in one. A last call ending in `length` or `content-filter` with text opens with the incomplete line, without `error: true`; blank text under any reason gives the blank text; `other` with text is unmarked; a concluding call cut at `length` carries both sentences in order; with a small `maxToolResultBytes` the opening is whole and the answer is cut. The note is identical at depths 1 and 2 and for a subagent with its own `system`.
16. With `maxPerRun: 3` and `maxDepth: 2`, a root starting two and a named subagent starting two of its children gives three subagents and one error result, under `onToolError: throw` too. With `maxParallelTools: 1`, two subagents started in one reply run one after the other; with `2`, both run at once and each runs two tools at once.
17. Under an entry with `background`, a subagent starts that tool in the background, gives a first final reply, is told the result, and its second reply is the parent's result; it is offered `cancel_task`. A call with `tools: [slow_tool, cancel_task]` and one with `tools: [slow_tool]` give the same tools, `cancel_task` included; `tools: [quick_tool, cancel_task]` gives `quick_tool` alone; an unknown name beside `cancel_task` is still refused, with valid names that leave `cancel_task` out. An `Ai.AgentStream` given `tasks` emits no `task-start` and no `task-finish` for it, and cancelling the root cancels the tool. A tool's own parameter named `run_in_background` reaches the tool.
18. `usage` equals the sum of every model call at depths 0 to 2, a failed subagent included, and so does the sum over the `invoke_agent` spans. After a cancelled run the spans of its subagents carry their usage. In a stream, `finish.usage` is that total, and the run emits no part it did not emit before.
19. A failure under `feedback` and under `throw`, at depths 1 and 2; an approver failure fails the run. Under `feedback`, a subagent whose tool ran and whose next model call fails gives the failed text with the model's message on its second line, whole under a small `maxToolResultBytes`; a call that started nothing lacks the sentence; under `throw` the run fails with the original code and message.
20. A durable step holding an agent with a subagent completes after the subagent.
21. Under `telo check`, each with its runtime refusal:
    - `SCHEMA_VIOLATION` for `maxPerRun: 0` and `maxDepth: 0`; a subagent without `description` or with a blank one; an entry without `subagent`; a name holding a space; `toolProviders`, `maxDepth` or `maxPerRun` on an `Ai.Subagent`; and `run_subagent` in `include` and in `exclude` of `subagents.tools`, as the only finding for it, with providers that declare their tools and with one that discovers them;
    - `REFERENCE_KIND_MISMATCH` for an entry's `subagent` naming another kind, and a `model` that is neither model kind;
    - `REFERRER_RULE_VIOLATED` (rule `AGENT_TOOL_COLLISION`);
    - `RESOURCE_RULE_VIOLATED` (rule `AI_SUBAGENT_DEFAULT_TOOL_UNKNOWN`) for an unknown name in `include` and in `exclude` of `subagents.tools`;
    - `RESOURCE_RULE_VIOLATED` (rule `AI_SUBAGENT_TOOL_UNKNOWN`) for an unknown name in an entry's `tools` and in the `tools` of the subagent it lists unless the entry has an `include`, declared in place and in a library, as the library example without its `encyclopedia` mount is, and for a listed subagent's `include` of a withheld tool; a child's `include` of one passes `telo check` and the run alike;
    - `RESOURCE_RULE_VIOLATED` (rule `AI_SUBAGENT_CHILD_TOOL_UNKNOWN`) for an unknown name in the selections of a listed subagent's child or grandchild, also when the listed entry has an `include`, in place and in a library;
    - `RESOURCE_RULE_VIOLATED` (rule `AI_SUBAGENT_CHILD_UNREACHABLE`) for `types` beside a `tools` that leaves `run_subagent` out, when checking the library alone;
    - `DEPENDENCY_CYCLE` for a subagent listing itself and for one listing a subagent that lists it;
    - `RESOURCE_INPUT_MISSING` for a library's `model` input not supplied.

    A subagent or an entry naming `run_subagent` passes at any `maxDepth`. An author's own `cancel_task` in `subagents.tools.exclude`, on an agent without `background`, passes and is withheld. An unknown name more than three levels deep, and any unknown name under a provider that discovers its tools, is `ERR_AI_SUBAGENT_TOOL_UNKNOWN` before the first model call; `ERR_AGENT_TOOL_COLLISION` likewise.
22. Unit: abandoning the stream cancels the model call of a subagent at depth 2. The spans nest: the root is `invoke_agent <agent>` without `ai.agent.depth`, a named subagent `invoke_agent <name>` by the name it is listed under and a general one `invoke_agent <agent>`, each with `ai.agent.depth`, and every one carries `gen_ai.agent.name` equal to the name in its label.

**`ai-chat`**

23. A turn with a named and a general subagent ends after both, records no task and starts no further turn, and its `turn-end` usage counts both. Stopping it cancels both. Its events are those of any tool call.
24. A gated call in a subagent never raises an approval request in the conversation.

**`examples/chat`**

25. A question that splits into subagents is answered from all of them, against a stand-in model.
