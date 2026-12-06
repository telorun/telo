---
status: done
priority: medium
depends-on: []
packages: [modules/ui, modules/ui-react, modules/ui-react-radix, modules/ui-react-conformance, examples, docs/guides, apps/authoring-agent, apps/hub]
refinement: not-ready
---

# A file field in forms

## Problem

A page cannot send a file. Every `Ui.Mutation` sends its input as a JSON body, and no form control picks a file, so an API that takes an upload — a route whose body is a byte stream decoded by `Multipart.Decoder` — can only be reached from a terminal. `examples/streaming-export` shows it: its page lists the rows and links the download, but importing a CSV is a `curl -F file=@…` command, because the page has nothing to upload with.

The validation story has the same gap: a form cannot say "this field takes up to five CSV files of at most 1 MiB each" in a way the browser checks before sending.

## Constraints

- Field is NOT raw HTML form control;
- Multiple file upload support must be provided;
- Must have an option for dropzone-style file selection
- Must accept files dropped from the file system to the browser window

## Surface

**Added**
- `Ui.FileField` — a form or prompt field kind entering one file, or a list of files, into a property of the model.
- `Ui.FileField.display` — `button` (default) or `dropzone`, the field's look.
- `Ui.FileField.mediaTypes` — the media types the field accepts (`text/csv`, `image/*`, `*/*`; a `.csv`-style entry is `SCHEMA_VIOLATION`), checked in the browser.
- `Ui.FileField.maxBytes` — the largest file the field accepts, checked in the browser.
- `file` — the field-spec tag `ui` hands the renderer for a `Ui.FileField`, with members `property`, `label`, `description`, `labels`, `display`, `multiple`, `mediaTypes`, `maxBytes`.
- `Ui.MutationSpec.contentType` — `application/json`, `multipart/form-data`, or null for a `DELETE`; computed by `ui`.
- `FileInput` — a non-layer control of `ui_react_controls-7` drawing the file field in both looks.
- Parts `files`, `files-choose`, `files-dropzone`, `files-drop`, `file`, `file-name`, `file-size`, `file-remove` — `FileInput`'s theme-visible parts (with the existing `icon` sub-part, and `data-size` / `data-invalid` on `files`).
- `UI_FILE_PROPERTY_INVALID` / `ERR_UI_FILE_PROPERTY_INVALID` — a `Ui.FileField` over a property that is not a byte stream or a list of them.
- `UI_FORM_AUTOSAVE_FILE_UNSUPPORTED` / `ERR_UI_FORM_AUTOSAVE_FILE_UNSUPPORTED` — an `autosave` whose mutation's input holds a file.
- `UI_STATE_FIELD_NOT_KEPT` / `ERR_UI_STATE_FIELD_NOT_KEPT` — a form's `state.fields` or a filter bar's `policy.state.fields` naming a property that is never kept (a file, a list of files, a `writeOnly` property).
- Text keys `maxBytes`, `mediaTypes` (validation texts for a refused file, each with `{$name}`) and `fileChoose`, `fileChooseMultiple`, `fileDrop`, `fileDropMultiple`, `fileRemove` (the field's chrome).
- `modules/ui/conformance/file-admission.json` — vectors for which picked or dropped files a field admits and what it shows for the rest.
- `x-telo-serializable: multipart/form-data` — a schema slot allowing a live value only as a top-level byte stream or a top-level list of them.
- `modules/ui/conformance/file-extensions.json` — the closed extension-to-media-type table every renderer judges a file by, generated from a pinned `mime-db` (IANA-registered types only) with a `--check` mode; the same generator writes `ui-react`'s copy.
- `Ui.fileCardinality` / `Ui.neverKept` — exported functions judging a property: how many files it holds (`one` | `many` | null) and whether a record never keeps it.
- `modules/ui/conformance/file-cardinality.json`, `modules/ui/conformance/never-kept.json` — rows both functions, their TS twins and the analyzer's multipart-member test are held to.

**Changed**
- `Ui.Mutation` — sends `multipart/form-data` instead of JSON when its non-consumed input holds a byte-stream property.
- `state.fields` naming a `writeOnly` property — refused (`UI_STATE_FIELD_NOT_KEPT`) instead of silently not kept.
- `Ui.ObjectField.model` and `Ui.Mutation.inputModel` — refuse a nested file (`SCHEMA_NOT_SERIALIZABLE`).
- A plain CEL chain in a delegated slot — type-checked against the slot (`CEL_TYPE_ERROR`), so a file in `pathParams` or `queryParams` is refused.
- `UI_WRITE_SHAPE_MISMATCH` — refuses any file in a record-editor form, regardless of the collection's write shapes.
- `data-modal` — a confirmation's `surface` carries `data-modal="true"`; the window drop reads it to find the open modal.

## Impact

- **Performance:** None on the init loop, CEL or resolution; a page without a file field attaches no listener, and the controls bundle grows by one control.
- **Complexity:** one field kind, one control with eight parts every theme styles, one computed spec member, three diagnostic codes with kernel twins, a renderer-owned window-drop listener with its own target rule, an admission rule with its vectors, a generated extension table with its generator, seven texts in fifteen languages, and a media-type matcher shared with the chat — in `ui`, `ui-react` and `ui-react-radix`, Node only.

## Solution

How established systems do it: HTML has `<input type="file">` with `accept` and `multiple`, and a form with a file input is sent as `multipart/form-data` (RFC 7578), each field a part named by its property, the file part carrying its file name and media type. OpenAPI describes such a body as an object whose file property is binary, with arrays sent as repeated parts. Admin frameworks (react-admin's `FileInput`, Django's `FileField`) are a field kind over that pairing: the field says it takes a file, the submit encoding follows from the fields. Telo follows the same split; it departs only in taking cardinality from the model rather than a `multiple` attribute.

### The model decides; the field adds the browser checks

- A property typed as a byte stream (`x-telo-type: { name: Telo.Stream, of: Telo.Bytes }`) holds one file; an `array` property whose `items` are that type holds several. `minItems`, `maxItems` and `required` come from the model's validation profile, as for every list field. A single-file property replaces its file on a new pick; handed several files at once it takes none and shows the `maxItems` finding with limit 1.
- `Ui.FileField` extends `Ui.Field` (`property`, `group`, `visible`) and adds `display`, `mediaTypes` and `maxBytes`, allowed in a `Ui.Form` and a `Ui.Prompt` alike. A `Ui.FileField` over any other property is `UI_FILE_PROPERTY_INVALID`. A bare property name over a byte stream stays `UI_FIELD_UNSUPPORTED`, and an `Ui.InputField` over one `UI_FIELD_CONTROL_UNSUPPORTED`.
- `ui` derives the spec's `multiple` from the model (true for a list property); it is never authored.
- `mediaTypes` and `maxBytes` are checked in the browser only. The server enforces what it accepts: the route's `maxBodyBytes` and the decoder's `maxPartBytes` / `maxTotalBytes` are the author's to set at least as high, and the part names the handler selects are free strings matching the model's property names. The docs say both, and nothing checks either statically.

### Admission: what a picked or dropped file does

- A file's media type is worked out by Telo, not taken from the browser alone: the type its extension maps to in `modules/ui/conformance/file-extensions.json`, else the browser's non-empty `File.type`, else none — and a file with none is admitted, the server judging. So a `.csv` that Windows reports as `application/vnd.ms-excel`, or a platform reports as empty, is `text/csv` everywhere. The same type is the file part's `Content-Type`. `Ui.Chat`'s matcher uses the same lookup. The picker filter lists the media types and every extension the table maps to them; an entry mapping to none sets no filter.
- Each file of a pick or drop is checked in order — `mediaTypes`, then `maxBytes`, the first failure reported — and a file that fails never enters the value. Passing files are admitted until the model's `maxItems`; each passing file beyond it is refused under one `maxItems` finding. On a single-file property a passing file replaces the current one, and a failing file or a batch of several is refused with the previous file kept.
- The refusals are drawn where the field's findings are, after the model's, with `files` marked `data-invalid`, until the field's next pick, drop or removal, or until the form's values are replaced. They never block submit, since the value is valid. Sizes in `{$limit}` and `file-size` use the chat's existing size formatter, shared.
- Pinned by `modules/ui/conformance/file-admission.json`.

### What is sent

`ui` computes `Ui.MutationSpec.contentType`: `multipart/form-data` when a top-level, non-consumed property of the mutation's input is a byte stream or a list of them, else `application/json`, null for a `DELETE`. The renderer reads it and interprets no schema. The mutation contract gains the multipart row, one part per non-consumed top-level property:

| Property value | Sent as |
|---|---|
| absent, null, or an empty list | no part |
| a file | a file part named by the property, carrying the file's name and its media type as Telo works it out (`application/octet-stream` when there is none) |
| a list of files or of scalars | repeated parts of the property's name, in list order |
| a string | a plain text part |
| any other value | one `application/json` part holding its JSON text |

The route decodes the body itself with `Multipart.Decoder` and picks parts by `name`. A 400 whose issue points at `/body/<property>` marks that field, as for JSON; any other issue shows under the form.

A file is never kept: not in the address, not in a `state` store, and `initialValues` cannot hold one. `values.<property>` and `prompt.<property>` carry the picked files into `inputs` unchanged. "Never kept" is one predicate — a `writeOnly` property, a byte stream, a list of byte streams — and an explicit `state.fields` entry naming such a property, on a form or a filter bar, is `UI_STATE_FIELD_NOT_KEPT`; an omitted `fields` still skips them silently. An `autosave` whose mutation's input holds a file is `UI_FORM_AUTOSAVE_FILE_UNSUPPORTED`, because autosave re-sends the whole draft on every settled change.

What cannot be sent is refused by existing codes, and `ui`'s tests pin each: a file bound into `pathParams` or `queryParams` is `CEL_TYPE_ERROR`; a file under a `DELETE` is `UI_MUTATION_INPUT_UNSENT`; a file in a record-editor form is `UI_WRITE_SHAPE_MISMATCH`, regardless of the collection's write shapes.

There is no upload progress: the form shows its existing `submitting` state, and the docs say that a long upload holds the serial mutation queue.

### The control and the window drop

- `FileInput` is a non-layer control, so a theme can replace it alone. Its root `files` holds `files-choose` (the `button` look, carrying `fileChoose`, or `fileChooseMultiple` when `multiple`) or `files-dropzone` (the `dropzone` look, which also chooses when pressed), one `file` row per chosen file with `file-name`, `file-size` and `file-remove` (named by `fileRemove`), and `files-drop` (carrying `fileDrop`, or `fileDropMultiple`), drawn only while dragged files would land on this field. Which look is active is which part is drawn. Its value form is a list of files; its intent is `onChange(files)`, the whole new list. It joins `ui_react_controls-7`, since `ui-react` 0.20.0 published generation 6. `UiReact.defaultTheme` and `ui-react-radix` style every part, and `CheckTheme` reports each one a stylesheet misses as `part-unstyled`.
- A drop on a field goes to that field. The renderer, not a control, owns one document-level drag-and-drop listener for drops anywhere else while any file field is mounted. The eligible fields are the drawn file fields of the topmost interactive layer: the open modal's when one is open (an open prompt's field wins), otherwise the page's; a field hidden by `visible` is not eligible. The target is the eligible field focused or used last, else the first in document order, and it draws `files-drop` while files are dragged over the window. Only drags carrying files are handled, and a drop an element already took (as `Ui.Chat`'s) is left alone. While a file field is mounted, the browser's default of opening the dropped file is always prevented; with none mounted, nothing is intercepted.
- One media-type matcher (exact, `type/*`, `*/*`, over the type admission works out) serves both the file field and `Ui.Chat`'s pick-time checks. The field's findings use the validation texts keyed by keyword — the new `maxBytes` and `mediaTypes`, the existing `maxItems`, `minItems` and `required`; the chat keeps its own texts.

