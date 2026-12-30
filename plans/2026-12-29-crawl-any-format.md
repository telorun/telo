---
status: done
priority: high
depends-on: []
packages: [analyzer, modules/codec, modules/json, modules/html, modules/xml, modules/crawl, modules/crawl-ai, modules/crawl-ui, modules/ui, modules/ui-react, docs, apps/hub]
refinement: ready
---

# A crawl reads any API and any format

## Problem

`Crawl` works HTML pages only. Many sites publish their content through an API and serve an empty HTML shell. On such a site, `GET /api/menu/1/articles` answers `application/json` with `limit`, `offset`, `total` and string ids. This application collects nothing from it:

```yaml
kind: Telo.Application
metadata: { name: RecordsArchive, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@<version>
  CrawlStore: { source: "oci://ghcr.io/telorun/crawl-sqlite@<version>", needs: { store: !ref store } }
  Console: oci://ghcr.io/telorun/console@<version>
needs: { store: { kind: Telo.DurableDirectory } }
targets: [!ref CrawlStore.stack, !ref worker]
---
kind: Crawl.Crawler
metadata: { name: crawler }
name: records
frontier: !ref CrawlStore.frontier
state: !ref CrawlStore.state
sites: !ref CrawlStore.sites
userAgent: AcmeArchive/1.0 (+https://acme.example/bot)
timeout: 1m
retry: { attempts: 3 }
---
kind: Crawl.Site
metadata: { name: records }
crawler: !ref crawler
name: records
seeds: { urls: ["https://records.acme.example/api/menu/1/articles"] }
pageTypes:
  - name: articles
    match: { urls: ["/api/menu/[0-9]+/articles"] }
    handler:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema: { type: object, required: [page], properties: { page: { $ref: "telo:Crawl/Page" } } }
      steps:
        - name: show
          invoke: { kind: Console.WriteLine }
          inputs: { output: !cel "string(inputs.page.url)" }
---
kind: Crawl.Worker
metadata: { name: worker }
crawler: !ref crawler
```

Six things stop it:

- **Only HTML is a page.** The JSON response is `identified` as a file from its first 4 KiB, and the handler is never called. The same holds for XML, CSV and every other format.
- **Links come only from `href`.** `links.selector` is a CSS selector. An API answers ids and offsets, and nothing turns them into addresses.
- **A file's content reaches nobody.** A linked PDF or DOC is listed by `Crawl.ListFiles` and never downloaded.
- **Only GET is sent.** GraphQL and POST search endpoints cannot be read.
- **`Accept` always asks for HTML first**, so an endpoint that negotiates answers its HTML form.
- **`CrawlAi.SiteProposer` cannot propose such a site.** Its answer holds only CSS selectors, and it is shown only pages reached by `href`, so it would never see an article of an API.

An XML feed or export and a SOAP-style API are the same case as JSON. Pages built by scripts are not part of the problem: `render.renderer` with `playwright-local`'s `RenderPage` already loads them in a local browser.

## Constraints

None.

## Surface

**Added**

- `json` — new module: typed values out of JSON documents.
- `Json.Extraction` — kind: typed fields read from JSON with JSON Pointers; key `fields`.
- `Json.Field` — shape: `{ pointer, type, many, nullable, fields }`.
- `ERR_JSON_MALFORMED`, `ERR_JSON_FIELD_MISSING`, `ERR_JSON_FIELD_CONVERSION` — failures of a called `Json.Extraction`.
- `Xml.Extraction` — kind: one typed record read from a whole XML document with XPath; keys `fields`, `namespaces`.
- `Xml.Field` — shape: the field grammar `Xml.Records` already has, exported.
- `Codec.Extraction` — abstract: reads typed fields from a document's bytes.
- `@telorun/codec`, `@telorun/json` — code exports: the extraction contract, and JSON's implementation of it.
- `match.mediaTypes` — page type key: the media types or ranges the page type reads.
- `links` — page type key: a CEL list of further requests, over `page` and `record`.
- `Crawl.Request` — shape of a `links` item written as an object: `{ url, text?, body?, contentType? }`.
- `seeds.requests` — requests with a body a run starts from.
- `Crawl.SeedRequest`, `Crawl.RequestBody` — shapes of a seed request and of a body.
- `savedRequestBodies` — crawler key, default `false`: whether saved sites, previews and proposals may send request bodies.
- `Crawl.Page.fileName`, `.link`, `.requestBody` — the name its `Content-Disposition` gives, the link it was reached by, the body it was requested with; each null when there is none.
- `Crawl.FrontierEntry.body`, `.contentType` — optional: the request body an entry is sent with.
- `Crawl.HtmlExtractionDefinition`, `Crawl.JsonExtractionDefinition`, `Crawl.XmlExtractionDefinition` — the three saved forms of `extract`, told apart by `kind`.
- `unreadableDefinition` of `Crawl.GetSite` and `CrawlUi.SiteAnswer` — a stored definition this crawl cannot read as `Crawl.SiteDefinition`, members that fit typed and the rest as stored; `definition` is null then.
- `Crawl.PreviewSample.mediaType`, `.request` — the sample's media type, and the request with a body it answers, else null.
- `Crawl.PreviewInput.requests` — requests with a body a preview fetches first, beside `urls`.
- `CRAWL_REQUEST_BODY_NOT_ALLOWED` — issue on a saved site or a preview with a request body while `savedRequestBodies` is off.
- `CRAWL_PAGE_TYPE_UNSEEN` — proposal issue: a kind of page the proposer was not shown.
- `ERR_CRAWL_PAGE_MALFORMED` — a page's body is not a document of the format its extraction reads.
- `ERR_CRAWL_LINKS_FAILED` — a page type's `links` failed, or asked for a request that may not be sent.
- `Ui.UnionField` — form field entering one of several record shapes: `discriminator`, and `variants`, a map from the discriminator's value to `{ model, label?, fields?, groups? }`.
- `type: union` — page document field a renderer draws for it.
- `UI_UNION_VARIANT_MISMATCH`, `ERR_UI_UNION_VARIANT_MISMATCH` — a variant whose `model` does not fix the discriminator to the variant's key.
- `Ui.InputField.allowBlank` — an empty control is the empty text instead of no value.
- `UI_FIELD_BLANK_UNSUPPORTED`, `ERR_UI_FIELD_BLANK_UNSUPPORTED` — `allowBlank` on a property that takes no empty text.
- `alsoReadBy` — key of `x-telo-ref`'s `outputTo`: the sibling field that reads the same output.

**Changed**

