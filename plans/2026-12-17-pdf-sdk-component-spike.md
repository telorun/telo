---
status: draft
priority: low
depends-on: []
packages: [modules/ui, modules/ui-react, modules/blob, modules/blob-conformance, modules/blob-conditional-conformance, modules/blob-fs, packages/file-lock, analyzer, kernel, connectors/aws/s3, connectors/pdf-net/sdk-pdf]
refinement: ready
---

# Edit PDFs in the browser: the `pdf-net/sdk-pdf` connector

## Problem

Check how we can incorporate https://sdk.pdf.net/docs/v1/guides/getting-started — how Telo can embed that package so that users can edit PDFs in the UI and save them via an API.

Today an application can serve and store PDF bytes (`Blob.Get`, `Blob.Put`, a streamed `Http.Api` body) but cannot draw an editor for them. Four gaps in Telo block it beyond the editor module itself:
- a component's `props` read only `row`, so a page at `/documents/{id}` cannot tell an editor which document to open;
- a component prop cannot be an address, so every author concatenates and encodes paths by hand;
- no blob write has a precondition, so two people saving one document silently lose one person's edits — on one host and, behind replicas, across hosts;
- a component library released outside Telo has no stated rule for how `Ui.Component` and `Ui.ComponentExport` grow, so a `ui` minor reaches it through same-major version reconciliation untested and can break it.

The editor module wraps closed-source, licensed code the vendor serves at run time, so it is a connector (in the connectors repository), not a standard-library module; Telo gains only the generic pieces.

## Constraints

None.

## Surface

**Added**
- module `SdkPdf` at `oci://ghcr.io/telorun/pdf-net/sdk-pdf`, in the connectors repository — the PDF editor.
- modules `blob-conformance` (`BlobConformance`, input `resources: { store: { kind: Blob.Store } }`) and `blob-conditional-conformance` (`BlobConditionalConformance`, input `store` of `Blob.ConditionalStore`), at `oci://ghcr.io/telorun/blob-conformance` and `oci://ghcr.io/telorun/blob-conditional-conformance` — each level's store suite, exported as one `Telo.Target` named `suite`, which any backend, in any repository, imports with its store.
- resource `SdkPdf.editor` — the editor's `Ui.ComponentExport`, placed as `component: !ref SdkPdf.editor`; props `url` (the document's address, a `Ui.RequestTarget`) and `licenseKey`, both required.
- named shape `SdkPdf.LicenseKey` (`telo://SdkPdf/LicenseKey`) — the vendor's public license key, 48 hex digits; the export's `licenseKey` prop and the application's variable both `$ref` it.
- browser entry `@telorun/sdk-pdf`, export `Editor`.
- host field `markUnsaved()` on the `ui_react-1` ABI — while held, the component counts as a form holding unsaved input in the renderer's existing guard: whatever would close it (another page, another value of the page's path variables, closing the surface it is drawn in, another record opening there) asks first, and a move that keeps it mounted does not; returns the function that clears it.
- abstract `Blob.ConditionalStore` (extends `Blob.Store`) — a store that honours preconditions; its store method `putIfMatch(key, content, { contentType, ifMatch }, ctx)` resolving `{ status: replaced, etag }` or `{ status: preconditionFailed }`, its store method `getWithEtag(key, ctx)`, a `get` whose `found` also carries `etag` (the base `get` and `head` carry none, so a plain read never computes one), the TypeScript interface `ConditionalBlobStore` and the guard `isConditionalBlobStore` from `@telorun/blob`.
- kind `Blob.ConditionalPut` — `Blob.Put`'s inputs plus a required, non-empty `ifMatch`, its outputs plus `etag`; `ifMatch` is an `If-Match` field value read as `Crud.Api` reads it (`*` or a list of entity-tags, compared strongly, a weak tag never matching), and the put stores only while the blob satisfies it. A repeat of a put the blob already holds — same bytes and media type — answers success with the stored `etag` and writes nothing.
- kind `Blob.ConditionalGet` — `Blob.Get`'s inputs, its outputs plus `etag`.
- `ERR_BLOB_PRECONDITION_FAILED` (`data: { key }`) — raised by `Blob.ConditionalPut` when the blob is absent, or does not satisfy `ifMatch` and does not already hold exactly the bytes and media type sent.
- `BlobFs.ConditionalPut`, `BlobFs.ConditionalGet` — re-exported by `blob-fs`, whose store now implements the level.
- key `region` on `S3.Bucket` (connectors), optional, default `auto` — the region every request is signed for, which AWS S3 requires to be the bucket's.
- directory `<root>/.locks/` in a `blob-fs` root — one empty lock file per key shard, named `00` to `ff`.
- native file `file-lock` in `blob-fs`'s `native:` block — the lock addon per shipped tuple, named by `ERR_NATIVE_FILE_UNAVAILABLE` on a host outside them.
- release tag family `file-lock-addons-v<version>-<revision>` — the prebuilt lock addons, one release per build, a rebuild a new revision.
- vendor workspace `pdf-net/telo-workspace.yaml` (base `oci://ghcr.io/telorun/pdf-net`, ledger `pdf-net/.changes/`) in the connectors repository.
- package `@telorun/file-lock` — an exclusive OS advisory file lock (`flock` on Linux and macOS, `LockFileEx` on Windows, never POSIX `fcntl`) as a Node-API addon built per shipped platform tuple: `loadFileLock(addonPath)` loads the addon at that path once and returns `lockFile(path, { signal })`, which resolves a lock whose `release()` frees it; nothing in the package loads an addon it was not given; the OS releases it when its process dies. The lock protocol (which file, which call) is stated in `blob-fs`'s `store.md`, so a writer in another language takes the same lock with its own standard library.
- `ui` library migration `UI_COMPONENT_MODEL_REMOVED` — drops `model` from every `Ui.Component` (`telo migrate`).

