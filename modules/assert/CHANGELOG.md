# Changelog

## 0.26.3 - 2027-01-02
### Fixed
* `Assert.Manifest` gives a `runs` / `runFails` fixture 300s instead of 120s before cancelling it, so a large application still loading on a slow machine no longer fails its test.

## 0.26.2 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.26.1 - 2026-12-26
### Fixed
* An `Assert.Manifest` carrying a key its schema does not declare, such as a misplaced `expect` member, is now refused as `SCHEMA_VIOLATION` instead of being ignored.

## 0.26.0 - 2026-12-21
### Added
* `Assert.Schema`, `Equals`, `Matches` and `Contains` are operations instead of tasks.

  - Breaking: a slot naming only `Telo.Task` refuses them; a bare `targets:` entry still runs one once.

  - Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

## 0.25.0 - 2026-12-20
### Added
* Requires the telo release whose kernel-clock waits keep an application running; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME instead of ending mid-wait.
### Fixed
* Waits run on the application clock, and Assert.Manifest reports a failing child teardown.
  - Waits, timeouts and retries run on the application clock (ctx.clock), so a host stepping its time drives them, and housekeeping timers never keep a finished app alive.
  - `Assert.Manifest` now reports a child run whose teardown fails, instead of ignoring the failure.

## 0.24.0 - 2026-12-13
### Added
* Assert.Manifest takes isolation: process, under which its run deadline ends even a fixture stuck on its thread by ending the fixture's process.

## 0.23.2 - 2026-12-05
### Fixed
* `Assert.Manifest` gives a `runs` / `runFails` fixture 120s before cancelling it, up from 30s: the bound is wall-clock time shared with every test of the process, and a fixture that refuses in a second was cancelled under a busy suite.

## 0.23.0 - 2026-11-27
### Added
* Assert.Schema's schema is typed as JSON Schema, so a pattern RE2 cannot read is refused by telo check and at load, at the pattern. Breaking: such a pattern, or a schema that is not JSON Schema, is now refused before the run.

## 0.22.2 - 2026-11-22
### Security
* Refreshed locked dependency versions within their declared ranges, as part of a workspace-wide refresh that clears known security advisories.