- `CONTRACT_SLOT_INPUTS_UNDECLARED` — not reported for a fed member the target does not declare while the field `alsoReadBy` names is written.
- `UI_FIELD_MODEL_MISMATCH`, `ERR_UI_FIELD_MODEL_MISMATCH` — also cover a `Ui.UnionField` whose property cannot hold a variant's `model`.
- `x-telo-referrer-rules`, `x-telo-resource-rules` — a condition reads through a named shape to its keywords.
- `extract` — page type key: takes any `Codec.Extraction`, and needs `handler` or `links` beside it, not `handler` alone. In a saved site it requires `kind`.
- `Html.Extraction` — extends `Codec.Extraction`; written and called as before.
- `page.mediaType` — the type the first bytes prove, else the declared one.
- `page.document` — holds no nodes on a page that is not HTML.
- `maxBodyBytes` — bounds every page, not only HTML.
- `Accept` request header — asks for the types of the page types whose written `match.urls` match the address.
- `handled` of `Crawl.RunCounts` — counts pages of every format, not only HTML; the share `review.maxExtractionFailureRatio` judges covers them too.
- `identified` of `Crawl.RunCounts` — counts non-HTML responses no page type matched.
- `CRAWL_SEEDS_EMPTY` — a site with only `seeds.requests` is not empty.
- `ERR_CRAWL_EXTRACTION_FAILED` — its `selector` value may be a JSON Pointer or an XPath.
- `CrawlAi.SiteProposer` — proposes JSON and XML page types and their `links`.
- `samples` given to a proposer — after the first call, also hold pages the verifications reached.
- `previous.site` and the answered `site` of a crawler's `proposers` — plain objects, since a candidate may not fit `Crawl.SiteDefinition`.
- `repairs` of a proposal — defaults to 4 instead of 2.
- `markup` of `Crawl.PreviewSample` — renamed `excerpt`, answered for every text format.
- `maxMarkupLength` of previews and proposals — renamed `maxExcerptLength`.
- `record` of `Crawl.PreviewSample` — long lists and texts are shortened.

**Removed**

- `Crawl.ExtractionDefinition` — replaced by the three shapes above.

## Vocabulary

`+1 −0`

**`alsoReadBy`** on `x-telo-ref`'s `outputTo`: a JSON Pointer to the sibling field that reads the same output.

- **Need:** page type `article` of the archive example extracts `attachments` for its `links`, and its handler, shared with other page types, only stores the page. Without the key, `telo check` refuses that handler for declaring no `record`.
- **Existing vocabulary:** `inputType`, `passes` and `outputTo` members all have to be declared by the target. An `inputs:` map at every handler would make each page type, saved ones included, spell out `page` and `record`.
- **A module:** cannot change what the analyzer refuses at a slot.
- **Widening:** relaxing the rule for every slot would accept a target ignoring a member it must honour, such as a bound.
- **Replacing:** no term becomes unneeded.
- **Future uses:** a poller whose fetch feeds a handler's `items` while its `next` expression reads the cursor; a mount whose credential source feeds a verifier while its throttle key reads the same presentation.
- **Editor:** a kind author sees it in the existing annotation completion and hover; site authors see nothing new.

## Impact

**Performance:** a page type that extracts HTML parses the page twice; a page is held in memory whole beside what is parsed from it, so memory grows with `concurrency` × `maxBodyBytes` and is several times that for JSON and XML.
**Complexity:** one extraction contract with three implementations, a request identity that includes a body, a proposal loop that shows new pages, one form field, one annotation key and two analyzer readers, spread over ten packages.

## Solution

Scrapy, Crawlee and Nutch share one pattern: selectors per format, one record shape downstream, and requests identified by address and body. The design follows it. It departs in one place: values are typed from declared fields, not read off an untyped `response.json()`, because `telo check` must judge them.

### What is a page

HTML is always a page. Any other response is a page when a page type reads its media type. The types a page type reads are the first of these that applies:

1. `match.mediaTypes`, when written: exact types, `image/*`, `*/*`, or a suffix range such as `application/*+json`.
2. The types its `extract` reads: JSON (`application/json`, `application/*+json`), XML (`application/xml`, `text/xml`, `application/*+xml`) or HTML.
3. HTML.

So a JSON page type states nothing about media types.

- **One resolved type is judged everywhere:** what the first 4 KiB prove, else what the server declared. A PDF sent as `application/octet-stream` is read by `application/pdf`.
- **Text formats are never guessed.** The detector proves binary signatures only. For JSON served as `text/plain`, the author writes `mediaTypes: [text/plain]` and separates it by `match.urls`. Without it the response is a file, and a preview shows its media type and no page type.
- **The body is read whole only when some page type's `urls` and types both match.** `selector` and `when` decide afterwards. A response that is neither HTML nor matched stays `identified`.
- **The rule is the same on every path:** a plain fetch, the client's fetch after a renderer declares something other than HTML, the client's answer after a failed render, and an address remembered as a file.

### Reading values

`extract` names a `Codec.Extraction`. Its fields are handed over as `record`, as today, so one handler takes the same record from an HTML site and an API.

- **`Json.Extraction`** reads fields by RFC 6901 pointer, relative to the enclosing match. Types are `text`, `number`, `integer`, `boolean`, `timestamp`, `url` and `any`. JSON `null` counts as missing.
- **`many: true` in JSON needs a list at its pointer.** An absent list is a missing field, unless `nullable: true` allows it. An API that renames its list therefore fails visibly instead of ending the crawl at its first page.
- **`Xml.Extraction`** reads by XPath with declared namespaces. Entities are refused, as everywhere in `xml`.
- **Any other format** is a kind extending `Codec.Extraction`, from any module, on a declared site, with no change to `crawl`. Where a CEL function reads the format, `links` can call it on `page.body`, as the CSV page type below does. A saved site reads records from HTML, JSON and XML; for other formats its handler gets the whole body.

**A handler that takes no `record`** is given none when `links` reads the record, and is refused otherwise, since the extraction would then be read by nobody.

**The contract.** An extraction is recognised by three members, as blob and queue stores are:

- the media types it reads by default;
- its evaluated settings, which join the site's result digest, so editing a pointer or a namespace fetches unchanged pages again;
- one call taking the bytes, the charset and the base address, and answering the fields, a malformed document, or a failed field with its path and selector.

The abstract declares an output of `{ fields }`, and each kind types `fields` from its own settings, as `Html.Extraction` does. That is what types `record` for the handler and `links`, for a kind of any module. Each kind keeps its own `invoke` contract beside the three members; JSON and XML take `{ content, baseUrl? }`. A saved site's extraction is never an instance, so `html`, `json` and `xml` each export the code that builds one from settings, and their own controllers use the same code. `codec` owns the contract and names no format.

A malformed body is `ERR_CRAWL_PAGE_MALFORMED`, and a missing or unconvertible field is `ERR_CRAWL_EXTRACTION_FAILED`. Both end as `extractionFailed`: the handler is skipped, nothing is retried, and `review.maxExtractionFailureRatio` counts it.

### Building links

`links` is a CEL list over `page` and, when `extract` is written, `record`. An item is text, a URL or a `Crawl.Request`.

- Addresses resolve against the page exactly as an `href`. An item yielding no http(s) address is dropped, counted and logged at `warn`.
- `links` adds to `links.selector` on HTML, its own links first. All then pass the one existing chain: `scope`, `links.follow`, `maxDepth`, `maxLinksPerPage`, `links.filter`.
- `text` becomes the link's text, which the link filter, file listing and failure examples show.
- After a failed extraction `links` is not evaluated. A failing expression is `ERR_CRAWL_LINKS_FAILED`, dead-lettered at once; the handler's write stays.
- In a saved site it spends the page's existing condition budget.
- The page's record keeps its followed links with their bodies. An API page answering 304, or unchanged in a sitemap, follows them again, as an HTML page does.

A next page costs a level of `maxDepth`, as in every established crawler. The docs give two ways around it: leave `maxDepth` out and bound the run with `scope` and `maxPages`, or emit every page of a listing from its first with `range()` when the API states a total. The second counts against the first page's `maxLinksPerPage`, so the docs say to raise it for a listing of more than about a thousand pages.

