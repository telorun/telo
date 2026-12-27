# Robots rules

## Parsing

`Robots.Parse` reads RFC 9309 text:

- A **group** is one or more `User-agent` lines followed by `Allow`, `Disallow` and `Crawl-delay` lines. A `User-agent` line after a rule opens the next group. Keys are case-insensitive, `#` starts a comment and blank lines separate nothing. A BOM is dropped; `\n`, `\r\n` and `\r` end lines.
- An empty `Disallow:` states no pattern and is not kept; the group still exists, so a crawler it names is allowed everything and does not fall back to `*`.
- `Crawl-delay` is whole or decimal seconds, read as a `Telo.Duration`. A second `Crawl-delay` in a group is ignored.
- `Sitemap` is global: it can stand anywhere and does not end a group. Only absolute `http` and `https` URLs are kept, as `Telo.Url` values.
- Every other line goes to `ignored` as `{ line, text, reason }`, with `reason` one of `unknown-directive`, `no-separator` (no colon), `outside-group` (a rule before any `User-agent`), `invalid-value` or `duplicate`.
- Text past `maxBytes` (default 512,000 UTF-8 bytes, RFC 9309 asks for at least 500 KiB) is not read and `truncated` is true. A line the limit cuts through is dropped, so a cut path never becomes a shorter, broader rule.

`text` is the file's text or a stream of its bytes (decoded as UTF-8), such as an `Http.Request` body with `responseType: stream`; from a stream at most `maxBytes` and one more byte are read, and the producer is closed after that.

Groups are returned as written. Merging happens when a crawler's rules are selected.

## Matching

`Robots.allows(rules, userAgent, url)` decides by RFC 9309:

1. **`/robots.txt` is always allowed.**
2. `availability: unavailable` allows everything and `unreachable` allows nothing.
3. The crawler is its **product token**, the leading letters, `-` and `_` of `userAgent` (`AcmeBot/1.0` is `acmebot`), compared case-insensitively with the token of each `User-agent` line. Every group naming it is merged; with none, the groups naming `*` are. A user agent with no token is `ERR_ROBOTS_USER_AGENT_INVALID`.
4. A pattern matches the **path and query** of the URL (never the fragment) from its start; `*` matches any run of characters and a final `$` anchors the end. Matching is case-sensitive.
5. The **longest** matching pattern decides; at equal length `Allow` wins. No match allows.

Both the path and each pattern are first brought to one spelling (RFC 9309 section 2.2.2): non-ASCII characters become UTF-8 percent-escapes, an escape of an unreserved character is the character, and other escapes use upper-case hex. So `/foo/%62%61%7A` and `/foo/baz` are one path.

`url` is a `Telo.Url` or its text; text that is not a URL is `ERR_ROBOTS_URL_INVALID`.

`Robots.crawlDelay(rules, userAgent)` returns the delay of the selected group (the first one set among merged groups) or null; it is null too when the file was not `available`.

## Fetching

`Robots.Fetch` takes any URL on the site and the crawler's `userAgent`, which it sends as the request's `User-Agent`. It requests `/robots.txt` at the URL's origin (the scheme, host and port; the path, query and fragment are dropped) and returns rules:

| Answer | `availability` |
| --- | --- |
| 2xx | `available`, the body parsed |
| 4xx | `unavailable` |
| 5xx, any other status | `unreachable` |
| connection (refused or lost), DNS, TLS, proxy or timeout failure | `unreachable` |
| more than five redirects (RFC 9309 §2.3.1.2) | `unavailable` |
| a redirect to a URL that is not an http or https address | `unreachable` |

The request goes through the client's send and follows up to five redirects (301, 302, 303, 307 and 308); an answer that is neither a 2xx nor a followed redirect is `unavailable` when it is a 4xx and `unreachable` otherwise. An unavailable or unreachable result carries no groups, sitemaps or ignored lines.

`Robots.Fetch` reports an unreachable file as a result and does not throw; it fails only on what is not a fetch outcome, such as a cancelled call. The body is read as a byte stream and only its first 512,000 bytes (one more, to tell a cut file from one of exactly that size) are taken: the rest is never read and the connection is closed, so an oversized file costs no more than the limit and `truncated` is true. `url` must be an http or https URL; any other scheme is refused by `telo check`.

Three keys shape the request, each passed to the client's send as written:

| Key | Default | Meaning |
| --- | --- | --- |
| `client` | a default client | The `Http.Client` the request goes through; its timeout applies, and on the client's own origins (`baseUrl`, `credentialOrigins`) its credential and headers. |
| `timeout` | the client's | The time the request may take, in milliseconds, every redirect included. A short one bounds a slow file. |
| `retry` | the client's | A retry policy (`attempts`, `initialDelay`, `factor`, `maxDelay`, `jitter`, `retryAfter`, `nonRetryable`, `honorRetryAfter`): a network failure, a timeout or a 408, 429, 500, 502, 503 or 504 is re-attempted before the file counts as `unreachable`. |

So `retry: { attempts: 2 }` reads a file whose server answered 503 once and then the file as `available`; a server that keeps failing is still `unreachable` after the last attempt.

### From another module's code

The same rule is `fetchRules(client, { url, userAgent }, { credential, timeout, retry, retryAfter }, invokeCtx)`, exported as `@telorun/robots` to a module that imports `robots`; `Robots.Fetch` is that call with its own `client` (or `defaultClient(ctx)` from `@telorun/http-client`), `timeout` and `retry`. `url` is a `Telo.Url` or its text; one that is not an http or https URL with a `/robots.txt` address is `ERR_ROBOTS_URL_INVALID`. A `credential` replaces the client's for this fetch and, as the http-client module's client contract describes, goes only to the client's own origins; a client naming none refuses it with `ERR_HTTP_CREDENTIAL_ORIGINS_MISSING`. A destination the client's `egress` refuses is `ERR_HTTP_EGRESS_DENIED`, thrown and never read as `unreachable`, so a caller does not re-attempt it. Any failure outside the table — a cancellation, a credential's own failure — is thrown.

## Caching

`Robots.Rules` is plain data. Written as JSON (`json(rules)`), a crawl delay becomes its duration text (`"1.5s"`) and a sitemap its URL text. Read back (`parseJson(...)`) it has the shape `Robots.StoredRules`, which `Robots.allows` and `Robots.crawlDelay` accept as they accept rules, so a cached file is used without converting it. Cache the rules for a bounded time and refetch after it; RFC 9309 suggests no more than 24 hours.
