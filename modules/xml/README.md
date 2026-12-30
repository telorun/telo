# Xml

Read any XML. `Xml.Parse` turns a document into a tree an expression can walk; `Xml.Extraction` reads typed fields from a whole document; `Xml.Records` streams typed records out of documents of any size — feeds, sitemaps, exports — with XPath selectors, so a large file never has to fit in memory.

## Why use this

- **Streams, never loads** — `Xml.Records` reads text, bytes or a stream of bytes and yields each matched element as one record while the rest of the document is still arriving.
- **Typed values** — fields convert to text, numbers, integers, booleans, timestamps (XML Schema dateTime and W3C-DTF) and absolute URLs resolved against `xml:base`, then the caller's `baseUrl`.
- **Namespaces declared once** — `namespaces` binds prefixes for `match` and every `select`; `telo check` reports an undeclared prefix and a `match` that cannot be decided while streaming.
- **Safe on untrusted input** — entity declarations and external entities are refused, input and record sizes are bounded, and every failure carries a code naming the field.

## Kinds and shapes

| Name | What it is |
| --- | --- |
| `Xml.Parse` | Parses a document into an `Xml.Document`, bounded by `maxBytes`. |
| `Xml.Records` | Streams the elements a `match` pattern picks as records read with `fields`. |
| `Xml.Extraction` | Reads one typed record from a whole document; a [`Codec.Extraction`](https://hub.telo.run/module/oci/ghcr.io/telorun/codec/). |
| `Xml.Field` | One field: `select`, `type` or nested `fields`, `many`, `nullable`. |
| `Xml.Document` | A parsed document: `root`, plus the comments and instructions `before` and `after` it. |
| `Xml.Node` | An element, text, comment or processing instruction. |

## Example

Read a sitemap's addresses and modification times:

```yaml
kind: Telo.Application
metadata: { name: Sitemap, version: 1.0.0 }
imports:
  Xml: oci://ghcr.io/telorun/xml@<version>
  Stream: oci://ghcr.io/telorun/stream@<version>
  Console: oci://ghcr.io/telorun/console@<version>
targets:
  - !ref read
---
kind: Telo.Sequence
metadata: { name: read }
steps:
  - name: urls
    invoke:
      kind: Xml.Records
      namespaces: { sm: "http://www.sitemaps.org/schemas/sitemap/0.9" }
      match: sm:url
      fields:
        loc: { select: "sm:loc", type: url }
        lastmod: { select: "sm:lastmod", type: timestamp, nullable: true }
    inputs:
      baseUrl: https://acme.example/sitemap.xml
      content: |
        <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
          <url><loc>/a</loc><lastmod>2026-01-05</lastmod></url>
        </urlset>
  - name: all
    invoke: { kind: Stream.Collect }
    inputs: { input: !cel "steps.urls.result.records" }
  - name: show
    invoke: { kind: Console.WriteLine }
    inputs: { output: !cel "string(steps.all.result.items[0].loc)" }
```

## Documentation

- [Parsing](./docs/parsing.md) — the tree, the encodings read and what is refused.
- [Extraction](./docs/extraction.md) — one record from a whole document.
- [Records](./docs/records.md) — patterns, fields, conversions, failures and the `@telorun/xml` reader other modules build on.