| Key | English source wording |
|---|---|
| `maxBytes` | `{$name} is larger than {$limit}.` |
| `mediaTypes` | `{$name} is not one of: {$allowed}.` |
| `fileChoose` | `Choose file` |
| `fileChooseMultiple` | `Choose files` |
| `fileDrop` | `Drop file here` |
| `fileDropMultiple` | `Drop files here` |
| `fileRemove` | `Remove {$name}` |

### First consumer

`examples/streaming-export` gains an import form on its page, above the rows: a dropzone over a `files` list of up to five CSV files of `name,plan` lines, the format the route already reads. Its handler joins every `files` part instead of reading `parts[0]`, its route gains `maxBodyBytes`, its export half is unchanged, and "What you'll see" and "Run it" drop the `curl` line. "Try this" step 1 keeps linking `tests/imports-a-csv.yaml`, which now posts two `files` parts. The picker, both looks, the prompt and the window drop are pinned in `ui-react`'s tests and `ui-react-conformance`'s scenes, since the examples suite drives no browser.

## Examples

Before — the only way to import:

```shell
$ curl -F file=@accounts.csv http://localhost:8080/api/import
{"imported":3}
```

After — a standalone application showing the whole surface: a dropzone form taking up to five CSV files with a plan, and a button whose prompt takes a single file with the default `button` look.

