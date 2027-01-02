# Changelog

## 0.24.2 - 2027-01-02
### Fixed
* The documentation says a forwarded `Ai.AgentStream` carries subagent work and provider state, and points to how to drop them before a browser.

## 0.24.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.24.0 - 2026-12-23
### Added
* Code driving a journal through `@telorun/record-stream` can act on a key only as it last read it, and recover from a lost store reply.
  - `Journal.claimAt` and `Journal.removeAt` take over or remove a key only while it is at the `version` a read answered.
  - `Journal.read` answers `silentMs`, how long the key's writer has been silent or the key ended.
  - `JournalWriter.resync` regains a key after a write whose outcome is unknown.

## 0.23.0 - 2026-12-21
### Added
* `RecordStream.OnComplete` takes an operation as its handler.

  - Breaking: `OnComplete` `handler` takes a `Telo.Operation` and refuses a task; point it at an operation.

  - Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

## 0.22.0 - 2026-12-20
### Added
* Requires the telo release whose kernel-clock waits keep an application running; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME instead of ending mid-wait.
### Fixed
* Waits, timeouts and retries run on the application clock (ctx.clock), so a host stepping its time drives them, and housekeeping timers never keep a finished app alive.

## 0.21.4 - 2026-12-13
### Fixed
* The cancellation sources a controller makes for its own work (a run of tool calls or content resolutions, a draft session, a journal reader or sink, the turn runner's shutdown) run on the kernel's clock, `ctx.clock`, the clock `ctx.now()` reads, instead of the host's real time.

## 0.21.3 - 2026-11-29
### Fixed
* Reads the current instant from the kernel clock, so its expiries, leeways, wake times and stored timestamps follow TELO_HOST_CLOCK_START like the rest of the application.

## 0.21.1 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.21.0 - 2026-11-06
### Added
* RecordStream.JournalCancel asks a key's writer to stop from any replica through the store alone (requested, ended, unknown or removed); JournalSink sees the request, fails the key with ERR_JOURNAL_CANCELLED and raises it, and readers see that code.

## 0.20.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.20.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.19.2 - 2026-10-05
### Fixed
* A CEL duration and uint are read through the value domain's own predicates (isCelDuration, isCelUint) rather than by class, so a value built by any copy of the engine is recognised: identity is a string type key under Symbol.for("telo.cel.value"), not a constructor.
* A duration-valued field is read again: a duration is identified by a type key and carries no methods, so these controllers read one through durationNanos and build one with celDurationFromNanos instead of naming a class the CEL value domain no longer has — which failed at resource creation with 'isCelDuration is not defined', a missing 'Duration' export, or 'value.getMilliseconds is not a function'.

## 0.19.1 - 2026-10-04
### Fixed
* A CEL duration and uint are read through the value domain's own predicates (isCelDuration, isCelUint) rather than by class, so a value built by any copy of the engine is recognised: identity is a string type key under Symbol.for("telo.cel.value"), not a constructor.
* A duration-valued field is read again: a duration is identified by a type key and carries no methods, so these controllers read one through durationNanos and build one with celDurationFromNanos instead of naming a class the CEL value domain no longer has — which failed at resource creation with 'isCelDuration is not defined', a missing 'Duration' export, or 'value.getMilliseconds is not a function'.

## 0.19.0 - 2026-09-29
### Added
* RecordStream.JournalClaim reports `error`: the recorded error of the failed key it took over or returned as its own writer's sink ended it, at the version it acted on (ERR_JOURNAL_WRITER_LOST for an open key whose writer went stale, failed first), and null when it created the key or found it open or finished. The output gains a required field.

## 0.18.0 - 2026-09-27
### Added
* RecordStream.JournalRead reads a key's state (unknown, open, finished, failed or removed), recorded error, last record id and a page of entries in one snapshot that never waits; a stale writer's key reads as failed with ERR_JOURNAL_WRITER_LOST. RecordStream.JournalClaim claims a key for a named writer without draining anything (same-writer re-claims succeed unchanged; resume takes over a failed or abandoned key), and JournalSink's new writer input adopts such a key: exactly one drain adopts it, and a second sink under the same writer is refused with ERR_JOURNAL_KEY_BUSY before it pulls a record. Journal retention is now optional (omitted, ended keys are kept until removed) and the new markerRetention sets how long a removal marker is kept, defaulting to retention; at least one is required (RECORD_STREAM_RETENTION_MISSING) and neither may be negative (RECORD_STREAM_MARKER_RETENTION_NEGATIVE). Breaking for JournalStore implementations: a store must now return lastId, the id of the key's last record (0 for an empty log and after truncation), in every header from read and scan.

## 0.17.0 - 2026-09-26
### Added
* RecordStream.EndHandler forwards a stream and runs its handler exactly once on every ending — completed, failed, cancelled by its invocation, or stopped by its consumer. The handler is called with an inputs map the author writes, evaluated once per ending over three bindings: records (every item observed), context (the caller's context input, which defaults to {}) and outcome, a RecordStream.StreamOutcome. telo check compares the map against the handler's inputType, so a missing or refused key and a misspelled or unguarded outcome field are static errors. The handler runs without the stream's cancellation, and its failure, or a map that fails to evaluate, ends the stream with the original ending as its cause. RecordStream.StreamOutcome is exported as a Telo.JsonSchema { state, error } with a nullable error. RecordStream.JournalSink takes resume: true to continue a failed key, or one whose writer stopped heartbeating, keeping its records and continuing their ids.
### Deprecated
* RecordStream.OnComplete is deprecated in favour of RecordStream.EndHandler, which runs its handler on every ending of the stream rather than only on completion. It keeps working unchanged and reports DEPRECATED_KIND where it is declared.

## 0.16.0 - 2026-09-25
### Added
* The replay journal now runs over a pluggable store. RecordStream.Journal requires a store: (a new RecordStream.JournalStore abstract whose eight primitives include wait(key, version, timeoutMs, cancellation) with a required cancellation token; RecordStream.MemoryJournalStore serves one process) and a retention:, and takes an optional writerTimeout: (30s when omitted) — a journal declared without store: or retention: no longer loads. New RecordStream.JournalRemoval removes a key, and RecordStream.JournalExpiry applies retention from a schedule. JournalSink claims its key and heartbeats while draining, and re-raises its input's own error unchanged, outside its throws:. JournalSource declares only ERR_JOURNAL_KEY_REMOVED (a key removed at open); its stream distinguishes live, finished, failed (re-raising the recorded error with its code), removed and abandoned keys, and ends when its consumer stops or its invocation is cancelled (ERR_INVOKE_CANCELLED). New codes: ERR_JOURNAL_KEY_BUSY, ERR_JOURNAL_KEY_REMOVED, ERR_JOURNAL_WRITER_LOST. Records replay with their CEL types (int64, bytes). The store contract and journal protocol ship as the @telorun/record-stream module library.

## 0.15.2 - 2026-08-16
### Fixed
* Controllers ship as one bundle per module, selected by PURL fragment, and a module-owned library is resolved at load through the import graph instead of being copied into each dependent's bundle. A shared source file compiled into two bundles was two module scopes, so state a module kept beside its instances silently became two of them.

## 0.15.0 - 2026-08-09
### Added
* metadata.name is now RecordStream, so the module contributes its kinds under the `RecordStream.<Kind>` canonical prefix instead of `record-stream.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.14.0 - 2026-08-08
### Added
* Every `x-telo-ref` slot now declares what this module does with the target: `use: dependency` (held and read), `call` (control transfers during the invocation and returns), `detached`, `trigger.inbound`, `trigger.consumer`, or `schema` for a slot that only names a shape. Slots that accepted `Telo.Invocable | Telo.Runnable` through an `anyOf` now say `Telo.Executable`, the new built-in parent of both. Wiring manifests are unchanged — this is schema metadata, and it is what lets `telo check` answer whether control reaches a referenced resource, and when.## 0.13.0 - 2026-08-01
### Added
* The controller now ships inside the module artifact as a bundle (pkg:telo/local/js) instead of being fetched from npm at load. Importing this module needs no npm registry at run time, and its version is a single number again: metadata.version. The kernel builds the controller from source while the module is a working copy, so a checkout needs no build step.## 0.12.0 - 2026-07-31
### Added
* Data shapes are declared with the kernel built-in `Telo.JsonSchema` instead of `Type.JsonSchema`, so the module no longer imports `std/type` to describe its own contracts. Identical behaviour; `Type.JsonSchema` still resolves for anyone who prefers it, though the `type` module is now deprecated.## 0.11.0 - 2026-07-27
### Added
* Reference slots name their target as an alias-qualified kind (`<Alias>.<Kind>`, `Self.<Kind>`, `Telo.<Kind>`) instead of the `<namespace>/<module>#<Kind>` identity string, so a constraint resolves through this module's own `imports:` map and stays pinned to the version it imports. `metadata.namespace` is dropped — a module's location is the ref it is published under, never anything it declares about itself.
### Fixed
* Update controller @telorun/record-stream to 0.8.1.## 0.10.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history. The README is corrected alongside: reference and CEL syntax the analyzer no longer accepts, unpinned version tags, and examples that named fields or kinds that do not exist.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.10.0 - 2026-07-27
### Added
* Update controller @telorun/record-stream to 0.8.0.## 0.9.0 - 2026-07-19
### Added
* Declare repository and license in module metadata, published as org.opencontainers.image.* annotations on OCI.## 0.8.0 - 2026-07-12
### Added
* Describe exported resource kinds via metadata.description for semantic discovery.## 0.7.0 - 2026-07-06
### Added
* Update controller @telorun/record-stream to 0.7.0.## 0.6.0 - 2026-07-05
### Added
* Update controller @telorun/record-stream to 0.6.0.## 0.5.1
