# Changelog

## 0.7.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.7.0 - 2026-12-26
### Added
* Breaking: `new KeyedClaim(store, now)` takes a clock, and `renew`, `settle` and `release` take the `token` that `claim` returns instead of `version`; keep one instance per resource.
### Fixed
* A `KeyedClaim` recognises its own write when the store's client sent it twice, so a claim it took is no longer answered `held`, nor a recorded result a lost claim.

## 0.6.0 - 2026-12-21
### Added
* Its kinds state their role with `extends:` instead of `capability:`.

## 0.5.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.5.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.4.2 - 2026-08-16
### Fixed
* Controllers ship as one bundle per module, selected by PURL fragment, and a module-owned library is resolved at load through the import graph instead of being copied into each dependent's bundle. A shared source file compiled into two bundles was two module scopes, so state a module kept beside its instances silently became two of them.

## 0.4.0 - 2026-08-09
### Added
* metadata.name is now KeyValueStore, so the module contributes its kinds under the `KeyValueStore.<Kind>` canonical prefix instead of `kv-store.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.3.0 - 2026-07-27
### Added
* Reference slots name their target as an alias-qualified kind (`<Alias>.<Kind>`, `Self.<Kind>`, `Telo.<Kind>`) instead of the `<namespace>/<module>#<Kind>` identity string, so a constraint resolves through this module's own `imports:` map and stays pinned to the version it imports. `metadata.namespace` is dropped — a module's location is the ref it is published under, never anything it declares about itself.## 0.2.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.2.0 - 2026-07-27
### Added
* Update controller @telorun/kv-store to 0.2.0.
* Initial release. The KvStore.Store abstract is a durable, non-evicting key/value store with atomic conditional writes (get / putIfAbsent / compareAndSet / compareAndDelete); a null return is contention, not failure. It differs from Cache.Store by GUARANTEE, not operations. The claim/renew/settle/release protocol is deliberately NOT in the abstract — it lives once in KeyedClaim over those primitives, so no backend reimplements the ownership guard.## 0.1.0
