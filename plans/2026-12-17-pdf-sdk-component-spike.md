---
status: draft
priority: low
depends-on: []
packages: [modules/ui, modules/ui-react, modules/blob, modules/blob-fs, analyzer, kernel, connectors/pdf-net/sdk-pdf]
refinement: in-progress
---

# Edit PDFs in the browser: the `pdf-net/sdk-pdf` connector

## Problem

Check how we can incorporate https://sdk.pdf.net/docs/v1/guides/getting-started — how Telo can embed that package so that users can edit PDFs in the UI and save them via an API.

Today an application can serve and store PDF bytes (`Blob.Get`, `Blob.Put`, a streamed `Http.Api` body) but cannot draw an editor for them. Four gaps in Telo block it beyond the editor module itself:
- a component's `props` read only `row`, so a page at `/documents/{id}` cannot tell an editor which document to open;
- a component prop cannot be an address, so every author concatenates and encodes paths by hand;
- no blob write has a precondition, so two people saving one document silently lose one person's edits;
- a component library released outside Telo has no stated rule for how `Ui.Component` and `Ui.ComponentExport` grow, so a `ui` minor reaches it through same-major version reconciliation untested and can break it.

The editor module wraps closed-source, licensed code the vendor serves at run time, so it is a connector (in the connectors repository), not a standard-library module; Telo gains only the generic pieces.

## Constraints

None.

## Surface

**Added**
- module `SdkPdf` at `oci://ghcr.io/telorun/pdf-net/sdk-pdf`, in the connectors repository — the PDF editor.
- library variable `licenseKey` on `SdkPdf` — the vendor's public license key, 48 hex digits, required.
- kind `SdkPdf.Editor`, field `url` — places the editor; `url` is the document's address, a `Ui.RequestTarget`.
- browser entry `@telorun/sdk-pdf`, export `Editor`.
- host field `markUnsaved()` on the `ui_react-1` ABI — holds the page's leave guard while a component has unsaved work; returns the function that clears it.
- abstract `Blob.ConditionalStore` (extends `Blob.Store`) — a store that honours preconditions; its store method `putIfMatch(key, content, { contentType, ifMatch }, ctx)` resolving `{ status: stored, etag }` or `{ status: preconditionFailed }`, its `get`'s `found` carrying `etag`, and the guard `isConditionalBlobStore` from `@telorun/blob`.
- kind `Blob.ConditionalPut` — `Blob.Put`'s inputs plus a required `ifMatch`, its outputs plus `etag`; stores only while the blob holds that entity-tag.
- kind `Blob.ConditionalGet` — `Blob.Get`'s inputs, its outputs plus `etag`.
- `ERR_BLOB_PRECONDITION_FAILED` (`data: { key }`) — raised by `Blob.ConditionalPut` when the blob no longer holds `ifMatch`, or is absent.
- `BlobFs.ConditionalPut`, `BlobFs.ConditionalGet` — re-exported by `blob-fs`, whose store now implements the level.

**Changed**
- `Ui.Component.props` — a value reads the roots bound where the component is placed (`params`, `query`, `data`, `values`, `result`, `input`, `form`, `row`), each withheld where unbound, not only `row`.
- `Ui.ComponentExport.props` — a property declared as `Ui.RequestTarget` is delivered to the component resolved: the expanded, percent-encoded app-relative reference as a string, or nothing when it does not resolve.
- `x-telo-eval: delegated` — accepted on a `base:`-form child's own field, which is then forwarded unevaluated instead of evaluated at creation.
- `fill: true` on a node holding a component — the component gets a box stretched to the bottom of the page or surface body.
- `BlobFs.Store` — extends `Blob.ConditionalStore`; on disk each key is a directory `<root>/<h[0..2]>/<h[2..4]>/<h[4..64]>.g/` of numbered generation files whose header carries `etag`, a delete writes a tombstone generation, and a root in today's layout is read in place.

**Removed**
- None.

