# Changelog

## 0.153.0 - 2027-01-02
### Added
* Breaking: a need is read as `needs.<name>`, not `resources.<name>`; the editor completes, hovers, colours and jumps to the definition of `needs`, and rename offers no need.
* `telo-workspace.yaml` takes `hubs` and `registerOnPublish`, and control plane addresses are held to the same rule as hub addresses.

  - Both `telo` ecosystem keys are checked (`WORKSPACE_INVALID_VALUE`) and offered by completion.
  - Breaking: `deploy.controlPlane` and a stage's refuse a host ending in a dot, `%2f` or `%5c` in the path and an empty path segment.
  - Breaking: the `normalizeControlPlane` export is gone; use `normalizeAddress` of `@telorun/service-address`.

## 0.152.0 - 2026-12-31
### Added
* Completion and hover in the `condition:`, `groupBy:` and `message:` of a kind's rule list the names the rule binds, and completion offers the keys of an `x-telo-resource-rules` entry.

## 0.151.0 - 2026-12-29
### Added
* Completion offers, and hover names the kind binding, every root a field reads through `x-telo-context-from-referrer: "*"`, in resources written inline too.
* Hovering a `retry` also lists the codes it never repeats, those the called kind marks `retryable: false`.
### Fixed
* The published JavaScript holds no comment and is ASCII, so Node keeps it in memory at one byte per character; type declarations keep their documentation.

## 0.150.0 - 2026-12-26
### Added
* Completion offers `!native-path` at host-path fields and completes the names of the module's `native:` entries.
* Go to definition, `!ref` completion and rename cover a `metadata.name` written on an inline declaration.
* Hovering a step's `retry:` or a retry policy tied to a slot lists the failures it repeats and the calls that are withheld.
### Fixed
* Go to definition follows the modules an application loads when it reaches two versions of a library.

## 0.149.0 - 2026-12-23
### Added
* Breaking: `ManifestCacheSource` (an ordered list), `manifestCacheUrl` and `moduleManifestCacheUrl` require the cache base as an argument; pass it in place of the removed `MANIFEST_CACHE_BASE_URL`.
### Fixed
* The published README describes all of Telo as MIT; the hosted platform's programs now live in telorun/platform.

## 0.148.0 - 2026-12-21
### Added
* The editor features read kind roles, answer inherited kind schemas, carry display on templated roots and colour a form field's CEL.

  - Breaking: view-model kinds, nodes and ports carry `role` / `roles` instead of `capability` / `capabilities`.

  - `extends:` on a kind declaration completes the declarable roles, and `capability:` completion and hover are gone.

  - KindSchemas answers each kind's inherited, self-contained schema with a content digest; view-model graph kinds carry their inherited `role`.

  - A templated kind's module graph root carries display (the definition's kind and name), and an operation or provider kind's root is its invoke: / provide: slot as one row.

  - `celFieldSemanticTokens` returns the semantic tokens of one tagged scalar's text, so a form field's CEL is coloured by the builder the source view uses.

  - A kind: completion on a declaration holding only kind and metadata also inserts the kind's required constants, lists and objects, and KindSchemas answers newDeclaration.
* The editor offers completion, hover and signature help for CEL macros, including the two-variable forms and mergePatch.

## 0.147.0 - 2026-12-20
### Added
* The editor features answer inherited kind schemas, carry display on templated roots and colour a form field's CEL.

  - KindSchemas answers each kind's inherited, self-contained schema with a content digest; view-model graph kinds carry their inherited capability.
  - A templated kind's module graph root carries display (the definition's kind and name), and an Invocable or Provider kind's root is its invoke: / provide: slot as one row.
  - `celFieldSemanticTokens` returns the semantic tokens of one tagged scalar's text, so a form field's CEL is coloured by the builder the source view uses.
  - A kind: completion on a declaration holding only kind and metadata also inserts the kind's required constants, lists and objects, and KindSchemas answers newDeclaration.
### Fixed
* buildViewModel tolerates documents without metadata, and completion works under dotted keys.
  - `buildViewModel` no longer throws for a module document without `metadata`, and carries a `metadata.name` written as a number as text.
  - Completion of a call's inputs works under a list whose property name holds a dot.
* Two imported libraries sharing a metadata.name are now judged apart, and a schema $ref reads the shape its writer means.
  - Each kind, instance and contract resolves in its own library, and messages still print the name.
  - A written $ref telo:<Name>/<Type> naming its own library, or one it imports, reads that module's shape when another loaded module shares the name.
  - A $ref in a template body entry is read where the body is written, so telo://Self/<Type> no longer names the consuming module.

## 0.146.0 - 2026-12-16
### Fixed
* The module graph drawn in a configuration shows the reference slots a named shape declares in some configurations only as that configuration holds them, and draws the callsCoReferrers fan-out there.

## 0.145.0 - 2026-12-13
### Added
* Completion and hover inside a kind's `x-telo-ref` mapping and each `x-telo-referrer-rules` entry: every key the analyzer reads (`passes`, `outputTo`, `resolveInputs`, `in`, …) is offered with its description.
* Completion and hover offer the analyzer's known values at a field, each with its description
* Go-to-definition and hover follow the kinds and shapes a library re-exports through an import marked `reexport: true`.

## 0.144.0 - 2026-12-07
### Added
* buildViewModel computes applicationContract from the analysis and requirements the outline uses, null for a Library.

## 0.143.0 - 2026-12-05
### Added
* telo-workspace.yaml can state the telo version its applications deploy on (telo:, an exact version with per-application overrides) and where they deploy (deploy:, a control plane, a project and per-stage differences). Both are validated with positioned messages, offered by editor completion, and resolved by helpers for deploy commands.

## 0.142.0 - 2026-11-29
### Added
* `!path` is offered, completed and highlighted at an accessor field, a delegated field is offered exactly the roots and functions its evaluator supplies, and the quick fix rewriting a chain behind `!cel` to `!path` replaces the written tag.

## 0.141.0 - 2026-11-27
### Fixed
* CEL completions tell a root name that names a type from the type the environment declares for it, not from its printed text, so a long type shown shortened in the editor no longer changes which completions are offered.

## 0.140.0 - 2026-11-24
### Fixed
* Regular expressions that could take polynomial or exponential time on crafted input now run in linear time with the same results.

## 0.139.0 - 2026-11-22
### Added
* CEL message construction (Name{field: value}) is read by the tag engines, the analyzer and the editor: a construction in a manifest is type-checked like any expression, and its field values are walked for reads. CEL_UNKNOWN_TYPE, CEL_TYPE_NOT_CONSTRUCTIBLE and CEL_MISSING_FIELD are reported through the templating layer.

## 0.138.0 - 2026-11-19
### Added
* Released under the MIT license instead of the Sustainable Use License: the published artifact declares MIT and carries the MIT license text. Earlier releases keep the license they were published under.
* The editor offers the library migrations of a module as one quick fix on a diagnostic one of them raised, the same edit set telo migrate writes, when none of it is unwritable.

## 0.137.0 - 2026-11-15
### Added
* CEL completion offers no binding or member the scope withholds (`x-telo-context-withheld`), and hovering one shows why it holds no value there.
* A newer prerelease's `restrictions:` no longer narrow a version `telo upgrade` or the editor's version selection considers; they are read only with `telo upgrade --include-prerelease`, so a restriction first published in a candidate takes effect when the final repeats it. `telo publish` measures a `requires: telo` floor equal to the surface of a release published only as candidates with the newest published `<surface>-rc.N` CLI, and its refusal for a floor nothing published reaches now says no candidate exists either.
* `@telorun/release` gains a Node-only `./node` entry and a `telo-release` bin: the whole `release` command tree (`add --unit`, `status`, `order`, `check`, `apply [--candidate[=<id>]]`, `verify [--write]`, `tag`, `adopt changesets`) over the `npm`, `cargo`, `docker` and `helm` ecosystems, each layer digested as a file set — the package manager's `pack` output (npm, pnpm, yarn classic and berry, bun; a packed `workspace:` / `catalog:` range is refused), `cargo package --list`, a Docker build context less its ignore file with the Dockerfile and ignore file always in it, and the chart `helm package` builds — plus a declared `payload:` (patterns or a `{ command }`), `metafile:` inline edges, and read-back from the npm registry, crates.io and an OCI chart registry. An ecosystem's settings are written at an anchor (`ecosystem: { docker: { ".": { context: ., name: web } } }`) or for every anchor under the new `release.ecosystems` block (`telo` and `helm` take `registry`, `docker` takes `registry`, `name` and `context`); a setting written flat on an entry, `release.registry` and `release.modules` are refused naming where each went, and an anchor that publishes with no registry is `NO_DESTINATION_KNOWN`. `order` emits one row per unit and package (`{ key, ecosystem, path, version, destination, group, imports }`), `status` / `check` / `apply` report their plan under `units`, `tag` tags `<unit>@<version>` for what the last committed apply moved, and `apply` writes each unit's `CHANGELOG.md` at its directory. `telo release` is that tree with the `telo` ecosystem registered, its `floor`, `stage` and `imports` subcommands and `requires:` checks kept, and `apply` rewriting `requires: telo: ">=unreleased"` to the surface the telo line is planned at; `telo release add --module` is now `--unit`.
* The release planner is its own MIT package, `@telorun/release`, with a browser-safe entry holding the whole release model: release units listed in `telo-workspace.yaml` under `release.units` (string-or-object entries, `!` excludes, last match wins), each shipping through the ecosystems it lists — a name, an order-free set, or a map of ecosystem to the anchor directories inside the unit holding that ecosystem's package — with `version`, `payload`, `metafile`, `versionFiles`, `ignore` and `maxBump` per entry, and `groups` and `maxBump` beside them. It ships the `npm`, `cargo`, `docker` and `helm` ecosystems' recognition and version files, resolves each unit's version from a declared `version:` or the one anchor that keeps one (`WORKSPACE_UNIT_VERSION_UNRESOLVED` otherwise), refuses an ecosystem no adapter serves (`WORKSPACE_ECOSYSTEM_UNAVAILABLE`), an anchor that is no literal directory in the unit or holds no package (`WORKSPACE_ANCHOR_INVALID`), one package claimed by two units (`WORKSPACE_ANCHOR_CLAIMED`), a unit left with no layer (`WORKSPACE_UNIT_PAYLOAD_EMPTY`) and a key none of an entry's ecosystems reads (`WORKSPACE_UNKNOWN_KEY`). The planner bumps a unit when its layers' digests move from the ledger, at the level its fragments, import edges, inline edges and the version locations of other units inside its payload give it; a group releases every member at one version, a level above `maxBump` is refused (`MAX_BUMP_EXCEEDED`, replacing the fixed rejection of `Changed` / `Removed`), locations that disagree are `UNIT_VERSION_MISMATCH`, and a candidate plan versions units `<final>-<id>.<k>` beside an untouched final entry. The ledger nests layers by ecosystem and anchor (`telo: { ".": … }`, `npm: { nodejs: … }`, `payload:`) and still reads the module ledger shape; fragments name `units:` and still read `modules:`; a changelog started under another heading becomes `# Changelog`. `release.modules` and `release.registry` are refused naming `release.units`: a module is now an entry listing `ecosystem: telo` with its `registry:`, an image module one listing `[telo, docker]`, and a module's npm and Cargo packages are found from its controller locators and `sources:` crates rather than fixed `nodejs/` and `rust/` subpaths.
### Fixed
* A kind that extends another is now read through one answer for everything derived along `extends` — its merged schema, observed-state block, throws, declared display messages, published fields, capability and rules — instead of values written over the declaration at registration, so a declaration always means what its author wrote and the kernel, the analyzer and the editor features cannot disagree about a derived value. A schema projection (`x-telo-schema-projection` or `-from`) is now inherited along merge-form `extends`: the nearest declarer wins, either form replaces what would be inherited, and a `base:` child, whose schema is its own, keeps declaring its own.

## 0.136.0

### Minor Changes

