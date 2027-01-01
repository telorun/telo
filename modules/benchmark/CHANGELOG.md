# Changelog

## 0.13.2 - 2026-12-31
### Fixed
* Field descriptions holding a comma are no longer cut off at it, so editor hover and completion show the whole sentence.

## 0.13.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.13.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.12.4 - 2026-11-27
### Fixed
* A subject's relative path (`caches`, `traceFile`) is checked by an RE2 pattern beside a `not:` instead of lookaheads, so the module loads where schema patterns are RE2; it accepts exactly the paths it accepted before, and a refused `..` segment, absolute path or bare `.` now reads `matches a shape that is not allowed here`.

## 0.12.3 - 2026-11-22
### Security
* Refreshed locked dependency versions within their declared ranges, as part of a workspace-wide refresh that clears known security advisories.

## 0.12.0 - 2026-11-11
### Added
* Adds Benchmark.Comparison, which starts programs itself and compares their cold and warm boot time, HTTP throughput at a concurrency, p50/p99 latency at a fixed rate measured from each request's scheduled send time, CPU per request and resident memory, with the load generator and the programs pinned to separate cores (Linux only). It prints a table, writes a JSON record with the median, min, max and coefficient of variation of every figure, marks a generator-bound throughput, reads a startup span from a trace file, and fails the run on breached thresholds. Benchmark.Suite's JSON report now gives errors as { count, rate, groups }, each group carrying its code, message, count and a sample, in place of the error count and errorRate; percentiles come from a fixed-memory histogram.

## 0.11.2 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.11.1 - 2026-11-01
### Fixed
* The documentation no longer recommends the deprecated JavaScript script kind; its examples use the step grammar with CEL instead.

## 0.11.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.10.2 - 2026-08-16
### Fixed
* Controllers ship as one bundle per module, selected by PURL fragment, and a module-owned library is resolved at load through the import graph instead of being copied into each dependent's bundle. A shared source file compiled into two bundles was two module scopes, so state a module kept beside its instances silently became two of them.

## 0.10.0 - 2026-08-09
### Added
* metadata.name is now Benchmark, so the module contributes its kinds under the `Benchmark.<Kind>` canonical prefix instead of `benchmark.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.9.0 - 2026-08-01
### Added
* The controller now ships inside the module artifact as a bundle (pkg:telo/local/js) instead of being fetched from npm at load. Importing this module needs no npm registry at run time, and its version is a single number again: metadata.version. The kernel builds the controller from source while the module is a working copy, so a checkout needs no build step.## 0.8.0 - 2026-07-27
### Added
* Drop `metadata.namespace`. A module's location is the ref it is published under, never anything it declares about itself, and nothing reads the field any more.## 0.7.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history. The README is corrected alongside: reference and CEL syntax the analyzer no longer accepts, unpinned version tags, and examples that named fields or kinds that do not exist.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.7.0 - 2026-07-27
### Added
* Update controller @telorun/benchmark to 0.5.0.## 0.6.0 - 2026-07-19
### Added
* Declare repository and license in module metadata, published as org.opencontainers.image.* annotations on OCI.
### Fixed
* Update controller @telorun/benchmark to 0.4.2.## 0.5.0 - 2026-07-12
### Added
* Describe exported resource kinds via metadata.description for semantic discovery.## 0.4.1
