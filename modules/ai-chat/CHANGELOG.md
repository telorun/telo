# Changelog

## 0.19.0 - 2027-01-02
### Added
* `Chat.Conversation` shows and keeps what subagents do and can pass its agent facts through `inputs`.
  - Breaking: an existing chat with subagents now sends and stores their steps; set `showSubagentWork: false` to keep them from the browser.
  - Breaking: the live `tool-result` event's `result` is now the text the model read, not the tool's own output, so a client reading its fields gets text.
  - Breaking: a client that refuses unknown events must accept `subagent-start` and `subagent-event`.
  - `inputs: { context: ... }` gives the agent caller facts, and `Chat.SubagentEntries` reads a run's steps.
  - Failed calls read as failed after the turn, text-call results are no longer stored as the person's words, and a text call can be approved.

## 0.18.0 - 2026-12-31
### Added
* Breaking: this version needs the telo release it ships with, because the modules it imports do; upgrade telo before upgrading this module.
* `Chat.Api` serves each caller only their own conversations, and a message can carry a `messageContext` the model reads and no viewer sees.

  - Breaking: existing conversations are unowned, so only callers without a principal see them
  - Breaking: the eight operations that name or list conversations require `owner`; write `{ issuer, subject }`, or `null` for none
  - `messageContext` is typed by the conversation's `messageContextType`; over HTTP a value it refuses, or one sent where no type is declared, is a 400 at `/body/messageContext`
  - `Chat.DecodeTurnRequest` reads a client's turn request in a transport of your own, timestamps and durations of its context included
  - A reused `idempotency-key` with another `messageContext` is `ERR_IDEMPOTENCY_KEY_CONFLICT`, and each owner's keys are their own
### Fixed
* Field descriptions holding a comma are no longer cut off at it, so editor hover and completion show the whole sentence.

## 0.17.0 - 2026-12-29
### Added
* A chat holds its agent's background tasks after a turn ends: told to the model, answered in a turn of the server's own, stopped by `Chat.CancelTask` or its route, bounded by `tasks`.
### Fixed
* Deciding an approval after a reply also called a tool needing none now keeps that tool's result: it is not run again and a request naming no `parent` is no longer refused.
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.14.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.12.0 - 2026-12-13
### Added
* The module re-exports the conversation contract's shapes (`Spec`, `TurnStarted`, `ConversationSummary`, `ConversationPage`, `EntryPage`, `Attachment`), so typing against them needs no import of `conversation`.
### Fixed
* The cancellation sources a controller makes for its own work (a run of tool calls or content resolutions, a draft session, a journal reader or sink, the turn runner's shutdown) run on the kernel's clock, `ctx.clock`, the clock `ctx.now()` reads, instead of the host's real time.

## 0.11.0 - 2026-12-07
### Added
* Requires the telo release in which a port declares its application `protocol`, `transport` and `exposure` and may be supplied `0`, since the HTTP server it imports needs it.

## 0.10.0 - 2026-11-29
### Added
* Requires the telo release that resolves the viewer's time zone, which the HTTP server it builds on now needs.
### Fixed
* Reads the current instant from the kernel clock, so its expiries, leeways, wake times and stored timestamps follow TELO_HOST_CLOCK_START like the rest of the application.

## 0.9.0 - 2026-11-27
### Added
* Requires the telo release that checks an HTTP route's request and response schemas before the app runs, as the http-server module it is built with does: an older telo no longer selects this version.

## 0.5.0 - 2026-11-12
### Fixed
* Each turn now runs under a context minted through the runtime and closed when the turn ends, so an agent whose streamed output comes from a with:-scoped resource keeps that resource alive for the whole turn.

## 0.3.0 - 2026-11-09
### Added
* Chat.Conversation takes an optional titles: { model }, an Ai.Model that names untitled conversations: as a turn ends on a conversation with no title, the model writes a three-to-six-word title from the user's message and the reply, before the turn's final event, so a client reading the conversation at the turn's end sees it. A title already set, a rename included, is kept, and a failed title call is logged without failing the turn.
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.2.0 - 2026-11-06
### Added
* An uploaded file belongs to the conversation that first sends it. POST /attachments answers { id, mediaType, size } with no address; the first admitted turn naming the upload binds it to its conversation in the admission's own write, a turn naming one that is unknown, expired, deleted or held by another conversation is refused at /body/attachments/<i>, and one naming an id twice is refused at /body/attachments. A file is read only at GET /conversations/{conversationId}/attachments/{attachmentId}, and an attachment's url in entries and journaled events is the relative reference conversations/<id>/attachments/<attachment id>; reading it under another conversation, pending, deleted or by an unknown id is one 404 ERR_CONVERSATION_ATTACHMENT_NOT_FOUND, and the flat GET /attachments/{id} is gone. Deleting a conversation makes its files unreadable at once and touches no other conversation's. Uploads no message sent within Chat.Conversation attachments.pendingRetention (24h when omitted; zero or less refused as AI_CHAT_PENDING_RETENTION_NOT_POSITIVE) and deleted conversations' files are removed by AiChat.AttachmentExpiry, which the application schedules. A file's name is kept in its record, not as a second blob.
* Chat.Api's events and upload routes are built from public kinds (Stream.Map, Stream.Recover, Sse.Encoder, Multipart.ReadPart), so its whole body names only kinds an importer can name and can be copied into an application's own library. Frames are byte for byte as before, except that a failure carrying no code ends the stream with code INTERNAL_ERROR, and an upload with no file part is a 400 ERR_MULTIPART_PART_MISSING with its issue still at /body/file. A part sent as application/octet-stream reaches the detector as sent. StartTurn, ListConversations, ReadConversation, ConversationEntries, UpdateConversation, DeleteConversation, PutAttachment and GetAttachment declare the store codes they pass through.
* Media a model or tool produces is registered bound to its turn's conversation before its bytes are stored, so the conversations/<id>/attachments/<attachment id> address a content event carries reads while the turn is still running, whether or not a later message is stored, and no expiry pass removes it however long the turn runs; a superseded turn's media is refused at registration.
* New module: a chat server over a streaming AI agent. AiChat.Conversation publishes what the endpoint offers (the media the model accepts with the tighter size bound, and the operations branch and cancel); transport-neutral invocables start a turn, stream its journaled events from any position on any replica, cancel it from anywhere, list, read, rename, archive and delete conversations, and store and read attachments; AiChat.Api mounts them on an HTTP server as the conversation contract, with Server-Sent Events that resume from Last-Event-ID, streamed multipart uploads checked against the accepted media, and problem documents. GET /conversations speaks the collection contract against Conversation.conversations: title.contains, archived, sort by updatedAt or -updatedAt, limit 1 to 100 and cursor, anything else refused as ERR_INPUT_INVALID with its issue under /query; reading, renaming, archiving and deleting a conversation are served whatever the spec lists. A turn whose writer died or was shut down closes with an error and a failed ending, a retried send under one idempotency key starts one turn, and a client may send again as soon as it has read a turn's end. The journal's retention applies only while the application runs RecordStream.JournalExpiry on a schedule.
