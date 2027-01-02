# Changelog

## 0.45.0 - 2027-01-02
### Added
* `Ai.Subagent` takes its own tools, typed arguments, a guard, caller facts and a checked answer, and `Ai.AgentStream` now shows every subagent's run, which changes what consumers receive.

  - `Ai.Subagent` takes `toolProviders` and `textTools`, so it can hold tools its starter lacks; one with its own `toolProviders` inherits no `textTools`.
  - `parameters` make it a tool under its `types` name; `contextType`, `prompt`, `guard`, `structuredOutput` and `result` type its call, refuse a start and check the answer.
  - Breaking: the stream now emits `subagent-start`, `subagent-part` and `subagent-finish`; drop them before forwarding to a browser, and accept them in a consumer that refuses unknown types.
  - Breaking: a `catches:` listing every code of an agent must add `ERR_AI_STRUCTURED_OUTPUT_INVALID`, `ERR_AI_STRUCTURED_OUTPUT_REFUSED` and `ERR_MODEL_TOOL_ARGUMENTS_INVALID`.
  - Breaking: a tool call with unreadable arguments no longer ends the run; it carries `argumentsError` in place of `arguments`, so code reading a model's calls must check it.
  - Breaking: agents set `cacheBreakpoint` on the last message of each step that offers tools, so a model you write receives that message's content as a list of parts.
  - `finish.usage` sums every `step-finish` at every depth; `step-finish` names its `model`, and failed results carry `code` and `error`.
  - A `textTools` call now emits a `tool-call` part with `origin: text` and is recorded in `textCalls`; `Ai.StructuredOutput` accepts an answer in one code fence.
  - `telo check` refuses name clashes and unknown tool names three levels down (`AI_SUBAGENT_CHILD_TOOL_COLLISION`, `AI_SUBAGENT_CHILD_OWN_TOOL_UNKNOWN`), missing facts as `CONTRACT_INPUTS_MISMATCH`.
  - Breaking: this version needs the telo release it ships with; upgrade telo before upgrading the module.

## 0.44.0 - 2026-12-31
### Added
* A text part can be marked `kind: message-context`, for what a client reported beside a person's message; it is the one mark without a `toolCallId`.
### Fixed
* `telo check` refuses a wrong `textTools` name or argument on an agent whose tools hold a `!cel`, instead of skipping the rules with `RESOURCE_RULE_SKIPPED`.

## 0.43.0 - 2026-12-29
### Added
* An agent can hand parts of its task to subagents, ones its model writes itself and named Ai.Subagent specialists.
  - `subagents` on Ai.Agent and Ai.AgentStream offers the model `run_subagent`; `maxPerRun` and `maxDepth` bound the tree.
  - `Ai.Subagent`, listed under `subagents.types` by an application or from a library, has its own prompt, model, tools and children.
  - `usage` counts every subagent of the run; `invoke_agent` spans carry `gen_ai.agent.name` and `ai.agent.depth`.
  - Breaking: a `catches:` that lists every agent failure code must now also list `ERR_AI_SUBAGENT_TOOL_UNKNOWN`.
* An agent runs slow tools in the background with `toolProviders[].background`, or `Ai.RunTask` for a caller; an app catching agent failures by code must add `ERR_AI_BACKGROUND_TOOL_UNKNOWN`.
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.42.0 - 2026-12-26
### Added
* `ERR_MODEL_UNREACHABLE` is documented as also covering a lost connection, as the model endpoints now report it.
### Fixed
* Under `telo run --watch` an edit to a model this module reads through its `model` field rebuilds what holds it.

## 0.40.0 - 2026-12-21
### Added
* `Ai.Tools` refuses a task as a tool, and `Ai.ImageModel` is a `Telo.Operation`.

  - Breaking: `Ai.Tools` `tools[].tool` takes a `Telo.Operation` and refuses a task; point it at an operation.

  - Breaking: `Ai.ImageModel` is no longer a provider; a kind extending it is a `Telo.Operation` and implements `invoke()`.

  - Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

