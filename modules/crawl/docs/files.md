# Files

A response that is not HTML is a file: identified, recorded, never downloaded. Every site keeps an inventory of the documents it links to — PDFs, office documents and anything else — with no key choosing which: `scope`, `links.follow` and `links.filter` decide which links are requested, and the type is chosen when the list is read.

## How a file is identified

A file is requested exactly as a page is — the same conditional GET, under robots.txt, the host's pace, the site's client and `maxPages` — and its headers and at most its first 4 KiB are read before the rest is abandoned. Its type is what those bytes prove against the declared `Content-Type`, so a DOCX sent as `application/octet-stream` is recorded as a DOCX and a download endpoint (`/d?id=7`) answering a PDF as a PDF; a type the bytes cannot speak to keeps the declared one. `maxBodyBytes` bounds HTML bodies only. The entry's outcome is `identified`.

## What is kept

One row per crawler, site and normalized URL, in the site store (`Crawl.File`):

| Member | Meaning |
| --- | --- |
| `url` | The address, after redirects. |
| `mediaType` | The type its first bytes prove. |
| `size` | `Content-Length`, or the length of a body that ended within 4 KiB; null otherwise. |
| `fileName` | From `Content-Disposition` (`filename*` before `filename`); null when none. |
| `lastModified` | `Last-Modified`; null when the server sends none. |
| `referrer`, `link` | The page or sitemap that led to it, and the `Crawl.Link` it was reached by, its text cut at 500 characters. |
| `firstSeenAt`, `lastSeenAt`, `lastRun` | When runs first and last found it, and the last such run. |
| `changedAt` | First sight, then each sighting with another ETag, `Last-Modified` or size. |
| `goneAt` | Set when it answers 404 or 410; cleared once it answers again. |

A 304 to the stored validators, or a sitemap `lastmod` that is not newer, counts as seen and unchanged: `lastSeenAt` moves, the outcome is `unchanged`. A file that answers 404 or 410 is also the run's `ERR_CRAWL_PAGE_NOT_FOUND` failure, whose example names the link's text and the page to fix. Two URLs serving the same bytes are two rows. A run's `identified` count is its files, and `newFiles` those first seen in that run.

Files go with run history: the transaction that deletes a site's runs past `runHistoryLimit` also deletes the files last seen only in those runs, and `Crawl.DeleteSite` deletes all of a site's files.

## Listing them

**`Crawl.ListFiles`** (`crawler:` any `Crawl.SiteRegistry`, so an application that does not crawl reads them too; `{ name, mediaTypes?, gone?, cursor?, limit? }` → `{ files, total, next? }`) lists a site's files, gone ones included, newest `firstSeenAt` first, `limit` 1–100 (default 25). `mediaTypes` takes exact types and ranges — `application/pdf`, `image/*`, `*/*` — an empty list matching none; `gone: true` lists only files that went away and `false` only those still answering; `total` counts the files the filters match. `next` is an opaque cursor bound to the site and the filters asked for; another is `ERR_CRAWL_CURSOR_INVALID`. An unknown site is `ERR_CRAWL_SITE_NOT_FOUND`.

```yaml
- name: reports
  invoke: { kind: Crawl.ListFiles, crawler: !ref crawler }
  inputs: { name: shop, mediaTypes: [application/pdf, "image/*"] }
```

Nothing is called per new file: an application reads the inventory when it needs it. Downloading and reading files is outside the crawl.
