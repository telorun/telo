# Reading sitemaps

`Sitemap.Parse` takes `content` — bytes or a byte stream — and `location`, the address the sitemap was fetched from. It returns `type` and `entries`.

## Content

Gzip is recognised by its first two bytes (`1f 8b`), not by a file name or header, and inflated as it streams. The 50 MiB limit counts bytes after inflation, so a small compressed file that expands past it is refused with `ERR_SITEMAP_LIMIT_EXCEEDED` (`data.limit: bytes`) when the limit is crossed.

`type` is decided from the content before `Parse` returns:

| `type` | When |
| --- | --- |
| `urlset` | XML whose root element is `urlset`; entries are its `url` elements. |
| `sitemapindex` | XML whose root element is `sitemapindex`; entries are its `sitemap` elements, so each `loc` is a sitemap to fetch next. |
| `text` | Content that does not start with `<`: one absolute URL per line, UTF-8, blank lines skipped. A line is never resolved against the sitemap's address, so one that is not an absolute URL (a relative path, an error page's prose) is an `EntryFailure`. |

XML with any other root, a document that is not well-formed, one that declares entities and corrupt gzip are `ERR_SITEMAP_MALFORMED`, with the XML or zlib failure as the cause. A malformed document is raised when the stream is read up to the fault, entries before it having been delivered. Elements of other namespaces (`image:`, `video:`, `news:`) are ignored, and feeds (RSS, Atom) are not sitemaps.

## Entries

Entries arrive in document order. More than 50,000 of them is `ERR_SITEMAP_LIMIT_EXCEEDED` (`data.limit: entries`), raised in place of the 50,001st.

| Member | Value |
| --- | --- |
| `loc` | The address as a `Telo.Url`, resolved against `location` when relative (in XML; a plain-text line must be absolute). |
| `lastmod` | A `Telo.Timestamp` (W3C-DTF: a date alone is midnight UTC, a missing zone is UTC) or `null`. For an index entry, when the nested sitemap changed. |
| `changefreq` | The text as written, or `null`. Always `null` for an index entry and in a plain-text sitemap. |
| `priority` | A number or `null`, likewise. The value is passed on as written, not clamped to 0.0–1.0. |
| `inScope` | Whether the address has the sitemap's scheme, host and port and its path lies under the directory of the sitemap's path (`/a/sitemap.xml` covers `/a/…`). |

`inScope` is the protocol's "Sitemap file location" rule. A sitemap listed in `robots.txt` may describe a wider site by cross-submission; that is not considered here, and the crawler applies its own scope.

## A damaged entry

An entry with no `loc`, a `loc` that is not an address, or a `lastmod` that is not a date comes back as an `EntryFailure` in its place — `{ error: { code, message }, text }`, `text` being the entry's markup (or the line; empty for an entry that exceeded the record limit, whose markup is not kept) — and the stream continues. The codes are `ERR_XML_FIELD_MISSING`, `ERR_XML_FIELD_CONVERSION`, `ERR_XML_RECORD_TOO_LARGE` and, for a plain-text line, `ERR_SITEMAP_LOC_INVALID`. They are values here, never thrown. A failed entry counts toward the 50,000.

## Consuming the stream

`entries` is typed as an `Entry` or an `EntryFailure`. `has(item.error)` tells them apart, and since `telo check` does not narrow on it, read the other members with the optional select (`item.?inScope.orValue(false)`). Iterate it with `Run.Iteration` (`collection: !cel "inputs.entries"`), or drain it with `Stream.Collect`.

## Fetching one

Fetch with a request whose response is bytes or a byte stream and pass that as `content`, with the request's final URL as `location` (the address after redirects, since it is the base for relative addresses and sets the scope). A compressed response needs no handling: the Content-Encoding is the transport's, and a `.xml.gz` body is recognised here. An index's entries (`type: sitemapindex`) are fetched and parsed the same way.
