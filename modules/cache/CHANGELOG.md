# Changelog

## 0.16.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.16.0 - 2026-12-21
### Added
* `Cache.View` takes an operation as its source.

  - Breaking: `View` `invoke` takes a `Telo.Operation` and refuses a task; point it at an operation.

  - Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

## 0.15.0 - 2026-11-12
### Added
* Cache.View's forwarded inputs and served value are typed by the target's contracts, so sensitive marks are redacted in the view's traces and a payload the target's contract refuses fails at the view's own dispatch.

## 0.14.3 - 2026-11-11
### Fixed
* The restriction's lower bound named telo 0.130.0, which was never published; it now names 0.131.0, the first published release at or above it.

## 0.14.2 - 2026-11-09
### Fixed
* The restriction's lower bound named telo 0.130.0, which was never published; it now names 0.131.0, the first published release at or above it.

## 0.14.1 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.14.0 - 2026-11-06
### Added
* `Cache.Entry` and `Cache.View` read `ttl` and `staleTtl` as durations: `30d`, `1w`, `1h30m` and `250ms` are read, an integer is milliseconds, and a malformed literal is refused by `telo check` at the line that writes it. Text with a space before the unit (`5 m`) or around the value is now refused. Requires telo >=0.130.0.

## 0.13.2 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.13.1 - 2026-10-23
### Fixed
* Cache.View's invoke slot accepts a runnable as well as an invocable, as its dispatch always did, so wrapping a Run.Sequence no longer fails telo check.

## 0.13.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.12.2 - 2026-08-16
### Fixed
* Controllers ship as one bundle per module, selected by PURL fragment, and a module-owned library is resolved at load through the import graph instead of being copied into each dependent's bundle. A shared source file compiled into two bundles was two module scopes, so state a module kept beside its instances silently became two of them.

## 0.12.0 - 2026-08-11
### Added
* Cache.View logs the outcome of every lookup at debug: served from cache, served stale while revalidating, revalidated before returning, or called through. The action is not recoverable from the returned state — a stale result may or may not have triggered a revalidation, and with 'revalidate: off' a stale entry is reported to the caller as a miss.
### Fixed
* Cache.View now reports a failed revalidation instead of silently swallowing it. Both stale-if-error paths — the synchronous retry and the background one — logged nothing, so an application served stale values indefinitely with no signal that the upstream was down. Each now emits a warn record carrying the cache key and the underlying error.## 0.11.0 - 2026-08-09
### Added
* metadata.name is now Cache, so the module contributes its kinds under the `Cache.<Kind>` canonical prefix instead of `cache.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.10.0 - 2026-08-08
### Added
* Every `x-telo-ref` slot now declares what this module does with the target: `use: dependency` (held and read), `call` (control transfers during the invocation and returns), `detached`, `trigger.inbound`, `trigger.consumer`, or `schema` for a slot that only names a shape. Slots that accepted `Telo.Invocable | Telo.Runnable` through an `anyOf` now say `Telo.Executable`, the new built-in parent of both. Wiring manifests are unchanged — this is schema metadata, and it is what lets `telo check` answer whether control reaches a referenced resource, and when.
* `Cache.View.invoke` declares its `use` as a case map on `/revalidate` (`background: [call, detached]`, `sync: call`, `off: call`) instead of the unconditional set `[call, detached]`. The union overstated what the controller does under the default `sync`, where it never detaches, and every consumer of the reference graph reads that declaration — a requirement travelling through a default-configured `Cache.View` was being treated as crossing a detach boundary. Wiring manifests are unchanged.## 0.9.0 - 2026-08-01
### Added
* The controller now ships inside the module artifact as a bundle (pkg:telo/local/js) instead of being fetched from npm at load. Importing this module needs no npm registry at run time, and its version is a single number again: metadata.version. The kernel builds the controller from source while the module is a working copy, so a checkout needs no build step.## 0.8.0 - 2026-07-31
### Added
* Data shapes are declared with the kernel built-in `Telo.JsonSchema` instead of `Type.JsonSchema`, so the module no longer imports `std/type` to describe its own contracts. Identical behaviour; `Type.JsonSchema` still resolves for anyone who prefers it, though the `type` module is now deprecated.## 0.7.0 - 2026-07-27
### Added
* Reference slots name their target as an alias-qualified kind (`<Alias>.<Kind>`, `Self.<Kind>`, `Telo.<Kind>`) instead of the `<namespace>/<module>#<Kind>` identity string, so a constraint resolves through this module's own `imports:` map and stays pinned to the version it imports. `metadata.namespace` is dropped — a module's location is the ref it is published under, never anything it declares about itself.## 0.6.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history. Kinds that carried no description at all now have one. The README is corrected alongside: reference and CEL syntax the analyzer no longer accepts, unpinned version tags, and examples that named fields or kinds that do not exist.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.6.0 - 2026-07-27
### Added
* Update controller @telorun/cache to 0.4.0.## 0.5.0 - 2026-07-19
### Added
* Declare repository and license in module metadata, published as org.opencontainers.image.* annotations on OCI.## 0.4.0 - 2026-07-12
### Added
* Describe exported resource kinds via metadata.description for semantic discovery.## 0.3.0 - 2026-07-06
### Added
* Update controller @telorun/cache to 0.3.0.## 0.2.0 - 2026-06-20
### Added
* Update controller @telorun/cache to 0.2.0.## 0.1.0
