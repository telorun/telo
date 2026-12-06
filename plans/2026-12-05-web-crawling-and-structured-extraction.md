---
status: done
priority: high
depends-on: []
packages: [sdk, analyzer, kernel, templating, modules/html, modules/http-client, modules/queue, modules/queue-sql, modules/ai, modules/openai, modules/anthropic, modules/url, modules/xml, modules/sitemap, modules/robots, modules/crawl, modules/crawl-sqlite, modules/crawl-postgres, docs, apps/authoring-agent]
refinement: not-started
tracking: feat/web-crawling
---

# Web crawling and typed extraction

## Problem

Crawling a public website and turning its pages into typed records cannot be written in Telo today. Fetching one page (`Http.Request`) and parsing it (`Html.*`) work. Everything around them is missing:

- **Links cannot be followed.** `Html.Extraction` returns an `href` as written (`/products/42`, `../faq`), and `Html.Metadata` resolves only `<link>` elements. The CEL catalog offers only `urlEncode`, `urlDecode` and `joinPath`. So a relative link cannot be resolved against its page, its host cannot be read for scoping, and two spellings of one page (`?utm_source=x`, `#top`, `HTTP://Acme.example:80/a/./b`) cannot be reduced to one dedupe key.
- **`Telo.Url` cannot hold most page links.** Its `url-text` encoding refuses a fragment and a repeated query key, and its `query` holds one value per key. It was shaped for connection addresses.
- **Sitemaps cannot be read.** No module parses XML, so `sitemap.xml` and sitemap indexes can only be scraped with `regexExtractAll` over `<loc>`, without namespaces, gzip, limits or typed `lastmod`.
- **robots.txt cannot be honoured.** Nothing parses it, matches Allow/Disallow for a user agent (RFC 9309), applies its fetch-outcome rules (a 4xx allows everything, a 5xx disallows everything), or reads Crawl-delay and Sitemap lines.
- **A crawl must be hand-wired.** Each author would rebuild the frontier, visited set, scope, depth limit, per-host politeness across replicas, robots gating, link discovery, resume after restart and recrawl of changed pages from queue, rate-limit and timer steps. That is the part crawlers most often get wrong.
- **An LLM's answer is untyped.** `Ai.Text` returns `text` only. Calling a model with `responseFormat` means passing a provider-specific open map, getting text back and `parseJson`-ing it into an unchecked value. `Anthropic.MessagesModel` refuses `responseFormat` outright (`ERR_MODEL_REQUEST_REJECTED`). Nothing validates an answer against the schema, so a misspelled field passes `telo check` and a malformed answer reaches storage.

## Constraints

None.

## Surface

**Added**

