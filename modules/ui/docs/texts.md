# Texts and translation

Every text a screen shows is a [`Text`](https://telo.run/docs/extend/text-records),
written in the language its module declares with `lang:` — so a renderer with a
translator can show it in the language a request asks for, and `telo check`
judges each one where it is written.

## What is a text

| Where | Typed |
| --- | --- |
| a node's `text`, `badge`, link `text`, `alt`, a value's `text`, a list's `heading`, a column's `header` | `Ui.BoundText` |
| an enablement rule's `message`, a call's `confirm` | `Ui.BoundText`, not empty |
| a call's `label`, a form's `onSubmit.label`, a table layout column's `header`, a group's `label` and `description`, a preset's `label` | `Text`, formatted with no values |
| a model's `title`, `description` and the `title` of an enumeration's `const` branch | the schema's own texts |

A `Text` formatted with no values may not name a placeholder: `Hello {$name}` as
a call's label is refused by `telo check`.

## A text over data

`Ui.BoundText` is a `Text`, or `{ text, values }` — a text with placeholders and
the [expressions](conditions.md) that fill them,
evaluated in the browser over the roots in scope:

```yaml
- kind: Ui.Text
  text:
    text: { plural: n, cases: { one: "{$n} unpaid invoice", other: "{$n} unpaid invoices" } }
    values: { n: !cel "data.unpaid" }
```

The page composes the sentence, so a translation picks the right plural form for
the number the browser reads — "3 nieopłacone faktury", "5 nieopłaconych faktur"
— and the backend never assembles words. Every placeholder must be bound by
`values` and every plural selector must read a number; a missing one is refused
by `telo check`, and `values` binds nothing the text does not name.

## `ui`'s own texts

What a renderer draws on its own — "Loading…", "Save", a pager's
"1–25 of 340", each validation message — and what `ui` fills in for you — a
query view's `loading`, a listing's `empty` — are `ui`'s own texts. They are
declared by key in `ui`'s `Telo.KeyedTranslations` document `Translations`,
which declares the kind `Ui.Translations`: each key with its English wording
and the values it is formatted with. An application writes nothing to show
them in English.

`ui` ships them translated, one exported `Ui.Translations` per language:

| Language | Resource |
| --- | --- |
| Chinese (`zh`) | `Ui.chineseTranslations` |
| Dutch (`nl`) | `Ui.dutchTranslations` |
| French (`fr`) | `Ui.frenchTranslations` |
| German (`de`) | `Ui.germanTranslations` |
| Hindi (`hi`) | `Ui.hindiTranslations` |
| Italian (`it`) | `Ui.italianTranslations` |
| Japanese (`ja`) | `Ui.japaneseTranslations` |
| Korean (`ko`) | `Ui.koreanTranslations` |
| Polish (`pl`) | `Ui.polishTranslations` |
| Portuguese (`pt`) | `Ui.portugueseTranslations` |
| Russian (`ru`) | `Ui.russianTranslations` |
| Spanish (`es`) | `Ui.spanishTranslations` |
| Turkish (`tr`) | `Ui.turkishTranslations` |
| Ukrainian (`uk`) | `Ui.ukrainianTranslations` |

An application lists the languages it serves in its `translations:` block. To
change a wording, list a `Ui.Translations` of your own after the shipped one:
only the keys it names change, and no text the author wrote is touched — an
author's own "Save" stays as it is. One in `lang: en` changes the English
wording.

```yaml
kind: Telo.Application
metadata: { name: Invoices, version: 1.0.0 }
lang: en
imports: { Ui: oci://ghcr.io/telorun/ui@0.9.0 }
translations:
  catalogs:
    - !ref Ui.polishTranslations
    - !ref wording
---
kind: Ui.Translations
metadata: { name: wording }
lang: pl
messages:
  save: Zachowaj
```

A key the declaration does not have, a placeholder outside its key's values and
a plural case the catalog's language does not have are refused by
`telo check`. A key nothing translates into a served language is shown in
English, and `telo check` warns `MESSAGE_TRANSLATION_MISSING` for it at the
Application's `translations` key, per language and keyed set, before the app
runs.

`modules/ui/tests/translations.yaml` is `ui`'s completeness proof: an application
listing all fourteen shipped catalogs, on which `telo check` reports no
`MESSAGE_TRANSLATION_MISSING`. Do the same for a library of your own: keep a
fixture application that lists every translation you ship.

A kind showing these texts names the set with `x-telo-text-keys` on its
schema root: `Ui.Listing` and `Ui.Chat`, which fill `empty` and the default
header's `chatNewConversation` and `chatExport`, name `[Self.Translations]` (a query view's `loading` is
filled by `ui` too), and a renderer's application names `[Ui.Translations]` to
receive the messages of every served language.

