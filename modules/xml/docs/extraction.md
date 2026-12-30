---
description: "Xml.Extraction: one typed record from a whole XML document with XPath and namespace prefixes"
sidebar_label: Extraction
---

# Extraction

`Xml.Extraction` reads one typed record out of a whole document. Its input is `content` (text or bytes) and an optional `baseUrl`; its output is `{ fields }`, typed from the declaration.

```yaml
- name: notices
  invoke:
    kind: Xml.Extraction
    namespaces: { n: "urn:acme:notices" }
    fields:
      articles: { select: "/n:notices/n:notice/@article", type: text, many: true }
  inputs:
    content: !cel "steps.fetch.result.body"
```

## Selectors and fields

`fields` and `namespaces` are written as in [`Xml.Records`](./records.md): each field is an `Xml.Field`, and the same types, `many`, `nullable` and nesting apply. `select` is an XPath 1.0 expression evaluated from the document element, so `title` is a child of it and `/feed/title` is the same value written from the root. An unprefixed name matches an element in no namespace, so a default-namespaced document needs a prefix; an undeclared prefix is `XPATH_PREFIX_UNDECLARED` at `telo check`.

A read costs in proportion to the document for child, descendant, attribute, parent and `ancestor` selects, absolute paths, unions and predicates on a node's own content, nested `fields` included. XPath 1.0 itself costs more for a select that, from every record, reads the record's neighbours or a whole set it shares with the others: `following-sibling::`, `preceding-sibling::`, `following::`, `preceding::`, a function over such a set (`count(../item)`), a predicate comparing against one (`[@id = //ref/@id]`), or a parenthesised set read from every record (`(//item)[1]`). Over thousands of records, prefer a path from the record down, or an absolute one.

The whole document is held in memory. For a large one, or one record per element, read it with [`Xml.Records`](./records.md).

## Failures

| Code | When |
| --- | --- |
| `ERR_XML_MALFORMED` | Not well-formed XML, or an unsupported encoding. |
| `ERR_XML_ENTITY_REFUSED` | The DOCTYPE declares an entity, or one an external DTD would define is referred to. |
| `ERR_XML_FIELD_MISSING` | A field that is neither `many` nor `nullable` selected nothing. |
| `ERR_XML_FIELD_CONVERSION` | The text is not a valid value of the field's `type`, or a `url` has no base to resolve against. |
| `ERR_XML_SELECTOR_INVALID`, `ERR_XML_PREFIX_UNDECLARED` | A `select` cannot be read, or uses an undeclared prefix; raised when the resource is created. |

All are terminal: the same document fails the same way again.

## Extracting from another module's code

`Xml.Extraction` is a [`Codec.Extraction`](https://hub.telo.run/module/oci/ghcr.io/telorun/codec/): its `mediaTypes()` are `application/xml`, `text/xml` and `application/*+xml`, and `settings()` is `{ fields, namespaces }`. Bytes are decoded by their byte-order mark, else by the declared charset, else by the prolog's `encoding`, else as UTF-8; a document that is not well-formed or declares entities is the `malformed` outcome.

```ts
import { createXmlExtraction } from "@telorun/xml";

const extraction = createXmlExtraction({ fields, namespaces });
```