The editor's `Ui.ComponentExport` is internal to `SdkPdf` and not exported: `SdkPdf.Editor` is the only way to place it. The growth rule of the component surface is a documented promise of `ui`, not a name. The three routes and the upload form are a documented recipe, not surface. `Blob.Store` and `Blob.Put` / `Get` / `Head` / `Delete` are unchanged.

## Vocabulary

`+0 −0` — one widening.

- **`x-telo-eval: delegated` on a `base:`-form child's own field.** Today such a field is evaluated at creation, so it cannot hold an expression over a browser root.
  - **Need:** `SdkPdf.Editor.url: { path: "/api/documents/{id}", pathParams: { id: !cel "params.id" } }` — the child forwards `url` to the component unevaluated, which no creation-time field can do.
  - **Cheaper options:** existing vocabulary — a `base:` mapping is creation-time CEL and cannot carry a delegated value; a module — the eval mode of a field is the analyzer's and the kernel's, not a module's; replacing a term — nothing to replace; a template body instead of `base:` — loses the inherited `Ui.Component` controller the editor reuses.
  - **Future uses:** an `Acme.MapView` that `extends: Ui.Component` with `base:` and a `tiles: Ui.RequestTarget` field over `params`; a `base:` child of `Ui.Query` narrowing its `url` to one API's paths.
  - **Editor:** the field gets the control `Ui.Query.url` already gets from the schema-driven form, and completion over the placement roots from the existing `x-telo-context-from-referrer` reader; no new editor work, checked in Verify.

## Impact

**Performance:** none on a hot path; base blob operations are unchanged, and a `blob-fs` conditional put reads one header line and makes one hard link per commit, removing superseded generations best-effort afterwards.
**Complexity:** in Telo, a widened `Ui.Component` context and address props held to a stated growth rule by one fixture library, one host field, delegated fields through `base:` in the analyzer and kernel, and one blob capability level (an abstract, two operation kinds, one store method) with `blob-fs`'s generation-file commit, tombstones and old-layout reader; in the connectors repository, one module whose React component sits on a beta vendor API that changes with every vendor release, and the repository's first browser entry.

## Solution

### What the vendor package is

`@sdk-pdf/react` (MIT from 1.0.1, `react: ^19.0.0`) is a loader: `PdfProviders` fetches the SDK script and stylesheet from `https://cdn.sdk.pdf.net` at page load — always the newest release of the major — and reports each opened document to `https://license.sdk.pdf.net`. It cannot run offline. Saving yields PDF bytes only (`prepareDocument()` → `Uint8Array`); there is no export of field values or annotations as data. The renderer uses no StrictMode and sets no CSP, both of which the SDK needs.

The connector supports the Free and Business tiers. The Enterprise package carries the SDK inside a privately distributed package that cannot ship in a public artifact; an Enterprise customer builds and publishes their own copy.

### What an application writes

