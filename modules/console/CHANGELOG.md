# Changelog

## 0.21.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.21.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.20.0 - 2026-12-20
### Added
* Requires the telo release whose kernel-clock waits keep an application running; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME instead of ending mid-wait.
### Fixed
* Waits, timeouts and retries run on the application clock (ctx.clock), so a host stepping its time drives them, and housekeeping timers never keep a finished app alive.

## 0.19.6 - 2026-11-24
### Fixed
* Marked the native controllers' code-scanning false positive in napi-derive's generated bindings; no behaviour changes.

## 0.19.4 - 2026-11-12
### Fixed
* The Rust runtime guide lists every runtime: form itself instead of linking to another module's page.

## 0.19.3 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.19.2 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.19.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.19.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.18.1 - 2026-09-19
### Fixed
* Console.ReadLine no longer hangs at end of input, and no longer loses piped lines. It resolved only from a prompt callback that never fires once input has ended, so an application reading a closed pipe waited forever and, holding nothing, exited silently having done none of its work. A reader was also opened per call and per resource, and each new one started after what the previous had buffered — so every line after the first was dropped, and a second reader over an already-ended input waited for a close that had been and gone. One reader per input now, shared by every call.

## 0.18.0 - 2026-09-13
### Added
* Console.Write and the exported Console.write instance: write one string or byte chunk to standard output exactly as given — no trailing newline and no markup interpretation, so command output, file contents and escaped JSON are not altered. It ships a Rust controller too, which writes text only and refuses bytes and any other non-string value.

## 0.17.2 - 2026-08-16
### Fixed
* Controllers ship as one bundle per module, selected by PURL fragment, and a module-owned library is resolved at load through the import graph instead of being copied into each dependent's bundle. A shared source file compiled into two bundles was two module scopes, so state a module kept beside its instances silently became two of them.

## 0.17.0 - 2026-08-09
### Added
* metadata.name is now Console, so the module contributes its kinds under the `Console.<Kind>` canonical prefix instead of `console.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.16.0 - 2026-08-03
### Added
* Native Rust controllers for WriteLine and ReadLine, selected automatically by the Rust kernel and available on the Node.js kernel via runtime: rust.## 0.15.0 - 2026-08-01
### Added
* The controller now ships inside the module artifact as a bundle (pkg:telo/local/js) instead of being fetched from npm at load. Importing this module needs no npm registry at run time, and its version is a single number again: metadata.version. The kernel builds the controller from source while the module is a working copy, so a checkout needs no build step.## 0.14.0 - 2026-07-31
### Added
* Data shapes are declared with the kernel built-in `Telo.JsonSchema` instead of `Type.JsonSchema`, so the module no longer imports `std/type` to describe its own contracts. Identical behaviour; `Type.JsonSchema` still resolves for anyone who prefers it, though the `type` module is now deprecated.## 0.13.0 - 2026-07-27
### Added
* Drop `metadata.namespace`. A module's location is the ref it is published under, never anything it declares about itself, and nothing reads the field any more.## 0.12.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history. The README is corrected alongside: reference and CEL syntax the analyzer no longer accepts, unpinned version tags, and examples that named fields or kinds that do not exist.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.12.0 - 2026-07-19
### Added
* Declare repository and license in module metadata, published as org.opencontainers.image.* annotations on OCI.## 0.11.0 - 2026-07-18
### Added
* Declare `exports.kinds` explicitly, listing every kind the module already exported implicitly, and add a `metadata.description` to every exported kind (and exported resource) so the discovery hub can index them for semantic search. No change to what importers can reference — the module previously relied on the loader treating an absent `exports.kinds` as "export everything", and now states its public kind surface outright.## 0.10.0 - 2026-06-28
### Added
* Update controller @telorun/console to 0.9.0.## 0.9.0 - 2026-06-07
### Added
* Module `description` and schema `examples:` for registry / MCP discovery (`search_modules` + `get_module_manifest`).## 0.8.0
