# Sitemap

Read a site's sitemap the way the protocol defines it. `Sitemap.Parse` takes the sitemap's bytes and the address it came from and streams its entries: page addresses with their last-modified time, change frequency and priority, or, for a sitemap index, the nested sitemaps to fetch next.

## Why use this

- **Every form, one kind** — XML urlsets, sitemap indexes and plain-text URL lists, and gzip by its leading bytes, so a `.xml.gz` needs no separate step.
- **Streams, never loads** — entries are read as they are pulled; memory stays flat however large the file.
- **Addresses ready to use** — each `loc` is an absolute `Telo.Url` resolved against the sitemap's own address, and `inScope` says whether the protocol lets this sitemap describe it.
- **A damaged entry costs only itself** — a bad address or date comes back as `{ error, text }` in its place and reading goes on.
- **Bounded** — more than 50,000 entries or 50 MiB uncompressed is `ERR_SITEMAP_LIMIT_EXCEEDED`, however well it compresses; extension namespaces (images, news, video) and feeds are not read.

## Kinds and shapes

| Name | What it is |
| --- | --- |
| `Sitemap.Parse` | Reads a sitemap into its `type` and a stream of `entries`. |
| `Sitemap.Entry` | One page or nested sitemap: `loc`, `lastmod`, `changefreq`, `priority`, `inScope`. |
| `Sitemap.EntryFailure` | An entry that could not be read: `error` (`code`, `message`) and its `text`. |

## Example

Fetch a sitemap and list the pages in its scope:

```yaml
kind: Telo.Application
metadata: { name: ListSitemap, version: 1.0.0 }
imports:
  Sitemap: oci://ghcr.io/telorun/sitemap@<version>
  Run: oci://ghcr.io/telorun/run@<version>
  Console: oci://ghcr.io/telorun/console@<version>
targets:
  - !ref list
---
kind: Run.Iteration
metadata: { name: eachEntry }
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [entries]
    properties:
      entries:
        x-telo-type:
          name: Telo.Stream
          of:
            anyOf:
              - { $ref: "telo:Sitemap/Entry" }
              - { $ref: "telo:Sitemap/EntryFailure" }
collection: !cel "inputs.entries"
steps:
  - name: show
    if: !cel "!has(item.error) && item.?inScope.orValue(false)"
    then:
      - name: print
        invoke: { kind: Console.WriteLine }
        inputs: { output: !cel "string(item.?loc.value())" }
---
kind: Telo.Sequence
metadata: { name: list }
steps:
  - name: parse
    invoke: { kind: Sitemap.Parse }
    inputs:
      content: !cel "bytes('<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\"><url><loc>/a/page</loc></url></urlset>')"
      location: https://acme.example/a/sitemap.xml
  - name: each
    invoke: !ref eachEntry
    inputs: { entries: !cel "steps.parse.result.entries" }
```

Tell a failure from an entry with `has(item.error)`. Because the stream is typed as both, read the other fields with `item.?loc` and `.orValue(...)`; `telo check` reports a misspelled field.

See [Reading sitemaps](docs/sitemap-parsing.md) for the rules.
