# Turns

**Without `authentication:` on the mount every caller shares one set of conversations.** A turn runs on the caller's own conversation: `StartTurn` and `CancelTask` take an `owner`.

> Examples assume this module is imported as `Chat` (the module is named `AiChat`, and the alias must differ from that for now).

## `Chat.DecodeTurnRequest`

`{ kind: Chat.DecodeTurnRequest, conversation }` reads a turn request as a client
sends it. Input: the conversation contract's `TurnRequest`. Output: the same
request, its `messageContext` holding the values the conversation's
`messageContextType` names: text becomes a timestamp or a duration, and a member
left out takes the type's `default:`. A context the type refuses is
`ERR_INPUT_INVALID` with its issues at `/messageContext` or beneath it, and any
context over a conversation declaring no type is `ERR_INPUT_INVALID` at
`/messageContext`. Nothing of the conversation store is read or written.

`Chat.Api` runs it before `StartTurn`. A transport of your own that takes a turn
request as JSON, such as a socket or a queue worker, does the same:

```yaml
steps:
  - name: decoded
    invoke: { kind: Chat.DecodeTurnRequest, conversation: !ref conversation }
    inputs: !cel "inputs.request"
  - name: started
    invoke: { kind: Chat.StartTurn, conversation: !ref conversation }
    inputs: !cel "merge(steps.decoded.result, {'owner': null})"
```

## `Chat.StartTurn`

