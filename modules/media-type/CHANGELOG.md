# Changelog

## 0.4.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.4.0 - 2026-12-21
### Added
* MediaType detection recognises Office Open XML (DOCX, XLSX, PPTX) and OpenDocument (ODT, ODS, ODP, ODG) files, read from the ZIP entries, instead of reporting application/zip.
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.3.1 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.3.0 - 2026-11-06
### Added
* Detector recognises MP3, WAV, OGG, FLAC, MP4, M4A, QuickTime and WebM by content; a signature run may now declare a bounded search window (`within`) instead of one offset. Brands not listed (HEIC, AVIF) and Matroska keep the declared type.

## 0.2.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.2.0 - 2026-10-10
### Added
* New module. MediaType.Detector identifies content from its leading bytes and compares the answer with the media type it was declared to have. Inputs: input (bytes or a stream of bytes) and an optional declared, compared lower-cased and without its parameters; declared never fails the call, and text that is not a media type at all is read as no claim. Outputs: mediaType (lower-case type/subtype, no parameters), mislabelled (boolean) and output, a stream of every input byte unchanged. At most 4096 leading bytes are read, before the call returns; a source failure is raised as it arrived, and a consumer that stops early releases the source. The recognised set is closed and kept as data in media-types.json: PNG, JPEG, GIF, WebP, PDF and ZIP by signature, and the Office Open XML document types (docx, xlsx, pptx) through their ZIP container, which is as far as they are vouched for. With nothing declared the result is what the bytes prove, or application/octet-stream; a declared type the bytes confirm is returned; bytes proving another type return that type, mislabelled; a declared type from the set with bytes proving nothing is application/octet-stream, mislabelled; a declared type outside the set with bytes proving nothing is returned as declared. The kind declares no error codes: the caller refuses. A value that is neither bytes nor a stream, and a stream chunk that is not bytes, are ERR_INPUT_INVALID.