```yaml
kind: Telo.Application
metadata:
  name: AccountImport
  version: 1.0.0
lang: en
requires:
  telo: ">=0.133.0"
imports:
  Http: ../../modules/http-server
  Multipart: ../../modules/multipart
  Sql: ../../modules/sql
  SQLite: ../../modules/sqlite
  Run: ../../modules/run
  Ui: ../../modules/ui
  UiReact: ../../modules/ui-react
targets:
  - !ref migrate
  - !ref server
  - name: openUi
    invoke: { kind: Telo.OpenUrl }
    inputs:
      url: !cel "resources.site != null ? resources.site.url : resources.server.status.localUrl"
ports: { http: { env: PORT, protocol: http, default: 8080 } }
needs:
  site: { kind: Telo.PublicUrl, optional: true, parameters: { port: http } }
  state: { kind: Telo.DurableDirectory }
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "resources.state.path.joinPath('accounts.db')"
---
kind: SQLite.Table
metadata: { name: accounts }
table: accounts
columns:
  name: { type: text, primaryKey: true }
  plan: { type: text, nullable: false }
---
kind: SQLite.Schema
metadata: { name: migrate }
connection: !ref db
tables: [!ref accounts]
---
# exec, query, uploadDecoder, insertRows and importAccounts are each used once
# but named: an inline declaration of an imported kind under a route handler
# fails at dispatch (ERR_RESOURCE_NOT_INVOKABLE), as in examples/streaming-export.
kind: Sql.Command
metadata: { name: exec }
connection: !ref db
---
kind: Run.Iteration
metadata: { name: insertRows }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [lines, plan]
    properties: { lines: { type: array, items: { type: string } }, plan: { type: string } }
collection: !cel "inputs.lines"
steps:
  - name: upsert
    invoke: !ref exec
    inputs:
      sql: "INSERT INTO accounts (name, plan) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET plan = excluded.plan"
      bindings: [!cel "item.trim()", !cel "inputs.plan"]
---
kind: Sql.Query
metadata: { name: query }
connection: !ref db
outputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    properties:
      rows:
        type: array
        items: { type: object, properties: { name: { type: string }, plan: { type: string } } }
---
# Named: the form's model and the mutation's input are one shape.
kind: Telo.JsonSchema
metadata: { name: ImportRequest }
schema:
  type: object
  required: [files, plan]
  properties:
    files:
      type: array
      title: CSV files
      minItems: 1
      maxItems: 5
      items: { x-telo-type: { name: Telo.Stream, of: Telo.Bytes } }
    plan: { type: string, title: Plan, enum: [free, pro, team] }
---
# Named: the form and the button both send it.
kind: Ui.Mutation
metadata: { name: importMutation }
inputModel: !ref ImportRequest
outputModel:
  kind: Telo.JsonSchema
  schema: { type: object, required: [imported], properties: { imported: { type: integer } } }
url: /api/import
invalidates: [/api/accounts]
---
kind: Multipart.Decoder
metadata: { name: uploadDecoder }
---
kind: Telo.Sequence
metadata: { name: importAccounts }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [body, contentType]
    additionalProperties: false
    properties:
      body: { x-telo-type: { name: Telo.Stream, of: Telo.Bytes } }
      contentType: { type: string }
steps:
  - name: parts
    invoke: !ref uploadDecoder
    inputs:
      input: !cel "inputs.body"
      contentType: !cel "inputs.contentType"
      maxPartBytes: 1048576
  - name: lines
    invoke:
      kind: Telo.Value
      inputType:
        kind: Telo.JsonSchema
        schema: { type: object, required: [text], properties: { text: { type: string } } }
      value: !cel >-
        inputs.text.split('\n').filter(l, l.trim() != '')
    inputs:
      text: !cel >-
        steps.parts.result.parts.filter(p, has(p.name) && p.name == 'files').map(p, string(p.content)).join('\n')
  - name: store
    invoke: !ref insertRows
    inputs:
      lines: !cel "steps.lines.result"
      plan: !cel "string(steps.parts.result.parts.filter(p, has(p.name) && p.name == 'plan')[0].content)"
outputs:
  imported: !cel "size(steps.lines.result)"
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
openapi: { info: { title: Account import, version: 1.0.0 } }
mounts:
  - { path: /api, mount: !ref routes }
  - { path: /docs, mount: { kind: Http.Reference } }
  - path: /
    mount:
      kind: UiReact.App
      title: Account import
      theme: !ref UiReact.defaultTheme
      pages:
        - kind: Ui.Page
          path: /
          title: Accounts
          width: contained
          children:
            - { type: text, text: Import, style: title }
            - type: composite
              ref:
                kind: Ui.Form
                model: !ref ImportRequest
                fields:
                  - { kind: Ui.FileField, property: files, display: dropzone, mediaTypes: [text/csv], maxBytes: 1048576 }
                  - plan
                onSubmit:
                  mutation: !ref importMutation
                  inputs: { files: !cel "values.files", plan: !cel "values.plan" }
                  label: Import
                afterSubmit: again
            - type: button
              action:
                mutation: !ref importMutation
                inputs: { files: !cel "[prompt.file]", plan: free }
                label: Import one file on the free plan
                prompt:
                  kind: Ui.Prompt
                  model:
                    kind: Telo.JsonSchema
                    schema:
                      type: object
                      required: [file]
                      properties: { file: { title: CSV file, x-telo-type: { name: Telo.Stream, of: Telo.Bytes } } }
                  fields:
                    - { kind: Ui.FileField, property: file, mediaTypes: [text/csv], maxBytes: 1048576 }
            - { type: text, text: Rows, style: title }
            - type: query
              query:
                kind: Ui.Query
                model:
                  kind: Telo.JsonSchema
                  schema:
                    type: object
                    required: [accounts]
                    properties:
                      accounts:
                        type: array
                        items:
                          type: object
                          required: [name, plan]
                          properties: { name: { type: string, title: Name }, plan: { type: string, title: Plan } }
                reloadOn: [focus]
                url: /api/accounts
              content:
                - type: list
                  rows: !cel "data.accounts"
                  columns:
                    - { header: Name, value: !cel "row.name" }
                    - { header: Plan, value: !cel "row.plan" }
---
kind: Http.Api
metadata: { name: routes }
routes:
  - request:
      path: /import
      method: POST
      schema:
        body: { x-telo-type: { name: Telo.Stream, of: Telo.Bytes } }
    # Five files of at most 1 MiB, plus the plan part and framing.
    maxBodyBytes: 5300000
    handler: !ref importAccounts
    inputs:
      body: !cel "request.body"
      contentType: !cel "request.headers['content-type']"
    returns:
      - status: 200
        content:
          application/json:
            body: { imported: !cel "result.imported" }
    catches:
      - when: !cel "error.code == 'ERR_MULTIPART_MALFORMED'"
        status: 400
        content:
          application/problem+json:
            body: { code: !cel "error.code", detail: !cel "error.message" }
      - when: !cel "error.code == 'ERR_MULTIPART_LIMIT_EXCEEDED'"
        status: 413
        content:
          application/problem+json:
            body: { code: !cel "error.code", detail: !cel "error.message" }
  - request: { path: /accounts, method: GET }
    handler: !ref query
    inputs: { sql: "SELECT name, plan FROM accounts ORDER BY name", bindings: [] }
    returns:
      - status: 200
        content:
          application/json:
            body: { accounts: !cel "result.rows" }
```

