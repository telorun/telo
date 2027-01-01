# Changelog

## 0.4.0 - 2026-12-31
### Added
* Saves can be conditional, so two people saving one blob no longer lose an edit; breaking: every storage module needs a release.

  - `Blob.Put` takes `ifMatch`, an `If-Match` value; a blob that does not satisfy it is `ERR_BLOB_PRECONDITION_FAILED`, a repeat of a put already stored succeeds.
  - `Blob.Put`, `Blob.Get` and `Blob.Head` answer `etag`, the blob's entity-tag.
  - A call owes a catch for `ERR_BLOB_TOO_LARGE` only where it writes `maxBytes`, and for `ERR_BLOB_PRECONDITION_FAILED` only where it writes `ifMatch`.
  - Breaking for store authors: a store implements `abi()` answering `blob_store-1`, honours `ifMatch` and answers `etag`; one that does not is refused at its first call.
  - An application on `S3.Bucket` upgrades `aws/s3` together with `blob`.
  - `@telorun/blob` exports `BLOB_STORE_ABI` and `resolveBlobStore`.

## 0.3.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.3.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.2.2 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.2.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.2.0 - 2026-10-10
### Added
* New module. Blob is storage-neutral object storage: the abstract Blob.Store, the key shape Blob.Key (slash-separated segments, each starting with a letter or digit and continuing with letters, digits, dot, underscore or hyphen; 1 to 512 characters; case-sensitive) and four invocables that name a store through a required store reference. Blob.Put stores bytes or a byte stream with a required contentType (lower-case type/subtype, no parameters, at most 127 characters on each side) and an optional maxBytes, replaces atomically and returns key, size, sha256 and contentType; content over the bound is ERR_BLOB_TOO_LARGE with nothing stored and the previous blob still readable, and a stream chunk that is not bytes is ERR_INPUT_INVALID. Blob.Get returns the content as a byte stream with size and contentType, ERR_BLOB_NOT_FOUND for a missing key and ERR_BLOB_TOO_LARGE before any content is read for a blob over its maxBytes. Blob.Head returns size and contentType. Blob.Delete succeeds for a missing key. Blob.Get and Blob.Head answer the media type in the same lower-case form whatever the store recorded. A store is recognised by its four methods (put, get, head, delete) and only stores: the operations count, hash, bound and raise every code, and each method is handed the invocation context. The contract is docs/store-contract.md and its types are reachable as @telorun/blob. There is no listing, copy, range read or time-limited link.