**Changed**
- `Ui.Component.props` — a value reads the roots bound where the component is placed — the placement roots `Ui.Form` already reads (`params`, `query`, `data`, `values`, `result`, `input`, `form`, `row`), each bound by some placement and none always withheld — declared once there, each typed from the referrer and withheld where unbound with a text naming what to do (for `row`: a component reads `row` only where a record is drawn — a table cell or a record layout's item content; to share one, export its `Ui.ComponentExport` and map the row where it is placed).
- `Ui.ComponentColumn.cell` — forwards `row`, `query` and `params` to the component it holds, the roots every region drawing a record binds.
- `Ui.TableLayout.columns` — every value a column holds (`Ui.ValueColumn.value` and `.to`, a column's `style.by`, `Ui.ComponentColumn.cell`) reads `query` beside `row` and `params`, as a record layout's content does.
- `Ui.ComponentExport.props` — a property whose own schema is `$ref: telo://Ui/RequestTarget` is delivered to the component resolved wherever the export is placed (`Ui.Component.props`, `Ui.ComponentLayout.props` and its per-record props): the expanded, percent-encoded app-relative reference as a string, or nothing when it does not resolve; an address nested in another shape, a list or a union arrives as written (`component-export.md` says so).
- `tabs` node — a tab's content, once chosen, stays mounted and hidden while another tab is chosen, keeping its state and starting no request, and reads again when chosen again, drawing its last answer meanwhile — a re-read that fails keeps the content drawn with the failure beside it, as a failed `reloadEvery` tick does; a tab never chosen is never drawn. Every part kept mounted out of sight (`visible` not holding) reads again the same way when shown.
- `fill: true` on a node holding a component — the component gets a box stretched to the bottom of the page or surface body.
- `BlobFs.Store` — extends `Blob.ConditionalStore`; the one-file-per-blob layout stays, the header gains `etag` at format version 2 (a version-1 file is read in place, its `etag` the SHA-256 of its content bytes as 64 lower-case hex digits in double quotes, the same on every replica and mount), every write to a key takes the shard lock `<root>/.locks/<h[0..2]>`, and its artifact carries the lock's native file per platform tuple in `native:` layers; a host outside the shipped set reads but fails a write with `ERR_NATIVE_FILE_UNAVAILABLE`, naming its tuple and the shipped ones.
- `S3.Bucket` (connectors) — extends `Blob.ConditionalStore`: a conditional put sends S3's `If-Match`, a read answers the object's `ETag`; before an instance's first conditional put in a process it sends one put with an `If-Match` that cannot match to `<key>~conditional-write-probe-<uuid>`, and a service that accepts it fails that and every later conditional put on the instance, naming the resource and its `endpoint`.

**Removed**
- `Ui.Component.model` — `row` is typed from the record layout the component is drawn in.

The editor is placed directly as a `Ui.Component` holding `SdkPdf.editor`; the connector declares no kind. The growth rule of the component surface is a documented promise of `ui`, not a name. The three routes and the upload form are a documented recipe, not surface. `Blob.Store` and `Blob.Put` / `Get` / `Head` / `Delete` are unchanged.

## Vocabulary

None.

## Impact

**Performance:** a conditional read or put of a `blob-fs` blob written before this release hashes the file once more until the blob is next written (a plain `Blob.Get` does not); a precondition failure on a blob of the same size and media type reads the stored blob once to compare (up to the route's bound from S3); every tab once drawn, and every part hidden by `visible`, stays in memory and re-reads its data each time it is shown, where a toggle cost no request before. Otherwise `blob-fs` reads take no lock and open one file as today, and each write holds one shard lock around its rename.
**Complexity:** in Telo, the conditional blob level (an abstract, two operations, one store method, the `If-Match` grammar and a repeated-put check) with two conformance modules; a per-platform lock addon with its own release workflow under `blob-fs`; the widened component context, address props, kept-mounted tabs, one host field and one migration in `ui` / `ui-react`. In the connectors repository, the S3 conditional level with its probe and a containerised suite, and the editor's save, conflict and address state machine on a beta vendor API that changes with every vendor release.

## Solution

### What the vendor package is

`@sdk-pdf/react` (MIT from 1.0.1, `react: ^19.0.0`) is a loader: `PdfProviders` fetches the SDK script and stylesheet from `https://cdn.sdk.pdf.net` at page load — always the newest release of the major — and reports each opened document to `https://license.sdk.pdf.net`. It cannot run offline. Saving yields PDF bytes only (`prepareDocument()` → `Uint8Array`); there is no export of field values or annotations as data. The renderer uses no StrictMode and sets no CSP, both of which the SDK needs.

The connector supports the Free and Business tiers. The Enterprise package carries the SDK inside a privately distributed package that cannot ship in a public artifact; an Enterprise customer builds and publishes their own copy.

### What an application writes

One host, documents in a directory:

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
  SdkPdf: oci://ghcr.io/telorun/pdf-net/sdk-pdf
ports: { http: { env: PORT, protocol: http, default: 8080 } }
variables:
  pdfLicenseKey: { env: PDF_LICENSE_KEY, type: string, $ref: "telo://SdkPdf/LicenseKey" }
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
          path: /review
          title: Review contracts
          query: { doc: { type: string } }
          children:
            - type: columns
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
                      - { kind: Ui.Navigate, href: { path: /review, queryParams: { doc: !cel "result.id" } } }
                - type: composite
                  fill: true
                  ref:
                    kind: Ui.Component
                    component: !ref SdkPdf.editor
                    props:
                      url: { path: "/api/documents/{id}", pathParams: { id: !cel "has(query.doc) ? query.doc : ''" } }
                      licenseKey: !cel "variables.pdfLicenseKey"
        - kind: Ui.Page
          path: "/documents/{id}"
          title: Contract
          children:
            - type: composite
              fill: true
              ref:
                kind: Ui.Component
                component: !ref SdkPdf.editor
                props:
                  url: { path: "/api/documents/{id}", pathParams: { id: !cel "params.id" } }
                  licenseKey: !cel "variables.pdfLicenseKey"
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
      inputType:
        kind: Telo.JsonSchema
        schema:
          type: object
          required: [id, body, contentType]
          properties:
            id: { type: string }
            body: { x-telo-type: { name: Telo.Stream, of: Telo.Bytes } }
            contentType: { type: string }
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
    catches:
      - when: !cel "error.code == 'ERR_MULTIPART_PART_MISSING' || error.code == 'ERR_MULTIPART_MALFORMED'"
        status: 400
        content: { application/problem+json: {} }
      - when: !cel "error.code == 'ERR_MULTIPART_LIMIT_EXCEEDED' || error.code == 'ERR_BLOB_TOO_LARGE'"
        status: 413
        content: { application/problem+json: {} }
  - request: { path: "/{id}", method: GET }
    inputs: { key: !interpolate "documents/${{ request.params.id }}", maxBytes: 104857600 }
    handler: { kind: BlobFs.ConditionalGet, store: !ref documents }
    returns:
      - status: 200
        mode: stream
        headers: { ETag: !cel "result.etag" }
        content:
          application/pdf: { encoder: { kind: Octet.Encoder } }
    catches:
      - { when: !cel "error.code == 'ERR_BLOB_NOT_FOUND'", status: 404, content: { application/problem+json: {} } }
      - { when: !cel "error.code == 'ERR_BLOB_TOO_LARGE'", status: 500, content: { application/problem+json: {} } }
  - request:
      path: "/{id}"
      method: PUT
      schema:
        headers: { type: object, required: [if-match], properties: { if-match: { type: string } } }
        body: { x-telo-type: { name: Telo.Stream, of: Telo.Bytes } }
    maxBodyBytes: 104857600           # twice the upload bound: every incremental save appends
    inputs:
      key: !interpolate "documents/${{ request.params.id }}"
      content: !cel "request.body"
      contentType: application/pdf
      maxBytes: 104857600
      ifMatch: !cel "request.headers['if-match']"
    handler: { kind: BlobFs.ConditionalPut, store: !ref documents }
    returns:
      - status: 204
        headers: { ETag: !cel "result.etag" }
    catches:
      - { when: !cel "error.code == 'ERR_BLOB_PRECONDITION_FAILED'", status: 412, content: { application/problem+json: {} } }
      - { when: !cel "error.code == 'ERR_BLOB_TOO_LARGE'", status: 413, content: { application/problem+json: {} } }
```

Replicas on several hosts keep the documents in a bucket instead — the same application with `S3.Bucket` in place of `BlobFs.Store` and the storage-neutral operations as handlers:

```yaml
kind: Telo.Application
metadata: { name: ContractDesk, version: 1.0.0 }
imports:
  Http: oci://ghcr.io/telorun/http-server
  Ui: oci://ghcr.io/telorun/ui
  UiReact: oci://ghcr.io/telorun/ui-react
  Blob: oci://ghcr.io/telorun/blob
  S3: oci://ghcr.io/telorun/aws/s3
  Multipart: oci://ghcr.io/telorun/multipart
  Octet: oci://ghcr.io/telorun/octet-codec
  SdkPdf: oci://ghcr.io/telorun/pdf-net/sdk-pdf
ports: { http: { env: PORT, protocol: http, default: 8080 } }
variables:
  pdfLicenseKey: { env: PDF_LICENSE_KEY, type: string, $ref: "telo://SdkPdf/LicenseKey" }
  bucketName: { env: DOCUMENT_BUCKET, type: string, default: contracts }
  s3Endpoint: { env: S3_ENDPOINT, type: string, default: "https://s3.eu-central-1.amazonaws.com" }
  s3Region: { env: S3_REGION, type: string, default: eu-central-1 }
secrets:
  s3AccessKeyId: { env: S3_ACCESS_KEY_ID, type: string }
  s3SecretAccessKey: { env: S3_SECRET_ACCESS_KEY, type: string }
targets: [!ref server]
---
kind: S3.Bucket
metadata: { name: documents }
bucketName: !cel "variables.bucketName"
endpoint: !cel "variables.s3Endpoint"
region: !cel "variables.s3Region"
accessKeyId: !cel "secrets.s3AccessKeyId"
secretAccessKey: !cel "secrets.s3SecretAccessKey"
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
          path: /review
          title: Review contracts
          query: { doc: { type: string } }
          children:
            - type: columns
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
                      - { kind: Ui.Navigate, href: { path: /review, queryParams: { doc: !cel "result.id" } } }
                - type: composite
                  fill: true
                  ref:
                    kind: Ui.Component
                    component: !ref SdkPdf.editor
                    props:
                      url: { path: "/api/documents/{id}", pathParams: { id: !cel "has(query.doc) ? query.doc : ''" } }
                      licenseKey: !cel "variables.pdfLicenseKey"
        - kind: Ui.Page
          path: "/documents/{id}"
          title: Contract
          children:
            - type: composite
              fill: true
              ref:
                kind: Ui.Component
                component: !ref SdkPdf.editor
                props:
                  url: { path: "/api/documents/{id}", pathParams: { id: !cel "params.id" } }
                  licenseKey: !cel "variables.pdfLicenseKey"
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
      inputType:
        kind: Telo.JsonSchema
        schema:
          type: object
          required: [id, body, contentType]
          properties:
            id: { type: string }
            body: { x-telo-type: { name: Telo.Stream, of: Telo.Bytes } }
            contentType: { type: string }
      steps:
        - name: part
          invoke: { kind: Multipart.ReadPart }
          inputs:
            input: !cel "inputs.body"
            contentType: !cel "inputs.contentType"
            name: file
            maxPartBytes: 52428800
        - name: stored
          invoke: { kind: Blob.Put, store: !ref documents }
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
    catches:
      - when: !cel "error.code == 'ERR_MULTIPART_PART_MISSING' || error.code == 'ERR_MULTIPART_MALFORMED'"
        status: 400
        content: { application/problem+json: {} }
      - when: !cel "error.code == 'ERR_MULTIPART_LIMIT_EXCEEDED' || error.code == 'ERR_BLOB_TOO_LARGE'"
        status: 413
        content: { application/problem+json: {} }
  - request: { path: "/{id}", method: GET }
    inputs: { key: !interpolate "documents/${{ request.params.id }}", maxBytes: 104857600 }
    handler: { kind: Blob.ConditionalGet, store: !ref documents }
    returns:
      - status: 200
        mode: stream
        headers: { ETag: !cel "result.etag" }
        content:
          application/pdf: { encoder: { kind: Octet.Encoder } }
    catches:
      - { when: !cel "error.code == 'ERR_BLOB_NOT_FOUND'", status: 404, content: { application/problem+json: {} } }
      - { when: !cel "error.code == 'ERR_BLOB_TOO_LARGE'", status: 500, content: { application/problem+json: {} } }
  - request:
      path: "/{id}"
      method: PUT
      schema:
        headers: { type: object, required: [if-match], properties: { if-match: { type: string } } }
        body: { x-telo-type: { name: Telo.Stream, of: Telo.Bytes } }
    maxBodyBytes: 104857600           # twice the upload bound: every incremental save appends
    inputs:
      key: !interpolate "documents/${{ request.params.id }}"
      content: !cel "request.body"
      contentType: application/pdf
      maxBytes: 104857600
      ifMatch: !cel "request.headers['if-match']"
    handler: { kind: Blob.ConditionalPut, store: !ref documents }
    returns:
      - status: 204
        headers: { ETag: !cel "result.etag" }
    catches:
      - { when: !cel "error.code == 'ERR_BLOB_PRECONDITION_FAILED'", status: 412, content: { application/problem+json: {} } }
      - { when: !cel "error.code == 'ERR_BLOB_TOO_LARGE'", status: 413, content: { application/problem+json: {} } }
```

Pointed at a service that ignores `If-Match`, the first save fails and stores nothing, rather than overwriting:

```http
PUT /api/documents/0b7e5c1a-4f2d-4b8e-9a51-2c6f0e3d7a19 HTTP/1.1
Content-Type: application/pdf
Content-Length: 48213
If-Match: "9b2e4f60c1d84a7e95f3b0a6d2c7e148"

[48213 bytes of application/pdf]

HTTP/1.1 500 Internal Server Error
Content-Type: application/problem+json

{"type":"about:blank","title":"Internal Server Error","status":500}
```

and the application logs, with that request:

```console
error  S3.Bucket/documents: the service at https://objects.acme.example accepted a write whose If-Match cannot match, so it does not honour conditional writes and conditional puts on this bucket are refused. Use a service that honours If-Match on PutObject.
```

The editor shows that save as "The document could not be saved" with the status, keeping the edits.

`PDF_LICENSE_KEY` is a variable, not a secret: the key is public and ships to the browser. A trial key is a 48-hex key too and watermarks every document, saved bytes included. `If-Match` is read as `Crud.Api` reads it: `*`, a list of entity-tags, compared strongly; a weak tag never matches. The recipe's mount carries no authentication for brevity; its docs say a real deployment puts `authentication:` on the `/api/documents` mount.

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
  # both pinned by `telo upgrade` to the release carrying this plan's ui and ui-react changes
  Ui: oci://ghcr.io/telorun/ui
  UiReact: oci://ghcr.io/telorun/ui-react
exports:
  resources: [editor, LicenseKey]
  browser:
    - specifier: "@telorun/sdk-pdf"
      path: ./browser/editor.js
      source: ./nodejs/src/editor.tsx
      abi: ui_react-1
      external: [react, react/jsx-runtime, react-dom, "@telorun/ui-react"]
      exports: [Editor]
---
kind: Telo.JsonSchema
metadata:
  name: LicenseKey
  description: The vendor's public license key, 48 hexadecimal digits; it ships to the browser.
schema: { type: string, pattern: "^[0-9a-fA-F]{48}$" }
---
kind: Ui.ComponentExport
metadata:
  name: editor
  description: >-
    Draws a PDF editor over the document at an address of your API: it opens
    the bytes, edits them in place and saves them back with their entity-tag.
    A save the document has moved past is refused and offered for download.
entry: "@telorun/sdk-pdf"
export: Editor
props:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    required: [url, licenseKey]
    properties:
      url: { $ref: "telo://Ui/RequestTarget" }
      licenseKey: { $ref: "telo://Self/LicenseKey" }
```

The application places the export directly: `url` is checked over the roots bound where it is placed, and `licenseKey: !cel "variables.pdfLicenseKey"` is written in as the environment's literal before the page reaches the browser, so the key differs per environment with no connector kind. The variable `$ref`s `LicenseKey`, so a malformed `PDF_LICENSE_KEY` is refused when the application starts, and a change of the vendor's format is one connector release. The `UiReact` import sets the renderer floor: same-major reconciliation raises an application's older `ui-react` to it, so the editor never meets a renderer without `markUnsaved` or resolved address props.

The vendor directory is a release anchor of its own, so the module publishes as `oci://ghcr.io/telorun/pdf-net/sdk-pdf` with its changelog under `pdf-net/.changes/` — `pdf-net/telo-workspace.yaml`, as every vendor directory there writes it:

```yaml
release:
  units:
    - { path: "*", ecosystem: telo }
```

### A component placed directly

The same widenings serve any component, with no module kind in between. A task board whose listing draws each task's priority with a component in a table cell and each task as a card with a layout component, and whose task page hands a component the task's address and the project from the query, each inside tabs:

```yaml
kind: Telo.Application
metadata: { name: TaskBoard, version: 1.0.0 }
imports:
  Http: oci://ghcr.io/telorun/http-server
  Ui: oci://ghcr.io/telorun/ui
  UiReact: oci://ghcr.io/telorun/ui-react
  SQLite: oci://ghcr.io/telorun/sqlite
  Crud: oci://ghcr.io/telorun/crud
  Desk: ./desk
ports: { http: { env: PORT, protocol: http, default: 8080 } }
variables:
  dbFile: { env: DB_FILE, type: string, x-telo-type: Telo.HostPath, default: ./tasks.db }
targets: [!ref migrate, !ref server]
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.dbFile"
---
kind: SQLite.Schema
metadata: { name: migrate }
connection: !ref db
tables: [!ref tasksTable]
---
kind: SQLite.Table
metadata: { name: tasksTable }
table: tasks
columns:
  id: { type: integer, primaryKey: true, identity: always }
  title: { type: text, nullable: false }
  project_code: { type: text, nullable: false }
  priority: { type: integer, nullable: false, default: 3 }
  status: { type: text, nullable: false, default: todo }
  note: { type: text }
---
kind: Telo.JsonSchema
metadata: { name: TaskDraft }
schema:
  type: object
  additionalProperties: false
  required: [title, projectCode]
  properties:
    title: { type: string, minLength: 1 }
    projectCode: { type: string }
    priority: { type: integer, minimum: 1, maximum: 5, default: 3 }
    status: { type: string, enum: [todo, doing, done], default: todo }
    note: { type: string }
---
kind: Telo.JsonSchema
metadata: { name: Task }
extends: TaskDraft
schema: { type: object, required: [id, priority, status], properties: { id: { type: integer } } }
---
kind: Crud.Collection
metadata: { name: tasks }
model: !ref Task
table: !ref tasksTable
schemas: { list: !ref Task, create: !ref TaskDraft, update: !ref TaskDraft }
query: { filters: [{ property: projectCode, operator: eq }], sort: [{ property: priority }] }
---
kind: Crud.Api
metadata: { name: tasksApi }
connection: !ref db
singular: task
plural: tasks
collection: !ref tasks
---
kind: Ui.Form
metadata: { name: projectFilter }
model:
  kind: Telo.JsonSchema
  schema: { type: object, required: [project], properties: { project: { type: string, title: Project } } }
fields: [project]
---
kind: Ui.CollectionSource
metadata: { name: tasksSource }
collection: !ref tasks
basePath: /api/tasks
---
kind: Http.Server
metadata: { name: server }
listen:
  port: !cel "ports.http"
mounts:
  - { path: /api/tasks, mount: !ref tasksApi }
  - path: /
    mount:
      kind: UiReact.App
      title: Tasks
      theme: !ref UiReact.defaultTheme
      pages:
        - kind: Ui.Page
          path: /tasks
          title: Tasks
          query: { project: { type: string } }
          children:
            - type: composite
              ref:
                kind: Ui.Form
                model: !ref TaskDraft
                fields: [title, projectCode]
                onSubmit:
                  mutation:
                    kind: Ui.Mutation
                    inputModel: !ref TaskDraft
                    outputModel: !ref Task
                    url: /api/tasks
                  inputs: { title: !cel "values.title", projectCode: !cel "values.projectCode" }
                  result:
                    type: composite
                    ref:
                      kind: Ui.Component
                      component: !ref Desk.priorityMeter
                      props:
                        priority: !cel "result.priority"
                        status: !interpolate "${{ input.title }} added"
                        project: !cel "values.projectCode"
            - type: tabs
              tabs:
                - text: Table
                  children:
                    - type: composite
                      ref:
                        kind: Ui.Listing
                        source: !ref tasksSource
                        model: !ref Task
                        edit:
                          to:
                            kind: Ui.Navigate
                            href:
                              path: "/tasks/{id}"
                              pathParams: { id: !cel "row.id" }
                              queryParams: { project: !cel "row.projectCode" }
                        layout:
                          kind: Ui.TableLayout
                          columns:
                            - kind: Ui.ValueColumn
                              header: Task
                              value: !cel "row.title"
                              to:
                                kind: Ui.Navigate
                                href:
                                  path: "/tasks/{id}"
                                  pathParams: { id: !cel "row.id" }
                                  queryParams: { project: !cel "has(query.project) ? query.project : null" }
                            - kind: Ui.ComponentColumn
                              header: Priority
                              cell:
                                kind: Ui.Component
                                component: !ref Desk.priorityMeter
                                props:
                                  priority: !cel "row.priority"
                                  status: !cel "row.status"
                                  project: !cel "has(query.project) ? query.project : ''"
                - text: Cards
                  children:
                    - { type: composite, ref: !ref projectFilter }
                    - type: query
                      query:
                        kind: Ui.Query
                        form: !ref projectFilter
                        model: { kind: Telo.JsonSchema, schema: { type: object } }
                        url: { path: /api/tasks, queryParams: { projectCode: !cel "form.project" } }
                      content:
                        - type: composite
                          ref:
                            kind: Ui.Component
                            component: !ref Desk.priorityMeter
                            props: { priority: 3, status: !interpolate "Showing ${{ form.project }}", project: !cel "form.project" }
                    - type: composite
                      ref:
                        kind: Ui.Listing
                        source: !ref tasksSource
                        model: !ref Task
                        layout:
                          kind: Ui.ComponentLayout
                          component: !ref Desk.taskCards
                          props:
                            list:
                              path: /api/tasks
                              queryParams: { projectCode: !cel "has(query.project) ? query.project : null" }
                            detail: { path: "/api/tasks/{id}", pathParams: { id: !cel "row.id" } }
        - kind: Ui.Page
          path: "/tasks/{id}"
          title: Task
          query: { project: { type: string } }
          children:
            - type: tabs
              tabs:
                - text: Note
                  children:
                    - type: composite
                      ref:
                        kind: Ui.Component
                        component: !ref Desk.taskDesk
                        props:
                          task: { path: "/api/tasks/{id}", pathParams: { id: !cel "params.id" } }
                          project: !cel "has(query.project) ? query.project : ''"
                - text: Priority
                  children:
                    - type: query
                      query:
                        kind: Ui.Query
                        model: !ref Task
                        url: { path: "/api/tasks/{id}", pathParams: { id: !cel "params.id" } }
                      content:
                        - type: composite
                          ref:
                            kind: Ui.Component
                            component: !ref Desk.priorityMeter
                            props: { priority: !cel "data.priority", status: !cel "data.status" }
```

The library `./desk` declares the three components; a prop declared `Ui.RequestTarget` arrives resolved, the card layout's `list` once and its `detail` per record:

```yaml
kind: Telo.Library
metadata: { name: Desk, version: 1.0.0 }
imports:
  Ui: oci://ghcr.io/telorun/ui
  UiReact: oci://ghcr.io/telorun/ui-react
exports:
  resources: [taskDesk, priorityMeter, taskCards]
  browser:
    - specifier: "@acme/desk"
      path: ./browser/desk.js
      source: ./src/desk.tsx
      abi: ui_react-1
      external: [react, react/jsx-runtime, "@telorun/ui-react"]
      exports: [TaskDesk, PriorityMeter]
    - specifier: "@acme/desk-cards"
      path: ./browser/desk-cards.js
      source: ./src/desk-cards.tsx
      abi: ui_react_layouts-2
      external: [react, react/jsx-runtime, "@telorun/ui-react"]
      exports: [TaskCards]
---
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
---
kind: Ui.ComponentExport
metadata: { name: priorityMeter }
entry: "@acme/desk"
export: PriorityMeter
props:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    required: [priority, status]
    properties:
      priority: { type: integer, minimum: 1, maximum: 5 }
      status: { type: string }
      project: { type: string }
---
kind: Ui.ComponentExport
metadata: { name: taskCards }
entry: "@acme/desk-cards"
export: TaskCards
props:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    properties:
      list: { $ref: "telo://Ui/RequestTarget" }
      detail: { $ref: "telo://Ui/RequestTarget" }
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
    const response = await host.fetch(host.href(task), { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ note }) });
    if (response.ok) { setNote(""); host.notifyChanged(task); }
  };
  return <><h3>{project || "No project"}</h3><textarea value={note} onChange={(event) => setNote(event.target.value)} /><button onClick={save}>Save note</button></>;
}

export function PriorityMeter({ priority, status, project }: { priority: number; status: string; project?: string }) {
  return <meter min={1} max={5} value={priority} title={project ? `${status} · ${project}` : status} />;
}
```

The card layout reads `list` once, in `props`, and `detail` per record, in `record.props`, each a resolved app-relative string:

```tsx
import type { LayoutProps } from "@telorun/ui-react-contract";
import { useHost } from "@telorun/ui-react";

export function TaskCards({ records, props }: LayoutProps) {
  const host = useHost();
  return (
    <section>
      <a href={host.href(String(props.list))}>All tasks as JSON</a>
      <ul>
        {records.map((record) => (
          <li key={record.key}>
            {record.press}
            <h3>{String(record.row.title)}</h3>
            <a href={host.href(String(record.props.detail))}>Open the record</a>
          </li>
        ))}
      </ul>
    </section>
  );
}
```

`task` comes from the page's path, and another value of a path variable remounts the component, so `TaskDesk` keeps no per-address state; a switch to the Priority tab and back keeps the typed note mounted, and leaving the page while it is unsaved asks first.

Before, the same board was written with the cell restating its row type, and is refused wherever a component or a column reads a page root:

```yaml
kind: Telo.Application
metadata: { name: TaskBoard, version: 1.0.0 }
imports:
  Http: oci://ghcr.io/telorun/http-server
  Ui: oci://ghcr.io/telorun/ui
  UiReact: oci://ghcr.io/telorun/ui-react
  SQLite: oci://ghcr.io/telorun/sqlite
  Crud: oci://ghcr.io/telorun/crud
  Desk: ./desk
ports: { http: { env: PORT, protocol: http, default: 8080 } }
variables:
  dbFile: { env: DB_FILE, type: string, x-telo-type: Telo.HostPath, default: ./tasks.db }
targets: [!ref migrate, !ref server]
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.dbFile"
---
kind: SQLite.Schema
metadata: { name: migrate }
connection: !ref db
tables: [!ref tasksTable]
---
kind: SQLite.Table
metadata: { name: tasksTable }
table: tasks
columns:
  id: { type: integer, primaryKey: true, identity: always }
  title: { type: text, nullable: false }
  project_code: { type: text, nullable: false }
  priority: { type: integer, nullable: false, default: 3 }
  status: { type: text, nullable: false, default: todo }
  note: { type: text }
---
kind: Telo.JsonSchema
metadata: { name: TaskDraft }
schema:
  type: object
  additionalProperties: false
  required: [title, projectCode]
  properties:
    title: { type: string, minLength: 1 }
    projectCode: { type: string }
    priority: { type: integer, minimum: 1, maximum: 5, default: 3 }
    status: { type: string, enum: [todo, doing, done], default: todo }
    note: { type: string }
---
kind: Telo.JsonSchema
metadata: { name: Task }
extends: TaskDraft
schema: { type: object, required: [id, priority, status], properties: { id: { type: integer } } }
---
kind: Crud.Collection
metadata: { name: tasks }
model: !ref Task
table: !ref tasksTable
schemas: { list: !ref Task, create: !ref TaskDraft, update: !ref TaskDraft }
query: { filters: [{ property: projectCode, operator: eq }], sort: [{ property: priority }] }
---
kind: Crud.Api
metadata: { name: tasksApi }
connection: !ref db
singular: task
plural: tasks
collection: !ref tasks
---
kind: Ui.Form
metadata: { name: projectFilter }
model:
  kind: Telo.JsonSchema
  schema: { type: object, required: [project], properties: { project: { type: string, title: Project } } }
fields: [project]
---
kind: Ui.CollectionSource
metadata: { name: tasksSource }
collection: !ref tasks
basePath: /api/tasks
---
kind: Http.Server
metadata: { name: server }
listen:
  port: !cel "ports.http"
mounts:
  - { path: /api/tasks, mount: !ref tasksApi }
  - path: /
    mount:
      kind: UiReact.App
      title: Tasks
      theme: !ref UiReact.defaultTheme
      pages:
        - kind: Ui.Page
          path: /tasks
          title: Tasks
          query: { project: { type: string } }
          children:
            - type: composite
              ref:
                kind: Ui.Form
                model: !ref TaskDraft
                fields: [title, projectCode]
                onSubmit:
                  mutation:
                    kind: Ui.Mutation
                    inputModel: !ref TaskDraft
                    outputModel: !ref Task
                    url: /api/tasks
                  inputs: { title: !cel "values.title", projectCode: !cel "values.projectCode" }
                  result:
                    type: composite
                    ref:
                      kind: Ui.Component
                      component: !ref Desk.priorityMeter
                      props:
                        priority: !cel "result.priority"
                        status: !interpolate "${{ input.title }} added"
                        project: !cel "values.projectCode"
            - type: tabs
              tabs:
                - text: Table
                  children:
                    - type: composite
                      ref:
                        kind: Ui.Listing
                        source: !ref tasksSource
                        model: !ref Task
                        edit:
                          to:
                            kind: Ui.Navigate
                            href:
                              path: "/tasks/{id}"
                              pathParams: { id: !cel "row.id" }
                              queryParams: { project: !cel "row.projectCode" }
                        layout:
                          kind: Ui.TableLayout
                          columns:
                            - kind: Ui.ValueColumn
                              header: Task
                              value: !cel "row.title"
                              to:
                                kind: Ui.Navigate
                                href:
                                  path: "/tasks/{id}"
                                  pathParams: { id: !cel "row.id" }
                                  queryParams: { project: !cel "has(query.project) ? query.project : null" }
                            - kind: Ui.ComponentColumn
                              header: Priority
                              cell:
                                kind: Ui.Component
                                component: !ref Desk.priorityMeter
                                model: !ref Task
                                props:
                                  priority: !cel "row.priority"
                                  status: !cel "row.status"
                                  project: !cel "has(query.project) ? query.project : ''"
                - text: Cards
                  children:
                    - { type: composite, ref: !ref projectFilter }
                    - type: query
                      query:
                        kind: Ui.Query
                        form: !ref projectFilter
                        model: { kind: Telo.JsonSchema, schema: { type: object } }
                        url: { path: /api/tasks, queryParams: { projectCode: !cel "form.project" } }
                      content:
                        - type: composite
                          ref:
                            kind: Ui.Component
                            component: !ref Desk.priorityMeter
                            props: { priority: 3, status: !interpolate "Showing ${{ form.project }}", project: !cel "form.project" }
                    - type: composite
                      ref:
                        kind: Ui.Listing
                        source: !ref tasksSource
                        model: !ref Task
                        layout:
                          kind: Ui.ComponentLayout
                          component: !ref Desk.taskCards
                          props:
                            list:
                              path: /api/tasks
                              queryParams: { projectCode: !cel "has(query.project) ? query.project : null" }
                            detail: { path: "/api/tasks/{id}", pathParams: { id: !cel "row.id" } }
        - kind: Ui.Page
          path: "/tasks/{id}"
          title: Task
          query: { project: { type: string } }
          children:
            - type: tabs
              tabs:
                - text: Note
                  children:
                    - type: composite
                      ref:
                        kind: Ui.Component
                        component: !ref Desk.taskDesk
                        props:
                          task: { path: "/api/tasks/{id}", pathParams: { id: !cel "params.id" } }
                          project: !cel "has(query.project) ? query.project : ''"
                - text: Priority
                  children:
                    - type: query
                      query:
                        kind: Ui.Query
                        model: !ref Task
                        url: { path: "/api/tasks/{id}", pathParams: { id: !cel "params.id" } }
                      content:
                        - type: composite
                          ref:
                            kind: Ui.Component
                            component: !ref Desk.priorityMeter
                            props: { priority: !cel "data.priority", status: !cel "data.status" }
```

```console
$ telo check ./telo.yaml
error  CEL_UNKNOWN_IDENTIFIER  query is not bound in Ui.TableLayout.columns (row and params are)
error  CEL_UNKNOWN_IDENTIFIER  params is not bound in Ui.Component.props (only row is)
error  CEL_UNKNOWN_IDENTIFIER  query is not bound in Ui.Component.props (only row is)
error  CEL_UNKNOWN_IDENTIFIER  data is not bound in Ui.Component.props (only row is)
error  CEL_UNKNOWN_IDENTIFIER  result is not bound in Ui.Component.props (only row is)
error  CEL_UNKNOWN_IDENTIFIER  input is not bound in Ui.Component.props (only row is)
error  CEL_UNKNOWN_IDENTIFIER  values is not bound in Ui.Component.props (only row is)
error  CEL_UNKNOWN_IDENTIFIER  form is not bound in Ui.Component.props (only row is)
```

`telo migrate` on the Before manifest removes the restated `model`, and after this release the result checks:

```console
$ telo migrate ./telo.yaml
telo.yaml  UI_COMPONENT_MODEL_REMOVED  removed model from Ui.Component (row is typed by the record layout it is drawn in)

$ telo check ./telo.yaml
ok  telo.yaml, desk/telo.yaml
```

### What the editor does

- It keys its whole document session — bytes, `ETag`, unsaved edits — to the address it loaded. Another value of the page's path variables remounts it, so `url` changes while it is mounted only when it reads `query` or `data` (a split view picking `?doc=`). When `url` changes with nothing unsaved it loads the new address and drops any load still in flight for the old one; with edits unsaved it keeps the loaded document, Save still goes to the loaded address with its `ETag`, and a notice "The page now shows another document" offers Discard (opens the new one) and "Download my version"; after a successful save it opens the current address.
- It `GET`s the address through `host.fetch(host.href(url))`, keeps the `ETag` and opens the bytes in the SDK's viewport under the editor content policy (text, annotations, form widgets edited inline).
- It draws one bar: Save (enabled while unsaved), Undo, Redo, and the tools select and add text. Nothing in the bar is configured from the manifest. Its texts are English, in the component's own words.
- While edits are unsaved it holds `host.markUnsaved()`, so whatever would close it — leaving the page, closing the drawer it is opened in, opening another record there — asks first, as an unsaved form does; a change that keeps it mounted does not ask and takes the path above.
- Save `PUT`s `prepareDocument()`'s bytes — always an incremental update, so digital signatures survive — with `If-Match`, keeps the new `ETag` and calls `host.notifyChanged` for the path. One save runs at a time: Save is disabled while one is in flight, editing continues, and the unsaved mark clears only when nothing was edited after the bytes were prepared — otherwise the edits stay unsaved and the next Save sends the new `ETag`.
- A `412` posts a `danger` toast and keeps the local edits: the bar offers "Download my version" (the SDK's `downloadDocument()`) beside Reload, Save is disabled until a Reload, and the unsaved mark stays held until a Reload or a successful save.
- Any other failed save — no answer, a `4xx`, a `5xx` — keeps the edits and the unsaved mark and shows "The document could not be saved" with the status, a Retry and "Download my version". Before Retry or Save sends anything after it, the editor reads the address's current `ETag` (headers only, the body cancelled): unchanged from the attempt's `If-Match`, nothing landed, so it sends freshly prepared bytes with that `If-Match` (after undoing what pushed a document past the bound, it fits); changed, it resends the attempt's exact bytes once with the original `If-Match`, which a save that had landed answers `204`; no answer — or any answer but a `200` carrying an `ETag`, a `401` after a session expired included — it keeps the attempt and reads first next time. Edits made since go out in the following save with the `ETag` that save returned. Incremental saves only append, so every save grows the file, and the recipe gives the `PUT` twice the upload's bound.
- Load failures are drawn inline in the editor's own box: no `url` is "No document is chosen"; a `404` is "This document does not exist"; a `200` without an `ETag` is "This address cannot save documents" (it is not a conditional route); a body the SDK cannot open is "This file is not a PDF document"; a network failure or any other status is "The document could not be loaded" with the status and a Retry button.
- It fills its node under `fill: true`; otherwise it takes a fixed height from its own stylesheet.

On the wire (bodies of PDF bytes shown by their length) — a load, a save, and that save repeated after its answer was lost:

```http
GET /api/documents/0b7e5c1a-4f2d-4b8e-9a51-2c6f0e3d7a19 HTTP/1.1

HTTP/1.1 200 OK
Content-Type: application/pdf
ETag: "4f1c09a2b7e35d68c0a9e1f2b3d4c5a6"

[48102 bytes of application/pdf]
```

```http
PUT /api/documents/0b7e5c1a-4f2d-4b8e-9a51-2c6f0e3d7a19 HTTP/1.1
Content-Type: application/pdf
Content-Length: 48213
If-Match: "4f1c09a2b7e35d68c0a9e1f2b3d4c5a6"

[48213 bytes of application/pdf]

HTTP/1.1 204 No Content
ETag: "9b2e4f60c1d84a7e95f3b0a6d2c7e148"
```

```http
PUT /api/documents/0b7e5c1a-4f2d-4b8e-9a51-2c6f0e3d7a19 HTTP/1.1
Content-Type: application/pdf
Content-Length: 48213
If-Match: "4f1c09a2b7e35d68c0a9e1f2b3d4c5a6"

[the same 48213 bytes]

HTTP/1.1 204 No Content
ETag: "9b2e4f60c1d84a7e95f3b0a6d2c7e148"
```

Another writer's stale save, and a save with no precondition:

```http
PUT /api/documents/0b7e5c1a-4f2d-4b8e-9a51-2c6f0e3d7a19 HTTP/1.1
Content-Type: application/pdf
Content-Length: 48213
If-Match: "4f1c09a2b7e35d68c0a9e1f2b3d4c5a6"

[48213 bytes of application/pdf]

HTTP/1.1 412 Precondition Failed
Content-Type: application/problem+json

{"type":"about:blank","title":"Precondition Failed","status":412,"code":"ERR_BLOB_PRECONDITION_FAILED","data":{"key":"documents/0b7e5c1a-4f2d-4b8e-9a51-2c6f0e3d7a19"}}
```

```http
PUT /api/documents/0b7e5c1a-4f2d-4b8e-9a51-2c6f0e3d7a19 HTTP/1.1
Content-Type: application/pdf
Content-Length: 48213

[48213 bytes of application/pdf]

HTTP/1.1 400 Bad Request
Content-Type: application/problem+json

{"type":"about:blank","title":"Bad Request","status":400,"detail":"The request is not valid.","code":"ERR_INPUT_INVALID","data":{"issues":[{"pointer":"/headers/if-match","keyword":"required","params":{"missingProperty":"if-match"}}]}}
```

### The store contract a conditional backend implements

```ts
interface ConditionalBlobStore extends BlobStore {
  putIfMatch(key: string, content: AsyncIterable<Uint8Array>, options: { contentType: string; ifMatch: string }, invokeCtx: unknown):
    Promise<{ status: "replaced"; etag: string } | { status: "preconditionFailed" }>;
  getWithEtag(key: string, invokeCtx: unknown): Promise<{ status: "found"; etag: string; size: number; contentType: string; content: AsyncIterable<Uint8Array> } | { status: "absent" }>;
}
```

`Blob.ConditionalPut` resolves its store through the guard, so a store missing the method is refused by name rather than called:

```ts
import { isConditionalBlobStore } from "@telorun/blob";

if (!isConditionalBlobStore(store)) throw new Error(`${name} does not implement putIfMatch`);
const outcome = await store.putIfMatch(key, content, { contentType, ifMatch }, invokeCtx);
```

A backend offering it `extends: Blob.ConditionalStore`; one that does not is untouched and keeps working behind `Blob.Put` / `Get` / `Head` / `Delete`. A storage library declaring one of each:

```yaml
kind: Telo.Library
metadata:
  name: Acme
  version: 1.0.0
  description: Keeps binary objects in an Acme vault, refusing a write whose entity-tag no longer matches, or on tape without preconditions.
imports:
  Blob: { source: oci://ghcr.io/telorun/blob, reexport: true }
exports:
  kinds: [VaultStore, TapeStore]
---
kind: Telo.Definition
metadata:
  name: VaultStore
  description: Keeps blobs in one Acme vault; a conditional write the vault's current entity-tag does not match stores nothing.
extends: Blob.ConditionalStore
controllers: [pkg:telo/local/js?path=./nodejs/acme.mjs&local_path=./nodejs/src/index.ts#VaultStore]
schema:
  type: object
  additionalProperties: false
  required: [vault]
  properties:
    vault: { type: string, description: The vault blobs are kept in. }
---
kind: Telo.Definition
metadata:
  name: TapeStore
  description: Keeps blobs on one tape drive, with no preconditions.
extends: Blob.Store
controllers: [pkg:telo/local/js?path=./nodejs/acme.mjs&local_path=./nodejs/src/index.ts#TapeStore]
schema:
  type: object
  additionalProperties: false
  required: [drive]
  properties:
    drive: { type: string, description: The tape device. }
```

A conditional write to the tape store is refused before anything runs:

```yaml
kind: Telo.Application
metadata: { name: Archive, version: 1.0.0 }
imports:
  Acme: ./acme
targets: [!ref save]
---
kind: Telo.Sequence
metadata: { name: save }
steps:
  - name: stored
    invoke:
      kind: Acme.ConditionalPut
      store: { kind: Acme.TapeStore, drive: /dev/nst0 }
    inputs: { key: notes/today.txt, content: !cel "bytes('hello')", contentType: text/plain, ifMatch: "\"4f1c09a2b7e35d68c0a9e1f2b3d4c5a6\"" }
```

```console
$ telo check ./telo.yaml
error  REFERENCE_KIND_MISMATCH  store: Acme.TapeStore is not a Blob.ConditionalStore
```

Acme's own test runs both published suites against its vault store; each case mints its own key prefix, so a shared vault needs no setup:

```yaml
kind: Telo.Application
metadata: { name: VaultConformance, version: 1.0.0 }
imports:
  Acme: ../
  BlobConformance:
    source: oci://ghcr.io/telorun/blob-conformance
    resources: { store: !ref vault }
  BlobConditionalConformance:
    source: oci://ghcr.io/telorun/blob-conditional-conformance
    resources: { store: !ref vault }
targets: [!ref BlobConformance.suite, !ref BlobConditionalConformance.suite]
---
kind: Acme.VaultStore
metadata: { name: vault }
vault: conformance
```

Handing the conditional suite the tape store instead:

```console
$ telo check ./tests/conformance.yaml
error  RESOURCE_INPUT_KIND_MISMATCH  imports.BlobConditionalConformance.resources.store: Acme.TapeStore is not a Blob.ConditionalStore
```

The contract promises only that different content gives a different `etag`; how a backend mints one is its own (S3 hashes the content, `blob-fs` mints a fresh one per write).

`blob-fs`'s writer takes the shard lock from `@telorun/file-lock` around the commit; the OS releases it if the process dies:

```ts
import { loadFileLock } from "@telorun/file-lock";

const { lockFile } = loadFileLock(addonPath); // the native file's path, resolved by the controller
const lock = await lockFile(`${root}/.locks/${shard}`, { signal });
try {
  // read the current header's etag, compare it with ifMatch, then rename the staged file into place
} finally {
  await lock.release();
}
```

On disk, `blob-fs` keeps one file per blob. Before, its header line:

```
{"v":1,"key":"documents/0b7e5c1a-4f2d-4b8e-9a51-2c6f0e3d7a19","contentType":"application/pdf"}
```

After, the same blob written again (a version-1 file is still read in place):

```
{"v":2,"key":"documents/0b7e5c1a-4f2d-4b8e-9a51-2c6f0e3d7a19","contentType":"application/pdf","etag":"\"4f1c09a2b7e35d68c0a9e1f2b3d4c5a6\""}
```

beside the root's new `.locks/` directory, one empty file per shard, named `00` to `ff` by the first byte of the key's SHA-256 and created on first write. A host with no lock file for its platform reads blobs and fails the first write:

```console
$ telo run ./telo.yaml
error  ERR_NATIVE_FILE_UNAVAILABLE  Cannot resolve native file 'file-lock' of module 'oci://ghcr.io/telorun/blob-fs': no entry matches this host (os=freebsd, arch=x64, libc=undetermined, abi=undetermined). The module ships it for: napi (linux/x64/glibc); napi (linux/arm64/glibc); napi (linux/arm/glibc); napi (linux/x64/musl); napi (linux/arm64/musl); napi (linux/arm/musl); napi (darwin/x64); napi (darwin/arm64); napi (win32/x64); napi (win32/arm64). A host outside that set needs a release of the module that ships a native layer for it.
```

### Refused before anything runs


```console
$ telo check ./telo.yaml      # with pathParams: { id: !cel "params.nope" }
error  CEL_UNKNOWN_FIELD  params has no field 'nope' (the page path declares: id)

$ telo check ./telo.yaml      # with url: { path: "/api/documents/{id}" } and no pathParams
error  PATH_PARAMETER_UNBOUND  url: {id} has no entry in pathParams

$ telo check ./telo.yaml      # with TaskBoard's priority meter moved into its query node's failure
error  CEL_UNKNOWN_IDENTIFIER  data is not bound here: a query's failure has no answer to read; read data in the query node's content

$ telo check ./telo.yaml      # with a component on a page reading !cel "row.title"
error  CEL_UNKNOWN_IDENTIFIER  row is not bound here: a component reads row only where a record is drawn — a table cell or a record layout's item content; to share one, export its Ui.ComponentExport and map the row where it is placed

$ telo check ./telo.yaml      # with props: { licenseKey: trial } written on the editor
error  SCHEMA_VIOLATION  props.licenseKey: must match pattern "^[0-9a-fA-F]{48}$"

$ telo check ./telo.yaml      # with the editor's props holding licenseKey and no url
error  SCHEMA_VIOLATION  props: must have required property 'url'

$ PDF_LICENSE_KEY=trial telo run ./telo.yaml
error  ERR_MANIFEST_VALIDATION_FAILED  variable pdfLicenseKey must match pattern "^[0-9a-fA-F]{48}$"
```

### Steps

1. **`blob`** — `Blob.ConditionalPut` owns every precondition decision, once for every backend: it reads `ifMatch` with `Crud.Api`'s grammar (a copy of it, pinned by Crud's own precondition cases), sends a single strong tag straight to `putIfMatch`, and for `*`, a list or a weak element first reads the blob's `etag` with the store's `getWithEtag` and puts with that tag, so a write between the two is refused; before raising `ERR_BLOB_PRECONDITION_FAILED` on a present blob it finishes the measured read of the source and compares its size, media type and SHA-256 with the stored blob's, answering success with the stored `etag` when they match. The `Blob.ConditionalStore` level: its store contract (`putIfMatch`, and `getWithEtag`, whose `found` carries `etag` and whose first pull fails when the `etag` has changed, used by `Blob.ConditionalGet` and nothing else; an absent blob fails a precondition; one strong tag compared; only different content is promised a different `etag`; a store never receives `*`, a list or a weak tag; `putIfMatch` compares and replaces atomically against every other write of the key from every process sharing the store, a rule the sequential suites cannot prove and each backend states how it keeps), the guard `isConditionalBlobStore` (checking both methods), `Blob.ConditionalPut` and `Blob.ConditionalGet`, `ERR_BLOB_PRECONDITION_FAILED`; a remote-store mapping table that says an `etag` is whatever strong validator the service gives and lists a backend only once it passes `blob-conditional-conformance` (S3, through step 8). The store suite becomes two published modules beside `blob`, `blob-conformance` and `blob-conditional-conformance`, each importing only `blob` and `assert`, taking its store as a `resources:` input, minting its own key prefix per run with `uuidv4()` and exporting one `Telo.Target` named `suite` (a nested library cannot be imported from outside its module); each with hub description, README, `categories: [Storage, Testing]` and a measured floor; `store-contract.md` says a backend runs both. Docs (`operations.md`, `store-contract.md`, whose "how the contract changes" rule stands and gains the conditional-level section: a level is recognised statically by the kind a backend extends and at run time by its own method) and the blob paragraph of the modules guide.
2. **`@telorun/file-lock`** — a new package under `packages/` (carrying a copy of the root `LICENSE`): an exclusive advisory lock on a file, prebuilt for the shipped tuples (Linux x64, arm64 and arm on glibc and musl, macOS x64 and arm64, Windows x64 and arm64 — the tuples `sqlite` ships); the lock is `flock` on Linux and macOS and `LockFileEx` on Windows, never POSIX `fcntl` (whose per-process locks would let two writers in one process both win), as a Node-API addon built per platform tuple, so it is bound to no Node version; acquisition is a non-blocking try retried with a backoff on the event loop, so a wait parks no thread and ends when the invocation is cancelled; where the OS refuses the lock the caller fails, naming the file. The addons are built by a `file-lock-addons` workflow and attached to a release of its own, `file-lock-addons-v<version>-<revision>` (a rebuild is a new revision, never a replacement), following `sqlite`'s musl addons; the order is publish the addons, pin them in `blob-fs`'s `sources:`, then release `blob-fs`.
3. **`blob-fs`** — `BlobFs.Store` extends the level, keeping one file per blob and the rename commit: content is staged and flushed outside the lock as today; then every write to a key (put, conditional put, delete) takes the shard lock `<root>/.locks/<h[0..2]>`, a conditional put compares `ifMatch` with the current header's `etag` (absent or different → `preconditionFailed`), the rename or unlink happens, and the lock is released. Reads take no lock. The header gains `etag` (a random 128-bit value, quoted) at format version 2; a version-1 file is read in place, its `etag` the SHA-256 of its content (`store.md` states the formula with a worked vector, for writers in other languages). The lock's native file per platform tuple ships in `blob-fs`'s artifact `native:` layers, each pinned by `sources:` to the `file-lock-addons` release, as `sqlite`, `pdf` and `image` ship theirs; the controller resolves it through the kernel's native-file resolution on its first write, hands the path to `loadFileLock` and keeps the binding on the store instance (a failed load is not kept), and never resolves it for a read. Runs both suites, imported by relative path; the two-process cases stay its own. Docs (`store.md`: layout, header, commit and lock; the supported tuples, `telo install --platform <tuple>` for an image baked for another architecture, and that a host outside the set reads but cannot write; that every process on one root must run a `blob-fs` release that takes the lock; that the guarantee holds among the processes of one host — stated as its exception to the contract's all-processes rule in its module and `BlobFs.Store` descriptions and README too, with `S3.Bucket` named for replicas on several hosts; that a process unable to take the lock, in any language, must not write a root).
4. **analyzer and kernel** — the path-parameter reader reaches a `Ui.RequestTarget` inside a direct `Ui.Component.props` value through the props' derived value schema, so `PATH_PARAMETER_UNBOUND` holds there as at every other address, on both halves; its check-run agreement pair gains this placement.
5. **`ui`** — `Ui.Component.props` declares the placement roots once, typed from the referrer and withheld where unbound, each withheld text saying what to do, as `Ui.Destination` declares them; `model` removed, with the library migration `UI_COMPONENT_MODEL_REMOVED`; `Ui.TableLayout.columns` binds `query` beside `row` and `params`, and `Ui.ComponentColumn.cell` forwards all three (`listing-layouts.md`'s table section); a prop declared `Ui.RequestTarget` is carried as an address spec wherever its export is placed — `Ui.Component.props` and `Ui.ComponentLayout.props` (given once and per record), the path-parameter check reaching both through the one props reach. Conformance rows in `addresses.json` for a component prop and for a layout prop given once and per record. `nodes.md` says a chosen tab's content stays mounted when another is chosen and reads again when shown again. A "how the component surface grows" section in `component.md` and `component-export.md`: for the life of the surface, `Ui.Component`'s and `Ui.ComponentExport`'s fields, the roots a `props` value reads and the delivery of a declared `Ui.RequestTarget` prop only gain things, and a change that would break that is a new kind; a fixture library under `modules/ui/tests/__fixtures__/` stands in for an external component module (an `Acme` library exporting a `Ui.ComponentExport` with a `Ui.RequestTarget` prop through `exports.resources`), placed directly by a manifest test on a page with a path variable. Docs (`component.md`, `component-export.md`, which also state how a library shares a row-reading cell: as a `Ui.ComponentExport`, mapped where it is placed), the hub UI guide (`apps/hub/guides/build-ui.md`) and the authoring primer.
6. **`ui-react`** — evaluate component props over those roots and expand address props with the existing expander, through the one prop expansion that component and layout props both take (`layouts-abi.md` states the delivery as `component-abi.md` does); a `tabs` node keeps each tab it has drawn mounted under the existing hidden wrapper (`styling.md`'s `tab-panel` row updated), and the read model gains one trigger beside `focus`, announcements and `reloadEvery`: a read that has been out of sight reads again when shown, keeping its last answer drawn and, when that read fails, its content mounted with the failure beside it, as a failed `reloadEvery` tick ("Hold, read, drop" and "Reading again" updated); `markUnsaved` in the host field list (the contract data file and `component-abi.md`, which also states that an address prop arrives resolved, app-relative, or not at all, that a component library imports `ui-react` at the earliest release carrying every host field and prop delivery it uses, and under "Instance stability" that props, address props included, change while a component stays mounted, so state read from an address is keyed to that address, and that a tab switch never unmounts a component, so one that reads data through `host.fetch` reads it again itself when it is shown again), joined to the renderer's leave guard; a `fill` node holding a component gives it a stretched box; a table's per-row scope carries `query`.
7. **Release** — one fragment per touched unit; `telo release floor` for the modules that adopt the widened `Ui.Component` and the conditional blob level; benefits-ledger entries for conditional blob writes (a repeated save answered as the save it repeats) and for address props on components.
8. **After that release, in the connectors repository: `aws/s3`** — `S3.Bucket` gains the optional `region` key (default `auto`, what R2-style services accept), signing every request with it, `docs/bucket.md` gaining its row and the README example rewritten to the declared schema; it extends `Blob.ConditionalStore`: `putIfMatch` sends `If-Match` on a single-request upload and on the completion of a multipart upload, a `412` and a missing key answering `preconditionFailed` (a `409 ConditionalRequestConflict`, which S3 answers for a conflicting operation still in flight and asks to retry, is a store failure, so the editor's retry settles it), and a multipart upload refused at completion aborted so it leaves no parts behind; before an instance's first conditional put in a process, one single-request put with an `If-Match` that cannot match to `<key>~conditional-write-probe-<uuid>` (`~` is outside the `Blob.Key` grammar, and beside the key it stays inside a prefix-scoped policy), shared by concurrent first calls — refused, the instance is trusted for the process; accepted, the probe object is deleted and that and every later conditional put fails, naming the resource, its `endpoint` and the probe key if the delete failed; any other answer fails that call only and the next probes again; `getWithEtag` answers the object's `ETag`, and its first pull asks with `If-Match`, so a replaced object fails it. Its `blob` pin bumped; both conformance suites imported by OCI pin and run in its end-to-end tests (with `region` omitted) against an S3-compatible server they start themselves through `Container.Instance` (an image pinned by digest that honours `If-Match`), run by a step of the connectors `ci.yml`, and against AWS S3 under `tests/live/` (with `region` set) by hand; the probe cases and a fake endpoint that ignores `If-Match` as manifest tests in `aws/s3/tests/`, over a loopback `Http.Server` on port 0; its docs gain the conditional section (the probe, its key, its cost of one request and the permissions it needs) and list the S3-compatible services the suite passed against.
9. **After that release, in the connectors repository: `pdf-net/sdk-pdf`** — a `pdf-net` vendor workspace (`pdf-net/telo-workspace.yaml`, base `oci://ghcr.io/telorun/pdf-net`, its own `.changes/`) and the module declared as above (`ui` and `ui-react` pinned through `telo upgrade`, `@sdk-pdf/react` pinned `>=1.0.1 <2`). A unit test of the editor component over a fake host and a stub vendor provider reached through a door production also uses (never module interception), run by a step the connectors `ci.yml` check job gains, `pnpm -r --if-present run test`; the browser checks below are its live suite in `pdf-net/sdk-pdf/tests/live/`. Its docs open with the vendor licence it needs, then state the direct placement and the variable `$ref`-ing `LicenseKey`, the CDN dependency, the per-document report to `license.sdk.pdf.net`, no offline use, the beta and unpinned SDK, the trial watermark, the tiers, incremental saves and the body bound, that a save is bytes only, the editor's load, save and conflict states, its English texts, the store to choose — `blob-fs` on one host, `S3.Bucket` across hosts — at the head of the recipe, that the documents mount belongs behind `authentication:`, the CSP an operator must allow (`script-src` / `style-src https://cdn.sdk.pdf.net`, `connect-src https://license.sdk.pdf.net`, `img-src blob: data:`), and the three routes and the upload form above as the recipe, and beside it that `If-Match` is read as `Crud.Api` reads it and a weak tag never matches, so a proxy that weakens ETags makes every save a 412. A fragment through `telo release add` in the vendor directory; its `requires.telo` floor measured there by `telo release floor`.

### Rejected

- **A module in Telo's standard library** — it would list closed-source, metered, document-reporting code as what ships with Telo, against the rule that MIT covers what an author links against; and co-locating one consumer beside `ui` protects only that consumer, while the growth rule protects every component library released elsewhere.
- **A connectors CI job testing against the newest `ui`, or a `restrictions:` entry** — the job finds a break only after authors could upgrade into it; the entry turns a break into a refusal and needs a bound edited by hand at each release.
- **A new `ui_react` generation, or the component feature-testing the host** — a generation for every additive host field must be listed by every host and still fails only at start; feature tests move the check into the browser for every component author; the `UiReact` import settles it in the module graph.
- **A blob store contract generation (`abi()`), or `ifMatch` and `etag` on the base operations** — a store without the capability is found only at run time, and every blob call through a store not yet re-released fails; the level names the capability where the analyzer reads it, and leaves every existing backend untouched.
- **An exclusive-create lock file, a leased lock, an in-process mutex, or numbered generations linked into place for `blob-fs`** — a crash leaves a lock file behind for ever; a lease lets a paused holder and a newcomer both win; a mutex lets two processes on one root both win; generations break plain puts on filesystems without hard links and multiply every operation's file calls.
- **A SQLite exclusive transaction as the shard lock** — makes a database's locking protocol the on-disk contract every kernel language and third-party writer of a root must implement, and puts `node:sqlite`, which Node 24 ships as experimental, under every plain put.
- **No conditional level on `blob-fs`** — every one-machine application would need an object store to stop two people overwriting each other.
- **Keeping `Ui.Component.model`, for every component or only an unreferenced or exported one, or leaving its `row` open** — two declarations of one type, of which only the placement's is checked against the data drawn, so a component reused across tables cannot be typed for both; a mode switched by reachability; or a typo in a library's own cell reported to every importer at code they cannot fix.
- **The editor kind declaring only `params`, or the host remounting on an address change** — forbids split views and list-detail pages, and a remount would cost every address-following component its state (a map its viewport).
- **A viewer kind or a `mode` field** — nothing asks for read-only yet; when something does it is a plain prop on `SdkPdf.editor`.
- **Exposing `rewrite`** — a rewrite silently breaks every digital signature in the document.
- **Last writer wins, or a hash compared before the put** — a concurrent save loses a whole document of edits; a check before the put leaves a window two writers both win.
- **An optional `If-Match` on the recipe's `PUT`** — any client that omits it replaces a whole document it has not seen.
- **`428 Precondition Required` for a missing `If-Match`** — the route's request schema already answers every missing input as one machine-readable 400 naming the header; a 428 would need a per-route mapping for one header.
- **Reload only, "Save as new document", or "Overwrite" on a 412** — Reload alone discards the second writer's edits; a new document couples the component to the create route and leaves orphans; Overwrite replaces edits its writer has never seen.
- **An edit lock** — needs expiry and orphans on a closed tab, for what a precondition solves.
- **A plain string `url`, or `basePath` plus `id`** — loses the path-parameter checks and leaves encoding to every author or every component.
- **A connector kind placing the editor (through `base:` forwards or a templated body)** — it costs every kind author a second mode of `base:` (or a connector-specific kind and an import `variables:` block) to save one prop line per placement, since a direct placement already reads the application's `variables`.
- **Delivering an address prop resolved only at `Ui.Component`, or refusing the type at `Ui.ComponentLayout`** — the next placer of an export repeats the gap; a refusal only marks a missing feature.
- **Asking before a tab switch, keeping a tab mounted only while it holds `markUnsaved()`, or host-held component state** — a view toggle becomes a discard question; a mount mode keyed to a runtime mark leaves a form without `state:` and every other tab state lost; a third-party SDK's in-memory document cannot be serialized.
- **Stating a revisited tab's staleness as intended, or revalidating it through live reload** — every multi-user application with tabs shows data as of the last visit; live reload revalidates documents, not data reads.
- **A docs list alone, an author-declared "no conditional writes" field, or no conditional level on `S3.Bucket`** — the list does not constrain the service deployed; a field relies on the author knowing and a wrong value still overwrites; without the level the several-hosts recipe has no conditional store.
- **Deriving `S3.Bucket`'s signing region from the endpoint host, or dropping AWS from the recipe** — a VPC, accelerate or proxied endpoint carries no region, so it fails with no key to fix; without AWS a module named `aws/s3` cannot reach AWS.
- **A one-tag `ifMatch` under another name, or refusing `*` and lists** — two names for one header, and an RFC-valid request answered differently from `Crud.Api` in the same application.
- **An idempotency key, or the editor re-downloading the document after a lost response** — a key needs a header every client sends and a key store; a browser-side comparison fixes one client and downloads up to 100 MiB.
- **Deciding a retry by status** — a store or proxy can answer anything after a commit, so the status cannot say whether a save landed; one read of the current `ETag` can.
- **Forwarding `query` to a table cell only, or withholding it there** — the column values beside the cell stay narrower, and a withheld text only tells an author to rebuild the table.
- **Each backend writing its own conformance cases, or copying telo's fixtures** — a backend in another repository is held to cases weaker than the contract, and a copy drifts at the first contract change.
- **Treating a `413` as a conflict** — Save disabled forces Reload, losing edits that one undo would let through.
- **Resending the same bytes after every failure, a "Save current version" control, giving up after N resends, or never resending** — a lost `413` or a proxy refusing the bytes traps the editor in resends; a second control asks the user what one read tells the editor; a count or no resend turns a landed save whose answer was lost into a false 412.
- **Writing without the lock on a host with no addon** — a plain put racing a conditional put from another process on the root, a 32-bit and a 64-bit container on one volume, silently lands a conditional put over a blob that no longer held its tag; one protocol, and a host outside the set reads but cannot write.
- **A version-1 `etag` from device, inode or mtime** — device and FUSE inode numbers change per mount and replica, so a pre-upgrade document answers a different tag on each replica and every save is a 412.
- **An `etag` on every `get`** — a plain read of a blob written before this release would hash it whole, even one `maxBytes` refuses unread.
- **A manifest-configured toolbar** — the content policy, not the toolbar, decides what a user may change, so a tool list restricts nothing.

## Verify

- `pnpm run test --include 'modules/blob-fs/tests/*.yaml'`: both store suites pass — a stale `ifMatch` stores nothing and raises `ERR_BLOB_PRECONDITION_FAILED`; `ifMatch: "*"` replaces a present blob and fails on an absent key; a list holding the current tag replaces, a list of stale tags and the current tag written weak fail; a committed put repeated with its old tag and the same bytes answers success and leaves the stored `etag` unchanged, while the same tag with different bytes of equal size fails; an empty `ifMatch` literal is `CONTRACT_INPUTS_MISMATCH`; different content gets a different `etag`; two `App.Instance` children on one root conditionally putting with one `etag` leave exactly one stored and a `ConditionalGet` reads the winner; a plain put racing a conditional put never leaves the conditional put's content stored over a blob that no longer held its `ifMatch`; after a delete no file for the key remains; a root written by today's release is read in place. `blob-fs`'s own test: rewriting identical content gives a new `etag`.
- A `blob-fs` unit test kills a writer with SIGKILL while it holds the lock, and the next put to that shard succeeds at once with no operator step; a plain `Get` opens one file and lists no directory.
- A version-1 fixture answers its documented `etag` vector, and a copy of it into another root (new inode, device and mtime) answers the same; a conditional put with that tag replaces it and leaves a version-2 header. A put through `blob-fs` loaded from a published artifact succeeds on a shipped tuple.
- `@telorun/file-lock`'s tests take, contend for and release one lock across two processes on every shipped tuple, and two writers in one Node process exclude each other; more concurrent writers than the threadpool has threads, contending across two processes on one root, all finish.
- `telo module manifest` for `blob-fs` lists a native layer per tuple; with the native file removed, a host reads a blob and fails a put with `ERR_NATIVE_FILE_UNAVAILABLE` naming its tuple.
- A fixture kind that `extends: Blob.Store` with only the four base methods works behind `Blob.Put` / `Get` / `Head` / `Delete` unchanged and is refused at `Blob.ConditionalPut.store` with `REFERENCE_KIND_MISMATCH`, pinned with `Assert.Manifest`.
- In the connectors repository: against AWS S3 and the end-to-end service the first conditional put makes one extra request and later ones none, and no object remains at the probe key; against the ignoring fake the first `Blob.ConditionalPut` fails naming the resource and endpoint, the document is unchanged and a second call fails with no request; a probe answered 503 fails that call and the next probes again. Both conformance suites pass on `S3.Bucket`, imported by OCI pin with no file copied from telo, against the container and against AWS S3 with `region: eu-central-1`; passing a base-only `Blob.Store` to `blob-conditional-conformance` fails `telo check` with `RESOURCE_INPUT_KIND_MISMATCH`; two applications on different machines sharing one bucket, saving one document with one `ETag`, answer one 204 and one 412.
- A manifest test in `pdf-net/sdk-pdf/tests/` drives the routes above with `Http.Request`: `POST` answers 201 with `Location`; `GET` answers 200 with an `ETag`; `PUT` with it answers 204 and a new one; `PUT` with the old one answers 412; `PUT` with none answers 400 naming `/headers/if-match`; a `POST` with no `file` part answers 400 and one over the bound 413, each with its problem.
- `telo check` accepts the example, the connector library and the direct `Ui.Component` placement (`params.id` and `query.project` type-check), a `Ui.ComponentColumn` cell reading `row.title` against the listing's model, and a component in a `Ui.CardLayout` item's content reading `row.title`; it refuses `params.nope` and `row.nope` in a cell (`CEL_UNKNOWN_FIELD`), `row` on a page (`CEL_UNKNOWN_IDENTIFIER`), an unbound `{id}` in the editor's `props.url` and on any direct `Ui.Component` (`PATH_PARAMETER_UNBOUND`), a literal malformed `props.licenseKey` and an editor placement without `url` (`SCHEMA_VIOLATION`); a malformed `PDF_LICENSE_KEY` fails `telo run` with `ERR_MANIFEST_VALIDATION_FAILED` naming `pdfLicenseKey`. Manifest tests in `ui` and `pdf-net/sdk-pdf` pin each; `telo migrate` on a manifest with `model:` removes it and the manifest still checks.
- In VS Code, a `!cel` inside `props.url.pathParams` on a `Ui.Component` holding `SdkPdf.editor` completes over `params` and reports `params.nope` at its line.
- `telo check` accepts a `Ui.ComponentColumn` cell with `props: { project: !cel "query.project" }` and a `Ui.ValueColumn.to` with `queryParams: { project: !cel "query.project" }` on the `/tasks` page, and refuses `query.nope` there (`CEL_UNKNOWN_FIELD`); a `ui-react` browser test sees the cell component receive the page's `project`.
- `ui` manifest tests: a component in a query node's `content` reads `data` typed from the query's model, one under a query naming `form:` reads `form`, one under a `Ui.Form`'s `onSubmit.result` reads `result`, `input` and `values`; `data.nope`, `form.nope`, `result.nope`, `input.nope` and `values.nope` are `CEL_UNKNOWN_FIELD`; `data` in a query node's `failure`, `result` in `onSubmit.failure` and `form` under a query naming no form are `CEL_UNKNOWN_IDENTIFIER` with the withheld text; a `ui-react` browser test sees a component in query `content` receive the answer as `data`.
- A fixture library exporting a named `Ui.Component` that reads `row.status` fails its own `telo check` with `CEL_UNKNOWN_IDENTIFIER` carrying the sharing text, and the same component shipped as a `Ui.ComponentExport` and placed in an importer's `Ui.ComponentColumn` with `row.status` checks.
- `modules/ui`'s fixture component test passes on every `ui` change, holding the growth rule for the shapes it exercises.
- An application importing `UiReact` at a release before this plan, plus `SdkPdf`: `telo check` reports nothing, the loaded `ui-react` is the connector's release, and the editor renders with `host.markUnsaved` a function and `url` a string.
- The check-run agreement suite's `PATH_PARAMETER_UNBOUND` pair, with the component-prop placement added, passes on both halves; the `addresses.json` rows for a component prop and a layout prop (once and per record) pass in `ui` and `ui-react`; the `ui-react` contract test that reads the host field data file finds `markUnsaved` and the `component-abi.md` table agrees with it.
- The served page document carries the key as a literal prop, and changing `PDF_LICENSE_KEY` changes it with no manifest edit — which also proves a browser-evaluated prop reads the application's variables.
- In `aws/s3`, a fake endpoint recording request headers never sees `If-Match: *` or a comma in `If-Match`, and the repeat case passes against AWS S3. Against the container and AWS S3, a put larger than one 8 MiB part with a stale `ifMatch` raises `ERR_BLOB_PRECONDITION_FAILED`, leaves the object unchanged and no incomplete multipart upload behind, and with the current tag replaces it.
- The connector's unit test, over a fake host and a stub vendor provider: a first `PUT` that commits with its response dropped, a read that gets no answer, then Retry: the read shows a new `ETag`, the original bytes are resent with the original `If-Match`, the `204`'s `ETag` is adopted and the edit made since is saved next, with no 412 toast; a `PUT` refused with no answer and nothing stored, then an undo and Save: the read shows the original `ETag` and Save sends the smaller bytes with it and answers 204; a fake proxy answering 403 to one byte pattern: after an edit Save stores; a 500 with nothing stored: Retry sends fresh bytes; a read answering another writer's `ETag`: the resend answers 412 and the conflict state follows; a load keeps the `ETag`; a save sends it as `If-Match`; a second Save cannot start while one is in flight; an edit made during a save stays unsaved and the next save sends the `ETag` the first returned; a 412 toasts, keeps the edits, offers Download and Reload and disables Save; every failure but a 412 keeps the edits and the unsaved mark and offers Retry and Download; `markUnsaved` is held while unsaved and released on a successful save; each load failure draws its state, a `200` without an `ETag` included, with Save never enabled; a `url` change with no edits loads the new address and later saves to it with its `ETag`; a change with edits keeps the loaded document and Save sends its `ETag` to its address; Discard opens the new address; a late response for the old address after a change is never opened.
- `ui-react` browser tests: a fixture component holding `markUnsaved()` asks before a navigation to another page or another path-variable value, before its surface closes (close button, Escape, a click outside) and before another record opens in that surface, exactly where a form holding unsaved input asks, and a query-only change that keeps it mounted re-renders it with no question; a `Ui.Form` without `state:` in tab A keeps its input across a switch to tab B and back with nothing asked, and leaving the page asks; a fixture component holding `markUnsaved()` in tab A keeps its state across the round trip and the leave guard holds while B is shown; a tab never chosen starts no request; a query in tab A, after a server-side change while B is shown, makes exactly one request when A is chosen again, keeps the old answer drawn until the new one arrives, and made none while B was shown; a typed field in A's form keeps its value while an untouched one takes the server's; a `visible` region switched on reads again; a re-read failing on return to tab A (offline, a 5xx) keeps A's typed form input and a `markUnsaved()` component's state drawn, with the failure beside them; a `ui` fixture layout export declaring `tiles` as `Ui.RequestTarget` with `pathParams: { id: !cel "row.id" }` gets each record's `record.props.tiles` encoded (`a b/c` as `a%20b%2Fc`), and an unbound `{id}` there is `PATH_PARAMETER_UNBOUND`.
- `pdf-net/sdk-pdf/tests/live/`, in a browser against the example: a document grown past the `PUT` bound over a throttled upload is stored by the next Save after an undo, whether its `413` arrived or not; the editor loads with one React copy (no hook errors); an id `a b/c` reaches the component as `/api/documents/a%20b%2Fc`; the editor under `fill: true` reaches the bottom of the page; an uploaded contract opens, an added text survives save and reload; a second tab's stale save keeps its edits and Download produces a PDF holding them; leaving with an unsaved edit asks first; on `/review`, uploading a second contract mid-edit (the editor's `url` following `?doc=`) keeps the edits, saves them to the first document, then opens the second; a signed fixture PDF still validates after a save.
- `telo module manifest oci://ghcr.io/telorun/pdf-net/sdk-pdf@0.1.0` shows a `browser` layer naming `@telorun/sdk-pdf` and lists the `UiReact` import, and the artifact holds no file from `cdn.sdk.pdf.net`.
- `docs/reference/standard-library.md` lists no PDF editor, and no Telo manifest, test or doc names `pdf-net` or `sdk-pdf`.
