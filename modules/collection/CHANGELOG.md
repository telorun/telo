# Changelog

## 0.10.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.10.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.9.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.9.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.8.2 - 2026-08-16
### Fixed
* Controllers ship as one bundle per module, selected by PURL fragment, and a module-owned library is resolved at load through the import graph instead of being copied into each dependent's bundle. A shared source file compiled into two bundles was two module scopes, so state a module kept beside its instances silently became two of them.

## 0.8.0 - 2026-08-11
### Added
* A count is written as size(group), with no double() cast. A CEL integer now crosses a JSON boundary as its exact digits and satisfies a declared integer slot, so the cast the examples and docs used to teach — which said "float" about a value that is an integer, and truncated past 2^53 — is no longer needed anywhere. Bucket identity for an integer key follows the same encoding: a size()-derived key still matches the same value arriving as a plain JSON int, and two distinct int64s never collide.## 0.7.0 - 2026-08-09
### Added
* metadata.name is now Collection, so the module contributes its kinds under the `Collection.<Kind>` canonical prefix instead of `collection.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.6.0 - 2026-08-08
### Added
* Every `x-telo-ref` slot now declares what this module does with the target: `use: dependency` (held and read), `call` (control transfers during the invocation and returns), `detached`, `trigger.inbound`, `trigger.consumer`, or `schema` for a slot that only names a shape. Slots that accepted `Telo.Invocable | Telo.Runnable` through an `anyOf` now say `Telo.Executable`, the new built-in parent of both. Wiring manifests are unchanged — this is schema metadata, and it is what lets `telo check` answer whether control reaches a referenced resource, and when.## 0.5.0 - 2026-08-03
### Added
* Collection.Fold — accumulate a collection into one value with author-defined state. An `accumulate:` CEL step produces the next accumulator once per element over `initial:`, `while:` optionally stops the run early (checked BEFORE each element, so a fold that stops once a balance is exhausted never consumes the element that would overdraw it), and `value:` projects the finished state (write `!cel "acc"` when the accumulator already is the result). This is the general form of Summarize, whose aggregator vocabulary is fixed: a running balance, a greedy allocation across records, a dedupe that remembers, or a state machine over an event list all depend on what earlier elements produced, which sum/avg/min/max/size cannot express. `initial:` / `accumulate:` / `value:` are unconstrained value slots, so a scalar accumulator is as expressible as a record one. Two independent optional contracts: `accType:` types `acc` inside while/accumulate/value and holds BOTH the seed and the step to that shape at analysis time, and `outputType:` types the result for callers and is checked against `value:`. Iterations are bounded by the collection's length and `while:` can only shorten the run. The result is returned bare rather than under a named key, unlike the sibling kinds — their result shapes are fixed, a fold's is the author's.## 0.4.0 - 2026-08-01
### Added
* The controller now ships inside the module artifact as a bundle (pkg:telo/local/js) instead of being fetched from npm at load. Importing this module needs no npm registry at run time, and its version is a single number again: metadata.version. The kernel builds the controller from source while the module is a working copy, so a checkout needs no build step.## 0.3.0 - 2026-07-31
### Added
* Data shapes are declared with the kernel built-in `Telo.JsonSchema` instead of `Type.JsonSchema`, so the module no longer imports `std/type` to describe its own contracts. Identical behaviour; `Type.JsonSchema` still resolves for anyone who prefers it, though the `type` module is now deprecated.## 0.2.0 - 2026-07-27
### Added
* Drop `metadata.namespace`. A module's location is the ref it is published under, never anything it declares about itself, and nothing reads the field any more.## 0.1.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.1.0