What the page sends when two files are dropped anywhere on the window and `pro` is chosen:

```http
POST /api/import HTTP/1.1
Content-Type: multipart/form-data; boundary=telo7f3a

--telo7f3a
Content-Disposition: form-data; name="files"; filename="north.csv"
Content-Type: text/csv

ada
grace
--telo7f3a
Content-Disposition: form-data; name="files"; filename="south.csv"
Content-Type: text/csv

linus
--telo7f3a
Content-Disposition: form-data; name="plan"

pro
--telo7f3a--

HTTP/1.1 200 OK
Content-Type: application/json

{"imported":3}
```

The `Ui.MutationSpec` the renderer receives for `importMutation`. Before, it has no `contentType`, and every body is JSON:

```json
{
  "id": "importMutation",
  "schema": {
    "type": "object",
    "required": ["files", "plan"],
    "properties": {
      "files": { "type": "array", "title": "CSV files", "minItems": 1, "maxItems": 5, "items": { "x-telo-type": { "name": "Telo.Stream", "of": "Telo.Bytes" } } },
      "plan": { "type": "string", "title": "Plan", "enum": ["free", "pro", "team"] }
    }
  },
  "answer": { "type": "object", "required": ["imported"], "properties": { "imported": { "type": "integer" } } },
  "method": "POST",
  "url": { "path": "/api/import", "pathParams": {}, "queryParams": {} },
  "consumed": [],
  "invalidates": [{ "path": "/api/accounts", "pathParams": {}, "queryParams": {} }],
  "concurrency": "parallel"
}
```