- `functions` — key on a value-type entry: CEL functions the type declares, registered generically by both CEL hosts and the analyzer.
- `Telo.Url` member `fragment` — the fragment, unescaped.
- `Telo.Url` function `resolve(string)` — resolves a reference against the URL; nullable `Telo.Url`.
- `Html.Extraction` field `type: url` — an attribute resolved against the document's base URL, typed `Telo.Url`.
- `Http.Request` output `url` — the final `Telo.Url` after redirects.
- `maxRedirects` — key on `Http.Client` and `Http.Request` (default 5; `0` returns the first redirect); codes `ERR_HTTP_TOO_MANY_REDIRECTS`, `ERR_HTTP_REDIRECT_INVALID`; migration `HTTP_FOLLOW_REDIRECTS_REPLACED`.
- codes `ERR_NETWORK_UNREACHABLE` (`data.reason`) and `ERR_NETWORK_TIMEOUT`; SDK export `ERR_NETWORK_TIMEOUT`, `NetworkErrorData.reason` and `writtenArgument`.
- `Telo.Url` member parameter `fragment`; `Telo.PublicUrl` refuses a fragment.
- `observed:` on a templated kind — a `!cel` or map over `resources.<entry>.status`, with codes `OBSERVED_STATE_UNREPORTED` and `OBSERVED_STATE_UNDECLARED`.
- `x-telo-context-nullable-when` `matches` (replaces `equals`); migration `DEPRECATED_NULLABLE_WHEN_EQUALS` (verb `nest-key`).
- `CEL_NULLABLE_ACCESS` judges any nullable operand (a function result, an indexed element, a conditional); a presence read never.
- module `url`: kind `Url.Normalize` (keys `removeFragment`, `sortQuery`, `query.keep`, `query.remove`) and instance `Url.normalize`.
- module `xml`: kinds `Xml.Parse`, `Xml.Records` (keys `namespaces`, `match`, `fields` with `select` / `type` / `many` / `nullable` / nested `fields`, `maxBytes`, `maxRecordBytes`; input `baseUrl`; output `records`); shapes `Xml.Document`, `Xml.Node`.
- formats `xpath`, `xslt-pattern`; annotation `x-telo-namespaces-from`; static code `XPATH_PREFIX_UNDECLARED`.
- codes `ERR_XML_MALFORMED`, `ERR_XML_ENTITY_REFUSED`, `ERR_XML_TOO_LARGE`, `ERR_XML_RECORD_TOO_LARGE`, `ERR_XML_FIELD_MISSING`, `ERR_XML_FIELD_CONVERSION`.
- module `sitemap`: kind `Sitemap.Parse` (inputs `content`, `location`; output `type`, `entries` with `loc`, `lastmod`, `changefreq`, `priority`, `inScope`, or `error` / `text`); codes `ERR_SITEMAP_MALFORMED`, `ERR_SITEMAP_LIMIT_EXCEEDED`.
- module `robots`: kinds `Robots.Parse`, `Robots.Fetch` (keys `client`, `timeout`, `retry`; input `userAgent`); shape `Robots.Rules` (`availability`, `groups`, `sitemaps`, `ignored`, `truncated`); callables `Robots.allows`, `Robots.crawlDelay`.
- `Ai.ResponseFormat` — shared shape `{ name?, description?, schema }`.
- `Ai.StructuredOutput` — kind (keys `model`, `schema`, `system`, `options`, `resolver`, `repairs`; output `object`, `usage`, `finishReason`, `attempts`).
- codes `ERR_AI_STRUCTURED_OUTPUT_INVALID`, `ERR_AI_STRUCTURED_OUTPUT_REFUSED`, `AI_STRUCTURED_OUTPUT_ROOT_NOT_OBJECT` / `ERR_AI_STRUCTURED_OUTPUT_ROOT_NOT_OBJECT`.
- `Queue.Drain` — kind: consume a queue until it holds nothing pending, scheduled or running, then return.
- `defer` — key on `Queue.Worker` and `Queue.Drain`: redeliver later without counting an attempt.
- module `crawl`: kind `Crawl.Crawler` (keys `frontier`, `state`, `seeds`, `scope`, `maxDepth`, `maxPages`, `maxBodyBytes`, `maxLinksPerPage`, `concurrency`, `politeness`, `userAgent`, `mediaTypes`, `statuses`, `links`, `normalize`, `conditionalRequests`, `fetch`, `handler`, `inputs`, `timeout`, `retry`, `onDead`; input `run`; the invocation returns, and `resources.<name>.status` publishes while it runs, `run`, `handled`, `unchanged`, `skipped`, `disallowed`, `httpError`, `redirected`, `limited`, `failed`); shapes `Crawl.Page`, `Crawl.FrontierEntry`.
- codes `CRAWL_FRONTIER_MESSAGE_TYPE_MISMATCH`, `CRAWL_FRONTIER_SHARED`, `CRAWL_USER_AGENT_TOKEN_INVALID`, `CRAWL_SEEDS_EMPTY` (each with an `ERR_` twin), `ERR_CRAWL_FETCH_FAILED`, `ERR_CRAWL_ROBOTS_UNREACHABLE`, `ERR_CRAWL_STATE_UNAVAILABLE`.
- `name` on the queue store's settings (`@telorun/queue`): a queue's durable identity, for a backend that has one.
- modules `crawl-sqlite`, `crawl-postgres` — each exports instances `frontier` and `state` and a `Telo.Target` `stack` the application lists in `targets:`.
- `docs/guides/what-you-get.md` entries: typed link resolution, URL normalization for dedupe, typed streaming XML extraction, sitemap reading, robots.txt compliance, typed LLM structured output, polite resumable multi-worker web crawling.

