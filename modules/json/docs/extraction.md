---
description: "Json.Extraction: typed values from JSON by JSON Pointer — types, lists, missing values and failure codes"
sidebar_label: Extraction
---

# Extraction

`Json.Extraction` reads typed values out of one JSON document. Its input is `content` (text or bytes) and an optional `baseUrl`; its output is `{ fields }`, typed from the declaration.

```yaml
- name: listing
  invoke:
    kind: Json.Extraction
    fields:
      total: { pointer: /total, type: integer }
      next: { pointer: /links/next, type: url, nullable: true }
      articles:
        pointer: /articles
        many: true
        fields:
          id: { pointer: /id, type: text }
          updated: { pointer: /updatedAt, type: timestamp, nullable: true }
  inputs:
    content: !cel "steps.fetch.result.body"
    baseUrl: https://records.acme.example/api/articles
```

## Pointers

`pointer` is an [RFC 6901](https://www.rfc-editor.org/rfc/rfc6901) JSON Pointer, checked by `telo check`: `/order/total`, `/lines/0/sku`, and `~1` for a `/` and `~0` for a `~` inside a member name. It is read from the document; inside nested `fields` it is read from each match of the enclosing field. The empty pointer `""` names the document, or that match, itself; `pointer` is always written. A document that is a list of records is read by `{ pointer: "", many: true, fields: … }`, and one whose items are the values themselves by `{ pointer: "", many: true, type: text }`:

```yaml
fields:
  records:
    pointer: ""
    many: true
    fields:
      id: { pointer: /id, type: text }
      whole: { pointer: "", type: any }
```

Nested `fields` read from an object or a list, and from a text, number or boolean when every one of their pointers is `""`, which reads the item itself.

A pointer finds only the document's own members: `/constructor` or `/__proto__` is found when the document writes that member and not otherwise.

## Types

Nothing is converted between JSON types: each `type` takes one.

| `type` | Takes | Answers |
| --- | --- | --- |
| `text` | A string. | The string. A numeric id is not text: declare it `integer`. |
| `number` | A number. | A double. |
| `integer` | A number that is whole (`7`, `7.0`, `1e3`) and fits int64. | The integer, every digit kept. |
| `boolean` | `true` or `false`. | The boolean. |
| `timestamp` | An RFC 3339 string, such as `2026-01-05T10:00:00Z`. | A timestamp. |
| `url` | A string, resolved against `baseUrl`. | A URL. A relative one with no `baseUrl` fails. |
| `any` | Anything but `null` at the pointer. | The value as written: objects, lists, strings, booleans and numbers. A whole number past 2^53 stays exact; one past int64 fails. In an expression a smaller number is a double, so write `int(…)` before adding an integer to it, or read it as an `integer` field. |

## Lists, nesting and missing values

- An absent member and JSON `null` are both **missing**. A missing field fails, unless `nullable: true`, which answers `null`.
- `many: true` needs a list at the pointer. An empty list answers `[]`; an absent list is a missing field, so an API that renames its list fails instead of looking empty. With `nullable: true` an absent list answers `null`. Anything else there is a conversion failure.
- A `null` item of a `many` list is missing too and fails; `nullable` covers the list, not its items. A nested field may be `nullable`.
- `fields` in place of `type` reads a record from the object the pointer names (a list, read by index pointers, also serves, and so does a text, number or boolean when every nested pointer is `""`).

## Failures

| Code | When | `data` |
| --- | --- | --- |
| `ERR_JSON_MALFORMED` | The input is not a JSON document: cut short, another format, bytes its encoding does not allow, or nested too deeply to read. | — |
| `ERR_JSON_FIELD_MISSING` | A field that is not `nullable` found nothing. | `{ field }` |
| `ERR_JSON_FIELD_CONVERSION` | A value is not of the field's `type`, `many` found something other than a list, or a `url` does not resolve. | `{ field, text }` |

`field` is the dotted path (`articles.id`); the message also names the pointer. All three are terminal: the same document fails the same way again.

## Encoding

Text is read as written. Bytes are decoded by their byte-order mark, else as UTF-8 — or, where a caller holds the document's declared charset, by that.

## Extracting from another module's code

`Json.Extraction` is a [`Codec.Extraction`](https://hub.telo.run/module/oci/ghcr.io/telorun/codec/): its `mediaTypes()` are `application/json` and `application/*+json`, and `settings()` is `{ fields }`. A module building one from stored settings uses the code export:

```ts
import { createJsonExtraction } from "@telorun/json";

const extraction = createJsonExtraction({ fields });
const outcome = await extraction.extract({ content, charset: null, baseUrl: null });
```

A pointer that is not one is refused where the extraction is built.
