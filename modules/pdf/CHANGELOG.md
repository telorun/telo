# Changelog

## 0.13.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.13.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.12.3 - 2026-12-13
### Fixed
* Loading the pdf module under Bun no longer replaces the process-wide navigator, which made os.availableParallelism() return undefined for every other module.

## 0.12.0 - 2026-11-22
### Added
* Each staged source declares the package its files are a release of (`purl` in `sources:`), the identity a software bill of materials lists.
### Fixed
* Pinned @napi-rs/canvas exactly to 1.0.10 and pdfjs-dist to 6.0.227, the versions of the staged native addon and pdf.js worker, so a lockfile refresh can no longer move either wrapper away from the files it loads.

## 0.11.5 - 2026-11-12
### Fixed
* A failure to load the canvas, pdf.js or its assets no longer makes every later call in the process fail with it; the next call tries again.
* The README and manifest no longer claim that every @napi-rs/canvas wrapper in the process opens this module's Skia addon.

## 0.11.4 - 2026-11-06
### Fixed
* Windows: stage Skia's icudtl.dat beside the canvas addon, so laying out text no longer aborts the process with an illegal instruction.

## 0.11.3 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.11.2 - 2026-10-23
### Fixed
* Pdf.Rasterizer and Pdf.Text accept a 'page', Pdf.Rasterizer a 'quality', and Pdf.FormFields a field's 'page', supplied as a 64-bit integer — what any !cel integer expression produces — instead of failing with 'Invalid page request' or refusing a valid value.

## 0.11.1 - 2026-10-10
### Fixed
* The canvas decoder moves from 1.0.0 to 1.0.10. An image whose signature is recognised but whose body is corrupt or cut short is now an error the caller can catch, where it ended the whole process: Image.Fit raises ERR_UNSUPPORTED_IMAGE and Image.Overlay raises ERR_INVALID_INPUT. The pdf module stages the same version, since it points every canvas loaded after it in the process at its own decoder file.

## 0.11.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.10.0 - 2026-10-03
### Added
* Breaking: the document and image slots of `Pdf.Rasterizer` (input `data`, output `image`) and `Pdf.FormFields` (input `data`, output `data`) are declared as bytes (`Telo.Bytes`) instead of `type: object`. A `data` argument that is not bytes now fails the call with `ERR_INPUT_INVALID` before the controller runs, where it raised `ERR_INVALID_INPUT`, and `telo check` reports an expression of another type. The outputs no longer fit a slot declared as a JSON type; pass them to a slot declared as bytes.

## 0.9.0 - 2026-09-19
### Added
* Bundled delivery: the controllers now ship inside the module's own artifact instead of the @telorun/pdf npm package, so loading them needs no package manager. Skia ships as a per-platform native file (darwin x64/arm64, linux x64/arm64 in gnu and musl, windows x64/arm64) and pdf.js's standard fonts, CMaps, wasm decoders and worker ship as the module's own assets. BREAKING: the module now requires telo >=0.91.0, and the @telorun/pdf npm package is no longer published — nothing needs to depend on it, since the controller is delivered with the module.

## 0.8.0 - 2026-08-23
### Added
* `Pdf.Text` reads the text a PDF renders, per page and whole-document, and reports its page count. The counterpart to `Pdf.Rasterizer`: rasterizing answers what a page looks like, which moves with the platform's font rasterization, while this answers what it says — which is what an assertion about a generated document needs, since a page image cannot tell a correct table from an empty one.

## 0.7.0 - 2026-08-09
### Added
* metadata.name is now PDF, so the module contributes its kinds under the `PDF.<Kind>` canonical prefix instead of `pdf.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.6.0 - 2026-07-31
### Added
* Update controller @telorun/pdf to 0.3.0.
* Data shapes are declared with the kernel built-in `Telo.JsonSchema` instead of `Type.JsonSchema`, so the module no longer imports `std/type` to describe its own contracts. Identical behaviour; `Type.JsonSchema` still resolves for anyone who prefers it, though the `type` module is now deprecated.## 0.5.0 - 2026-07-27
### Added
* Drop `metadata.namespace`. A module's location is the ref it is published under, never anything it declares about itself, and nothing reads the field any more.## 0.4.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history. The README is corrected alongside: reference and CEL syntax the analyzer no longer accepts, unpinned version tags, and examples that named fields or kinds that do not exist.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.4.0 - 2026-07-19
### Added
* Declare repository and license in module metadata, published as org.opencontainers.image.* annotations on OCI.
### Fixed
* Update controller @telorun/pdf to 0.2.1.## 0.3.0 - 2026-07-12
### Added
* Describe exported resource kinds via metadata.description for semantic discovery.## 0.2.0 - 2026-06-13
### Added
* Update controller @telorun/pdf to 0.2.0.## 0.1.0