Input: the conversation contract's `TurnRequest` — `{ conversation?, parent?, message,
attachments, approvals?, messageContext? }` — plus `owner` (required: `{ issuer, subject }` or `null`)
and `idempotencyKey?` (1–255 characters). Output:
`TurnStarted`, `{ conversation, turn }`, answered once the turn is admitted; the agent
runs in the background.

### Admission

One round, retried at most three times:

1. The conversation is created for `owner` (no `conversation`) or its header read.
   One of another owner is `ERR_CONVERSATION_NOT_FOUND`, before anything of it is
   told. A first
   message is held to the request rules below before the conversation is created, so
   a refusal leaves no conversation behind.
2. The header's `turn` is read from the journal (`RecordStream.JournalRead`, whose
   stale-writer rule fails a dead writer's key). An open key is
   `ERR_CONVERSATION_TURN_RUNNING`.
   The check is per conversation: turns of different conversations run at the same
   time on one instance.
3. The request is held to the stored branch (below).
4. The new turn's key (`trn_…`) is claimed under a writer token
   (`RecordStream.JournalClaim`), then admitted by `AiConversation.Admit` at the
   version read, which binds the message's attachments to the conversation in the
   same write. A version conflict removes the claimed key
   (`RecordStream.JournalRemoval`) and starts the next round under a new turn id; an
   attachment bound or released since step 3 removes it and refuses the request at
   `/attachments/<i>`, as step 3 would have.

After three conflicting rounds the call is `ERR_CONVERSATION_CONFLICT`.

### What a request may say

Each refusal is `ERR_INPUT_INVALID`, its issue pointer relative to the input:

| Request | Refused at |
| --- | --- |
| A string `parent` without `conversation` | `/parent` |
| A `parent` the conversation does not hold | `/parent` |
| `approvals` when no approval is waiting, or an approval is waiting and there are no `approvals`, or not every one is decided | `/approvals` |
| An `approvals` entry naming no undecided approval of the waiting entry | `/approvals/<i>` |
| More attachments than `maxPerMessage` | `/attachments` |
| An attachment that is unknown, expired, deleted or held by another conversation — one message for all four — or of a type no longer offered, or over its type's bound | `/attachments/<i>` |
| A `messageContext` holding a value with no JSON form, such as a stream | `/messageContext` or the member beneath it |
| A `messageContext` its `messageContextType` refuses | the input contract, at `/messageContext` or beneath it |
| An attachment named twice | the input contract |
| A non-empty `message`, attachments or `messageContext` beside `approvals`; an empty `approvals` | the input contract |

A refusal by the input contract carries its issues in `data.issues`, their pointers
relative to the input too. An unknown `conversation` is
`ERR_CONVERSATION_NOT_FOUND`.

`parent` absent follows the conversation's latest-appended entry; `null` starts a new
root; an id follows that entry.

A reply calling several tools may store the results of some before asking about
another. The **asking entry** is the assistant entry holding the calls, with an
approval undecided; the **settling entries** beneath it are what the agent stored to
settle them — `tool` messages, and `user` messages holding a part with a `kind`,
which a person's message has only for its [context](#message-context). An approval is waiting when the entry the request
follows is the asking entry or one of those settling entries. A request may then name
any of them, or none, with the same result: its `approvals` decide the asking entry's
calls, and the turn follows the last settling entry, so no stored result is lost and
no tool runs twice. Only a decision is admitted there; a message that follows an
earlier entry, such as an edit, is not affected. A conversation that already holds a
later message beneath those results still takes the decision when `parent` names the
asking entry: the turn follows the last result, beside that message.

### Message context

`messageContext` is what a client reports beside the message, typed by the
conversation's [`messageContextType`](conversation.md#message-context). A literal
written in a manifest is checked against that type by `telo check`, as
`CONTRACT_INPUTS_MISMATCH`. Over a conversation declaring no type `StartTurn` takes
any object with a JSON form and checks nothing else; declare a type, so that a wrong
value is refused rather than shown to the model. A value with no JSON form, such as
a stream, is `ERR_INPUT_INVALID` at its member, before a conversation is created.
As for every kind, `ERR_INPUT_INVALID` is not among `StartTurn`'s `throws:`: a route
that admits a context the type refuses names the code in `catches` to answer 400,
and answers 500 otherwise.

`StartTurn` takes values: a `Telo.Timestamp` member is a timestamp
(`!cel "clock.now"`), not its text. A transport handing on a client's JSON calls
`Chat.DecodeTurnRequest` first.

The user message is stored with the context as its first part:

```json
{ "type": "text", "kind": "message-context", "text": "<message-context>{\"product\":\"kettle\"}</message-context>" }
```

The JSON is compact, its members in name order at every depth, and `<` is written
`\u003c` so no value can close the tag. It is written once, as the message is
admitted, so every later turn sends the model the same bytes. The entry a viewer
reads omits it, a title is not written from it, and the message still counts as a
person's. Editing or regenerating a message sends whatever context the new request
carries.

### The run

The admitted turn runs detached, drained into its journal key by `RecordStream.JournalSink`
under the writer token that claimed it. Each turn runs under a context of its own,
minted through the runtime and closed when the turn ends, so an agent whose streamed
output comes from a `with:`-scoped resource keeps that resource alive for the whole
turn, and an output the turn leaves unread is released when it ends:

1. Human decisions in `approvals` are recorded (`AiConversation.RecordApproval`) on
   the asking entry.
2. A background start the turn before ended without storing its answer is given it:
   `{"task_id":"tsk_…","state":"running"}`, stored once, whatever became of the task.
   So a started call is never run again.
3. Without approvals, the user message is appended: its context, its text, then each
   attachment by reference (`attachment:<id>`, with its type, media type and file name).
   An attachment may be named while it is pending (uploaded within
   `attachments.pendingRetention`, sent by no turn) or once this conversation holds
   it; its record is read from the store and its type and size from the file store.
4. The conversation's [`inputs`](conversation.md#what-the-agent-is-passed) are
   evaluated. The branch from its root to the entry the turn follows — plus the new message — is
   the agent's `messages`, each attachment loaded into a `data` part from the file
   store; the decisions are its `approvals`. A deciding turn follows the last settling
   entry beneath the asking entry, and appends there.
   The branch's [background tasks](#background-tasks) that are running or not yet told
   are its `tasks`, passed on every turn, so a call that a turn ended before answering —
   a stop, a crash — is never run again: the agent stores
   `Error: This call was interrupted before it returned. …` as its result.
5. Each agent part becomes its event (below) and is journaled. Each `message` part is
   appended to the store as it commits, after every event before it was journaled;
   a subagent's are stored [with its run](#subagents).
   Media bytes the agent produces — in a `content-part`, a tool result or a message —
   are kept as a new attachment first, since a stored message holds none: registered
   bound to the turn's conversation, then stored, so a `content` event's `url` reads
   as soon as the event does, however long the turn runs. A superseded turn's
   registration is refused, so it keeps nothing. An approval request or an approver's
   decision is recorded on the entry holding the call after its event is journaled.
6. The turn ends at its `turn-end` event: its key is finished once that event is
   journaled and every store append before it has committed, without waiting for the
   agent's stream to close, so a client may send or approve as soon as it has read
   `turn-end`.

Every turn loads the attachments of the whole branch into memory to send them to the
model, so a long branch of large files costs that much per turn.

### Parts and events

| Agent part | Event |
| --- | --- |
| `text-delta` / `reasoning-delta` | `text-delta` / `reasoning-delta` (`text`) |
| `content-part` | `content` (`part`; media bytes kept as an attachment) |
| `tool-call-delta` | `tool-call-delta` (`id`, `name`, `argumentsDelta`) |
| `tool-call` | `tool-call` (`id`, `name`, `arguments`) |
| `tool-result` | `tool-result` (`id`, `result` — what the model was told, its media as attachment addresses — `isError`) |
| `step-finish` | `step-usage` (`usage`) |
| `tool-approval-request` | `approval-request` (`id` minted `apr_…`, `toolCallId`, `name`, `arguments`) |
| `tool-approval-decision` | `approval-decision` (`id`, `approved`, `reason`); a `defer` emits none — the request that follows names the call |
| `task-start` | `task` (`task`, `running`), once the task is recorded and before its tool starts |
| `message` telling of ended tasks | one `task` per task told (`task`, its final state, no result), before the message is stored |
| `finish` | `turn-end` — `approval` for `interrupt: approval`, `limit` for `limit: max-steps`, else the finish reason (`stop`, `length`, `content-filter`; any other is `stop`) |
| `subagent-start` | `subagent-start` (`subagentRun`: `id`, `name`, `toolCallId`, `parentId?`) |
| `subagent-part` | `step-usage` for a `step-finish`; else `subagent-event` (`subagentRunId`, `event`), or none |
| any other `message`, `task-cancel`, `provider-state`, `subagent-finish` | none |

Usage is `{ inputTokens, outputTokens, totalTokens, reasoningTokens, cachedInputTokens }`,
each present when the model reported it. A `step-usage` is one model call, a subagent's at any depth included, so they add up to the `turn-end`'s usage.

A call that starts a subagent (`ai/docs/ai-agent.md`) is a `tool-call` and a `tool-result` like any other, and `Chat.CancelTurn` stops every subagent with the turn. A call inside a subagent that needs approval never raises an `approval-request` — the agent's `approver` decides it, or it is denied.

A call the model wrote in its text (`textTools`) is a `tool-call` too, announced before any call of its reply runs; one needing approval is asked about and decided as any other.

## Subagents

Unless the conversation sets [`showSubagentWork: false`](conversation.md#subagent-work),
what a subagent does is sent and stored:

- **Live**, its `text-delta`, `reasoning-delta`, `content`, `tool-call-delta`,
  `tool-call` and `tool-result` events arrive inside `subagent-event`, runs of
  every depth side by side. Its approver's decisions are not events.
- **Stored**, each `assistant` and `tool` message of the run, and each message
  answering its text calls, is appended by `AiConversation.AppendSubagentEntry`
  under the entry holding the call that started it, as it commits and after its
  events were journaled. Media is kept as the turn's own is. A stopped turn, or one
  whose writer died, keeps every message stored so far.
- **A background tool** a subagent inherits answers its call twice: with the
  started task, then, as it ends, with its outcome, each a `tool-result` and a
  stored `tool` message.

Neither the subagent's `prompt` nor its `system` is sent or stored. The model is
never sent a run's messages.

## Background tasks

A tool the agent enables under `toolProviders[].background` may run in the background
(`ai/docs/background-tasks.md`): the call is answered at once, the turn goes on and
ends, and the endpoint runs the tool and tells the model of its end. The conversation's [`tasks`](conversation.md#background-tasks) bounds both.

A task is a row in the store, naming its call, and a journal key named by its id
(`tsk_…`). The replica that started it runs it, in this order:

1. The key is claimed, then the row created on the entry holding the call; the tool
   starts only once the row exists.
2. The tool runs (`Ai.RunTask`) apart from the turn: stopping the turn leaves it
   running. It reads the `context` the conversation's `inputs` gave the turn that
   started it. Its `execute_tool` span is in a trace of its own under
   `background task <tool>`, carries `ai.tool.background` and ends with the task; the
   span in the turn's trace covers the start alone.
3. The result settles the row, media it holds kept as files of the conversation in the
   same write. The first settlement wins, so a late answer changes nothing. A store
   that fails is asked again after about 0.2, 1, 2 and 4 seconds; then `A
   background task's result could not be stored` is logged with the task, tool and
   error, and whoever reads the conversation next settles the task as interrupted.
