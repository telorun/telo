# Ui.Chat

A full AI chat on a page. It is a [composite](composite.md) that draws one
conversation: its transcript, a message box and — only where the endpoint offers
it — an upload button. Which conversation it shows follows the page's address;
the list of past conversations is an ordinary [listing](listing.md) beside it
(see [A page of conversations](#a-page-of-conversations)).

| Field | | |
| --- | --- | --- |
| `source` | required | the [`Ui.ConversationSource`](conversation-source.md) the chat talks to |
| `header` | optional | the [nodes drawn above the transcript](#the-header), over the open conversation and the chat's commands; omitted, a bar holding the export command, [after a new conversation command](#the-header) unless `conversation` names a parameter; `[]`, no header |
| `placeholder` | optional | a text shown in the empty message box; omitted, none is drawn |
| `starters` | optional | prompts offered on an empty conversation, each a text or `{ prompt, onChoose }`; `onChoose` is `send` (default: choosing sends the prompt) or `fill` (puts the prompt in the message box and sends nothing, so a file can be attached first). Default none |
| `show` | optional | `{ reasoning, toolDetail, usage, copy }`, each a boolean, `true` when left out |
| `size` | optional | the control step of everything the chat draws, its button displays included unless they write their own: a [`Ui.Size`](sizes.md); omitted, the application's [defaults](defaults.md) decide |
| `buttons` | optional | how each button is drawn: `{ copy, edit, regenerate, attach, send, stop }`, each a [`Ui.TextButton` or `Ui.IconButton`](#buttons-as-icons) |
| `composer` | optional | `{ actions }`: `inside` (default) puts the attach and send (or stop) buttons inside the message box's frame, after the text; `outside` puts them in a row under the box |
| `conversation` | optional | `{ parameter }`: the page query parameter holding the id of the conversation shown, a name like a page query parameter's; or [`latest`](#the-latest-conversation), the caller's most recent one. Omitted, the choice lives in memory and a reload starts a new conversation |
| `messageContext` | optional | [values sent with every message](#message-context), each fixed or an expression over `query` and `params`, typed by the conversation's `messageContextType` |
| `invalidates` | optional | requests read again, as a mutation's [`invalidates`](mutation.md#invalidation) (a `*` / `**` segment covers several paths), over `conversation.id`, the id of the conversation the send or the turn belongs to |

`placeholder` and each starter's `prompt` are [texts](texts.md) with no values,
written in the module's `lang:`.

```yaml
kind: Ui.Page
metadata: { name: assistant }
path: /
title: Assistant
children:
  - { kind: Ui.Text, text: Assistant, style: title }
  - kind: Ui.Chat
    source: { kind: Ui.ConversationSource, conversation: !ref assistant, basePath: /api/chat }
    placeholder: Ask anything
    starters:
      - What can you do with an image or a PDF?
      - { prompt: Summarise the attached PDF, onChoose: fill }
    show: { usage: false }
```

## What the endpoint decides

The chat reads the `Conversation.Spec` of its source once, and the node it
provides carries that spec unchanged. Availability comes from the spec alone:
no upload control without `attachments`, edit-and-resend and branches only with
`branch`, stop only with `cancel`.

Branching includes the first message of a conversation (a new root, sent with
`parent: null`); the switcher is drawn from each entry's `siblings`, and a
conversation opened while its turn runs continues live, a turn waiting on
approval showing its approval cards after a reload. The client's behaviour is
described in the [renderer's chat page](https://hub.telo.run/module/oci/ghcr.io/telorun/ui-react/).

A `show` switch can only hide: `reasoning` the model's reasoning panels,
`toolDetail` the arguments and result of tool calls and a subagent's steps, `usage` the token counts
under a reply, `copy` the button copying a message (a code block's
own copy button stays). None turns on what the spec does not offer. Edit,
regenerate and the version switcher have no switch: they follow the spec's
`branch` operation.

## The header

`header` is a list of [nodes](nodes.md) drawn top to bottom above the
transcript. Two roots are in scope there, read by expressions (a `Ui.CommandButton` names a command with `!path`):

- `conversation` — the open conversation's `Conversation.ConversationSummary`
  (`id`, `title`, `archived`, `turn`, `running`, `updatedAt`), or `null` for a
  new conversation. Once a conversation is open — opened, or its first send
  admitted — it holds nothing until its record is read, so no condition over it
  holds and a new conversation's label does not flash while one loads. It is
  read again whenever the chat reads `<basePath>/conversations/<id>`: on open,
  on a refresh announced for it, and when a turn starts or ends. A condition
  reading through `null` needs its guard, so `conversation != null &&
  conversation.title == null` holds only for an untitled conversation, and a
  new one is `conversation == null`.
- `chat` — the chat's [commands](nodes.md#commands), each a `Ui.Command`
  `{ offered, enabled }`:

| Command | Does | Offered | Runs |
| --- | --- | --- | --- |
| `exportTranscript` | downloads the transcript as Markdown | always | once it holds a message |
| `copyTranscript` | copies the transcript as Markdown | always | once it holds a message |
| `stop` | stops the reply being written | where the endpoint offers `cancel` | while a reply is written |
| `newConversation` | opens a new conversation: clears `conversation.parameter` by a new history entry, or the selection held in memory | always | while a conversation is open or a message is drafted |

A command that is not offered is not drawn, and one that cannot run is drawn
disabled. A failed export or copy is drawn under the header
(`ERR_UI_EXPORT_FAILED`, `ERR_UI_COPY_FAILED`).

```yaml
header:
  - kind: Ui.Bar
    start:
      - { kind: Ui.Value, value: !cel "conversation.title", style: heading, visible: !cel "conversation.title != null" }
      - { kind: Ui.Text, text: Untitled conversation, style: heading, visible: !cel "conversation.title == null" }
      - { kind: Ui.Text, text: New conversation, style: heading, visible: !cel "conversation == null" }
    end:
      - kind: Ui.CommandButton
        command: !path "chat.exportTranscript"
        text: Export
        button: { kind: Ui.IconButton, icon: { kind: UiLucide.Icon, name: download } }
```

Omitted, the header is one `bar` whose `end` holds `newConversation`, drawn by
`ui`'s keyed text `chatNewConversation`, then `exportTranscript`, drawn by
`chatExport`. With `conversation: { parameter }` it holds the export command
alone, since the address starts a new conversation there. `header: []` draws no header at all. A link and
a [`button`](nodes.md#buttons) running a [call](mutation.md#calls) work there as anywhere: a link's address may read
`conversation.id`, and a link to the page itself with no query parameter opens a
new conversation when the chat follows the address.

## Buttons as icons

Six buttons are configurable under `buttons:`, each naming a kind of
`Ui.ButtonDisplay`:

- `Ui.TextButton` has one key, `size` (a [`Ui.Size`](sizes.md)): the button is its text. `Ui.IconButton` has `size` too; a button that writes none follows the chat's `size`, else the application's `button` default. Name it on `copy`, `edit` or `regenerate` to opt out of the icon.
- `Ui.IconButton` draws a glyph. `icon` is a [`Ui.Icon`](icons.md) (a
  `Ui.FileIcon`, or an icon set's kind such as `UiLucide.Icon`); omitted, the
  look draws its own glyph for what the button does. `label` is `hidden`
  (default) or `shown`: hidden, the button's text is its accessible name and a
  tooltip shown on hover and focus; shown, the glyph comes before the text.

| Key | The button's text, and its glyph without an `icon` |
| --- | --- |
| `copy` | copies a message (`chatCopy`, then `chatCopied`): `copy`, then `done` while confirmed |
| `edit` | opens a message for editing (`chatEditMessage`): `edit` |
| `regenerate` | writes a reply again (`chatRegenerate`): `regenerate` |
| `attach` | opens the file picker (`chatAttach`): `attach` |
| `send` | sends the message (`chatSend`): `send` |
| `stop` | stops the reply (`chatStop`): `stop` |

The message buttons (`copy`, `edit`, `regenerate`) are icons unless named: omitted is byte-equal to `{ kind: Ui.IconButton }`, the look's glyph with the text as accessible name and tooltip. The other three are a `Ui.TextButton` unless named. Nothing else is configurable:
approve, reject, resend, cancel, retry, continue and load earlier stay words,
and the branch arrows and the attachment's remove button stay the look's glyphs. A text
button given a `label` is refused (`SCHEMA_VIOLATION`), an `icon` that is not an
icon is `REFERENCE_KIND_MISMATCH`, and an icon file that is not an SVG, PNG or
WebP image is `ERR_UI_ICON_FORMAT_UNKNOWN` when the chat is first read.

```yaml
kind: Ui.Chat
source: { kind: Ui.ConversationSource, conversation: !ref assistant, basePath: /api/chat }
show: { copy: false }
composer: { actions: outside }
buttons:
  copy: { kind: Ui.TextButton }
  regenerate: { kind: Ui.IconButton, icon: { kind: UiLucide.Icon, name: refresh-cw } }
  send: { kind: Ui.IconButton }
```

## The node

The chat provides a `chat` node. Every member is present, `ui` having filled
each default:

| Member | |
| --- | --- |
| `spec` | the endpoint's `Conversation.Spec` |
| `basePath` | the source's `basePath` |
| `header` | the header's nodes, resolved; the default bar when not written, `[]` for none. A `command`'s `command` is a binding into `chat` |
| `placeholder` | the text record, or `null` when not written (not drawn) |
| `starters` | `{ prompt, onChoose }` each, the prompt a text record and `onChoose` always present (`send` when left out or written as a bare text); `[]` when none |
| `show` | `{ reasoning, toolDetail, usage, copy }`, all booleans |
| `buttons` | all six keys, each `{ type: text }` or `{ type: icon, icon, label }`: `icon` an `{ digest, name }` file address or `null` (the look's glyph), `label` `shown` or `hidden`. A `copy`, `edit` or `regenerate` left out is `{ type: icon, icon: null, label: hidden }`, any other `{ type: text }` |
| `composer` | `{ actions }`, `inside` or `outside` |
| `conversation` | `{ parameter }`, `"latest"`, or `null` when the choice lives in memory |
| `messageContext` | each member of `messageContext` as a binding over `query` and `params`, unevaluated, or `null` when not written. The type is not part of the node |
| `invalidates` | the [address](nodes.md#addresses) wires of `invalidates`, `[]` when none; read over the root `conversation` (`{ id }`) |
| `style`, `visible`, `fill` | as every [node](nodes.md) |

An icon's file travels in the chat composite's `assets`, addressed by its
content digest. Every text the node carries is found by `SpecTranslator`, so a
renderer translates it like any other.

## The chat's own texts

What the chat draws without being told — the message box's accessible name
(`chatMessage`, always drawn and never taken from the placeholder), send, stop,
attach, approve, reject, copy, regenerate, edit, usage, how a turn ended — are keys of `ui`'s own
[`Ui.Translations`](texts.md#uis-own-texts), all beginning `chat`, translated
into every language `ui` ships. An application writes nothing to show them, and
overrides one by listing a `Ui.Translations` of its own after the shipped one.
The keyed texts `Ui.Chat` fills itself are `chatNewConversation` and `chatExport`,
the default header's commands, so its schema names `[Self.Translations]` in
`x-telo-text-keys`.

## Background tasks

An endpoint may run a tool call in the background. The chat shows it with no
field to write:

- the call's card names the task's state, and holds its result once it ended;
- the tasks still running are listed above the message box, each with a Stop
  button;
- where the model was told that a task ended, a line across the transcript says
  so (`research_topic finished`), and the Markdown export holds the same line;
- a turn the server starts to answer a task is followed like any other, the
  draft kept.

Its texts are `chatTaskRunning`, `chatTaskCompleted`, `chatTaskFailed`,
`chatTaskCancelled`, `chatTaskStop`, `chatTaskNotificationCompleted`,
`chatTaskNotificationFailed` and `chatTaskNotificationCancelled`, the last three
taking the tool's `name`.

## Tool calls and subagents

A tool call is a card that says "Running…" until it is answered, "Failed" when
the answer is an error (a denied call is not one) and "Interrupted"
(`chatToolInterrupted`) when it stopped before it was answered.

Where the endpoint reports [subagent runs](https://hub.telo.run/module/oci/ghcr.io/telorun/conversation/),
the card of the call that started one shows what the subagent does:

- it opens by itself while the subagent works, with the arguments and then
  **Steps** (`chatToolSteps`), and folds when the call is answered, unless the
  viewer chose otherwise;
- a run inside a run is a card among the steps;
- afterwards the steps are read from the endpoint when the card is opened, so a
  stopped turn's card holds what was done until then. A read that fails is shown
  in the card with Try again.

There is no field to write. An endpoint keeps the work from the browser by
reporting no run; with `ai-chat` that is `showSubagentWork: false` on the
conversation.

## Problems from the endpoint

How the chat shows a failed request is the client's behaviour:

- A `400` problem whose `data.issues` name what was refused is worded with
  `ui`'s validation texts, as a [form's](form.md) are.
- Any other problem is shown as an error carrying its `code` and `detail`.
- A problem without a `code` falls back to `ERR_UI_UNAUTHORIZED` (401),
  `ERR_UI_FORBIDDEN` (403) or `ERR_UI_REQUEST_FAILED`.
- A `2xx` body the contract refuses is `ERR_UI_RESPONSE_INVALID`, as for
  [mutations](mutation-contract.md) and [records](record-contract.md).
- A dropped event stream is resumed with `Last-Event-ID`; an `error` event is
  shown in place with its code.

## A page of conversations

The chat is one half of a page; the other is a listing of conversations, a
[`Ui.Listing`](listing.md) over a [`Ui.CollectionSource`](collection-source.md)
for `Conversation.conversations`, in a [`Ui.SplitView`](split-view.md) that folds
it away on a narrow viewport. A row links to the page with the conversation in the
parameter the chat names, "New conversation" is a link to the page itself, a
delete is the listing's own `delete`, rename and archive are
[`PATCH` row actions](mutation.md#uimutationcall), and the running mark is a `Ui.Badge` shown over
`row.running`.

```yaml
kind: Ui.Page
metadata: { name: assistant }
path: /
title: Assistant
width: full
children:
  - { kind: Ui.Text, text: Assistant, style: title }
  - kind: Ui.SplitView
    aside:
      label: Conversations
      size: sm
      actions:
        - { text: New conversation, to: { kind: Ui.Navigate, href: { path: !ref assistant } }, button: { kind: Ui.IconButton, label: shown } }
      content:
        kind: Ui.Listing
        model: !ref Conversation.ConversationSummary
        source: { kind: Ui.CollectionSource, collection: !ref Conversation.conversations, basePath: /api/chat/conversations }
        filters: { archived: false }
        paging: scroll
        delete: true
        layout:
          kind: Ui.ListLayout
          content:
            kind: Ui.Stack
            children:
              - { kind: Ui.Value, value: !cel "row.title", to: { kind: Ui.Navigate, href: { path: !ref assistant, queryParams: { conversation: !cel "row.id" } } } }
              - { kind: Ui.Badge, text: Replying, visible: !cel "row.running" }
    content:
      kind: Ui.Placement
      fill: true
      element:
        kind: Ui.Chat
        source: { kind: Ui.ConversationSource, conversation: !ref conversation, basePath: /api/chat }
        conversation: { parameter: conversation }
        invalidates: [/api/chat/conversations]
```

With `fill: true` on the content the chat reaches the bottom of the viewport:
the split view and the page fill too, the message box sits at the bottom and the
transcript scrolls, while the aside scrolls on its own. `examples/chat` is this
page whole, with its header and its rename and archive row actions.

## The latest conversation

`conversation: latest` opens the caller's most recent unarchived conversation, or
starts a new one when there is none. The address names no conversation, so the
default header offers `newConversation`.

## Message context

`messageContext` sends what the page knows with each message. The conversation
declares the shape, the chat binds it:

```yaml
kind: Ui.Page
metadata: { name: support }
path: /
query: { product: { type: string, maxLength: 64 } }
children:
  - kind: Ui.Chat
    source: { kind: Ui.ConversationSource, conversation: !ref assistant, basePath: /api/chat }
    conversation: latest
    messageContext: { product: !cel "query.product" }
```

A binding that holds nothing leaves its member out. A member the conversation's
`messageContextType` does not declare, in a closed type, and a value of another
type are `SCHEMA_VIOLATION`; `messageContext` over a conversation declaring no
type is `UI_CHAT_MESSAGE_CONTEXT_UNDECLARED` (a `RESOURCE_RULE_VIOLATED` rule).

A member of a Telo value type is sent as its text, which the endpoint reads as that
value. Bind a `Telo.Timestamp` member to a query parameter declared to hold one; a
plain string there is `CEL_TYPE_ERROR`:

```yaml
query: { at: { type: string, format: date-time } }
children:
  - kind: Ui.Chat
    source: { kind: Ui.ConversationSource, conversation: !ref assistant, basePath: /api/chat }
    messageContext: { at: !cel "query.at" }
```

## Following the page

With `conversation: { parameter }` the chat reads that parameter of the address:

- absent or empty is a new, empty conversation;
- an id opens that conversation by the contract's reopen steps;
- the conversation the chat creates — its first admitted `POST /turns` — is
  written into the parameter by replacing the current history entry, so the
  address can be shared and reloaded and back does not step through it;
- a changed parameter (a link, back, forward) switches conversation without
  cancelling the running turn, each conversation keeping its own draft;
- a conversation that cannot be opened — `ERR_CONVERSATION_NOT_FOUND`, or any
  failure — is drawn in place with its code and detail, the message box takes
  nothing, and the parameter is kept.

The chat reads `<basePath>/conversations/<id>`, so a rename, archive or delete of
the shown conversation, announced by a mutation or a listing, reads it again (a
deleted one is drawn as not found). Its `invalidates` are announced when a send is
admitted and when a turn the chat started or followed ends, whatever its reason;
a listing of the collection at `invalidates`' path then shows the new conversation
and its running mark.

## Checked before the app runs

`invalidates` entries take wildcard segments as a mutation's
[do](mutation.md#invalidation) (`/api/chat/conversations/**`), and are checked
as a mutation's are: an entry reading anything but
`conversation.id` is `CEL_UNKNOWN_FIELD`, and a `parameter` that is not a query
parameter name is `SCHEMA_VIOLATION`. A chat given `title`, `show.export`,
`buttons.export`, `show.sidebar`, `compact` or `buttons.newConversation`, which
it no longer takes, is `SCHEMA_VIOLATION`; the header says what `title` and the
export switch and button did. In the header, `chat` or `conversation` read
outside it is `CEL_UNKNOWN_IDENTIFIER`, an unknown command or summary field
`CEL_UNKNOWN_FIELD`, and a `command` naming something that is not a command
`CEL_TYPE_ERROR` (`ERR_UI_COMMAND_UNRESOLVED` for a fixed value, when the chat
is first read).
