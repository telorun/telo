# Changelog

## 0.33.0 - 2027-01-02
### Added
* A broken tool call no longer fails the answer, and the Responses kinds replay the reasoning of every turn of a tool loop.
  - Breaking: a call whose arguments cannot be read carries `argumentsError` in place of `arguments` and is no longer raised as `ERR_MODEL_TOOL_ARGUMENTS_INVALID`; check it before reading `arguments`.
  - On the Responses kinds `providerState` holds every turn that reasoned, in order and with its `phase`, not only the newest.
  - On the Responses kinds a reply cut off while holding calls now has `finishReason` `length` or `content-filter`, not `tool-calls`.
  - Breaking: this version needs the telo release it ships with; upgrade telo before upgrading the module.

## 0.31.0 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.30.0 - 2026-12-26
### Added
* `ERR_MODEL_UNREACHABLE` also reports a lost connection (`ERR_NETWORK_CONNECTION_LOST`), and model calls state `idempotent: true`, so they stay retryable after any failure.

## 0.28.0 - 2026-12-21
### Added
* `ImageModel` is a `Telo.Operation`, as its `Ai.ImageModel` contract now is.

  - Breaking: `ImageModel` is no longer a provider, so a slot naming `Telo.Provider` refuses it.

  - Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.
* Openai models take an Http.Proxy and Http.Tls through their http-client.

## 0.26.0 - 2026-12-13
### Added
* Re-export the ai module's operations and shapes (Text, TextStream, Agent, AgentStream, Image, Buffered, Tools, StructuredOutput, Message, ContentPart, AcceptedContent and more) under this module's alias, so an application calling an OpenAI model imports this module alone. The provider's own ceiling shape is renamed OpenAIAcceptedContent, so that AcceptedContent under this alias is ai's shape; a manifest naming OpenAI.AcceptedContent for the provider ceiling now writes OpenAI.OpenAIAcceptedContent.

## 0.25.0 - 2026-12-07
### Added
* A request failing with ERR_NETWORK_TIMEOUT is ERR_MODEL_TIMEOUT and one failing with ERR_NETWORK_UNREACHABLE is ERR_MODEL_UNREACHABLE, following Http.Request's network failure codes, which replace the bare TIMEOUT, CONNECTION_REFUSED, DNS_RESOLUTION_FAILED and SSL_ERROR. A client's reading carries maxRedirects instead of followRedirects.
* Chat and responses models build their `response_format` / `text.format` from the typed `responseFormat` (`name?`, `description?`, `schema`), each in its own API form; `strict` is sent only for a schema its strict mode accepts. A `responseFormat` written in the former open form (`{ type: json_schema, … }`, `{ type: json_object }`) is no longer accepted.

## 0.21.0 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.20.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.20.0 - 2026-11-06
### Added
* The chat completions and responses model kinds declare `accepts`, narrowed to the images and files those APIs can carry, and refuse a part outside it (wrong type, media type not listed, bytes over `maxBytes`, tool-result media included) with `ERR_MODEL_CONTENT_UNSUPPORTED` before anything is sent; each publishes it as `resources.<name>.accepts`. Breaking for an application that sends images or files without declaring `accepts`: a model with none takes text only.

## 0.18.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.15.0 - 2026-10-23
### Fixed
* A buffered model call whose tool call arrives with no id now gets a minted one, as the streaming kinds already did, so the tool result answering it carries an id the next request accepts.
* `OpenAI.ChatModel`, `OpenAI.ResponsesModel` and their stream kinds refuse a `tool` message with no `toolCallId`, or an empty one, before anything is sent — by the `Ai.Model` contract (`ERR_INPUT_INVALID`) when dispatched, and as `ERR_MODEL_REQUEST_REJECTED` naming its index in `messages` for a caller that bypasses it — instead of sending an empty call id the endpoint rejects with a 400 naming no message.

## 0.14.0 - 2026-10-23
### Added
* OpenAI.Client: an Http.Client preset with OpenAI's endpoint as the default baseUrl, a ten-minute timeout and an optional credential (left out for a self-hosted server asking no key), so a long answer is no longer cut off by the HTTP client's 10-second default.