**Changed**

- `Telo.Url` member `query` — a map from each key to the list of its values, in order.
- `url-text` encoding — WHATWG URL Standard parsing and serialization; keeps the query in the order read; admits a fragment and repeated keys. The value's text is kept as read and its members are derived from it.
- `Html.Parsed.baseUrl`, `Html.JsonTree` input `baseUrl`, `Html.Metadata` output `baseUrl` — `string` → `Telo.Url`.
- `Ai.Model` / `Ai.ModelStream` input `responseFormat` — open object → `Ai.ResponseFormat`.
- `Anthropic.MessagesModel` / `Anthropic.MessagesModelStream` — accept `responseFormat` and send it as `output_config.format`, instead of `ERR_MODEL_REQUEST_REJECTED`.
- `Http.Request` — never sends a fragment in the request target; follows redirects before `success`, `retryOn` and `throwOnHttpError` judge the response (301, 302, 303, 307, 308, WHATWG method rules, credentials stripped across origins), resolving `Location` through `Telo.Url.resolve`.
- `Telo.Url` `plainSchema` — `{ type: string }`.
- Query keys that look like integers order first on both runtimes (the JavaScript rule).
- Schema projections resolve inside a value type's schema-valued `x-telo-type` arguments.
- Module rule failures of a `crawl` kind are reported as `RESOURCE_RULE_VIOLATED` naming the code.

**Removed**

- `Http.Request` / `Http.Client` key `followRedirects` — replaced by `maxRedirects`; the migration rewrites it.
- The bare network codes of `http-client` (`TIMEOUT`, `CONNECTION_REFUSED`, …) — replaced by `ERR_NETWORK_UNREACHABLE` (`data.reason`) and `ERR_NETWORK_TIMEOUT`.
- `x-telo-context-nullable-when` `equals` — replaced by `matches`.

## Impact

- **Performance:** None on the kernel's hot paths. Reading a `Telo.Url` member parses its kept text once per value. A crawled page costs two compare-and-set writes to the crawl state store besides its fetch.
- **Complexity:** High. Four new protocol modules (`url`, `xml`, `sitemap`, `robots`), a `crawl` module with two wiring libraries, two analyzer formats and one annotation with Rust twins, a generic value-type `functions` seam in both CEL hosts, a widened `url-text` codec on both runtimes, and two queue additions.

## Solution

### URLs

**`Telo.Url` holds any URL.** It follows the WHATWG URL Standard: members `scheme`, `host`, `port`, `user`, `password` (still redacted), `path`, `query` (key → list of values) and `fragment`. The text is the value's identity, kept exactly as read; `string(url)` returns it. Existing connection-address uses keep working; an object-form query writes each value as a list (`query: { sslmode: [require] }`).

**Resolution belongs to the type.** Value-type entries gain a `functions` key, and `Telo.Url` declares `resolve(string)`, WHATWG "parse with base". An author writes `steps.page.result.baseUrl.resolve(href).?host.orValue('')`; the result is nullable, so `telo check` reports an unguarded `.host` read as `CEL_NULLABLE_ACCESS`, which judges any nullable operand (a function result, an indexed element, a conditional) while a presence read is never refused. Its plain JSON form is `{ type: string }`, a member `fragment` parameter restricts the fragment (`Telo.PublicUrl` refuses one), and query keys that look like integers order first on both runtimes, as in JavaScript. The analyzer and both CEL hosts register `functions` generically, naming no type.

**Html resolves links for you.** `Html.Extraction` field `type: url` (with `attr`) resolves the attribute against `document.baseUrl` and returns a typed `Telo.Url`. An attribute that does not resolve is `ERR_HTML_FIELD_CONVERSION`. Every Html base URL is a `Telo.Url`.

