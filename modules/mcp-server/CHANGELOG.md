# Changelog

## 0.32.0 - 2026-12-31
### Added
* Each MCP request is recorded once, with its method, tool and outcome, on `mcp.server.operation` over stdio and on the HTTP request's record over `Mcp.HttpEndpoint`.
### Fixed
* `Mcp.StdioServer` answers the requests it has read when its client closes stdin, for up to one second, before the application exits.
  - A tool that takes longer needs stdin kept open; its request is recorded at `info` with `telo.cancellation.reason: client-disconnect`.
  - A client that stops reading stdout ends the server cleanly instead of crashing it.
  - A request still being opened as the server stops is recorded as cancelled and never served.

## 0.31.0 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.29.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.27.0 - 2026-12-07
### Added
* Requires the telo release in which a port declares its application `protocol`, `transport` and `exposure` and may be supplied `0`, since the HTTP server it imports needs it.

## 0.26.0 - 2026-11-29
### Added
* Requires the telo release that resolves the viewer's time zone, which the HTTP server it builds on now needs.

## 0.25.0 - 2026-11-27
### Added
* Requires the telo release that checks an HTTP route's request and response schemas before the app runs, as the http-server module it is built with does: an older telo no longer selects this version.

## 0.23.0 - 2026-11-22
### Security
* Updated @modelcontextprotocol/sdk to 1.32 or later, which fixes OAuth credentials being sent to the wrong server (GHSA-6qxp-vccf-f47h), the unbounded request size (GHSA-f897-62hf-6gxq) and the transitive hono and proxy-addr advisories (GHSA-jqcg-44mw-7w3h).

## 0.22.2 - 2026-11-11
### Fixed
* The restriction's lower bound named telo 0.130.0, which was never published; it now names 0.131.0, the first published release at or above it.

## 0.22.1 - 2026-11-09
### Fixed
* The restriction's lower bound named telo 0.130.0, which was never published; it now names 0.131.0, the first published release at or above it.

## 0.22.0 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.21.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.21.0 - 2026-11-06
### Added
* A tool, resource or prompt handler is dispatched exactly the map its `inputs:` evaluates to: nothing is spread into it and no copy of it is nested as an `inputs` member, so a closed `inputType` no longer refuses the extra member and an author's own `inputs` member is no longer overwritten.
* Mcp.HttpEndpoint refuses to be served behind authentication that denies anonymous callers unless the mount declares protectedResource: and one of its verifiers declares an issuer (MCP_PROTECTED_RESOURCE_MISSING at check, ERR_MCP_PROTECTED_RESOURCE_MISSING when mounted), so an MCP client can discover the authorization server.
* The HTTP endpoint's SessionCloseFailed event carries the failure's error value (type, message, Telo stack and frames, hostStack only for an uncoded failure) instead of a raw JavaScript stack. Requires telo >=0.130.0.

## 0.20.2 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.20.1 - 2026-11-01
### Fixed
* The documentation no longer recommends the deprecated JavaScript script kind; its examples use the step grammar with CEL instead.

## 0.20.0 - 2026-10-25
### Added
* The `catches:` contexts of `Mcp.Tools`, `Mcp.Resources` and `Mcp.Prompts` mark `error.code` and `error.data` with `x-telo-caught-member`, so inside an entry `error.data` is typed from the `data` of the codes the entry matches.

## 0.19.0 - 2026-10-11
### Added
* Resources and prompts are served. A server listing Mcp.Resources bundles answers resources/list, resources/templates/list and resources/read (fixed URIs first, then URI templates in declared order, whose variables reach the entry as request.params; an unknown URI is JSON-RPC -32002). A server listing Mcp.Prompts bundles answers prompts/list and prompts/get (an unknown name or a missing required argument is -32602 before the handler runs). A bytes value at a resource's blob, or at an image, audio or embedded-resource block of a prompt message, is sent as standard base64. Each capability is advertised only when a bundle of that kind is listed, and ERR_MCP_V2_NOT_IMPLEMENTED is gone. A resource entry must declare exactly one of uri and uriTemplate, a template must close every brace and name a variable in it, and a tool name, resource URI or prompt name may not be empty. A tool name, resource URI or prompt name declared twice, in one bundle or across the bundles of one server, is now reported by telo check (RESOURCE_RULE_VIOLATED with rule MCP_TOOL_DUPLICATE, MCP_RESOURCE_DUPLICATE or MCP_PROMPT_DUPLICATE) and refused at boot; an HTTP endpoint used to refuse a duplicate tool only on its first request.