After, `ui` adds the member it derived from `files`' items:

```json
{
  "id": "importMutation",
  "schema": {
    "type": "object",
    "required": ["files", "plan"],
    "properties": {
      "files": { "type": "array", "title": "CSV files", "minItems": 1, "maxItems": 5, "items": { "x-telo-type": { "name": "Telo.Stream", "of": "Telo.Bytes" } } },
      "plan": { "type": "string", "title": "Plan", "enum": ["free", "pro", "team"] }
    }
  },
  "answer": { "type": "object", "required": ["imported"], "properties": { "imported": { "type": "integer" } } },
  "method": "POST",
  "url": { "path": "/api/import", "pathParams": {}, "queryParams": {} },
  "consumed": [],
  "invalidates": [{ "path": "/api/accounts", "pathParams": {}, "queryParams": {} }],
  "concurrency": "parallel",
  "contentType": "multipart/form-data"
}
```

Refused in the browser, before anything is sent — with four files already chosen, dropping `logo.png`, a 2 MiB `big.csv`, `east.csv` and `west.csv` admits `east.csv`, refuses the rest, and shows under the field until the next pick, drop or removal:

```text
logo.png is not one of: text/csv.
big.csv is larger than 1 MB.
Must have at most 5 items
```

Refused by `telo check` — each a single change to the form above, checked on its own.