| Key | English |
| --- | --- |
| `loading` | Loading… |
| `noRows` | No rows. |
| `nothingFound` | Nothing found. |
| `save` | Save |
| `saving` | Saving… |
| `retry` | Try again |
| `cancel` | Cancel |
| `close` | Close |
| `newRecord` | New |
| `create` | Create |
| `edit` | Edit |
| `delete` | Delete |
| `deleteRowQuestion` | Delete this row? |
| `deleteRowDetail` | This cannot be undone. |
| `previousPage` | Previous page |
| `pagerRange` | {$first}–{$last} of {$total} |
| `pagerEmpty` | 0 of {$total} |
| `nextPage` | Next page |
| `loadMore` | Load more |
| `moveTo` | Move to |
| `valueCount` | {$label} ({$count}) — a value offered with how many records hold it |
| `valueMember` | {$name}: {$value} — one member of a record, or one entry of a map, drawn as text |
| `valueSeparator` | `, ` — between the parts of a value drawn as one line |
| `valueMore` | +{$count} more — ends a value drawn as text when parts are left out, counting them |
| `yes` | Yes |
| `no` | No |
| `none` | None |
| `any` | Any |
| `select` | Select… |
| `choose` | Choose… |
| `more` | More |
| `menu` | Menu |
| `siteNavigation` | Site |
| `collapseNavigation` | Collapse navigation |
| `expandNavigation` | Expand navigation |
| `toaster` | Notifications — names the region holding the toasts |
| `search` | Search {$label} |
| `remove` | Remove {$label} |
| `clear` | Clear {$label} |
| `filters` | Filters |
| `addFilter` | Add filter |
| `apply` | Apply |
| `reset` | Reset |
| `done` | Done |
| `presets` | Presets |
| `operatorEq` | is |
| `operatorContains` | contains |
| `operatorGt` | after |
| `operatorGte` | from |
| `operatorLt` | before |
| `operatorLte` | to |
| `operatorIn` | one of |
| `operatorAbsent` | not set |
| `filterControl` | {$label} {$operator} |
| `filterChip` | {$label} {$operator} {$value} |
| `filterGroupSummary` | {$label}: {$summary} |
| `rangeFrom` | From |
| `rangeTo` | To |
| `rangeStartsAfterEnd` | Must not start after it ends |
| `rangeLongerThanDays` | `one`: Longer than {$count} day; `other`: Longer than {$count} days — plural over `count` |
| `rangeLongerThanWeeks` | `one`: Longer than {$count} week; `other`: Longer than {$count} weeks — plural over `count` |
| `rangeLongerThanMonths` | `one`: Longer than {$count} month; `other`: Longer than {$count} months — plural over `count` |
| `rangeLongerThanQuarters` | `one`: Longer than {$count} quarter; `other`: Longer than {$count} quarters — plural over `count` |
| `rangeLongerThanYears` | `one`: Longer than {$count} year; `other`: Longer than {$count} years — plural over `count` |
| `allPresets` | All presets |
| `findPreset` | Find a preset |
| `pinPreset` | Pin {$label} |
| `unpinPreset` | Unpin {$label} |
| `defaultPreset` | Default |
| `makeDefaultPreset` | Make default |
| `resetDefaultPreset` | Reset default |
| `presetTooLong` | Longer than the longest range allowed |
| `presetOpenEnded` | Needs both a start and an end |
| `presetEmpty` | Holds no day |
| `previousRange` | Previous period |
| `nextRange` | Next period |
| `previousMonth` | Previous month |
| `nextMonth` | Next month |
| `openCalendar` | Open calendar |
| `weekNumber` | W{$week} |
| `rangeAnyTime` | Any time |
| `notFound` | Not found |
| `noPageAt` | This application has no page at {$path}. |
| `unsavedQuestion` | Discard unsaved changes? |
| `unsavedDetail` | What you entered has not been saved. |
| `discard` | Discard |
| `keepEditing` | Keep editing |
| `requestUnauthorized` | You are not signed in, or your session has ended. |
| `requestForbidden` | You are not allowed to do this. |
| `requestPreconditionFailed` | The record was changed by someone else. Review it and save again. |
| `requestNotSent` | Not sent, because the change made before it was not confirmed. |
| `valueUnavailable` | Unavailable |
| `requestFailedStatus` | The request failed with status {$status}. |
| `requestFailed` | The request failed: {$reason} |
| `recordRefused` | The record was refused. |
| `answerNotJson` | The answer is not JSON. |
| `answerNotObject` | The answer is not a JSON object. |
| `answerNotModel` | The answer does not fit its model: {$detail} |
| `invalid` | Is not valid |
| `required` | Is required |
| `type` | Must be {$types} |
| `enum` | Must be one of: {$allowed} |
| `const` | Must be {$value} |
| `not` | Is not allowed |
| `anyOf` | Is not one of the allowed forms |
| `minLength` | `one`: Must be at least {$limit} character; `other`: Must be at least {$limit} characters — plural over `limit` |
| `maxLength` | `one`: Must be at most {$limit} character; `other`: Must be at most {$limit} characters — plural over `limit` |
| `pattern` | Is not in the expected format |
| `minimum` | Must be at least {$limit} |
| `maximum` | Must be at most {$limit} |
| `exclusiveMinimum` | Must be greater than {$limit} |
| `exclusiveMaximum` | Must be less than {$limit} |
| `multipleOf` | Must be a multiple of {$limit} |
| `minItems` | `one`: Must have at least {$limit} item; `other`: Must have at least {$limit} items — plural over `limit` |
| `maxItems` | `one`: Must have at most {$limit} item; `other`: Must have at most {$limit} items — plural over `limit` |
| `uniqueItems` | Must not repeat an item |
| `minProperties` | `one`: Must have at least {$limit} entry; `other`: Must have at least {$limit} entries — plural over `limit` |
| `maxProperties` | `one`: Must have at most {$limit} entry; `other`: Must have at most {$limit} entries — plural over `limit` |
| `format` | Is not a valid {$format} |
| `additionalProperties` | Is not expected here |
| `propertyNames` | Has a name that is not allowed: {$propertyName} |
| `maxBytes` | {$name} is larger than {$limit}. |
| `mediaTypes` | {$name} is not one of: {$allowed}. |
| `chatMessage` | Message |
| `chatComposerHint` | Enter to send, Shift+Enter for a new line |
| `chatSend` | Send |
| `chatStop` | Stop |
| `chatAttach` | Attach files |
| `chatDropFiles` | Drop files to attach |
| `chatTranscript` | Conversation |
| `chatStarters` | Suggested prompts |
| `chatEmpty` | Send a message to start the conversation. |
| `chatYou` | You |
| `chatAssistant` | Assistant |
| `chatCopy` | Copy message |
| `chatCopied` | Copied |
| `chatCopyCode` | Copy code |
| `chatRegenerate` | Regenerate |
| `chatEditMessage` | Edit message |
| `chatResend` | Save and resend |
| `chatBranchPrevious` | Previous version |
| `chatBranchNext` | Next version |
| `chatBranchPosition` | {$position} of {$total} |
| `chatExport` | Export as Markdown |
| `chatNewConversation` | New conversation |
| `chatReasoning` | Reasoning |
| `chatThinking` | Thinking… |
| `chatShowDetails` | Show details |
| `chatHideDetails` | Hide details |
| `chatToolCall` | Tool: {$name} |
| `chatToolRunning` | Running… |
| `chatToolFailed` | Failed |
| `chatToolInterrupted` | Interrupted |
| `chatToolSteps` | Steps |
| `chatToolArguments` | Arguments |
| `chatToolResult` | Result |
| `chatTaskRunning` | Running in the background |
| `chatTaskCompleted` | Completed |
| `chatTaskFailed` | Failed |
| `chatTaskCancelled` | Cancelled |
| `chatTaskStop` | Stop |
| `chatTaskNotificationCompleted` | {$name} finished |
| `chatTaskNotificationFailed` | {$name} failed |
| `chatTaskNotificationCancelled` | {$name} was cancelled |
| `chatApprovalRequest` | Approval needed to run {$name} |
| `chatApprove` | Approve |
| `chatReject` | Reject |
| `chatRejectReason` | Reason (optional) |
| `chatApproved` | Approved |
| `chatRejected` | Rejected |
| `chatRejectedReason` | Rejected: {$reason} |
| `chatSources` | Sources |
| `chatRefusal` | Declined |
| `chatUsage` | Tokens: {$input} in, {$output} out |
| `chatUsageTotal` | Tokens: {$total} |
| `chatTurnLength` | The reply was cut off at the length limit. |
| `chatTurnContentFilter` | The reply was stopped by a content filter. |
| `chatTurnLimit` | The assistant stopped at its step limit. |
| `chatTurnApproval` | Waiting for your approval. |
| `chatTurnCancelled` | Stopped. |
| `chatTurnFailed` | The reply failed. |
| `chatContinue` | Continue |
| `chatReconnecting` | Reconnecting… |
| `chatReconnectFailed` | Could not reconnect. |
| `chatRetry` | Try again |
| `chatAnnounceStarted` | The assistant is replying. |
| `chatAnnounceDone` | The reply is complete. |
| `chatAttachments` | Attachments |
| `chatAttachmentRemove` | Remove {$name} |
| `chatAttachmentUploading` | Uploading {$name}: {$percent}% |
| `chatAttachmentFailed` | Uploading {$name} failed: {$reason} |
| `chatAttachmentTooLarge` | {$name} is larger than {$limit} |
| `chatAttachmentWrongType` | {$name} is not an accepted file type |
| `chatAttachmentTooMany` | Too many files. Limit per message: {$limit} |
| `chatAttachmentOpen` | Open {$name} |
| `chatLoadEarlier` | Load earlier messages |
| `mediaViewer` | Image viewer |
| `mediaPrevious` | Previous picture |
| `mediaNext` | Next picture |
| `mediaPosition` | {$position} of {$total} |
| `mediaZoomIn` | Zoom in |
| `mediaZoomOut` | Zoom out |
| `mediaZoomReset` | Reset zoom |
| `mediaDownload` | Download {$name} |
| `splitShow` | Show {$label} |
| `splitHide` | Hide {$label} |
| `rowActionsMenu` | Actions |
| `fileChoose` | Choose file |
| `fileChooseMultiple` | Choose files |
| `fileDrop` | Drop file here |
| `fileDropMultiple` | Drop files here |
| `fileRemove` | Remove {$name} |