## 0.22.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.22.0 - 2026-11-01
### Added
* A failed Assert.Equals lists each difference on its own line with its path (a changed value, a missing or unexpected key, a list's length with only its surplus or missing items), up to ten lines with long values cut and keys in sorted order, instead of printing both values whole; TELO_TEST_VERBOSE prints them whole as well. Assert.Equals, Assert.Contains and Assert.Matches failures also say which of their inputs the failure is about.
### Fixed
* The documentation no longer recommends the deprecated JavaScript script kind; its examples use the step grammar with CEL instead.

## 0.21.1 - 2026-10-18
### Fixed
* The expect.loadError documentation says when it fires — only when a manifest cannot be loaded at all, an unreadable entry or a refused partial — and that a failed import is the coded diagnostic telo check reports at the imports: entry, matched with expect.errors.
* The runFails documentation says what stderr carries when a run is refused at load — the headline, then one [<CODE>] <message> line per diagnostic — and recommends matching the cause in that form rather than the shared 'Manifest validation failed' headline.

## 0.21.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.20.1 - 2026-09-25
### Fixed
* The actual input's description no longer quotes a `${{ }}` expression, which a plain string never is; it points at a `!cel` read of a step's result instead.

## 0.20.0 - 2026-09-13
### Added
* Assert.Manifest accepts `expect.stdout`: it runs the manifest, requires exit 0, and compares everything the run wrote to stdout with the given string exactly. The run gets its own stdout, so the assertion behaves the same on a developer machine, in CI and inside a container, without starting `telo` as a shell command.

## 0.19.0 - 2026-09-10
### Added
* A template body now has ONE reference spelling: every `resources:` entry is named by a literal and every dispatch slot is a `!ref` to one. The `{ kind, name }` object form and the CEL-computed entry name it existed to reach are removed — each template instance owns its children in a child context of its own, so a per-instance suffix bought nothing, while a `!ref` is looked up verbatim and so could never name such an entry. `crud` and `sql-repository` are rewritten to it. `http-client` drops the raw-manifest fallback in `Http.Request`: a client is resolved through `ctx.resolveRef` like every other slot, so a reference that does not resolve says so instead of being explained as a rule about scopes. `assert` gains `Assert.Manifest.expect.runFails`, which runs the manifest as well and asserts it fails — pinning a static verdict to the runtime one in a single test.

## 0.18.0 - 2026-08-20
### Added
* Assert.Events entries take an optional times:, asserting how many matching events the stream holds rather than merely that one occurred. The ordered form is a subsequence match that ignores extras, so it could never express 'exactly once' — the assertion a test needs when something may return a cached, memoised or replayed result without dispatching. Counted over the whole capture and consuming no position, so ordered and counted entries mix without either changing what the other means; times: 0 asserts the event never happened.

## 0.17.3 - 2026-08-16
### Fixed
* Controllers ship as one bundle per module, selected by PURL fragment, and a module-owned library is resolved at load through the import graph instead of being copied into each dependent's bundle. A shared source file compiled into two bundles was two module scopes, so state a module kept beside its instances silently became two of them.

## 0.17.1 - 2026-08-15
### Fixed
* Assert.Events compared payload leaves with `!==`, so a CEL integer — an int64, i.e. a BigInt — never matched the plain number an `expected:` literal comes out of YAML as. The two rendered identically in the failure report while comparing unequal, making any integer-valued expression in an event payload unassertable. Leaves go through the same comparison Assert.Equals uses.## 0.17.0 - 2026-08-14
### Added
* Assert.Manifest gains a `fix:` matcher on expected errors and warnings: a substring against the diagnostic's suggested replacement, so a test can assert the repair a diagnostic offers and not only its message. A diagnostic that offers no repair never matches, so the matcher also pins that one was produced.## 0.16.0 - 2026-08-11
### Added
* Assert.Equals compares a CEL integer against an integer literal. A CEL int is int64 — a BigInt — while an expected: literal comes out of YAML as a plain number, and YAML has no way to write the other, so every integer-valued expression was unassertable without first casting it to a float. Equality is exact in both directions: the literal must be integral and round-trip to the same int64, so 3 matches 3 but neither 3.5 nor a magnitude a double cannot represent.## 0.15.0 - 2026-08-09
### Added
* metadata.name is now Assert, so the module contributes its kinds under the `Assert.<Kind>` canonical prefix instead of `assert.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.14.0 - 2026-08-01
### Added
* The controller now ships inside the module artifact as a bundle (pkg:telo/local/js) instead of being fetched from npm at load. Importing this module needs no npm registry at run time, and its version is a single number again: metadata.version. The kernel builds the controller from source while the module is a working copy, so a checkout needs no build step.## 0.13.1 - 2026-08-01
### Fixed
* Update controller @telorun/assert to 0.8.2.## 0.13.0 - 2026-07-31
### Added
* Data shapes are declared with the kernel built-in `Telo.JsonSchema` instead of `Type.JsonSchema`, so the module no longer imports `std/type` to describe its own contracts. Identical behaviour; `Type.JsonSchema` still resolves for anyone who prefers it, though the `type` module is now deprecated.
### Fixed
* Update controller @telorun/assert to 0.8.1.## 0.12.0 - 2026-07-30
### Added
* Update controller @telorun/assert to 0.8.0.## 0.11.3 - 2026-07-29
### Fixed
* Update controller @telorun/assert to 0.7.41.## 0.11.2 - 2026-07-29
### Fixed
* Update controller @telorun/assert to 0.7.40.## 0.11.1 - 2026-07-27
### Fixed
* Update controller @telorun/assert to 0.7.39.## 0.11.0 - 2026-07-27
### Added
* Drop `metadata.namespace`. A module's location is the ref it is published under, never anything it declares about itself, and nothing reads the field any more.
### Fixed
* Update controller @telorun/assert to 0.7.38.## 0.10.7 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history. Kinds that carried no description at all now have one. The README is corrected alongside: reference and CEL syntax the analyzer no longer accepts, unpinned version tags, and examples that named fields or kinds that do not exist.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.10.6 - 2026-07-27
### Fixed
* Update controller @telorun/assert to 0.7.37.## 0.10.5 - 2026-07-25
### Fixed
* Update controller @telorun/assert to 0.7.36.## 0.10.4 - 2026-07-23
### Fixed
* Update controller @telorun/assert to 0.7.35.## 0.10.3 - 2026-07-22
### Fixed
* Update controller @telorun/assert to 0.7.34.## 0.10.2 - 2026-07-21
### Fixed
* Update controller @telorun/assert to 0.7.33.## 0.10.1 - 2026-07-20
### Fixed
* Update controller @telorun/assert to 0.7.32.## 0.10.0 - 2026-07-19
### Added
* Declare repository and license in module metadata, published as org.opencontainers.image.* annotations on OCI.
### Fixed
* Update controller @telorun/assert to 0.7.31.## 0.9.5 - 2026-07-18
### Fixed
* Update controller @telorun/assert to 0.7.30.## 0.9.4 - 2026-07-18
### Fixed
* Update controller @telorun/assert to 0.7.29.## 0.9.3 - 2026-07-17
### Fixed
* Update controller @telorun/assert to 0.7.28.## 0.9.2 - 2026-07-14
### Fixed
* Update controller @telorun/assert to 0.7.27.## 0.9.1 - 2026-07-14
### Fixed
* Update controller @telorun/assert to 0.7.26.## 0.9.0 - 2026-07-12
### Added
* Describe exported resource kinds via metadata.description for semantic discovery.
### Fixed
* Update controller @telorun/assert to 0.7.25.## 0.8.15 - 2026-07-10
### Fixed
* Update controller @telorun/assert to 0.7.24.## 0.8.14 - 2026-07-06
### Fixed
* Update controller @telorun/assert to 0.7.23.## 0.8.13 - 2026-07-05
### Fixed
* Update controller @telorun/assert to 0.7.22.## 0.8.12 - 2026-06-28
### Fixed
* Update controller @telorun/assert to 0.7.21.## 0.8.11 - 2026-06-24
### Fixed
* Update controller @telorun/assert to 0.7.20.## 0.8.10 - 2026-06-23
### Fixed
* Update controller @telorun/assert to 0.7.19.## 0.8.9 - 2026-06-21
### Fixed
* Update controller @telorun/assert to 0.7.18.## 0.8.8 - 2026-06-20
### Fixed
* Update controller @telorun/assert to 0.7.17.## 0.8.7 - 2026-06-20
### Fixed
* Update controller @telorun/assert to 0.7.16.## 0.8.6 - 2026-06-20
### Fixed
* Update controller @telorun/assert to 0.7.15.## 0.8.5 - 2026-06-15
### Fixed
* Update controller @telorun/assert to 0.7.14.## 0.8.4 - 2026-06-14
### Fixed
* Update controller @telorun/assert to 0.7.13.## 0.8.3 - 2026-06-13
### Fixed
* Update controller @telorun/assert to 0.7.12.## 0.8.2 - 2026-06-11
### Fixed
* Update controller @telorun/assert to 0.7.11.## 0.8.1 - 2026-06-10
### Fixed
* Update controller @telorun/assert to 0.7.10.## 0.8.0 - 2026-06-07
### Added
* Schema `examples:` on its kinds so the MCP `get_module_manifest` tool gives authors a copyable template per kind.
### Fixed
* Update controller @telorun/assert to 0.7.9.## 0.7.8 - 2026-06-07
### Fixed
* Update controller @telorun/assert to 0.7.8.## 0.7.7 - 2026-06-06
### Fixed
* Update controller @telorun/assert to 0.7.7.## 0.7.6 - 2026-06-06
### Fixed
* Update controller @telorun/assert to 0.7.6.## 0.7.5 - 2026-06-06
### Fixed
* Update controller @telorun/assert to 0.7.5.## 0.7.4 - 2026-06-04
### Fixed
* Update controller @telorun/assert to 0.7.4.## 0.7.3 - 2026-06-03
### Fixed
* Update controller @telorun/assert to 0.7.3.## 0.7.2