```yaml
kind: Telo.Application
metadata: { name: ContractDesk, version: 1.0.0 }
imports:
  Http: oci://ghcr.io/telorun/http-server
  Ui: oci://ghcr.io/telorun/ui
  UiReact: oci://ghcr.io/telorun/ui-react
  BlobFs: oci://ghcr.io/telorun/blob-fs
  Multipart: oci://ghcr.io/telorun/multipart
  Octet: oci://ghcr.io/telorun/octet-codec
  SdkPdf:
    source: oci://ghcr.io/telorun/pdf-net/sdk-pdf
    variables: { licenseKey: !cel "variables.pdfLicenseKey" }
ports: { http: { env: PORT, protocol: http, default: 8080 } }
variables:
  pdfLicenseKey: { env: PDF_LICENSE_KEY, type: string }
  documentRoot:
    env: DOCUMENT_ROOT
    type: string
    x-telo-type: { name: Telo.HostPath, entry: directory }
    default: data/documents
targets: [!ref server]
---
kind: BlobFs.Store
metadata: { name: documents }
root: !cel "variables.documentRoot"
---
kind: Http.Server
metadata: { name: server }
listen:
  port: !cel "ports.http"
contentTypeParsers:
  - { contentType: application/pdf, stream: true }
mounts:
  - { path: /api/documents, mount: !ref documentsApi }
  - path: /
    mount:
      kind: UiReact.App
      title: Contract desk
      theme: !ref UiReact.defaultTheme
      pages:
        - kind: Ui.Page
          path: /documents
          title: Upload a contract
          children:
            - type: composite
              ref:
                kind: Ui.Form
                model:
                  kind: Telo.JsonSchema
                  schema:
                    type: object
                    required: [file]
                    properties:
                      file: { title: Contract, x-telo-type: { name: Telo.Stream, of: Telo.Bytes } }
                fields:
                  - { kind: Ui.FileField, property: file, display: dropzone, mediaTypes: [application/pdf], maxBytes: 52428800 }
                onSubmit:
                  mutation:
                    kind: Ui.Mutation
                    inputModel:
                      kind: Telo.JsonSchema
                      schema:
                        type: object
                        required: [file]
                        properties:
                          file: { x-telo-type: { name: Telo.Stream, of: Telo.Bytes } }
                    outputModel:
                      kind: Telo.JsonSchema
                      schema: { type: object, required: [id], properties: { id: { type: string } } }
                    url: /api/documents
                  inputs: { file: !cel "values.file" }
                onSuccess:
                  - { kind: Ui.Navigate, href: { path: "/documents/{id}", pathParams: { id: !cel "result.id" } } }
        - kind: Ui.Page
          path: "/documents/{id}"
          title: Contract
          children:
            - type: composite
              fill: true
              ref:
                kind: SdkPdf.Editor
                url:
                  path: "/api/documents/{id}"
                  pathParams: { id: !cel "params.id" }
---
# POST creates a document under a fresh id; GET answers its bytes with their
# ETag; PUT replaces them only while the document still holds the ETag sent.
kind: Http.Api
metadata: { name: documentsApi }
routes:
  - request:
      path: /
      method: POST
      schema:
        body: { x-telo-type: { name: Telo.Stream, of: Telo.Bytes } }
    maxBodyBytes: 53477376            # the part bound plus room for the multipart envelope
    inputs:
      id: !cel "uuidv4()"
      body: !cel "request.body"
      contentType: !cel "request.headers['content-type']"
    handler:
      kind: Telo.Sequence
      inputs: { id: { type: string }, body: {}, contentType: { type: string } }
      steps:
        - name: part
          invoke: { kind: Multipart.ReadPart }
          inputs:
            input: !cel "inputs.body"
            contentType: !cel "inputs.contentType"
            name: file
            maxPartBytes: 52428800
        - name: stored
          invoke: { kind: BlobFs.Put, store: !ref documents }
          inputs:
            key: !interpolate "documents/${{ inputs.id }}"
            content: !cel "steps.part.result.content"
            contentType: application/pdf
            maxBytes: 52428800
      outputs: { id: !cel "inputs.id" }
    returns:
      - status: 201
        headers: { Location: !interpolate "/api/documents/${{ result.id }}" }
        content:
          application/json: { body: { id: !cel "result.id" } }
  - request: { path: "/{id}", method: GET }
    inputs: { key: !interpolate "documents/${{ request.params.id }}" }
    handler: { kind: BlobFs.ConditionalGet, store: !ref documents }
    returns:
      - status: 200
        mode: stream
        headers: { ETag: !cel "result.etag" }
        content:
          application/pdf: { encoder: { kind: Octet.Encoder } }
    catches:
      - { when: !cel "error.code == 'ERR_BLOB_NOT_FOUND'", status: 404 }
  - request:
      path: "/{id}"
      method: PUT
      schema:
        headers: { type: object, required: [if-match], properties: { if-match: { type: string } } }
        body: { x-telo-type: { name: Telo.Stream, of: Telo.Bytes } }
    maxBodyBytes: 52428800
    inputs:
      key: !interpolate "documents/${{ request.params.id }}"
      content: !cel "request.body"
      contentType: application/pdf
      maxBytes: 52428800
      ifMatch: !cel "request.headers['if-match']"
    handler: { kind: BlobFs.ConditionalPut, store: !ref documents }
    returns:
      - status: 204
        headers: { ETag: !cel "result.etag" }
    catches:
      - { when: !cel "error.code == 'ERR_BLOB_PRECONDITION_FAILED'", status: 412 }
```

