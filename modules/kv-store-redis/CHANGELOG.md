# Changelog

## 0.11.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.10.0 - 2026-12-21
### Added
* Its kinds state their role with `extends:` instead of `capability:`.

## 0.9.4 - 2026-11-11
### Fixed
* The restriction's lower bound named telo 0.130.0, which was never published; it now names 0.131.0, the first published release at or above it.

## 0.9.3 - 2026-11-09
### Fixed
* The restriction's lower bound named telo 0.130.0, which was never published; it now names 0.131.0, the first published release at or above it.

## 0.9.2 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.9.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.9.0 - 2026-11-06
### Added
* `connectTimeout` is a duration (`2s` when omitted): `30d`, `1h30m` and `250ms` are read, an integer is milliseconds, a malformed or negative literal is refused by `telo check`. A computed value must now be a duration (`!cel "duration('2s')"`), not a string, so a manifest passing a computed string must change. Text with a space before the unit (`5 m`) or around the value is now refused. Requires telo >=0.130.0.

## 0.8.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.8.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.7.0 - 2026-08-23
### Added
* Controllers return their effects from `init()` / `run()` instead of implementing `teardown()`: each allocation is written beside the inverse that undoes it, and the runtime unwinds them last-in-first-out. A failure part-way through startup now recovers what it already allocated — a bound port releases the kernel hold and unregisters the routes, a connection that fails its health check destroys its pool — and the retry starts from a freshly constructed resource. Declares `requires: telo: '>=0.82.0'`, since an older runtime discards what a controller returns and would allocate nothing.

## 0.6.2 - 2026-08-16
### Fixed
* Controllers ship as one bundle per module, selected by PURL fragment, and a module-owned library is resolved at load through the import graph instead of being copied into each dependent's bundle. A shared source file compiled into two bundles was two module scopes, so state a module kept beside its instances silently became two of them.

## 0.6.0 - 2026-08-09
### Added
* metadata.name is now KeyValueStoreRedis, so the module contributes its kinds under the `KeyValueStoreRedis.<Kind>` canonical prefix instead of `kv-store-redis.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.5.0 - 2026-08-01
### Added
* The controller PURL now carries a `local_path` qualifier naming the TypeScript source its bundle was built from. The kernel builds from that source while the module is a working copy, so a checkout runs with no build step; the qualifier is inert in a published artifact, which ships no sources. Drop the now-redundant `files:` block. A bundled controller joins the artifact payload because `controllers:` names it, so restating it in `files:` was duplication — and a glob over build output at that, which would silently ship a stale `.mjs` left behind by a renamed controller.## 0.4.0 - 2026-07-30
### Added
* Publish as a layered artifact: `telo.yaml` in its own blob, one blob per bundled-controller platform selector, one for author-claimed `assets:`, and one for everything else. A consumer fetches only the layers it needs, and a bundled controller now materializes at resolve time — so a cold `telo run` works on the first try instead of failing until a second run had populated the cache.## 0.3.0 - 2026-07-27
### Added
* Drop `metadata.namespace`. A module's location is the ref it is published under, never anything it declares about itself, and nothing reads the field any more.## 0.2.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.2.0 - 2026-07-27
### Added
* Initial release. putIfAbsent is SET NX PX; the two compare-and-* operations are generic Lua scripts that compare a revision and know nothing about the value, so every consumer reuses them. No fallback store — a conditional write served from a second, unsynchronised store would let two callers both believe they won. Requires `maxmemory-policy noeviction`.## 0.1.0