4. The model is told, below, and the key ends.

A task ends without its tool's answer, and without waiting for a tool that ignores its
cancellation, when:

| Cause | State | The model is told |
| --- | --- | --- |
| `Chat.CancelTask`, or the model's `cancel_task` | `cancelled` | `The task was cancelled before it ended. Part of its work may have taken effect.` |
| It ran past `tasks.timeout` | `failed` | `The task ran past its time limit and was stopped. Part of its work may have taken effect.` |
| Its replica shut down, died, or can no longer write its key | `failed` | `The task was interrupted before it ended. It is unknown whether its work took effect.` |
| Its files could not be stored | `failed` | `Error: the tool's files could not be stored: …` |

A task whose replica died is settled by whatever reads the conversation next — a
summary, a turn, a cancel — once the journal's `writerTimeout` has passed. Nothing
runs it again, and no turn starts for it.

### Telling the model

Each ended task is told once per branch, in one `user` message of the agent's that may
tell of several: before the first model call when it ended before the turn, else before
the next one. A running turn looks every 2 seconds for a task that ended on any
replica. The message is stored with the references the task's files already have, so
telling stores no second copy.

A task belongs to the branch its call is on. On another branch it is not told, takes no
place among `maxBackgroundTasks`, and `cancel_task` does not know it; a turn on its own
branch tells of it. Editing a message that stands between the call and the notification
makes a branch that has not been told, so its first turn tells it.

