# Blob operations

> Examples assume this module is imported under the alias `Blob`.

Four invocable kinds. Each is configured with one field:

| Field | Type | Required | Purpose |
| --- | --- | --- | --- |
| `store` | reference to a `Blob.Store` | yes | The store the blob is kept in. Anything else there is `REFERENCE_KIND_MISMATCH`. |

```yaml
kind: Blob.Put
metadata: { name: saveAttachment }
store: !ref attachments
```

## Keys

A key is a `Blob.Key`:

- one or more segments separated by `/`;
- each segment starts with a letter or a digit and continues with letters, digits, `.`, `_` or `-`;
- 1 to 512 characters in all, with no limit on one segment;
- case-sensitive — `Report.pdf` and `report.pdf` are two blobs.

So a segment is never empty, `.` or `..`, and a key never starts or ends with `/`. `a` and `a/b` are two unrelated blobs: a key is a name, not a path into a directory, and no operation lists keys.

A literal key outside the grammar is refused by `telo check` (`CONTRACT_INPUTS_MISMATCH`); a computed one when the call is made (`ERR_INPUT_INVALID`). Every store holds every valid key.

## Media types

`contentType` is a media type written as lower-case `type/subtype` with no parameters: `image/png`, `application/pdf`, `text/plain` — never `Text/Plain`, never `text/plain; charset=utf-8`. Each side starts with a letter or digit, continues with letters, digits and `!#$&^_.+-`, and is at most 127 characters long. `Blob.Put` refuses anything else — a literal at `telo check`, a computed value with `ERR_INPUT_INVALID`. Nothing inspects the content: the media type is what the caller said it was.

`Blob.Get` and `Blob.Head` always answer in the same form. A store returns what its medium recorded, which for a blob put there by something else may carry parameters or upper case, so on the way out the text before the first `;` is taken, trimmed and lower-cased — `Text/HTML; charset=utf-8` reads as `text/html` — and whatever is still not a `type/subtype` reads as `application/octet-stream`.

## Entity-tags

Every blob has an **entity-tag**, an HTTP `ETag`: strong and quoted (`"4f1c09a2b7e35d68c0a9e1f2b3d4c5a6"`, quotes included). `Blob.Put`, `Blob.Get` and `Blob.Head` answer it as `etag`, always. Different content always has a different one. What the text means is the store's own: storing identical content again may or may not give a new tag, so compare tags for equality and read nothing else into them.