### File contents

There is no separate file handler. A page type reading `application/pdf` hands the whole content to its handler as `page.body`, under the same robots.txt, pacing, retry and `maxPages`.

`Crawl.ListFiles` keeps its meaning: every non-HTML response to a plain address is recorded, whoever reads it. An archive therefore still learns from `goneAt` and `changedAt` that an attachment was deleted or replaced. The row is written before the body is read whole, so a file over `maxBodyBytes` is listed and is also `ERR_CRAWL_PAGE_TOO_LARGE`.

### Requests with a body

A request with a `body` is a POST; there is no `method` key. An object or list is sent as JSON, or as a form when `contentType` says so; text is sent as written. Its size is bounded by the frontier's `maxMessageBytes`, since it travels in the queue.

- **Identity** is the digest of address, content type and body. A request with no body keeps today's identity.
- **It must be a read.** Delivery is at least once, so the crawl may repeat it, and sends it as `idempotent`.
- **Redirects:** 301, 302 and 303 continue as GET; 307 and 308 keep the body.
- **It is never conditional, never rendered and never listed as a file.** It is fetched in full on every run.
- **Link filters judge addresses**, so requests to one address are kept or dropped together.
- **Saved sites may not send one by default.** A saved site can name a stored credential, so a body would let whoever edits sites write to that API. `savedRequestBodies: true` allows it for saved sites, previews and proposals. While it is off, a body written in a definition or a preview is `CRAWL_REQUEST_BODY_NOT_ALLOWED`. The crawler publishes the setting, so an application managing it remotely refuses the same.
- **A saved site's `links` post only to addresses its own `seeds.requests` name**, compared without the query. A proposal cannot change `seeds`, so the caller decides where a model may post. Any other address is `ERR_CRAWL_LINKS_FAILED` and is never requested. A site declared in a manifest has no such limit.
- **What remains is documented:** a model can still write a GraphQL mutation to an address the caller seeded, so the proposal docs and the untrusted-input guide say to give such a site a read-only credential.
- **A computed body too large for the frontier** is `ERR_CRAWL_LINKS_FAILED`, not retried. A seed's is reported by the queue when the run starts.
- **Upgrade order:** every worker of a crawler is upgraded before a site using bodies is added, because an older worker cannot read such an entry.

### The `Accept` header

When page types with a written `match.urls` match the address and read something other than HTML, the request asks for their types, then `*/*` at a low weight. Every other request sends today's header. A page type without `urls` takes what arrives and never asks for it, so a CSV page type does not turn an API's answers into CSV. The description of `match.urls` says that it also asks for the format, which is what a negotiating API needs. A vendor type such as `application/vnd.acme.v2+json` is asked for by being listed in `mediaTypes`. Every other header stays the site's `client`'s.

### Saved sites and previews

- **Saved sites** write all of this as JSON, with `links` as CEL text. A stored definition whose `extract` has no `kind` is read as `Html.Extraction`, in the one place that reads stored definitions. It keeps its result digest, so nothing is fetched again.
- **A preview** answers `excerpt` for every text response, read by a page type or not, so an API can be sampled before any page type exists. HTML is reduced as today. JSON is re-printed with lists cut to three items and texts to 500 characters, before the total is cut at `maxExcerptLength`, so keys and nesting stay visible. Other text is cut; binary is null. `record` is shortened the same way. A failing `links` is the sample's `error`.
- **A preview reaches every kind of page.** It fetches the first link of each page before the second of any, so a list of twenty articles does not use up the samples before an attachment is reached.

### Proposing a JSON or XML site

`CrawlAi.SiteProposer` works from an API's address and instructions alone. Two things change.

**The loop shows the model what its links reached.** An API states ids, not links, so the first samples hold only the seeds. Each later call keeps the pages of the call before, each as last read, and adds what the last verification reached and the model lacks: one page of every page type and of every media type no page type matched, and one failing page of each where none is shown. So a later answer with wrong links cannot take away a page already seen. At most 20 pages are shown.

A verification always starts from the first samples, so a page the links no longer reach counts as not found. It fetches twice the larger of the first samples and the pages asked for, at most 20, so one seed still reaches a list, its articles and their attachments.

- **`CRAWL_PAGE_TYPE_UNSEEN` asks again about a page the model never saw.** A candidate gets it when its verification reached a page of one of its page types, or a non-HTML page none of them matched, and the prompt that produced it held no page of that kind. A page shown before counts under whatever page type now matches it. Unmatched HTML pages do not count, so an HTML proposal gains no call from them.
- **A good candidate is never lost to it.** The last candidate with no other issue is remembered, and saved when the repairs end without a better one.
- **`repairs` defaults to 4.** List, article and attachment take two, which leaves two for mistakes. A candidate that passes stops the loop as today.

**The model can answer any format.** Each proposed page type gains its extraction kind, media types, namespaces and `links`. A field keeps one `selector`, holding CSS, a JSON Pointer or an XPath according to its page type. Its types gain `boolean`, `timestamp`, `xml` and `any`, and a JSON field may be both `many` and `nullable`, for a list some pages leave out. A type or pointer that does not fit is reported by the definition check at the field and fed back, with no check of its own.

**The prompt** shows each sample's media type and at most 50 of its kept links beside their total, so a list of thousands does not overflow the model. It teaches:

- pointers relative to their parent, and `links` items;
- to leave a page not seen yet without fields and handler, since it is shown next;
- to write `urls` and a JSON media type when an address is an API but its sample is HTML, since the next sample then is its JSON;
- to write a `body` only for a read, to an address the seeds name.

An API that answers bare ids does not say what address an id has. The instructions should; a wrong guess comes back as that page's error and costs a repair. The docs say so.

### Editing one of several shapes: `Ui.UnionField`

The site form has no control for a value whose members depend on its `kind`. `Ui.UnionField` draws a chooser and then the chosen variant's fields. It serves any discriminated union; the settings page below uses it for a notification channel.

- A variant's key is the value the field writes, so two variants cannot share one. The chooser follows the written order.
- Switching keeps what was typed in each variant until the form is reset. Only the chosen one is checked and sent.
- An optional property can be left empty, which leaves it out: a page type may have no `extract`.
- A stored variant the form does not offer is shown read-only and saved unchanged, as any held value is.

**An empty text can be a value.** A JSON Pointer of `""` names the document itself, which an API answering a bare list needs. `allowBlank` on `Ui.InputField` sends an emptied control as `""`; the site form sets it on `pointer`, which stays required, so a forgotten one is still refused by `telo check`.

### Analyzer changes

`x-telo-context-ref-from` does not follow a contract typed by a schema projection, so `record` inside `links` would be untyped and a misspelled field would pass `telo check`. The annotation reads a contract as the contract resolver answers it: projections resolved, and a kind without a contract of its own taking the nearest along `extends`. That annotation accepts no new shape. `outputTo` gains `alsoReadBy`, and rules read through named shapes, so a union field over a property that cannot hold a variant is refused by `telo check` and not only at creation.

## Decisions

