# Changelog

## 0.16.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.16.0 - 2026-12-21
### Added
* `Stream.Concat` takes operations as its sources.

  - Breaking: `Concat` `sources[].invoke` takes a `Telo.Operation` and refuses a task; point it at an operation.

  - Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

## 0.15.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.15.0 - 2026-11-06
### Added
* Stream.Recover passes every value through and, when the source fails part-way, logs the failure and ends the stream with a value computed from error (code, INTERNAL_ERROR for an uncoded failure, message, data, displayMessage), optionally only when a condition holds and held to an elementType. A cancellation and a suspension are always rethrown.
* `Stream.Tap`'s `inputs` and each `Stream.Concat` source's `inputs` declare `default: {}`, so `telo check` judges a handler or source wired without `inputs:` as receiving `{}`, and refuses one whose contract requires an argument.

## 0.14.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.14.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.13.0 - 2026-09-27
### Added
* Stream.Concat joins the output streams of several sources into one, in order, invoking each source lazily only when the previous stream has ended, under the Concat's own invocation context; each source's inputs map reads the caller's context and is checked against the source's inputType. telo check also verifies that each source returns { output: <stream> } (REFERENCE_OUTPUT_MISMATCH at the slot) against its declared output contract, leaving ERR_INVALID_VALUE as the runtime refusal for a source that declares none. A source's failure ends the output with its error and no later source runs; the consumer stopping or the invocation being cancelled stops the current source and invokes no further one. It declares throws inherit, so a source's codes count in its throw union. The module now requires telo >=0.103.0.

## 0.12.0 - 2026-09-13
### Added
* Stream.Tap passes every value of a stream through unchanged and in order, handing each to a handler — any invocable or run-only resource, optionally gated by a `when` condition — before delivering it, so a command's output can be printed live while a later stage still consumes the same stream, with nothing buffered. The handler runs under the tap's own invocation; its failure rejects the drain with the handler's own error and the failing value is not delivered, and `telo check` counts the handler's codes in the tap's throw union.
### Fixed
* `index` in Stream.Map, Stream.Scan and Stream.FlatMap is now an integer, as each kind declares, instead of a floating-point number. Integer arithmetic on it — `index % 2`, `index + 1` — passed `telo check` and then failed as the stream was drained with "no such overload". A value computed from `index` is now an int64 wherever it flows: equal as before in CEL, in JSON and in assertions, while a controller reading one should accept both integer representations.
* Stream.Map, Stream.Scan and Stream.FlatMap no longer bind `inputs` in their expressions. The only input is the stream being drained, so an expression reading `inputs.input` pulled values out from under the stage and silently lost them. Reading `inputs` there is now `CEL_UNKNOWN_IDENTIFIER` at `telo check`.

## 0.11.0 - 2026-08-29
### Added
* `Stream.Map`, `Stream.Scan` and `Stream.FlatMap` — the three element-wise transforms a streaming protocol is assembled from, so turning wire frames into a provider's records is expressible in a manifest instead of only in a controller. All three are lazy, so a stage never drains its source to build a result, and a consumer's early exit propagates to the transport by construction. `Scan` emits the running state after every value, which a terminal fold cannot do and which reassembling a token stream needs; `FlatMap` changes cardinality in both directions, emitting [] to drop a value.

## 0.10.2 - 2026-08-16
### Fixed
* Controllers ship as one bundle per module, selected by PURL fragment, and a module-owned library is resolved at load through the import graph instead of being copied into each dependent's bundle. A shared source file compiled into two bundles was two module scopes, so state a module kept beside its instances silently became two of them.

## 0.10.0 - 2026-08-15
### Added
* Stream.Chunk re-frames a byte stream into fixed-size pieces, buffering across the boundaries bytes happened to arrive on and splitting any that is too large. Each piece reports its offset, length, index and whether it is last, so a Content-Range header or a sequence number is expressible in CEL at the use site. One piece is held in memory at a time.## 0.9.0 - 2026-08-09
### Added
* metadata.name is now Stream, so the module contributes its kinds under the `Stream.<Kind>` canonical prefix instead of `stream.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.8.0 - 2026-08-01
### Added
* The controller now ships inside the module artifact as a bundle (pkg:telo/local/js) instead of being fetched from npm at load. Importing this module needs no npm registry at run time, and its version is a single number again: metadata.version. The kernel builds the controller from source while the module is a working copy, so a checkout needs no build step.## 0.7.0 - 2026-07-31
### Added
* Data shapes are declared with the kernel built-in `Telo.JsonSchema` instead of `Type.JsonSchema`, so the module no longer imports `std/type` to describe its own contracts. Identical behaviour; `Type.JsonSchema` still resolves for anyone who prefers it, though the `type` module is now deprecated.## 0.6.0 - 2026-07-27
### Added
* Drop `metadata.namespace`. A module's location is the ref it is published under, never anything it declares about itself, and nothing reads the field any more.## 0.5.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history. The README is corrected alongside: reference and CEL syntax the analyzer no longer accepts, unpinned version tags, and examples that named fields or kinds that do not exist.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.5.0 - 2026-07-19
### Added
* Declare repository and license in module metadata, published as org.opencontainers.image.* annotations on OCI.
### Fixed
* Update controller @telorun/stream to 0.4.1.## 0.4.0 - 2026-07-12
### Added
* Update controller @telorun/stream to 0.4.0.
* Describe exported resource kinds via metadata.description for semantic discovery.## 0.3.0 - 2026-07-05
### Added
* Update controller @telorun/stream to 0.3.0.## 0.2.0 - 2026-06-04
### Added
* Update controller @telorun/stream to 0.2.0.## 0.1.0
