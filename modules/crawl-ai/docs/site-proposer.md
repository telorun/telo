# The site proposer

`CrawlAi.SiteProposer` is a proposer for a crawler's `proposers`: given `site`, `instructions`, `handlers`, `samples` and `previous` it asks a model for one candidate definition and answers `{ site, issues }`. `Crawl.ProposeSite` calls it, verifies the candidate on real pages and calls it again with the problems as `previous` until the candidate passes or the repairs end.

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

The system prompt explains what a site definition is. The user prompt holds the instructions, the site as its owner fixed it, the handlers with the JSON Schema of the record each takes, every sample page (address, status, page type matched, links kept and dropped, record or error, markup) and, on a repair, the previous definition with its problems. It holds no credential: a site names its credential by key, and samples hold markup, never headers.

The answer is a closed object using only what every provider's structured output accepts — `type`, `properties`, `required`, `additionalProperties: false`, `items`, `enum` and `description`, every member required:

- `maxDepth`, `linkSelector`, `linkFollow` — each a value or null.
- `include`, `exclude` — lists of RE2 patterns, empty for none.
- `pageTypes` — `name`, `urls`, `selector` (or null) and `handler` (or null).
- `fields` — a flat list of records: `pageType`, `name`, `parent` (or null), `selector`, `type` (`text`, `html`, `attr`, `url`, `number`, `integer`), `attr` (or null), `many`, `nullable`.

Only `pageTypes`, `links.selector`, `links.follow`, `scope.include`, `scope.exclude` and `maxDepth` are read from the answer; the definition's `name` and `seeds` are the caller's.

## From records to the definition

A model cannot answer a map, so extraction fields come as a list and the proposer builds `extract.fields` from it. A field naming a `parent` becomes one of the parent's nested `fields`, one level deep; the parent then reads a record from each match and has no `type` of its own. `attr` is kept only for `attr` and `url`, and a repeated field is never nullable. Nested `fields` are written only when there are any.

A row that cannot be placed is dropped and reported in `issues`, at its pointer in the definition, in this order:

| Code | Meaning |
| --- | --- |
| `CRAWL_AI_FIELD_PAGE_TYPE_UNKNOWN` | The field names a page type the answer does not define (pointer `/pageTypes`). |
| `CRAWL_AI_FIELD_NAME_DUPLICATE` | A page type has several fields of one name; every one of them is dropped. |
| `CRAWL_AI_FIELD_PARENT_UNKNOWN` | The field's parent is not a top-level field of the same page type. |

The loop feeds these issues back as `previous` beside the verification's own.

## Failures

An invalid answer is sent back to the model once. Every model failure keeps its code and gains a message saying what to change:

| Code | Re-attempted | Fix |
| --- | --- | --- |
| `ERR_MODEL_ACCESS_DENIED` | no | Check the API key. |
| `ERR_MODEL_QUOTA_EXCEEDED` | no | Check the account's quota. |
| `ERR_MODEL_CONTEXT_TOO_LONG` | no | Lower `samples` or `maxMarkupLength` of the proposal. |
| `ERR_MODEL_CONTENT_REFUSED`, `ERR_MODEL_REQUEST_REJECTED`, `ERR_MODEL_CONTENT_UNSUPPORTED`, `ERR_AI_STRUCTURED_OUTPUT_REFUSED` | no | Change the instructions or the model. |
| `ERR_MODEL_RATE_LIMITED`, `ERR_MODEL_UNAVAILABLE`, `ERR_MODEL_TIMEOUT`, `ERR_MODEL_UNREACHABLE`, `ERR_MODEL_RESPONSE_INVALID` | yes | Raise `retry.attempts`, or try later. |
| `ERR_AI_STRUCTURED_OUTPUT_INVALID` | yes | Raise the model's `maxTokens`. |

A re-attempt waits as the endpoint's `Retry-After` says when it named a wait, else by `retry`. The policy's own `retryAfter` is not read, and `nonRetryable` adds codes to the terminal ones above.