- **Extraction kinds, not a `page.json` member.** A member per format is untyped, and it changes `crawl` for every new format.
- **An open contract, not a list of kinds in `crawl`.** A binary format such as protobuf can be read by no CEL function, so a closed list would leave such an API unreadable.
- **Extractions are recognised by members and run by `crawl`, not invoked at the slot.** A saved site may not declare inline what a slot dispatches, and its extraction is never an instance.
- **No `decoder` on `Json.Extraction`.** It would make a JSON kind read CSV, and need a crawler map, a bound of its own and an exception to the default media types.
- **HTML is parsed twice.** Handing over the parsed page would put an HTML type into a contract for every format.
- **JSON Pointer, not JSONPath or JMESPath.** It is already a checked format in Telo; filtering is CEL's job in `links`.
- **`page.document` stays required.** Making it nullable would force a null guard on every HTML handler. `page.mediaType` says what a page is.
- **Media types default from the extraction.** Requiring them would need a refusal for the likeliest first mistake, where every response is silently recorded as a file.
- **Bytes, not a stream, for `page.body`.** A stream would hold the host's turn while a handler writes, and could not be replayed.
- **`maxBodyBytes` stays on the crawler.** Memory belongs to the application, not to whoever edits a saved site.
- **A file a page type reads stays in the inventory.** Taking it out would lose `goneAt` and `changedAt` exactly for the files an archive keeps.
- **POST is part of this change.** GraphQL and POST search are ordinary read APIs, and the crawl cannot reach them otherwise.
- **No `Accept` key.** Changing the client's header instead would need a client per address, which nobody editing a saved site can add.
- **An API's HTML view is recognised by the model, not by a second request.** Asking every HTML seed for JSON too would cost each HTML site a request, and sample a negotiating HTML site as JSON.
- **New pages are shown through `samples`.** Carrying them in `previous` would send pages twice. A separate exploration phase cannot work, since only the model can turn ids into addresses. Pages stay once shown, because a later answer with wrong links would otherwise take away what the model already read.
- **`Ui.UnionField`, not a JSON text box or a flat form shape.** A text box takes the typed form away from existing HTML sites. A flat shape needs a mapping that drops what it does not know.

## Complete examples after the change

### An archive of an API

Articles listed by page, each with attachments; an XML feed; a price list in CSV; a form-encoded search; a GraphQL catalogue read page by page; and an HTML board whose cards name articles only in an attribute:

```yaml
kind: Telo.Application
metadata: { name: RecordsArchive, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@<version>
  CrawlStore: { source: "oci://ghcr.io/telorun/crawl-sqlite@<version>", needs: { store: !ref store } }
  Html: oci://ghcr.io/telorun/html@<version>
  Json: oci://ghcr.io/telorun/json@<version>
  Xml: oci://ghcr.io/telorun/xml@<version>
  Csv: oci://ghcr.io/telorun/csv-codec@<version>
  BlobFs: oci://ghcr.io/telorun/blob-fs@<version>
needs: { store: { kind: Telo.DurableDirectory } }
variables: { archive: { env: ARCHIVE_DIR, type: string, x-telo-type: Telo.HostPath } }
targets: [!ref CrawlStore.stack, !ref worker]
---
kind: BlobFs.Store
metadata: { name: archive }
root: !cel "variables.archive"
---
kind: Crawl.Crawler
metadata: { name: crawler }
name: records
frontier: !ref CrawlStore.frontier
state: !ref CrawlStore.state
sites: !ref CrawlStore.sites
userAgent: AcmeArchive/1.0 (+https://acme.example/bot)
maxBodyBytes: 52428800
timeout: 2m
retry: { attempts: 3 }
---
kind: Crawl.Site
metadata: { name: records }
crawler: !ref crawler
name: records
seeds:
  urls:
    - https://records.acme.example/api/menu/1/articles?limit=20&offset=0
    - https://records.acme.example/notices.xml
    - https://records.acme.example/prices.csv
    - https://records.acme.example/board/
  requests:
    - url: https://records.acme.example/graphql
      body: { query: "query($after: String) { products(after: $after) { nodes { id name } pageInfo { hasNextPage endCursor } } }" }
    - url: https://records.acme.example/api/search
      contentType: application/x-www-form-urlencoded
      body: { phrase: budget, archived: "true" }
links: { selector: "main a[href]" }
maxPages: 20000
schedule: { every: 24h }
pageTypes:
  - name: articleList
    match: { urls: ["/api/menu/[0-9]+/articles"] }
    extract:
      kind: Json.Extraction
      fields:
        limit: { pointer: /limit, type: integer }
        offset: { pointer: /offset, type: integer }
        total: { pointer: /total, type: integer }
        articles: { pointer: /articles, many: true, fields: { id: { pointer: /id, type: text } } }
    # The first page names every other one, so a listing costs one level of depth.
    links: !cel >-
      record.articles.map(a, '/api/articles/' + a.id)
      + (record.offset == 0
        ? range((record.total - 1) / record.limit).map(i,
            '?limit=' + string(record.limit) + '&offset=' + string((i + 1) * record.limit))
        : [])
  - name: article
    match: { urls: ["/api/articles/[0-9]+$"] }
    extract:
      kind: Json.Extraction
      fields:
        attachments:
          pointer: /attachments
          many: true
          nullable: true
          fields: { id: { pointer: /id, type: text }, name: { pointer: /name, type: text } }
    links: !cel >-
      record.attachments == null ? []
        : record.attachments.map(f, {'url': '/api/attachments/' + f.id, 'text': f.name})
    handler: !ref saveContent
  - name: attachment
    match: { urls: ["/api/attachments/"], mediaTypes: ["*/*"] }
    handler: !ref saveContent
  - name: notices
    match: { urls: ["/notices\\.xml$"] }
    extract:
      kind: Xml.Extraction
      namespaces: { n: "urn:acme:notices" }
      fields: { articles: { select: "/n:notices/n:notice/@article", type: text, many: true } }
    links: !cel "record.articles.map(id, '/api/articles/' + id)"
  - name: search
    match: { urls: ["/api/search$"] }
    extract:
      kind: Json.Extraction
      fields: { articles: { pointer: /results, many: true, fields: { id: { pointer: /id, type: text } } } }
    links: !cel "record.articles.map(a, '/api/articles/' + a.id)"
  # The anchors in `main` are followed as well.
  - name: board
    match: { urls: ["/board/"] }
    extract:
      kind: Html.Extraction
      fields: { articles: { selector: "[data-article]", type: attr, attr: data-article, many: true } }
    links: !cel "record.articles.map(id, '/api/articles/' + id)"
  - name: prices
    match: { mediaTypes: [text/csv] }
    links: !cel "Csv.parse(string(page.body)).map(r, '/api/products/' + r.sku)"
  - name: product
    match: { urls: ["/api/products/"], mediaTypes: [application/json] }
    handler: !ref saveContent
  - name: catalogue
    match: { urls: ["/graphql$"] }
    extract:
      kind: Json.Extraction
      fields:
        hasNext: { pointer: /data/products/pageInfo/hasNextPage, type: boolean }
        cursor: { pointer: /data/products/pageInfo/endCursor, type: text, nullable: true }
    links: !cel >-
      record.hasNext && record.cursor != null
        ? [{'url': '/graphql', 'body': {
            'query': 'query($after: String) { products(after: $after) { nodes { id name } pageInfo { hasNextPage endCursor } } }',
            'variables': {'after': record.cursor}}}]
        : []
    # Every page of the catalogue has one address, so its body tells them apart.
    handler:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema: { type: object, required: [page], properties: { page: { $ref: "telo:Crawl/Page" } } }
      steps:
        - name: save
          invoke: { kind: BlobFs.Put, store: !ref archive }
          inputs:
            key: !cel "'catalogue/' + sha256(inputs.page.requestBody == null ? '' : inputs.page.requestBody) + '.json'"
            content: !cel "inputs.page.body"
            contentType: application/json
---
kind: Telo.Sequence
metadata: { name: saveContent }
inputType:
  kind: Telo.JsonSchema
  schema: { type: object, required: [page], properties: { page: { $ref: "telo:Crawl/Page" } } }
steps:
  - name: save
    invoke: { kind: BlobFs.Put, store: !ref archive }
    inputs:
      key: !cel "'records' + inputs.page.url.path"
      content: !cel "inputs.page.body"
      contentType: !cel "inputs.page.mediaType"
---
kind: Crawl.Worker
metadata: { name: worker }
crawler: !ref crawler
```