A caller that read a blob hands its tag back as `ifMatch` when it writes the blob again, and the write is refused if someone else wrote in between — see [Conditional puts](#conditional-puts).

## `Blob.Put`

Stores content under a key, replacing whatever was there — or, given `ifMatch`, only what the caller last saw there.

| Input | Type | Required | Purpose |
| --- | --- | --- | --- |
| `key` | `Blob.Key` | yes | The key to store under. |
| `content` | bytes, or a stream of bytes | yes | What to store. A stream is stored as it arrives. |
| `contentType` | media type | yes | The content's media type. |
| `maxBytes` | integer ≥ 0 | no | The most content bytes to store. Omitted: no limit. |
| `ifMatch` | an `If-Match` field value | no | Store only while the blob under the key satisfies it. Omitted: the put is unconditional. |

| Output | Type | Meaning |
| --- | --- | --- |
| `key` | `Blob.Key` | The key the content was stored under. |
| `size` | integer | Content bytes stored. |
| `sha256` | string | Lower-case hex SHA-256 digest of the stored content. |
| `contentType` | media type | The media type it was stored with. |
| `etag` | entity-tag | The stored blob's entity-tag. |

- **Replace is atomic.** A reader sees the previous blob or the new one, never a mixture; a reader already part-way through the previous blob finishes it.
- **A failed put stores nothing.** If the content's source fails, the failure is raised as it arrived and the previous blob — if there was one — is still the one read. If the put fails for any other reason — the store's own failure, before it read anything or after — nothing is stored either, and the source is released.
- **`maxBytes` stores nothing either.** Bytes held whole are refused before the store is called. A stream is refused on the chunk that crosses the bound; at most `maxBytes` plus one chunk is read from it.
- **`size` and `sha256` are computed as the content passes**, by the operation, so they mean the same whatever the store is.
- **A stream must yield bytes.** A chunk that is anything else fails the call with `ERR_INPUT_INVALID`, and nothing is stored.

| Code | When | `error.data` |
| --- | --- | --- |
| `ERR_BLOB_TOO_LARGE` | The content is larger than `maxBytes`. | `key`, `maxBytes` |
| `ERR_BLOB_PRECONDITION_FAILED` | The blob does not satisfy `ifMatch`, or there is none. | `key` |

A call owes a catch for each code only where it writes the input that raises it: a route doing a plain put with neither `maxBytes` nor `ifMatch` checks with no `catches:` at all, and adding either input makes `telo check` ask for its code (`UNCOVERED_THROW_CODE`). A catch may name a code the call cannot raise.

### Conditional puts

`ifMatch` is an HTTP `If-Match` field value, so a request's header is passed through as it is:

```yaml
- request:
    path: "/{id}"
    method: PUT
    schema:
      headers: { type: object, required: [if-match], properties: { if-match: { type: string, minLength: 1 } } }
      body: { x-telo-type: { name: Telo.Stream, of: Telo.Bytes } }
  handler: { kind: Blob.Put, store: !ref documents }
  inputs:
    key: !interpolate "documents/${{ request.params.id }}"
    content: !cel "request.body"
    contentType: application/pdf
    ifMatch: !cel "request.headers['if-match']"
  returns:
    - status: 204
      headers: { ETag: !cel "result.etag" }
  catches:
    - when: !cel "error.code == 'ERR_BLOB_PRECONDITION_FAILED'"
      status: 412
      content: { application/problem+json: {} }
```

| `ifMatch` | Satisfied by |
| --- | --- |
| `"4f1c…"` | the blob with exactly that entity-tag |
| `"4f1c…", "9b2e…"` | the blob with any of the listed tags |
| `*` | any blob |
| `W/"4f1c…"` | nothing — tags are compared strongly, and a weak one never matches |

- **An absent blob satisfies nothing**, `*` included.
- **Comparing and storing are one step.** Of two puts carrying one tag, exactly one is stored, whichever process each runs in; the other fails with nothing stored. For `*`, a list or a weak tag the put is held to the tag the blob had when the call began, so a write that lands in between refuses it too.
- **A repeated put is answered as the put it repeats.** When the blob does not satisfy `ifMatch` but already holds exactly what is sent — same size, bytes and media type — the call answers success with the stored `etag` and writes nothing. So a client whose first answer was lost sends the same request again and gets the answer it missed, not a conflict with itself. To tell, the call reads its content to the end and, when size and media type agree, the stored blob once.
- **A written `ifMatch` never turns into an unconditional put.** An empty literal is refused by `telo check` (`CONTRACT_INPUTS_MISMATCH`), an expression that may be null is a type error (`CEL_TYPE_ERROR`), and a computed empty value fails the call with `ERR_INPUT_INVALID`. Where the header is optional, decide it in the route: require it in the request schema, as above, or write two routes.

## `Blob.Get`

Reads a blob.

| Input | Type | Required | Purpose |
| --- | --- | --- | --- |
| `key` | `Blob.Key` | yes | The key to read. |
| `maxBytes` | integer ≥ 0 | no | The largest blob to read. Omitted: no limit. |

| Output | Type | Meaning |
| --- | --- | --- |
| `output` | stream of bytes | The content, read as it is consumed. |
| `size` | integer | The blob's size in bytes. |
| `contentType` | media type | The media type it was stored with. |
| `etag` | entity-tag | The blob's entity-tag. |

`output` holds nothing until it is first read, so a call that answers from `size`, `contentType` or `etag` alone leaves nothing open. The first read delivers the blob with the `etag` the call answered, or fails: a blob replaced or deleted between the call and that read is never delivered in its place. A read that has begun finishes with the blob it began with.

`output` is consumed once, by handing it to something that reads a byte stream — a response body, a decoder, another put. `maxBytes` is judged against the size the store reports, before any content is read, so a caller that will hold the blob in memory passes its budget and never starts a read it cannot finish.

| Code | When | `error.data` |
| --- | --- | --- |
| `ERR_BLOB_NOT_FOUND` | Nothing is stored under the key. | `key` |
| `ERR_BLOB_TOO_LARGE` | The blob is larger than `maxBytes`. | `key`, `size`, `maxBytes` |

## `Blob.Head`

A blob's size, media type and entity-tag, without reading its content.

| Input | Type | Required | Purpose |
| --- | --- | --- | --- |
| `key` | `Blob.Key` | yes | The key to inspect. |

| Output | Type | Meaning |
| --- | --- | --- |
| `size` | integer | The blob's size in bytes. |
| `contentType` | media type | The media type it was stored with. |
| `etag` | entity-tag | The blob's entity-tag. |

| Code | When | `error.data` |
| --- | --- | --- |
| `ERR_BLOB_NOT_FOUND` | Nothing is stored under the key. | `key` |

## `Blob.Delete`

Removes a blob.

| Input | Type | Required | Purpose |
| --- | --- | --- | --- |
| `key` | `Blob.Key` | yes | The key to remove. |

| Output | Type | Meaning |
| --- | --- | --- |
| `key` | `Blob.Key` | The key that was removed, or that held nothing. |

Deleting a key that holds nothing succeeds, and the output does not say which happened. It declares no code and takes no precondition.

## What is not here

There is no listing, copy, range read or time-limited link. A caller that needs to find its blobs again keeps their keys in its own records.
