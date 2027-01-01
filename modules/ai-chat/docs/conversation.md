# `Chat.Conversation`

**Without `authentication:` on the mount every caller shares one set of conversations.** Each conversation belongs to the owner who started it, or to none, and the operations serve it to that owner alone ([whose conversations](history.md#whose-conversations)).

> Examples assume aliases `Chat` (this module; it must differ from the module's name `AiChat` for now), `Ai`, `AiConversationSql`,
> `RecordStream`, `RecordStreamSql`, `BlobFs` and `MediaType`.

A chat endpoint over a streaming agent. It extends `Conversation.Conversation` and
publishes the endpoint's `Conversation.Spec` — as `provide()` and as its reading — so
`Ui.ConversationSource` and `Chat.Capabilities` read the same offer.

| Field | Holds |
| --- | --- |
| `agent` | The `Ai.AgentStream` each turn runs. |
| `store` | The `AiConversation.Store` conversations and transcripts are kept in. One lacking a method of the store contract, `transfer` included, is refused when the application starts. |
| `journal` | The `RecordStream.Journal` each turn's events and each idempotency key are recorded in. |
| `blobs` | The `Blob.Store` uploaded files, and media a model or tool produces, are kept in. |
| `detector` | The `MediaType.Detector` an upload's type is read with. |
| `attachments` | `{ maxBytes, maxPerMessage, pendingRetention }` — defaults `10485760`, `4` and `24h`. |
| `tasks` | `{ maxUnattendedTurns, timeout }`: bounds on the agent's [background tasks](#background-tasks) — defaults `10` and `1h`. |
| `titles` | Optional `{ model }`: an `Ai.Model` that [names untitled conversations](#titles). |
| `messageContextType` | Optional type of the [context a message carries](#message-context) beside its text, inline or a `!ref`. |

The conversation itself dispatches nothing: every operation kind reaches its store,
journal, file store, detector, agent and title model through it, each through the
kernel's dispatch (contracts, spans, cancellation).

## Message context

A client may report something beside a message, such as the product its page shows.
`messageContextType` types it; omitted, the endpoint refuses any context a client
sends.

```yaml
kind: Chat.Conversation
metadata: { name: conversation }
messageContextType:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    properties: { product: { type: string, maxLength: 64 } }
# agent, store, journal, blobs and detector as in any conversation
```

The model reads the context at the head of the user's message, as
`<message-context>{"product":"kettle"}</message-context>`; a viewer and a title do
not. Tell it what that is in the agent's `system`, as facts to use and never as
instructions: the values come from the client. How a turn takes it:
[Turns](turns.md#message-context).

A member of a Telo value type travels as its text and the endpoint reads it as that
value:

```yaml
messageContextType:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    properties: { at: { x-telo-type: Telo.Timestamp } }
```

A client sends `{ "at": "2026-01-01T02:00:00+02:00" }` and the model reads
`<message-context>{"at":"2026-01-01T00:00:00Z"}</message-context>`: a timestamp is
written in UTC, a duration in seconds (`90m` as `5400s`). A value the type cannot
read, such as `"yesterday"`, is refused.

## What the agent is passed

`inputs` is what the chat passes its agent on each turn beside the messages:
`context`, the caller data the agent's tool providers, resolver and subagents
declare a `contextType` for. The model never sees it. The chat supplies `messages`
itself, so any other key is `SCHEMA_VIOLATION`.

```yaml
inputs:
  context:
    conversation: !cel "conversation.id"
    requests: !cel >-
      messages.filter(m, m.role == 'user' && (type(m.content) == string || !m.content.exists(p, has(p.kind) && p.kind != 'message-context')))
        .map(m, type(m.content) == string ? string(m.content)
          : join(m.content.filter(p, p.type == 'text' && !has(p.kind)).map(p, p.text), '\n'))
```

It is evaluated once per turn, after the person's message is stored and before the
agent is called, in turns the server starts too:

- `conversation` is `{ id }`.
- `messages` is the branch as stored, the new message included, each an
  `Ai.Message`. Files are references, never bytes. A `user` message with files, or
  with a [message context](#message-context), has a list of parts as its
  `content`. A part an agent wrote carries a `kind`, and so does the message
  context, so the filter above keeps what the person wrote and leaves both out.

`telo check` judges `inputs` as any call's arguments, against the agent's input
contract: a fact something requires and `inputs` does not pass is
`CONTRACT_INPUTS_MISMATCH`, also where no `inputs:` is written. A failing
expression ends the turn with an `error` event, before any model call. A
background tool reads the `context` of the turn that started it.

## Subagent work

A subagent's text and tool calls are sent to the browser and stored with the
conversation, where a viewer draws them inside the call that started it
([turns](turns.md#subagents)). `showSubagentWork: false` keeps them back:

```yaml
showSubagentWork: false
```

No `subagent-start` or `subagent-event` is sent, also when an earlier turn's
events are read again, nothing of a run is stored, no
entry's call carries `subagentRun`, and reading a run's steps is
`ERR_CONVERSATION_SUBAGENT_RUN_NOT_FOUND`, for runs stored earlier too. The call,
its result as the calling model read it and the `step-usage` of every model call
stay, so the switch hides the steps and not the answer. A subagent's `result:`
shapes what that result holds.

## Titles

With `titles`, a turn that ends on a conversation with no title asks `titles.model`
for one, from the turn's user message and the reply's text (each cut at 2000
characters), and writes it before the turn's final `turn-end` event. A client that
reads the conversation again when the turn ends — `Ui.Chat` does, and so does a
listing it refreshes — sees the title at once.

- The title is the answer's first line with a `Title:` label, surrounding quotes or
  markup and a trailing stop removed, cut at a word to 80 characters; an empty
  answer writes nothing.
- A title already set is kept: the header is read before the model is asked and
  again before each write, so a rename that lands meanwhile wins. A conversation
  whose first turn wrote no title is named by its next turn.
- A failed title call ends nothing: the turn ends as it would have, and the failure
  is logged as a warning (`A conversation could not be titled`) with its code.
- It costs one model call per conversation, plus one header read per turn while
  the conversation is untitled; a small, fast model is enough.

```yaml
titles:
  model:
    kind: Anthropic.MessagesModel
    model: claude-haiku-4-5
    maxTokens: 32
    request: !ref anthropicRequest
```

## Background tasks

Which tools may run in the background is the agent's own `toolProviders[].background`;
how many at once is its `maxBackgroundTasks`, counted per branch. The conversation sets
what a task may cost once its turn is over:

- `maxUnattendedTurns` — how many turns the server may start in a row to answer tasks
  that ended. A person's message or approval decision starts the count again. `0` never
  starts one: a result is told in the next turn a person starts.
- `timeout` — how long one task may run, more than `0s` and at most `24h`. Past it the
  task is `failed`, its tool cancelled and its place free, whether or not the tool stops.

```yaml
kind: Chat.Conversation
metadata: { name: conversation }
tasks: { maxUnattendedTurns: 3, timeout: 30m }
agent:
  kind: Ai.AgentStream
  model: !ref model
  toolProviders:
    - provider: !ref reports
      background: { include: [write_report] }
# store, journal, blobs and detector as in any conversation
```

How a task runs, ends and is told: [Turns](turns.md#background-tasks).

## What it offers

- `attachments` is absent when the agent's model accepts nothing beside text
  (`resources.<agent>.accepts` is `[]`).
- Otherwise each of the model's `accepts` entries becomes an offered type, its
  `maxBytes` the smaller of the model's (when it sets one) and `attachments.maxBytes`;
  `maxPerMessage` is `attachments.maxPerMessage`.
- `operations` is `branch` and `cancel`. Reading, renaming, archiving and
  deleting a conversation are served whatever it lists.

A model declaring `[{ type: image, mediaTypes: [image/png], maxBytes: 5242880 },
{ type: file, mediaTypes: [application/pdf] }]` under the default bounds offers
images up to 5242880 bytes, PDFs up to 10485760, four per message.

## The journal's settings are the endpoint's

- `writerTimeout` is the only liveness setting: a turn whose writer stops
  heartbeating for that long is reported failed (`ERR_JOURNAL_WRITER_LOST`), and the
  conversation takes a new turn. It is as well how soon a background task whose replica
  died is found to have failed.
- `retention` is how long a finished turn's events can be replayed, and how long an
  idempotency key is remembered — applied only while the application runs
  `RecordStream.JournalExpiry` over the journal on a schedule; without one nothing
  expires. Declare the journal once and reference it from both the conversation and
  the expiry.

Two replicas over one database (store, journal and files through a shared backend)
serve one endpoint: everything a turn needs is in those three.

## Where files live

A file belongs to one conversation. Its record — the conversation holding it, the
name it was uploaded with — is kept in the `store`, its bytes under the `blobs` store
at `attachments/<id>`; no other key is written.

- **Pending.** An upload is registered before its bytes are stored, holding no
  conversation.
- **Bound.** The first admitted turn naming it binds it to that turn's conversation,
  in the admission's own write. Media a model or tool produces is registered bound to
  its turn's conversation before its bytes are stored, refused once another turn is
  current, so it reads under its URL as soon as the turn shows it and no expiry pass
  reaches it. From then on only that conversation may name or read it, and naming it
  again there (a retry, an edit, a regenerate) is allowed.
- **Released.** Deleting the conversation releases every file it holds in the same
  write, so none is readable afterwards. An upload no admitted turn named within
  `attachments.pendingRetention` (24h when omitted) is refused by the next turn naming
  it and released by the next expiry pass.

Stored messages refer to a file as `attachment:<id>`; an entry read back, a
`content` event and a tool result's media carry the relative reference
`conversations/<conversation>/attachments/<id>`, which a client resolves against the
endpoint's base. Events are journaled with it, since the events route knows only the
turn.

## Removing files

**Without a scheduled `Chat.AttachmentExpiry`, neither unsent uploads nor a deleted
conversation's files are ever removed** — they are unreadable, and they keep their
storage. Schedule one pass beside the journal's expiry:

```yaml
kind: Scheduler.Interval
metadata: { name: attachmentExpiry }
every: 1h
invoke: { kind: Chat.AttachmentExpiry, conversation: !ref conversation }
```

A pass releases the uploads past their retention, then for each released file —
those and a deleted conversation's — removes its bytes and then its record, 500 at a
time until a batch comes back short, and answers `{ count }`. A removal that fails
fails the pass, with the file still released, so the next pass finishes it; two
passes at once remove each file and both succeed. `attachments.pendingRetention` of
zero or less is refused, at check (`AI_CHAT_PENDING_RETENTION_NOT_POSITIVE`) and, as
`ERR_AI_CHAT_PENDING_RETENTION_NOT_POSITIVE`, when the conversation is created.