A misspelled field, `record.articels` in the first `links`, is refused by `telo check`:

```console
$ telo check telo.yaml
telo.yaml  Crawl.Site records  pageTypes[0].links
  error CEL_UNKNOWN_FIELD: 'record.articels' is not defined; 'record' has articles, limit, offset, total
```

A page whose body stops half-way, and one whose `links` divide by a `limit` of 0, are two failures of the run, as `Crawl.GetRun` answers them:

```yaml
- code: ERR_CRAWL_PAGE_MALFORMED
  pageType: articleList
  field: null
  handler: null
  status: null
  reason: null
  causeCode: null
  pages: 1
  displayMessage: { text: "{$url} is not a document page type '{$pageType}' can read: its body is cut short or of another format. Check with Crawl.Preview what the address answers; the next run of site {$name} reads it again.", context: null, lang: en, computed: false }
  data: { name: records, run: run_7kQ2mVz0aP4sT8wXc1LbNd, url: "https://records.acme.example/api/menu/1/articles?limit=20&offset=20", pageType: articleList }
  examples:
    - url: https://records.acme.example/api/menu/1/articles?limit=20&offset=20
      referrer: https://records.acme.example/api/menu/1/articles?limit=20&offset=0
      pageType: articleList
      linkText: ""
      displayMessage: { text: "{$url} is not a document page type '{$pageType}' can read: its body is cut short or of another format. Check with Crawl.Preview what the address answers; the next run of site {$name} reads it again.", context: null, lang: en, computed: false }
      data: { name: records, run: run_7kQ2mVz0aP4sT8wXc1LbNd, url: "https://records.acme.example/api/menu/1/articles?limit=20&offset=20", pageType: articleList }
- code: ERR_CRAWL_LINKS_FAILED
  pageType: articleList
  field: null
  handler: null
  status: null
  reason: null
  causeCode: ERR_EVALUATION_FAILED
  pages: 1
  displayMessage: { text: "The links of page type '{$pageType}' failed on {$url} with {$causeCode}. Fix the page type's links in site {$name}, checking them with Crawl.Preview; the next run reads the page again.", context: null, lang: en, computed: false }
  data: { name: records, run: run_7kQ2mVz0aP4sT8wXc1LbNd, url: "https://records.acme.example/api/menu/1/articles?limit=0&offset=0", pageType: articleList, causeCode: ERR_EVALUATION_FAILED }
  examples:
    - url: https://records.acme.example/api/menu/1/articles?limit=0&offset=0
      referrer: null
      pageType: articleList
      linkText: null
      displayMessage: { text: "The links of page type '{$pageType}' failed on {$url} with {$causeCode}. Fix the page type's links in site {$name}, checking them with Crawl.Preview; the next run reads the page again.", context: null, lang: en, computed: false }
      data: { name: records, run: run_7kQ2mVz0aP4sT8wXc1LbNd, url: "https://records.acme.example/api/menu/1/articles?limit=0&offset=0", pageType: articleList, causeCode: ERR_EVALUATION_FAILED }
```

### Reading JSON outside a crawl

```yaml
kind: Telo.Application
metadata: { name: OrderTotal, version: 1.0.0 }
imports:
  Json: oci://ghcr.io/telorun/json@<version>
  Console: oci://ghcr.io/telorun/console@<version>
variables: { order: { env: ORDER_JSON, type: string } }
targets:
  - name: order
    invoke:
      kind: Json.Extraction
      fields:
        total: { pointer: /order/total, type: number }
        invoice: { pointer: /order/invoice, type: url }
    inputs: { content: !cel "variables.order", baseUrl: "https://shop.acme.example/orders/7" }
  - name: show
    invoke: { kind: Console.WriteLine }
    inputs: { output: !cel "string(steps.order.result.fields.total) + ' ' + string(steps.order.result.fields.invoice)" }
```

```console
$ ORDER_JSON='{"order":{"total":12.5,"invoice":"/invoices/7.pdf"}}' telo run telo.yaml
12.5 https://shop.acme.example/invoices/7.pdf
$ ORDER_JSON='{"order":{"invoice":"/invoices/7.pdf"}}' telo run telo.yaml
ERR_JSON_FIELD_MISSING: field 'total' has nothing at /order/total
```

### An extraction kind of another module

A library reading MessagePack. A site takes it at `extract` as it takes `Json.Extraction`, with `record` typed from `fields`:

```yaml
kind: Telo.Library
metadata:
  name: MessagePack
  version: 0.1.0
  license: MIT
  description: Reads typed values out of MessagePack documents.
imports: { Codec: oci://ghcr.io/telorun/codec@<version> }
exports: { kinds: [Extraction] }
---
kind: Telo.Definition
metadata: { name: Extraction, description: Reads the named members of a MessagePack map as typed values. }
extends: Codec.Extraction
controllers: [pkg:telo/local/js?path=./nodejs/message-pack.mjs&local_path=./nodejs/src/index.ts#Extraction]
throws:
  codes: { ERR_MESSAGE_PACK_MALFORMED: { description: The bytes are no MessagePack document. } }
x-telo-schema-projection: { entries: /fields, key: type }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    required: [content]
    properties: { content: { x-telo-type: Telo.Bytes, description: The document. } }
outputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    required: [fields]
    properties: { fields: { x-telo-schema-projection-from: "" } }
schema:
  type: object
  additionalProperties: false
  required: [fields]
  properties:
    fields:
      description: The members to read, by name.
      type: object
      minProperties: 1
      additionalProperties:
        type: object
        additionalProperties: false
        required: [type]
        properties:
          type:
            type: string
            enum: [text, integer]
            x-telo-schema-map: { text: { type: string }, integer: { type: integer } }
```

An application crawling an API that answers MessagePack. `record.next` is an integer because its field says so:

```yaml
kind: Telo.Application
metadata: { name: ReadingsArchive, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@<version>
  CrawlStore: { source: "oci://ghcr.io/telorun/crawl-sqlite@<version>", needs: { store: !ref store } }
  MessagePack: ./message-pack
  Console: oci://ghcr.io/telorun/console@<version>
needs: { store: { kind: Telo.DurableDirectory } }
targets: [!ref CrawlStore.stack, !ref worker]
---
kind: Crawl.Crawler
metadata: { name: crawler }
name: readings
frontier: !ref CrawlStore.frontier
state: !ref CrawlStore.state
sites: !ref CrawlStore.sites
userAgent: AcmeArchive/1.0 (+https://acme.example/bot)
timeout: 1m
retry: { attempts: 3 }
---
kind: Crawl.Site
metadata: { name: readings }
crawler: !ref crawler
name: readings
seeds: { urls: ["https://meters.acme.example/readings/1"] }
maxPages: 1000
pageTypes:
  - name: reading
    match: { urls: ["/readings/[0-9]+$"], mediaTypes: [application/msgpack] }
    extract: { kind: MessagePack.Extraction, fields: { meter: { type: text }, next: { type: integer } } }
    links: !cel "record.next > 0 ? ['/readings/' + string(record.next)] : []"
    handler:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema:
          type: object
          required: [record, page]
          properties:
            record: { type: object, required: [meter], properties: { meter: { type: string } } }
            page: { $ref: "telo:Crawl/Page" }
      steps:
        - name: show
          invoke: { kind: Console.WriteLine }
          inputs: { output: !cel "inputs.record.meter" }
---
kind: Crawl.Worker
metadata: { name: worker }
crawler: !ref crawler
```

### Sites saved and proposed at run time

One application that saves a site reading XML and GraphQL, and proposes another from an API's address:

```yaml
kind: Telo.Application
metadata: { name: SiteOnboarding, version: 1.0.0 }
imports:
  Crawl: oci://ghcr.io/telorun/crawl@<version>
  CrawlAi: oci://ghcr.io/telorun/crawl-ai@<version>
  CrawlStore: { source: "oci://ghcr.io/telorun/crawl-sqlite@<version>", needs: { store: !ref store } }
  OpenAI: oci://ghcr.io/telorun/openai@<version>
  Http: oci://ghcr.io/telorun/http-client@<version>
  Console: oci://ghcr.io/telorun/console@<version>
needs: { store: { kind: Telo.DurableDirectory } }
secrets: { openaiKey: { env: OPENAI_API_KEY, type: string } }
targets: [!ref CrawlStore.stack, !ref onboard]
---
kind: Crawl.Crawler
metadata: { name: crawler }
name: partners
frontier: !ref CrawlStore.frontier
state: !ref CrawlStore.state
sites: !ref CrawlStore.sites
userAgent: AcmeArchive/1.0 (+https://acme.example/bot)
timeout: 1m
retry: { attempts: 3 }
savedRequestBodies: true
handlers:
  article:
    kind: Telo.Sequence
    inputType:
      kind: Telo.JsonSchema
      schema:
        type: object
        required: [record, page]
        properties:
          record: { type: object, required: [title], properties: { title: { type: string } } }
          page: { $ref: "telo:Crawl/Page" }
    steps:
      - name: show
        invoke: { kind: Console.WriteLine }
        inputs: { output: !cel "inputs.record.title" }
  content:
    kind: Telo.Sequence
    inputType:
      kind: Telo.JsonSchema
      schema: { type: object, required: [page], properties: { page: { $ref: "telo:Crawl/Page" } } }
    steps:
      - name: show
        invoke: { kind: Console.WriteLine }
        inputs:
          output: !cel >-
            (inputs.page.fileName != null ? inputs.page.fileName
              : inputs.page.link != null ? inputs.page.link.text : string(inputs.page.url))
            + ': ' + string(size(inputs.page.body)) + ' bytes'
proposers:
  ai:
    kind: CrawlAi.SiteProposer
    model:
      kind: OpenAI.ChatModel
      model: gpt-4o-mini
      request:
        kind: Http.Request
        client: { kind: OpenAI.Client, credential: { kind: Http.BearerToken, token: !cel "secrets.openaiKey" } }
---
kind: Telo.Sequence
metadata: { name: onboard }
steps:
  - name: saved
    invoke: { kind: Crawl.SaveSite, crawler: !ref crawler }
    inputs:
      actor: { kind: system, id: onboarding }
      site:
        name: notices
        seeds:
          urls: ["https://partner.acme.example/notices.xml"]
          requests:
            - url: https://partner.acme.example/graphql
              body: { query: "{ news { title } }" }
        pageTypes:
          - name: notices
            match: { urls: ["/notices\\.xml$"] }
            extract:
              kind: Xml.Extraction
              namespaces: { n: "urn:acme:notices" }
              fields: { documents: { select: "/n:notices/n:notice/n:document", type: text, many: true } }
            links: "record.documents.map(d, {'url': d, 'text': 'notice'})"
          - name: news
            match: { urls: ["/graphql$"] }
            extract:
              kind: Json.Extraction
              fields: { title: { pointer: /data/news/0/title, type: text } }
            handler: article
          - name: document
            match: { mediaTypes: [application/pdf] }
            handler: content
  - name: proposed
    invoke: { kind: Crawl.ProposeSite, crawler: !ref crawler }
    inputs:
      actor: { kind: system, id: onboarding }
      proposer: ai
      site:
        name: records
        seeds: { urls: ["https://records.acme.example/api/menu/1/articles?limit=20&offset=0"] }
      instructions: >-
        Every article's title, and every attachment as a file. An article is at
        /api/articles/<id>, an attachment at /api/attachments/<id>.
      handlers: [article, content]
```

The model is called three times. It answers the list page with links to the articles, then sees an article and writes its `title` and the links to attachments, then sees a PDF and names its handler. The draft it saves:

```yaml
name: records
seeds: { urls: ["https://records.acme.example/api/menu/1/articles?limit=20&offset=0"] }
pageTypes:
  - name: list
    match: { urls: ["/api/menu/[0-9]+/articles"] }
    extract:
      kind: Json.Extraction
      fields: { articles: { pointer: /articles, many: true, fields: { id: { pointer: /id, type: text } } } }
    links: "record.articles.map(a, '/api/articles/' + a.id)"
  - name: article
    match: { urls: ["/api/articles/[0-9]+$"] }
    extract:
      kind: Json.Extraction
      fields:
        title: { pointer: /title, type: text }
        attachments: { pointer: /attachments, many: true, fields: { id: { pointer: /id, type: text } } }
    links: "record.attachments.map(f, '/api/attachments/' + f.id)"
    handler: article
  - name: attachment
    match: { urls: ["/api/attachments/"], mediaTypes: [application/pdf] }
    handler: content
```

After its second answer, the model had not seen a PDF, so it was sent back with this issue and the PDF's sample:

```yaml
pointer: /pageTypes
code: CRAWL_PAGE_TYPE_UNSEEN
message: "the links reach application/pdf pages no page type matches, such as https://records.acme.example/api/attachments/3, and you had not seen one. It is among the samples now: add a page type for it if the instructions ask for it"
```

Without `savedRequestBodies: true`, the first step fails and stores nothing:

```yaml
code: ERR_CRAWL_SITE_INVALID
data:
  name: notices
  issues:
    - pointer: /site/seeds/requests/0/body
      code: CRAWL_REQUEST_BODY_NOT_ALLOWED
      message: "this crawler does not let saved sites send request bodies; set its savedRequestBodies to true"
```

### A preview

Before, an API's page could not be judged:

```yaml
input: { maxMarkupLength: 4000, site: { name: records, seeds: { urls: ["https://records.acme.example/api/menu/1/articles"] } } }
sample: { url: "https://records.acme.example/api/menu/1/articles", status: 200, pageType: null, followed: [], dropped: 0, markup: null }
```