**Normalization is declared policy.** The `url` module's `Url.Normalize` is a callable kind: RFC 3986 §6.2.2 normalization on top of WHATWG parsing (lower-case scheme and host, default port dropped, dot segments removed, percent-encoding of unreserved characters undone), then `removeFragment` (default true), `query.keep` / `query.remove` (RE2 patterns on parameter names) and `sortQuery` (default true). It returns a `Telo.Url`; the dedupe key is its text. `Url.normalize` is the exported default instance.

**http-client follows redirects and reports where it landed.** `maxRedirects` (default 5) replaces `followRedirects`; the migration `HTTP_FOLLOW_REDIRECTS_REPLACED` rewrites the old key. Redirects are followed before `success`, `retryOn` and `throwOnHttpError` judge the response: 301, 302, 303, 307 and 308 with the WHATWG method and body rules, credentials dropped when the target is another origin. `0` returns the first redirect as the response; a longer chain is `ERR_HTTP_TOO_MANY_REDIRECTS` and an unreadable `Location` `ERR_HTTP_REDIRECT_INVALID`. Network failures are `ERR_NETWORK_UNREACHABLE` (`data.reason`) and `ERR_NETWORK_TIMEOUT`; the bare codes are gone. The output gains `url`, the final URL, so links resolve against the right base and dedupe uses the right key.

### XML and sitemaps

**`xml` reads any XML.** `Xml.Parse` returns a bounded whole-document tree (`Xml.Document` of `Xml.Node`: elements with local `name`, `namespace` URI, informational `prefix`, `attributes` and `children`; text, comment and processing-instruction nodes). `Xml.Records` streams typed records out of documents of any size: `namespaces` binds prefixes to URIs, `match` (an `xslt-pattern`) picks the record element, and `fields` project values with XPath 1.0 `select` and the same grammar as `Html.Extraction` (`type` ∈ `text | number | integer | boolean | timestamp | url | xml`, `many`, `nullable`, nested `fields`). `records` is a `Telo.Stream` typed from the projection. `url` fields resolve against `xml:base`, then `baseUrl`. `timestamp` reads XML Schema dateTime and W3C-DTF; a date alone is midnight UTC. DTD entity declarations and external entities are refused (`ERR_XML_ENTITY_REFUSED`).

**Selectors are checked statically.** The formats `xpath` and `xslt-pattern` (its streamable profile: child and descendant steps, name tests, attribute-only predicates) carry conformance vectors in both analyzers. The annotation `x-telo-namespaces-from` points a selector at its prefix map, so an undeclared prefix is `XPATH_PREFIX_UNDECLARED` and a non-streamable `match` is `SCHEMA_VIOLATION`.

**`sitemap` implements the protocol.** `Sitemap.Parse` takes `content` (bytes or a byte stream; gzip detected by magic bytes) and the sitemap's own `location`. It returns `type` (`urlset | sitemapindex | text`) and a stream of `entries`: `loc` (`Telo.Url`), `lastmod` (timestamp), `changefreq`, `priority`, and `inScope` (the protocol's same-scheme, same-host, under-the-sitemap's-path rule). A malformed entry is reported as `{ error, text }`, never dropped. Over 50,000 entries or 50 MiB uncompressed is `ERR_SITEMAP_LIMIT_EXCEEDED`. Extension namespaces and feeds are not read.

### robots.txt

**`robots` implements RFC 9309.** `Robots.Parse` turns text into `Robots.Rules`: `availability` (`available | unavailable | unreachable`), `groups` (`userAgents`, `allow`, `disallow`, `crawlDelay` as `Telo.Duration`), `sitemaps` (`Telo.Url`), `ignored` lines and `truncated` (past `maxBytes`, default 512,000). `Robots.Fetch` takes any URL on the site plus `userAgent` and an optional `client`, fetches the origin's `/robots.txt`, and applies the RFC's outcomes: 4xx → `unavailable`, 5xx or unreachable → `unreachable`, at most 5 redirects. `Robots.allows(rules, userAgent, url)` selects the group (case-insensitive product token, merged duplicates, `*` fallback), lets the longest matching pattern win (`*` and `$` supported, `allow` wins a tie), returns true for `unavailable` and false for `unreachable`. `Robots.crawlDelay(rules, userAgent)` returns the group's delay or null.