`saving` is drawn while any write is awaited — beside a form's answer during an
[`autosave`](form.md#autosave) write, and on an inline field that is waiting —
and `retry` names the button that sends a failed autosave write again. Override them like any key, for one draft editor or the whole
application.

The keys from `invalid` to the end are the validation texts: what the
browser's own validation says of a keyword, and what a renderer says of each
issue of a 400 problem (`data.issues`, `{ pointer, keyword, params }`), so a
refusal the API finds reads as one the browser finds. Every keyword an
`Http.Api` issue may carry has one; an issue's `params` are its values —
`type`'s `types` from `type`, `enum`'s `allowed` from `allowedValues`, `const`'s
`value` from `allowedValue`, `multipleOf`'s `limit` from `multipleOf`, the
rest by their own names. `maxBytes` and `mediaTypes` are a
[file field](field-kinds.md#uifilefield)'s own: the browser refuses a picked
file with them, `{$name}` the file's name, `maxBytes`'s `{$limit}` the size
written by the renderer's size formatter and `mediaTypes`' `{$allowed}` the
field's media types joined by `, `.

`fileChoose` and `fileChooseMultiple` name a file field's button (the second
where it takes a list), `fileDrop` and `fileDropMultiple` the mark it shows
while files are dragged over the page, and `fileRemove` the button removing one
chosen file.

## What a renderer receives

A provided node carries each text as a **text record** —
`{ text, context, lang, computed }`, the same record a controller receives —
typed by the built-in `TextRecord` fragment; a `{ text, values }` text is the
record with `values` beside it, each value a binding; a text `ui` fills itself
is the keyed text `{ set: Ui.Translations, key }`, which a renderer shows as
that set's message for the key in the request's language. A model's title, description and enumeration labels are records
of language `und`: they are matched against a catalog by their words.

- Every `value` node, `list` column, table layout column, filter field and form or
  prompt field carries `labels: [{ value, label }]` — the label of each value an
  enumeration offers, `[]` when none — so a value is shown by its label while
  the value sent back is unchanged.
- Every field carries `description`: the property's description as a record,
  drawn as a hint, or `null`.
- A date range's presets carry each item's `label` as a record.

`SpecTranslator`, exported by [`@telorun/ui`](composite.md#for-a-renderers-controller-telorunui),
walks a provided node by `Ui.SpecNode` — never by a value's shape — and hands a
renderer each record to translate, so a renderer's controller replaces every
text without knowing where the vocabulary keeps one.
