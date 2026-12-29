# Changelog

## 0.8.1 - 2026-12-29
### Fixed
* The published JavaScript holds no comment and is ASCII, so Node keeps it in memory at one byte per character; type declarations keep their documentation.

## 0.8.0 - 2026-12-21
### Added
* The module graph protocol is generation 3, naming kind roles, and gains inline-declaration, branch, write-site and kind-schema members; telo/knownValues takes a path string.

  - Breaking: `TELO_EDITOR_PROTOCOL` is 3: `capability` is `role`, and a port's `capabilities` is `roles`.

  - Breaking: telo/knownValues takes path as a concrete path string (routes[0].inputs.action, tokens["font.body"]) instead of a key array.

  - Hosts can fetch a kind's inherited, self-contained schema by digest with telo/kindSchema; moduleGraph.kinds[] gains schemaDigest and an inherited `role`.

  - GraphPort carries addMembers, addAlternatives and a slot's members: { path, value } entries a host writes before a new reference.

  - A view model's ports, dispatch sites and dispatch alternatives may carry acceptsInline; an inline node's owner and ownerSite name the site it is docked at.

  - A module graph row carries optional branches: the step arrays its grammar variant declares, each with its path and whether it is empty.

  - A module graph row array and a row's branch list carry addEntries, each { path, members, variant?, variantLabel?, unfilled }; addEntry is read only from an engine stating none.

  - A module graph rowArrays entry may carry names (resource or kind) and its kind may be repeat; a node may carry display ({ kind, name }, what a root stands for).

  - telo/kindSchema answers carry an optional newDeclaration, the members a new declaration starts with; the digest covers the schema and it together.

  - A moduleGraph.kinds entry may carry builtin: true for a declarable built-in kind; a kind is looked up by id, never by name alone.

## 0.7.0 - 2026-12-20
### Added
* The module graph protocol gains inline-declaration, branch, write-site and kind-schema members, and telo/knownValues takes a path string.

  - Breaking: telo/knownValues takes path as a concrete path string (routes[0].inputs.action, tokens["font.body"]) instead of a key array.
  - Hosts can fetch a kind's inherited, self-contained schema by digest with telo/kindSchema; moduleGraph.kinds[] gains schemaDigest and an inherited capability.
  - GraphPort carries addMembers, addAlternatives and a slot's members: { path, value } entries a host writes before a new reference.
  - A view model's ports, dispatch sites and dispatch alternatives may carry acceptsInline; an inline node's owner and ownerSite name the site it is docked at.
  - A module graph row carries optional branches: the step arrays its grammar variant declares, each with its path and whether it is empty.
  - A module graph row array and a row's branch list carry addEntries, each { path, members, variant?, variantLabel?, unfilled }; addEntry is read only from an engine stating none.
  - A module graph rowArrays entry may carry names (resource or kind) and its kind may be repeat; a node may carry display ({ kind, name }, what a root stands for).
  - telo/kindSchema answers carry an optional newDeclaration, the members a new declaration starts with; the digest covers the schema and it together.
  - A moduleGraph.kinds entry may carry builtin: true for a declarable built-in kind; a kind is looked up by id, never by name alone.
### Fixed
* Reference slots under dotted keys are writable, and a failed view model is reported.
  - A key holding `.`, `[`, `]` or `"` is one quoted key in concrete paths (`tokens["font.body"]`), so a reference slot under it is a module-graph port with a write site instead of withheld.
  - `telo/viewModel` fails with `RequestFailed` and the reason while an owner's last load or analysis failed, and `telo/viewModelChanged` announces that failure.

## 0.6.0 - 2026-12-13
### Added
* telo/knownValues request: the values the analyzer lists for a form field

## 0.5.0 - 2026-12-07
### Added
* The view model gains applicationContract: the owner Application's variables, secrets and ports (each port with its protocol, transport and exposure), null for a Library.

## 0.4.0 - 2026-11-29
### Added
* A diagnostic's `fix.tag` may be `path`, and a tagged fix of a value already behind a tag replaces that tag.

## 0.3.2 - 2026-11-15
### Fixed
* The handshake section of the README states the engine identity as the tree's recorded version, `X+unreleased` in every build but the published package.

## 0.3.1

### Patch Changes

- e457b1a: The protocol README states that an engine built as a release candidate reports `X.Y.Z-rc.N` and that hosts read its precedence as `X.Y.Z`.
- e457b1a: A published package's README and markdown links to files in the repository are rewritten to the git tag of the release run that publishes it (`v<version>`, or `packages-<x.y>-<n>`) when it is packed, instead of pointing at whichever ref a reader's browser happens to resolve them against. Source files are left as written.

## 0.3.1-rc.0

### Patch Changes

- e457b1a: The protocol README states that an engine built as a release candidate reports `X.Y.Z-rc.N` and that hosts read its precedence as `X.Y.Z`.
- e457b1a: A published package's README and markdown links to files in the repository are rewritten to the git tag of the release run that publishes it (`v<version>`, or `packages-<x.y>-<n>`) when it is packed, instead of pointing at whichever ref a reader's browser happens to resolve them against. Source files are left as written.