### Typed LLM output

**`Ai.StructuredOutput` returns a validated, typed object.** It takes `model`, `schema` (a `Telo.JsonSchema` whose root is an object), and optionally `system`, `options`, `resolver` and `repairs` (default 1); call inputs are `Ai.Text`'s. Its output is `{ object, usage, finishReason, attempts }`, with `object` typed from `schema`, so `result.object.pirce` is `CEL_UNKNOWN_FIELD` in `telo check`. The schema is sent as plain JSON Schema; the answer is validated against the full schema and decoded, so `Telo.Url` and timestamp members arrive as instances. On invalid JSON or schema issues it asks again with the bad answer and the issues, up to `repairs` times, then raises `ERR_AI_STRUCTURED_OUTPUT_INVALID` with `attempts`, `issues` (`path`, `message`) and `text`. A refusal is `ERR_AI_STRUCTURED_OUTPUT_REFUSED` and is not repaired. Model failures escape unchanged, so the caller's retry policy is the one layer retrying them. A non-object root is `AI_STRUCTURED_OUTPUT_ROOT_NOT_OBJECT`, with its `ERR_` twin at creation.

**Every provider enforces the schema natively.** `responseFormat` on `Ai.Model` and `Ai.ModelStream` becomes `Ai.ResponseFormat`. A provider projects the schema to the subset its endpoint accepts, dropping only constraints it cannot enforce and never validating. OpenAI keeps translating it for both its APIs. Anthropic sends `output_config.format` (`type: json_schema`, objects closed, unsupported constraints removed). `Ai.Buffered` forwards it.

### Queue additions

`Queue.Drain` is a `Telo.Runnable` that processes a queue with `Queue.Worker`'s delivery rules, held in one shared shape, until the queue holds no message pending, scheduled or running, then returns. It holds the kernel while armed. The store contract adds the exact "is anything left" answer it needs. `defer` on `Queue.Worker` and `Queue.Drain` is a runtime CEL value over `result`, `message` and `delivery` (`Telo.Duration`, `Telo.Timestamp` or null): a value makes the message visible again at that time without counting an attempt.

### The crawler

**`Crawl.Crawler` is a run that ends when the site is covered.** Each run enqueues its seeds into a borrowed frontier queue and drains it. Every replica running the same target cooperates on one frontier; running again with the same `run` resumes. It is a templated kind composed of `Queue.Drain`, `Http.Request`, `Robots.Fetch` / `Robots.allows` / `Robots.crawlDelay`, `Sitemap.Parse`, `Html.JsonTree`, `Html.Extraction`, `Url.Normalize` and `Queue.EnqueueMany`, with one unexported controller kind for the per-page pipeline. Its code names only abstracts (`Queue.AddressableQueue`, `KvStore.Store`, `Http.Client`), so any backend serves it.

**Frontier and visited set are one thing.** `frontier` is a `Queue.AddressableQueue` of `Crawl.FrontierEntry` (`run`, `type: page | sitemap`, `url`, `depth`, `referrer`, `lastmod`). A message id is a digest of the run and the normalized URL, so a link found again stores nothing while its message is unsettled or within the queue's `retention`, which must outlast the longest run (stated in the docs). `state` is a `KvStore.Store` holding per-host slots and leases, cached robots rules (at most 24 h), recrawl validators with each page's links, and run counters, all keyed under the frontier queue's durable `name`.

**Configuration:**

