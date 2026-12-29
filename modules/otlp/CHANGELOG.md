# Changelog

## 0.11.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.11.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.10.0 - 2026-12-20
### Added
* Requires the telo release that provides the kernel clock its timers run on; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.
### Fixed
* Waits, timeouts and retries run on the application clock (ctx.clock), so a host stepping its time drives them, and housekeeping timers never keep a finished app alive.

## 0.9.0 - 2026-12-07
### Added
* Otlp.MetricSink exports the application's metrics over OTLP/HTTP, as protobuf or JSON, optionally gzipped: batched, retried with backoff and Retry-After, dropping the oldest batch when its buffer is full and counting every drop in telo.sink.dropped.

## 0.8.0 - 2026-11-06
### Added
* A record's error exports the Telo trace as exception.stacktrace, and a host JavaScript stack, present only for an uncoded failure, as telo.exception.host_stacktrace.
* `Otlp.Sink` and `Otlp.TraceSink` `timeout` and `flush_interval` are `Telo.Duration` slots: `5s`, `1h30m`, `2d` and `1w` are read, a malformed literal is refused by `telo check`, an integer is milliseconds, and a computed value must be a duration (`!cel "duration('5s')"`). Breaking for a value computed as a string. Text with a space before the unit (`5 m`) or around the value is now refused. Requires telo >=0.129.0.

## 0.7.2 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.7.1 - 2026-10-23
### Fixed
* OTLP Sink and TraceSink accept a computed (`!cel`) integer `buffer` and bound the buffer as the same literal does; before, the sink was refused at start with a JavaScript type error. A value no number holds exactly is refused, naming the sink.

## 0.7.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.6.0 - 2026-09-28
### Added
* OTLP.TraceSink exports the runtime's finished trace spans to an OpenTelemetry collector's traces endpoint as OTLP/JSON, with OTLP.Sink's configuration (endpoint, headers, resourceAttributes, timeout, buffer, on_full, flush_interval). List it in the root Application's tracing.sinks, as a sink or as { sink, when } to attach it only under a startup condition. Both sinks now expose the sink contract on their instance and attach nothing themselves: the kernel attaches exactly the sinks logging.sinks / tracing.sinks name, so an OTLP.Sink declared but not listed receives no record. The module now requires telo >=0.104.0, the release that carries trace export and kernel-side sink attachment.

## 0.5.0 - 2026-08-23
### Added
* Controllers return their effects from `init()` / `run()` instead of implementing `teardown()`: each allocation is written beside the inverse that undoes it, and the runtime unwinds them last-in-first-out. A failure part-way through startup now recovers what it already allocated — a bound port releases the kernel hold and unregisters the routes, a connection that fails its health check destroys its pool — and the retry starts from a freshly constructed resource. Declares `requires: telo: '>=0.82.0'`, since an older runtime discards what a controller returns and would allocate nothing.

## 0.4.2 - 2026-08-16
### Fixed
* Controllers ship as one bundle per module, selected by PURL fragment, and a module-owned library is resolved at load through the import graph instead of being copied into each dependent's bundle. A shared source file compiled into two bundles was two module scopes, so state a module kept beside its instances silently became two of them.

## 0.4.0 - 2026-08-09
### Added
* metadata.name is now OTLP, so the module contributes its kinds under the `OTLP.<Kind>` canonical prefix instead of `otlp.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.3.0 - 2026-08-01
### Added
* The controller now ships inside the module artifact as a bundle (pkg:telo/local/js) instead of being fetched from npm at load. Importing this module needs no npm registry at run time, and its version is a single number again: metadata.version. The kernel builds the controller from source while the module is a working copy, so a checkout needs no build step.## 0.2.0 - 2026-07-27
### Added
* Drop `metadata.namespace`. A module's location is the ref it is published under, never anything it declares about itself, and nothing reads the field any more.## 0.1.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.1.0