### The turn the server starts

A task that ends while no turn runs has nobody to tell the model, so the replica that
ran it starts a turn: no message, the tasks not yet told, the reply. While a turn runs
it waits, checking every 2 seconds, and starts one only if that turn ended without
telling of the task; several tasks waiting start one turn, telling of all. Admission is
that of any turn, on whoever owns the conversation by then, so a message sent at the same moment and the server's turn never both
run: the other is `ERR_CONVERSATION_TURN_RUNNING`, or tells of the task itself.

No turn starts:

- for a cancelled task, or one whose replica is gone;
- while an approval on the branch is undecided — the deciding turn tells, after the
  decided call's result;
- for a task of another branch than the conversation's latest;
- once `tasks.maxUnattendedTurns` turns in a row stored no person's message and made no
  approval decision.

The task is then told by the next turn on its branch.

### `Chat.CancelTask`

Input `{ conversation, id, owner }`; output `{ outcome }` — `requested` for a running task,
`ended` for one already over, a task waiting to be told included: its turn still
starts. An unknown id, a task of another conversation, or a conversation of another
owner, is `ERR_CONVERSATION_TASK_NOT_FOUND`. It may be sent to any replica.

## `Chat.TurnEvents`

Input `{ turn, after? }`; output `{ output }`, a stream of `{ id, event }` — the
position and the `Conversation.Event`. It holds each event recorded after `after`
(omitted: from the start), then follows the turn live until it ends. Every media
`url` naming an attachment reads `conversations/<conversation>/attachments/<id>`,
journaled so. An unknown or removed turn is
`ERR_CONVERSATION_TURN_NOT_FOUND`, raised by the call, or by the stream when the turn
is removed while it is read.

**An abnormal ending is derived from the key, never written by the writer.** After the
key's last record (`lastId`):

| The key | Closing events |
| --- | --- |
| failed with `ERR_JOURNAL_CANCELLED` | `lastId + 1`: `turn-end` `cancelled` |
| failed with any other error — `ERR_JOURNAL_WRITER_LOST`, `ERR_INVOKE_CANCELLED` from a shutdown, a failed run | `lastId + 1`: `error` (`code`, `detail`, `data`); `lastId + 2`: `turn-end` `failed` |

So a reader resuming from any position reads the same closing events.

## `Chat.CancelTurn`

Input `{ turn }`; output `{ outcome }` — `requested` for a running turn, `ended` for
one that already ended (a dead writer's key is failed as lost first). An unknown or
removed turn is `ERR_CONVERSATION_TURN_NOT_FOUND`. The writer sees the request at its
next write or through its wait on the key, ends the agent's stream — which aborts the
model call or the tools in flight — and fails the key with `ERR_JOURNAL_CANCELLED`.

## Shutdown

Tearing the endpoint down cancels each turn it is running: the agent's call fails
with `ERR_INVOKE_CANCELLED`, which the turn's key records, so a reader sees `error`
then `turn-end` `failed` — not `cancelled`, which is a user's stop. Each background
task it is running is settled `failed`, as interrupted, and told by the next turn.

## Idempotent sends

With `idempotencyKey`, admission is recorded on the journal key
`idempotency/<hex SHA-256 of the key>`, and for an owner
`idempotency/<hex SHA-256 of the owner>/<hex SHA-256 of the key>`, so each owner's
keys are its own and one sent by another answers nothing of theirs (callers without
an owner share one set): before any effect, an intent
`{ fingerprint, conversation, turn }` (the fingerprint a SHA-256 of the request's
canonical encoding; an absent and a `null` parent differ), one per admission round.

| The key | A send under it |
| --- | --- |
| never written | claims it and is admitted; the key finishes, or fails with the refusal's code |
| being admitted by another send | waits for that one to end, then reads again |
| finished | answers the recorded `{ conversation, turn }`; another request is `ERR_IDEMPOTENCY_KEY_CONFLICT` |
| failed — the first send was refused | is admitted again under the recorded ids (a new turn id if that turn's key was removed); another request is `ERR_IDEMPOTENCY_KEY_CONFLICT` |
| failed after its turn was claimed | answers that turn — unless the conversation never named it (the first send died between claiming the turn and admitting it), when a new turn is admitted |
| removed (expired) | `ERR_IDEMPOTENCY_KEY_CONFLICT`: send a new key |

A key is remembered as long as the journal keeps an ended key (`retention`), which takes effect only while the application runs `RecordStream.JournalExpiry` over the journal on a schedule; without one nothing expires.