## 0.39.2 - 2026-12-20
### Fixed
* The documentation's example applications name the resource a boot entry invokes with `!ref`, so they no longer fail `telo check` with `INVALID_REFERENCE`.

## 0.39.1 - 2026-12-13
### Fixed
* The cancellation sources a controller makes for its own work (a run of tool calls or content resolutions, a draft session, a journal reader or sink, the turn runner's shutdown) run on the kernel's clock, `ctx.clock`, the clock `ctx.now()` reads, instead of the host's real time.

## 0.39.0 - 2026-12-07
### Added
* Added `Ai.StructuredOutput`, which returns a schema-validated, typed object (`object`, `usage`, `finishReason`, `attempts`), asks again with the issues found when an answer is invalid (`repairs`, default 1), and raises `ERR_AI_STRUCTURED_OUTPUT_INVALID` or `ERR_AI_STRUCTURED_OUTPUT_REFUSED`; a schema whose root is not an object is `AI_STRUCTURED_OUTPUT_ROOT_NOT_OBJECT` in `telo check`. Added the `Ai.ResponseFormat` shape (`name?`, `description?`, `schema`); `responseFormat` on `Ai.Model` and `Ai.ModelStream` now has that shape instead of an open object, so a value written in a provider-specific form such as `{ type: json_schema, json_schema: { … } }` or `{ type: json_object }` must be rewritten to it.
* Ai.ResponseFormat's schema is typed as a JSON Schema, so a misspelled type or keyword value is refused by telo check.
* Docs: a console application that generates an image from a typed description and saves it, reporting a refusal instead of failing.

## 0.38.2 - 2026-11-24
### Fixed
* Regular expressions that could take polynomial or exponential time on crafted input now run in linear time with the same results.

## 0.36.0 - 2026-11-12
### Added
* Adds telo check refusals for an agent's textTools: an argument a static tool's parameters refuse (AI_TEXT_TOOL_ARGUMENT_UNKNOWN) and a required parameter left unmapped (AI_TEXT_TOOL_ARGUMENT_MISSING), on Ai.Agent and Ai.AgentStream; the runtime twins stay for tools a provider only discovers at run time.

## 0.35.0 - 2026-11-09
### Added
* Adds textTools to Ai.Agent and Ai.AgentStream: every fenced block of an entry's tags in one model reply is gathered into one call of a tool a provider advertises, its arguments mapped from the blocks by CEL, run after the reply's JSON tool calls one at a time through the same approval, tracing, cancellation, onToolError and result bound, and answered in the follow-up. A reply that ends inside a listed block, or holds a listed fence whose attributes are not name=value, runs none of its blocks and says so; a text call's block_ id is a content address, so an interrupted run resumes from its recorded messages; steps gain textCalls and toolResults gain origin: text. A text content part may carry kind: text-tool-result with the toolCallId it answers. telo check refuses a text tool no static provider declares (AI_TEXT_TOOL_UNKNOWN) and a tag two entries list (AI_TEXT_TOOL_TAG_DUPLICATE); the agent also refuses, when it first lists its tools, arguments the tool's advertised schema refuses or leaves unmapped.
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.34.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.34.0 - 2026-11-06
### Added
* Models declare what content they accept: `Ai.Model` and `Ai.ModelStream` gain `accepts`, a list of `{ type, mediaTypes, maxBytes? }` (shape `Ai.AcceptedContent`), absent meaning text only. `Ai.Agent`, `Ai.AgentStream` and `Ai.Buffered` publish their model's as `resources.<name>.accepts`; `Ai.Buffered` is now a controller of its own and rejects a value written on it. The shared `requireAccepted` check is exported for providers. Breaking for an application that sends media to a model without declaring `accepts`: a provider now refuses that part with `ERR_MODEL_CONTENT_UNSUPPORTED`.
### Fixed
* Ai.AgentStream aborts the model call or the tools a pending read waits on as soon as its consumer stops reading, instead of letting them run until their next part; no further model call is made.
* The streaming docs, comments and tests now show serving a stream over SSE as a Stream.Map into Sse.Frame records piped through Sse.Encoder, which no longer takes bare parts.

## 0.32.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.32.0 - 2026-11-01
### Fixed
* The documentation no longer recommends the deprecated JavaScript script kind; its examples use the step grammar with CEL instead.

## 0.30.0 - 2026-10-23
### Added
* `Ai.Message` is exported, so a consumer types a conversation it builds with `items: !ref Ai.Message`.
* Operations fetch referenced content for the model on demand: `Ai.Text`, `Ai.TextStream`, `Ai.Agent` and `Ai.AgentStream` take a `resolver` — `schemes`, `concurrency` (default 4), `contextType`, `invoke`, `inputs` over `part` and `context`, `result` over `result` — that replaces every image, audio, video or file part whose `uri` scheme it lists, in what the model is sent and nowhere else, by the part it answers with; each distinct uri once per call, at most `concurrency` at a time in message order, a tool result's when it joins the conversation, the first failure cancelling the rest and failing the call. Returned messages, tool results and streamed parts keep the reference. `Ai.Text` and `Ai.TextStream` gain a `context` input typed by the resolver's `contextType`; an agent's `context` must also satisfy it. `telo check` refuses a `result` that cannot be a part a caller may send; an answer that is not one at run time, or is again a reference by a listed scheme, is `ERR_CONTENT_RESOLUTION_INVALID`, now declared by all four operations — an exhaustive `catches:` list over one must name it. `Ai.ContentPart` is exported, so a consumer types its parts with `!ref Ai.ContentPart`. Breaking: `Ai.Message` is read by its `role` — a `tool` turn requires a non-empty `toolCallId`, only an `assistant` turn may carry `toolCalls`, and only a `tool` turn a `toolCallId` — and `Ai.ToolCall.id` may not be empty. `answeredCallId` is exported from `@telorun/ai` for providers refusing a tool message that names no call. Requires telo >=0.122.0.

## 0.28.0 - 2026-10-10
### Added
* One failure list for every language model, and prompt-cache breakpoints. `Ai.Model` and `Ai.ModelStream` now declare the thirteen codes a model may raise — `ERR_MODEL_ACCESS_DENIED`, `ERR_MODEL_RATE_LIMITED`, `ERR_MODEL_QUOTA_EXCEEDED`, `ERR_MODEL_UNAVAILABLE`, `ERR_MODEL_TIMEOUT`, `ERR_MODEL_UNREACHABLE`, `ERR_MODEL_CONTEXT_TOO_LONG`, `ERR_MODEL_CONTENT_REFUSED`, `ERR_MODEL_REQUEST_REJECTED`, `ERR_MODEL_CONTENT_UNSUPPORTED`, `ERR_MODEL_TOOL_ARGUMENTS_INVALID`, `ERR_MODEL_RESPONSE_INVALID` and `ERR_INVALID_REFERENCE` — with typed `error.data` (`status`, `retryAfterSeconds`, `partType`, `scheme`, `mediaType`, `tool`), and the four OpenAI language kinds raise only those: every HTTP status, the endpoint's own error object wherever it appears, a transport failure, a malformed or cut-short answer and a failed or truncated stream each arrive under the code that says whether another try is worthwhile, with `retryAfterSeconds` read from `Retry-After`. Nothing else leaves one of those kinds: an error raised while the request is built is `ERR_MODEL_REQUEST_REJECTED`, one raised while a success response is read is `ERR_MODEL_RESPONSE_INVALID`, each keeping the original as its `cause`, and a member of a 2xx body or of a stream frame that has the wrong shape — a `tool_calls` that is not a list of objects, a tool call with no `function`, an `output` holding something that is not an object — is `ERR_MODEL_RESPONSE_INVALID` naming the member; a text, id, name, count or finish reason of the wrong type is read as absent, and tool arguments that are not JSON text are `ERR_MODEL_TOOL_ARGUMENTS_INVALID`. `@telorun/ai` exports a constructor per code, `modelFailureFromStatus`, `retryAfterSeconds`, `MODEL_FAILURE_CODES` and `modelFailureFromError` for provider authors — the last is the boundary every error of a call passes through: it returns a cancellation, a durable suspension, a contract error of the dispatch and a failure already among the thirteen as they are, and asks the provider what anything else is. A content part a caller sends may carry `cacheBreakpoint`, `system` on `Ai.Text`, `Ai.TextStream`, `Ai.Agent` and `Ai.AgentStream` is a string or a non-empty list of text parts, and usage gains `cacheWritePromptTokens`; OpenAI caches on its own, so the marker is dropped there. BREAKING: `ERR_OPENAI_REQUEST_FAILED`, `ERR_OPENAI_INVALID_TOOL_ARGUMENTS` and the unprefixed `ERR_CONTENT_UNSUPPORTED` are no longer raised — a `catches:` entry naming one is `UNDECLARED_THROW_CODE`, and the new codes are `UNCOVERED_THROW_CODE` unless a catch-all follows; a failed run or mid-stream error that names nothing known is `ERR_MODEL_UNAVAILABLE`. A kind extending `Ai.Model` or `Ai.ModelStream` must restate the list and is refused at load when it declares a code outside it. A chat stream that ends with neither a finish reason nor `[DONE]`, an error frame inside one, and a 2xx body that is not the answer now fail instead of returning an empty or clean-looking completion; one reaching `[DONE]` with no finish reason finishes `other`. The OpenAI kinds ask their request for the body as text and decode it themselves, so a `success:` / `retryOn:` rule on a request handed to one sees `body` undecoded. `error.data` of a refused content part gains `mediaType`.

## 0.27.0 - 2026-10-10
### Added
* Ai.Agent's output separates model calls from tool results, and two refusals change. Breaking: tool results moved from steps[].toolResults to a top-level, required toolResults — one entry per tool call the run settled (ran, failed or was denied), calls a previous run left pending included, in the order they were recorded, each { toolCallId, name, content, error?, denied? }. steps is now exactly one { text, toolCalls } entry per model call the run made, so a resumed run no longer opens with an entry for the calls it settled, and a run that only settles pending calls and ends asking again returns none. Both are closed shapes, so CEL reading a misspelled member is refused by telo check. New static refusal: an agent's toolProviders[].approval.include naming a tool its Ai.Tools provider does not declare is REFERRER_RULE_VIOLATED on the agent (rule AGENT_APPROVAL_UNKNOWN_TOOL, or AGENT_STREAM_APPROVAL_UNKNOWN_TOOL on Ai.AgentStream), matched bare before any prefix; a manifest that reached ERR_AGENT_APPROVAL_UNKNOWN_TOOL at run time over a static tool list now fails telo check, and the runtime refusal is unchanged for providers that discover their tools. Breaking: conclusionPrompt without onMaxSteps conclude is refused at creation as ERR_AI_CONCLUSION_PROMPT_UNUSED on both agents, formerly AI_CONCLUSION_PROMPT_UNUSED; the telo check rule keeps that name.
* Media content parts are fully specified and usage reports cached and reasoning tokens. A media part (image, audio, video, file) carries its mediaType and exactly one of data or uri — an absolute URI, never a data: URI — plus an optional file name, and every part type states what it must carry; the shape is enforced by the declared contract for Ai.Text, Ai.TextStream, Ai.Agent, Ai.AgentStream and every model alike, and a tool's value is carried to the model as a content part exactly when it satisfies that shape, as JSON text otherwise. Usage gains optional cachedPromptTokens and reasoningTokens, present only when the model reports them; an agent sums them and Ai.AgentStream carries them per call on step-finish. Ai.Text, Ai.TextStream, Ai.Agent, Ai.AgentStream and Ai.Buffered declare throws.inherit, so a route's catches may name the codes of the model they hold. Ai.AgentStream now makes its first model call when it is called, so a request the model refuses outright fails the call rather than the stream, and cancelling its stream before the first read stops that call. The streaming model contract states when a failure arrives: a refusal an implementation can decide from the request alone rejects the call, and anything after the call has returned rejects the iteration. Breaking: cacheControl is removed from Ai.ContentPart; a malformed content part is now ERR_INPUT_INVALID (CONTRACT_INPUTS_MISMATCH at telo check) instead of ERR_INVALID_INPUT; a route over one of these operations with a bounded catches list and no catch-all now reports UNCOVERED_THROW_CODE for its model's codes; an Ai.AgentStream whose first request is refused rejects the invocation rather than the iteration; a tool value that looks like a media part but breaks the declared shape (a relative or data: uri, both data and uri, an undeclared key) now reaches the model as JSON text.
* Tool calls can wait for approval. A call is gated by the agent (`toolProviders[].approval: { include?, exclude? }`, by tool name) or by its tool (`approval` on an `Ai.Tools` entry: `true` or a CEL condition over `arguments` and `context`; providers may implement `toolRequiresApproval`). A gated call is decided by the caller, by the new `approver: { invoke, inputs, result }` on `Ai.Agent` and `Ai.AgentStream` (approve, reject or defer), or the run ends asking: `interrupt: approval` with `approvalRequests` on `Ai.Agent`, `tool-approval-request` parts and a `finish` marked `interrupt: approval` on `Ai.AgentStream`. A later run resumes from the recorded messages with the new `approvals` input; a refused call is reported as a tool result marked `denied`. Both agents now report every message they append to the conversation: `Ai.Agent` returns a required `messages` output (and takes and returns `providerState`), and `Ai.AgentStream` emits a `message` part after each assistant turn and each tool result, plus `tool-approval-decision` parts. Runtime refusals: a gate that answers with anything but a boolean is never read as ungated — it fails that call and the tool does not run (`ERR_PREDICATE_NOT_BOOLEAN` for an `Ai.Tools` entry's `approval`, `ERR_CONTRACT_VIOLATION` for any other provider's `toolRequiresApproval`); an approver's answer is held to exactly `{ decision, reason? }`, so a non-object, a `null` or non-string `reason` or any other key is `ERR_AGENT_APPROVAL_DECISION_INVALID`; and an `approval.include` name the entry's own filter removes is refused when the agent is created as `ERR_AI_APPROVAL_NAME_FILTERED` (`AI_APPROVAL_NAME_FILTERED` at `telo check`). The approver's target is resolved when a run starts. Typing `approver.result`'s `result` binding relies on an analyzer fix that ships alongside: a binding typed from a sibling reference reads it on the object holding the annotated field. Breaking: a consumer of `Ai.AgentStream` that rejects unknown part types must accept `message`, `tool-approval-decision` and `tool-approval-request`; an agent now puts each assistant turn’s tool messages into call order for whatever history it is given; new codes `ERR_AGENT_APPROVAL_UNKNOWN_TOOL` and `ERR_AGENT_APPROVAL_DECISION_INVALID` join both agents’ throw unions, so a `catches:` list with no catch-all must cover them. The buffered agent (`Ai.Agent`) now keeps the last provider state a model call produced when a later call returns none — it is replayed to the calls that follow and returned as `providerState` — where it used to drop it. One model response carrying two tool calls with the same id is `ERR_CONTRACT_VIOLATION` on both agents.
* Tool calls of one model response now run concurrently, up to `maxParallelTools` (default 4). Results are reported as they complete; the model still receives them in call order. An agent whose tools depend on each other's side effects within one response sets `maxParallelTools: 1`. Under `onToolError: throw` the first failure cancels the calls still running. A streaming model may report a tool call's arguments as they are written: the new `tool-call-delta` part on `Ai.StreamPart` and `Ai.AgentStreamPart` carries `toolCallId`, `toolName` and `delta`, ahead of the whole `tool-call`. The model implementation assigns the id; a delta naming none is `ERR_CONTRACT_VIOLATION`.

## 0.26.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.25.0 - 2026-10-03
### Added
* Typed caller context for an agent's tools, a step budget that can end in an answer, and tool choice on model calls. Ai.Tools gains contextType, the shape of the caller data its tools' inputs: mappings read as context; without it context is empty, so reading a field of it is refused by telo check. Ai.Agent and Ai.AgentStream gain a context input (default {}) that must satisfy the contextType of every mounted provider and is handed to each tool dispatch, never to the model. onMaxSteps gains conclude, with conclusionPrompt: at maxSteps the agent makes one more model call that declares the tools, may not use one, and ends with the prompt; a tool call it returns is neither run nor emitted. conclusionPrompt without onMaxSteps: conclude is refused by telo check and at creation (AI_CONCLUSION_PROMPT_UNUSED). Ai.Agent's output and the terminal finish part of Ai.AgentStreamPart gain limit (max-steps), set whenever the step budget ended the run, whether by return or by conclude. maxSteps may be a CEL expression. The call input of Ai.Model and Ai.ModelStream gains toolChoice (auto or none), legal only beside tools. Ai.ToolProvider implementations receive the caller context as a fourth argument of callTool and callToolWithOutput. Breaking: telo check and load-time analysis now check the arguments of every call to an ai kind, so a call that passed check and failed at dispatch with ERR_INPUT_INVALID is now refused with CONTRACT_INPUTS_MISMATCH before the application starts. The module now requires telo >=0.107.0, the first runtime that derives the context contract.

## 0.24.0 - 2026-09-29
### Added
* Ai.Agent and Ai.AgentStream accept maxToolResultBytes, bounding the UTF-8 bytes of text every tool result (static or MCP, successful or failed) feeds the model; a cut result keeps its longest whole-character prefix and ends with a truncation marker, media parts are never counted or cut, and the tool-result output stays whole. Unset, results are unbounded as before.

## 0.23.0 - 2026-09-28
### Added
* Ai.AgentStreamPart.toolResult gains an optional output: the tool's own result before its result: mapping, as plain JSON (for an MCP tool, its structured content when present, otherwise its content parts), present whenever error is not true and never sent to the model. Agent runs open trace spans: invoke_agent <name> over the run (ai.agent.steps, summed gen_ai.usage.input_tokens / output_tokens), chat <model> per model call until it finishes (gen_ai.operation.name, gen_ai.request.model, token usage, gen_ai.response.finish_reasons), and execute_tool <name> per tool call (gen_ai.tool.name, gen_ai.tool.call.id, error.type on failure); never message content. Ai.Tools now dispatches each tool through the kernel's traced dispatch, so the tool resource's own span and <name>.Invoked events exist, nested under execute_tool. Requires telo >=0.104.0: the controllers use the runtime's span error-type rule, which older kernels do not provide. Breaking: a step is now one model call everywhere. Ai.Agent's steps gains an entry for the final answering call (empty toolCalls and toolResults), so steps has one entry per model call, and ai.agent.steps on the Agent run finished and Agent stream finished records counts model calls (it previously counted tool-calling turns).

## 0.21.0 - 2026-09-26
### Added
* Ai.AgentStream's output is declared as a stream of the exported Ai.AgentStreamPart shape, and changes shape: each model call now ends with a step-finish part carrying that call's usage and finish reason (the terminal finish carries their sum), provider-state parts are forwarded instead of withheld, and a new providerState input reaches the first model call. A tool call keeps one id for the whole run — the tool-call part, the replayed assistant message and the tool result carry the same one, and a model that gives none gets a generated call_<uuid> instead of the old call_<step>_<index>. Tool providers' callTool receives the agent invocation's context and Ai.Tools passes it into the tool's invocation, so cancelling a run stops the running tool; a cancellation or a durable suspension from a tool now ends both agent kinds even under onToolError feedback, where it used to become an error result. A model stream ending without a finish part is refused with ERR_CONTRACT_VIOLATION.

## 0.20.1 - 2026-09-17
### Fixed
* A CEL value JSON has no form for is written in its plain encoding where it leaves for a reader outside Telo - an SSE data payload, an NDJSON line, an MCP tool call's arguments and a structured tool result fed back to a model - a timestamp as RFC 3339 text in UTC, a duration as seconds such as 5400s, bytes as base64url, a uint as its digits, where a duration used to be written as an empty object.

## 0.18.0 - 2026-08-29
### Added
* A content vocabulary, so modality lives in the parts rather than in kind names: `Ai.ContentPart` covers text, image, audio, video and file plus the output-only tool-call, reasoning, citation and refusal, each media part carrying bytes or a URI with a media type. A model returning a picture is an image part in an ordinary completion, not a different kind of model. `Ai.StreamPart`, `Ai.Message`, `Ai.ToolCall`, `Ai.TokenUsage` and `Ai.Usage` are declared once and referenced, replacing a message shape that was restated verbatim in four consumers' inputTypes. `providerState` is opaque state replayed verbatim on the next request, which is what lets reasoning survive a tool loop.
* `Ai.Buffered` presents a streaming model as a buffered one, so a provider that only streams is usable by `Ai.Text` and `Ai.Agent` — most of the calls anyone makes. Written as a manifest rather than a controller, which is the point of declaring the contract at all: the fold is a `Run.Sequence` that drives the stream, collects the parts and folds them into one answer with its usage and finish reason. The whole input is passed through rather than enumerated, so the adapter cannot silently drop a field the abstract gains later. Not for a provider whose endpoint offers a buffered call — collecting a stream to hand back one answer pays a stream's latency for a buffer's result.
* `Ai.Model` and `Ai.ModelStream` are DECLARED contracts. `Ai.Model` was a `Telo.Provider` with no schema and no types, whose `invoke` and `stream` were duck-typed JavaScript methods checked at the call site with a `typeof` — so a provider could only be TypeScript: nothing was statically checked, no non-Node kernel could host one, and every new endpoint shape was controller work. Both are now `Telo.Invocable` with one bound entry point, declaring messages, options, tools, providerState and responseFormat in, and content parts, text, usage and a finish reason out. Cancellation rides the InvokeContext rather than a `signal` smuggled through the input, which is not declarable data. Two abstracts rather than one: a live output is exempt from validation, so a single streaming contract would take the check away from the buffered path too — the one most calls use — and it makes "this endpoint does not stream" expressible instead of faked as a one-element stream.
### Fixed
* A stream fails by REJECTING, never by yielding. `finish` is the only terminal part; a mid-stream failure rejects the iteration with a structured error. An error part has to be remembered by every drainer, and one that forgets truncates silently. A thrown error also reaches machinery a data part cannot — `catches:`, a throws union, a `try:` step — so a tool error under `onToolError: throw` and `ERR_AGENT_MAX_STEPS` are handleable from a manifest for the first time. Parts already yielded still reach the consumer, and both shipped encoders frame the rejection, so a streaming client still sees one terminal frame.
* The four operations declare their throw unions, so `ERR_AGENT_MAX_STEPS` and a tool error under `onToolError: throw` are nameable in a route's `catches:` — not only in a `try:`/`catch:` step. With no declared union the analyzer read one as {∅} and rejected any route that named a code, which made the advertised catchability half-true. A consequence worth knowing: a route mounting one of these handlers must now cover its codes or end with a catch-all entry. `finishReason` is also declared once instead of restated five times with four different value sets — `Ai.Text` admitted `error`, which no model produces, and omitted `tool-calls`, which one does, so a tool-calling finish through it failed output validation.

## 0.17.0 - 2026-08-23
### Added
* Drops the retired `teardown()` from the surface: ai's model, image and embedding handle interfaces no longer declare it, and the run and vector-store-pgvector controllers no longer implement an empty one. Cleanup is what a controller returns from `init()` / `run()`. Nothing called these, so no behaviour changes; a third-party handle implementing `teardown()` simply has a method nobody invokes.

## 0.16.2 - 2026-08-16
### Fixed
* Controllers ship as one bundle per module, selected by PURL fragment, and a module-owned library is resolved at load through the import graph instead of being copied into each dependent's bundle. A shared source file compiled into two bundles was two module scopes, so state a module kept beside its instances silently became two of them.

## 0.16.0 - 2026-08-11
### Added
* Every completion kind — Ai.Text, Ai.TextStream, Ai.Agent and Ai.AgentStream — logs token usage and finish reason at info. Usage is the metered quantity, what a run costs, and it was reported nowhere by default. Both agents report the aggregate across every turn plus a step count, and an agent that stops at maxSteps with onMaxSteps 'return' warns, since the truncated answer is handed back as an ordinary result. Prompts and completions are never logged.
### Fixed
* Ai.Tools entry result: accepts a content part or list of parts, not just a string. The runtime has always fed multimodal tool results back to the model (an image part is what makes a look-then-redraw loop possible), but the field was declared type: string, so a mapping written in !cel form was rejected at telo check while the identical inline form passed. The schema now matches what the controller accepts.## 0.15.0 - 2026-08-09
### Added
* Ai.ImageModel and Ai.Image: turn a prompt into picture bytes, or rework pictures you supply, through any image provider. The provider contract is declared in the manifest and its method is invoke, so the kernel contract-checks both directions at dispatch and a provider in any language has a shape to implement — Ai.Image validates nothing by hand. Reference-image work names an intent whose accepted values come from the model's own $defs/Intent, so a mode a backend cannot serve fails telo check instead of throwing. Refusals come back as a result (finishReason: content-filter with a short or empty list), not an error. Ai.Text and Ai.Agent gain optional unit/total fields on usage, filled from totalTokens, so one consumer can total spend across text and image calls; the token triple is unchanged and providers need no update.## 0.14.0 - 2026-08-08
### Added
* Every `x-telo-ref` slot now declares what this module does with the target: `use: dependency` (held and read), `call` (control transfers during the invocation and returns), `detached`, `trigger.inbound`, `trigger.consumer`, or `schema` for a slot that only names a shape. Slots that accepted `Telo.Invocable | Telo.Runnable` through an `anyOf` now say `Telo.Executable`, the new built-in parent of both. Wiring manifests are unchanged — this is schema metadata, and it is what lets `telo check` answer whether control reaches a referenced resource, and when.## 0.13.0 - 2026-08-01
### Added
* The controller now ships inside the module artifact as a bundle (pkg:telo/local/js) instead of being fetched from npm at load. Importing this module needs no npm registry at run time, and its version is a single number again: metadata.version. The kernel builds the controller from source while the module is a working copy, so a checkout needs no build step.## 0.12.0 - 2026-07-31
### Added
* Data shapes are declared with the kernel built-in `Telo.JsonSchema` instead of `Type.JsonSchema`, so the module no longer imports `std/type` to describe its own contracts. Identical behaviour; `Type.JsonSchema` still resolves for anyone who prefers it, though the `type` module is now deprecated.## 0.11.0 - 2026-07-27
### Added
* Reference slots name their target as an alias-qualified kind (`<Alias>.<Kind>`, `Self.<Kind>`, `Telo.<Kind>`) instead of the `<namespace>/<module>#<Kind>` identity string, so a constraint resolves through this module's own `imports:` map and stays pinned to the version it imports. `metadata.namespace` is dropped — a module's location is the ref it is published under, never anything it declares about itself.## 0.10.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history. Kinds that carried no description at all now have one. The README is corrected alongside: reference and CEL syntax the analyzer no longer accepts, unpinned version tags, and examples that named fields or kinds that do not exist.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.10.0 - 2026-07-19
### Added
* Declare repository and license in module metadata, published as org.opencontainers.image.* annotations on OCI.
### Fixed
* Update controller @telorun/ai to 0.7.1.## 0.9.0 - 2026-07-12
### Added
* Describe exported resource kinds via metadata.description for semantic discovery.## 0.8.0 - 2026-07-02
### Added
* Update controller @telorun/ai to 0.7.0.## 0.7.0 - 2026-06-13
### Added
* Update controller @telorun/ai to 0.6.0.## 0.6.0 - 2026-06-07
### Added
* Schema `examples:` on its kinds so the MCP `get_module_manifest` tool gives authors a copyable template per kind.
* Schema examples reference resources with the unified `!ref` form.## 0.5.0 - 2026-06-05
### Added
* Update controller @telorun/ai to 0.5.0.## 0.4.1 - 2026-06-04
### Fixed
* Ai.Model is now a Telo.Provider (a configured LLM client referenced by the operations) instead of a Telo.Invocable. The completion contract (inputType/outputType) now lives on the Ai.Text and Ai.TextStream operations. Referenced models render as ambient dependencies in the visual editor rather than standalone graph nodes.## 0.4.0
