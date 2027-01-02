# Changelog

## 0.42.0 - 2027-01-02
### Added
* Breaking: this version needs the telo release it ships with; upgrade telo before upgrading the module.

## 0.40.0 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.37.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.36.0 - 2026-12-20
### Added
* Requires the telo release its imported modules now require; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

## 0.31.0 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.30.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.28.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.27.0 - 2026-10-25
### Fixed
* An MCP tool call answered with isError now raises ERR_MCP_TOOL_ERROR with the server's own text in its message (and the raw content in its data), so a model reading the error learns why the call failed instead of seeing only that it did.

## 0.24.0 - 2026-10-14
### Added
* AiMcp.PromptToolProvider offers every prompt an MCP server lists to an Ai.Agent as a tool. It reads every page of prompts/list, at most 100 pages, makes each prompt argument a string parameter (required ones listed, nothing else allowed), and a call renders the prompt with prompts/get and returns every message content block in order, normalised as AiMcp.ToolProvider normalises tool content. A malformed list or render, or a listing that has not ended after 100 pages, raises ERR_MCP_PROTOCOL, and a cancelled turn abandons the call with ERR_INVOKE_CANCELLED.

## 0.21.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.16.0 - 2026-09-26
### Fixed
* AiMcp.ToolProvider runs tools/call under the agent turn's context and abandons the call with ERR_INVOKE_CANCELLED when that turn is cancelled, instead of leaving the agent waiting on a tool nobody wants any more.

## 0.11.2 - 2026-08-16
### Fixed
* Controllers ship as one bundle per module, selected by PURL fragment, and a module-owned library is resolved at load through the import graph instead of being copied into each dependent's bundle. A shared source file compiled into two bundles was two module scopes, so state a module kept beside its instances silently became two of them.

## 0.11.0 - 2026-08-09
### Added
* metadata.name is now AiMcp, so the module contributes its kinds under the `AiMcp.<Kind>` canonical prefix instead of `ai-mcp.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.10.0 - 2026-08-08
### Added
* Every `x-telo-ref` slot now declares what this module does with the target: `use: dependency` (held and read), `call` (control transfers during the invocation and returns), `detached`, `trigger.inbound`, `trigger.consumer`, or `schema` for a slot that only names a shape. Slots that accepted `Telo.Invocable | Telo.Runnable` through an `anyOf` now say `Telo.Executable`, the new built-in parent of both. Wiring manifests are unchanged — this is schema metadata, and it is what lets `telo check` answer whether control reaches a referenced resource, and when.## 0.9.0 - 2026-08-01
### Added
* The controller now ships inside the module artifact as a bundle (pkg:telo/local/js) instead of being fetched from npm at load. Importing this module needs no npm registry at run time, and its version is a single number again: metadata.version. The kernel builds the controller from source while the module is a working copy, so a checkout needs no build step.## 0.8.0 - 2026-07-27
### Added
* Reference slots name their target as an alias-qualified kind (`<Alias>.<Kind>`, `Self.<Kind>`, `Telo.<Kind>`) instead of the `<namespace>/<module>#<Kind>` identity string, so a constraint resolves through this module's own `imports:` map and stays pinned to the version it imports. `metadata.namespace` is dropped — a module's location is the ref it is published under, never anything it declares about itself.## 0.7.1 - 2026-07-27
### Fixed
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history. The README is corrected alongside: reference and CEL syntax the analyzer no longer accepts, unpinned version tags, and examples that named fields or kinds that do not exist.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.7.0 - 2026-07-19
### Added
* Declare repository and license in module metadata, published as org.opencontainers.image.* annotations on OCI.
### Fixed
* Update controller @telorun/ai-mcp to 0.5.2.## 0.6.0 - 2026-07-12
### Added
* Describe exported resource kinds via metadata.description for semantic discovery.## 0.5.1 - 2026-07-02
### Fixed
* Update controller @telorun/ai-mcp to 0.5.1.## 0.5.0 - 2026-06-13
### Added
* Update controller @telorun/ai-mcp to 0.5.0.## 0.4.1 - 2026-06-05
### Fixed
* Update controller @telorun/ai-mcp to 0.4.1.## 0.4.0