## 0.13.0 - 2026-10-10
### Added
* One failure list for every language model, and prompt-cache breakpoints. `Ai.Model` and `Ai.ModelStream` now declare the thirteen codes a model may raise — `ERR_MODEL_ACCESS_DENIED`, `ERR_MODEL_RATE_LIMITED`, `ERR_MODEL_QUOTA_EXCEEDED`, `ERR_MODEL_UNAVAILABLE`, `ERR_MODEL_TIMEOUT`, `ERR_MODEL_UNREACHABLE`, `ERR_MODEL_CONTEXT_TOO_LONG`, `ERR_MODEL_CONTENT_REFUSED`, `ERR_MODEL_REQUEST_REJECTED`, `ERR_MODEL_CONTENT_UNSUPPORTED`, `ERR_MODEL_TOOL_ARGUMENTS_INVALID`, `ERR_MODEL_RESPONSE_INVALID` and `ERR_INVALID_REFERENCE` — with typed `error.data` (`status`, `retryAfterSeconds`, `partType`, `scheme`, `mediaType`, `tool`), and the four OpenAI language kinds raise only those: every HTTP status, the endpoint's own error object wherever it appears, a transport failure, a malformed or cut-short answer and a failed or truncated stream each arrive under the code that says whether another try is worthwhile, with `retryAfterSeconds` read from `Retry-After`. Nothing else leaves one of those kinds: an error raised while the request is built is `ERR_MODEL_REQUEST_REJECTED`, one raised while a success response is read is `ERR_MODEL_RESPONSE_INVALID`, each keeping the original as its `cause`, and a member of a 2xx body or of a stream frame that has the wrong shape — a `tool_calls` that is not a list of objects, a tool call with no `function`, an `output` holding something that is not an object — is `ERR_MODEL_RESPONSE_INVALID` naming the member; a text, id, name, count or finish reason of the wrong type is read as absent, and tool arguments that are not JSON text are `ERR_MODEL_TOOL_ARGUMENTS_INVALID`. `@telorun/ai` exports a constructor per code, `modelFailureFromStatus`, `retryAfterSeconds`, `MODEL_FAILURE_CODES` and `modelFailureFromError` for provider authors — the last is the boundary every error of a call passes through: it returns a cancellation, a durable suspension, a contract error of the dispatch and a failure already among the thirteen as they are, and asks the provider what anything else is. A content part a caller sends may carry `cacheBreakpoint`, `system` on `Ai.Text`, `Ai.TextStream`, `Ai.Agent` and `Ai.AgentStream` is a string or a non-empty list of text parts, and usage gains `cacheWritePromptTokens`; OpenAI caches on its own, so the marker is dropped there. BREAKING: `ERR_OPENAI_REQUEST_FAILED`, `ERR_OPENAI_INVALID_TOOL_ARGUMENTS` and the unprefixed `ERR_CONTENT_UNSUPPORTED` are no longer raised — a `catches:` entry naming one is `UNDECLARED_THROW_CODE`, and the new codes are `UNCOVERED_THROW_CODE` unless a catch-all follows; a failed run or mid-stream error that names nothing known is `ERR_MODEL_UNAVAILABLE`. A kind extending `Ai.Model` or `Ai.ModelStream` must restate the list and is refused at load when it declares a code outside it. A chat stream that ends with neither a finish reason nor `[DONE]`, an error frame inside one, and a 2xx body that is not the answer now fail instead of returning an empty or clean-looking completion; one reaching `[DONE]` with no finish reason finishes `other`. The OpenAI kinds ask their request for the body as text and decode it themselves, so a `success:` / `retryOn:` rule on a request handed to one sees `body` undecoded. `error.data` of a refused content part gains `mediaType`.

## 0.12.0 - 2026-10-10
### Added
* Both stream kinds report a tool call's arguments as they are written, as `tool-call-delta` parts under the id the whole `tool-call` then carries; a fragment is held until the call's id and name are known. A streamed tool call the endpoint gives no id now gets a unique generated `call_<uuid>` instead of the positional `call_<index>`, which repeated across the model calls of one run.
* The chat and responses kinds carry images and documents by bytes or by URL, and report cached and reasoning tokens. An image goes by bytes or by an http(s) uri passed through as written; a file goes by bytes with its name as the filename, and on the responses kinds also by an http(s) uri. A file sent by bytes needs name: one without is refused on all four kinds. A well-formed part the API cannot carry — audio, video, a file by uri on the chat kinds, a file by bytes with no name, any other uri scheme, a model-produced part sent as input — is refused before any request as ERR_CONTENT_UNSUPPORTED, declared on all four kinds with data { partType, scheme? }; the streaming kinds raise it from the call rather than the iteration. Media in a tool result rides the tool result itself on the responses kinds — the output is an array in the tool's own part order, with no placeholder and no user message after it — and the following user message on the chat kinds, as an image did. usage carries cachedPromptTokens and reasoningTokens when the endpoint reports them. Breaking: ERR_INVALID_INPUT is no longer declared or raised by the four model kinds — a part that cannot be sent is ERR_CONTENT_UNSUPPORTED, and a malformed one is the contract's ERR_INPUT_INVALID; on the responses kinds a tool result's media no longer arrives in a separate user message.
### Fixed
* A run that ended in plain text no longer has its reasoning replayed as the last item of the next request, where the model continued from it and answered the previous turn again (an agent repeating the question it had just been answered). The reasoning items are now placed immediately before the newest assistant message's output, text included, and dropped when there is no assistant output to precede.

## 0.11.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.10.0 - 2026-10-03
### Added
* ChatModel, ChatModelStream, ResponsesModel and ResponsesModelStream send the model contract's toolChoice as tool_choice, beside the tools they still declare: none tells the model to answer without calling a tool, which is what an agent's concluding call asks for. It is written after the merged options, so the call's own choice is what is sent.

