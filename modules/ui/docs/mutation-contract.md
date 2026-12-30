# The mutation contract

What the URL of a [`Ui.Mutation`](mutation.md) must speak. Any operation that
answers this way can be run from a page — from a button, a row, a form's
`onSubmit` or its `autosave`.

## The request — `<method> <target>`

`method` is the mutation's `method` (`POST` by default, `PUT`, `PATCH` or
`DELETE`) and `<target>` its `url`, a [request target](nodes.md#addresses)
resolved over the record the call sends, `input`.

An input property is **consumed** when a `pathParams` or `queryParams` binding
is exactly `input.<property>`. A consumed property travels in the target, so
the body is the input model's remaining properties.

| Method | Body |
| --- | --- |
| `POST`, `PUT`, `PATCH` | `content-type: application/json`: each property that has a value, in the JSON type the model declares, minus the consumed ones. A property with no value is left out rather than sent as `null`, and so is a list with nothing in it. `multipart/form-data` instead when a property it carries is a file ([below](#files)) |
| `DELETE` | none. Every input property is consumed ([`UI_MUTATION_INPUT_UNSENT`](mutation.md#refused)), a file included |

The body is valid against the route's request schema, which is the input model
minus the consumed properties; the route's path parameters are the consumed
ones. Requests carry the page's same-origin credentials.

## Files

A property typed as a byte stream (`x-telo-type: { name: Telo.Stream, of:
Telo.Bytes }`) holds one file, and an `array` whose `items` are one holds
several — what a [file field](field-kinds.md#uifilefield) enters. When a
top-level property the body carries (one not consumed) is either, `ui` sets the
mutation's `contentType` to `multipart/form-data` and the body is
[RFC 7578](https://www.rfc-editor.org/rfc/rfc7578) form data, one part per
property, each part named by its property:

| Property value | Sent as |
| --- | --- |
| absent, null, or an empty list | no part |
| a file | a file part named by the property, carrying the file's name and its media type as Telo works it out (`application/octet-stream` when there is none) |
| a list of files or of scalars | repeated parts of the property's name, in list order |
| a string | a plain text part |
| any other value | one `application/json` part holding its JSON text |

A file is sent only at the top of the input: `inputModel` is marked
`x-telo-serializable: multipart/form-data`, so a byte stream anywhere else — in
an object property, inside a list of objects, or a stream of anything but
bytes — is `SCHEMA_NOT_SERIALIZABLE` at `inputModel`, naming the path to it
(`ERR_SCHEMA_NOT_SERIALIZABLE` when the mutation is created). A file read into
`url` — `pathParams` or `queryParams` — is `CEL_TYPE_ERROR`: a path or query
value is text.

A file's media type is the one its extension maps to in `ui`'s extension table
(`conformance/file-extensions.json`), else the type the browser reports, so a
`.csv` is sent as `text/csv` on every platform. The route reads the body as one
byte stream and decodes it itself — with a multipart decoder — picking parts by
`name`, which are the input model's property names as written; nothing checks
statically that the names it picks are the ones the page sends.

```yaml
- request:
    path: /import
    method: POST
    schema:
      body: { x-telo-type: { name: Telo.Stream, of: Telo.Bytes } }
  maxBodyBytes: 5300000
  handler: !ref importAccounts
  inputs: { body: !cel "request.body", contentType: !cel "request.headers['content-type']" }
```

What a file field checks in the browser — its `mediaTypes` and `maxBytes` — is
not what the server enforces. The route's `maxBodyBytes` and the decoder's
`maxPartBytes` / `maxTotalBytes` are the author's to set at least as high as
the field allows (every file at `maxBytes` times the model's `maxItems`, plus
the other parts and the framing); no declaration reaches both sides, so the two
are aligned by hand. A 400 whose issue points at `/body/<property>` marks that
property's field, as for JSON; any other issue is shown under the form.

There is no upload progress: the form or button shows its usual `submitting`
state until the answer, and a long upload holds the writes naming a path it
names, like any other write in flight. An `autosave` never sends files
([`UI_FORM_AUTOSAVE_FILE_UNSUPPORTED`](form.md#refused)), since it re-sends the
whole draft on every settled change.

## Preconditions

A server opts in to conditional writes by answering a read or a write of a
record with an `ETag`. The validator is kept while a node reading a request path
(its query left out) is mounted — a [`Ui.Query`](query.md), a form's edit page —
and sent while one is shown. The renderer keeps the `ETag` of the latest `GET`,
`PATCH` or `PUT` answer at that path, replaced by each answer and dropped with
the last node reading the path. A `PATCH`, `PUT` or `DELETE` to the path
carries it as `If-Match` only while at least one such node is shown: a node
out of sight keeps its record and its validator, but is not what the viewer is
acting on, so nothing is sent for it. Once one is shown again the record is
read again, and a write waits for that read and carries its `ETag`; a change
announced at the path while every such node is hidden drops the validator. A server
sending no `ETag` is sent no `If-Match` and behaves as it always did. Nothing is
declared in the manifest: a mutation whose url is a record's path is guarded
while that record is shown, and one whose target no node reads is not. A
`PATCH`, `PUT` or `DELETE` to a path whose read is in flight waits for that
read, and so does one held behind a write that announced its path, and carries
its `ETag`. A listing's read keeps none: its answer is a page of a collection,
not the record at any path.

**A form guards its own record.** A form started from a query
(`initialValues` over `data`) sends its `PATCH`, `PUT` or `DELETE` to the path
that query reads with the `ETag` of the read its values are based on, not the
latest one at the path, whether it is shown or hidden. A record read again moves
that `ETag` forward unless the server changed a field the viewer changed too;
the write is then refused, and so is one sending a change the form has not read
yet ([what a save is made against](form.md#what-it-starts-from)).
A button, a row action, a listing's delete, an inline field and a component keep
the rule above, and so does a form whose read had no `ETag` or that writes to
another path.

A refused precondition answers `412`. It draws the call's `failure` tree with the
problem's own `code` (`ERR_UI_PRECONDITION_FAILED` when it names none), the
inputs the person entered stay, and the path is announced as changed, so every
reader of it reads again and takes the new validator. Pressing again sends the
same inputs against the current record.

## The answer

| Status | Means | Shown |
| --- | --- | --- |
| any 2xx | done | the call's `result` tree, drawn from the body |
| 400 | the record was refused | on the fields, and the `failure` tree |
| 401, 403 | not allowed | the `failure` tree |
| 412 | the record changed since it was read ([below](#preconditions)) | the `failure` tree |
| anything else, or no answer at all | failed, its effect unknown: its paths are announced | the `failure` tree |
| not sent | held behind a write naming a common path that was refused or whose effect is unknown ([order](mutation.md#the-order-writes-are-sent-in)) | the `failure` tree, `code` `ERR_UI_REQUEST_NOT_SENT`, no `status` |

**A 2xx body** is a JSON object valid against `outputModel`. It is read only
when something reads `result` — the call's `result` tree, an `onSuccess`
effect or an `invalidates` entry; a mutation whose answer nothing reads may
answer with anything, or with nothing, a 204 included. A body that is read and
is not a JSON object, that is empty, or that `outputModel` refuses, is a
failure with `code: ERR_UI_RESPONSE_INVALID`.

**Any other answer** may carry a problem body (RFC 9457, `application/problem+json`
— what an `Http.Api` answers every error with), whose `code` and `detail` the
`failure` tree reads as `error.code` and `error.message` beside `error.status`.
Without a `code`, `code` is `ERR_UI_UNAUTHORIZED` for a 401, `ERR_UI_FORBIDDEN`
for a 403, `ERR_UI_PRECONDITION_FAILED` for a 412 and `ERR_UI_REQUEST_FAILED`
otherwise; without a `detail`, `message`
is `ui`'s own text for the status. With no answer at all `status` is
absent and `code` is `ERR_UI_REQUEST_FAILED`. A write not sent has no `status`,
`code` `ERR_UI_REQUEST_NOT_SENT` and `ui`'s `requestNotSent` text as `message`.

**A 400** is the validation problem
[a collection answers with](https://hub.telo.run/module/oci/ghcr.io/telorun/data-model/), its findings
in `data.issues`:

```json
{
  "type": "about:blank",
  "title": "Bad Request",
  "status": 400,
  "detail": "The request is not valid.",
  "code": "ERR_INPUT_INVALID",
  "data": { "issues": [ { "pointer": "/body/month", "keyword": "pattern", "params": { "pattern": "^[0-9]{4}-[0-9]{2}$" } } ] }
}
```

An issue whose `pointer` names a shown field's property as its first segment
after `/body` marks that field, worded by the issue's `keyword` and `params`
in the page's language — with the text the browser's own validation shows for
that keyword ([`ui`'s own texts](texts.md#uis-own-texts)). Every other
issue is shown under the form, as its path and that text, and the `failure`
tree reads the problem's `code` and `detail`.

## One shape, named twice

The route and the mutation are written over the same two shapes — the route's
JSON body is the input model minus the consumed properties, its path parameters the
consumed ones — so the page cannot send what the route refuses or draw what it
does not answer:

```yaml
kind: Telo.JsonSchema
metadata: { name: ReportRequest }
schema:
  type: object
  required: [month]
  properties:
    month: { type: string, title: Month, pattern: "^[0-9]{4}-[0-9]{2}$" }
---
kind: Telo.JsonSchema
metadata: { name: ReportAnswer }
schema:
  type: object
  required: [files]
  properties:
    files:
      type: array
      items:
        type: object
        properties:
          name: { type: string, title: File }
          url: { type: string, title: Download, format: uri-reference }
---
kind: Http.Api
metadata: { name: reportsApi }
routes:
  - request:
      path: /reports
      method: POST
      schema:
        body:
          type: object
          required: [month]
          properties:
            month: { type: string, title: Month, pattern: "^[0-9]{4}-[0-9]{2}$" }
    handler: !ref generateReports
    inputs: !cel "request.body"
    returns:
      - status: 200
        content:
          application/json:
            schema:
              type: object
              required: [files]
              properties:
                files:
                  type: array
                  items:
                    type: object
                    properties:
                      name: { type: string, title: File }
                      url: { type: string, title: Download, format: uri-reference }
            body: !cel "result"
---
kind: Ui.Mutation
metadata: { name: generate }
inputModel: !ref ReportRequest
outputModel: !ref ReportAnswer
url: /api/reports
```

A button runs it and draws the answer:

```yaml
- kind: Ui.Button
  action:
    mutation: !ref generate
    inputs: { month: !cel "params.month" }
    label: Generate
    result:
      kind: Ui.List
      rows: !cel "result.files"
      columns:
        - content: { kind: Ui.Value, value: !cel "row.name" }
        - content: { kind: Ui.Value, value: !cel "row.url" }
```

## From bound inputs

A [call](mutation.md#calls) — a row's, a button's, an annotation's or a
layout's `move` — sends the same request, its input built from the data in
scope instead of a form: each input the call binds, a path that resolves to
nothing left out — and, where the call declares a `prompt`, each entry its
dialog collected, read as `prompt`. That input fills the mutation's `url`, so a
bound `id` that the url consumes goes in the path and leaves the body: renaming
a conversation from its row is `PATCH /api/chat/conversations/<id>` with
`{ title }`. A prompted entry may be consumed by the url too. A form's
`onSubmit` and `autosave` build their input from the form's `values` the same
way. The answer is read and drawn as the call's own: the `result` tree in place
of the row's button, the `failure` tree beside it; a 400 to a call that prompts
is shown on its dialog's fields, as a form's is.

## After a 2xx

The resolved `url` path, each resolved `invalidates` path and, in a listing, its
`basePath` and the record's own path `<basePath>/<key value>` are announced as
changed. A write with no answer, or answered with a status neither 2xx nor 4xx,
announces the same, but for an `invalidates` entry reading `result`, since its
effect is unknown. A `Ui.Query`, `Ui.Listing` or `Ui.Chat` whose request path —
resolved, encoded, app-relative, query excluded — equals an announced one reads
again. A form's write announces the same: `onSubmit` the mutation's, an
`autosave` its own url and `invalidates` after each acknowledged save, and a
record editor's default write the collection's `<basePath>` and
`<basePath>/<key value>`.
