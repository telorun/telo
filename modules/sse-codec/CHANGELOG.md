# Changelog

## 0.20.0 - 2026-12-31
### Fixed
* A client that leaves mid-stream no longer writes an error record for the stream it abandoned.
* Field descriptions holding a comma are no longer cut off at it, so editor hover and completion show the whole sentence.

## 0.19.0 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.18.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.17.0 - 2026-12-13
### Added
* The module marks its `codec` import `reexport: true`, so a shape the contract names is re-exported under the module's alias once it declares one.

## 0.16.0 - 2026-12-07
### Added
* Docs and README examples declare each port's protocol (protocol: http), and the testing guidance supplies port 0 and reads status.ports.

## 0.15.0 - 2026-11-06
### Added
* Sse.Encoder declares its input as a stream of Sse.Frame, so telo check refuses a stream whose producer declares an element of another shape. A stream that declares no element is judged only at run time, where a value that is not a frame ends the stream in the error frame.
* Sse.Encoder takes frames: each record is an Sse.Frame, the exported closed shape { data, event?, id?, retry? }, written as id, event, retry and data lines in that order, with no event line when event is omitted. Breaking: the { type, id, ...rest } record and bare strings are refused with ERR_INVALID_INPUT and end the stream in the error frame, which is unchanged; make records into frames with Stream.Map declaring elementType: !ref Sse.Frame. sseFrame(frame, owner) on @telorun/sse-codec takes a frame likewise.

## 0.14.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.14.0 - 2026-10-10
### Added
* The `@telorun/sse-codec` code entry exports `readSseRecords(input, owner, bounds?)`, the frame reader `SseCodec.Decoder` runs, so another module's controller parses an event stream by the decoder's rules: one `{ event, data, id?, retry? }` record per dispatched frame, yielded as it completes, with the input returned when the consumer stops early. The 1 MiB bound on an unterminated line always applies; the new optional `bounds.maxFrameBytes` also bounds the payload one frame accumulates across its `data:` lines. Both refusals are `ERR_INVALID_INPUT` naming `owner`. `SseCodec.Decoder` is unchanged: it passes no frame bound.

## 0.13.0 - 2026-10-08
### Added
* The frame and comment writers are importable by a dependent module's controller as @telorun/sse-codec (sseFrame, sseComment), so a transport writing its own event stream formats frames exactly as the encoder does.

## 0.12.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.11.1 - 2026-09-17
### Fixed
* A CEL value JSON has no form for is written in its plain encoding where it leaves for a reader outside Telo - an SSE data payload, an NDJSON line, an MCP tool call's arguments and a structured tool result fed back to a model - a timestamp as RFC 3339 text in UTC, a duration as seconds such as 5400s, bytes as base64url, a uint as its digits, where a duration used to be written as an empty object.

## 0.11.0 - 2026-08-29
### Added
* `Sse.Decoder` — byte chunks in, one record per frame out, emitted as each frame arrives rather than collected at the end. `data` is handed over as text and never parsed: the format says nothing about what a payload is, and a stream of JSON frames routinely ends with a sentinel that is not JSON. Comments and keep-alives are skipped, multi-line payloads are joined, an id persists across frames as the format specifies, and a trailing frame that never got its blank line is dispatched rather than discarded — a one-shot HTTP response has no second delivery.
### Fixed
* An error frame carries the failing error's `code` when it has one. A stream now fails by rejecting, so this frame is the whole of what a client gets, and a bare message is not something it can branch on.

## 0.10.3 - 2026-08-16
### Fixed
* Controllers ship as one bundle per module, selected by PURL fragment, and a module-owned library is resolved at load through the import graph instead of being copied into each dependent's bundle. A shared source file compiled into two bundles was two module scopes, so state a module kept beside its instances silently became two of them.

## 0.10.1 - 2026-08-11
### Fixed
* Sse.Encoder logs an upstream failure that happens mid-stream. The terminal 'event: error' frame tells the client, but the stream has already been handed to the transport — the failure never reaches the caller and the response still completes 200, so nothing was reported server-side.## 0.10.0 - 2026-08-09
### Added
* metadata.name is now SseCodec, so the module contributes its kinds under the `SseCodec.<Kind>` canonical prefix instead of `sse-codec.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.9.0 - 2026-08-01
### Added
* The controller now ships inside the module artifact as a bundle (pkg:telo/local/js) instead of being fetched from npm at load. Importing this module needs no npm registry at run time, and its version is a single number again: metadata.version. The kernel builds the controller from source while the module is a working copy, so a checkout needs no build step.## 0.8.0 - 2026-07-27
### Added
* Drop `metadata.namespace`. A module's location is the ref it is published under, never anything it declares about itself, and nothing reads the field any more.## 0.7.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history. The README is corrected alongside: reference and CEL syntax the analyzer no longer accepts, unpinned version tags, and examples that named fields or kinds that do not exist.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.7.0 - 2026-07-19
### Added
* Declare repository and license in module metadata, published as org.opencontainers.image.* annotations on OCI.
### Fixed
* Update controller @telorun/sse-codec to 0.5.1.## 0.6.0 - 2026-07-12
### Added
* Describe exported resource kinds via metadata.description for semantic discovery.## 0.5.0 - 2026-07-06
### Added
* Update controller @telorun/sse-codec to 0.5.0.## 0.4.1