## 0.18.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.17.2 - 2026-10-05
### Fixed
* The documented plain form of a timestamp in a rendered result matches what is written: RFC 3339 in UTC with the fraction absent when the instant is whole and carrying no trailing zero otherwise.

## 0.17.1 - 2026-10-04
### Fixed
* The documented plain form of a timestamp in a rendered result matches what is written: RFC 3339 in UTC with the fraction absent when the instant is whole and carrying no trailing zero otherwise.

## 0.17.0 - 2026-09-28
### Added
* Mcp.HttpEndpoint dispatches each tool call on the context of the HTTP request that carried it, so the call nests under the request's span and a client disconnect cancels it. Breaking: mounted without a request scope it refuses every request with ERR_MCP_REQUEST_SCOPE_MISSING rather than rooting a separate trace.

## 0.16.1 - 2026-09-17
### Fixed
* A tool result, and the data of an error a catches entry renders, write a CEL value in its plain encoding - a timestamp as RFC 3339 text in UTC, a duration as seconds such as 5400s, bytes as base64url - where a duration in structuredContent or in error data used to reach the client as an empty object.

## 0.16.0 - 2026-08-23
### Added
* Controllers return their effects from `init()` / `run()` instead of implementing `teardown()`: each allocation is written beside the inverse that undoes it, and the runtime unwinds them last-in-first-out. A failure part-way through startup now recovers what it already allocated — a bound port releases the kernel hold and unregisters the routes, a connection that fails its health check destroys its pool — and the retry starts from a freshly constructed resource. Declares `requires: telo: '>=0.82.0'`, since an older runtime discards what a controller returns and would allocate nothing.

## 0.15.3 - 2026-08-20
### Fixed
* Switch off Fastify's own per-request log lines through the `logController` option and require fastify 5.12, removing the FSTDEP023 deprecation warning the top-level `disableRequestLogging` option now emits. A numeric `trustProxy` hop count is passed to Fastify as the predicate it means, since fastify 5.12 no longer honours the numeric form.

## 0.15.1 - 2026-08-16
### Fixed
* Controllers ship as one bundle per module, selected by PURL fragment, and a module-owned library is resolved at load through the import graph instead of being copied into each dependent's bundle. A shared source file compiled into two bundles was two module scopes, so state a module kept beside its instances silently became two of them.

## 0.15.0 - 2026-08-16
### Added
* serverInfo is a CEL slot, so an app can advertise its own module.version instead of restating the version in a second place nothing keeps in sync.

## 0.14.0 - 2026-08-09
### Added
* metadata.name is now McpServer, so the module contributes its kinds under the `McpServer.<Kind>` canonical prefix instead of `mcp-server.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.13.0 - 2026-08-08
### Added
* Every `x-telo-ref` slot now declares what this module does with the target: `use: dependency` (held and read), `call` (control transfers during the invocation and returns), `detached`, `trigger.inbound`, `trigger.consumer`, or `schema` for a slot that only names a shape. Slots that accepted `Telo.Invocable | Telo.Runnable` through an `anyOf` now say `Telo.Executable`, the new built-in parent of both. Wiring manifests are unchanged — this is schema metadata, and it is what lets `telo check` answer whether control reaches a referenced resource, and when.## 0.12.0 - 2026-08-01
### Added
* The controller now ships inside the module artifact as a bundle (pkg:telo/local/js) instead of being fetched from npm at load. Importing this module needs no npm registry at run time, and its version is a single number again: metadata.version. The kernel builds the controller from source while the module is a working copy, so a checkout needs no build step.## 0.11.0 - 2026-07-27
### Added
* Reference slots name their target as an alias-qualified kind (`<Alias>.<Kind>`, `Self.<Kind>`, `Telo.<Kind>`) instead of the `<namespace>/<module>#<Kind>` identity string, so a constraint resolves through this module's own `imports:` map and stays pinned to the version it imports. `metadata.namespace` is dropped — a module's location is the ref it is published under, never anything it declares about itself.## 0.10.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history. The README is corrected alongside: reference and CEL syntax the analyzer no longer accepts, unpinned version tags, and examples that named fields or kinds that do not exist.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.10.0 - 2026-07-27
### Added
* Update controller @telorun/mcp-server to 0.8.0.## 0.9.0 - 2026-07-19
### Added
* Declare repository and license in module metadata, published as org.opencontainers.image.* annotations on OCI.## 0.8.0 - 2026-07-12
### Added
* Describe exported resource kinds via metadata.description for semantic discovery.## 0.7.0 - 2026-06-07
### Added
* Update controller @telorun/mcp-server to 0.7.0.
* Module `description` so registry search and the MCP `search_modules` tool surface the module's purpose.## 0.6.1
