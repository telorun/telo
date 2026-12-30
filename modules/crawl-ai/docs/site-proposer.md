# The site proposer

`CrawlAi.SiteProposer` is a proposer for a crawler's `proposers`: given `site`, `instructions`, `handlers`, `samples` and `previous` it asks a model for one candidate definition and answers `{ site, issues }`. It proposes HTML sites and JSON or XML APIs. `Crawl.ProposeSite` calls it, verifies the candidate on real pages and calls it again with the problems as `previous` until the candidate passes or the repairs end.

```yaml
proposers:
  ai:
    kind: CrawlAi.SiteProposer
    model: !ref model
    retry: { attempts: 3, initialDelay: 1s }
```

| Key | | |
| --- | --- | --- |
| `model` | required | Any model of any provider that can answer in a declared shape. |
| `retry` | 2 attempts | How a failed call to the model is re-attempted. |

The kind sets no provider options: the model's own `maxTokens`, temperature and timeout apply.

## What the model is asked

The system prompt explains what a site definition is. The user prompt holds the instructions, the site as its owner fixed it, the handlers with the JSON Schema of the record each takes, every sample page (address, the body it was requested with, status, media type, page type matched, how many links were kept and dropped, at most 50 kept ones, record or error, excerpt) and, on a repair, the previous definition with its problems. After the first call the samples also hold the pages the model's links reached, which is how it sees the pages behind an API's ids. It holds no credential: a site names its credential by key, and samples hold excerpts, never headers.

The answer is a closed object using only what every provider's structured output accepts — `type`, `properties`, `required`, `additionalProperties: false`, `items`, `enum` and `description`, every member required:

- `maxDepth`, `linkSelector`, `linkFollow` — each a value or null.
- `include`, `exclude` — lists of RE2 patterns, empty for none.
- `pageTypes` — `name`, `urls`, `mediaTypes` (empty for the extraction's, else HTML), `selector` (CSS, or null), `extraction` (`html`, `json` or `xml`), `namespaces` (a list of `{ prefix, uri }`, for `xml`), `links` (a CEL list of further requests, or null) and `handler` (or null).
- `fields` — a flat list of records: `pageType`, `name`, `parent` (or null), `selector`, `type` (`text`, `html`, `attr`, `url`, `number`, `integer`, `boolean`, `timestamp`, `xml`, `any`), `attr` (or null), `many`, `nullable`. A field's `selector` is a CSS selector, a JSON Pointer or an XPath, by its page type's `extraction`.

Only `pageTypes`, `links.selector`, `links.follow`, `scope.include`, `scope.exclude` and `maxDepth` are read from the answer; the definition's `name` and `seeds` are the caller's.

## From records to the definition

A model cannot answer a map, so extraction fields come as a list and the proposer builds `extract.fields` from it, as `Html.Extraction`, `Json.Extraction` or `Xml.Extraction`, the `selector` written as `selector`, `pointer` or `select`. An empty JSON `selector` is kept as `pointer: ""`, which reads the document, or the item a field is nested under, itself. `namespaces` becomes the XML extraction's map, the first of a repeated prefix. A field naming a `parent` becomes one of the parent's nested `fields`, one level deep; the parent then reads a record from each match and has no `type` of its own. `attr` is kept only for an HTML `attr` or `url`, and a repeated field is nullable only in JSON. A page type that reads no field has no `extract`.

A type, pointer or selector the format does not take is not judged here: the answer is passed on as written, and the crawl's definition check reports it at the field, which the next call is told. `site` in the output is therefore an open object, not a `Crawl.SiteDefinition`, and so is `previous.site` on a repair, which may be a candidate the check refused.

A row that cannot be placed is dropped and reported in `issues`, at its pointer in the definition, in this order:

| Code | Meaning |
| --- | --- |
| `CRAWL_AI_FIELD_PAGE_TYPE_UNKNOWN` | The field names a page type the answer does not define (pointer `/pageTypes`). |
| `CRAWL_AI_FIELD_NAME_DUPLICATE` | A page type has several fields of one name; every one of them is dropped. |
| `CRAWL_AI_FIELD_PARENT_UNKNOWN` | The field's parent is not a top-level field of the same page type. |

The loop feeds these issues back as `previous` beside the verification's own.

## An API that answers bare ids

The model builds an address from an id in `links`, and an API that lists ids does not say what address one has. Say it in the proposal's `instructions`; a wrong guess comes back as that page's error and costs a repair.

A `links` item may carry a request `body` on a crawler whose `savedRequestBodies` is on, only to an address the caller's `seeds.requests` name. The model is told to write one only for a read, but nothing can tell a GraphQL mutation from a query: give such a site a read-only credential.

## Failures

An invalid answer is sent back to the model once. Every model failure keeps its code and gains a message saying what to change:

| Code | Re-attempted | Fix |
| --- | --- | --- |
| `ERR_MODEL_ACCESS_DENIED` | no | Check the API key. |
| `ERR_MODEL_QUOTA_EXCEEDED` | no | Check the account's quota. |
| `ERR_MODEL_CONTEXT_TOO_LONG` | no | Lower `samples` or `maxExcerptLength` of the proposal. |
| `ERR_MODEL_CONTENT_REFUSED`, `ERR_MODEL_REQUEST_REJECTED`, `ERR_MODEL_CONTENT_UNSUPPORTED`, `ERR_AI_STRUCTURED_OUTPUT_REFUSED` | no | Change the instructions or the model. |
| `ERR_MODEL_RATE_LIMITED`, `ERR_MODEL_UNAVAILABLE`, `ERR_MODEL_TIMEOUT`, `ERR_MODEL_UNREACHABLE`, `ERR_MODEL_RESPONSE_INVALID` | yes | Raise `retry.attempts`, or try later. |
| `ERR_AI_STRUCTURED_OUTPUT_INVALID` | yes | Raise the model's `maxTokens`. |

A re-attempt waits as the endpoint's `Retry-After` says when it named a wait, else by `retry`. The policy's own `retryAfter` is not read, and `nonRetryable` adds codes to the terminal ones above.
