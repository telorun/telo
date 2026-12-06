# Parsing

`Xml.Parse` takes `content` — text, bytes or a stream of bytes — and returns `document`, an `Xml.Document`.

## The tree

An `Xml.Node` is one of four types:

- `element` — the local `name`, the `namespace` URI and the `prefix` it was written with when it has them (the prefix is informational; the namespace identifies the element), `attributes` and `children`.
- `text` — the character data; a CDATA section and the text around it are one node.
- `comment` — `text`.
- `processingInstruction` — `target` and `text`.

An attribute is `{ name, namespace?, prefix?, value }` in document order. Namespace declarations (`xmlns`, `xmlns:p`) are not attributes: the namespaces they bind are already on each element and attribute. Comments and instructions outside the root are `before` and `after` on the document; the XML declaration and DOCTYPE are not kept.

## Input

Text is parsed as written. Bytes are decoded by the byte-order mark, else by the `encoding` the prolog declares, else as UTF-8; an encoding the runtime does not know is `ERR_XML_MALFORMED`.

`maxBytes` (default 10 MiB) bounds the input read; text counts as its UTF-8 size. A larger input is `ERR_XML_TOO_LARGE`.

## Failures

| Code | When |
| --- | --- |
| `ERR_XML_MALFORMED` | Not well-formed XML, or an unsupported encoding. The data carries `line` and `column`. |
| `ERR_XML_ENTITY_REFUSED` | The DOCTYPE declares an entity, or the document refers to an entity an external DTD would define. Entities are never expanded and nothing external is loaded, so a hostile document cannot expand into gigabytes or read a file. A DOCTYPE with no entity declarations is accepted and ignored. |
| `ERR_XML_TOO_LARGE` | The input is larger than `maxBytes`. |

A tree holds the whole document, so bound it with `maxBytes`; for large documents read records with [`Xml.Records`](./records.md).