## 0.3.0 - 2026-08-30
### Added
* The completions kinds are renamed: `OpenAI.Model` → `OpenAI.ChatModel` and `OpenAI.ModelStream` → `OpenAI.ChatModelStream`. Two pairs now play the same role over different APIs, and `Model` beside `ResponsesModel` read as though one were the model and the other a variant of it; the API qualifies both names symmetrically instead. The old names are kept for ONE release as deprecated aliases, so a manifest that moves its pin without editing `kind:` still loads and still works — each extends the renamed kind with no `base:` and no `controllers:`, inheriting the controller verbatim, and carries `metadata.deprecated` naming the replacement. Deleting them outright would have produced `UNDEFINED_KIND` naming nothing, since the edit distance from `Model` to `ChatModel` is too large for the suggestion to fire. Nothing else about the kinds changes: same fields, same behaviour, same controller. Renaming now rather than later is deliberate — it rides the release that first ships the responses pair, so a consumer takes one break instead of two.
* `OpenAI.ResponsesModel` and `OpenAI.ResponsesModelStream` — OpenAI's `/v1/responses` API, buffered and streaming, carrying a `reasoning` block (`effort`, `summary`). `/chat/completions` refuses a non-`none` reasoning effort alongside function tools, so an agent — which is nothing but tools — could only run with reasoning off; these kinds are how a reasoning model drives a tool loop. The encrypted reasoning comes back as the contract's `providerState`, is replayed on the next turn spliced ahead of the calls it reasoned about, and is tagged with the model and dialect that produced it, so a transcript moved elsewhere is dropped rather than sent on. Separate kinds rather than a dialect flag on the existing pair: the two APIs share a vendor and little else — `input` items against `messages`, `instructions` against a system role, flat tools against nested ones, an `output` array against `choices`, named `response.*` events against `[DONE]`-terminated chunks — so under one kind `reasoning` would be a field that is sometimes a hard 400. The completions pair stays the portable one: almost no OpenAI-compatible endpoint serves `/v1/responses`. Covered offline by a whole-request assertion and a recorded stream transcript, and live against the real endpoint on both paths. A failed run raises rather than reporting a finish reason, on both halves, and a stream whose bytes stop with no terminal event is reported as interrupted rather than as a clean stop with zero usage.
### Fixed
* `responseFormat` — a declared `Ai.Model` contract input — was accepted and silently dropped by every chat kind, so a caller asking for a JSON schema got an unconstrained answer with no diagnostic. It is now translated per dialect: the chat kinds send `response_format`, the responses kinds send `text.format`, which is where that API moved it and which refuses the chat spelling outright. Two reachable failures also join the kinds' declared `throws:` unions, so a `catches:` can name them and a route mounting a handler is required to cover them — `ERR_INVALID_REFERENCE` when `request` did not resolve to a live `Http.Request`, and the new `ERR_OPENAI_INVALID_TOOL_ARGUMENTS` where a model's tool arguments are not a JSON object, which previously escaped as an uncoded error no manifest could catch.

## 0.2.0 - 2026-08-30
### Added
* Auth is a credential on an `Http.Client`, not an `apiKey` field. `OpenAI.Model`, `OpenAI.ModelStream`, `OpenAI.ImageModel` and `OpenAI.EmbeddingModel` now reference an `Http.Request` and carry no key of their own, so an account — base URL, credential, timeout, retry — is declared once for every OpenAI kind in an app, and the 401 re-acquire-and-retry that `http-client` owns is inherited rather than re-implemented per provider. A refused request reports the endpoint's own message, since the request controller reads a failed status's body. Image edit, inpaint and variation send their multipart form as bytes under the boundary-bearing content type, so that path is replayable and covered by a hermetic test.
### Fixed
* `model` and `options` are CEL slots again. A `Telo.Provider`'s fields are implicitly `x-telo-eval: compile`; these kinds became `Telo.Invocable` when the model contract was declared, so the two fields that relied on that implicit rule silently stopped being evaluated — `model: !cel "variables.model"` was read as a literal. `apiKey` and `baseUrl` were annotated explicitly and were never affected. Any manifest computing its model id or options from a variable needs this.

## 0.1.0 - 2026-08-29
### Added
* Initial release. Every OpenAI surface under one import: `OpenAI.Model` and `OpenAI.ModelStream` (chat, buffered and streaming), `OpenAI.ImageModel` and `OpenAI.EmbeddingModel`. Supersedes `ai-openai` and `embedding-openai`, which publish deprecated and name this module as their replacement — one module per SYSTEM rather than per endpoint, so moderation, audio, batch and files arrive here as further kinds rather than as a module apiece. Kinds are named by ROLE, as every other backend names them (`Postgres.Connection`, `CacheRedis.Store`): the alias already says which vendor this is, so `OpenAI.OpenaiModel` stuttered it.