`PDF_LICENSE_KEY` is a variable, not a secret: the key is public and ships to the browser. A trial key is a 48-hex key too and watermarks every document, saved bytes included. `If-Match` is one strong entity-tag: `*`, a list or a weak tag never matches.

### What the connector declares

```yaml
kind: Telo.Library
metadata:
  name: SdkPdf
  version: 0.1.0
  license: MIT
  repository: https://github.com/telorun/connectors
  categories: [Visualization]
  description: >-
    Edit PDF documents in the browser: open a document from your own API,
    change its text, annotations and form fields in place, and save it back
    with a precondition, so a concurrent change is refused instead of
    overwritten. Needs a license key from the vendor; the editing code is
    loaded from the vendor when the page opens.
imports:
  # bumped by `telo upgrade` to the first ui release carrying this plan's ui changes
  Ui: oci://ghcr.io/telorun/ui@0.22.0#sha256-79Gor_1kXUe-MLjwvdVCPZaABY0FCbYMyt2oslz2AfE
variables:
  licenseKey: { type: string, pattern: "^[0-9a-fA-F]{48}$", description: "The vendor's public license key; it ships to the browser." }
exports:
  kinds: [Editor]
  browser:
    - specifier: "@telorun/sdk-pdf"
      path: ./browser/editor.js
      source: ./nodejs/src/editor.tsx
      abi: ui_react-1
      external: [react, react/jsx-runtime, react-dom, "@telorun/ui-react"]
      exports: [Editor]
---
kind: Ui.ComponentExport
metadata: { name: editorComponent }
entry: "@telorun/sdk-pdf"
export: Editor
props:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    required: [licenseKey]
    properties:
      url: { $ref: "telo://Ui/RequestTarget" }
      licenseKey: { type: string }
---
kind: Telo.Definition
metadata:
  name: Editor
  description: >-
    Draws a PDF editor over the document at an address of your API: it opens
    the bytes, edits them in place and saves them back with their entity-tag.
    A save the document has moved past is refused and offered for download.
extends: Ui.Component
schema:
  type: object
  additionalProperties: false
  required: [url]
  x-telo-context:
    type: object
    properties:
      params: { x-telo-context-eval: delegated, x-telo-context-from-referrer: params, x-telo-context-withheld: an editor reads only the roots bound where it is placed }
      query: { x-telo-context-eval: delegated, x-telo-context-from-referrer: query, x-telo-context-withheld: an editor reads only the roots bound where it is placed }
      data: { x-telo-context-eval: delegated, x-telo-context-from-referrer: data, x-telo-context-withheld: an editor reads only the roots bound where it is placed }
      row: { x-telo-context-eval: delegated, x-telo-context-from-referrer: row, x-telo-context-withheld: an editor reads only the roots bound where it is placed }
  properties:
    url:
      $ref: "telo://Ui/RequestTarget"
      x-telo-eval: { mode: delegated, environment: Ui.Renderer }
base:
  component: !ref editorComponent
  props:
    url: !cel "self.url"
    licenseKey: !cel "variables.licenseKey"
```

### A component placed directly

The same widenings serve any component, with no module kind in between. Before, a page could hand a component only fixed values, so a record page could not say which record:

```yaml
kind: Ui.Page
metadata: { name: taskScreen }
path: "/tasks/{id}"
title: Task
children:
  - type: composite
    ref:
      kind: Ui.Component
      component: !ref Components.taskDesk
      props: { basePath: /api/tasks }      # params.id here was CEL_UNKNOWN_IDENTIFIER
```

After, a prop the export declares as `Ui.RequestTarget` takes an address over the page's roots and arrives resolved:

