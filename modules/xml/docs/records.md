# Records

`Xml.Records` reads a document as it arrives and yields one record per element `match` picks. Only the element being read is held, so memory does not grow with the document. The input is `content` (text, bytes or a stream of bytes) and an optional `baseUrl`; the output is `records`, a stream of the records.

The stream is pulled by its consumer, so a failure in the document or in a record surfaces when the consumer reaches it: the records before it have been delivered.

## Namespaces and selectors

`namespaces` maps each prefix to a namespace URI, and `match` and every `select` write prefixes from it (`xml` is always bound). As in XPath 1.0 an unprefixed name test matches an element **in no namespace**, so a default-namespaced document such as a sitemap needs a prefix bound to its namespace.

`match` is an XSLT pattern in the streamable profile, decided on reaching an element: name tests (`item`, `*`, `p:*`) joined by `/` and `//`, a leading `/` for the document element, alternatives joined by `|`, and predicates over the element's own attributes (`item[@kind = 'a' and @n >= 2]`). A relative pattern such as `a/b` matches a `b` whose parent is an `a` anywhere. The first matched element starts a record; elements inside it never start another.

`select` is an XPath 1.0 expression evaluated from the record element, which is the document element of its own small tree: `loc`, `@id`, `count(tag)`, `title/text()`, `.`. In a nested `fields` it runs from each element the enclosing field matched. Both are checked by `telo check`: an undeclared prefix is `XPATH_PREFIX_UNDECLARED` and a pattern needing more than a stream knows (a position, a child test) is `SCHEMA_VIOLATION`.

## Fields

Each field is an `Xml.Field`, the grammar [`Xml.Extraction`](./extraction.md) shares: it has `select`, a `type` (or nested `fields`), `many` (a list of every match) and `nullable` (`null` when nothing matches).

| `type` | Reads |
| --- | --- |
| `text` | The string value, unchanged. |
| `number`, `integer` | The trimmed text parsed; an integer beyond 2^53 is a big integer. |
| `boolean` | `true`, `false`, `1` or `0`. |
| `timestamp` | An XML Schema dateTime or date, or W3C-DTF: `2026`, `2026-01`, `2026-01-05`, `2026-01-05T10:00+02:00`, with optional seconds and fraction. A date alone is midnight UTC and a missing zone is UTC. |
| `url` | The trimmed text resolved against the nearest `xml:base` at or above the element, then against `baseUrl`. |
| `xml` | The selected element as markup text; namespaces its content uses are declared on it, so it reads back alone. |

`records` is a `Telo.Stream` whose items are these records; `url` fields are URLs and `timestamp` fields are timestamps.

## Bounds and failures

`maxBytes` bounds the input read (unbounded when omitted) and `maxRecordBytes` (default 1 MiB) bounds one matched element, counting names and text.

| Code | When |
| --- | --- |
| `ERR_XML_MALFORMED`, `ERR_XML_ENTITY_REFUSED`, `ERR_XML_TOO_LARGE` | As for [`Xml.Parse`](./parsing.md). |
| `ERR_XML_RECORD_TOO_LARGE` | A matched element exceeds `maxRecordBytes`. |
| `ERR_XML_FIELD_MISSING` | A field that is neither `many` nor `nullable` selected nothing; the message names the field path. |
| `ERR_XML_FIELD_CONVERSION` | The text is not a valid value of the field's `type`, or a `url` has no base to resolve against. The data carries `field` and `text`. |
| `ERR_XML_SELECTOR_INVALID`, `ERR_XML_PREFIX_UNDECLARED` | A `match` or `select` cannot be read, or uses an undeclared prefix; raised when the resource is created. |

## Reading records from another module

The module declares its code library `@telorun/xml` (`exports.code`). `createRecordReader({ namespaces, match, fields, maxBytes, maxRecordBytes, label })` compiles the same configuration and returns `read(content, { baseUrl, recover })`, an async iterator of items. With `recover` unset, an unreadable record throws and ends the stream, as in `Xml.Records`. With `recover: true`, it is the item `{ failure, text }` — the `InvokeError` (`ERR_XML_FIELD_MISSING`, `ERR_XML_FIELD_CONVERSION` or `ERR_XML_RECORD_TOO_LARGE`) and the element's markup (empty for a record over `maxRecordBytes`) — and the stream goes on; a good record is `{ record }`. A malformed, too large or entity-declaring document still ends the stream.