After, with no page type written yet:

```yaml
input: { maxExcerptLength: 4000, site: { name: records, seeds: { urls: ["https://records.acme.example/api/menu/1/articles"] } } }
sample:
  url: https://records.acme.example/api/menu/1/articles
  request: null
  status: 200
  mediaType: application/json
  pageType: null
  followed: []
  dropped: 0
  excerpt: '{"limit":20,"offset":0,"total":45,"articles":[{"id":"7"},{"id":"9"},{"id":"12"},"… 17 more"]}'
```

An endpoint taking a body is previewed by naming the request:

```yaml
input:
  site: { name: news, seeds: { requests: [{ url: "https://partner.acme.example/graphql", body: { query: "{ news { title } }" } }] } }
  requests: [{ url: "https://partner.acme.example/graphql", body: { query: "{ news { title } }" } }]
sample:
  url: https://partner.acme.example/graphql
  request: { url: "https://partner.acme.example/graphql", body: { query: "{ news { title } }" }, contentType: application/json }
  status: 200
  mediaType: application/json
  pageType: null
  followed: []
  dropped: 0
  excerpt: '{"data":{"news":[{"title":"Office hours in January"}]}}'
```

### A form over one of several shapes

The stored route goes to a pager, which this page does not offer. It is shown read-only, and saving another name sends it back unchanged.


```yaml
kind: Telo.Application
metadata: { name: AlertSettings, version: 1.0.0 }
lang: en
imports:
  Http: oci://ghcr.io/telorun/http-server@<version>
  Ui: oci://ghcr.io/telorun/ui@<version>
  UiReact: oci://ghcr.io/telorun/ui-react@<version>
  Console: oci://ghcr.io/telorun/console@<version>
ports: { http: { env: PORT, default: 8080, protocol: http } }
targets: [!ref server]
---
kind: Telo.JsonSchema
metadata: { name: EmailChannel }
schema:
  type: object
  title: E-mail
  additionalProperties: false
  required: [type, to]
  properties:
    type: { const: email }
    to: { type: string, title: Address }
---
kind: Telo.JsonSchema
metadata: { name: WebhookChannel }
schema:
  type: object
  title: Webhook
  additionalProperties: false
  required: [type, url]
  properties:
    type: { const: webhook }
    url: { type: string, format: uri, title: URL }
    headers: { type: object, title: Headers, additionalProperties: { type: string } }
---
kind: Telo.JsonSchema
metadata: { name: PagerChannel }
schema:
  type: object
  title: Pager
  additionalProperties: false
  required: [type, code]
  properties: { type: { const: pager }, code: { type: string, title: Code } }
---
kind: Telo.JsonSchema
metadata: { name: AlertRoute }
schema:
  type: object
  additionalProperties: false
  required: [name, channel]
  properties:
    name: { type: string, title: Name }
    channel:
      title: Send to
      anyOf: [{ $ref: "telo://Self/EmailChannel" }, { $ref: "telo://Self/WebhookChannel" }, { $ref: "telo://Self/PagerChannel" }]
---
kind: UiReact.App
metadata: { name: settings }
title: Alert settings
theme: !ref UiReact.defaultTheme
router:
  kind: Ui.PageRouter
  pages:
    - kind: Ui.Page
      metadata: { name: route }
      path: /
      title: Alert route
      children:
        - kind: Ui.QueryView
          query: { kind: Ui.Query, model: !ref AlertRoute, url: { path: /api/route } }
          content:
            - kind: Ui.Form
              model: !ref AlertRoute
              initialValues: !cel "data"
              afterSubmit: keep
              fields:
                - name
                - kind: Ui.UnionField
                  property: channel
                  discriminator: type
                  variants:
                    email: { model: !ref EmailChannel }
                    webhook:
                      model: !ref WebhookChannel
                      label: Web address
                      groups: [{ name: request, label: Request }]
                      fields:
                        - { kind: Ui.InputField, property: url, group: request }
                        - { kind: Ui.KeyValueField, property: headers, group: request }
              onSubmit:
                label: Save
                mutation: { kind: Ui.Mutation, inputModel: !ref AlertRoute, url: { path: /api/route } }
                inputs: { name: !cel "values.name", channel: !cel "values.channel" }
---
kind: Http.Api
metadata: { name: api }
routes:
  - request: { path: /route, method: GET }
    returns:
      - status: 200
        content:
          application/json:
            schema: { type: object, additionalProperties: true }
            body: { name: On call, channel: { type: pager, code: "42" } }
  - request: { path: /route, method: POST, schema: { body: { type: object, additionalProperties: true } } }
    handler: { kind: Console.WriteLine }
    inputs: { output: !cel "json(request.body)" }
    returns: [{ status: 204 }]
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - { path: /api, mount: !ref api }
  - { path: /, mount: !ref settings }
```

The field as a renderer receives it in the page document, each variant's `model` being its shape's JSON Schema:

```json
{
  "type": "union",
  "property": "channel",
  "label": {"text": "Send to", "context": null, "lang": "und", "computed": false},
  "description": null,
  "labels": [],
  "present": {},
  "discriminator": "type",
  "variants": [
    {
      "value": "email",
      "label": {"text": "E-mail", "context": null, "lang": "und", "computed": false},
      "model": {"type": "object", "title": "E-mail", "additionalProperties": false, "required": ["type", "to"], "properties": {"type": {"const": "email"}, "to": {"type": "string", "title": "Address"}}},
      "fields": [
        {"type": "input", "property": "to", "label": {"text": "Address", "context": null, "lang": "und", "computed": false}, "description": null, "labels": [], "control": "auto", "allowBlank": false}
      ],
      "groups": []
    },
    {
      "value": "webhook",
      "label": {"text": "Web address", "context": null, "lang": "en", "computed": false},
      "model": {"type": "object", "title": "Webhook", "additionalProperties": false, "required": ["type", "url"], "properties": {"type": {"const": "webhook"}, "url": {"type": "string", "format": "uri", "title": "URL"}, "headers": {"type": "object", "title": "Headers", "additionalProperties": {"type": "string"}}}},
      "fields": [
        {"type": "input", "property": "url", "group": "request", "label": {"text": "URL", "context": null, "lang": "und", "computed": false}, "description": null, "labels": [], "control": "auto", "allowBlank": false},
        {"type": "keyValue", "property": "headers", "group": "request", "label": {"text": "Headers", "context": null, "lang": "und", "computed": false}, "description": null, "control": "text"}
      ],
      "groups": [{"name": "request", "label": {"text": "Request", "context": null, "lang": "en", "computed": false}, "description": null}]
    }
  ]
}
```

Written `sms: { model: !ref WebhookChannel }`, the variant is refused:

```console
$ telo check telo.yaml
telo.yaml  Ui.UnionField  variants.sms
  error UI_UNION_VARIANT_MISMATCH: has a model whose 'type' is 'webhook', not 'sms'. Name the variant by the value its model fixes
```

## Verify

**Pages and values**