```yaml
kind: Ui.Page
metadata: { name: taskScreen }
path: "/tasks/{id}"
title: Task
children:
  - type: composite
    ref:
      kind: Ui.Component
      component: !ref Components.taskDesk
      props:
        task: { path: "/api/tasks/{id}", pathParams: { id: !cel "params.id" } }
        project: !cel "query.project"
```

A component author declares the prop and holds the leave guard:

```yaml
kind: Ui.ComponentExport
metadata: { name: taskDesk }
entry: "@acme/desk"
export: TaskDesk
props:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    properties:
      task: { $ref: "telo://Ui/RequestTarget" }
      project: { type: string }
```

```tsx
import { useEffect, useState } from "react";
import { useHost } from "@telorun/ui-react";

export function TaskDesk({ task, project }: { task?: string; project?: string }) {
  const host = useHost();
  const [note, setNote] = useState("");
  useEffect(() => (note ? host.markUnsaved() : undefined), [note !== ""]);
  if (!task) return <p>No task</p>;
  const save = async () => {
    const response = await host.fetch(host.href(task), { method: "PATCH", body: JSON.stringify({ note, project }) });
    if (response.ok) { setNote(""); host.notifyChanged(task); }
  };
  return <><textarea value={note} onChange={(event) => setNote(event.target.value)} /><button onClick={save}>Save note</button></>;
}
```

### What the editor does

