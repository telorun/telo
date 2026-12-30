# The suite

> Examples assume this module is imported under the alias `BlobConformance`.

`!ref BlobConformance.suite` in an application's `targets:` runs every case below, one after another, through the operations of `blob` against the `store` the import supplies. They are the promises one process can show.

| Case | What it holds the store to |
| --- | --- |
| round trip | What was put is what is read, by its size, digest and media type, an empty blob included; `Blob.Put`, `Blob.Get` and `Blob.Head` answer one `etag`; a put replaces the content and the media type; different content has a different `etag`. |
| replaced before read | Content first read after the blob was replaced fails that read, or is the content whose `etag` the get answered — never the new content under the old tag. |
| keys apart | A key and a longer one beneath it, two keys that differ by case, and one of the full 512 characters each hold their own blob. |
| bounds | A stream that fails on its way — over `maxBytes` — stores nothing and leaves the previous blob as it was, `etag` included; a get over `maxBytes` is refused from the stored size. |
| absence | A key holding nothing is `ERR_BLOB_NOT_FOUND` to a get and a head, and deleting it succeeds, before the first put and after the last delete alike. |
| preconditions | A put whose `ifMatch` is the current tag, a list holding it, or `*` replaces the blob. One with a stale tag, a list of stale tags, the current tag written weak, or any value for an absent blob is `ERR_BLOB_PRECONDITION_FAILED` and stores nothing. |
| repeated put | A conditional put sent again after it was stored answers success with the stored `etag` and changes nothing; other bytes of the same size, or another media type, under that tag is `ERR_BLOB_PRECONDITION_FAILED`. |

Every case mints a key prefix `conformance/<uuid>/` and deletes its blobs when it ends, whether it passed or not. The largest blob it stores is under a kilobyte.

## What stays with the storage module

The suite is one process making one call at a time, and asserts only what every store promises. A storage module tests the rest itself:

- **Atomicity between processes** — that of two conditional puts carrying one tag exactly one is stored, whoever sends them, and how the store keeps that.
- **Whatever its medium splits** — a blob larger than one part of an upload, with a stale tag and with a current one.
- **What is its own** — its configuration, its limits, its failures, and whether identical content written again keeps its tag, which the contract leaves open.
