# Changelog

## 0.10.0 - 2027-01-02
### Added
* The conversation contract reports what a subagent does while it works and afterwards, and a strict client must accept the new events.
  - Breaking: new events `subagent-start` and `subagent-event` (a `Conversation.ReplyEvent` of one run); a client that refuses unknown events must accept them.
  - `Conversation.SubagentRun`, `subagentRun` on a tool call of an entry, and `GET /conversations/<id>/subagent-runs/<run id>/entries` for a run's steps.
  - A stored failed call has `isError`, and the results of text calls are an entry of role `assistant`.

## 0.9.0 - 2026-12-31
### Added
* A conversation can declare `messageContextType`, the type of the `messageContext` a `TurnRequest` carries beside the message.
### Fixed
* Field descriptions holding a comma are no longer cut off at it, so editor hover and completion show the whole sentence.

## 0.8.0 - 2026-12-29
### Added
* The contract reports background tasks: Conversation.Task, the task event, the task-notification part, a cancel route and ERR_CONVERSATION_TASK_NOT_FOUND; ignore unknown part types.

## 0.7.0 - 2026-12-21
### Added
* Its kinds state their role with `extends:` instead of `capability:`.

## 0.3.0 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.2.0 - 2026-11-06
### Added
* An attachment belongs to one conversation: POST /attachments answers { id, mediaType, size } and the upload is pending, with no address, until the first admitted turn naming it binds it to that turn's conversation; a turn naming one that is unknown, expired, deleted or another conversation's is refused at /body/attachments/<i>, and TurnRequest.attachments holds each id once. A bound file is read at GET /conversations/<id>/attachments/<attachment id> and nowhere else, its url the relative reference conversations/<id>/attachments/<attachment id>; any other read is a 404 ERR_CONVERSATION_ATTACHMENT_NOT_FOUND. The Attachment shape loses url.
* New module: the conversation contract every chat server and client speaks — the Conversation.Spec, Conversation.Event and Conversation.Entry shapes, the route body shapes, and the Conversation.Conversation abstract a chat endpoint extends. A conversation is a forest (a turn's parent may be null for a new root), every entry carries its turn, its place among its siblings and its tool calls' approvals, entries page newest first and are read through a chosen entry, and a conversation summary says whether its latest turn is still running so a client can reopen it. The spec lists only the operations branch and cancel; Conversation.conversations is the DataModel.Collection over ConversationSummary (filters title contains and archived eq, sort updatedAt) that GET /conversations speaks, so a page lists conversations with a Ui.Listing over a Ui.CollectionSource.