- `seeds`: `urls`, `sitemaps`, `sitemapsFromRobots`. Sitemap indexes are followed; entries enter at depth 0 when `inScope` and inside `scope`.
- `scope`: `hosts` (default: the seeds' hosts; `*.acme.example` covers subdomains), `include` / `exclude` RE2 patterns. Applied to discovered links and to each final URL after redirects.
- `maxDepth`, `maxPages` (exact across replicas: each fetch takes a counter slot; over the limit is `limited`), `maxBodyBytes` (10 MiB), `maxLinksPerPage` (1,000), `concurrency` (this replica).
- `politeness`: `delay` (default 1 s) and `concurrency` (default 1) per host across all replicas; robots Crawl-delay is a floor on `delay`. A host not ready yet defers the message to its reserved slot; no worker sleeps.
- `userAgent` (required): the `User-Agent` header; its first product name is the robots token.
- `mediaTypes` (default HTML types; also the `Accept` header) and `statuses` (default 2xx). A body of another type is abandoned unread.
- `links`: `selector` (default `a[href], area[href]`) and `follow`, a `!cel` boolean over `link` (`Telo.Url`) and `page`. Links are taken from HTML pages only, then filtered by `scope`, `follow` and `maxDepth`.
- `normalize`: a `Url.Normalize`, default `Url.normalize`. `conditionalRequests` (default true). `fetch`: `client`, `timeout`, `retry`, forwarded to `Http.Request`.
- `handler` + `inputs`: any executable, called per page with `inputs` evaluated over `page` (`Crawl.Page`): `id`, `run`, `url`, `status`, `headers`, `mediaType`, `body` (`Telo.Bytes`), `document` (`Html.Parsed`; non-null when every `mediaTypes` entry is an HTML type, through `x-telo-context-nullable-when` `matches`), `depth`, `referrer`, `fetchedAt`. Delivery is at least once; `id` makes a handler's write idempotent.
- `timeout`, `retry`, `onDead`: per attempt, as on `Queue.Worker`.
- input `run` (default `"default"`): the crawl generation every frontier id is scoped by.

**Recrawl** is a new `run`, typically from a `Scheduler.Cron` passing a run derived from its tick. With `conditionalRequests`, stored ETag / Last-Modified validators are sent; a 304 is `unchanged`, skips the handler and re-enqueues the page's stored links so the same graph is covered; a sitemap entry whose `lastmod` is not after the last fetch is `unchanged` without a request.

**Redirects.** Pages and sitemaps are fetched with `maxRedirects: 0`. A redirect is outcome `redirected`: its target is normalized, checked against `scope` and enqueued at the same depth with the redirecting URL as referrer, so it passes its own host's robots check and pacing slot, and `Crawl.Page` has no final URL.

**Failures.** Network failures and retryable statuses retry inside `Http.Request`; once exhausted, `ERR_CRAWL_FETCH_FAILED` (wrapping only `ERR_NETWORK_UNREACHABLE` and `ERR_NETWORK_TIMEOUT`) dead-letters the page without a second retry layer. Handler and state failures (`ERR_CRAWL_STATE_UNAVAILABLE`) and an unreachable robots.txt (`ERR_CRAWL_ROBOTS_UNREACHABLE`, never cached) retry under `retry`, then dead-letter. A non-accepted status is `httpError`; an oversized body, a refused media type or a redirect out of scope is `skipped` with its reason logged; a robots refusal is `disallowed`. `Crawl.Crawler` declares `status:` and a templated `observed:`, so `resources.<name>.status` carries the run's counts live (including `redirected`) and the invocation returns the same counts; each page is a span carrying its outcome. Dead pages are inspected and requeued with the existing `Queue.List` / `Queue.Requeue`.

**Static checks.** A frontier that is not addressable is `REFERENCE_KIND_MISMATCH`; one whose `messageType` is not `Crawl.FrontierEntry` is `CRAWL_FRONTIER_MESSAGE_TYPE_MISMATCH`; two crawlers on one frontier are `CRAWL_FRONTIER_SHARED`; a `userAgent` whose first product name is not an RFC 9309 token is `CRAWL_USER_AGENT_TOKEN_INVALID`; no seeds is `CRAWL_SEEDS_EMPTY`. Each has an `ERR_` twin at creation; a module rule is reported under `RESOURCE_RULE_VIOLATED` naming its code. `links.follow` and `inputs` are type-checked over `link` / `page`, and `inputs` against the handler's contract.

**Wiring libraries.** `crawl-sqlite` (on a `Telo.DurableDirectory` need) and `crawl-postgres` (on a `connection` resource input) each export a ready `frontier` and `state` and a `stack` (a `Telo.Target` creating the tables) the application lists in `targets:` before the crawler, so a single machine or a cluster needs one import besides `crawl`.

### Core additions

- **Observed state for composed kinds.** A templated kind declares `status:` beside `observed:` (a `!cel` or map over `resources.<entry>.status`), republished each time the entry reports; `OBSERVED_STATE_UNREPORTED` and `OBSERVED_STATE_UNDECLARED` hold the two halves together.
- **Nullable context.** `x-telo-context-nullable-when` takes `matches` (a pattern) instead of `equals`; `DEPRECATED_NULLABLE_WHEN_EQUALS` rewrites the old spelling with verb `nest-key`.
- **Projections inside type arguments.** A schema projection resolves inside a value type's schema-valued `x-telo-type` arguments.
- **SDK.** `ERR_NETWORK_TIMEOUT`, `NetworkErrorData.reason` and the export `writtenArgument`.

### Docs and bookkeeping

Each new module ships docs and a README; `html`, `http-client`, `queue`, `ai`, `openai` and `anthropic` docs change with their surface, including dropping Anthropic's "A response format is not supported" and ai's "nothing here validates the answer". `sdk/value-types/README.md` documents `functions` and the new `url-text` grammar; `encodings/url-text.json` gains WHATWG, fragment, repeated-key and resolution vectors run by both codecs. `analyzer/nodejs/CLAUDE.md` documents `x-telo-namespaces-from`. The benefits ledger gains the seven entries above, the authoring-agent primer covers the new surface, and adopting modules carry a measured `telo release floor`.

## Decisions

- **One widened `Telo.Url`, not a second link type.** Every surveyed platform (WHATWG URL, Go, Rust `url`, Java, Python) has one URL type holding fragment and multi-valued query; two types would make every URL slot accept both.
- **`resolve` is a function of the type, not a core CEL function or a module callable.** Core functions would put host vocabulary in `cel/`; a module callable would make resolving one link cost an import and give the parser a second home beside the codec.
- **Normalization is a declared resource.** Which parameters identify a page is site policy (Nutch, Heritrix, crawler-commons configure it); hardcoding a list would be wrong for most sites.
- **XPath with declared namespaces, not CSS.** Sitemaps and most XML vocabularies are namespaced, which CSS cannot address; sharing Html's selector engine would couple `xml` and `html`.
- **Streaming records over a tree.** XML input is unbounded; the StAX / iterparse record-element pattern keeps memory flat and the output typed.
- **Sitemaps get their own kind.** The protocol's root union, gzip, limits, date profile and scope rule would otherwise be rederived by every author.
- **robots and sitemap are separate modules, and robots stays out of http-client.** They are separate standards with separate consumers, and RFC 9309 covers non-HTTP schemes.
- **`Robots.Fetch` encodes the RFC's status mapping.** Passing text only would push the normative 4xx/5xx semantics onto every caller.
- **A separate `Ai.StructuredOutput` kind, not a key on `Ai.Text`.** A key that changes the output contract and enables repair is a discriminator.
- **Native schema output plus local validation, no forced-tool fallback.** Every major provider now enforces a JSON schema natively; a forced tool breaks calls that offer tools. Validation lives once, in the consumer.
- **The crawler is a `Telo.Runnable`.** A crawl is a finite job that ends with counts; a Service never finishes and an Invocable would hold a caller for hours.
- **Frontier in a queue, pacing in a kv-store.** The queue already owns delivery, leases, retries, dead letters and atomic dedupe by id; a kv-store frontier would reimplement them. `RateLimit.Guard` cannot vary its limit per host, queue grouping blocks a host on one dead page, and sleeping timers hold worker slots and keep state in one process.
- **Pacing as visibility time (`defer`).** A host not ready yet reschedules the message to its reserved slot, so many replicas respect one per-host delay without sleeping.
- **`Queue.Drain` is its own kind.** A consumer that runs until empty and one that runs forever differ in capability, so they are two kinds.
- **Wiring libraries export instances.** One import gives a working frontier and state on SQLite or Postgres, while `crawl` itself names no backend.

## Complete example after the change

A one-shot application that crawls a catalogue site and stores one typed record per product page:

```yaml
kind: Telo.Application
metadata: { name: CatalogueIndexer }
imports:
  Crawl: oci://ghcr.io/telorun/crawl
  CrawlStore:
    source: oci://ghcr.io/telorun/crawl-sqlite
    needs: { store: !ref store }
  Html: oci://ghcr.io/telorun/html
  Ai: oci://ghcr.io/telorun/ai
  OpenAI: oci://ghcr.io/telorun/openai
  HttpClient: oci://ghcr.io/telorun/http-client
  Sql: oci://ghcr.io/telorun/sql
  SQLite: oci://ghcr.io/telorun/sqlite
needs:
  store: { kind: Telo.DurableDirectory }
targets: [ !ref CrawlStore.stack, !ref catalogue ]
variables:
  productsDb: { env: PRODUCTS_DB, type: string, x-telo-type: Telo.HostPath, default: ./products.db }
secrets:
  openaiApiKey: { env: OPENAI_API_KEY, type: string }
---
kind: Crawl.Crawler
metadata: { name: catalogue }
frontier: !ref CrawlStore.frontier
state: !ref CrawlStore.state
userAgent: AcmeIndexer/1.0 (+https://indexer.acme.example/bot)
seeds: { urls: [ "https://shop.acme.example/" ], sitemapsFromRobots: true }
scope: { exclude: [ "/(cart|account|search)(/|$)" ] }
maxDepth: 4
maxPages: 5000
politeness: { delay: 2s }
links:
  follow: !cel "!('sort' in link.query)"
handler:
  kind: Telo.Sequence
  inputType:
    kind: Telo.JsonSchema
    schema:
      type: object
      required: [ id, url, document ]
      additionalProperties: false
      properties:
        id: { type: string }
        url: { x-telo-type: Telo.Url }
        document: { $ref: "telo:Html/Parsed" }
  steps:
    - name: text
      invoke: { kind: Html.Markdown }
      inputs: { document: !cel "inputs.document" }
    - name: product
      invoke:
        kind: Ai.StructuredOutput
        model:
          kind: OpenAI.ChatModel
          model: gpt-5.4-mini
          request:
            kind: HttpClient.Request
            client:
              kind: HttpClient.Client
              baseUrl: https://api.openai.com/v1
              credential: { kind: HttpClient.BearerToken, token: !cel "secrets.openaiApiKey" }
        schema:
          kind: Telo.JsonSchema
          schema:
            type: object
            additionalProperties: false
            required: [ isProduct, name, price, currency ]
            properties:
              isProduct: { type: boolean }
              name: { type: [ string, "null" ] }
              price: { type: [ number, "null" ], minimum: 0 }
              currency: { type: [ string, "null" ], pattern: "^[A-Z]{3}$" }
        system: >-
          Decide whether this page describes a single product. If it does,
          extract its name, price and ISO 4217 currency; use null for anything
          the page does not state.
        repairs: 2
      inputs: { prompt: !cel "steps.text.result.markdown" }
    - name: store
      when: !cel "steps.product.result.object.isProduct"
      invoke:
        kind: Sql.Command
        connection: { kind: SQLite.Connection, file: !cel "variables.productsDb" }
      inputs:
        sql: !sql >-
          INSERT INTO products (page_id, url, name, price, currency)
          VALUES (${{ inputs.id }}, ${{ string(inputs.url) }},
                  ${{ steps.product.result.object.name }},
                  ${{ steps.product.result.object.price }},
                  ${{ steps.product.result.object.currency }})
          ON CONFLICT (page_id) DO UPDATE SET name = excluded.name,
            price = excluded.price, currency = excluded.currency
inputs: !cel "{ 'id': page.id, 'url': page.url, 'document': page.document }"
timeout: 2m
retry: { attempts: 3 }
```

Running it twice with the same `run` resumes rather than restarts; running it on three replicas against `crawl-postgres` splits the pages between them while keeping one request every 2 s per host; a nightly `Scheduler.Cron` passing a new `run` refetches only what changed.
