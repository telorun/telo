# Changelog

## 0.21.2 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.21.1 - 2026-12-26
### Fixed
* An MCP client whose session provider a template forwards into the slot reports that provider's name in its snapshot, so reloads under `telo run --watch` keep it.

## 0.21.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.20.0 - 2026-12-20
### Added
* Requires the telo release whose kernel-clock waits keep an application running; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME instead of ending mid-wait.
### Fixed
* Retries and waits run on the application clock, and !cel retry integers no longer crash the backoff.
  - Waits, timeouts and retries run on the application clock (ctx.clock), so a host stepping its time drives them, and housekeeping timers never keep a finished app alive.
  - A retry policy's `attempts` and `factor` written as `!cel` integers no longer crash the request's backoff.

## 0.19.0 - 2026-12-07
### Added
* Connection fields take compile-time CEL: `Mcp.HttpClient` `url`, `headers`, `clientInfo` and `protocolVersion`, and `Mcp.StdioClient` `command`, `args`, `env`, `clientInfo` and `shutdownGraceMs`. `Mcp.HttpClient` `url` is now a `Telo.Url` limited to http and https, so a malformed or non-http(s) `url` literal is a check error (`URL_INVALID`) instead of a failure at boot.

## 0.18.2 - 2026-11-22
### Security
* Updated @modelcontextprotocol/sdk to 1.32 or later, which fixes OAuth credentials being sent to the wrong server (GHSA-6qxp-vccf-f47h), the unbounded request size (GHSA-f897-62hf-6gxq) and the transitive hono and proxy-addr advisories (GHSA-jqcg-44mw-7w3h).

## 0.18.1 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.18.0 - 2026-11-06
### Added
* Mcp.HttpClient takes an optional retry policy that re-attempts a request which failed with no answer from the server or with a 502, 503 or 504; a retried tools/call may reach the server more than once, so enable it only for servers whose tools are safe to repeat.

## 0.17.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.17.0 - 2026-10-14
### Added
* Mcp.Client carries prompts/list and prompts/get: the method set is now tools/call, tools/list, prompts/list and prompts/get, and both Mcp.HttpClient and Mcp.StdioClient answer the two prompt methods with the server result payload, returned verbatim over both transports and unchecked against any result schema. Any other method is still refused by telo check at the call site.

## 0.16.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.15.2 - 2026-09-26
### Fixed
* Mcp.HttpClient, Mcp.StdioClient, Mcp.ToolsCall and Mcp.ToolsList honour the invocation's cancellation: a cancelled request is aborted, the server is sent notifications/cancelled for it, and the call rejects with ERR_INVOKE_CANCELLED instead of running on.

## 0.15.1 - 2026-09-17
### Fixed
* A CEL value JSON has no form for is written in its plain encoding where it leaves for a reader outside Telo - an SSE data payload, an NDJSON line, an MCP tool call's arguments and a structured tool result fed back to a model - a timestamp as RFC 3339 text in UTC, a duration as seconds such as 5400s, bytes as base64url, a uint as its digits, where a duration used to be written as an empty object.

## 0.15.0 - 2026-08-23
### Added
* Controllers return their effects from `init()` / `run()` instead of implementing `teardown()`: each allocation is written beside the inverse that undoes it, and the runtime unwinds them last-in-first-out. A failure part-way through startup now recovers what it already allocated — a bound port releases the kernel hold and unregisters the routes, a connection that fails its health check destroys its pool — and the retry starts from a freshly constructed resource. Declares `requires: telo: '>=0.82.0'`, since an older runtime discards what a controller returns and would allocate nothing.

## 0.14.2 - 2026-08-16
### Fixed
* Controllers ship as one bundle per module, selected by PURL fragment, and a module-owned library is resolved at load through the import graph instead of being copied into each dependent's bundle. A shared source file compiled into two bundles was two module scopes, so state a module kept beside its instances silently became two of them.

## 0.14.0 - 2026-08-11
### Added
* Mcp.StdioClient logs its connection at info and bridges the child server's stderr into records, mapping the server's own level so a line beginning ERROR: or [warn] becomes a record at that severity with the original spelling preserved. The code previously claimed to forward stderr to the log but emitted only an event, which reaches nothing when no debug consumer is attached, and every line landed at debug — so a server reporting its own failure was invisible at the default level. Teardown now reports the SIGKILL escalation after the shutdown grace period and a close failure, both of which happened silently because teardown has no caller to report to.## 0.13.0 - 2026-08-09
### Added
* metadata.name is now McpClient, so the module contributes its kinds under the `McpClient.<Kind>` canonical prefix instead of `mcp-client.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.12.0 - 2026-08-08
### Added
* Every `x-telo-ref` slot now declares what this module does with the target: `use: dependency` (held and read), `call` (control transfers during the invocation and returns), `detached`, `trigger.inbound`, `trigger.consumer`, or `schema` for a slot that only names a shape. Slots that accepted `Telo.Invocable | Telo.Runnable` through an `anyOf` now say `Telo.Executable`, the new built-in parent of both. Wiring manifests are unchanged — this is schema metadata, and it is what lets `telo check` answer whether control reaches a referenced resource, and when.## 0.11.0 - 2026-08-01
### Added
* The controller now ships inside the module artifact as a bundle (pkg:telo/local/js) instead of being fetched from npm at load. Importing this module needs no npm registry at run time, and its version is a single number again: metadata.version. The kernel builds the controller from source while the module is a working copy, so a checkout needs no build step.## 0.10.0 - 2026-07-31
### Added
* Data shapes are declared with the kernel built-in `Telo.JsonSchema` instead of `Type.JsonSchema`, so the module no longer imports `std/type` to describe its own contracts. Identical behaviour; `Type.JsonSchema` still resolves for anyone who prefers it, though the `type` module is now deprecated.## 0.9.0 - 2026-07-30
### Added
* Update controller @telorun/mcp-client to 0.6.0.## 0.8.0 - 2026-07-27
### Added
* Reference slots name their target as an alias-qualified kind (`<Alias>.<Kind>`, `Self.<Kind>`, `Telo.<Kind>`) instead of the `<namespace>/<module>#<Kind>` identity string, so a constraint resolves through this module's own `imports:` map and stays pinned to the version it imports. `metadata.namespace` is dropped — a module's location is the ref it is published under, never anything it declares about itself.## 0.7.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history. Kinds that carried no description at all now have one. The README is corrected alongside: reference and CEL syntax the analyzer no longer accepts, unpinned version tags, and examples that named fields or kinds that do not exist.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.7.0 - 2026-07-19
### Added
* Update controller @telorun/mcp-client to 0.5.0.## 0.6.0 - 2026-07-19
### Added
* Declare repository and license in module metadata, published as org.opencontainers.image.* annotations on OCI.## 0.5.0 - 2026-07-12
### Added
* Describe exported resource kinds via metadata.description for semantic discovery.## 0.4.1 - 2026-06-28
### Fixed
* Update controller @telorun/mcp-client to 0.4.1.## 0.4.0 - 2026-06-07
### Added
* Update controller @telorun/mcp-client to 0.4.0.## 0.3.1
