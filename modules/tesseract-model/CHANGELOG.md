# Changelog

## 0.5.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.5.0 - 2026-12-21
### Added
* Its kinds state their role with `extends:` instead of `capability:`.

## 0.4.3 - 2026-11-27
### Fixed
* A language's `code` refuses `osd` with `not:` beside an RE2 pattern instead of a lookahead, so the module loads where schema patterns are RE2; it accepts exactly the codes it accepted before, and `osd` now reads `matches a shape that is not allowed here`.

## 0.4.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.4.0 - 2026-10-23
### Added
* File slots declare entry: file, so telo check refuses a directory wired where a file is wanted (HOST_PATH_ENTRY_MISMATCH) and the kernel refuses an existing directory there when the resource is created. Requires telo 0.121.0.

## 0.3.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.2.0 - 2026-09-24
### Added
* Text recognition in images. `modules/ocr` is the engine-neutral contract: a recognizer reads the printed text in one image, optionally inside a pixel rectangle, and returns the text, a 0–1 confidence, the image size, and flat lists of blocks, lines and words linked by index, each with a box and polygon measured on the whole image. Its failure codes (ERR_INVALID_INPUT, ERR_UNSUPPORTED_IMAGE, ERR_IMAGE_TOO_LARGE, ERR_OCR_OVERLOADED, ERR_OCR_ENGINE_FAILED, ERR_OCR_LIMIT_EXCEEDED) are a ceiling every engine stays within, so a library holding any recognizer is checked against exactly that list, and a call is bounded by the step's `timeout:`. `modules/tesseract-model` declares Tesseract's trained models as resources — a language model named by its code and the orientation and script detection model — each located by a `.traineddata` file, gzip-compressed or raw, so a custom or fine-tuned model is one declaration. `modules/tesseract` implements the contract offline with the Tesseract engine compiled to WebAssembly, bundling the English and orientation models: it reads PNG, JPEG, WebP, BMP and PNM images, reports the page rotation and script with an orientation model, returns hOCR or TSV on request, and runs recognitions on a pool of worker threads with a queue limit, size limits read from the image header, and a per-recognition time limit (ERR_OCR_LIMIT_EXCEEDED); a cancelled call stops its engine.
