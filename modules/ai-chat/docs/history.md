# Conversations and attachments

**Without `authentication:` on the mount every caller shares one set of conversations.** Each operation below serves the conversations of the `owner` it is given.

> Examples assume this module is imported as `Chat` (the module is named `AiChat`, and the alias must differ from that for now).

## Whose conversations

A conversation belongs to an owner, `{ issuer, subject }` (`AiConversation.Owner`), or to none. `StartTurn`, `CancelTask`, `ListConversations`, `ReadConversation`, `ConversationEntries`, `SubagentEntries`, `UpdateConversation`, `DeleteConversation` and `GetAttachment` require `owner` — an owner, or `null` for the conversations without one — and judge it once, on the conversation's header. Someone else's answers the not-found code each has for an absent one. Work with no caller takes none: a turn's own writes, background tasks, the turns the server starts, titles and expiry.

An application that serves everyone's, such as a support team behind its own staff check, lists them through the store with `AiConversation.List` (`owner: all`), where each header names its owner, and hands that owner to these operations. `ListConversations` takes no `all`. `AiConversation.Transfer` moves one owner's conversations to another, as when a visitor signs in: their files go with them, a reply being written goes on, and a repeat moves nothing.

## Reading and changing conversations

| Kind | Input | Output | Codes |
| --- | --- | --- | --- |
| `ListConversations` | `owner`, `titleContains?`, `archived?` (absent lists both), `sort?` (`updatedAt` or `-updatedAt`, the default), `limit?` (1–100, 25), `cursor?` | `ConversationPage` | `ERR_CONVERSATION_CURSOR_INVALID` (store) |
| `ReadConversation` | `id`, `owner` | `ConversationSummary` with `tasks` | `ERR_CONVERSATION_NOT_FOUND` |
| `ConversationEntries` | `id`, `owner`, `through?`, `limit?`, `cursor?` | `EntryPage` | `ERR_CONVERSATION_NOT_FOUND`, `ERR_CONVERSATION_ENTRY_NOT_FOUND` (store) |
| `SubagentEntries` | `conversation`, `id` (the run's), `owner`, `limit?` (1–500, 50), `cursor?` | `EntryPage` | `ERR_CONVERSATION_SUBAGENT_RUN_NOT_FOUND`, `ERR_CONVERSATION_CURSOR_INVALID` (store) |
| `UpdateConversation` | `id`, `owner`, `title?` / `archived?` | `ConversationSummary` | `ERR_CONVERSATION_NOT_FOUND`, `ERR_CONVERSATION_CONFLICT` |
| `DeleteConversation` | `id`, `owner` | `{}` | `ERR_CONVERSATION_NOT_FOUND` |

- A summary's `running` is judged by the journal: true only while a read of the
  latest turn's key, after its stale-writer rule, finds it open.
- `ReadConversation` answers `tasks` beside the summary: the
  [background tasks](turns.md#background-tasks) that run, or ended and may still start
  a turn. Reading settles a task whose replica died and lists it no more.
- An entry maps from the stored row: `id`, `parent`, `turn`, `siblings` as stored;
  `role`, `parts` and `toolCalls` from the message, each tool call carrying
  `approval: { id, decision }` when it needed one. A user message's
  [context](turns.md#message-context) is no part of its entry. A tool message is an assistant
  entry with `parts: []` and `toolResults: [{ id, result, isError? }]`, `result` what the model
  was told and `isError` set where the call failed. A call the model wrote in its text is in the
  reply's `toolCalls` after its other calls, `arguments: {}` where they could not be read, and the
  message carrying such results is an assistant entry with one `toolResults` element per call.
  A call that started a subagent carries `subagentRun: { id, name, toolCallId, parentId? }`, unless
  the conversation sets `showSubagentWork: false`. A call that started a background task carries
  `task: { id, toolCallId, name, state, startedAt, endedAt }`, with `result` — media
  included — once it has ended, told or not. The message telling the model of ended
  tasks is an assistant entry holding one
  `{ type: task-notification, taskId, toolCallId, name, state }` part per task and
  nothing of their results, which their calls show. Media read as `conversations/<id>/attachments/<attachment id>`.
- `SubagentEntries` reads the steps of one run of the conversation's subagents, newest
  first, as entries. A run of another conversation or another owner, an unknown one,
  and any run where `showSubagentWork` is `false` answer the same
  `ERR_CONVERSATION_SUBAGENT_RUN_NOT_FOUND`.

  ```yaml
  - name: work
    invoke: { kind: Chat.SubagentEntries, conversation: !ref conversation }
    inputs: { conversation: !cel "inputs.conversation", id: !cel "inputs.run", owner: null, limit: 100 }
  ```

- `UpdateConversation` applies the change at the version just read, re-reading on a
  conflict at most three times; a running turn is not disturbed.
- `DeleteConversation` asks the running turn to stop (`RecordStream.JournalCancel`,
  without waiting) and each running background task, then deletes the conversation
  and its tasks. It runs under a journal key that marks the deletion, so a task a
  turn records meanwhile is settled `cancelled` and its tool never starts. The
  deletion releases every file it
  holds — uploaded or produced — in the same write. None is readable afterwards, and
  `Chat.AttachmentExpiry` removes their bytes ([where files live](conversation.md#where-files-live)).
  Another conversation's files are never touched: a file is held by one conversation.
- `ListConversations` judges each row's `running` with one journal read of its latest
  turn, one after another, so a page costs its `limit` reads; keep `limit` modest.

## Attachments

### `Chat.PutAttachment`

Input `{ content, declaredMediaType?, name? }` — `content` bytes or a stream of them.
Output `Attachment`, `{ id, mediaType, size }`. The file is pending: it has no
address until a turn sends it.

1. The content's leading bytes are read by the detector. A declared type the bytes
   contradict is refused.
2. Its media type must fall within an offered type of the conversation's spec — an
   exact type or a whole one (`image/*`).
3. It is registered pending in the store, with its `name`.
4. It is streamed into the file store under that type's `maxBytes`, so an oversized
   upload stores nothing and reads at most one chunk past the bound; its record
   expires with the other unsent uploads.

Each refusal — no attachments offered, a contradicted type, a type outside the offer,
too large — is `ERR_INPUT_INVALID` at `/content`, naming the type or the bound. The
`name` is kept in the file's record and handed to the model with it.

### `Chat.GetAttachment`

Input `{ conversation, id, owner }` (an `att_…` id); output `{ content, mediaType, size }`,
`content` the stored bytes as a stream. A file the conversation does not hold —
unknown, pending, deleted, or another conversation's, and every file of another
owner's conversation — is
`ERR_CONVERSATION_ATTACHMENT_NOT_FOUND` with `data: { attachment }`. So is a file
whose record was read but whose bytes were not there when they were read: a delete
and an expiry pass landed in between, or the file is one a turn produced whose bytes
are still being stored or failed to be.

### `Chat.AttachmentExpiry`

Input `{}`; output `{ count }`, the files the pass removed. See
[removing files](conversation.md#removing-files).

### `Chat.Capabilities`

Input `{}`; output the conversation's `Conversation.Spec`, also published as its
reading (`resources.<name>.attachments`, `.operations`).
