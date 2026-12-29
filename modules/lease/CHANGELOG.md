# Changelog

## 0.18.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.18.0 - 2026-12-26
### Fixed
* `Lease.Critical` returns the body's result, or raises its own error, when releasing the lease fails; the failure is logged and the next call through the resource acquires it.

## 0.17.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.16.0 - 2026-11-12
### Added
* Lease.Critical's forwarded inputs and result are typed by the body's contracts, so sensitive marks are redacted in the lease's traces and a payload the body's contract refuses fails at the lease's own dispatch.

## 0.15.4 - 2026-11-11
### Fixed
* The restriction's lower bound named telo 0.130.0, which was never published; it now names 0.131.0, the first published release at or above it.

## 0.15.3 - 2026-11-09
### Fixed
* The restriction's lower bound named telo 0.130.0, which was never published; it now names 0.131.0, the first published release at or above it.

## 0.15.2 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.15.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.15.0 - 2026-11-06
### Added
* `Lease.Critical.ttl` is a `Telo.Duration`: `30s`, `10m`, `1h30m`, `2d` and `1w` are read, a malformed literal is refused by `telo check`, an integer is milliseconds, and a computed value must be a duration (`!cel "duration('10m')"`). Breaking for a `ttl` computed as a string. Text with a space before the unit (`5 m`) or around the value is now refused. Requires telo >=0.130.0.

## 0.14.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.14.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.13.0 - 2026-08-20
### Added
* Body slots that establish an execution zone now declare what the region guarantees about its contents, in the new closed zone-attribute vocabulary: Sql.Transaction.steps declares atomic and noSuspend, Idempotency.Once.invoke declares idempotent and noSuspend, and Lease.Critical.invoke declares noSuspend. Lease.Critical and Idempotency.Once become zone providers, opening their zone around the dispatched body. Each attribute's value is the author's reason, which whatever enforces it quotes verbatim.
* Declares requires.telo >=0.79.0. The zone-attribute object form of x-telo-provides-zone is syntax an older analyzer reads as a malformed annotation, so without the bound this module would be rejected on an older runtime with a message blaming its own author; the bound turns that into one message naming the cause.

## 0.12.2 - 2026-08-16
### Fixed
* Controllers ship as one bundle per module, selected by PURL fragment, and a module-owned library is resolved at load through the import graph instead of being copied into each dependent's bundle. A shared source file compiled into two bundles was two module scopes, so state a module kept beside its instances silently became two of them.

## 0.12.0 - 2026-08-11
### Added
* Lease.Critical logs its outcomes: cancellation at info, and contention, acquire and release at debug. Contention is debug because it is the steady state of a mutex, not an anomaly — the documented cross-replica pattern produces N-1 contended calls on every tick, forever. A cancel refused because the requesting holder is stale is also reported, since the returned value cannot distinguish it from 'nothing was running'. lease.key and lease.holder ride on those records; redact them at the root if that is not acceptable.
### Fixed
* Lease.Critical warns when it refuses a call with a missing or empty 'key'. The fail-closed 'acquired: false' looks exactly like genuine contention, so the body silently never ran.## 0.11.0 - 2026-08-09
### Added
* metadata.name is now Lease, so the module contributes its kinds under the `Lease.<Kind>` canonical prefix instead of `lease.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.10.0 - 2026-08-08
### Added
* Every `x-telo-ref` slot now declares what this module does with the target: `use: dependency` (held and read), `call` (control transfers during the invocation and returns), `detached`, `trigger.inbound`, `trigger.consumer`, or `schema` for a slot that only names a shape. Slots that accepted `Telo.Invocable | Telo.Runnable` through an `anyOf` now say `Telo.Executable`, the new built-in parent of both. Wiring manifests are unchanged — this is schema metadata, and it is what lets `telo check` answer whether control reaches a referenced resource, and when.## 0.9.0 - 2026-08-01
### Added
* The controller now ships inside the module artifact as a bundle (pkg:telo/local/js) instead of being fetched from npm at load. Importing this module needs no npm registry at run time, and its version is a single number again: metadata.version. The kernel builds the controller from source while the module is a working copy, so a checkout needs no build step.## 0.8.0 - 2026-07-31
### Added
* Data shapes are declared with the kernel built-in `Telo.JsonSchema` instead of `Type.JsonSchema`, so the module no longer imports `std/type` to describe its own contracts. Identical behaviour; `Type.JsonSchema` still resolves for anyone who prefers it, though the `type` module is now deprecated.## 0.7.0 - 2026-07-27
### Added
* Reference slots name their target as an alias-qualified kind (`<Alias>.<Kind>`, `Self.<Kind>`, `Telo.<Kind>`) instead of the `<namespace>/<module>#<Kind>` identity string, so a constraint resolves through this module's own `imports:` map and stays pinned to the version it imports. `metadata.namespace` is dropped — a module's location is the ref it is published under, never anything it declares about itself.
### Fixed
* Update controller @telorun/lease to 0.4.1.## 0.6.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history. The README is corrected alongside: reference and CEL syntax the analyzer no longer accepts, unpinned version tags, and examples that named fields or kinds that do not exist.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.6.0 - 2026-07-27
### Added
* Update controller @telorun/lease to 0.4.0.
* Back the mutex with KvStore.Store instead of Cache.Store. A cache is evictable by design, so an evicted lease record admitted a second holder — the exact failure a lease prevents. The store's atomic `claim` also collapses the old counter-plus-holder-key emulation into one operation. `store:` now references `std/kv-store#Store`.## 0.5.0 - 2026-07-19
### Added
* Declare repository and license in module metadata, published as org.opencontainers.image.* annotations on OCI.## 0.4.0 - 2026-07-12
### Added
* Describe exported resource kinds via metadata.description for semantic discovery.## 0.3.0 - 2026-07-09
### Added
* Update controller @telorun/lease to 0.3.0.## 0.2.0 - 2026-07-06
### Added
* Update controller @telorun/lease to 0.2.0.## 0.1.0