## 0.3.0

### Minor Changes

- 769b40d: The editor reads configurations and the new `!ref` and `!for-each` forms. A diagnostic that holds in some configurations of an application and not all carries `data.configurations` — the assignments it holds in, each `{ "<dimension path>": value }` — in the language server's `Diagnostic.data` (the published `TeloDiagnosticData` gains the optional field; the protocol generation is unchanged) and in `telo check -o json`, beside the labelled message. `telo/viewModel` takes an optional `configuration` and the view model gains `configurations` (`{ dimensions: [{ key, values, default }], selected }`, present when the module writes a choice): the module graph is drawn in the picked configuration, every dimension — a library's `resources.<input>` presence included — starting at its `default:` (a presence dimension at `absent`) and otherwise the first value of its domain. A declaration-position `!if` / `!switch` is one box identified by its name, carrying `choice` (`{ path, tag, alternatives, selected }`, an `!if` with no `else:` also offering `absent`) — picking changes the box's kind, never its id — a choice in a field is listed in the box's `choices`, a template body's `!for-each` at a declaration position is one box with a `family` marker and a `!for-each` in a list is one `repeat` row identified by its source and its ordinal, and a step a repeat emitted is a row named by its `emitted` identity. An indexed `!ref` draws as an edge to its family's box. Rename edits a family's name at its declaration and at the head of every indexed reference, and renames an `as:` together with every index and CEL read naming it; go-to-definition takes a family reference's head to the family and a binding to its `as:`; completion inside `!ref <family>[` offers the bindings of the loops around the reference that iterate the family's source, and after the dot the member that source keys its elements by (`[` now triggers completion). The editor protocol README documents the wire changes.
- 769b40d: A diagnostic that holds in some configurations of an application now carries `data.configurations` (and `telo check -o json` `configurations`) as partial assignments: one entry per block of the irredundant cover its message label is read off, each naming only the dimensions it narrows, so a finding in one flag's configurations no longer lists every assignment of the others. A dimension an entry leaves out holds every value; the finding holds in a configuration when some entry agrees with it on every key it names. The entries denote the same configurations as before, and the label is unchanged. The editor protocol generation is now 2 (`TELO_EDITOR_PROTOCOL`, `teloEditorProtocol`), because a host reading entries as complete assignments would misread them; a host speaks both generations, since a complete assignment reads correctly as a partial one, so every published engine is still offered. An application input's `requiredWhen` is evaluated the same way at the running configuration, and a reported dimension of a member carries its `member` (`telo module manifest --json`, `telo needs report`).

## 0.2.0

### Minor Changes

- b9e6234: The language-server engine serves the model structured editors read, computed from the analysis its diagnostics come from at the module's own telo version. An engine advertising `experimental.telo.viewModel` answers `telo/viewModel` with an owner module's view model — its module graph, each templated kind's body as a graph, how every kind spelling and reference constraint resolves, the invocation contracts, which of the owner's resources — and, separately, of each template body's entries — every output-constrained slot refuses and why (a slot addressed by its kind and its JSON Pointer in that kind's schema), every reference the owner writes, and the LSP version of each open document the analysis read, so a host can tell a model computed before its latest edit — or `null` for an owner it is not analysing; it sends `telo/viewModelChanged` with a revision after each analysis of an owner and when it drops one; and it answers `telo/celCompletion` with completion for a CEL value typed into a form field, addressed by resource and field path. The protocol stays at generation 1: the additions are negotiated by the capability, and the schema and README document every field.

## 0.1.1

### Patch Changes

- 587220a: `@telorun/editor-protocol` is released under the MIT License from this version: it declares `"license": "MIT"` and ships the MIT text. Versions already published keep the license they shipped with.

## 0.1.0

### Minor Changes

- eadb75a: Added: `@telorun/editor-protocol`, the contract between an editor host and a telo language-server engine. It exports protocol generation `1`, the `experimental.telo.protocol` capability, the host-served requests `telo/read`, `telo/exists`, `telo/listDirectory` (entries `{ name, kind }`, `kind` one of `file` / `directory` / `symlink` / `other`, read without following links), `telo/hub/searchRefs` and `telo/hub/listVersions` (a module directory reads as its `TELO_MODULE_FILENAME`, `telo.yaml`; `include:` globs are expanded by the engine over `telo/listDirectory`), the `telo/requirements` notification (an owner module, its member documents and every `requires: telo:` range in its closure as a normalized interval), the `Diagnostic.data` shape carrying a quick fix, and the `telo.upgradeImport` / `telo.upgradeAllImports` / `telo.refreshImportUpgrades` commands — as TypeScript types and as `editor-protocol-schema.json` for hosts in other languages. The README is the protocol spec: it fixes one canonical `file:` URI form that identity is compared in (an empty authority for a local file, a UNC share's lowercased host, `file:////host/…` folded to `file://host/…`), the handshake's engine identity (`X` for a release, `X+unreleased` for a build made while that release is pending) and its verification, and the rule that a receiver ignores members and enum values it does not know — the published schema accordingly closes no object.
