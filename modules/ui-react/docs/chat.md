# The `chat` node

The renderer's client of the [conversation contract](https://hub.telo.run/module/oci/ghcr.io/telorun/conversation/):
the node [`Ui.Chat`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) provides. It draws a conversation
— its transcript, a message box and, only where the endpoint offers it, an
upload control — and speaks the contract's
routes under the node's `basePath` through `host.fetch`, so every request
carries the page's credentials and is made relative to the mount.

## What the spec decides

The node carries the endpoint's `Conversation.Spec` and the renderer reads
nothing else about the endpoint — never `GET /capabilities`.

| The spec | The chat |
| --- | --- |
| `attachments` absent | no attach button, no drop target, no paste handling, under any `show` |
| `attachments` | the attach button, drag-and-drop and paste; each file checked against `accepts` and `maxPerMessage` before it is uploaded |
| `branch` | edit-and-resend, regenerate, and the version switcher |
| `cancel` | the stop button, and the header's `stop` command |

A `show` switch can only hide: `reasoning`, `toolDetail` (a tool call's
arguments and result), `usage` and `copy` (a message's copy button; a code
block's stays). None turns on what the
spec does not offer.

## The header

The node's `header` nodes are drawn top to bottom in `chat-header`, which is not
drawn when there are none. Two roots are bound there: `conversation`, the
summary `<basePath>/conversations/<id>` answers — `null` for a new conversation,
nothing while an open one's summary is not read yet —
read when the conversation is opened, when a write announced for that path
reads it again, when a turn the chat started or followed starts (its send
admitted) and ends, and on the timer of [background tasks](#background-tasks); and `chat`, the four commands a `command` node runs:

| Command | Runs | Offered | Enabled |
| --- | --- | --- | --- |
| `chat.exportTranscript` | downloads the transcript as `conversation.md` | always | once the transcript holds a message |
| `chat.copyTranscript` | writes the transcript's Markdown to the clipboard, announcing `chatCopied` | always | once the transcript holds a message |
| `chat.stop` | cancels the reply being written | where the spec offers `cancel` | while a reply is written |
| `chat.newConversation` | removes the conversation parameter from the address with `host.navigate` (a new history entry), or shows a new conversation where the choice lives in memory; with none open, discards the draft | always | while a conversation is open, a message is drafted, or [the latest one](#the-latest-conversation) is not chosen yet |

A command that is not offered is not drawn; one that cannot run is a disabled
`command` part. Its `data-command` names it and, for a `Ui.IconButton` given no
icon, chooses the look's glyph: `export`, `copy`, `stop` and `add`. A failed
export or copy is drawn as an error node under the header,
`ERR_UI_EXPORT_FAILED` or `ERR_UI_COPY_FAILED`. A `command` node naming no
command of a root in scope is drawn as `ERR_UI_COMMAND_UNRESOLVED`.

## Filling

A filling chat (`fill: true` on the node, see [filling](styling.md#filling)) is
as tall as the room it is given, no shorter than `24rem`; the transcript scrolls
inside it and the message box stays at its bottom. A chat that does not fill is
`min(48rem, 100vh - 8rem)` tall.

## Buttons

The node's `buttons` says how each of six buttons is drawn. A text button is
its text. An icon button is a glyph: the look's own through the `Icon` control
(an `icon` part), or the page's file as a `glyph` part, served by its digest
under `_telo/ui/assets/` and painted over the text's colour. With `label:
hidden` the text is the button's `aria-label` and the `Tooltip` control shows it
on hover and focus; with `shown` the glyph comes before the text. The copy
button's text becomes `chatCopied` for two seconds after a successful copy: a
glyph display draws the `done` glyph in place of `copy` meanwhile, and the
chat's polite live region announces the text once. A failed copy draws the
error beside the button instead.

## The transcript

Messages are drawn in order. A user entry is one message, and each run of
consecutive assistant entries is one reply: a tool-using reply is stored as an
entry holding the calls, an entry per result and an entry holding the answer, so
it is drawn under one label, its usage summed, and each tool call answered by the
result whichever loaded entry carries it. Each block is drawn through the part
that fits it:

- **Text** through the [`markdown` renderer](markdown.md). Raw HTML is text, a
  link follows the address rule, and an image is drawn only from an
  app-relative address — an attachment under `basePath` is one; an image at any
  other origin is drawn as its alt text, because the text is a model's. Under a
  token, only an attachment is [fetched with it](#attachments-under-a-token).
- **Reasoning** in a collapsible panel, open while it streams.
- **Tool calls** as cards with the tool's name and, when `toolDetail` holds, a
  details button showing the arguments and the result. Arguments that form an
  object are drawn each under its name — a text as written, line breaks included,
  anything nested as JSON — and any other arguments as one block of JSON; an
  approval card draws its arguments the same way. A block of text sits in a box
  of bounded height (8rem in the default theme); one the box cuts off has a
  Preview button opening it whole in a dialog, titled with the argument's name.
- **Approvals** as one-line cards: a toggle folding the call's arguments (open while
  the call waits for a decision, folded once decided), and at the end what was decided
  and a glyph for the state — an alert while waiting, a check once approved, a cross once
  rejected. A waiting card also has a reason box, Approve and Reject. A turn that
  ended with `approval` is resumed when every pending request has a decision:
  one `POST /turns` carrying `approvals` with an empty `message` and no
  attachments, its events continuing the same reply.
- **Media** — images, audio, video and files — from attachment URLs, each drawn
  only from an app-relative address and otherwise as its name. An endpoint names
  an attachment by the reference `conversations/<id>/attachments/<attachment id>`,
  relative to its own base; a URL with no scheme that does not start with `/` is
  resolved under `basePath` (`/api/chat/conversations/<id>/attachments/<attachment id>`),
  here and in the Markdown export, and any other URL is used as written. A picture is a fixed-size square crop (`loading="lazy"`,
  alt = its file name), so a message's height is known before it loads; pressing
  it, or Enter or Space on it, opens the [viewer](#the-picture-viewer).
- **Citations** gathered under the message as sources; **refusals** as a note.
- **Usage** under a reply, and how a reply ended when it did not simply stop
  (cut off at the length limit, stopped by a content filter, step limit, waiting
  for approval, stopped, failed). After a step limit, Continue sends a message
  asking the assistant to go on.

The transcript is a `feed` of message articles, so a message drawn as the
transcript scrolls is never announced as new; a status region announces that a
reply began and that it is complete, and the feed is `aria-busy` while a reply is
written or earlier messages load. Each message carries its place in the conversation
as `aria-posinset` of `aria-setsize`, the total being `-1` while earlier
messages are still to be read. Each message is focusable (`tabindex="-1"`), and
Page Down and Page Up move the focus to the next and previous message drawn; a field
inside a message keeps its own keys. The rows that are not messages — the empty
note and the row standing for earlier messages — are `presentation`; the status and
alert rows (reconnecting, a failed turn, the error) stay in the feed so that they are announced.

## Scrolling

A conversation opens at its end and stays there while what is drawn settles —
images loading, code being highlighted, the chat's own height changing as the
page lays out — and while a reply is written, until the viewer scrolls up;
scrolling back to the end, or sending a message, holds it there again. Each
correction is made before the browser paints, so the transcript never shows a
frame away from its end.

Only the messages near the viewport are drawn, so a conversation of a thousand
messages costs what a screenful does. A message out of view stands in at the
height it had when it was last drawn (an estimate until it has been drawn), and
is measured again whenever its size changes — a reply streaming, an image
arriving, the edit form opening. A message holding the keyboard focus, and one
being edited, stay drawn wherever they are scrolled, so the focus is never lost
and an edit keeps its text and its files; an open reasoning or tool panel and a
typed rejection reason are kept by the chat and are as they were when their
message is drawn again. Without a layout to measure against — a hidden chat, a
simulated document — every loaded message is drawn.

Earlier pages are read as they are needed: until the transcript fills its
viewport, and whenever the viewer scrolls within one viewport of the top. While
one is read a `loading` notice stands above the first message, and once it
arrives the messages in view stay exactly where they were. A page that failed
to be read is shown as an error with Try again, and is not asked for again until
it is retried.

Because messages out of view are not drawn, the browser's find in page finds
text only in the messages drawn; the export and the copy of the transcript hold
every loaded message.

## The message box

A multiline box whose accessible name is the `chatMessage` text, always — the
node's `placeholder` is drawn over the empty box and described to assistive
technology, never used as its name. Enter sends and Shift+Enter breaks the line
(Enter while an input method is composing does neither). While a reply is
written, stop takes the place of send where the spec offers `cancel`; stop asks
the endpoint to cancel and the reply ends when the stream says so. On an empty
conversation the `starters` are offered as buttons. A starter whose `onChoose` is `send` sends
its prompt; one that is `fill` puts it in the message box, replacing any draft,
focuses the box with the caret at the end and sends nothing.

The node's `composer.actions` places the attach and send (or stop) buttons. With
`inside` — the default — they are the last child of `chat-input`, after the text
area and in flow, and `chat-input` is the frame around both; the hint stays
under it. With `outside` they are a row of the `chat-composer` after the hint.
`chat-composer` carries `data-actions` with the value. Enter sends from the text
area only: on a button inside the frame it presses that button.

**Attachments** are chosen with the attach button, dropped on the message box or
pasted. A file the endpoint does not accept — wrong type, over its size, over
`maxPerMessage` — is refused before any upload with the matching text naming
it. A file's media type is the one a form's file field works out — its
extension's in Telo's table, else the browser's, else none, which only an entry
of every type accepts. An accepted file is uploaded at once with `POST /attachments`, one
`multipart/form-data` file part named `file`, with its progress shown and a
remove button; send waits for uploads in progress, and a file that failed stays
listed, with its reason, until it is removed and is not sent. A picture shows a
thumbnail in its item as soon as it is chosen, from the file itself (an object URL
released when the item goes), and the message just sent shows the same thumbnails
while its reply is written, with the server's address once the entry is read back:
an upload has no address of its own until a message sends it, so a file not yet
sent is drawn only from the file itself. A message being edited keeps its files
with the addresses its entry gives them. An upload is the
one request not made with `fetch`, which cannot report the progress of a
request: it is an `XMLHttpRequest` to the same address.

## Message context

The node's `messageContext` maps each property of the context to a value over
the page's `query` and `params`, or is `null`. It is read at each send, so an
edited or regenerated message carries the page's context of that moment, not the
one it was first sent with. `POST /turns` carries the result as
`messageContext`:

- a property whose value holds nothing (or fails to evaluate) is left out, and
  with none left no context is sent;
- a request carrying `approvals` never has one.

The renderer does not judge the values: the endpoint holds them to the
conversation's type. A `400` whose every issue points at `/body/messageContext`
or beneath it is not shown to the person typing, who cannot fix it. The refused
properties are reported in the browser console and the message is sent once more
without the context, under a new `idempotency-key`; Try again repeats that second
request. While the application is loaded, a context equal to the one the
endpoint last refused is not sent, so one bad value costs one refused request
and a changed one is sent again. A `400` with any other issue is shown, and
nothing is resent.

To keep the good properties beside a value the endpoint would refuse, declare the
same limits on the page's `query`: a value outside them reads as absent.

## Versions of a message

With `branch`, a message you wrote can be edited and sent again, and a reply
regenerated: both send the message with the `parent` of the message they
replace, so the transcript keeps both versions as branches. A conversation is a
forest, so the first message of a conversation can be edited too: the new
version is sent with `parent: null` and becomes a sibling root.

Where the spec offers `attachments`, the edit form shows the message's files as
the same removable items as the message box, and takes more by the attach
button, by dropping on the form or by pasting into its text box, under the same
limits (the files kept count towards `maxPerMessage`) and with the same
refusals. "Save and resend" sends the files shown and their names; it waits
while an upload is under way or a file failed (remove it), and needs text or a
file. Cancelling abandons the edit's uploads. Without `attachments` the form has
no files and a regenerated or resent message keeps the ones it had.

Every entry carries its place among its siblings, and a switcher on it (position
of total, previous and next) is drawn from that alone, so it is the same after a
reload as when the versions were written. Stepping to a sibling reads the
transcript `?through=` that sibling and joins it to the entries already drawn.

## Background tasks

The contract's [background tasks](https://hub.telo.run/module/oci/ghcr.io/telorun/conversation/)
reach the chat in the entries, in a turn's events and in the conversation's
summary. An endpoint that reports none changes nothing here.

- **The card.** A tool call carrying `task` shows the task's state where another
  call shows nothing once answered, and its details hold the task's `result` once
  it ended, never the answer of the start. `data-status` is `running`, `done`
  (completed or cancelled) or `failed`.
- **The list.** Every running task of the conversation, whichever branch started
  it, is a `chat-task` above the message box. Stop sends
  `POST /conversations/<id>/tasks/<task id>/cancel`. A task the summary still
  lists after it ended is not in the list.
- **The line.** An entry telling of ended tasks is drawn as a
  `chat-task-notification` between replies, one line per task, and never as a
  message: it has no label, actions or place in `aria-posinset`. In the export it
  is `_research_topic finished_`. In a turn being written, the line appears when
  its `task` event says the task ended.
- **Following the server.** While no turn runs here and the conversation lists
  tasks, the summary is read every 2 s. A turn found running is followed from
  its start, the draft untouched; otherwise the branch shown is read again when
  `turn` or `tasks` changed. A hidden tab does not read, and reads once when it
  is shown again. Reading stops when no task is listed, and a conversation that
  lists none is never read on a timer. A read that fails is shown with Try again
  and withdrawn by the next that succeeds.
- **A message sent as the server starts a turn.** A send refused with
  `ERR_CONVERSATION_TURN_RUNNING` is held when the conversation lists a task or
  its latest turn tells of one: it is drawn below the reply, the turn is
  followed, and the message is sent when that turn ends, continuing the branch
  from there, whichever conversation is shown by then. When the branch cannot be read as the turn ends, it waits until Try again has read it. It stays held until a send
  of it is admitted: one whose answer is lost is repeated under the same
  `idempotency-key`, so it starts one turn. It waits out an approval the turn asks
  for, and is lost if the page is left first. One message waits per conversation:
  while it does, the message box does not send, Edit and Regenerate are not
  offered, branch switching and Continue are disabled, and another send refused this way goes back to the
  draft with its error. A refusal where nothing tells of a
  task is shown as an error.
- **A send that fails after the viewer switched away.** The text and files go back
  into that conversation's draft, and the error, with Try again, is shown when it
  is opened.

## Opening a conversation

Opening one reads its summary and its latest branch, newest entries first, and
draws them from the root down; the pages above are read as the transcript
needs them (see [scrolling](#scrolling)). When the summary says its
turn is still `running`, that turn's entries are set aside and its events are
read from the start as the live turn — so its text is drawn once and continues as
it arrives — and the branch is read again when the turn ends. A tool result the
resumed turn delivers for a call a stored entry already holds is added to that
entry. When a turn's events are gone (`ERR_CONVERSATION_TURN_NOT_FOUND`), the
branch is read again instead.

A turn that ended waiting for approval shows after a reload as approval cards on
the entry holding the calls; once every pending request has a decision, one
`POST /turns` carries the `approvals` with `parent` that entry.

## Parallel conversations

A turn runs on the server whichever conversation is shown, so several conversations
run at once. Switching to another closes the event stream of the one left and
nothing else: its turn keeps running, the page keeps reading its events without
drawing them until it ends (so its `invalidates` are announced), and opening that
conversation again tails it from the start. A write to the shown conversation's
own address reads it again in place, the transcript staying drawn until the new
data arrives. What was in flight for the conversation left — a message
being started, a branch being read after a turn ended, an earlier page, a frame
already received — is dropped when it arrives and never touches the conversation
shown, nor shows a failure in it. A message being started when the viewer
switches away is still admitted by the server, its `invalidates` announced, and the
address left as the viewer set it.

Each conversation keeps its own draft — the text and the attached files — for as
long as the page is open: switching away and back restores it, a new
conversation that has no id yet has a draft of its own, and the draft moves to
the conversation's id when its first message is sent. An upload continues after
the viewer switches away and lands in the draft of the conversation it was
chosen in.

## The latest conversation

With `conversation: "latest"` the chat reads
`GET <basePath>/conversations?archived=false&sort=-updatedAt&limit=1` once, as it
comes into view, and opens the conversation it answers, or stays on a new one
when there is none. The read goes through `host.fetch`, so it waits for the
embedding page's token and for a visitor claim under way. Where the application
declares `visitor` and nobody has been issued a token yet, nothing is read: the
chat starts new, and viewing it issues nothing.

Until the read answers, the message box takes text and sends nothing, and what
was typed or attached goes with the conversation that opens. A read that fails is
shown with Try again, never replaced by a new conversation on its own.
`chat.newConversation` chooses a new one instead, during the read or after its
failure; the choice is held in memory until the first message, and the next
load reads the latest again, which is then that one.

## Attachments under a token

A browser loads media by address and cannot send `Authorization`. While the page
holds a token (the embedding page's, or a visitor's, see
[embedding](embedding.md)), the renderer fetches attachments itself:

- images, audio and video are fetched as they come within a viewport of the
  screen, drawn from object URLs, and released when nothing draws them any more.
  Each is drawn by the media type its part declares: a type of another kind than
  the one drawn becomes `application/octet-stream`, and an SVG is drawn from a
  `data:` URL, whose origin is its own;
- a file is fetched when it is followed and saved to disk under its name, never
  opened as a page; the viewer's download saves the picture the same way;
- a fetch that fails is drawn in place as an error node.

Uploads carry the credential too. A page holding no token, one signed in by
cookie included, uses plain addresses.

An image a message's Markdown names is fetched the same way only when its
address, resolved as the browser resolves it, is an attachment of this endpoint:
`<basePath>/conversations/<id>/attachments/<id>` on this origin. One request
serves the picture however often it is drawn. While it is read the image shows
its alt text; where the read fails, the alt text stands in its place and the
address and the error code are reported in the browser console. Every other
address a message names is loaded by address, without the credential, because a
model may have chosen it. So an image served by another protected route is not
drawn from Markdown: have the tool return it as media, and the endpoint stores
it as an attachment the chat draws.

## Following the page

A node whose `conversation` names a parameter shows the conversation its
address holds in that parameter (`host.location`'s query):

- absent or empty is a new conversation; a present id is opened as above;
- the first admitted `POST /turns` of a new conversation writes its id into the
  parameter with `host.navigate(…, { replace: true })`, so the history entry is
  replaced and the chat, finding the address already names what it shows, does
  not open it again;
- a changed parameter — a link, back, forward — opens the conversation it names,
  or an empty one; the turn of the conversation left runs on, as under
  [parallel conversations](#parallel-conversations);
- a conversation that cannot be opened (`ERR_CONVERSATION_NOT_FOUND`, or any
  failure) is drawn in place as an error node with its code and detail and Try
  again, the message box takes nothing, and the parameter is left as it is.

With `conversation: "latest"` the chat opens the caller's most recent
conversation (see [the latest conversation](#the-latest-conversation)).

With `conversation: null` the choice lives in memory, and a reload starts a new
conversation. `chat.newConversation` shows an empty chat, and its first message
creates the conversation; the header `ui` draws when none is written offers that
command, since no address does. The list of past conversations is not the chat's: a page draws
it as a listing beside the chat, and the transcript is exported or copied as
Markdown by the header's commands.

The node's `invalidates` are resolved over the root `conversation` (`{ id }`) and
announced with `host.notifyChanged`, as a mutation's are: when a send is admitted
(a `2xx` of `POST /turns`, in a new or an existing conversation) and when a turn
the page started or followed ends, whatever its reason. A listing of the
conversations, or a query of one, at an invalidated path reads again.

## When something goes wrong

- A send refused with `401`, or failing with `ERR_UI_HOST_TOKEN_UNAVAILABLE`,
  puts the message and its files back into the draft, with the error and Try
  again. A regenerated reply has nothing to put back.
- A refused request (`data.issues`) is worded with the same validation texts a
  form's findings are; any other problem is shown as an error node with its
  `code` and `detail`, and a problem without a `code` falls back to
  `ERR_UI_UNAUTHORIZED`, `ERR_UI_FORBIDDEN` or `ERR_UI_REQUEST_FAILED`. A
  `2xx` body the contract refuses is `ERR_UI_RESPONSE_INVALID`. A failed send
  offers Try again, which repeats the send under the same `idempotency-key`, so
  the endpoint starts one turn; a key the endpoint refused as spent (a `409`, or
  `ERR_IDEMPOTENCY_KEY_CONFLICT`) is replaced by a new one. A refusal of the
  [message context](#message-context) alone is not shown.
- An `error` event is shown in place with its code.
- A dropped event stream is reopened with `Last-Event-ID` set to the last
  frame's `id`, after a growing pause, and again while frames keep arriving; if
  it cannot be reopened the viewer is told and offered Try again. An event or a
  part of a type this renderer does not know is ignored.

## Tool calls

A call is a card naming the tool: "Running…" until it is answered, "Failed" when
the answer is an error, and "Interrupted" when it was stored without an answer and
no turn runs (never on an entry still waiting for a decision). A call that was
denied is not marked as failed. Cards are told apart by their place, so two calls
sharing an id each show their own result. A reply's text calls are cards like any
other, and their results draw no message of their own.

## Subagents

A call that started a subagent run holds the run's steps between its arguments and
its result, drawn as a reply is, a run inside a run as a card among them.

- The card opens by itself while the run works and folds once the call is
  answered, unless the viewer opened or closed it.
- While the turn runs the steps are drawn from its events. Afterwards they are
  read when the card is opened, from
  `<basePath>/conversations/<id>/subagent-runs/<run id>/entries`, every page of
  it, under the same host `fetch` as the rest of the chat.
- A read that fails shows the error and Try again in the card.
- `show.toolDetail: false` leaves the card its name and status; `show.reasoning`
  covers the steps' reasoning.
- The Markdown export holds the call and its answer, not the steps.

An endpoint that reports no subagent run draws ordinary cards.

## Styling

Every drawn element is a `chat-…` [part](styling.md#chat), styled by both
built-in themes from the existing design tokens alone.

## Invalidation

The chat reads its open conversation at `<basePath>/conversations/<id>`. A write
announced for exactly that path (a rename or a delete from a call or a
listing elsewhere on the page, see [invalidation](urls.md#invalidation)) reads
the conversation again while no turn is running in it; a conversation that is
gone is drawn in place as its error.

## The picture viewer

Pressing a thumbnail in the transcript opens a full-screen viewer over every
picture of the conversation loaded so far — the stored entries and the turn being
written, in transcript order — at the one pressed; pressing one in the message
box or the edit form views the pictures attached there. It is the renderer's own
`MediaViewer`, drawn with the `Dialog` control (modal, the focus kept inside it
and returned to the thumbnail when it closes), so other screens can use it.

- Previous and next buttons (wrapping), the arrow keys and a swipe step through the
  pictures, with `1 of 3` shown; a single picture has none of these.
- Zoom out, reset and zoom in buttons, `-`, `0` and `+`, the wheel and a pinch
  (about the pointer), and a double click that toggles the zoom. A zoomed picture is
  dragged to pan, held within its bounds; the zoom starts fitted on every picture.
- A link to the original, Escape or the close button to leave.

Its texts are `ui`'s `mediaViewer`, `mediaPrevious`, `mediaNext`, `mediaPosition`,
`mediaZoomIn`, `mediaZoomOut`, `mediaZoomReset` and `mediaDownload`; each picture is
named by its file name.