- An HTML-only site has the same outcomes, counts, `Accept` header and result digest as before the change.
- A JSON and an XML response each reach a handler as a typed `record`, and one handler takes the same record from an HTML site and a JSON site.
- A JSON page type with no `mediaTypes` reads `application/json` and `application/vnd.acme.v2+json`.
- A CSV response's `links` read its rows through `Csv.parse`, and a handler gets its body whole.
- An extraction kind declared in a test library is accepted at `extract` with no change to `crawl`, a misspelled field of its `record` is `CEL_UNKNOWN_FIELD`, and its failed field is `ERR_CRAWL_EXTRACTION_FAILED` naming the field and its selector.
- After an edit of only `namespaces`, a page answering 304 before is fetched and extracted again.
- A PDF sent as `application/octet-stream` is read by `application/pdf`, reaches the handler byte for byte and is listed by `Crawl.ListFiles`. Once it answers 404, its row has `goneAt`.
- A body one byte over `maxBodyBytes` is `ERR_CRAWL_PAGE_TOO_LARGE` and still listed; a truncated JSON body is `ERR_CRAWL_PAGE_MALFORMED` with outcome `extractionFailed` and no retry.
- An API that renames its list is `ERR_CRAWL_EXTRACTION_FAILED` at that field.
- An empty HTML page has nodes in `page.document`; a JSON page has none.
- A 100 KiB JSON body at an address `render` matches arrives whole, through a renderer that answers it and through one that fails.
- An endpoint answering HTML to browsers and JSON to `application/json` answers JSON to a JSON page type, also when a CSV page type without `urls` is listed first.

**Links and requests**

- A listing of 45 articles requests three list pages and 45 articles, all lists within one level of depth.
- `record.articels` in `links` is `CEL_UNKNOWN_FIELD`, `record` without `extract` is `CEL_UNKNOWN_IDENTIFIER`, and an item of another type is `CEL_TYPE_ERROR`.
- Two bodies at one address are two entries; one body found twice is one. A 303 continues as GET, and a 307 repeats the body.
- An API list answering 304 on the second run follows its articles again, and a POST among its links is sent as the same POST.
- With `savedRequestBodies` off, a saved seed body is refused at `/site/seeds/requests/0/body`, by the crawler's application and by one managing it remotely, and a preview naming a body sends nothing.
- With it on, a saved site's `links` posting to an address no seed request names is `ERR_CRAWL_LINKS_FAILED`, and the server receives no request. The same holds while a proposal is verified.
- A computed body over the frontier's `maxMessageBytes` is `ERR_CRAWL_LINKS_FAILED`, with no retry.
- A kind extending an extraction kind without an `outputType` of its own types `record` the same way.
- A handler declaring no `record` is accepted beside `links` and gets none; without `links` it is `CONTRACT_SLOT_INPUTS_UNDECLARED`, on a declared and on a saved site.
- An extraction whose record the handler does not take is `CONTRACT_INPUTS_MISMATCH`; a kind that is no extraction is `REFERENCE_KIND_MISMATCH`.

**Proposing an API** — manifest tests in `crawl-ai` over a local JSON API (one seed: a list of ids; articles, one without `attachments`; one PDF). The model is a fixture `Ai.Model` owned by `ai`, beside its echo model, that answers only from what its prompt holds; the live test below is its counterpart

- The model writes the article's fields only when an article's excerpt is in its prompt, and the attachment's handler only when a PDF is. The draft holds all three page types after exactly three calls.
- The draft, activated and run, hands every article and the PDF to its handler once.
- A model answering list and article correctly at once is asked again with `CRAWL_PAGE_TYPE_UNSEEN` for the attachment. With `repairs: 0`, or when every later answer is broken, that candidate is saved.
- An API answering HTML unless asked for JSON is proposed whole, its JSON fields written only once JSON is in the prompt.
- A wrong list pointer comes back as `ERR_CRAWL_EXTRACTION_FAILED` at the field, and a field type JSON lacks as `SCHEMA_VIOLATION` at its `type`.
- Beyond 50 kept links, a longer list adds nothing to the prompt but its total.
- An XML feed and a GraphQL-only site are each proposed, verified and saved.
- After correct answers for list, article and PDF, an answer whose `links` reach nothing is followed by a prompt still holding the article and the PDF. One whose `include` excludes the articles is `CRAWL_PAGE_TYPE_UNMATCHED`, although an article is in the prompt.
- Of three articles, only the one without `attachments` fails, and the next prompt holds that article's excerpt. An article answering 500 in a later verification keeps its earlier excerpt.
- A candidate renaming `article` to `story` gets no `CRAWL_PAGE_TYPE_UNSEEN`.
- The existing HTML proposal tests pass with the same number of model calls, and every repair's prompt still holds the first samples.
- In `modules/crawl-ai/tests/live/`, a real model proposes the same local API, and the draft holds the three page types.

**Saved sites and screens**

- A saved HTML definition stored with no `kind` opens in the form, and an unchanged save writes no revision.
- A page type with no `extract` opens empty and stays without one; clearing one removes it.
- Switching HTML to JSON and back restores the HTML fields; saved as JSON, no HTML member remains.
- A stored definition this crawl cannot read (an unknown `extract.kind`, an unknown key) is answered whole in `unreadableDefinition`, opens in the form with the unknown extraction read-only, and leaves other sites listed and crawled. When it is the active revision, its site is `invalid`. A save still holding what cannot be read is refused at that place and stores nothing; one replacing it succeeds.
- A site reading a top-level JSON list is declared, proposed, saved, reopened and saved again with `pointer: ""` intact.
- A literal unknown `extract.kind` passed to `Crawl.SaveSite` or a preview is `CONTRACT_INPUTS_MISMATCH` in `telo check`.
- A union field over a string property, or with a variant the property's `anyOf` does not admit, is `UI_FIELD_MODEL_MISMATCH` at the variant, in both; `anyOf` and `oneOf` of named shapes, a single shape and an open object are accepted.
- `UI_UNION_VARIANT_MISMATCH` fails `telo check`, with its twin at creation.

**End to end**

- A test server answering the API of the Problem section — paged lists with string ids, articles, older versions and PDF attachments — is crawled whole: every list page is requested once, and every article, version and attachment reaches a handler once.

## Bookkeeping

- **Docs:** `crawl`'s crawler, files, routes, saved-sites, preview, proposals, link-filter, failures and two-applications pages; the `codec`, `html`, `xml` and new `json` module docs; `crawl-ai`'s proposer page; `crawl-ui`'s admin page; `ui`'s field-kinds page; the guides on crawling websites and on untrusted input (`savedRequestBodies`). The crawler page advises keeping API addresses out of `render.urls`, where each costs a wasted render, and keying a handler's write by `page.requestBody` too when bodies are used.
- **Site form:** `mediaTypes`, `links`, `seeds.requests` with the body as JSON text, and `extract` as a `Ui.UnionField` of the three formats.
- **Conformance vectors:** `ui`'s new union file, and rows for held values, server issues and merge patches.
- **Guides for agents:** `modules/CLAUDE.md` (what a page is, `Codec.Extraction`), the analyzer guide (the annotation's reader), the hub's UI guide, which is at its size limit: `Ui.UnionField` joins its list of field kinds, and the sentence repeating the `crud` heading goes.
- **Ledger:** one entry for crawling APIs and files, one for forms over a value of several shapes.
- **Release:** `telo release floor` for every module touched; one `Added` fragment per unit, `crawl`'s stating the preview renames and that a saved `extract` requires `kind`. `json` ships its own `LICENSE` and is listed in `release.units`.
- **Generated:** `pnpm run generate:docs`.
