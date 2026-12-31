# Changelog

## 0.6.1 - 2026-12-31
### Fixed
* On Windows, `BlobFs.Put` and `BlobFs.Delete` of a key that many callers use at once no longer fail with `EPERM` while others briefly hold its files open.

## 0.6.0 - 2026-12-31
### Added
* Of several processes saving one blob with one `ifMatch`, exactly one succeeds; breaking: upgrade every process on a root together.

  - `BlobFs.Put` takes `ifMatch`, and `BlobFs.Put`, `BlobFs.Get` and `BlobFs.Head` answer `etag`.
  - Blobs written by earlier releases are read in place, with nothing to convert.
  - Breaking: a process on an earlier release fails its puts on a root this release has written, and does not see blobs stored since.
  - Content left behind by a killed process is removed after 24 hours; a save that stood still that long is stored whole or fails, and the blob it would replace stays readable.

## 0.5.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.5.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.4.0 - 2026-12-13
### Added
* Re-exports the blob operations (Put, Get, Head, Delete), so an application imports this module alone and writes them under its alias.

## 0.3.3 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.3.2 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.3.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.3.0 - 2026-10-23
### Added
* BlobFs.Store's root declares that it names a directory: telo check refuses a !module-path naming a file there, or a host-path variable declared entry: file, and the store refuses an existing file at its root when it is created. Requires telo 0.121.0.

## 0.2.0 - 2026-10-10
### Added
* New module. BlobFs.Store is a Blob.Store over a directory, with one required field, root (a host path, evaluated at creation). Each blob is one file at <root>/<h[0..2]>/<h[2..4]>/<h[4..64]>, h being the lower-case hex SHA-256 of the key, holding one UTF-8 JSON header line with v, key and contentType (at most 4096 bytes, newline included) followed by the content; a blob's size is the file's length minus the header's. A put writes <root>/.tmp/<random>, flushes it and renames it into place as the single commit, so readers in any process sharing the root see whole blobs only, concurrent puts to one key leave one whole blob, and a put whose source fails or passes maxBytes leaves the previous blob untouched and no temporary file. A get leaves no file open: the file is opened when the content is first read, and that read fails if the blob was meanwhile replaced by one of another size or media type, or deleted. After a store's first successful put, and then at most once an hour, entries of <root>/.tmp/ not modified for 24 hours are removed; a put whose staging file was removed that way fails at its commit with an error saying so, nothing stored. Delete unlinks the file. Any valid key is held, whatever its length, depth or letter case.