Entering the plan with a file field:

```yaml
fields:
  - { kind: Ui.FileField, property: files, display: dropzone, mediaTypes: [text/csv], maxBytes: 1048576 }
  - { kind: Ui.FileField, property: plan }
```

```shell
$ telo check ./telo.yaml
error UI_FILE_PROPERTY_INVALID  pages[0].children[1].ref.fields[1]: plan is a string; a file field enters a byte stream or a list of them
```

Keeping the files in the address:

```yaml
state: { key: import, address: true, fields: [files, plan] }
```

```shell
$ telo check ./telo.yaml
error UI_STATE_FIELD_NOT_KEPT  pages[0].children[1].ref.state.fields[0]: files is never kept, so it cannot be named in state.fields
```

Autosaving a draft that holds the files:

```yaml
autosave:
  mutation: { kind: Ui.Mutation, inputModel: !ref ImportRequest, method: PUT, url: /api/import }
  inputs: { files: !cel "values.files", plan: !cel "values.plan" }
```

```shell
$ telo check ./telo.yaml
error UI_FORM_AUTOSAVE_FILE_UNSUPPORTED  pages[0].children[1].ref.autosave: the mutation's input holds files, which autosave would re-send on every change; send them with onSubmit
```

## Decisions

- **No `encoding:` key on `Ui.Mutation`.** The model already states that a file is sent; a key would be a second spelling of that fact, and a forgotten one silently sends no file. The renderer reads the computed `contentType`.
- **No site rule for file mutations.** Binding a non-file into a file input is already a type error, and an optional file left unbound is a valid request.
- **Cardinality from the model, not a `multiple` key.** The model already says "list", and a key could only contradict it.
- **`display`, not `control`, and not a second kind.** On field kinds `control` is a `Ui.Control` judged by `Ui.controlFits`, and a dropzone is a look of one control. A `Ui.DropzoneField` would differ only by that value.
- **No bare-name derivation.** A derived field cannot carry `mediaTypes` or `maxBytes`, and a bare property name stays exactly `{ kind: Ui.InputField, property }`.
- **Limits on the field, aligned with the route by hand.** The route sees the body as one opaque stream, so no declaration reaches both sides.
- **Existing codes over new ones.** `UI_MUTATION_FILE_IN_URL` and `UI_FORM_FILE_UNSENDABLE` would repeat `CEL_TYPE_ERROR`, `UI_MUTATION_INPUT_UNSENT` and `UI_WRITE_SHAPE_MISMATCH`.
- **A new autosave code.** `UI_FORM_AUTOSAVE_NOT_IDEMPOTENT` is wrong for this case: a `PUT` carrying a file is idempotent.
- **"Never kept" refused for `writeOnly` too.** Files and `writeOnly` are one predicate; refusing only files would leave the same author mistake silent for the other half. Folding it into `UI_STATE_FIELD_UNKNOWN` would give one message two different fixes.
- **Looks and the drop mark are parts, not state attributes.** `CheckTheme` checks parts, so a theme cannot ship the dropzone look or the drop mark unstyled unnoticed.
- **Refused at admission, not kept and marked.** Keeping a refused file in the value would put field-only checks into the model's validation, cannot represent a multi-file drop on a single-file property, and makes the person remove each refused file by hand.
- **Telo's own extension table, not `.ext` entries or an `extensions` key.** Browsers report CSV as `application/vnd.ms-excel` or nothing depending on the platform; `.csv` entries would break what `mediaTypes` promises, and both alternatives make every author learn the quirk. Letting only an empty type pass would still refuse the mislabelled CSV.
- **No upload progress.** Progress would need a second request transport (the chat's), for an upload that travels with the submit.
- **Generation 7.** A generation may change until a release publishes it, and `ui-react` 0.20.0 published 6.
- **A nested file is refused through `x-telo-serializable: multipart/form-data`.** RFC 7578 and OpenAPI's multipart bodies make parts top-level, so a file is allowed only as a top-level byte stream or list of them. Refusing one field kind inside another would miss a nested file in a mutation's `inputModel`, which no field kind reads.
- **Plain-chain slot typing is fixed generically.** A plain CEL chain in a delegated slot was never checked against the slot, which would have let a file into `pathParams` pass; the analyzer now checks it for every kind rather than special-casing the file.
- **The multipart body is built by hand, not with FormData.** A JSON part carries no filename and the boundary is the renderer's.
- **`ui-react-radix` styles the file field and does not implement `FileInput`.** No Radix primitive fits a file picker, so the built-in draws it under the Radix theme, as it does the other entry controls.

## Steps

1. `ui`: `Ui.FileField` with its fit rule and twin, the `file` field spec, `Ui.MutationSpec.contentType`, the multipart row, the never-kept rule on the form and the filter bar and the autosave rule with their twins, the seven texts in every shipped translation, `file-admission.json`, and tests pinning the three new codes and the three existing ones above. Audit in-repo manifests for a `writeOnly` property named in `state.fields`.
2. `ui-react`: `FileInput` in the built-in set with its parts, states and vectors; the parts in the part list; the multipart encoder; admission held to `file-admission.json`; the window-drop listener; the shared media-type matcher and size formatter, the chat moved onto the extension lookup; the generated `file-extensions.json` with its `--check` run in CI. Scenes through the controls interpreter's `drop` step: one field, two fields with focus deciding, an open prompt, and a page with no field; every-part scenes drawing both looks, a chosen file and the drop mark.
3. `ui-react-radix`: styling of the file field's parts (the built-in `FileInput` draws it); `ui-react-conformance` runs the vectors against both sets, and `CheckTheme` passes on both themes.
4. `examples/streaming-export`: the form, `maxBodyBytes`, joining the `files` parts, the updated test and README; `telo release floor` on it.
5. Docs: `ui`'s field kinds, form, filters, state store, mutation contract and texts; `ui-react`'s controls ABI, styling and README; the authoring-agent primer and the `guide_build_ui` hub guide; a `docs/guides/what-you-get.md` entry for a file field with browser checks and window drop; release fragments for each unit, the `writeOnly` refusal written as `Added` describing the break.

## Verify

- `streaming-export`'s test posts two `files` parts and reads `imported` back.
- The example application passes `telo check`, the `[prompt.file]` binding included.
- `ui-react`'s tests: a dropzone field over a five-item list sends five repeated parts; a sixth passing file is refused with `maxItems` while five stay; a `.png` is refused with `mediaTypes`; a `.csv` reported as `application/vnd.ms-excel` or as empty is admitted and sent as `text/csv`; a refused file on a single-file field leaves the previous one, which a single-file property sends as one file part; refusals clear on the next removal and never block submit; a served spec carries `contentType: multipart/form-data` exactly when the input holds a file.
- `mediaTypes: [.csv]` fails `telo check` with `SCHEMA_VIOLATION`.
- The four window-drop scenes pass, and a drop with no file field mounted reaches the browser untouched.
- `CheckTheme` reports no `part-unstyled` for the eight parts on `UiReact.defaultTheme` and `ui-react-radix`'s theme.
- `telo check` reports the three refused cases above with their codes, `UI_STATE_FIELD_NOT_KEPT` for a `writeOnly` property in `state.fields`, and `CEL_TYPE_ERROR`, `UI_MUTATION_INPUT_UNSENT` and `UI_WRITE_SHAPE_MISMATCH` for the three unsendable cases.