- 330c28e: A `with:` scope's resources read the inputs of the call that opened the scope. A kind declares it with `x-telo-scope: { regions: [...], openedBy: dispatch }` (`Telo.Sequence` does); the members' creation-time fields then read `inputs`, typed by the holder's `inputType` under `telo check` (an undeclared field is `CEL_UNKNOWN_FIELD`, refused at load too) and offered by the editor's completion, while a scope in the string or list form binds nothing (`CEL_UNKNOWN_IDENTIFIER`). `openedBy: dispatch` on a kind nothing dispatches, or a malformed object form, is `SCOPE_OPENED_BY_INVALID` / `ERR_SCOPE_OPENED_BY_INVALID`.

  `ScopeHandle.run` now takes the opening inputs as its first, required argument — an object on a scope opened by dispatch, `null` on any other; a legacy one-argument open reads as `null`, and a disagreement is `ERR_SCOPE_OPENING_INVALID`. Every run registers its own copy of the member declarations, so a run after the first no longer reuses the first run's injected instances.

  A run is its contract applied to `{}`: the kernel fills an instance's input-contract defaults, validates them (`ERR_INPUT_INVALID`) and hands them to `run(ctx, inputs)` (`Controller.Run` gains `inputs`), so a sequence started as a boot target reads its defaults; `CONTRACT_INPUTS_AT_RUN_SITE` now refuses any contract `{}` fails.

  Each scope run owns a redaction set — the opening inputs at the holder's `x-telo-sensitive` paths, matched by substring — applied to the logs, `Created` properties and trace payloads of the resources created in the run, to the trace payloads of the dispatches the holder issues inside it (`InvokeContext.scopeRun`, the step engine's per-dispatch identity from `ScopeContext.runIdentity`) and of the opening dispatch, and to an error that left the run. The module context's set never grows with call count.

  A scope run lives until the streams leaving it settle. What `ScopeHandle.run`'s callback returns is handed back with every stream in it held, and the run is torn down once each has been read to its end, failed or been cancelled — in the background, a teardown failure logged on the holder as `scope.teardown.failed`; a run nothing leaves is torn down before `run` returns, as before. `Telo.Sequence` produces its `outputs` inside the scope, so a scoped resource's stream it returns, maps or hands to detached work keeps the resource alive. Every dispatch now carries its own `InvokeContext.owner` (inherited by `deriveContext`, `owner` on the controller protocol's dispatch contexts, additive within `telo-10`), which owns a held stream returned to it and cancels one it never reads when it ends; a source from `ctx.createCancellationSource()` is a root owner until it is disposed or cancelled, the boot runner one owner for its whole `targets:` run, and a context with no owner — `ctx.rootContext()` alone, the free `createCancellationSource()` — owns nothing, so a held stream reaching it is cancelled at once and a later pull raises `ERR_INVOKE_CANCELLED` naming the fix. A `Telo.Service`'s `run()` now runs with no ambient invocation context.

### Patch Changes

- Updated dependencies [4f3d623]
- Updated dependencies [330c28e]
  - @telorun/analyzer@0.136.0
  - @telorun/templating@0.136.0
  - @telorun/cel@0.136.0

## 0.135.0

### Patch Changes

- Updated dependencies [07c52fa]
- Updated dependencies [d036bfa]
- Updated dependencies [2189641]
- Updated dependencies [8e04ab6]
- Updated dependencies [d036bfa]
  - @telorun/analyzer@0.135.0
  - @telorun/cel@0.135.0
  - @telorun/templating@0.135.0

## 0.134.0

### Patch Changes

- Updated dependencies [292c41f]
- Updated dependencies [04094d3]
- Updated dependencies [e74098b]
  - @telorun/analyzer@0.134.0
  - @telorun/templating@0.134.0
  - @telorun/cel@0.134.0

## 0.133.0

### Minor Changes

- 93ef2a4: A module's `requires.telo` is now a measured floor and a published version can be restricted after the fact. `requires.telo` is floor-only (`>=<version>` or `>=unreleased`); an upper bound in a module's own source is refused. A new `restrictions:` list on a library or application states what measurement cannot see (a ceiling found after publish, a runtime feature, a Node bound), each entry with a reason, and a later version's entries hold earlier versions back: running above a ceiling is the new `MODULE_REQUIRES_OLDER_RUNTIME`, a malformed entry is `RESTRICTIONS_INVALID` in `telo check` and at load. The load gate now applies to imported libraries too. `telo release floor` measures each workspace module's floor by running published CLIs, `telo release check` verifies it (`REQUIRES_FLOOR_TOO_LOW` / `REQUIRES_FLOOR_TOO_HIGH`), `telo publish` refuses `>=unreleased` and a `requires.telo` upper bound, and `telo upgrade`, the editor's upgrade lenses and Studio's version picker name the restriction that holds a version back.

### Patch Changes

- Updated dependencies [0c63ff5]
- Updated dependencies [0d833e3]
- Updated dependencies [0d833e3]
- Updated dependencies [228d94f]
- Updated dependencies [0d833e3]
- Updated dependencies [93ef2a4]
- Updated dependencies [0d833e3]
- Updated dependencies [0df6d94]
  - @telorun/analyzer@0.133.0
  - @telorun/cel@0.133.0
  - @telorun/templating@0.133.0

## 0.133.0-rc.0

### Minor Changes

- 93ef2a4: A module's `requires.telo` is now a measured floor and a published version can be restricted after the fact. `requires.telo` is floor-only (`>=<version>` or `>=unreleased`); an upper bound in a module's own source is refused. A new `restrictions:` list on a library or application states what measurement cannot see (a ceiling found after publish, a runtime feature, a Node bound), each entry with a reason, and a later version's entries hold earlier versions back: running above a ceiling is the new `MODULE_REQUIRES_OLDER_RUNTIME`, a malformed entry is `RESTRICTIONS_INVALID` in `telo check` and at load. The load gate now applies to imported libraries too. `telo release floor` measures each workspace module's floor by running published CLIs, `telo release check` verifies it (`REQUIRES_FLOOR_TOO_LOW` / `REQUIRES_FLOOR_TOO_HIGH`), `telo publish` refuses `>=unreleased` and a `requires.telo` upper bound, and `telo upgrade`, the editor's upgrade lenses and Studio's version picker name the restriction that holds a version back.

### Patch Changes

- Updated dependencies [0c63ff5]
- Updated dependencies [0d833e3]
- Updated dependencies [0d833e3]
- Updated dependencies [228d94f]
- Updated dependencies [0d833e3]
- Updated dependencies [93ef2a4]
- Updated dependencies [0d833e3]
- Updated dependencies [0df6d94]
  - @telorun/analyzer@0.133.0-rc.0
  - @telorun/cel@0.133.0-rc.0
  - @telorun/templating@0.133.0-rc.0

## 0.132.0

### Patch Changes

- e457b1a: A published package's README and markdown links to files in the repository are rewritten to the git tag of the release run that publishes it (`v<version>`, or `packages-<x.y>-<n>`) when it is packed, instead of pointing at whichever ref a reader's browser happens to resolve them against. Source files are left as written.
- Updated dependencies [1bcbfd7]
- Updated dependencies [e457b1a]
- Updated dependencies [1bcbfd7]
- Updated dependencies [eac0220]
- Updated dependencies [e457b1a]
- Updated dependencies [ba2e682]
- Updated dependencies [1bcbfd7]
  - @telorun/analyzer@0.132.0
  - @telorun/editor-protocol@0.3.1
  - @telorun/cel@0.132.0
  - @telorun/templating@0.132.0

## 0.132.0-rc.0

### Patch Changes

- e457b1a: A published package's README and markdown links to files in the repository are rewritten to the git tag of the release run that publishes it (`v<version>`, or `packages-<x.y>-<n>`) when it is packed, instead of pointing at whichever ref a reader's browser happens to resolve them against. Source files are left as written.
- Updated dependencies [1bcbfd7]
- Updated dependencies [e457b1a]
- Updated dependencies [1bcbfd7]
- Updated dependencies [eac0220]
- Updated dependencies [e457b1a]
- Updated dependencies [ba2e682]
- Updated dependencies [1bcbfd7]
  - @telorun/analyzer@0.132.0-rc.0
  - @telorun/editor-protocol@0.3.1-rc.0
  - @telorun/cel@0.132.0-rc.0
  - @telorun/templating@0.132.0-rc.0

## 0.131.0

### Patch Changes

- Updated dependencies [c578599]
  - @telorun/cel@0.131.0
  - @telorun/analyzer@0.131.0
  - @telorun/templating@0.131.0

## 0.130.0

### Patch Changes

- Updated dependencies [6aa9a85]
- Updated dependencies [1b0ddbe]
- Updated dependencies [2ee5ef4]
- Updated dependencies [1b0ddbe]
- Updated dependencies [1b0ddbe]
- Updated dependencies [2ee5ef4]
  - @telorun/analyzer@0.130.0
  - @telorun/templating@0.130.0
  - @telorun/cel@0.130.0

## 0.129.0

### Patch Changes

- Updated dependencies [b9f2b23]
- Updated dependencies [b9f2b23]
- Updated dependencies [bfc0827]
- Updated dependencies [a16bc53]
- Updated dependencies [a16bc53]
- Updated dependencies [bfc0827]
  - @telorun/analyzer@0.129.0
  - @telorun/templating@0.129.0
  - @telorun/cel@0.129.0

## 0.128.0

### Patch Changes

- Updated dependencies [9013d2b]
  - @telorun/analyzer@0.128.0
  - @telorun/cel@0.128.0
  - @telorun/templating@0.128.0

## 0.127.0

### Minor Changes

- 614124e: Add `telo format`: rewrites manifests to the canonical layout (scalar lists and small scalar maps in flow style, everything else untouched), with `--check` for CI. The language server answers document formatting with the same engine and the VS Code extension turns format-on-save on for Telo manifests.

### Patch Changes

- Updated dependencies [614124e]
  - @telorun/analyzer@0.127.0
  - @telorun/cel@0.127.0
  - @telorun/templating@0.127.0

## 0.126.0

### Minor Changes

- 769b40d: The editor reads configurations and the new `!ref` and `!for-each` forms. A diagnostic that holds in some configurations of an application and not all carries `data.configurations` — the assignments it holds in, each `{ "<dimension path>": value }` — in the language server's `Diagnostic.data` (the published `TeloDiagnosticData` gains the optional field; the protocol generation is unchanged) and in `telo check -o json`, beside the labelled message. `telo/viewModel` takes an optional `configuration` and the view model gains `configurations` (`{ dimensions: [{ key, values, default }], selected }`, present when the module writes a choice): the module graph is drawn in the picked configuration, every dimension — a library's `resources.<input>` presence included — starting at its `default:` (a presence dimension at `absent`) and otherwise the first value of its domain. A declaration-position `!if` / `!switch` is one box identified by its name, carrying `choice` (`{ path, tag, alternatives, selected }`, an `!if` with no `else:` also offering `absent`) — picking changes the box's kind, never its id — a choice in a field is listed in the box's `choices`, a template body's `!for-each` at a declaration position is one box with a `family` marker and a `!for-each` in a list is one `repeat` row identified by its source and its ordinal, and a step a repeat emitted is a row named by its `emitted` identity. An indexed `!ref` draws as an edge to its family's box. Rename edits a family's name at its declaration and at the head of every indexed reference, and renames an `as:` together with every index and CEL read naming it; go-to-definition takes a family reference's head to the family and a binding to its `as:`; completion inside `!ref <family>[` offers the bindings of the loops around the reference that iterate the family's source, and after the dot the member that source keys its elements by (`[` now triggers completion). The editor protocol README documents the wire changes.

### Patch Changes

- 9c17f98: Comments naming the templated CRUD mount now use its current kind, `Crud.Api`.
- Updated dependencies [769b40d]
- Updated dependencies [769b40d]
- Updated dependencies [9c17f98]
- Updated dependencies [9c17f98]
- Updated dependencies [769b40d]
- Updated dependencies [769b40d]
- Updated dependencies [9c17f98]
- Updated dependencies [769b40d]
- Updated dependencies [9c17f98]
- Updated dependencies [9c17f98]
- Updated dependencies [9c17f98]
- Updated dependencies [769b40d]
- Updated dependencies [769b40d]
- Updated dependencies [9c17f98]
- Updated dependencies [769b40d]
- Updated dependencies [9c17f98]
  - @telorun/analyzer@0.126.0
  - @telorun/editor-protocol@0.3.0
  - @telorun/templating@0.126.0
  - @telorun/cel@0.126.0

## 0.125.1

### Patch Changes

- @telorun/cel@0.125.1
- @telorun/templating@0.125.1
- @telorun/analyzer@0.125.1

## 0.125.0

### Patch Changes

- Updated dependencies [8a09248]
  - @telorun/analyzer@0.125.0
  - @telorun/cel@0.125.0
  - @telorun/templating@0.125.0

## 0.124.0

### Patch Changes

- @telorun/cel@0.124.0
- @telorun/templating@0.124.0
- @telorun/analyzer@0.124.0

## 0.123.1

### Patch Changes

- Updated dependencies [7b1f7d5]
  - @telorun/analyzer@0.123.1
  - @telorun/cel@0.123.1
  - @telorun/templating@0.123.1

## 0.123.0

### Minor Changes

- da3791b: A catch list's context marks the members that carry the caught failure with the new annotation `x-telo-caught-member: code | data`, on a member reached through `properties` from a binding of the `x-telo-context` beside `x-telo-outcome-list: catches`. Catch-list analysis no longer reads a binding named `error`: a `when:` proves coverage when it compares any chain reaching a `code`-marked member with code literals (`==`, `in [...]`, joined by `||`), so `problem.code == 'X'` covers `X` as `error.code == 'X'` does, and inside each entry every `data`-marked member is typed as the `data` of the codes the entry matches (intersected when several, the declared schema where the union is unbounded or empty), so `CEL_UNKNOWN_FIELD`, `CEL_TYPE_ERROR`, completion and hover come from the ordinary check. The side pass that checked `error.data.<field>` chains on its own is gone, so its findings now read `'error.data.<field>' is not defined`. A mark anywhere else — an `x-telo-error-context` included — or a `code` mark on a member that is not a string is the warning `CAUGHT_MEMBER_MISPLACED`, a catch list whose context marks no `code` is the warning `CAUGHT_MEMBER_MISSING`, and a value other than `code` / `data` is `SCHEMA_VIOLATION`.

  The core migration `caught-member-marks` (`DEPRECATED_IMPLICIT_CAUGHT_MEMBER`) marks the `code` and `data` members of an unmarked `error` binding in a catch list's context at load, so a published module keeps proving coverage and typing `error.data`, and gives a published `notFoundHandler.catches` that declares no context the context `http-server` 0.39.1 binds there at run time (`request`, and `error` with `code`, `message` and `data`, marks included), so a `when:` there proves coverage instead of being reported as never evaluated. The migration vocabulary gains the `add-key` operation (writes a scalar, or a mapping of plain data, under a key the matched mapping does not hold, refusing an occupied one; `telo migrate` renders a mapping fresh in the style of the mapping it joins) and the `ancestor` and `withoutKey` selectors. Editors offer `x-telo-caught-member` on a member of a context binding.

### Patch Changes

- Updated dependencies [da3791b]
- Updated dependencies [f55cc35]
- Updated dependencies [3a59a93]
- Updated dependencies [da3791b]
- Updated dependencies [3a59a93]
- Updated dependencies [da3791b]
  - @telorun/analyzer@0.123.0
  - @telorun/templating@0.123.0
  - @telorun/cel@0.123.0

## 0.122.0

### Patch Changes

- Updated dependencies [76a2de5]
- Updated dependencies [327907c]
- Updated dependencies [76a2de5]
- Updated dependencies [76a2de5]
- Updated dependencies [76a2de5]
- Updated dependencies [76a2de5]
- Updated dependencies [76a2de5]
  - @telorun/analyzer@0.122.0
  - @telorun/cel@0.122.0
  - @telorun/templating@0.122.0

## 0.121.0

### Minor Changes

- b9e6234: The language-server engine serves the model structured editors read, computed from the analysis its diagnostics come from at the module's own telo version. An engine advertising `experimental.telo.viewModel` answers `telo/viewModel` with an owner module's view model — its module graph, each templated kind's body as a graph, how every kind spelling and reference constraint resolves, the invocation contracts, which of the owner's resources — and, separately, of each template body's entries — every output-constrained slot refuses and why (a slot addressed by its kind and its JSON Pointer in that kind's schema), every reference the owner writes, and the LSP version of each open document the analysis read, so a host can tell a model computed before its latest edit — or `null` for an owner it is not analysing; it sends `telo/viewModelChanged` with a revision after each analysis of an owner and when it drops one; and it answers `telo/celCompletion` with completion for a CEL value typed into a form field, addressed by resource and field path. The protocol stays at generation 1: the additions are negotiated by the capability, and the schema and README document every field.
- 062d4d0: A `Telo.HostPath` slot may say what its path names: `x-telo-type: { name: Telo.HostPath, entry: directory }` (or `entry: file`). Omitted means either, and an absent path is never refused. `telo check` refuses a `!module-path` naming the other kind of entry, a variable declared with the other `entry` read into the field, and one an import passes to a library input declaring the other (`HOST_PATH_ENTRY_MISMATCH`); at a call's `inputs:` the mismatch is `CEL_TYPE_ARGUMENT_MISMATCH`, and a token outside `file` / `directory` is `X_TELO_TYPE_ARGUMENT_INVALID`. The kernel refuses an existing path of the other kind when it creates the resource holding it (`ERR_HOST_PATH_ENTRY_MISMATCH`) and one the filesystem will not answer for (`ERR_HOST_PATH_UNREADABLE`), and an Application variable or secret declaring `entry` at load, inside `ERR_MANIFEST_VALIDATION_FAILED`. `!module-path` completion offers only directories at a directory slot. The value-type data gains a parameter flag, `hostEntry`, which both SDK readers accept on a `fromHost` type only. `ManifestSource.exists` is replaced by `entryAt(base, relative)`, answering `file`, `directory` or nothing; the loader stamps what a single-claim tag names on it. `Telo.DurableDirectory.path` declares `entry: directory`. The Rust kernel now refuses both at creation as the Node kernel does — a path of the other kind (`ERR_HOST_PATH_ENTRY_MISMATCH`) and a relative one, literals included since it runs no analysis (`ERR_HOST_PATH_RELATIVE`) — and both kernels answer one set of vectors, `analyzer/host-path-conformance/`.
- a6d17ff: Typing inside node trees. Eval paths, accessor fields, `x-telo-context` regions and contexts are found by one walk that follows a named shape (`$ref: telo:<Module>/<Type>`) and recursion at any depth, as well as map values (`additionalProperties` / `patternProperties`) and local references; the analyzer and the kernel read named shapes through one lookup (`NamedShapeLookup`, the registry's `schemaForId`; `kindCelEvalSites` / `governedCelEvalSites` take it as a required argument), so a site inside a recursive shape is the same site at `telo check`, at creation and at a template's deferral. A region's scope is `$` followed by an eval path (`$.content(.children[*])*.note`). A nested region adds to every region enclosing it, an inner name shadowing an outer one, and an accessor field may start its chain at a binding of any of them.

  `x-telo-context-eval: <mode> | [<mode>…]` (`compile`, `runtime`, `accessor`) on a binding names the eval modes it exists at: an evaluated read of an `accessor`-only binding is `CEL_UNKNOWN_IDENTIFIER`, and an accessor chain rooted at a binding without `accessor` is `CEL_UNKNOWN_IDENTIFIER` at check and `ERR_ACCESSOR_NOT_PLAIN_CHAIN` at creation; a value that is no mode, an empty list or a repeated mode is `SCHEMA_VIOLATION`, the mark anywhere but on a binding the warning `CONTEXT_EVAL_MISPLACED`. Compile-time evaluation now skips each accessor field by itself, so an expression beside one under the same top-level property is evaluated at creation.

  `x-telo-match-for: "<pointer>"` on a JSON-Schema-valued field names the sibling accessor field the schema is matched against: a schema that can never hold for the accessor's static type (`type`, `const`, `enum`, closed-object `required`, through `properties`, non-empty `items`, `allOf`, `anyOf`) is `MATCH_UNSATISFIABLE`, judged at every resource, `with:` member, template-body entry and forwarded value of the entry's own modules and refused by the kernel's load analysis; a misdirected annotation is `MATCH_FOR_INVALID`.

  A referrer rule's `resolve:` binds `referrer` with the named reference slots of the referrer replaced by the declarations they name, one level deep. Format `re2-pattern` accepts the regular expressions RE2 and ECMAScript-`u` match identically, as a closed allowlist. `TEXT_SLOT_ACCESSOR` now finds an accessor field inside a named shape, reported at the kind's field naming it. Completion offers `x-telo-match-for` in a kind's schema and `x-telo-context-eval` on an `x-telo-context` binding.

- 832f24b: A reference is told from an inline declaration by a marker, never by a `name` field: every resolved reference carries `__ref: true`, and any other object with a `kind` at a reference slot is an inline declaration of that kind, checked against its schema. A kind whose configuration has a field called `name` can now be declared inline — `icon: { kind: UiLucide.Icon, name: house }` — where it used to be refused as the removed `{ kind, name }` reference form.

  `INVALID_REFERENCE_FORM` keeps its wording and its `!ref <name>` repair: it is reported for `{ kind, name }` when the kind's schema declares no `name` field (an open schema included), and for an author-written `__ref` key. What the per-resource checks would say about such an object, read as a declaration, is not reported a second time. Both are refused in the entry's own modules only. A dependency's `{ kind, name }` — what published artifacts carry — is still read as the reference it means, marked at normalization, so an application pinning such a library boots as before; an author-written `__ref` key in a library is refused when an import loads it (`ERR_INVALID_REFERENCE_FORM`). Whether a kind declares `name` is read through local `$ref`s, `allOf` conjuncts and union branches of its author schema. The analyzer exports the reader (`isResolvedReference`, `isInlineDeclaration`, `resolvedReference`, `declaresNameField`, `RESOLVED_REFERENCE_MARKER`); `ensureKindRef` returns a marked reference.

  In `@telorun/sdk`, `KindRef` carries the `__ref` marker, and `resolveRefInstance` and a step's dispatch read a value as a reference only when it is marked or a `!ref` sentinel: a hand-built `{ kind, name }` handed to `ensureKindRef` / `resolveRef` is now an inline declaration of that kind. A controller building a reference in code writes `kindRef(kind, name, alias?)`; `isKindRef` and `refSentinelTarget` answer what a value is. The editor support reads a slot's reference the same way, so a navigation entry's inline `icon: { kind: UiLucide.Icon, name: house }` is no reference to `house`.

  The Rust kernel judges reference forms only at reference slots, so a resource whose kind declares a `name` field is no longer refused; it reads a library's `{ kind, name }` as a reference and refuses its `__ref` key, and refuses a bare `targets:` entry written `{ kind, name }` as `ERR_INVALID_REFERENCE_FORM`.

  A compile-eval result outside its slot's `enum` is refused in the words every schema refusal uses — `must be one of <count> allowed values; did you mean 'house'?`, or the values themselves when there are 20 or fewer — instead of naming only the slot's type.

- a6d17ff: The text walk records a text only where its fragment admits the value: a string where the fragment takes one, an object only when it holds every required member of one of the fragment's closed object branches and nothing else. A `Text` that is one alternative of a union beside an object shape — a text, or a text with values of its own — is therefore read by the branch that holds it in both halves; before, the kernel judged the whole object as a `Text` and refused it at boot (`ERR_MESSAGE_SYNTAX_INVALID`) while `telo check` was silent. An expression at such a union is evaluated first and its result read by the same rule.

  New annotation `x-telo-text-values: { <name>: <schema> }` on a `Text` or `Message` node declares the values whoever shows the text formats it with (`{}` for none). A placeholder or plural selector the text reads that is not declared is `MESSAGE_PLACEHOLDER_UNBOUND`, and a selector over a value declared as a string `MESSAGE_PLACEHOLDER_VALUE_UNSUPPORTED` — by `telo check` for a literal text, by the kernel for a text an expression computes (`ERR_`-prefixed). The annotation on a node that is no text, naming a value typed as neither a string nor a number, or on a text a values pairing (`x-telo-text-values-for`) already binds is `TEXT_VALUES_INVALID` — at the kind, at the import reaching a dependency's, and when the kernel registers the definition (`ERR_TEXT_VALUES_INVALID`). Completion offers it in a kind's schema and in a data schema. The analyzer exports `textValuesProblems`, `judgeDeclaredValues`, `declaredValueKinds`, `fragmentAdmits` and `declaredTextValuesOf`.

  New built-in fragment `telo://manifest#/$defs/TextRecord`: the closed record `{ text, context, lang, computed }` a controller receives for a `Text`, for a schema typing text that is already a record (a renderer's wire, a controller forwarding what it received). The text walk never enters one.

### Patch Changes

- Updated dependencies [adf4eae]
- Updated dependencies [ad5633d]
- Updated dependencies [a6d17ff]
- Updated dependencies [a6d17ff]
- Updated dependencies [ad5633d]
- Updated dependencies [062d4d0]
- Updated dependencies [a6d17ff]
- Updated dependencies [b9e6234]
- Updated dependencies [832f24b]
- Updated dependencies [062d4d0]
- Updated dependencies [832f24b]
- Updated dependencies [a6d17ff]
- Updated dependencies [a6d17ff]
- Updated dependencies [832f24b]
- Updated dependencies [a6d17ff]
- Updated dependencies [832f24b]
- Updated dependencies [84f7424]
- Updated dependencies [a6d17ff]
- Updated dependencies [ad5633d]
- Updated dependencies [a6d17ff]
- Updated dependencies [84f7424]
  - @telorun/analyzer@0.121.0
  - @telorun/templating@0.121.0
  - @telorun/editor-protocol@0.2.0
  - @telorun/cel@0.121.0

## 0.120.1

### Patch Changes

- Updated dependencies [f59cacb]
  - @telorun/cel@0.120.1
  - @telorun/analyzer@0.120.1
  - @telorun/templating@0.120.1

## 0.120.0

### Minor Changes

- cc1a84e: An `env.files` entry in `telo-workspace.yaml` may now be `{ name, sensitive }` beside a bare filename; with no `files:` declared, `.env.local` is sensitive and `.env` is not. An unknown key in an entry is `WORKSPACE_UNKNOWN_KEY` and a wrong type `WORKSPACE_INVALID_VALUE`, both inside `env:`, so `telo run` refuses on them; an older telo refuses the object form the same way. `telo env template` writes secrets and sensitive need fields to the last sensitive entry and everything else to the last other one, refuses naming `env.files` when the workspace declares no entry of the kind needed, and warns about every sensitive file it wrote that git does not ignore. `telo run` warns when a secret or sensitive need field takes its value from a file not marked sensitive (`[env] secret DB_PASSWORD is set in ./.env, which env.files does not mark sensitive — move it to a sensitive file`) and proceeds. The env-file walk, the marker's `env:` block and the env-file format now live in the analyzer as browser-safe exports — `resolveWorkspaceEnv` over one injected read, `parseEnvFile` (reading every file as `dotenv` 17 does), `spellEnvFileValue`, `setEnvFileValue` / `appendEnvFileValue` / `appendEnvFileLines` / `clearEnvFileValue`, `classifySensitiveEnvFiles`, `envFileDestination`, `sensitiveEnvironmentInputs`, `sensitiveValueFindings` — and the CLI no longer depends on `dotenv`. `DEFAULT_ENV_FILES` and `EnvSettings.files` are now lists of `{ name, sensitive }`. The editor completes `name` / `sensitive` inside an entry and `true` / `false` for the mark.

### Patch Changes

- Updated dependencies [cc1a84e]
- Updated dependencies [cc1a84e]
  - @telorun/analyzer@0.120.0
  - @telorun/cel@0.120.0
  - @telorun/templating@0.120.0

## 0.119.0

### Minor Changes

- 63c81d0: The built-in vocabulary is data, and the capability roster is closed. Every `Telo.*` kind — the module, definition, import and need-type documents, the sinks, `Telo.JsonSchema`, `Telo.Function`, the capability abstracts, `Telo.PublicUrl` / `Telo.PublicHostPattern` — and every `telo://manifest#/$defs` fragment is one JSON file under `sdk/builtins/`, read by both analyzers, both kernels and the editor support; the format entries move from `analyzer/formats/` to `sdk/formats/`. Shapes two built-ins share are fragments a module may point at too (`LogLevel`, `LoggingScope`, `ModuleMetadata`, `ModuleImports`, `NativeEntries`, `PlatformAxes`, `NeedRequest`, `ThrowCodes`, `CallableParams`, `CallableReturns`, `CallableType`, `DispatchTarget`, `KindMetadata`, …).

  `Telo.Definition` and `Telo.Abstract` documents are validated against one built-in schema by `telo check` and the kernel alike, so a key neither declares (`controllrs:`) is `SCHEMA_VIOLATION` and `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED` rather than passing the check and failing at boot. A capability names a lifecycle a kernel implements, so no module adds one: `capability:` takes exactly `Telo.Callable`, `Telo.Invocable`, `Telo.Mount`, `Telo.Provider`, `Telo.Runnable`, `Telo.Service`, `Telo.Sink` or `Telo.Type`. Anything else is `CAPABILITY_UNKNOWN` — with the nearest role suggested for a misspelling, and `extends:` named for a built-in kind that is no role — and `Telo.Executable` / `Telo.Template` are `CAPABILITY_NOT_DECLARABLE`; both are reported for a dependency's definition at the entry's `imports:` entry through which the dependency is first reached, however deep, and both kernels refuse with the `ERR_`-prefixed twins before the document's schema is checked. This is a breaking change: a capability a third party invented, which the Node kernel used to accept, is refused. It is breaking a second way: an abstract's `schema:` and `status:` are now held to JSON Schema like a definition's, so an abstract's malformed `schema:` / `status:` — a keyword JSON Schema refuses — is `SCHEMA_VIOLATION` at `telo check` and `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED` at boot, where the kernel used to accept it. A `Telo.Definition` / `Telo.Abstract` declared as a `with:` scope member is judged by `telo check` too — its `capability:` against the roster and the document against its built-in schema, at the member's own line, or for a dependency's at that same `imports:` entry — so a load refuses it before the scope that would create it ever opens.

  The legacy `capability: <Alias>.<Kind>`, naming a module's kind, is rewritten to `extends:` at load by the `capability-as-extends` migration and reported as `CAPABILITY_SHADOWS_EXTENDS`; `telo migrate` writes it to the file. A migrated kind is checked as the child it claimed to be — its parent's schema, invocation contract and `throws` ceiling now apply, so a published dependency that violated its abstract's contract fails where it was skipped. Migration entries gain `valuePattern` / `valueNotPattern`, written in the RE2 subset; an entry using lookaround or a backreference is refused. Capability completion and hover offer exactly the declarable roles, each with its roster description. `@telorun/analyzer` exports the roster readers (`capabilityRoster`, `declarableCapabilities`, `throwsAllowedCapabilities`, `capabilityProblem`, `capabilityDescription`, `isCapabilityRole`, `builtinKindNames`) and `builtinDocumentSchema`, and no longer exports `THROWS_SCHEMA`, `ABSTRACT_THROWS_SCHEMA`, `THROWS_CAPABLE_CAPABILITIES` or `OBSERVED_STATE_SCHEMA`.

- 63c81d0: A failed import is reported the same way by `telo check`, by `ctx.runtime.check` and by a run.

  - **Breaking for a caller of `ctx.runtime.check` that read `loadError` on an import failure.** The seam now answers with exactly the diagnostics `telo check` reports — built by the same assembler, with the same codes, messages and locations (`line` / `column` set wherever `telo check` locates one) — so a failed import is its coded diagnostic at `imports.<alias>` (`INVALID_IMPORT_SOURCE`, `IMPORT_UNRESOLVED`, `INVALID_IMPORT_TARGET`, `KIND_PREFIX_RESERVED`), and `loadError` is set only when the graph could not be loaded at all (an unreadable entry, a refused partial). It used to stop at the first failed import and return its loader message as `loadError`, and to stop at a parse failure before analysing the rest.
  - **A run refused for a failed import carries every import's static diagnostic** under `ERR_INVALID_IMPORT_SOURCE`, `ERR_IMPORT_UNRESOLVED`, `ERR_INVALID_IMPORT_TARGET` or `ERR_KIND_PREFIX_RESERVED` (a loader error carrying a code of its own keeps it), so `telo run` prints the `imports:` line `telo check` prints and a refused child writes `[<CODE>] <message>` for it. The Node kernel used to raise the loader's bare error for every import failure but a reserved prefix. An import of the built-in vocabulary archive is `ERR_INVALID_IMPORT_TARGET` in both kernels (it was `ERR_MANIFEST_VALIDATION_FAILED`). A `Telo.Import` declared in a `with:` scope is loaded, when its scope opens, by the same per-import step the graph walk runs and refused the same way: an unresolvable source is `ERR_IMPORT_UNRESOLVED` and a malformed one `ERR_INVALID_IMPORT_SOURCE` (both were the bare loader error), an application target is `ERR_INVALID_IMPORT_TARGET` in the loader's words (it was `ERR_MANIFEST_VALIDATION_FAILED`), and so is a target with no `Telo.Library` (it was an uncoded error). `@telorun/analyzer` exports that step, `loadImportTarget`, and `importFailureDiagnostics` for it.
  - **A failed `Kernel.reconcile()` leaves the kernel as it was.** A reconcile refused while loading (a failed import, a parse failure) used to keep the refused graph, so the next reconcile diffed against it — missing a library edit, or reporting a spurious `restartRequired` after the edit was reverted.
  - **Breaking for a consumer of `@telorun/ide-support`'s diagnostic assembly**: `assembleGraphDiagnostics`, `compromisedFiles`, `findPositions` and `resolveRange` moved to `@telorun/analyzer`, which also exports `locateDiagnostic` (a diagnostic's file and range, as every host reports it). `@telorun/ide-support` no longer exports them.

### Patch Changes

- Updated dependencies [63c81d0]
- Updated dependencies [63c81d0]
- Updated dependencies [63c81d0]
  - @telorun/analyzer@0.119.0
  - @telorun/templating@0.119.0
  - @telorun/cel@0.119.0

## 0.118.0

### Patch Changes

- Updated dependencies [8d2a6a7]
- Updated dependencies [ae999ff]
  - @telorun/cel@0.118.0
  - @telorun/templating@0.118.0
  - @telorun/analyzer@0.118.0

## 0.117.0

### Minor Changes

- 972e899: `telo check` and the kernel now judge the same needs and the same observing slots. An `observes` slot an abstract declares is judged at each implementation in `telo check` as the kernel judges it at registration, so a templated or sink implementation inheriting one is `X_TELO_REF_INVALID_OBSERVES`, naming the ancestor that declares the slot, instead of passing the check and failing at boot; a malformed slot is still reported once, at the kind that declares it. A version that version reconciliation lost, and every module only it imports, is no longer judged by the need table, so a defect only they carry refuses neither `telo run` nor `telo needs report`. A sensitive need-type field whose mark is not `true`, or that holds no text, is a need-table refusal: reported in an importer's check at the import that reaches the library, and refused at load for every module as `ERR_SENSITIVE_ANNOTATION_INVALID`. A load the need table refuses carries every other error the analysis found in the same refusal, each once.

  A diagnostic naming both a resource and its file is located in that file, so two modules declaring the same name no longer point a reader at the wrong one. The passes that skip what is not an instance recognise a kind document through the one kind-declaration reader, so a `Telo.Abstract` is no longer a call-graph node; `AnalysisRegistry.visitManifest` takes a `skip` document predicate in place of the `skipKinds` set.

### Patch Changes

- Updated dependencies [972e899]
- Updated dependencies [972e899]
- Updated dependencies [972e899]
- Updated dependencies [972e899]
- Updated dependencies [f3071ab]
  - @telorun/analyzer@0.117.0
  - @telorun/cel@0.117.0
  - @telorun/templating@0.117.0

## 0.116.0

### Patch Changes

- Updated dependencies [f72827b]
- Updated dependencies [f72827b]
  - @telorun/analyzer@0.116.0
  - @telorun/templating@0.116.0
  - @telorun/cel@0.116.0

## 0.115.2

### Patch Changes

- Updated dependencies [091f35d]
  - @telorun/analyzer@0.115.2
  - @telorun/cel@0.115.2
  - @telorun/templating@0.115.2

## 0.115.1

### Patch Changes

- Updated dependencies [9fe8a24]
  - @telorun/cel@0.115.1
  - @telorun/analyzer@0.115.1
  - @telorun/templating@0.115.1

## 0.115.0

### Patch Changes

- Updated dependencies [e4e9203]
  - @telorun/cel@0.115.0
  - @telorun/analyzer@0.115.0
  - @telorun/templating@0.115.0

## 0.114.0

### Patch Changes

- Updated dependencies [4761218]
- Updated dependencies [4761218]
- Updated dependencies [e314d27]
- Updated dependencies [4761218]
- Updated dependencies [e0dc0bf]
  - @telorun/analyzer@0.114.0
  - @telorun/cel@0.114.0
  - @telorun/templating@0.114.0

## 0.113.0

### Patch Changes

- Updated dependencies [2aec2f7]
- Updated dependencies [2aec2f7]
  - @telorun/analyzer@0.113.0
  - @telorun/cel@0.113.0
  - @telorun/templating@0.113.0

## 0.112.0

### Minor Changes

- 71da112: Five manifest primitives, each checked by `telo check` and enforced by the kernel.

  **A reference slot inside a named shape is a slot of the kind.** A `!ref` written at an `x-telo-ref` slot a `Telo.JsonSchema` declares — reached from a kind's schema by `$ref: "telo://Self/<Shape>"` or `telo://<Alias>/<Shape>`, at any depth of a shape recursing with `$ref: "#"` — is now checked (`UNRESOLVED_REFERENCE`, `REFERENCE_KIND_MISMATCH`), resolved to the live instance, and may be an inline declaration. Before, such a slot was read as plain data: a missing target passed `telo check` and the controller received a name. A stdlib or third-party kind whose schema reaches a shape holding reference slots now has those references validated; one that named a missing or wrong-kind target is newly refused.

  **A computed value at or above a reference slot is refused in a runtime-eval field too.** `REF_SLOT_COMPUTED` / `ERR_REF_SLOT_COMPUTED` used to cover only fields evaluated at creation; a `!cel`, `!interpolate` or `!sql` at or above a slot inside an `x-telo-eval: runtime` field is now refused at check and when the resource is created. Values beside or below a slot stay computable. This is a break for a manifest that computed such a value: write the slot as `!ref`.

  **`x-telo-eval: accessor`.** A third value of the annotation: the field holds a plain `!cel` chain rooted at one of its `x-telo-context` bindings, or a literal. The chain is type-checked and never evaluated, with no `CEL_NULLABLE_ACCESS`; the controller receives `{ root, path }` for a chain and `{ value }` for a literal. Anything else is `ACCESSOR_NOT_PLAIN_CHAIN` / `ERR_ACCESSOR_NOT_PLAIN_CHAIN`. Editors agree with the checker there: tag completion offers `!cel` alone at an accessor field and no tag beneath it, in VS Code and in studio's form, and CEL completion inside the expression offers only the field's bindings and their members. For a caller of the analyzer, `celEvalModeAt` (and `AnalysisRegistry.celEvalModeAt`) now answers `"accessor"` at or beneath such a field, where a field that is not evaluated otherwise answers `null`; `offeredValueTags` takes that mode and a third argument saying whether the position is the field itself.

  **A template's `provide:` reaches a provider.** The target is read through `invoke()` when it has one and through its own `provide()` otherwise, with `result:` applied to either; before, a provide-only target failed with a capability error. `inputs:` beside a provide-only target is refused at dispatch.

  **Browser entries.** A `Telo.Library` declares the ES modules it ships for a browser under `exports.browser:` (`specifier`, `path`, `source`, optional `abi`, `external`, `exports`); a malformed entry, a repeated specifier or a platform axis on one is `BROWSER_ENTRY_INVALID`. The kernel builds them — into `<cache-root>/browser-src/` on first use in a checkout, into a new `browser` artifact layer at `telo publish` / `telo release` — with entries declaring the same `external` list built together so they share chunks; a failed build is `ERR_BROWSER_BUILD_FAILED`. Controllers reach one through the new `ctx.resolveBrowserEntry(specifier)` and `ctx.resolveControllerBrowserEntry(specifier)`, which return the built file, its sibling files, a content digest, `abi`, `external` and `exports`. The sibling files are the ones the entry's build recorded beside it in `<path>.siblings.json` (`{ "files": [ { "path": … } ] }`); a list that is missing, malformed or names a file outside the layer or build directory is `ERR_BROWSER_ENTRY_UNAVAILABLE`, and `telo publish` / `telo package` refuse a module declaring a file of its own at that reserved name. A string field annotated `x-telo-browser-export: { entry: <pointer> }` must name an export of a browser entry its own module declares (`BROWSER_ENTRY_UNKNOWN` / `BROWSER_EXPORT_UNKNOWN`, `ERR_`-prefixed at creation). `telo install` and `telo package` always include browser layers; the Rust kernel reads the role and skips it.

  **The computed-reference refusal covers every evaluated field.** `REF_SLOT_COMPUTED` / `ERR_REF_SLOT_COMPUTED` also apply where a CEL region covers a field that carries no `x-telo-eval` (`x-telo-context`, `x-telo-error-context`, a step context): an `Http.Api` route's `handler: !cel …` is now that one diagnostic instead of `INVALID_REFERENCE`, and a computed container above a route's `returns[].content.*.encoder` is newly refused at check and at creation. A computed leaf beside a slot stays legal.

  **An expression inside a reference slot's value branch no longer breaks the branch.** Where a slot takes a reference or a list of entries (each a reference beside other fields), an entry holding `when: !cel …` was reported as `INVALID_REFERENCE` at the slot; the list is now judged with the expression standing in, and an entry of the wrong shape is still refused.

  **A rule skips only for what it reads through a comprehension.** In `x-telo-resource-rules` and `x-telo-referrer-rules`, a condition such as `self.routes.all(r, r.path != "")` reads each element's `path` alone, so an expression in another field of an element no longer makes the rule `RESOURCE_RULE_SKIPPED` / `REFERRER_RULE_SKIPPED`; a rule skipped before may now report a violation. The skip message names the value by the chain that reads it (`self.routes[1].path`). `@telorun/templating` exports `extractReadChains` and `EACH_SEGMENT`.

  **A tagged union's failure is read by its tag.** Where a union's branches each pin a discriminator member with `const` / `enum`, a correctly tagged value's own problem is reported as that branch's — `must NOT have additional properties ('<key>' is not allowed)`, `is missing required property '<key>'` — instead of `matches no alternative`, and a value whose tag no branch accepts is reported once, at the tag, listing every allowed value. The message text of such `SCHEMA_VIOLATION` / `ERR_*_INVALID` failures changes accordingly.

  **A disposed effect leaves its frame.** `dispose()` on a `.perform()` result, and the release a synchronous registration returns, now remove the effect from its resource's frame as the specification says, in constant time; before, the entry stayed for the life of the resource with everything its inverse closed over, so a resource performing one effect per connection grew without bound.

  **The computed-reference refusal no longer depends on a concrete item.** A computed value above a slot reached through a named shape — `children: !cel "[]"` where each child is a shape holding a reference slot — is `REF_SLOT_COMPUTED` / `ERR_REF_SLOT_COMPUTED` even when the resource writes no item of that shape anywhere; before, it was refused only when some list in the resource held one.

  **A browser entry's files stay inside its module.** An `exports.browser` entry whose `path` or `source` is absolute or points above the module root is `BROWSER_ENTRY_INVALID`, and the entry does not exist for a resource or controller naming its specifier.

### Patch Changes

- Updated dependencies [71da112]
  - @telorun/analyzer@0.112.0
  - @telorun/templating@0.112.0
  - @telorun/cel@0.112.0

## 0.111.0

### Patch Changes

- Updated dependencies [587220a]
  - @telorun/cel@0.111.0
  - @telorun/templating@0.111.0
  - @telorun/analyzer@0.111.0

## 0.110.0

### Patch Changes

- @telorun/cel@0.110.0
- @telorun/templating@0.110.0
- @telorun/analyzer@0.110.0

## 0.109.0

### Minor Changes

- 3fe9d3d: The analyzer's CEL half now runs on `@telorun/cel`; `@marcbachmann/cel-js` is no longer a dependency of it. The editor's CEL symbols read the new engine's types with it, so completion and hover answer what `telo check` resolves, and the engine bundle declares `@telorun/cel` among the workspace packages it inlines.

  **A module's own names are NAMESPACES on the environment a site is read against.** Resolution used to be a rewrite applied to a parsed tree after the fact; a qualified call is now a node of its own, produced as the expression is READ over the name set, so every walk — access chains, the unused-declaration pass, the durable-nondeterminism pass, a callable's derived flags, a rule's condition — sees the resolved shape instead of re-deriving it. A namespace is declared **open**, with each reachable callable's declared result and no parameter list: whether a call reaches a function at all, and whether its arity and arguments fit, rest on the export gate, the dependency edge and a JSON Schema per parameter, which is `FUNCTION_UNRESOLVED` / `_NOT_EXPORTED` / `_NOT_CALLABLE` / `_ARITY_MISMATCH` / `_ARGUMENT_MISMATCH` — the analyzer's own verdicts, withheld by the engine by construction rather than suppressed after the fact.

  **A name a module declares that CEL cannot read as a namespace is filtered, not refused.** A module name, an import alias and a library's `metadata.name` are YAML scalars nothing lexes where they are written — which is what `INVALID_NAME` / `INVALID_TYPE_NAME` exist to report — so a set reaching the engine routinely holds `my-module`, and the engine refuses such a set whole. Letting that throw would turn one reportable name into a crash losing every other diagnostic in the file.

  **Reading never throws and never discards what it read**, so a `try { parse } catch` is now a check for one ranged diagnostic, and a scalar an author is mid-way through typing keeps its longest-prefix tree. Three verdict MESSAGES are the engine's own words now, with the same codes: an undeclared field reads `"dbb" is not declared here (declared: db)`, an operator with no overload `no "+" is declared over int, string`, and a repair the checker builds writes CEL's own string quoting (`a.b.startsWith("x")`).

  **A branded CEL value is a plain object, so two structural walks stopped asking the prototype.** `precompileDoc` and the plain-literal decoder rebuilt a container from its entries, which drops the symbol a duration, a uint or a timestamp carries its brand under — silently turning a decoded duration into a pair of numbers — where the class instance they were written against came back untouched. Both now ask `isCelRecord`.

  `steps` is registered as a closed record rather than a named type with an `in` operator of its own, since a record is a map with named keys and the standard library's `K in map<K, V>` already answers `'<step>' in steps`.

### Patch Changes

- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
  - @telorun/analyzer@0.109.0
  - @telorun/cel@0.109.0
  - @telorun/templating@0.109.0

## 0.108.0

### Minor Changes

- 8c94cc0: The analyzer's CEL half now runs on `@telorun/cel`; `@marcbachmann/cel-js` is no longer a dependency of it. The editor's CEL symbols read the new engine's types with it, so completion and hover answer what `telo check` resolves, and the engine bundle declares `@telorun/cel` among the workspace packages it inlines.

  **A module's own names are NAMESPACES on the environment a site is read against.** Resolution used to be a rewrite applied to a parsed tree after the fact; a qualified call is now a node of its own, produced as the expression is READ over the name set, so every walk — access chains, the unused-declaration pass, the durable-nondeterminism pass, a callable's derived flags, a rule's condition — sees the resolved shape instead of re-deriving it. A namespace is declared **open**, with each reachable callable's declared result and no parameter list: whether a call reaches a function at all, and whether its arity and arguments fit, rest on the export gate, the dependency edge and a JSON Schema per parameter, which is `FUNCTION_UNRESOLVED` / `_NOT_EXPORTED` / `_NOT_CALLABLE` / `_ARITY_MISMATCH` / `_ARGUMENT_MISMATCH` — the analyzer's own verdicts, withheld by the engine by construction rather than suppressed after the fact.

  **A name a module declares that CEL cannot read as a namespace is filtered, not refused.** A module name, an import alias and a library's `metadata.name` are YAML scalars nothing lexes where they are written — which is what `INVALID_NAME` / `INVALID_TYPE_NAME` exist to report — so a set reaching the engine routinely holds `my-module`, and the engine refuses such a set whole. Letting that throw would turn one reportable name into a crash losing every other diagnostic in the file.

  **Reading never throws and never discards what it read**, so a `try { parse } catch` is now a check for one ranged diagnostic, and a scalar an author is mid-way through typing keeps its longest-prefix tree. Three verdict MESSAGES are the engine's own words now, with the same codes: an undeclared field reads `"dbb" is not declared here (declared: db)`, an operator with no overload `no "+" is declared over int, string`, and a repair the checker builds writes CEL's own string quoting (`a.b.startsWith("x")`).

  **A branded CEL value is a plain object, so two structural walks stopped asking the prototype.** `precompileDoc` and the plain-literal decoder rebuilt a container from its entries, which drops the symbol a duration, a uint or a timestamp carries its brand under — silently turning a decoded duration into a pair of numbers — where the class instance they were written against came back untouched. Both now ask `isCelRecord`.

  `steps` is registered as a closed record rather than a named type with an `in` operator of its own, since a record is a map with named keys and the standard library's `K in map<K, V>` already answers `'<step>' in steps`.

### Patch Changes

- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
  - @telorun/analyzer@0.108.0
  - @telorun/cel@0.108.0
  - @telorun/templating@0.108.0

## 0.107.0

### Minor Changes

- ced88ae: A file an `!include-text` / `!include-bytes` names is now checked at load, like a `!module-path`: a missing one is `INCLUDE_FILE_NOT_FOUND` in `telo check` and every editor. Both checks now cover every module the entry reaches through a filesystem-path import (`source: ./lib`), not only the entry module, since such a module is never published and so never verified on its own. Registry imports are still left to their publish.

  `telo run` and `telo install` refuse the load on either finding (`ERR_MANIFEST_VALIDATION_FAILED`), before any resource is created, rather than failing when the resource holding the tag is created.

  Both findings name the absolute path checked and, when one entry of that directory is a plausible typo of the missing name, offer it as a fix (`Did you mean './primr.md'?`); when the directory itself is missing they say so instead.

  `telo install` now exits 1 when its analysis pass fails, printing the kernel's diagnostics and an error count; it used to warn and succeed, so an image whose manifest could not boot built green.

  API: `LoadedGraph.modulePathDiagnostics` is renamed `moduleFileDiagnostics`, `EngineFileClaim` gains a required `notFoundCode` — the code an engine's missing claim is reported under — and `ManifestSource` gains optional `locate` and `listDirectory`, implemented by `LocalFileSource`.

### Patch Changes

- Updated dependencies [e620eef]
- Updated dependencies [c5528e2]
- Updated dependencies [c5528e2]
- Updated dependencies [c5528e2]
- Updated dependencies [789a410]
- Updated dependencies [ced88ae]
- Updated dependencies [ced88ae]
- Updated dependencies [ced88ae]
- Updated dependencies [789a410]
- Updated dependencies [e620eef]
- Updated dependencies [5b7e56e]
  - @telorun/analyzer@0.107.0
  - @telorun/templating@0.107.0

## 0.106.0

### Patch Changes

- Updated dependencies [31b22f5]
- Updated dependencies [f37047a]
  - @telorun/analyzer@0.106.0
  - @telorun/templating@0.106.0

## 0.105.0

### Patch Changes

- Updated dependencies [57045e6]
  - @telorun/analyzer@0.105.0
  - @telorun/templating@0.105.0

## 0.104.0

### Patch Changes

- Updated dependencies [4641afc]
  - @telorun/analyzer@0.104.0
  - @telorun/templating@0.104.0

## 0.103.2

### Patch Changes

- 722c0a3: Fixed: `@telorun/ide-support` declares `@telorun/sdk` as a peer dependency, as `@telorun/analyzer` and `@telorun/templating` (which it depends on) already require it. Before, a package manager installed the missing peer on its own, which made `pnpm deploy` of the CLI fail between a version bump and its publish.
  - @telorun/templating@0.103.2
  - @telorun/analyzer@0.103.2

## 0.103.1

### Patch Changes

- @telorun/templating@0.103.1
- @telorun/analyzer@0.103.1

## 0.103.0

### Minor Changes

- 8f53492: `x-telo-ref` gains an optional `outputType:` key — a JSON Schema the referenced target's output contract must be assignable to. `telo check` resolves the target's output the way `steps.<name>.result` is typed (the target's own `outputType`, its kind's, the keys of its `outputs:` map) and reports `REFERENCE_OUTPUT_MISMATCH` at the slot on a definite mismatch; a target declaring no output gets no verdict. A non-object value is `X_TELO_REF_INVALID_OUTPUT_TYPE`. The verdict is shared: `ManifestAnalysis.outputRefusal` and `AnalysisRegistry.outputRefusal` answer it for editors, and ide-support no longer completes a target (kind or resource) such a slot would refuse. Breaking for a module that adopts the key: an older analyzer refuses it as `X_TELO_REF_UNKNOWN_KEY`, so such a module declares a `requires: telo:` floor.

### Patch Changes

- Updated dependencies [8f53492]
  - @telorun/analyzer@0.103.0
  - @telorun/templating@0.103.0

## 0.102.0

### Minor Changes

- eadb75a: Removed: `parseModuleVersions`. Editors read the hub's `GET /module/versions` answer through `@telorun/language-host`'s `HubClient`, which applies the same rules (newest first, an entry without a version dropped, a non-canonical `integrity` discarded).
- eadb75a: Changed: the telo runtime packages share one version line. `@telorun/sdk`, `@telorun/templating`, `@telorun/analyzer`, `@telorun/kernel`, `@telorun/cli`, `@telorun/ide-support` and `@telorun/language-server` form one changesets `fixed` group (the `linked` group is gone): a changeset naming any of them releases all of them at one version, so this release puts every member on the same number, and that number is the manifest surface generation a module's `requires: telo:` range is written against. `TELO_SURFACE_VERSION` is the line's version with any pending bump applied, and the Rust twins (`telo-kernel`, `telo-cli`, `telo-analyzer`, `telo-templating`, `telorun-sdk`) carry their Node twin's version in `Cargo.toml` and `Cargo.lock`.

### Patch Changes

- Updated dependencies [eadb75a]
- Updated dependencies [eadb75a]
- Updated dependencies [eadb75a]
  - @telorun/analyzer@0.102.0
  - @telorun/templating@0.102.0

## 0.24.0

### Minor Changes

- e42957e: Added: completion for a value's YAML tag. Typing `!` at a value (`root: !mo`) offers the tags that field takes — `!cel`, `!interpolate`, `!literal`, `!include-text`, `!include-bytes`, `!module-path`, or `!ref` alone at a reference slot — by the rule studio's schema form already applied: a tag's produced type must fit the field's declared schema (a union is compared branch by branch), and an expression tag is offered only where `telo check` evaluates the field. A field of an inline resource is resolved against its own kind. After `!include-text`, `!include-bytes` or `!module-path`, the value completes as a path relative to the module root (never the declaring file's directory), listing directories first, hiding dot-entries until the typed name starts with `.`, and offering nothing above the root or for an absolute path; a directory under a file-only tag inserts its `/` and reopens completion. VS Code and studio's source view gain `!` as a trigger character. The tag vocabulary is shared as `offeredValueTags` / `valueTag`, which studio's schema form now reads. `IdeEnvironmentAdapter` gains a required `listModuleEntries(relPath)`, resolved against the module root, and `CompletionResult` gains `retrigger` plus the `file` and `keyword` kinds. `AnalysisRegistry.celEvalModeAt(kind, path)` answers whether a field is evaluated, with the sites and gate the analysis pass uses for `CEL_IN_NON_EVAL_FIELD`.

### Patch Changes

- Updated dependencies [53e8f07]
- Updated dependencies [e42957e]
- Updated dependencies [e42957e]
  - @telorun/analyzer@0.84.0
  - @telorun/templating@0.25.0

## 0.23.0

### Minor Changes

- 5c3ec2f: Added: the `!interpolate` tag — literal text with `${{ expr }}` holes, always a string. Its meaning is exactly the CEL expression joining the text with `string(<hole>)` for each hole, so a hole converts through CEL's own overloads (RFC 3339 for a timestamp, UTF-8 for bytes) rather than the host's. `telo check` type-checks each hole, reports one whose type CEL cannot convert to text as `INTERPOLATION_HOLE_NOT_CONVERTIBLE` and a nullable one as `CEL_NULLABLE_ACCESS`, and checks the result against the field like any other string — an integer field is a type mismatch, a `Telo.HostPath` field `HOST_PATH_UNTYPED_SOURCE`. A `dyn` hole that is null, a list or a map at runtime fails with `ERR_INTERPOLATION_HOLE_NOT_CONVERTIBLE`, naming the hole. `!sql` and `!interpolate` read holes with one grammar that understands CEL string literals, so a hole may hold a map literal or a string containing `}`, and `${{ '${{' }}` yields a literal `${{`. The CEL catalog gains `string(duration)`, rendering the `Telo.Duration` plain encoding (`5400s`, `1.5s`), and a value brand whose base is not a string renders as text statically too, so `string(ports.http)` and a port in a hole type-check.

  Added: `TemplatingEngine.expressionRegions(source)` says where a tag's CEL sits — the whole `!cel` scalar, each hole of a tag with holes — and `celExpressionsOf(engine, source)` reads it; editors colour, complete, hover and rename inside the holes of any tag through it. The migration vocabulary gains `match.scalar` (`lone-hole` | `interpolated`, an untagged string scalar by its text; a core entry may pair it with `inKind` / `under` `*`) and `set-tag`'s `source: text | hole`.

  Changed: a plain string holding `${{` is no longer an expression. The core migration `untagged-interpolation` rewrites it at load — a lone hole to `!cel "<expr>"`, text with holes to `!interpolate` with the text unchanged — and reports `DEPRECATED_UNTAGGED_INTERPOLATION` in the entry module's own files; `telo migrate` writes the same rewrite to disk. One read without migrations, or a `${{` no hole can be read out of, is refused: `UNTAGGED_INTERPOLATION` at `telo check` — in an imported library, at the consumer's import of it — and `ERR_UNTAGGED_INTERPOLATION` at load. Under `!interpolate` a hole that is null at runtime is an error where the untagged form printed an empty string. `compileString`, `toParameterized`, `TEMPLATE_REGEX`, `EXACT_TEMPLATE_REGEX` and `CompiledValue.parts` are removed; `readInterpolationHoles` / `interpolationShape` replace them.

  Changed: a deferred runtime expression in a `Created` event's `properties` — and in an expression failure's message — is rendered as the tag it was written with (`!cel "request.body"`, `!interpolate "hi ${{ name }}"`) rather than as `${{ source }}`.

### Patch Changes

- Updated dependencies [cf3d802]
- Updated dependencies [cf3d802]
- Updated dependencies [5c3ec2f]
- Updated dependencies [cf3d802]
- Updated dependencies [cf3d802]
  - @telorun/analyzer@0.83.0

## 0.22.2

### Patch Changes

- Updated dependencies [fd9e61f]
- Updated dependencies [fd9e61f]
- Updated dependencies [fd9e61f]
- Updated dependencies [fd9e61f]
- Updated dependencies [fd9e61f]
  - @telorun/analyzer@0.82.0

## 0.22.1

### Patch Changes

- Updated dependencies [71fb621]
  - @telorun/analyzer@0.81.0

## 0.22.0

### Minor Changes

- 95762d6: Host paths and module paths: a path is anchored by what declares it

  `x-telo-type: Telo.HostPath` is a new value type for an absolute path on the machine running the application. In CEL it is a type of its own: extend one with the new `.joinPath('sub/dir')`, which joins with the host's separator (`\` on Windows) and keeps it a host path, and read it as text with `string(path)`; a plain string where a host path is required is a static error. Every value-type brand now converts to its base the same way (`int(ports.http)`). A relative one is refused wherever it is held — `HOST_PATH_RELATIVE` at `telo check`, with a repair to `!module-path`, and `ERR_HOST_PATH_RELATIVE` at creation for a relative path an expression computes — except in an Application `variables:` / `secrets:` entry typed `Telo.HostPath`, whose env value or `default:` is resolved against the working directory at load. That is the directory `.env` is read from, and for a packaged executable started by double-click, the one it sits in.

  Nothing else anchors a relative host path, and `telo check` says so where it is written: a relative `default:` at a host-path field of a kind's schema or a library variable is `HOST_PATH_RELATIVE` at the declaring document, and a plain CEL reference feeding a host-path field from a source declared as something else (a `type: string` variable) is `HOST_PATH_UNTYPED_SOURCE` — at the resource field, and where an import supplies a library's host-path variable. A relative literal an import passes to a library's host-path variable, and an expression starting with a relative literal (`'data/' + variables.name`), are `HOST_PATH_RELATIVE` as well. A union field with a constant branch (`":memory:"`) beside a path now reads each value as the branch it names, statically and at runtime.

  `!module-path <path>` is a new tag naming a file or directory that ships with the module by its location. The kernel resolves it at resource creation to the absolute path on disk (`ERR_MODULE_PATH_NOT_FOUND` when nothing is there). `telo publish` and `telo package` carry everything beneath a named directory with no `files:` entry and refuse one that is missing or empty (`MODULE_PATH_NOT_FOUND` / `MODULE_PATH_EMPTY`). A missing one in the entry module is also reported by `telo check`, VS Code and Studio: the loader asks the new optional `ManifestSource.exists(base, relative)`, implemented by the Node, VS Code, Tauri and File System Access sources, and records it as `LoadedGraph.modulePathDiagnostics`. A tag on a document that is never instantiated is `MODULE_PATH_OUTSIDE_RESOURCE`, and `DiagnosticFix.tag` gains `module-path`. The Rust templating crate reads the tag and the Rust kernel resolves it.

  Studio offers `!module-path` as a path tag wherever its produced `Telo.HostPath` fits the field.

### Patch Changes

- Updated dependencies [95762d6]
  - @telorun/analyzer@0.80.0

## 0.21.4

### Patch Changes

- Updated dependencies [2cbf883]
- Updated dependencies [2cbf883]
- Updated dependencies [2cbf883]
  - @telorun/analyzer@0.79.0

## 0.21.3

### Patch Changes

- Updated dependencies [abe08ab]
- Updated dependencies [abe08ab]
- Updated dependencies [abe08ab]
  - @telorun/analyzer@0.78.0

## 0.21.2

### Patch Changes

- Updated dependencies [815f566]
  - @telorun/analyzer@0.77.1

## 0.21.1

### Patch Changes

- Updated dependencies [0796a3c]
- Updated dependencies [0796a3c]
- Updated dependencies [0796a3c]
  - @telorun/analyzer@0.77.0

## 0.21.0

### Minor Changes

- 8f12158: `telo cel functions <manifest>` lists, ahead of the catalog, the module functions that manifest can call — its own through `Self` and each import's exported ones through the alias — with their signature, description and derived determinism, naming the chain to a non-deterministic or host-backed leaf. Under `--json` each is an entry of category `module` carrying `deterministic`, `hostBacked`, `nondeterministicVia` and `hostBackedVia` wherever the analysis derived them, and none of the four where it did not. The manifest is loaded exactly as `telo check` loads it — through the `.telo/manifests` cache, with mutable `oci://` tags revalidated — and one that does not load, or that analysis reports errors in, is refused on stderr, each error located, with a non-zero exit. `@telorun/ide-support` exports `functionSignature`, the one rendering of a function's signature every surface shares.
- 8f12158: Module calls are first-class in the editor. Completion after `Self.`, a module's own name or an import alias offers the functions that call can name, each with its signature; hover on a call shows the function's signature, description and derived determinism, naming the chain to a non-deterministic or host-backed leaf; the new `buildSignatureHelp` highlights the argument being written; go-to-declaration jumps from a call to the function resource (and from its alias to the import); and a call's receiver is coloured as a namespace. Renaming a function renames its calls, and renaming a named shape proposes a type-level name — `buildRename` takes the analysis, and `ManifestAnalysis.nameLevel` answers whether a resource's name denotes a type or a value.

  `CelScope` gains `moduleFunction` and `moduleFunctionsOf`. The module graph draws each module call as a `holds` edge from the calling resource to the function (`slot: cel`, the function named in `call`), and a shape a contract or signature names (`params[0].schema: !ref Money`) is a `schema` reference in the call graph, so it is a `shape` edge rather than an untyped one.

- 8f12158: A diagnostic's repair can be a tagged scalar. `DiagnosticFix` gains an optional `tag` (`ref` | `cel`), carried by `telo check -o json` (`fix.tag`), by `CheckDiagnostic` on the SDK's runtime seam, and by ide-support's `replace` suggestion; `renderFixReplacement` takes it as a third argument and writes `!ref <replacement>` or `!cel "<replacement>"`, so the VS Code quick fix now writes the tag instead of quoting it into the value.

  `FUNCTION_TYPE_NAME_FORM` now repairs `schema: Money` as `{ replacement: "Money", tag: "ref" }` rather than the untaggable value `!ref Money`. `INVALID_REFERENCE_FORM` gains a repair for a bare-name string reference (`handler: onMessage` → `!ref onMessage`) — not for a dotted FQN or the `{ kind, name }` object, whose target would be a guess — and an untagged rule `condition:` (`RESOURCE_RULE_INVALID` / `REFERRER_RULE_INVALID`) is repaired by tagging the same expression `!cel`.

### Patch Changes

- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
  - @telorun/analyzer@0.76.0

## 0.20.2

### Patch Changes

- Updated dependencies [3372dac]
  - @telorun/analyzer@0.75.0

## 0.20.1

### Patch Changes

- 40a5d50: Adds per-package `CLAUDE.md` guides. No published file changes.
- Updated dependencies [d47a229]
- Updated dependencies [d47a229]
- Updated dependencies [40a5d50]
- Updated dependencies [d47a229]
- Updated dependencies [40a5d50]
- Updated dependencies [d47a229]
- Updated dependencies [d47a229]
- Updated dependencies [d47a229]
- Updated dependencies [40a5d50]
  - @telorun/analyzer@0.74.0

## 0.20.0

### Minor Changes

- 5e89ea5: `telo-workspace.yaml` gains per-subtree release settings and an `env:` block, and every field now lives in a block scoped to what it governs.

  **`modules:` moves under `release:`.** This is a breaking edit to every existing marker: indent the list one level. Top-level `modules:` is a recognized-and-moved key whose message names the move rather than a generic unknown-field rejection, and no second spelling is kept. It is a release inventory, not an inventory of manifests, and leaving it at the top level made it read as a fact about the tree — which is why a runner had to seed `modules: ["*"]` into every session workspace to satisfy a reader that never runs there. A marker whose whole content is comments is now valid, so it seeds one.

  `release:` carries `registry:` (the publish base), `ignore:` (module-relative gitignore-style paths whose changes ask for no changelog fragment — the built-in default is now `**/`-prefixed, so a nested `nodejs/tests/` suite stops being reported as a semantic change) and `modules:`. An entry is a bare pattern or `{path, registry?, ignore?}` overriding the block's keys key-wise, evaluated last-match-wins.

  `env:` carries `roots:` (how far up `telo run` walks collecting env files) and `files:` (which filenames, later winning within one directory). Both default to today's behaviour exactly.

  Also:

  - **Destinations are checked before any payload is built.** `DESTINATION_COLLISION` when two modules resolve to one ref; `IMPORT_DESTINATION_CONFLICT` when a relative import does not agree about where its target publishes.
  - **The registry cascade is entry → block → `--registry` → `TELO_OCI_REGISTRY` → the ledger.** The ledger is last, where it used to win; a disagreement is now a per-module `LEDGER_REGISTRY_MISMATCH` inside a plan that is still produced, rather than an abort.
  - **The ledger records a base per entry**, unconditionally. A top-level `registry:` is read as every entry's and never written again.
  - **`telo release order` emits `{key, destination}`**, so a publisher no longer derives a destination of its own.
  - **`telo run` reads the marker's `env:` block** and nothing else in it: a problem elsewhere is printed and the run proceeds; one inside `env:` fails the run rather than widening the walk.
  - **The marker gets diagnostics and completion**, in the editor and in `telo release` alike, including three checks that need to see the repo — an entry matching nothing, an entry a later one shadows, and a marker nested under another.
  - **`@telorun/glob` gains `lastMatchIndex`**, which reports _which_ pattern decided a path rather than reducing the walk to a boolean. That is what makes a module's settings attributable to the entry that claimed it, and what the shadowed-entry check reads.
  - **`@telorun/runner-core` seeds a marker with no blocks at all.** It used to write `modules: ["*"]` — release scope a session never reads — purely because an empty list was a parse error, so every session workspace carried a release claim the runner did not mean.

### Patch Changes

- Updated dependencies [f4ac842]
- Updated dependencies [f4ac842]
- Updated dependencies [f4ac842]
- Updated dependencies [f4ac842]
- Updated dependencies [5e89ea5]
  - @telorun/analyzer@0.73.0

## 0.19.0

### Minor Changes

- 2d93519: Declaring a kind whose author marked it `metadata.deprecated` now reports a
  `DEPRECATED_KIND` warning at the resource's `kind:` line, carrying the author's own
  `reason` and, when one is declared, the successor.

  The block already existed and was read by exactly one audience it was not written for:
  the hub indexed it, while every manifest declaring the kind stayed silent. A deprecation
  nothing surfaces at a use site is a note in a file nobody opens.

  It is a WARNING, not an error — a deprecated kind still works, and refusing to run a
  manifest over a successor recommendation gets the cost backwards. The rule is the one
  every other "not the consumer's to fix" check follows: reported only for the entry's own
  modules, so a library's internal use of a kind its own author deprecated is that author's
  concern rather than a line the consumer is told about and cannot act on.

  `replacedBy` is resolved in the DECLARING module's alias scope before it is quoted —
  `Self.Thing` is how a library names its own kind and means nothing where the warning
  lands — and degrades to the author's spelling when it resolves to nothing, which
  `DEPRECATION_REPLACEMENT_UNRESOLVED` already reports at the declaration. No quick fix is
  offered: a successor needs its own import and usually a different configuration, so it is
  not a whole-value replacement for one node.

  Emitted from the per-resource walk rather than a pass of its own, so it reads the kind
  that walk resolved. Kind resolution is alias-aware, gate-aware and scope-dependent, and a
  second implementation of it would eventually disagree about which definition a name means.

  **`AnalysisDiagnostic` gains `tags`**, LSP's `DiagnosticTag` — declared whole
  (`Unnecessary`, `Deprecated`) for the reason the severity ladder beside it is: it is
  someone else's closed vocabulary, and a partial copy of one is what drifts. It is
  orthogonal to severity, which is the point — severity says how loudly a thing asks to be
  dealt with, the tag says what KIND of thing it is, and only the second can tell an editor
  to strike the range through rather than merely colour it. Carried through
  `normalizeDiagnostic` verbatim and mapped by each host (VS Code `DiagnosticTag`, Monaco
  `MarkerTag`), never derived from the diagnostic's code — which diagnostics are
  deprecations is the analyzer's to say, and a code list in a host would be a second place
  to remember every time one is added.

  `DEPRECATED_KIND` and the manifest-migration deprecations both carry it. A migration is a
  deprecation by construction — a legacy spelling still read, and the one an author is being
  asked to stop writing — so it gets the tag whatever severity its entry chose.

### Patch Changes

- Updated dependencies [2d93519]
- Updated dependencies [a9d05db]
- Updated dependencies [2d93519]
  - @telorun/analyzer@0.72.0

## 0.18.3

### Patch Changes

- Updated dependencies [61ad85e]
- Updated dependencies [7658f43]
  - @telorun/analyzer@0.71.0

## 0.18.2

### Patch Changes

- Updated dependencies [ad690e8]
  - @telorun/analyzer@0.70.0

## 0.18.1

### Patch Changes

- 8dc6e35: Remove the Telo HTTP registry. Modules resolve over `oci://` and direct `https://` URLs only; the bare `<namespace>/<name>@<version>` ref form and the `registry.telo.run` origin are gone.

  **Breaking.** A manifest whose `imports:` names a bare ref no longer resolves — rewrite it to the module's `oci://` ref. `--registry-url` (run / check / install / upgrade / migrate / module), `--registry` (publish), `TELO_REGISTRY_URL` and `TELO_REGISTRY_TOKEN` are removed, as is `Kernel`'s `registryUrl` option; `defaultTransports` / `defaultTransportRegistry` / `defaultSources` take no argument. `RegistryTransport` becomes `HttpTransport` — it keeps direct `https://` module URLs and the `.telo/manifests/url/…` cache subtree, and enumerates no versions. `RegistrySource`, `parseModuleRef` and `isRegistryRef` are removed from `@telorun/analyzer`, and `withRefVersion` now accepts only `oci://` refs. The `registry/<host>/…` manifest-cache subtree is no longer written or read. `SessionConfig.registryUrl` leaves the runner `/v1` contract, `sessionConfigSchema` loses its `registryUrl` option, and the k8s chart drops `build.teloRegistryUrl` (which also changes every per-app image tag, since the registry URL was a digest input).

- Updated dependencies [7ddd502]
- Updated dependencies [8dc6e35]
  - @telorun/analyzer@0.69.0

## 0.18.0

### Minor Changes

- c15b198: `x-telo-sensitive` keeps auth material off the debug wire

  Invoke inputs and outputs ride the debug wire on every call under `--inspect` —
  which is every watch session — and nothing scrubbed them. The kernel's substring
  scrubbing has exactly one call site, the resource-Created event's properties;
  log attributes match on exact values; dispatch payloads were not covered at all.

  That was survivable while a credential was a held instance whose material never
  crossed a dispatch boundary. It stops being survivable the moment auth is a
  dispatched `Telo.Invocable`, because the token becomes an invoke **output**.

  A contract property may now be marked `x-telo-sensitive: true`, and the trace
  payload carries that value as `[redacted]` instead of verbatim. `Http.Credential`
  marks its own output, so every implementation — including OAuth's, which was
  already on the wire unmarked — inherits it.

  Declared by the kind that OWNS the contract, read generically: the kernel names
  no kind, and any module opts in, the same shape `x-telo-eval` has. Exempting "an
  `Http.Credential` result" directly would have been kind-knowledge in the kernel,
  and would have stopped at that one kind while the same token surfaces wherever
  else a contract carries it.

  The key is kept and only the value replaced, per the logging spec §14 — a payload
  that silently loses a key reads as a value that was never produced. Where the
  contract cannot be resolved the payload is withheld whole rather than guessed at;
  the dispatch that follows raises that same failure with its own code, so nothing
  is swallowed.

  Completion follows the same split. The annotation vocabulary was offered only
  where the fragment is `KindSchema` — a kind's CONFIGURATION — so the editor
  suggested `x-telo-sensitive` on the one schema the kernel never reads it from and
  withheld it from the two where it is the whole mechanism. It now lives in its own
  `TELO_DATA_SCHEMA_ANNOTATIONS` set, offered for `JsonSchema7`.

  Bounded by the schema, like the default-fill and scalar-normalization walks
  beside it: a contract marking nothing walks nothing at dispatch, and the paths
  are resolved lazily so a contract is still compiled on first dispatch rather than
  at create time.

### Patch Changes

- Updated dependencies [d887374]
- Updated dependencies [c15b198]
  - @telorun/analyzer@0.68.0

## 0.17.1

### Patch Changes

- Updated dependencies [7d49da2]
- Updated dependencies [46295b2]
- Updated dependencies [46295b2]
- Updated dependencies [46295b2]
  - @telorun/analyzer@0.67.0

## 0.17.0

### Minor Changes

- cbc2a4d: "Where is CEL evaluated" is one reader, and `!literal` declares that it produces
  a string.

  The rule had two halves in two places: `x-telo-eval` paths in `eval-paths.ts`,
  and the regions that cover their contents (`x-telo-context` /
  `x-telo-step-context` / `x-telo-error-context`, and a step body) in
  `validate-cel-context.ts`. Every consumer needed both and combined them itself —
  including the editor, whose answer is a claim that `telo check` will accept what
  it writes. It read the annotation half alone, so a predicate sitting inside a
  region (`Run.Choice`'s rows, an `Http.Api` route's `returns:` entries) offered no
  way to write the expression the field exists to hold. The region half moves
  beside the annotation half, re-exported from its old home, and both are read
  through `celEvalSites` / `mergeCelEvalSites` / `celEvalModeAt` — which the
  analyzer's own `CEL_IN_NON_EVAL_FIELD` and `OBSERVED_STATE_IN_STARTUP_FIELD`
  checks now ask instead of combining the pieces themselves.

  Three CEL mistakes that reached the runtime unreported now fail `telo check`.

  An **undeclared root identifier** (`!cel "fff"`): cel-js types an unknown name
  as `dyn` and accepts it, so the one CEL mistake with no static report at all was
  the simplest one. Member access on a KNOWN root was already covered, which is
  why a typo one level in was an error and a typo at the root was not. Reported as
  `CEL_UNKNOWN_IDENTIFIER`, and only where the environment is complete: a kind
  document's `examples:` and rule conditions are written for the scope of whoever
  instantiates the kind, and CEL below a nested inline `{ kind }` belongs to that
  kind — the two boundaries the non-eval-field check already draws.

  **`variables` / `secrets` typed per declaring module**, as `ports` and `module`
  already were. A resource document does not carry those blocks, so typing them
  from the analyzed manifest alone left every ordinary resource with an open map
  and no check, while `ports.<typo>` one line away was an error. They are read
  from the resource's own block, then its `metadata.moduleGlobals` stamp (a
  library's own, which must win over the consuming application's), then the entry
  module's doc.

  **The expression's type against the field's** — this check already existed and
  could not fire, because an untyped `variables` made every expression over it
  `dyn`. `when: !cel "variables.env"` now reports that it returns a string where
  the field expects a boolean.

  Also modelled: `inputs` is in scope beside `steps` wherever a step body runs.
  The step engine always provided it and nothing declared it, which went unnoticed
  while the step context stayed open. Left OPEN rather than typed from the kind's
  `inputType`: closing it would newly reject reads of arguments a contract does
  not spell out, which is a separate decision.

  `celCompletions` joins `buildCompletions` on `@telorun/ide-support`'s surface.
  The document-plus-cursor entry point is the wrong shape for a host that edits a
  CEL body directly in a field and therefore knows the site's address already;
  without it that host would model the scope itself, which is the thing the
  completion list is supposed to be a claim about.

  `!literal` declared no `producedType`, which put it in `!cel`'s category —
  produces whatever the slot says. It does not: it returns its source verbatim, so
  its type is a constant of the tag, exactly like an embed's. Declaring it keeps
  the tag off slots text cannot satisfy and makes a `!literal` at one a static
  failure through the ordinary schema check, where it previously passed
  `telo check` and failed at runtime.

### Patch Changes

- b9c0dbe: Doc and comment updates for the Telo Editor -> Telo Studio rename. Prose only —
  no behaviour, no API surface, and no shipped code path changes in any of these
  packages.
- Updated dependencies [cbc2a4d]
- Updated dependencies [68aa6dc]
- Updated dependencies [c829d25]
- Updated dependencies [c829d25]
- Updated dependencies [b9c0dbe]
- Updated dependencies [c829d25]
- Updated dependencies [c829d25]
  - @telorun/analyzer@0.66.0

## 0.16.1

### Patch Changes

- 67cafc0: Export the CEL-tree walk (`walkCel`, `flattenChain`, `chainAt`) from the package root.

  They were already the package's single answer to "walk this expression" — rename is built on them — but only reachable inside it, so a host asking the same question had to write a second `celChildren` and would answer differently the first time the CEL node union grew a case. The editor asks it before deleting a resource: a provider is reached through `resources.<name>` in CEL rather than through a reference slot, so a delete that consulted only the reference walk would report no references and silently break every expression reading it.

- 6dd29e6: `init()` and `run()` now RETURN what undoes them, and `teardown()` is removed.

  An effect is a forward action paired with its inverse. `ctx.effect(reason, body)`
  returns a lazy chain, `.effect(...)` extends it — threading each step's result
  into the next body, which is how an inverse gets the handle it has to close — and
  a controller hands the chain back for the kernel to execute:

  ```ts
  init(ctx) {
    return ctx.effect("pool", async () => {
      const pool = await openPool(url);
      return { result: pool, inverse: () => pool.end() };
    });
  }
  ```

  The signature is the point. An optional `teardown()` is one an author can forget,
  and so was an opt-in `ctx.effect` beside it; returning the chain asks "what undoes
  this" at the one place every controller already writes. A subclass extends its
  parent's chain (`super.init(ctx).effect(…)`) and unwinds in reverse construction
  order automatically.

  The chain is lazy — nothing runs until the kernel executes it, so sequencing and
  recovery are the kernel's — and deliberately not a thenable, since an `async`
  function would unwrap it and hand the kernel a result instead of a chain. Execute
  one in place with `.perform()` for an allocation whose lifetime is an _operation_
  rather than the resource (a hold taken per durable run inside `invoke()`); it
  returns an idempotent, unordered `dispose()`.

  Inverses live on frames — one per `create()`, `init()`, `run()` — and unwind
  last-in-first-out. A failed `init()` unwinds and the instance is DISCARDED, so the
  multi-pass loop's retry constructs a fresh one; a controller no longer needs
  resumability bookkeeping to survive a second `init()` call. A deferral
  (`ERR_LOCAL_REF_PENDING` / `ERR_CROSS_MODULE_REF_PENDING`) is not a failure and
  keeps the instance. An inverse that refuses during recovery withholds the
  resource; one that refuses at teardown aggregates into
  `ERR_EFFECT_RECOVERY_FAILED` and the cascade continues.

  `inverse` is optional: a step that allocated nothing returns its result alone,
  since a chain also sequences lifecycle work and a required no-op closure would
  read the same as a forgotten undo.

  `acquireHold` keeps its signature and now registers nothing — which frame owns a
  hold is the caller's fact, so it returns the raw inverse to place in a chain
  (`inverse: ctx.acquireHold()`), and a per-operation hold taken inside `invoke()`
  is performed and disposed when that operation ends. The detached-task drain is no
  longer folded into `instance.teardown` — it waits for in-flight work rather than
  undoing anything, so the cascade calls it after the frames unwind.

  A module whose controllers return chains must declare `requires: telo: ">=0.82.0"`:
  an older kernel calls `init()`, discards the chain, and allocates nothing.

  A scope that has fully unwound is closed: an effect registered after teardown is
  refused (`ERR_EFFECT_SCOPE_CLOSED`) before its body runs, rather than recording an
  inverse nothing will ever execute.

  `@telorun/ide-support` carries only the capability hover text for `Telo.Service`,
  which described the retired `teardown()`.

  Normative contract: `kernel/specs/revertible-effects.md`. No manifest surface
  changes.

- Updated dependencies [ffe8ca5]
- Updated dependencies [ffe8ca5]
  - @telorun/analyzer@0.65.0

## 0.16.0

### Minor Changes

- 839fb45: Make the CEL scope a QUERY, and give CEL expressions completion, hover and
  go-to-declaration on top of it.

  What an expression is typed against — the CEL environment plus the resolved
  `x-telo-context` schema — used to be assembled inline inside the analysis pass,
  built for one `engine.analyze` call and discarded. Nothing outside that loop
  could obtain it, so an IDE wanting to say what a cursor sees had only two
  options: re-implement the rule, or read a map keyed by paths the last analysis
  happened to visit. The first drifts silently the day the scope gains a name
  (`x-telo-bindings-from` did, value-type parameters did), because no test can
  hold two implementations of an open rule in agreement; the second cannot answer
  mid-token, which is exactly when the question is asked.

  `CelScopeResolver` (`cel-scope.ts`) is now the one answer, and the pass is one of
  its callers. `CelScopeQuery` (reached through `AnalysisRegistry.analysisOf(manifests)`) is the
  way in from outside: it resolves for an ADDRESS — a manifest and a concrete path,
  indices and all — recomputing the `x-telo-context` match exactly as the manifest
  visitor does, so a site the last analysis never walked still types. A completion
  list is therefore a claim that what it offers will pass `telo check`, rather than
  a second model of what CEL sees.

  On that: `buildCompletions` now completes inside a `${{ }}` / `!cel` body — the
  scope's root names and a context property's members, plus the global functions
  the environment declares — and offers nothing where the scope declares no shape,
  rather than guessing. `buildHover` gained a CEL branch it never had, reporting an
  identifier's type and description. `buildDefinition` gained `steps.<name>`
  navigation, the one CEL scope whose members are written in the manifest but
  reached through no reference slot; it is found through the declaring kind's own
  step-body annotation and the shared nesting walk, so a step inside a branch
  resolves and no resource kind is named.

  It also navigates CEL CONTEXT BINDINGS — `request.query` to the route's own
  `request.schema.query`, `self.<field>` to the definition's `schema`,
  `result.<field>` to the INVOKED resource's `outputType`. These are the same
  category one level out: a binding exists because an `x-telo-context-*`
  annotation derived it, so the site is found by re-walking that annotation, and
  one walk covers every transport and every kind that declares one. `scopeAt`
  resolves the annotation into a schema and loses the provenance, so the
  declaration side is its own method (`contextDeclarationSite`) rather than an
  origin field on `CelScope` that every type consumer would ignore. Each candidate
  path is checked against the manifest before it is returned, so a binding the
  author never declared — an annotation's static fallback properties — resolves to
  nothing rather than to a guessed node or to a dependency's schema.

  `telo check` validates a call made through a REFERENCE SLOT, not only one made
  from a step. The step driver found its argument map through the step grammar
  plus a sibling `x-telo-topology-role: inputs`, so an HTTP route's `handler:` +
  `inputs:` pair — which is neither — went unchecked: a misspelled key or a missing
  required input surfaced at dispatch inside the callee. Discovery is now driven by
  the same `x-telo-ref` `inputs:` pointer the editor reads, with the step case as
  one caller of one check, so every kind that names its argument slot is checked
  without the analyzer learning about routes or steps.

  Completion offers the keys an invoked target declares. A slot that transfers
  control names its argument slot on its own `x-telo-ref` (`inputs: /inputs`, a
  pointer relative to the enclosing object) — the only thing tying an `inputs:` map
  to the resource it holds arguments FOR, since the map is an open object and the
  reference sits in a sibling whose name no walker may assume. Reading that pointer
  means the keys offered are the ones the shared contract resolver produces, so
  they are what `telo check` validates the call against and what the kernel binds
  at dispatch, instance declaration winning over the kind's.

  The queries that need BOTH this registry and a manifest set now hang off one
  object, `ManifestAnalysis` (`AnalysisRegistry.analysisOf(manifests)`), replacing
  `celScopeQuery`. Four such questions arrived in short order — CEL scope, step
  declarations, context-binding declarations, invocation contracts — and each was
  otherwise another factory on the registry and another optional parameter on every
  IDE entry point. Naming the pairing once stops that accretion; each facet keeps
  its own honest name rather than piling onto whichever one existed first. Nothing
  re-implements an answer: `contractFor` IS the shared `resolveContract`, given the
  scope to run in. `analyzerContractScope` moved beside that resolver, where it
  belongs, rather than living in the CEL scope module.

  Completion offers the values a schema says a slot may take, in the two positions
  where a schema says so, and the open/closed distinction is the KEYWORD rather
  than a flag: `enum` constrains, `examples` only suggests. For a NAME-KEYED map —
  an HTTP `content:` block, whose keys are media types the author chooses —
  `propertyNames` is JSON Schema's own vocabulary for what a key may be, so
  `propertyNames: { examples: [...] }` is an open list of known keys with no
  validation footprint. For an ordinary field, `enum` / `examples` on the field
  itself. Both are stock JSON Schema, so nothing in the analyzer learns what a
  media type is and any name-keyed field gains the behaviour by declaring one.
  Value-slot completion did not exist at all before this — a field with a declared
  `enum` offered nothing, though hover already reported the allowed set.

  Completion and hover now follow `x-telo-schema-from`. A slot annotated with it
  declares no `properties` of its own — an `Http.Api` route's `request:` is exactly
  this, deriving its shape from `HttpDispatch.Request/$defs/Matcher` — so the
  schema walk landed on an empty node and offered nothing at all under it. Silent,
  and it made a whole field of the standard library behave like an unknown one.
  `AnalysisRegistry.resolveSchemaFrom` resolves the annotation in the DECLARING
  kind's module scope (anchors are alias-qualified), sharing one rule with the
  field-map expansion that already resolved it for Phase-5 injection; only the
  static dotted-anchor form resolves, since a relative anchor names a sibling
  property whose value is known per resource.

  Function candidates are one per FUNCTION, not one per overload. The CEL registry
  declares a signature per accepted argument list — `double` has four — so mapping
  each to its own item produced four identical labels an author cannot choose
  between; the overloads are now folded into one entry, counted on its detail line
  and listed in its documentation. A CEL type name is separately registered both as
  a variable of type `type` and as the conversion function of the same name, which
  is a second way one label arrived twice: the callable form wins the slot and its
  documentation records the other reading.

  `buildSemanticTokens` now colours the inside of a CEL body, which under a stock
  YAML grammar is painted as the string it is not. Doing it in the semantic layer
  rather than in a grammar is what makes one implementation serve both hosts — they
  already share this function, while a Monarch tokenizer beside the VS Code
  TextMate one would be a second CEL lexer to keep in agreement. It is also the
  only layer that can be right about names: a grammar knows the roots someone
  hardcoded into it (which is why `request` and `steps` went uncoloured), while the
  scope query knows what is in scope at that exact site. So a name the scope
  confirms is coloured and one it cannot is left alone — the quiet signal an
  unresolved `kind:` already gives. With no query, names are coloured
  syntactically instead, so a CEL body never reads as a plain string.

  The ROOT of a chain is a `namespace` and its members are uniformly `property`,
  so `request.params.turnId` reads as scope · path rather than one undifferentiated
  run. Colour encodes what a symbol IS — the invariant every language holds to —
  and a CEL root is not data the author declared, it is a scope the runtime
  injects. Colouring by the SHAPE of the value behind a name (object vs scalar) was
  considered and rejected: it is type-directed highlighting, so the palette becomes
  a type legend, a name changes colour as analysis resolves, and it says nothing
  exactly where the scope declares no shape.

  `SemanticTokenType` gains `property`, `function`, `number`, `string`, `keyword`,
  `operator` and `namespace`, appended to `SEMANTIC_TOKEN_LEGEND` — never inserted,
  since a host registers the legend once at activation and an insert would repaint
  every existing token as something else. All seven are stock LSP names, so themes
  colour them with no extra configuration.

  Each of these takes an optional `CelScopeQuery`; without one, CEL support is
  silent (or, for colouring, syntactic) and every existing behaviour is unchanged. Structural traversal (`resolveLocalRef`,
  `gatherPropertySchemas`, `walkStepArray`) moved to `schema-walk.ts` so the scope
  rule and the analysis pass can both reach it without either importing the other;
  all three are re-exported from `analyzer.js` unchanged.

### Patch Changes

- Updated dependencies [839fb45]
  - @telorun/analyzer@0.64.0

## 0.15.0

### Minor Changes

- 18a5d61: An unusable import is reported as itself, and an upgrade only offers a version this telo can run.

  **One shape for every unusable import.** Loading no longer distinguishes _how_ an
  import is broken. Unreachable, malformed, resolving to an application, resolving
  to something that is not a library, resolving to a library that names no module —
  each records a failure against that import, registers no dependency edge, and
  lets the rest of the graph load. The check now runs per import declaration rather
  than once per distinct target, which closes the case where an import pointing at a
  module something else already reached (the entry application above all) skipped it
  entirely. An application target used to abort the whole load; it is now a
  diagnostic on its own line, and still fatal at run time because the runtime
  refuses to start on any of these.

  Three codes, because three different people fix them: `INVALID_IMPORT_SOURCE`
  (not a module reference), `IMPORT_UNRESOLVED` (well-formed but not obtainable) and
  the new `INVALID_IMPORT_TARGET` (obtained, but not importable).

  **No guessing about module identity.** The analyzer used to derive a module name
  from an import's source string whenever the loader had stamped none. For a pinned
  ref that produced a canonical kind no registry can hold —
  `http-dispatch@0.11.1#sha256-….Outcomes` — and every consumer of the alias then
  failed in its own vocabulary, reporting a _dependency_ as schemaless when the real
  fact was that the import never resolved. The fallback is gone: an import with no
  resolved identity registers no alias, and uses of it say `cannot resolve alias
'<X>'`, which names the import the author can fix.

  **Upgrade affordances filter by `requires.telo`.** `manifestCompatibility` moves
  the verdict (`yes` / `too-new` / `unreadable` / `unknown`) into the analyzer, where
  the `requires:` grammar already has its single reader; `telo upgrade` now calls it
  rather than carrying its own copy. `@telorun/ide-support` gains the selection rule
  on top — walk candidates newest-first, stop at the first hostable one, report what
  was held back and why — so the editor's Imports view and the VS Code lenses answer
  "which version does this move to" identically. `buildImportUpgrades` takes an
  environment (`listVersions` + `isCompatible`) instead of a bare lookup, so a host
  cannot silently skip the check; one that genuinely cannot read candidate manifests
  passes `uncheckedVersionCompatibility`, which says so. A version that cannot be
  read or reached is never treated as incompatible, and only the telo axis is checked
  in an IDE — an IDE is not the host that will run the manifest.

### Patch Changes

- Updated dependencies [7463386]
- Updated dependencies [321f153]
- Updated dependencies [321f153]
- Updated dependencies [18a5d61]
- Updated dependencies [7463386]
- Updated dependencies [c7fdbd9]
- Updated dependencies [7463386]
- Updated dependencies [321f153]
- Updated dependencies [9ac2b8a]
- Updated dependencies [321f153]
  - @telorun/analyzer@0.63.0

## 0.14.1

### Patch Changes

- Updated dependencies [afb2b05]
  - @telorun/analyzer@0.62.1

## 0.14.0

### Minor Changes

- 17584a7: Rename, as an editor operation: `prepareRename` resolves the symbol under the
  cursor, `buildRename` returns the edit set for it across every file in the
  module. The VS Code extension wires both to <kbd>F2</kbd>.

  **A rename is a refactor, not a fix**, which is why it lives here rather than
  behind a `DiagnosticFix`. A fix is a whole-value replacement for ONE node,
  verified by the diagnostic that produced it; a rename is only correct when every
  reference moves with it, so its unit is the reference graph. Rewriting
  `metadata.name` alone leaves every `!ref`, `resources.<name>` and
  `steps.<name>.result` pointing at a name that no longer exists — a rename offered
  as a quick fix would break the file it claimed to repair.

  Edits are precise sub-spans, not whole scalars. A `!ref` scalar's own AST range
  is its value (the tag excluded), and a CEL identifier's span comes from
  `CelNode.propertyRange` — which the analyzer's node model has carried since it
  was written, commented "for a future rename". So renaming a step inside
  `output: "Username: ${{ steps.readUsername.result.value }}, Password: ${{ … }}"`
  rewrites that one identifier and leaves the rest of the string, including a
  second interpolation, untouched.

  Three renameable surfaces, chosen because their reference set is enumerable from
  the workspace: a resource instance, a `Run` step name, and a `variables:` /
  `secrets:` / `ports:` key. Everything else is an explicit refusal carrying its
  reason, never an empty result — a refusal here usually means the name has too
  many references, which is the opposite of what "nothing to rename" says:

  - An instance in `exports.resources`, or a `Telo.Library`'s declared config key.
    These are the module's public surface, referenced from files the workspace may
    not contain and, for a published consumer, cannot. That is a breaking change to
    version, not an edit to apply, and a rename box that silently shipped one would
    be the worst available framing.
  - A name declared twice in reach — a `with:`-scoped resource shadowing a
    module-level one, two steps in one resource sharing a spelling. References
    resolve to different declarations and no edit set is right for both.
  - A kind name, a module name or an import alias: their references are
    alias-qualified halves of `kind:` / `extends:` / `x-telo-ref` / `exports.kinds`
    values, a materially larger surface that wants its own pass.

  The new name is checked through the analyzer's own `checkName`, so a rename
  cannot introduce a name `telo check` would then reject. A step's edit set is
  document-scoped, because `steps.<name>.result` is readable only inside the
  resource whose body declares the step and a resource is one YAML document — which
  is also what makes two same-named steps in one document the ambiguity to refuse.
  The live buffer always stands in for the current file's snapshot: the graph is
  taken at the last analysis, so edits computed against it would otherwise write
  stale offsets into a file the author has since changed.

  `chainAt` / `flattenChain` / `celChildren` moved out of
  `definition/resolve-cel-target.ts` into a shared `cel-chain.ts` rather than being
  copied. The exhaustive `celChildren` switch is the reason: an unhandled `CelNode`
  variant fails the build there, and a second copy would mean the failure is caught
  for go-to-definition (a missed jump) but not for rename (a reference left
  pointing at the old name).

- 987decd: A slot that holds author-written JSON Schema now says so, instead of being
  declared `type: object` and nothing more. `telo://manifest#/$defs/JsonSchema7`
  (plain data — an `inputType:`, a `status:` block, an API route's
  `request.schema`) and `#/$defs/KindSchema` (a kind's own `schema:`, where the
  `x-telo-*` vocabulary belongs) join the shared fragment set, and the built-in
  `Telo.Definition` / `Telo.Abstract` / `Telo.JsonSchema` slots point at them.

  The gain is that every surface reading a kind schema now knows what lives there:
  completion offers the keyword set from the first key down and recurses into a
  property's own schema, hover has titles and descriptions to show, and a `status:`
  block is checked as a schema at `telo check` — anchored on the offending
  keyword's line — rather than at dispatch. Which vocabulary a slot admits is the
  fragment NAME, read off the derived `x-telo-fragment` stamp: the annotations are
  offered inside a kind's schema and withheld inside a data schema, where they
  would configure a slot that does not exist.

  Wired at the built-in slots only — `Telo.Definition` / `Telo.Abstract`'s
  `schema:` and `status:`, and `Telo.JsonSchema.schema`. A module's own
  schema-valued slots still declare `type: object`: `inputType:` / `outputType:`
  are `x-telo-ref` slots accepting four forms and need an `anyOf` branch rather
  than a replacement, and a slot reached through `x-telo-schema-from` is
  transplanted into the consumer's schema, where a document-local pointer resolves
  against a root that has no such entry.

  These two are the first RECURSIVE fragments, so they are not expanded in place
  like the others — a shape containing itself has no expanded form. A reference is
  rewritten to the document-local `#/$defs/telo:<Name>` pointer with one copy
  hoisted to the root of the schema a validator compiles, which is the only
  reference form the editor's resolver accepts and the one AJV resolves natively.
  The key is reserved rather than plain, so a kind declaring its own
  `$defs: { KindSchema: … }` cannot silently become what every slot pointing at the
  fragment validates against; for the same reason `mergeTypeSchemas` now merges
  `$defs` key-wise like `properties`, since an `extends` child declaring any would
  otherwise erase the parent's hoisted entry. Siblings written beside the `$ref`
  reach the human surfaces but not AJV, which draft-07 makes exclusive; a slot may
  add a title, not narrow the shape.

  Landing the check surfaced an abort that predates it: AJV's `addSchema`
  meta-validates and THROWS, and the throw escaped the whole analyze pass, so one
  author schema carrying `minimum: "3"` ended the run with AJV's unanchored text
  and took every other diagnostic in the file with it. A schema AJV refuses is now
  left unregistered — a `$ref` lookup entry that could not have resolved anyway —
  and reported by the anchored checks that run afterwards.

  The fragment body stays open (`additionalProperties: true`) and carries no
  literal `x-telo-*` property names. Both are load-bearing rather than incidental:
  closing it would reject the next annotation a module invents, and a `properties`
  map holding a key spelled `x-telo-ref` reads to the annotation walkers as an
  annotated node, inventing diagnostics about a slot nobody wrote. The vocabulary
  completion offers therefore lives in the analyzer (`schema-keywords.ts`), on the
  side of the boundary no manifest walk reaches.

### Patch Changes

- Updated dependencies [17584a7]
- Updated dependencies [987decd]
- Updated dependencies [d08c3bd]
  - @telorun/analyzer@0.62.0

## 0.13.3

### Patch Changes

- Updated dependencies [f4efb4b]
  - @telorun/analyzer@0.61.0

## 0.13.2

### Patch Changes

- Updated dependencies [831c0c4]
- Updated dependencies [58bc988]
  - @telorun/analyzer@0.60.0

## 0.13.1

### Patch Changes

- Updated dependencies [ccf56f5]
- Updated dependencies [35e1a58]
  - @telorun/analyzer@0.59.0

## 0.13.0

### Minor Changes

- a434722: Manifest migrations: one registry and one driver for rewriting a legacy
  spelling to the current one.

  Telo rewrote a manifest between parsing it and analyzing it in six places, and
  two different things were tangled there. Most are **normalizations** — sugar
  folded into the internal form, never written back, correctly invisible. A
  growing minority are **migrations**: an old spelling rewritten because published
  artifacts carry it and cannot be edited. Each re-invented the same four things by
  hand — where to walk, how to report without blaming a dependency the author
  cannot fix, how an author is meant to _act_ on the warning, and when the code may
  be deleted. The last two were usually skipped: a deprecation warning told an
  author something was wrong and offered no repair but hand editing.

  Adding a migration is now one JSON file in `analyzer/migrations/`. **An entry
  contains no code** — both what a rule matches and what it patches are data, so
  one file is read identically by every kernel; a predicate expressed in one
  language would mean one artifact is read two ways, invisibly, since a migration
  that succeeds is silent. JSON rather than YAML because it is the only format all
  three runtimes embed with no generation step (Rust `include_str!`, Go
  `//go:embed`, TypeScript `resolveJsonModule` and nothing else).

  - **The patch names what it targets**: `rename-key`, `set-value`, `set-tag`,
    `insert-item`, `remove-entry`. Every operation has a known YAML edit form,
    which is what makes a migration applicable to a _file_ and what lets the driver
    **derive** whether a quick fix exists — read off the verb, never declared, so a
    missing repair is stated rather than silent. A lone `set-value` yields a
    `DiagnosticFix`; anything else says `no quick fix (removes an entry) — run
\`telo migrate\``instead of offering one that would corrupt the file. A
written value must be a scalar, refused when the entry is *read*: the file
applier re-quotes a value in the author's own style at the node's own span,
which has no meaning for a mapping, so accepting one would hide the limitation
until a user ran`telo migrate` and was told, permanently, to fix it by hand.
  - **The matcher's containment is positive and required**: `inKind` names the
    document kinds a rule may touch and `under` the region within them it may
    reach; nothing outside is reachable. `under` is **anchored at the document
    root** — it names top-level keys — which is what makes that claim true rather
    than decorative: a `Telo.Definition`'s `resources:` template body carries other
    kinds' configuration, so a rule matching "any path segment spelled `schema`"
    would reach the very user JSON blob the positive form exists to keep out.
    Walking everything and subtracting cannot be made sound — the set to subtract
    is unbounded, since any kind whose config carries a user JSON blob can hold
    something shaped like the node a rule looks for — and it cannot express the
    guarantee the module surface is promised to carry. Both halves are closed
    vocabularies at every level; an unknown token is refused, `$comment` aside.
    Both gates bound the _walk_ rather than filter its output, so a document no
    rule targets is never walked and a region no rule names is never descended
    into — this runs on the kernel's boot path for every file in the graph.
  - **The phase runs in the loader**, after parse and before both the CEL
    precompile and import desugaring, so a rule only ever matches author-written
    nodes — a synthetic import manifest has no YAML document to edit, would record
    a path the file never had, and shares `variables` / `secrets` by reference with
    the module doc.
  - **Composition is the driver's guarantee**: one pass with the match set frozen
    against the pre-migration tree, rules ordered within an entry, entries
    independent. Idempotency follows from that rather than from every author
    getting it right. A patch that cannot apply in full applies not at all. A
    frozen match reaches through a sequence by index, and an index is not an
    identity, so a match under an array a sibling patch resized is refused rather
    than rewriting the element that patch produced.
  - **Rewrite always, report locally.** Every file in the graph is rewritten, so a
    module published years ago keeps loading; only the entry module's own files
    report, because a published dependency is not the consumer's to fix.
    `LoadedGraph` gains `migrationDiagnostics`, `LoadedFile` gains `migrations`.
  - **Path provenance is in the driver's contract.** Each rewrite records the path
    it matched beside the migrated one, and every downstream diagnostic is mapped
    back through it before its position is resolved — without which a key rename
    would silently downgrade every squiggle on that node to a parent squiggle, and
    let a fix among them write across a parent's span. The general index is by
    FILE, so a diagnostic that names only its file (as many do) and a rewrite in a
    document with no `metadata.name` (every `Telo.Import`) are both reachable;
    resource identity narrows within a file rather than being the only key.
  - **A migration is reported everywhere the manifest is read.** `telo run` warns
    through the kernel logger, alongside the version-hoist warning it already
    emitted — otherwise the one command an author actually uses would be the only
    surface that rewrote their manifest silently. The SDK's `check` seam remaps
    paths like every other consumer, so a module acting on `path` and an editor
    rendering a squiggle never disagree about what a manifest says.
  - **`LoadOptions.migrate`** is a new, opt-in third cache axis beside `compile`
    and `desugarImports`. Every resolved consumer passes it; a round-trip view must
    not, since the editor writes its manifest/YAML pair back on save.
    `ctx.loadModule`'s `LoadOptions` (SDK) gains the same flag.
  - **`telo migrate <paths..>`** applies pending migrations to a file, through
    byte-level splices — comments, indentation, block scalars and quote style are
    preserved, exactly as `telo upgrade`'s rewrite already is. Imported modules are
    left alone. A location whose YAML cannot carry the edit is reported rather than
    silently skipped, since the diagnostic that sent the author here says to run
    this command. Removing a mapping entry that _opens_ a sequence item
    (`- type: string`, the shape a legacy `anyOf` branch takes) splices out to the
    following key instead of deleting the line, which would take the `- ` with it.

  - **The scalar re-quoting rule and the byte-splice loop are one primitive**
    (`yaml-source-edit.ts` in `@telorun/analyzer`, browser-safe), read by the
    migration applier, `@telorun/ide-support`'s quick fix and `telo upgrade`'s pin
    rewrite. Three surfaces now write repairs into the same files; two copies of a
    subtle quoting rule would eventually quote one value two ways and nothing would
    catch it. `@telorun/ide-support` re-exports `renderFixReplacement`,
    `quoteStyleOf` and `isPlainSafe` unchanged.

  **Breaking:** `normalizeRefSlots` is removed from `@telorun/templating`. It
  dropped the legacy scalar `type:` at an `x-telo-ref` slot at every
  schema-compile site, which the shipped `ref-slot-scalar-type` entry now does once
  at load. Keeping both would have left one rewrite with two traversals that match
  different node sets, and it falsified the design's own safety property — a
  consumer who forgot `migrate` behaved identically apart from the missing warning,
  so the entry could not prove the mechanism it demonstrates. Nothing outside this
  repo is known to call it; a manifest still carrying that spelling is repaired by
  the migration on every load, and `telo migrate` fixes the file.

### Patch Changes

- Updated dependencies [a434722]
- Updated dependencies [c8d457b]
  - @telorun/analyzer@0.58.0

## 0.12.0

### Minor Changes

- 55a7bef: Make CEL diagnostics actionable, and let an instant leave an expression.

  cel-js reports one sentence for three unrelated mistakes, and two of the three
  readings actively mislead: `no matching overload for 'startsWith(dyn, string)'`
  names argument types, so the repair looks like a cast when the real fix is
  `key.startsWith('x')`; `no matching overload for 'now()'` reads as wrong arity
  when the function does not exist. Each wrong repair cost a full check cycle and
  landed back on the same message.

  Every call is now classified against the CEL function registry
  (`Environment.getDefinitions()`), which reports call form and parameters for
  cel-js built-ins and Telo's catalog alike. Name existence, call form and arity
  are decided by lookup, so nothing parses cel-js's message text and a cel-js
  version bump cannot silently degrade the classification. New codes:
  `CEL_UNKNOWN_FUNCTION`, `CEL_WRONG_CALL_FORM`, and
  `CEL_NONDETERMINISTIC_IN_COMPILE_FIELD` (a warning: `nowIso()` in an
  `x-telo-eval: compile` field bakes once at load).

  - **Breaking:** `TemplatingEngine.analyze` returns `AnalyzeResult`
    (`{ diagnostics, type?, calls }`) instead of `EngineDiagnostic[]`. The engine
    now owns the type-check, so one expression produces one verdict against one
    environment — previously two passes with two environments let the opaque
    residual survive beside the diagnostic that explained it, and left `${{ }}`
    interpolations chain-validated but never type-checked.
  - **Breaking:** CEL failures no longer report as `SCHEMA_VIOLATION`; the
    residual type error is `CEL_TYPE_ERROR`.
  - **Breaking:** `NormalizedDiagnostic.suggestions` entries are
    `kind: "replace"` (was `"replace-kind"`).
    Diagnostics with a decidable repair stamp a generic `fix` (`{ replacement }`
    — the whole corrected value, with no sub-range) that flows unchanged to CLI
    JSON and IDE CodeActions; `UNDEFINED_KIND`'s suggestion collapses into it.
  - The VS Code extension offers those repairs as quick fixes. `ide-support`
    gains `renderFixReplacement`, which re-quotes a replacement in the style the
    author used: the span a fix replaces is the value node as written, so it
    includes the scalar's quotes (the YAML tag sits outside it), and writing a
    bare CEL expression into a quoted span would unquote text that a `: ` or a
    trailing `#` stops parsing as one scalar. Shared with the Tauri editor so
    both surfaces write a repaired scalar identically. It refuses a multi-line
    span: a block scalar's span covers its `|`/`>-` indicator and its trailing
    newline, so a single-line replacement would delete the break that ended the
    mapping entry and glue the next key onto the value — the quick fix is simply
    not offered there.
  - `telo check -o json` diagnostics gain `resource`, `path` and `fix`.
  - `telo cel functions` lists CEL's own built-ins alongside Telo's catalog,
    grouped by receiver type (appended to the `--json` array as
    `category: "builtin"`, so an existing consumer keeps working). They were
    absent entirely — which is why an author could read that command end to end
    and still call a method as a global, and why every new diagnostic pointing at
    it would otherwise have pointed at a list missing the functions it was about.
  - `CheckDiagnostic` (the SDK's static-analysis seam, `ctx.runtime.check()`) gains
    `resource`, `path` and `fix`, so a module can act on a repair instead of
    recovering it from prose. `path` travels with `fix` because the repair
    replaces the value AT that path — a consumer holding only `line`/`column`
    could not apply it to a parsed manifest.
  - CEL gains `string(timestamp)` (RFC 3339) and `int(timestamp)` (epoch
    seconds), the two conversions cel-go defines and cel-js omits. Without them
    an expiry could be computed and not stored, which is also why three parallel
    encodings of "now" exist.
  - `UNCOVERED_THROW_CODE` reports one diagnostic per `catches:` block naming
    every uncovered code and the handler, instead of one per code.

### Patch Changes

- Updated dependencies [55a7bef]
- Updated dependencies [e801bd2]
  - @telorun/analyzer@0.57.0

## 0.11.3

### Patch Changes

- Updated dependencies [0ea1b8b]
  - @telorun/analyzer@0.56.1

## 0.11.2

### Patch Changes

- Updated dependencies [8cede51]
  - @telorun/analyzer@0.56.0

## 0.11.1

### Patch Changes

- Updated dependencies [2373398]
  - @telorun/analyzer@0.55.0

## 0.11.0

### Minor Changes

- 0938ed4: A reference slot now declares what the declaring resource does with its target,
  and one shared graph answers "what calls what" for every analysis that needs it.

  `x-telo-ref` gains a structured form — `{kind, use, inputs?}` — alongside the
  bare string. `kind` takes one alias-qualified kind or a list of them, replacing
  the `anyOf` wrapping that multi-kind slots used; a schema branch per acceptable
  kind would let `use` disagree with itself, and which kinds are acceptable is a
  property of the target while `use` is a fact about the slot. `use` names when
  control reaches the target relative to the declaring resource's own invocation:
  `schema` (no instance exists), `dependency` (held and read), `call`, `detached`,
  `trigger.inbound`, `trigger.consumer`. It is a set, because one slot can
  dispatch its target more than one way in a single invocation — `Cache.View`
  calls inline on a miss and detached on a background revalidation — and a slot
  whose mode is chosen by configuration declares a map keyed on a sibling field
  (`Lease.Critical` is `call` or `detached` by its `detach:` value), whose
  selector must be statically resolvable.

  A new `Telo.Executable` built-in abstract is the parent of `Telo.Invocable` and
  `Telo.Runnable` — "control can be transferred to this" — collapsing every slot
  that spelled `Invocable | Runnable`. It is a slot constraint, never a lifecycle
  role, so `capability: Telo.Executable` remains invalid; and it never
  cross-constrains `use`, because `Ai.Model` declares `Telo.Provider` while
  exposing entry points by convention, so a nominal rule would reject a correct
  `use: call`. `Telo.Service` stays outside it: a service's `run()` is a lifecycle
  start the kernel dispatches without an ambient scope, and admitting it would
  make every step's `invoke:` accept a service.

  `buildCallGraph` builds one typed graph over two node kinds. Resource nodes
  carry declaration-site identity; step nodes carry name, lexical order, enclosing
  array and nesting parent, and only optionally an edge — a pure `value:` step
  produces a result while referencing nothing, so a graph of reference edges alone
  could not see it. Edges are `(from, slot, to, use)` and the graph is a
  multigraph: the slot path is part of an edge's identity, so `Cache.View` holding
  its `store:` as a dependency and calling its `invoke:` are two distinct edges
  even when both name the same resource. The init-order consumer projects down to
  unique pairs itself, since it is the only one for which that distinction does
  not matter.

  The dependency graph, run-reachability, and the step-invoke check now read that
  graph instead of building private walkers. Two unsound inferences go with them:
  run-reachability had been two independent over-approximations that had to agree
  by coincidence, and the step-invoke check maintained a set of capabilities it
  believed could never be invoked — a set listing `Telo.Provider`, which rejected
  the shipped `Ai.Model` wiring. Capability now decides what a resource can do; it
  no longer decides whether a slot transfers control.

  One accessor reads the annotation for every surface — the analyzer, the kernel's
  Phase-5 injection, the GUI editor's reference picker, and `ide-support`'s
  completions, hover and go-to-definition — because making the annotation
  structured changes how a slot is _recognised_, and four surfaces recognised it
  by string-matching. That fixes two pre-existing divergences: hover never peeled
  `anyOf` branches, so a multi-kind slot showed no reference at all, and
  completion stopped at the first branch, offering only an `Invocable | Runnable`
  slot's invocables.

  The annotation's own validity is enforced (`validate-ref-slots.ts`): an
  unrecognized `use` token, a structured annotation missing `kind` or `use`,
  `anyOf` branches whose uses disagree, and a case-map selector written in CEL
  are diagnostics — a typo would otherwise silently degrade a slot to the legacy
  unannotated reading, and a call graph known only at runtime is not statically
  analyzable. A case-map selector that is omitted takes its schema `default:`,
  so the common spelling (`Lease.Critical` with no `detach:`) resolves statically.

  The graph also discovers refs by value-tree scan (a `!ref` in a structure no
  annotation anticipated is an edge, read conservatively) and descends
  `x-telo-scope` arrays (a `with:`-scoped resource is a node whose own slots are
  walked, scope-local names resolving first). Init order keys on whether a site
  is a Phase-5 injection site — never on node kind — so an Application's inline
  `targets[].invoke` and gated `{ref, when}` entries order boot exactly as
  before.

  `@telorun/templating`'s `normalizeRefSlots` recognises the structured
  annotation (a presence test instead of `typeof === "string"`), so a structured
  slot's stale scalar `type` is dropped the same way a bare-string slot's is.

  The kernel rejects `capability: Telo.Executable` on a definition — it is an
  `x-telo-ref` slot constraint (the parent Telo.Invocable and Telo.Runnable
  extend), not a lifecycle role — with a named error at `create()` instead of an
  anonymous `oneOf` failure; the analyzer reports the same mistake statically as
  `CAPABILITY_NOT_DECLARABLE`.

### Patch Changes

- Updated dependencies [8a9b494]
- Updated dependencies [0938ed4]
  - @telorun/analyzer@0.54.0

## 0.10.1

### Patch Changes

- Updated dependencies [3bd2de9]
  - @telorun/analyzer@0.53.0

## 0.10.0

### Minor Changes

- bd6398e: Upgrading an import from an editor now writes the new version's integrity pin
  instead of dropping it.

  `telo module manifest --json` emits an `integrity` field — the owning
  transport's `manifestHash`, never a hash re-derived from the manifest text,
  since only the transport knows what its own reads verify against. The hub stores
  it per version and serves it from `/module/versions`, so an editor gets the pin
  in the request it already makes and no browser has to speak OCI to produce one.

  In `@telorun/ide-support`, `ModuleVersionLookup` now returns
  `{version, integrity?}` entries, and `buildImportUpgrades` reports two
  categories: imports that are behind (bumped and re-pinned in one edit) and
  imports at the newest version carrying no pin (pinned in place, matching
  `telo upgrade`'s `ensurePinned`). Pins are written in the shape the author
  wrote — a scalar shorthand takes a `#sha256-…` fragment, an object-form
  `integrity:` has its value replaced — which also lets a flow-style
  `{source: …, integrity: …}` entry be re-pointed instead of skipped. With no pin
  available for the target version the previous behaviour is unchanged: the
  version is bumped, the stale pin removed, and the host told to say so.

  A pin arriving over the network is spliced into the author's YAML, so it is
  validated before it is written: `@telorun/analyzer` exports
  `isCanonicalIntegrity`, and a value that is not `sha256-<43 base64url chars>`
  is treated as no pin rather than written through — a malformed one would
  corrupt the manifest, which is the one failure install-time verification cannot
  catch. `parseModuleVersions` (also new, in `@telorun/ide-support`) is the single
  reader for the route's body, so a host no longer hand-rolls the parse.

### Patch Changes

- Updated dependencies [bd6398e]
- Updated dependencies [f94ff85]
- Updated dependencies [0bbbc3f]
  - @telorun/analyzer@0.52.0

## 0.9.0

### Minor Changes

- c28ee72: Present OCI as the primary module ref form in CLI help and docs. `telo module`'s
  `<ref>` help text now leads with `oci://host/repo@1.2.0` instead of a `std/`
  registry ref; the bare `<namespace>/<name>@<version>` form still resolves and is
  still listed. No behavioural change — help and comment text only.
- 424aacf: Go to definition now covers kinds and CEL scope variables, not just `!ref`.

  `buildDefinition` dispatches on what the cursor sits in rather than on the field
  it happens to be under, so three symbol classes navigate:

  - **Alias-qualified kinds** (`kind: Http.Server`, `extends:`, `x-telo-ref`) jump
    to the `Telo.Definition` / `Telo.Abstract` that registers the kind, following
    `exports.kinds` re-exports to the owning module the way the kernel resolves
    the kind at runtime. `Self.<Kind>` stays in the declaring module; a
    `Telo.<Kind>` built-in has no manifest and resolves to nothing.
  - **CEL identifiers** — `variables` / `secrets` / `ports` jump to their block on
    the module doc and their member to that block's entry (`variables.port` →
    `variables:` then `port:`); `resources.<name>` and `resources.<Alias>.<name>`
    go through the same instance lookup a `!ref` uses. A chain nested inside a
    call or operand resolves too.
  - The **alias half** of any qualified value — a kind's or a `!ref`'s — jumps to
    the `imports:` entry that declares it, so `Http` and `Server` in
    `kind: Http.Server` are separately navigable.

  Signature and return shape are unchanged, so hosts pick this up without edits.

  The export gate is resolved through the analyzer's own `resolveExportedKinds`
  fixpoint and `parseExportEntry` rather than a local walk, so navigation cannot
  disagree with `telo check` about what an import exposes: `exports.kinds: []`
  gates everything while an absent block gates nothing, a kind re-exported from an
  ungated module resolves straight to it, and `exports.resources` is strict — it
  has no permissive default, so an instance the target does not export navigates
  nowhere instead of pointing at wiring the kernel refuses to resolve.

  `@telorun/analyzer` gains `CelParseError`, thrown by `CelSegment.ast()` when a
  CEL body doesn't parse. A consumer that wants to be lenient about an expression
  the author is still writing can now catch that specifically, rather than a bare
  `catch` that would also hide a defect in the AST wrapper. The third-party
  parser's own error type stays internal, exactly as its AST type does.

### Patch Changes

- Updated dependencies [424aacf]
  - @telorun/analyzer@0.51.0

## 0.8.0

### Minor Changes

- 3e9f802: Surface outdated `imports:` entries in the IDE, the way the telo editor's Imports view already does.

  `@telorun/analyzer` gains `newestModuleVersion(versions, { includePrerelease })` beside `isNewerModuleVersion`. Both halves of an upgrade check have to come from one rule: a host that decides "behind" through the shared ordering but reads "latest" off the head of a version list is answering with whatever order its index happened to return. For a module whose newest tag is a prerelease, list-order said the import was behind while the ordering rule said it was current — the same manifest against the same hub, two answers. Unparseable tags (an OCI digest, a moving `latest`) are dropped rather than ordered, and prereleases are excluded unless asked for, matching `telo upgrade`'s default. The editor's Imports view now derives its "latest" through it, so its badge no longer offers `-rc` builds as automatic upgrade targets; the per-import dropdown still lists every version for a deliberate pick.

  `@telorun/ide-support` gains `buildImportUpgrades(text, listVersions, docs?)` — a host-neutral builder that locates every `imports:` entry of a module document, asks a caller-supplied `ModuleVersionLookup` for each distinct base ref's versions, and returns the source edits that re-point the ones that are behind. Both authored shapes are handled: for the object form the now-stale `integrity:` line is deleted alongside the source rewrite, because the pin hashes the `telo.yaml` of the version being replaced and carrying it forward would turn the next install into a tamper error. An entry whose pin shares a line with other fields is reported as a skip — carrying its anchor and versions, so a host renders it in place of the upgrade affordance rather than showing nothing for an import that is behind.

  The VS Code extension renders it as CodeLenses: a summary lens on the `imports:` key (`2 imports outdated · Upgrade all`), a per-entry lens (`↑ 0.9.0 → 1.0.0`), and a warning lens for a skip. Version lists come from the hub, memoized so lens resolution stays off the keystroke path — failures are memoized too, on a shorter clock, or an unreachable hub would fire a request per base ref on every keystroke. A click that changes nothing now says which of the three reasons applied: a lookup that failed, a skip that named a reason, or genuinely current. Hub failures go to a new `Telo` output channel, reachable from the failure notification. New setting `telo.importUpgrades.enabled` turns the feature and its hub traffic off; new command `Telo: Check Imports for Updates` drops the memo and re-checks.

  `@telorun/cli` drops its private copy of the module-kind list in favour of the analyzer's `isModuleKind`.

### Patch Changes

- Updated dependencies [e52a2bf]
- Updated dependencies [3e9f802]
  - @telorun/analyzer@0.50.0

## 0.7.10

### Patch Changes

- 89ffea7: `telo run` points a manifest error at its line again, exactly as `telo check` does.

  A failure the kernel raises from static analysis converted the analyzer's diagnostics into `RuntimeDiagnostic`s while dropping their `data` — the file, the field path within it, and the owning resource. That is precisely what `findPositions` resolves a position from, so the CLI had nothing left to locate and printed the message alone. The same manifest checked with `telo check` still named the line, which made the two commands disagree about the same error.

  `RuntimeDiagnostic` gains `origin` (`DiagnosticOrigin`: `filePath`, field `path`, `resource`, and the diagnostic's own `range`), carried through verbatim so a renderer resolves `file:line:col` against the loaded graph rather than re-parsing a rendered message. `range` is what locates a failure with no field path to look up: a YAML parse error knows where the syntax broke but has no parsed tree to index.

  All four raise sites now go through one mapper (`static-analysis-diagnostics.ts`, sibling of the init-failure one): the pre-flight validation pass, Phase-3 reference resolution, YAML parse failures, and major-version conflicts. The last two used to flatten their diagnostics into a joined message string, so a syntax error and a bad `imports:` pin were the two failures `run` could not locate at all. Their `error.message` is unchanged for consumers that only read it. The loaded graph is now recorded before the parse-failure throw, since that is the failure that most needs to name a line.

  The position itself comes from `resolveRange`, the rule the VS Code extension already uses, rather than a third copy of it in the CLI: it walks parent paths when the exact field path is absent from the index (an `imports.<alias>` conflict lands on the import entry) and prefers an entry's key over its value. `resolveRange` now takes just the position half of a `DiagnosticContext`, so a caller holding only a located file does not have to invent an `AnalysisRegistry` to reuse it. A located static failure renders byte-identically under `run` and `check`. A diagnostic nothing can locate falls back to naming the resource rather than pointing at line 1 — a wrong line sends the reader somewhere the error is not. Runtime failures are unchanged: they are pinned to a resource, not to a spot in the YAML, and keep the kind + name form.

- Updated dependencies [15acf14]
  - @telorun/analyzer@0.49.1

## 0.7.9

### Patch Changes

- Updated dependencies [2ee3598]
  - @telorun/analyzer@0.49.0

## 0.7.8

### Patch Changes

- Updated dependencies [d23de89]
  - @telorun/analyzer@0.48.0

## 0.7.7

### Patch Changes

- Updated dependencies [6376a66]
- Updated dependencies [6376a66]
  - @telorun/analyzer@0.47.0

## 0.7.6

### Patch Changes

- Updated dependencies [8353d0e]
  - @telorun/analyzer@0.46.0

## 0.7.5

### Patch Changes

- Updated dependencies [3729559]
  - @telorun/analyzer@0.45.0

## 0.7.4

### Patch Changes

- Updated dependencies [f3b044d]
  - @telorun/analyzer@0.44.0

## 0.7.3

### Patch Changes

- Updated dependencies [adc8459]
  - @telorun/analyzer@0.43.0

## 0.7.2

### Patch Changes

- Updated dependencies [de6c2aa]
  - @telorun/analyzer@0.42.0

## 0.7.1

### Patch Changes

- @telorun/analyzer@0.41.1

## 0.7.0

### Minor Changes

- 0c1c8fd: IDE completion is now driven by a read-only AST instead of line/regex/indent
  heuristics, and accepting a completion replaces the whole existing node.

  **Analyzer — read-only AST substrate.** The analyzer owns its own `yaml`-free
  node model (`AstNode` / `AstMap` / `AstSeq` / `AstScalar` / `AstPair` /
  `AstDocument`, via `parseToAst` / `documentToAst`) and a matching read-only CEL
  tree (`CelNode`, `CelSegment`, `wrapCelAst`, `buildCelSegments`), so no
  third-party AST type leaks through the public surface. `buildPositionIndex` /
  `buildDocumentPositions` now take `AstDocument` (was `yaml.Document`), and
  `LoadedFile` gains `astDocuments` — the read-only view built from the same
  parse — while `documents` stays `yaml.Document[]` for the editor's mutable
  model. `celSegments()` locates `${{ }}` / `!cel` regions in document offsets and
  parses CEL lazily; open (unclosed `${{`) regions are recovered too.

  **ide-support — AST-driven context + whole-node replacement.** `detectContext`
  resolves the cursor against the AST (`resolveNodeAtPosition`): structure comes
  from the parsed tree, and the cursor column only places empty-space key
  positions. `CompletionResult.replaceFromColumn` is replaced by `replaceRange`
  (the full source span of the value), so `kind: Sql.Co|nnection` + accept
  overwrites the whole `Sql.Connection` scalar instead of leaving a `nnection`
  suffix. Prop-key completion now works inside inline resources: a key position inside
  `mount: { kind: Crud.Resource, … }` is completed against `Crud.Resource`'s own
  schema (nearest enclosing `kind:`, path made relative to it) instead of the
  outer ref slot's `{kind, name}` shape.

  `buildCompletions` / `detectContext` accept an optional pre-parsed
  `AstDocument[]`; hosts thread the analyzer's parse in (guarded by text
  identity), falling back to a local parse otherwise.

- 2e1bb5c: Add `buildHover`, `buildSemanticTokens`, and `buildDefinition` to the
  host-agnostic IDE surface, mirroring `buildCompletions`.

  **Hover.** `buildHover(text, line, character, registry, docs?)` resolves the
  cursor with the same `resolveNodeAtPosition` machinery as completion and returns
  a `HoverResult` (markdown + source range): a `kind:` value renders the
  definition's module, capability, schema title/description, and input/output
  types; a prop key or field value renders that field's schema `description`,
  `type`, `enum`, `default`, and `x-telo-ref` constraint; a structural root key
  (`imports`, `targets`, `variables`, …) falls back to built-in docs.

  **Semantic tokens.** `buildSemanticTokens(text, registry, docs?)` returns
  registry-aware `SemanticToken`s — a `kind:` value that resolves to a known
  definition is a `type`, a `capability:` value is an `interface`, and a `!ref`
  target is a `variable` (colored from the AST because a `!ref` after a `key:` is
  claimed by the bundled YAML grammar before a TextMate pattern can reach it); an
  unresolved kind gets no token, pairing with the analyzer's `UNDEFINED_KIND`
  diagnostic. `SEMANTIC_TOKEN_LEGEND` is exported for hosts to register against a
  stock legend.

  **Go to definition.** `buildDefinition(text, line, character, graph, currentFilePath, docs?)`
  resolves the `!ref` under the cursor to its target resource's definition,
  returning a `DefinitionResult` (`{ uri, range }` at the target's `metadata.name`).
  It mirrors the `resolveRefSentinels` grammar — a bare name or `Self.name` is a
  local resource in the current module; `Alias.name` is an exported instance of the
  module the import points at, resolved through the graph's `importEdges`. The VS
  Code extension registers a `DefinitionProvider` (ctrl/cmd-click) backed by it,
  caching the `LoadedGraph` per file for the cross-module lookup.

### Patch Changes

- Updated dependencies [0c1c8fd]
  - @telorun/analyzer@0.41.0

## 0.6.0

### Minor Changes

- bdc21e9: Import-source autocomplete is now federated and ref-keyed: the
  `IdeEnvironmentAdapter` speaks the telo hub's `/refs` (fuzzy ref search) and
  `/module/versions` verbs instead of a single registry's `namespace/name` API.

  `searchRegistry` / `listRegistryVersions` are replaced by `searchRefs(query)`
  (returning `HubRef { ref, latestVersion, description? }`) and
  `listVersionsForRef(ref)` — an OCI module has no addressable `namespace/name`,
  so completion is keyed on the location ref. `importSourceCompletions` routes a
  bare word or an `oci://…` prefix to hub ref search (passing the whole prefix as
  the query, which fixes the prior `oci://` fall-through that mangled `//ghcr.io/…`
  into the registry query) and a `<ref>@<partial>` prefix to the ref's version
  list. `RegistryModule` is removed from the public types.

  Hosts (`@telorun/editor`, `@telorun/vscode-extension`) implement the ref-keyed
  adapter against their configured hub, mirroring the CLI's
  `TELO_HUB_URL` / `--hub-url` convention (default `https://telo.sh`).

  Completion labels show the `org/name@version` tail (`telorun/console@1.2.3`)
  rather than the full `oci://ghcr.io/…` ref, so the interesting part isn't
  truncated behind the transport/host boilerplate; the full ref moves to the item
  detail and is still what gets inserted. Version completions show just the
  version.

## 0.5.0

### Minor Changes

- 6418e2a: Surface broken `imports:` sources as structured diagnostics through one shared
  code path, so every host reports them identically.

  Import-resolution failures were collected into `LoadedGraph.errors` as raw
  `Error`s with no diagnostic code. Each host assembled its own diagnostic list
  from the graph, and they drifted: the CLI re-threw the first error as a bare
  message, while the VS Code extension dropped the channel entirely — a manifest
  with an unresolvable import showed **no** in-editor diagnostic.

  The channels split cleanly across two layers:

  - The analyzer owns the raw conversion: `importResolutionDiagnostics(graph)`
    turns `graph.errors` into coded `AnalysisDiagnostic`s — `INVALID_IMPORT_SOURCE`
    for a source no transport can ever resolve (e.g. `not-found@whatever`) and
    `IMPORT_UNRESOLVED` for a well-formed ref that failed to fetch (404, missing
    file). Each adopts the `{ filePath, path: "imports.<alias>" }` shape
    version-reconciliation diagnostics already use, so the shared `findPositions` /
    `resolveRange` routing anchors them on the offending import line with no
    host-specific code.
  - `@telorun/ide-support` owns the presentation policy:
    `assembleGraphDiagnostics(graph, analysis)` folds parse, version, import, and
    static analysis into one list and partitions out the cascade that would bury
    the real cause — the analysis diagnostics of any file that failed to parse
    **or** whose import failed to resolve (both have unreliable kind resolution).
    It returns `{ diagnostics, suppressed }`: hosts surface `diagnostics` and may
    render `suppressed` dimmed. The compromised-file set is exposed on its own as
    `compromisedFiles(graph)` so the multi-closure telo-editor applies the exact
    same policy the single-closure VS Code host does — the two show identical
    info. The CLI, VS Code extension, and telo-editor all route through this one
    source, so a channel can never again be surfaced by some hosts and forgotten
    by others.

  `GraphLoadError` gains `alias`, `source` (the author-written import string), and
  `sourceLine` to support precise anchoring and messages that quote what the
  author wrote rather than a resolved `file://` URL.

  `telo check` now renders import-resolution failures as coded diagnostics
  alongside everything else — with a file:line:col and code — instead of throwing
  the first as an uncoded message, and suppresses the secondary kind-resolution
  cascade a broken import would otherwise trigger.

### Patch Changes

- Updated dependencies [6418e2a]
  - @telorun/analyzer@0.40.0

## 0.4.45

### Patch Changes

- Updated dependencies [c1fef72]
  - @telorun/analyzer@0.39.0

## 0.4.44

### Patch Changes

- Updated dependencies [0368e6f]
- Updated dependencies [8af345f]
  - @telorun/analyzer@0.38.0

## 0.4.43

### Patch Changes

- Updated dependencies [ec524cd]
  - @telorun/analyzer@0.37.0

## 0.4.42

### Patch Changes

- Updated dependencies [bd4f3ac]
  - @telorun/analyzer@0.36.0

## 0.4.41

### Patch Changes

- Updated dependencies [56c810b]
- Updated dependencies [d88a397]
  - @telorun/analyzer@0.35.0

## 0.4.40

### Patch Changes

- Updated dependencies [cd3ec0b]
  - @telorun/analyzer@0.34.1

## 0.4.39

### Patch Changes

- Updated dependencies [8c24da2]
  - @telorun/analyzer@0.34.0

## 0.4.38

### Patch Changes

- Updated dependencies [3961e35]
- Updated dependencies [b5a325f]
- Updated dependencies [9a92bf1]
  - @telorun/analyzer@0.33.0

## 0.4.37

### Patch Changes

- Updated dependencies [2ff9027]
  - @telorun/analyzer@0.32.0

## 0.4.36

### Patch Changes

- Updated dependencies [36af5f5]
  - @telorun/analyzer@0.31.0

## 0.4.35

### Patch Changes

- Updated dependencies [5dd71ee]
  - @telorun/analyzer@0.30.1

## 0.4.34

### Patch Changes

- Updated dependencies [2d9323c]
- Updated dependencies [4e5d861]
  - @telorun/analyzer@0.30.0

## 0.4.33

### Patch Changes

- Updated dependencies [ebca26a]
  - @telorun/analyzer@0.29.0

## 0.4.32

### Patch Changes

- Updated dependencies [a9ac4ba]
  - @telorun/analyzer@0.28.1

## 0.4.31

### Patch Changes

- Updated dependencies [5ea5ff3]
- Updated dependencies [5ea5ff3]
  - @telorun/analyzer@0.28.0

## 0.4.30

### Patch Changes

- Updated dependencies [dded615]
  - @telorun/analyzer@0.27.0

## 0.4.29

### Patch Changes

- Updated dependencies [12f6d6f]
  - @telorun/analyzer@0.26.0

## 0.4.28

### Patch Changes

- Updated dependencies [d7fda97]
  - @telorun/analyzer@0.25.0

## 0.4.27

### Patch Changes

- @telorun/analyzer@0.24.1

## 0.4.26

### Patch Changes

- Updated dependencies [aaa760d]
  - @telorun/analyzer@0.24.0

## 0.4.25

### Patch Changes

- Updated dependencies [d59e847]
  - @telorun/analyzer@0.23.2

## 0.4.24

### Patch Changes

- Updated dependencies [5973024]
  - @telorun/analyzer@0.23.1

## 0.4.23

### Patch Changes

- Updated dependencies [c89e79b]
- Updated dependencies [4794671]
  - @telorun/analyzer@0.23.0

## 0.4.22

### Patch Changes

- Updated dependencies [ee8926f]
  - @telorun/analyzer@0.22.0

## 0.4.21

### Patch Changes

- Updated dependencies [8586b39]
- Updated dependencies [2292a84]
  - @telorun/analyzer@0.21.0

## 0.4.20

### Patch Changes

- Updated dependencies [06cfcbf]
  - @telorun/analyzer@0.20.0

## 0.4.19

### Patch Changes

- @telorun/analyzer@0.19.1

## 0.4.18

### Patch Changes

- Updated dependencies [81ebf47]
- Updated dependencies [ea57e10]
- Updated dependencies [81ebf47]
  - @telorun/analyzer@0.19.0

## 0.4.17

### Patch Changes

- Updated dependencies [d2294de]
  - @telorun/analyzer@0.18.0

## 0.4.16

### Patch Changes

- Updated dependencies [69a0a8d]
  - @telorun/analyzer@0.17.0

## 0.4.15

### Patch Changes

- 0505e9b: cli + ide-support: operate on the inline `imports:` map instead of standalone `Telo.Import` documents

  `telo upgrade` and `telo publish` now read and rewrite import sources from the
  `imports:` map on the `Telo.Application` / `Telo.Library` doc, covering both the
  scalar shorthand (`Alias: <src>`) and the object form (`Alias: { source: <src>, … }`).
  Standalone `Telo.Import` document handling is dropped from both commands. `upgrade`
  keeps its byte-level splice (quote style, comments, and folded block scalars are
  preserved); `publish` canonicalizes relative `imports:` sources to
  `<namespace>/<name>@<version>` and now loads the pre-flight analysis graph with
  `desugarImports` so inline imports resolve during static validation. `telo install`
  likewise loads its graph with `desugarImports`, so transitive inline imports are
  discovered, cached, and analyzed.

  ide-support source autocomplete fires on `imports:` entries (scalar value or the
  `source:` under the object form), gated on the enclosing path so unrelated `source:`
  fields never trigger it. `Telo.Import` is removed from the no-registry kind
  completion fallback.

## 0.4.14

### Patch Changes

- Updated dependencies [c1432a6]
  - @telorun/analyzer@0.16.1

## 0.4.13

### Patch Changes

- Updated dependencies [0cd36a1]
  - @telorun/analyzer@0.16.0

## 0.4.12

### Patch Changes

- Updated dependencies [55b4ec5]
- Updated dependencies [adc248b]
  - @telorun/analyzer@0.15.0

## 0.4.11

### Patch Changes

- Updated dependencies [ae0bf77]
- Updated dependencies [222b3d6]
  - @telorun/analyzer@1.0.0

## 0.4.10

### Patch Changes

- Updated dependencies [bfe4967]
- Updated dependencies [1c37ee1]
  - @telorun/analyzer@0.13.0

## 0.4.9

### Patch Changes

- Updated dependencies [6ce1a52]
- Updated dependencies [6ce1a52]
  - @telorun/analyzer@0.12.1

## 0.4.8

### Patch Changes

- Updated dependencies [c0129c0]
  - @telorun/analyzer@1.5.0

## 0.4.7

### Patch Changes

- Updated dependencies [0331069]
  - @telorun/analyzer@1.4.0

## 0.4.6

### Patch Changes

- Updated dependencies [77c1c86]
- Updated dependencies [7889023]
  - @telorun/analyzer@1.3.0

## 0.4.5

### Patch Changes

- Updated dependencies [f3e5fbc]
- Updated dependencies [f3e5fbc]
  - @telorun/analyzer@1.2.0

## 0.4.4

### Patch Changes

- 39aef08: `Telo.Application` accepts `variables:` / `secrets:` with per-field `env:` mapping; values resolve at `kernel.load()` into the root `variables.X` / `secrets.X` CEL scope before any controller or import initialises. `type:` supports `string | integer | number | boolean | object | array` — object and array values are JSON-decoded from a single env var. Coercion / schema / missing-required failures aggregate into one `ERR_MANIFEST_VALIDATION_FAILED` at load.

  `Telo.Library` variables / secrets remain pure JSON Schema property maps. An `env:` key on a Library entry is now rejected at load time with a `LIBRARY_ENV_KEY_REJECTED` diagnostic that explains importers must supply the value.

  The Telo editor's Deployment tab now renders the Application's declared environment contract above the free-form env vars list, so authors see exactly which env vars the manifest binds. The tab still drives the existing Run feature's env wiring — no manifest mutation.

  `Config.Env` is deprecated in favour of the new Application-level shape. The kind continues to work; the controller logs a deprecation notice at init and the docs page is marked deprecated. Migrating consumers is recommended but not forced.

  Diagnostics that target a missing child property now squiggle just the parent key identifier instead of the whole value block. `buildPositionIndex` additionally records map keys under the `@key:<path>` namespace, and the IDE range resolver prefers that key range when the leaf path isn't indexed.

- Updated dependencies [39aef08]
  - @telorun/analyzer@1.1.0

## 0.4.3

### Patch Changes

- e411584: Completion now works inside `x-telo-ref` slots. Two missing pieces of context made VS Code silent (and the editor app, by extension) when the cursor was inside a slot like `routes[].handler` or `steps[].invoke`:

  - **`navigateSchema` didn't peel `anyOf` / `oneOf`.** Library schemas place the slot's object form inside a combinator branch (`anyOf: [{type: string}, {type: object, properties: {kind, name, inputs}}]`), so the navigated leaf had no `.properties` of its own and `propKeyCompletions` returned nothing. The walker now traverses combinator branches at every step and, at the leaf, unions every branch's `properties` into a synthetic node (intersecting `required`). `lookupRefConstraint` is exported alongside so callers can still see `x-telo-ref` declared next to the combinator.
  - **`detectContext` didn't recognize indented `kind:` lines.** The regex was anchored to column 0 and would only fire for top-level `kind:`. A nested `kind:` inside an inline-resource shape fell through to prop-key completion which suggested it as a key, not a value. Indented `kind:` now returns a `{type: "kind", docKind, yamlPath}` context, `buildYamlPath` descends transparently through `- ` list-item markers so the array's parent key joins the path, and `buildCompletions` calls a new `AnalysisRegistry.userFacingKindsForRef(refString)` to filter the kind list to the definitions that satisfy the slot's `x-telo-ref` (abstract: implementations; concrete: itself). Falls back to the unfiltered list when the slot has no constraint or the ref can't be resolved.
  - **Completion went silent when the cursor sat on an existing property name.** `|version:`, `ver|sion:`, and `version|:` all returned nothing because `isKeyLine` only matched lines that were a bare key (no value), and `extractKeysAtIndent` was self-filtering — `version` ended up in `existingKeys` and got removed from suggestions. The key-line check now fires whenever the cursor is on the key portion of `key: value` (cursor column ≤ colon position), and the existing-keys extractors take a `skipLine` parameter so the cursor's own line is excluded from the "already present" set. Sibling keys on other lines stay filtered as before.
  - **`kind:` line treated as a value slot even when the cursor was on the key.** The detection ignored cursor position and returned `{type: "kind"}` for any cursor column on a `kind: …` line, so `|kind: Sql.Query` and `ki|nd: Sql.Query` both showed resource-kind values instead of suggesting `kind` itself. The check now respects the colon: cursor at or before the `:` falls through to prop-key completion (key-editing); cursor past `: ` triggers value completion. Mirrors the rule used for the rest of the key-line logic.
  - **`kind` / `metadata` were filtered out of root-level prop-key completion unconditionally.** A blanket `if (yamlPath.length === 0 && (prop === "kind" || prop === "metadata")) continue;` hid these even when the cursor was on the very line that owned them — so cursoring on `|metadata:` gave no suggestion to autocomplete the key. The filter is now removed; deduplication is handled by `existingKeys` (which the previous bullet's `skipLine` already excludes the cursor's own line from), so fresh docs still see `kind` / `metadata` on a blank line and existing docs don't see duplicates of keys that live elsewhere.
  - **`buildYamlPath` lost descent through `- key:` list-item headers.** When the cursor sat inside e.g. `routes[].request.method`, the walker stopped at `routes:` and missed `request`, so completion drew from the array-item schema instead of `request`'s. The list-item branch now inspects the post-dash key: when the cursor's current target indent is greater than the key's column, the descent goes through that key (`request` joins the path); when the indents match, the key is a sibling of the cursor's branch (e.g. `handler:` peer of `request:`) and is correctly skipped. `inferIndentForBlankLine` also defers to `character` when the line has whitespace — VS Code parks the cursor at the end of the indent on Enter, so the cursor's column already tells us where the user means to type.

  `packages/ide-support` gained a vitest suite (`tests/completion-anyOf.test.ts`, `tests/completion-build.test.ts`) covering every fix end-to-end.

- Updated dependencies [849f57a]
- Updated dependencies [e411584]
- Updated dependencies [e411584]
- Updated dependencies [be79957]
  - @telorun/analyzer@1.0.0

## 0.4.2

### Patch Changes

- Updated dependencies [0f80fc5]
  - @telorun/analyzer@0.11.0

## 0.4.1

### Patch Changes

- @telorun/analyzer@0.10.1

## 0.4.0

### Minor Changes

- d9df589: Add autocomplete for the `source:` field of `Telo.Import`. Hosts implement a new `IdeEnvironmentAdapter` interface to supply filesystem reads and registry HTTP calls; `buildCompletions` is now async and routes a new `field-value` context to a path/registry/version branch. Completions carry an optional `replaceFromColumn` and `filterText` so hosts can replace the full typed value (paths and `namespace/name@version` ids contain `/` and `@`, which the editor's default word boundary won't cross).

### Patch Changes

- Updated dependencies [65647e0]
  - @telorun/analyzer@0.10.0

## 0.3.0

### Minor Changes

- 5c49834: Loader returns the canonical load result; editor stops re-parsing.

  The analyzer's `Loader` now produces a single `LoadedFile` / `LoadedModule` / `LoadedGraph` that carries text, parsed `yaml.Document` ASTs, manifests, position metadata, and canonical identity together. Hosts consume the same parse — the editor no longer runs a parallel YAML pipeline, the VS Code extension and CLI no longer read positions from non-enumerable manifest metadata, and the kernel uses the same primitive for static analysis and runtime entry loads.

  **Breaking changes** in `@telorun/analyzer`. The deprecated methods are removed in this release rather than kept as shims:

  - `Loader.loadModule(url, opts)` now returns `LoadedModule` (was `ResourceManifest[]`).
  - `Loader.loadModuleGraph` removed — use `loadGraph` + `flattenForAnalyzer`.
  - `Loader.loadManifests` removed — use `loadGraph` + `flattenForAnalyzer`.
  - `Loader.loadModuleForFile` legacy shape removed; the replacement is `loadGraphForFile(url) → { graph, ownerUrl } | null`.
  - `attachPositionIndex` (the non-enumerable-metadata helper) removed; positions live on `LoadedFile.positions` and consumers look them up via `findPositions(graph, …)` from `@telorun/ide-support`.
  - `LoadedGraph.importEdges` is now `Map<string, Map<string, ImportEdge>>` carrying `{targetSource, targetModuleName, targetNamespace}` rather than a bare target URL — `flattenForAnalyzer` reads library identity off the edge directly instead of re-deriving from manifest metadata.

  **New surface**:

  - `parseLoadedFile(source, requestedUrl, text, opts?)` — pure, I/O-free parse primitive shared between the editor's source-view debounce and the loader's `read()` post-processing.
  - `Loader.loadFile(url, opts?)`, `Loader.loadGraph(entry, opts?)`, `Loader.loadGraphForFile(fileUrl)` — new methods returning the canonical types.
  - `flattenForAnalyzer(graph)` and `flattenLoadedModule(mod)` — produce the flat `ResourceManifest[]` `analyze()` consumes (graph-wide vs. single-module).
  - `@telorun/ide-support`: `findPositions(graph, diagnosticData)` returns `{file, positionIndex?, sourceLine?}` and replaces every host's hand-rolled "look up the file owning this diagnostic + its positions" loops.

  **Internal effects**:

  - `@telorun/cli`: migrated `check`, `install`, and `publish` to the new API; `formatAnalysisDiagnostics` takes a `LoadedGraph`.
  - `@telorun/kernel`: the kernel's facade methods (`loadModule`, `loadManifests`) preserve their `ResourceManifest[]` API so module controllers don't need to migrate; internally they project from the new types via `flattenForAnalyzer` / `flattenLoadedModule`.
  - The editor's `ModuleDocument` collapses to `{filePath, loaded: LoadedFile, dirty: boolean}`; the previous parallel `parseModuleDocument` pipeline (`text` / `docs` / `loadedJson` / `parseError` snapshots, in-memory adapter, chained adapter, populate/collect-partial passes, `mergeSubGraph`) is gone. Source-view edits and form edits both flow through `parseLoadedFile`; saves re-parse the just-written text to refresh the load-time snapshot.

### Patch Changes

- 50ae578: Unify diagnostic position resolution so the Telo Editor and the VS Code extension report the same line/column for every analyzer diagnostic.

  Previously, the editor's in-memory YAML pipeline projected manifests via `doc.toJSON()` and never stamped `positionIndex` / `sourceLine` onto `metadata`. With those fallbacks missing, `normalizeDiagnostic` collapsed every analyzer diagnostic to `(0,0)` — every squiggle landed on line 1 of the file, regardless of the actual problem location. The VS Code extension didn't have this issue because it goes through `Loader.loadModuleForFile`, which stamps the metadata as a side effect of reading from disk.

  - `@telorun/analyzer`: extract the position-stamping helpers (`buildPositionIndex`, `documentLineOffsets`, `buildLineOffsets`, plus `buildDocumentPositions` / `attachPositionIndex` composers) out of the private bowels of `manifest-loader.ts` and export them. `Loader` itself now consumes the same exported helpers, so editor frontends that parse YAML in-memory can produce identically-stamped manifests without duplicating the offset / AST-walk logic.
  - `@telorun/ide-support`: `NormalizedDiagnostic` now carries the original `data` field through normalization. Editor UIs (popovers, "at &lt;path&gt;" hints, future CodeAction wiring) can read the analyzer's stamps from a single normalized shape instead of holding a raw `AnalysisDiagnostic` alongside.

- Updated dependencies [07c881a]
- Updated dependencies [5c49834]
- Updated dependencies [50ae578]
  - @telorun/analyzer@0.9.0

## 0.2.7

### Patch Changes

- Updated dependencies [30bcfef]
  - @telorun/analyzer@0.8.1

## 0.2.6

### Patch Changes

- Updated dependencies [88e5cb4]
- Updated dependencies [88e5cb4]
  - @telorun/analyzer@0.8.0

## 0.2.5

### Patch Changes

- Updated dependencies [019c62a]
  - @telorun/analyzer@0.7.0

## 0.2.4

### Patch Changes

- Updated dependencies [40ae3ea]
- Updated dependencies [0335074]
  - @telorun/analyzer@0.6.1

## 0.2.3

### Patch Changes

- Updated dependencies [b62e535]
  - @telorun/analyzer@0.6.0

## 0.2.2

### Patch Changes

- Updated dependencies [2e0ad31]
  - @telorun/analyzer@0.5.0

## 0.2.1

### Patch Changes

- Updated dependencies [80c3c03]
- Updated dependencies [f76dd0f]
- Updated dependencies [fc4a562]
  - @telorun/analyzer@0.4.0

## 0.2.0

### Minor Changes

- c97da42: New package. Editor-host-agnostic IDE support for Telo manifests: `buildCompletions(text, line, character, registry)` for completion providers and `normalizeDiagnostic(diag, ctx)` for converting analyzer diagnostics into a host-ready shape with resolved range, severity, and structured `{ kind: "replace-kind", replacement }` suggestions derived from `data.suggestedKind`. Intended to be consumed by both the VS Code extension and the telo-editor Monaco source tab.

### Patch Changes

- Updated dependencies [e35e2ee]
- Updated dependencies [c97da42]
  - @telorun/analyzer@0.3.0