- On mount it `GET`s `url` through `host.fetch(host.href(url))`, keeps the `ETag` and opens the bytes in the SDK's viewport under the editor content policy (text, annotations, form widgets edited inline).
- It draws one bar: Save (enabled while unsaved), Undo, Redo, and the tools select and add text. Nothing in the bar is configured from the manifest. Its texts are English, in the component's own words.
- While edits are unsaved it holds `host.markUnsaved()`, so navigating away asks first, as an unsaved form does.
- Save `PUT`s `prepareDocument()`'s bytes — always an incremental update, so digital signatures survive — with `If-Match`, keeps the new `ETag`, clears the unsaved mark and calls `host.notifyChanged` for the path.
- A `412` posts a `danger` toast and keeps the local edits: the bar offers "Download my version" (the SDK's `downloadDocument()`) beside Reload, Save is disabled until a Reload, and the unsaved mark stays held until a Reload or a successful save.
- Load failures are drawn inline in the editor's own box: no `url` or a `404` is "This document does not exist"; a body the SDK cannot open is "This file is not a PDF document"; a network failure or any other status is "The document could not be loaded" with the status and a Retry button.
- It fills its node under `fill: true`; otherwise it takes a fixed height from its own stylesheet.

On the wire:

```http
PUT /api/documents/0b7e5c1a-4f2d-4b8e-9a51-2c6f0e3d7a19 HTTP/1.1
Content-Type: application/pdf
If-Match: "7f3a91c2"

%PDF-1.7 …

HTTP/1.1 412 Precondition Failed
Content-Type: application/problem+json

{"status":412,"code":"ERR_BLOB_PRECONDITION_FAILED","detail":"The blob documents/0b7e5c1a-4f2d-4b8e-9a51-2c6f0e3d7a19 no longer holds the entity-tag the write was conditioned on."}
```

```http
PUT /api/documents/0b7e5c1a-4f2d-4b8e-9a51-2c6f0e3d7a19 HTTP/1.1
Content-Type: application/pdf

%PDF-1.7 …

HTTP/1.1 400 Bad Request
Content-Type: application/problem+json

{"status":400,"code":"ERR_INPUT_INVALID","data":{"issues":[{"pointer":"/headers/if-match","keyword":"required"}]}}
```

### The store contract a conditional backend implements

```ts
interface ConditionalBlobStore extends BlobStore {
  putIfMatch(key: string, content: AsyncIterable<Uint8Array>, options: { contentType: string; ifMatch: string }, invokeCtx: unknown):
    Promise<{ status: "stored"; etag: string } | { status: "preconditionFailed" }>;
  get(key: string, invokeCtx: unknown): Promise<{ status: "found"; etag: string; size: number; contentType: string; content: AsyncIterable<Uint8Array> } | { status: "absent" }>;
}
```

A backend offering it `extends: Blob.ConditionalStore`; one that does not is untouched and keeps working behind `Blob.Put` / `Get` / `Head` / `Delete`.

### Refused before anything runs

```console
$ telo check ./telo.yaml      # with pathParams: { id: !cel "params.nope" }
error  CEL_UNKNOWN_FIELD  params has no field 'nope' (the page path declares: id)

$ telo check ./telo.yaml      # with url: { path: "/api/documents/{id}" } and no pathParams
error  PATH_PARAMETER_UNBOUND  url: {id} has no entry in pathParams

$ telo check ./telo.yaml      # with the PUT handler { kind: BlobFs.ConditionalPut, store: !ref archive }, archive an S3.Store
error  REFERENCE_KIND_MISMATCH  store: S3.Store is not a Blob.ConditionalStore

$ telo check ./telo.yaml      # with variables: { licenseKey: trial } written in the import
error  SCHEMA_VIOLATION  licenseKey: must match pattern "^[0-9a-fA-F]{48}$"

$ PDF_LICENSE_KEY=trial telo run ./telo.yaml
error  ERR_MANIFEST_VALIDATION_FAILED  SdkPdf: variable licenseKey must match pattern "^[0-9a-fA-F]{48}$"
```

### Steps

1. **`blob`** — the `Blob.ConditionalStore` level: its store contract (`putIfMatch`, `etag` on `get`'s `found`, whose first pull fails when the `etag` has changed; an absent blob fails a precondition; one strong tag compared), the guard `isConditionalBlobStore`, `Blob.ConditionalPut` and `Blob.ConditionalGet`, `ERR_BLOB_PRECONDITION_FAILED`; the mapping rows for a remote object store (S3, GCS and Azure each accept a conditional put). The store suite split into a base fixture and a conditional-level fixture under `modules/blob/tests/__fixtures__/`, each taking a store as a `resources:` input. Docs (`operations.md`, `store-contract.md`, whose "how the contract changes" rule stands and gains the conditional-level section: a level is recognised statically by the kind a backend extends and at run time by its own method) and the blob paragraph of the modules guide.
2. **`blob-fs`** — `BlobFs.Store` extends the level: per key a directory of numbered generation files whose header carries `etag` (a random 128-bit value, quoted); a put links its staged file to the newest generation plus one, and an existing name means another writer won (a plain put re-reads and retries, a conditional put answers `preconditionFailed`); a delete writes a tombstone generation; after linking, a writer that finds a higher generation removes its own file and, if conditional, answers `preconditionFailed`; the newest generation is never removed and superseded ones are removed best-effort, logged at `warn` on failure; a root in today's layout is read in place, an old file being the key's first generation with an `etag` derived from its device and inode. Runs both suites. Docs (`store.md`: layout, header, commit, tombstones, that a deleted key keeps one small file, and that the guarantee holds for every process sharing one root on one host's local filesystem, never a network filesystem).
3. **analyzer and kernel** — a `base:`-form child's own field marked `x-telo-eval: delegated` is forwarded unevaluated and type-checked over the region it declares; path-parameter checks apply to a `Ui.RequestTarget` inside a direct `Ui.Component.props` value. The Node analyzer and kernel, with a pair in the check-run agreement suite, and the carve-out from the compile-eval default stated in the analyzer guide and `docs/extend/kind-inheritance.md`; `analyzer/rust` and `kernel/rust` follow through the rust-parity campaign, which picks the new manifest tests up as failing.
4. **`ui`** — `Ui.Component.props` reads the placement roots, typed from the referrer and withheld where unbound, as `Ui.Destination` declares them; a prop declared `Ui.RequestTarget` is carried as an address spec. A conformance row in `addresses.json` for a component prop. A "how the component surface grows" section in `component.md` and `component-export.md`: for the life of the surface, `Ui.Component`'s and `Ui.ComponentExport`'s fields, the roots a `props` value reads and the delivery of a declared `Ui.RequestTarget` prop only gain things, and a change that would break that is a new kind; a fixture library under `modules/ui/tests/__fixtures__/` stands in for an external component module (an `Acme` library with a `base:` child of `Ui.Component`, a delegated `Ui.RequestTarget` field over `params` and a `Ui.ComponentExport`), placed by a manifest test on a page with a path variable. Docs (`component.md`, `component-export.md`), the hub UI guide (`apps/hub/guides/build-ui.md`) and the authoring primer.
5. **`ui-react`** — evaluate component props over those roots and expand address props with the existing expander; `markUnsaved` in the host field list (the contract data file and `component-abi.md`, which also states that an address prop arrives resolved, app-relative, or not at all), joined to the renderer's leave guard; a `fill` node holding a component gives it a stretched box.
6. **Release** — one fragment per touched unit; `telo release floor` for the modules that adopt the widened `Ui.Component`, the delegated `base:` field and the conditional blob level; benefits-ledger entries for conditional blob writes and for address props on components.
7. **After that release, in the connectors repository** — a `pdf-net` vendor workspace (`pdf-net/telo-workspace.yaml`, base `oci://ghcr.io/telorun/pdf-net`, its own `.changes/`) and the module `pdf-net/sdk-pdf` declared as above (`ui` pinned through `telo upgrade`, `@sdk-pdf/react` pinned `>=1.0.1 <2`). A unit test of the editor component over a fake host and a stub vendor provider. Its docs open with the vendor licence it needs, then state the CDN dependency, the per-document report to `license.sdk.pdf.net`, no offline use, the beta and unpinned SDK, the trial watermark, the tiers, incremental saves, that a save is bytes only, the editor's load and conflict states, its English texts, that `blob-fs` is one host — at the head of the recipe — the CSP an operator must allow (`script-src` / `style-src https://cdn.sdk.pdf.net`, `connect-src https://license.sdk.pdf.net`, `img-src blob: data:`), and the three routes and the upload form above as the recipe. A fragment through `telo release add` in the vendor directory; its `requires.telo` floor measured there by `telo release floor`.

### Rejected

- **A module in Telo's standard library** — it would list closed-source, metered, document-reporting code as what ships with Telo, against the rule that MIT covers what an author links against; and co-locating one consumer beside `ui` protects only that consumer, while the growth rule protects every component library released elsewhere.
- **A connectors CI job testing against the newest `ui`, or a `restrictions:` entry** — the job finds a break only after authors could upgrade into it; the entry turns a break into a refusal and needs a bound edited by hand at each release.
- **A blob store contract generation (`abi()`), or `ifMatch` and `etag` on the base operations** — a store without the capability, `aws/s3` among them, is found only at run time, and every blob call through a store not yet re-released fails; the level names the capability where the analyzer reads it, and leaves every existing backend untouched.
- **A lock file, a leased lock, or a one-process mutex for `blob-fs`** — a crash leaves a lock file behind for ever; a lease lets a paused holder and a newcomer both win; a mutex breaks the store's promise that every process given one root shares one store.
- **A viewer kind or a `mode` field** — nothing asks for read-only yet; when something does it is a plain field on `SdkPdf.Editor`.
- **Exposing `rewrite`** — a rewrite silently breaks every digital signature in the document.
- **Last writer wins, or a hash compared before the put** — a concurrent save loses a whole document of edits; a check before the put leaves a window two writers both win.
- **An optional `If-Match` on the recipe's `PUT`** — any client that omits it replaces a whole document it has not seen.
- **`428 Precondition Required` for a missing `If-Match`** — the route's request schema already answers every missing input as one machine-readable 400 naming the header; a 428 would need a per-route mapping for one header.
- **Reload only, "Save as new document", or "Overwrite" on a 412** — Reload alone discards the second writer's edits; a new document couples the component to the create route and leaves orphans; Overwrite replaces edits its writer has never seen.
- **An edit lock** — needs expiry and orphans on a closed tab, for what a precondition solves.
- **A plain string `url`, or `basePath` plus `id`** — loses the path-parameter checks and leaves encoding to every author or every component.
- **A manifest-configured toolbar** — the content policy, not the toolbar, decides what a user may change, so a tool list restricts nothing.

## Verify

- `pnpm run test --include 'modules/blob-fs/tests/*.yaml'`: both store suites pass — a stale `ifMatch` stores nothing and raises `ERR_BLOB_PRECONDITION_FAILED`, `etag` changes on every put, two `App.Instance` children on one root conditionally putting with one `etag` leave exactly one stored and a `ConditionalGet` reads the winner, a delete racing a conditional put never leaves the put's content readable after the delete, a root in today's layout is read in place.
- A `blob-fs` unit test kills a writer mid-commit, and the next put to that key succeeds with no operator step.
- A fixture kind that `extends: Blob.Store` with only the four base methods works behind `Blob.Put` / `Get` / `Head` / `Delete` unchanged and is refused at `Blob.ConditionalPut.store` with `REFERENCE_KIND_MISMATCH`, pinned with `Assert.Manifest`.
- A manifest test in `pdf-net/sdk-pdf/tests/` drives the routes above with `Http.Request`: `POST` answers 201 with `Location`; `GET` answers 200 with an `ETag`; `PUT` with it answers 204 and a new one; `PUT` with the old one answers 412; `PUT` with none answers 400 naming `/headers/if-match`.
- `telo check` accepts the example, the connector library and the direct `Ui.Component` placement (`params.id` and `query.project` type-check), and refuses `params.nope` (`CEL_UNKNOWN_FIELD`), an unbound `{id}` on the editor and on a direct `Ui.Component` (`PATH_PARAMETER_UNBOUND`) and a literal malformed `licenseKey` (`SCHEMA_VIOLATION`); a malformed `PDF_LICENSE_KEY` fails `telo run` with `ERR_MANIFEST_VALIDATION_FAILED`. Manifest tests in `ui` and `pdf-net/sdk-pdf` pin each.
- In VS Code, `url` on `SdkPdf.Editor` and on the `ui` fixture's kind offers completion over `params` and shows the `Ui.RequestTarget` control.
- `modules/ui`'s fixture component test passes on every `ui` change; an application pinning an older `SdkPdf` and upgrading `ui` to a later minor passes `telo check` and renders the editor.
- The check-run agreement suite's new pair passes on both halves; the `addresses.json` row for a component prop passes in `ui` and `ui-react`; the `ui-react` contract test that reads the host field data file finds `markUnsaved` and the `component-abi.md` table agrees with it.
- The served page document carries the key as a literal prop, and changing `PDF_LICENSE_KEY` changes it with no manifest edit — which also proves a `base:` mapping reads the declaring library's variables.
- The connector's unit test, over a fake host and a stub vendor provider: a load sends no `If-Match` and keeps the `ETag`; a save sends it; a 412 toasts, keeps the edits, offers Download and Reload and disables Save; `markUnsaved` is held while unsaved and released on a successful save; each load failure draws its state.
- In a browser against the example: the editor loads with one React copy (no hook errors); an id `a b/c` reaches the component as `/api/documents/a%20b%2Fc`; the editor under `fill: true` reaches the bottom of the page; an uploaded contract opens, an added text survives save and reload; a second tab's stale save keeps its edits and Download produces a PDF holding them; leaving with an unsaved edit asks first; a signed fixture PDF still validates after a save.
- `telo module manifest oci://ghcr.io/telorun/pdf-net/sdk-pdf@0.1.0` shows a `browser` layer naming `@telorun/sdk-pdf`, and the artifact holds no file from `cdn.sdk.pdf.net`.
- `docs/reference/standard-library.md` lists no PDF editor, and no Telo manifest, test or doc names `pdf-net` or `sdk-pdf`.
