---
status: draft
priority: medium
depends-on: []
packages: [analyzer, kernel, sdk, cli, modules, docs]
refinement: not-ready
---

# Ejectable modules

## Problem

A published module cannot be taken home. Its artifact carries only the built controller bundle; the TypeScript or Rust it was built from is never published, so a user who wants to change a standard-library controller has nothing to start from. The published `telo.yaml` still names the source (`local_path=./nodejs/src/index.ts`), but no layer holds it. And no command materializes a module into a directory: `telo install` fills the cache and `telo module manifest` prints one file.

Even with a copy on disk, using it is hard. Most standard-library contracts are reached only through a pinned backend that re-exports them (an application imports `sqlite`, which imports `sql`), so pointing the application's own import at a copy of `sql` changes nothing: every pinned module on the way still imports the original.

The kernel already runs a module from source when it sits on disk with no artifact behind it, so the missing pieces are (a) publishing the source, (b) a command that writes a verified copy into a directory and links it, and (c) a way for an application to substitute that copy wherever its load graph reaches the original.

## Constraints

- Ejecting should have an option to rewrite the module import to point to the local directory containing the ejected source.

## Surface

**Added**
- Layer role `source` in the `layers:` index — singleton per index, no selector, published when a module has a source pointer; holds the module's own files its JS builds read, a generated `package.json`, and the module's `sources:` block.
- `sources.yaml` at the root of the `source` layer — the `sources:` block the publisher removed from `telo.yaml`, which eject puts back into the copy's manifest.
- `telo module eject <ref> <dir>` — writes the verified module into `<dir>` as an editable working copy.
- `telo module eject --link <manifest>` — rewrites the import sites of the ejected module in a `Telo.Application` (a file, or a directory holding `telo.yaml`) to `<dir>` and writes its `overrides:` entry; any other importer is refused before anything is fetched.
- `-o json` result of `telo module eject`: `{ module, version, integrity, directory, files, omitted, packageRoots, rewritten }`, each `rewritten` entry `{ manifest, path, source, to }` — one per place written, an added override key with `source: null`.
- `overrides:` on `Telo.Application` — a map from a module repository to an import source, applied to every import edge of the application's load graph.
- Eject failure codes `source_not_published`, `module_not_imported`.
- `OVERRIDE_OUTDATED` — `telo check` warning at an `overrides:` entry whose target is a major or minor behind what a redirected import asks for.
- `telo publish` warning that a module's source is not published, naming the file or package no registry serves.

**Changed**
- Published module artifacts gain the `source` layer; every module with JS source republishes once (its `layers:` index changes its pin).
- The kernel's controller and browser builds read no `tsconfig.json` or `jsconfig.json`; both build with one fixed configuration, and `telo package` and `telo deploy build` no longer count those files among a build's inputs.
- `UNUSED_DECLARATION` also covers an `overrides:` entry no loaded import uses.
- `http-dispatch` declares `exports.code` for `@telorun/http-dispatch`, so `http-server` no longer inlines it.
- `ERR_CONTROLLER_BUILD_FAILED` for an unresolved bare specifier names both causes: the package root whose dependencies to install, and that `tsconfig.json` is not read, so an alias belongs in `package.json` `imports`.
- The "controller bundle not found" failure says, when the module's source is present, that this host cannot build it.
- `telo publish`, `telo sbom` and `telo audit` leave a module's code imports of any imported module's `exports.code` external, whatever the import's transport; a remotely imported one was inlined before.
- `telo release status`, `telo release check` and `telo publish --dry-run` read the pinned manifests of remote imports, cache first, and fail with `import_unreachable` / `import_pin_mismatch` when they cannot.
- `IMPORT_UNRESOLVED`, `INVALID_IMPORT_TARGET` and `INVALID_IMPORT_SOURCE` are also reported at `overrides.<key>`, and `import_unpinned`, `sibling_not_published` and `IMPORT_TARGET_NOT_RELEASED` cover an override source, naming it as `overrides["<key>"]`.
- `telo release imports` also writes every `overrides:` value naming a release-workspace module in the form `--as` asks for (the key is never touched), and its `-o json` entries name each site by `path` (`imports.Sql`, `overrides["<key>"]`) in place of `alias`.
- `telo upgrade` moves and pins a remote `overrides:` source; `telo deploy` refuses a used one without a pin (`ERR_DEPLOY_IMPORT_UNPINNED`).
- `kernel/specs/module-artifact.md` gains the `source` role and a Source layer section, and its account of why `sources:` leaves `telo.yaml` says that the `source` layer carries the block and that an edit to it moves the pin.

**Removed**
- `alias` on `telo release imports -o json` entries — replaced by `path`, which also names an override site.

## Vocabulary

`+1 −0` — the `source` layer role belongs to the artifact format and is Surface only.

**`overrides:` on `Telo.Application`.**
- **Need** — the Example's `Orders` application imports only `oci://ghcr.io/telorun/sqlite` pinned, and its `SQLite.Query` runs the `sql` module's controller. A copy of `sql` must replace the original that `sqlite`'s own pinned import reaches, and the application has no import of `sql` to point at the copy; without a root-level substitution that manifest cannot be written.
- **Existing vocabulary** loses: an `imports:` entry redirects only the edges its own module declares, never one inside a pinned dependency.
- **A module** loses: substitution happens while the import graph is loaded, before any module's kinds exist.
- **Widening `imports:`** (an entry flagged to apply graph-wide) loses: an alias is a name in one module's scope, while an override is keyed by repository and binds no name; one key would carry two meanings.
- **Keeping it outside the manifest** (a block in `telo-workspace.yaml`, as Go keeps `replace` in `go.work`) loses: `telo package`, `telo deploy` and `telo publish` act on the application, so the same application would load differently in and outside its workspace.
- **Replacing a term** loses: nothing existing redirects transitive edges.
- **Future uses** — trying a fix to a deep dependency before its release (`overrides: { "oci://ghcr.io/telorun/http-client": ../forks/http-client }`), and pointing every edge at a fork published elsewhere (`overrides: { "oci://ghcr.io/telorun/postgres": "oci://registry.acme.example/postgres@0.18.2#sha256-Hk3pV9qLx2mN7cR4tY1wZ8bF5sD0aJ6uE3gK9iO2lQe" }`).
- **Editor** — completion and hover for the key, and the key pattern refusing a version or pin, come from the built-in `Telo.Application` schema through the generic schema reader every Application key uses, and studio renders it through its generic schema-driven form, as it does any map-valued key. The value is a plain string: the editor's import-entry features (version upgrades, pin quick fixes) read `imports:` only and offer nothing for it, while `telo upgrade` moves a remote one. No new editor work.

## Impact

**Performance** — None on any hot path (one map lookup per import edge when `overrides:` is present; no runtime fetches the `source` layer); release planning and `telo publish --dry-run` now read the pinned manifests of remote imports, so a cold cache in CI needs the registry; every module with JS source republishes once, and afterwards a comment- or type-only source edit, or an edit to a code module's `sources:`, releases it and its pinned dependents.

**Complexity** — The publisher's `source` layer (a build-read file set, a generated `package.json`, `sources.yaml`, a module-specifier reader, one warning), `telo module eject --link`, override resolution with its root edge and `OVERRIDE_OUTDATED` in both analyzers and both kernels, `overrides:` read by `upgrade`, `deploy` and `publish` through the one import-source reader, one externals reader shared by every build, publish, `telo sbom`, `telo audit` and release planning, a fixed build configuration in both builders, and a new role in four layer-index readers.

## Solution

### Publishing the source

Publish writes one `source` layer whenever the published manifest keeps a **source pointer**:
- a `pkg:telo/local/js` candidate's `local_path`;
- an `exports.code` entry's `source`;
- an `exports.browser` entry's `source`.

The publisher keeps all three in the published manifest. A `pkg:cargo` candidate is not a source pointer: its crate depends on `telorun-sdk`, which no registry serves, so a copy could not build it. The role names no language, so crates can join the layer unchanged once that dependency is published. A module with no pointer, such as a language-data module, publishes no `source` layer, whatever its `sources:` block holds. There is no opt-in or opt-out: publishing a module with a source pointer discloses its source to everyone who can pull the artifact, and `telo publish`'s guide says so.

**What the layer holds** is read off the build that made the bundles, never off directories, ignore files or declared fields, `sources.yaml` excepted:
- the module's own files the build read — inside the module directory and beneath no `node_modules`;
- every module file those name by a module specifier, whatever its form (an `import` or `export … from`, `require(…)` or `import(…)` with a literal, `/// <reference path>`, a JSDoc `import(…)` or `@import`), followed transitively inside the module directory and beneath no `node_modules`. A relative specifier resolves with TypeScript's extension substitution, a `#` alias through the shipped `package.json` `imports`. This catches files the bundler dropped unopened, such as one imported only for its types with a plain `import`, which the person editing the copy opens;
- a generated `package.json`;
- `sources.yaml`, when the module declares `sources:`.

A file another layer carries is not repeated. Tests, docs and scratch files are absent unless shipped code imports them, so editing them moves no pin. Ambient `.d.ts` files nothing imports are absent too, and so is a file outside the module that its code imports only as a type (`ui-react-radix` names `ui-react`'s contract that way). The copy still builds; an editor shows those type imports unresolved.

A nested module's own `layers:` index carries its own `source` layer for the code it owns; a file belongs to the innermost module directory containing it.

**`package.json`** keeps `name`, `private`, `type`, `sideEffects`, `imports` and `browser`. Its `dependencies` are generated: each package the module's own files import and the build inlined, at the exact inlined version. No declared dependency field is copied. Packages the kernel supplies to that build are never inlined, so they never appear: for a controller build its realm names (`@telorun/sdk` and `@telorun/cel` today, read from the kernel's one list), and for every controller and library build the `exports.code` specifiers of every module the build's import edges reach in the load — relative, pinned remote or an override target. That is the join the kernel already makes at run time and `telo package` already reads; publish, `telo sbom` and `telo audit` read it too instead of their own relative-only list. So an ejected `sqlite`, which imports `sql` by a pinned ref and `@telorun/sql` in its code, publishes and records with `@telorun/sql` external. A browser build has no kernel to supply anything, so it keeps only its entry's declared `external` list, and `package.json` lists what it inlined. The `sbom` layer already lists every inlined package with its version, so these versions move no pin the artifact would not move anyway.

**Build configuration** — the kernel's controller and browser builders read no `tsconfig.json` or `jsconfig.json`. Both build with one fixed configuration, equal to what the standard library builds with today: automatic JSX, standard class fields and decorators, no path aliases. A module's `tsconfig.json` serves its own type-check only. An alias goes in `package.json` `imports`, which ships, and a JSX runtime other than React is named with the per-file `@jsxImportSource` pragma. So no `tsconfig.json` ships, and a copy builds the published bundle wherever it is placed, inside another TypeScript project included.

**`sources.yaml`** holds the authored `sources:` block and nothing else. Publish removes the block from `telo.yaml` because no consumer reads it, but a copy needs it: it names each staged native addon and asset for `telo sbom` and `telo audit`, pins the files on disk, and lets `telo release stage` replace them. The notices it names ship in `common`. A crate named by `build.cargo` does not ship, so `telo release stage --pin` of such a source fails in a copy, naming the crate. A nested module's block is in its own `source` layer.

No lockfile ships. A copy's transitive third-party dependencies resolve at install time and may differ from those inlined in the published bundle, and the guide says so. Other packages' code is referenced by version, never vendored.

**When the source cannot be rebuilt elsewhere**, publish succeeds, leaves that module's `source` layer out, `sources.yaml` with it, and prints a warning naming the cause:
- a file outside the module directory the build read through a relative path;
- an inlined workspace package that is `private: true` or has no version.

The layer's file set and this warning are decided from the tree alone. A copy's `package.json` names each other inlined workspace package at its tree version, and a copy installs that version from the registry: when the registry does not serve it, the copy's install fails with the package manager's own not-found error naming it, and a package edited since that version builds the registry's code; the eject guide says both. Publish reads no npm registry.

The externals of a build come from the pinned manifests of its remote edges, read by pin from the manifest cache `telo install`, `telo check` and the kernel already fill, through the same loader and pin verification the kernel uses, once per invocation. A warm cache plans offline; a miss is fetched and verified; a manifest that cannot be read fails `telo release status`, `telo release check` and `telo publish`, `--dry-run` included, with `import_unreachable` (exit 75 when temporary), and bytes that disagree with a pin with `import_pin_mismatch`. An unpinned remote edge is already refused (`import_unpinned`) before anything is built.

**Standard library** — `http-dispatch` is the one sibling module package still inlined from source and served by no registry. Its `exports:` gains `code: [{ specifier: "@telorun/http-dispatch", format: js, path: ./nodejs/http-dispatch.mjs, source: ./nodejs/src/index.ts }]`, as every other module library has, so the kernel supplies it and `http-server`'s copy installs.

### Never fetched by a runtime

No controller, library, native, browser or module-file resolution touches the `source` layer, and neither does any cache warm (`telo install`, `--platform`) or `telo package`; only eject does. Older runtimes skip the unknown role. Both analyzers and both kernels' layer-index readers recognize `source` as a singleton; a selector on it is a malformed index.

### Ejecting

`telo module eject <ref> <dir>`:
- refuses a non-empty `<dir>` before fetching;
- verifies every layer it will write against `blob` and `integrity` before extracting any;
- is all-or-nothing under the artifact spec's path and link rules.

It writes:
- every manifest of the manifest layer (nested ones included) with `layers:` replaced by that module's `sources:` block, or removed when it has none; the `#sha256-…` pin of a relative import of a nested module is dropped, remote pins stay verbatim; edits are byte splices;
- the files of every other layer except `sbom`, for every platform and selector; `sources.yaml` is not written as a file;
- except the JS bundles whose source the copy holds: those named by a controller candidate's `path=`, or by an `exports.code` or `exports.browser` entry's `path`, with their built siblings. In a working copy the kernel builds from source whenever it can and falls back to a present bundle only when it cannot, so a kept bundle would silently run old code on a host without the bundler. Omitted, that host fails naming the bundle and saying its source cannot be built there.

A `pkg:cargo` candidate stays verbatim. Its crate is absent from the copy, which both kernels already read as "this host cannot run this candidate" before trying the next one.

The copy keeps the `metadata.name`, `metadata.version` and measured `requires:` it was published with.

**Refs and dependencies:**
- A ref without a version resolves to the newest one, except under `--link` (below). The version and `integrity` of the fetched bytes are reported.
- Eject never installs dependencies, because lifecycle scripts would run module-supplied code at pull time. It names each package root that has dependencies to install. A copy placed inside a package-manager workspace is added to that workspace and installed there; the guide says so.
- The copy runs once its dependencies are installed: the kernel builds it from source. Type-checking it is not promised, because sibling module code packages and `@telorun/sdk` are supplied by the kernel at run time and are not installable by version.

**Refusals and fallbacks:**
- When any module in the artifact declares a source pointer and its index has no `source` layer (a version older than this feature, a transport serving no layers, or code no registry serves), eject refuses with `source_not_published`, naming the module, the version, the three causes and `telo module versions`.
- A module with no pointer ejects with its built files kept and no `sources:` block.

### Linking the copy

`--link <manifest>` takes a `Telo.Application`: a file, or a directory holding `telo.yaml`; it has no default. Substitution happens where the import graph closes, so any other importer is refused as an invalid invocation (exit 2) before anything is fetched. The refusal tells a library author to link from an application that loads the library, such as its test application, whose `overrides:` then redirects the library's own pinned import too.

Eject first loads the importer's graph, with its existing overrides applied except the one for the ejected repository. Only that load is fetched before `<dir>` is complete. An import that cannot be resolved does not stop it, so repeating the command into an emptied `<dir>` works.

**Version** — a ref without a version takes the version a loaded edge naming that repository asks for, verified against that edge's own pin, and eject prints it. Version reconciliation already picks one per repository. A site rewritten to a relative path carries no version, so when no loaded edge names one — a module only the application imports, relinked — the newest is taken and eject says so. A version written in the ref is the user's choice and is used as given.

**Import sites** — a site is an `imports:` entry in the application or its partials, or an `overrides:` value. It belongs to the ejected repository when its source names that repository (host and repository path, at any version, tag or pin), or when it resolves to the place the current override for that repository names. The second half keeps a later link from leaving a direct import on the old copy.

Eject then:
- **Rewrites** each such site to the relative path from its declaring file to `<dir>`, unpinned. An object-form entry gets its `source` respelled and its `integrity:` removed. Edits are byte splices; other bytes are untouched.
- **Overrides** — writes or replaces `overrides: { <repository>: <relative path to dir> }` for the ejected repository when an `imports:` entry of the application or a loaded module's own import names it. A fork reached only through another key's value gets that value rewritten and no key of its own, since a key that redirects nothing would be a second name for the copy, which a later relink to upstream would move.
- **Refuses** with `module_not_imported` when the application imports the repository nowhere. It imports it when a matched `imports:` entry exists, resolved or not; when a matched `overrides:` value's key is named by a loaded edge; or when a loaded edge names the repository. A failure at a matched site is expected while `<dir>` is being refilled and is not reported. When none of these holds and some import failed to resolve, eject reports those failures instead. The refusal says that a ref written as an `overrides:` value counts as an import of its repository.

The application is written only after `<dir>` is complete.

### Overrides

`overrides:` on a `Telo.Application`:
- **Key** — a module repository (`oci://<host>/<repository>`, or an http(s) URL without fragment). Its schema pattern refuses a `#` anywhere and an `@` in an `oci://` key (an http(s) path may hold a scope such as `/@acme/`), so a key carrying a version or pin is `SCHEMA_VIOLATION` at `overrides.<key>`, worded as any pattern refusal is; the key's schema description, which hover shows, says that a key is a repository without version or pin.
- **Value** — an import source, with the same grammar and refusals as an `imports:` source.

An override applies at every resolution of an import edge under the application, before anything is fetched:
- in the analyzer's loader (Node and Rust), which `telo check`, `telo install` and the language server read;
- in the kernels' runtime import loading, scoped `Telo.Import` included.

An edge whose repository equals a key resolves to the override instead, and the original is never fetched. Version reconciliation then runs over the graph as resolved, matching repositories with the same location reader. Dependents' bytes and pins are unchanged, and `telo check` and both kernels resolve identically.

**In the load graph** an override some import uses is an edge the root application writes, and every redirected edge points at its target and carries the override's source; the original ref is kept only as what was asked for. A relative target is therefore the user's own module to every reader: `telo package` and `telo deploy` build and carry it, and `telo sbom` and `telo audit` record it as local, deciding that from the module's origin and not from who imported it.

**Where findings go:**
- an error inside the copy — at the copy's own file and line;
- a dependent artifact the copy breaks — a warning at the root's `imports.<Alias>`, as every artifact's own findings are, so an unedited or unrelated override never turns an old defect deep in the graph into a failure;
- a use of the broken pair by the application — an error at that use, from the application's own analysis;
- a target that is missing or not importable — `IMPORT_UNRESOLVED` or `INVALID_IMPORT_TARGET` once, at `overrides.<key>`;
- a target behind what is asked — `OVERRIDE_OUTDATED`, a warning at `overrides.<key>`, when a redirected import asks for a higher major, or the same major and a higher minor, than the target's `metadata.version`. It names the highest version asked for and its importer. A patch difference and a target ahead are silent. It ends when the user re-ejects, or merges the change and raises the copy's `metadata.version`. Asked versions are read from the refs in loaded modules, so the original is still never fetched.

**Other rules:**
- **Unused entries** — an entry whose repository no loaded import names, and whose target none resolves to, gets `UNUSED_DECLARATION`. The second half covers a direct import linked to the copy, whose key no import names once it is rewritten. An unused entry is not loaded, packaged, deployed or published.
- **One step** — an override's value is never itself redirected, so resolving an edge is one lookup and needs no cycle check; a hand-written `A → B` beside `B → ./dir` still loads B's remote for edges that name A, and the guide says so.
- **Nested modules** — an override covers edges into the root module of that repository. A nested-path edge into another artifact keeps its original.
- **Pins** — the redirected edge's own pin and `integrity:` are not verified, since they name the original; that is the root's trust decision, and the guide says so. The override value's pin is verified on every load exactly as an import's is, and so is every pin inside the target, nested relative imports included.
- **Child applications** — a child application is its own root, so its parent's overrides do not apply to it.
- **Libraries** — `Telo.Library` has no `overrides` key in its schema.
- **Publish, upgrade and deploy** — the one reader of a manifest's import sources also returns `overrides:` values, so publish judges each *used* entry by the one rule for import sources and leaves unused ones out of the published manifest, as it leaves out `sources:` and `include:`. Kept, an unused entry could take effect only after publish, when a relative import rewritten to a ref names its repository. `telo release status`, `telo release check` and `IMPORT_TARGET_NOT_RELEASED` judge used entries only, and an edit to an unused one moves no pin; `telo upgrade` loads no graph and pins every remote value. `telo release imports` writes a value naming a workspace module as it writes such an import, under the same plan verdict and `--check`, so a release tag pins it as a version force:
  - a relative copy inside the application ships nested and pinned;
  - a relative copy outside it is a sibling at its derived destination, refused with `sibling_not_published` until that fork is published there, or with `IMPORT_TARGET_NOT_RELEASED` in a release workspace when it is not a workspace module;
  - a remote fork needs a pin (`import_unpinned`), which `telo upgrade` writes.

### Bookkeeping

- Fragments for `analyzer`, `kernel` (including the fixed build configuration), `sdk`, `cli`, `modules/http-dispatch` and `modules/http-server`.
- The modules guide, `docs/extend/authoring-a-module.md` and the primer say that a module's `tsconfig.json` serves its type-check only, that aliases go in `package.json` `imports`, and that a JSX runtime other than React needs the pragma.
- `telo release floor` on every adopter of `overrides:`, and on `http-dispatch` and `http-server`.
- The `OVERRIDE_OUTDATED` and `UNUSED_DECLARATION` rows of the diagnostics reference, and the modules guide's account of which module packages are inlined.
- A guide section on ejecting and overriding, saying that a copy keeps its package `name`, so one npm or Yarn workspace holds one copy of a module (delete a superseded copy after a relink; with several applications, leave the copies out of the workspace and install each in its own package root), saying that staged files keep their `sources:`, that replacing one means moving `version` and running `telo release stage --pin`, and that a library author links from the library's test application.
- A benefits-ledger entry under For module authors / Standard library.
- `docs/authoring-primer.md` and the nested guides of the changed packages.
- The eject guide says that a copy of a module inlining a workspace package its registry does not serve at that version fails at install, and one inlining a package edited since builds the registry's code.
- The CLI guide's `telo release imports` section describes override values and `path`, and the repository's imports script and its tests read `path`.
- The CLI guide's publishing section says that externals are read from pinned remote manifests, cache first, instead of being planned from relative siblings alone.
- `cli/rust` owes `telo module eject` (listed as polyglot debt, like `telo publish`, which also owes the externals read from pinned manifests), and `analyzer/rust` owes `UNUSED_DECLARATION`; the root edge and `OVERRIDE_OUTDATED` ship in both analyzers.
- The modules guide's and the CLI guide's publishing sections say that a module's code imports of any imported module's `exports.code` stay external, whatever the transport.

## Decisions

- **A layer role, not a separate artifact or `common`.** A role keeps the source inside the pin chain (import pin → `telo.yaml` → layer digest), and a role decides when a layer is materialized. A referrer artifact is reached through mutable registry metadata outside the pin; `common` would download source on every run.
- **One singleton layer per index, no selector.** Eject always takes all of it; no runtime selects part.
- **Always published, derived from source pointers.** An opt-in leaves the standard library unejectable; a publish flag would make one commit publish two artifacts.
- **Derived from the build, not from directories or declared fields.** Every byte of every layer is in the pin, so tests, docs, dev tooling or the release-written `version` in the layer would release a module and cascade through its pinned dependents. A directory rule needs ignore files, an anchor and exclusions, and still sweeps in untracked files on a hand publish. `git ls-files` makes publish depend on git index state. An allow-list restates what the build reports. Declared dependency fields miss packages bundled from `devDependencies` (`react` in `ui-react`) and keep ones used only as types. Excluding the layer from the bump digest instead would leave a changed `telo.yaml` at an unmoved version, which the pin gate refuses. `sources.yaml` is the one declared part: no build reports where a staged file came from.
- **A warning, not a refusal, for source no registry can rebuild.** A refusal would stop authors with a private shared package from publishing modules that publish today. The rule is decided from the tree, so one commit never publishes two artifacts. Confirming inlined packages against their npm registry was not adopted: npm, PyPI and Maven publish dependency references unchecked, a missing one fails loudly at install, and a comparison refuses every package that publishes only `dist`.
- **`exports.code` for `http-dispatch`.** Shipping its files inside `http-server`'s layer duplicates them in each dependent and needs path remapping; an npm release line would serve code the kernel already supplies.
- **No Rust source yet.** Publishing the SDK crates would add a permanent release line for a copy nothing consumes.
- **The publisher generates, eject only extracts.** Only the publisher runs the build; eject stays a pure verified extraction any CLI can implement. Putting `sources:` back is a splice of verified layer bytes, not generation.
- **The `sources:` block travels in the `source` layer, not in the published `telo.yaml`.** Left there, every key it ever gains would raise the floor of the modules using it, and installs would have to learn not to stage a published module's files. Without it in the copy, `telo audit` stops at `SBOM_INCOMPLETE` for `sqlite` and silently stops checking the API reference vendored in `http-server`. Keeping the published `sbom` record beside the copy goes stale at the first edit.
- **References, never vendoring.** Vendoring copies every shared library into every dependent and redistributes third-party source under the module's license.
- **Omit JS bundles the copy's source replaces.** A kept bundle is the kernel's fallback when it cannot build, and would silently run old code after an edit. An explicit build failure on a host without the bundler is the better outcome.
- **No dependency install.** Lifecycle scripts execute module-supplied code at pull time.
- **A root override, not ejecting the chain.** An override changes how an edge resolves without touching any dependent's bytes or pin. This is the pattern Go `replace`, Cargo `[patch]`, npm `overrides` and Bazel `local_path_override` share, all honoured only at the root and applied before version selection. Ejecting every pinned module between the application and the copy would leave the user owning copies nobody edits, re-ejected on every upgrade. A forced winner inside reconciliation would fetch the original's whole closure first.
- **No `source` layer without a source pointer.** A data module has no controller to change; a layer for its `sources:` block alone would republish every language-data module and release each again whenever an upstream URL moves.
- **Builds read no `tsconfig.json`.** A configuration found by walking up from the module is outside the pin chain, so a copy inside another project would build a different bundle; snapshotting it into a generated file only hides that in copies. This follows Node's built-in TypeScript support, which reads none either, with aliases in `package.json` `imports`.
- **`--link` takes only an Application.** Go `replace`, Cargo `[patch]` and npm `overrides` are all honoured only at the root, where the graph closes. A Library cannot see what its importer's other imports reach, so a link written into one leaves the original loaded beside the copy.
- **An override outside the application publishes by the sibling rule.** An override value is an import source and keeps that meaning; shipping an outside copy inside the artifact would let an override reach a place an import cannot.
- **`--link` rewrites and overrides in one step.** Rewriting the application's own import alone never reaches transitive edges. A separate command would split the step the constraint puts on eject. Naming aliases would leave an unnamed alias on the original.
- **Under `--link`, the version comes from the graph.** Requiring one in the ref makes the user look up what a dependency's manifest pins, and a mistyped version lands under every pinned dependent.
- **Relinking matches the current override, with no origin recorded in the copy.** The override already names the copy; matching on `metadata.name` confuses unrelated modules sharing one.
- **One externals rule for every controller and library build.** Externals are a fact about the import graph; a publisher reading only relative siblings disagrees with the kernel and `telo package`, and leaves every ejected backend unpublishable. A pinned remote edge meets the old rule's reason: its bytes are a function of the commit.
- **A dependency's findings stay warnings when it reaches an override.** Cargo caps lints in dependencies, and TypeScript's `skipLibCheck` skips library declarations, while your own uses still fail. Raising every artifact that reaches a widely used override would fail checks over code the user neither changed nor can fix. Telling apart the findings an override causes would make every diagnostic producer record where its referent lives.
- **A linked fork gets no key of its own.** Go `replace`, Cargo `[patch]` and npm `overrides` keep one key per replaced identity; a key that redirects nothing is a second name for the copy, which an upstream relink would then move.
- **`telo release imports` respells override values.** An override value is an import source; a tag that pins imports but leaves an override relative is neither form, and a copy of it resolves nowhere.
- **One list of written places, located by `path`.** JSON Patch and Terraform's plan converge on one list of located changes; a separate `override` member cannot hold two override writes and hides one a fork relink made, and `alias` cannot name a place that binds no name.
- **Publish ships only used overrides.** A published application runs from its published manifest, so exactly the entries that act must ship; an unused one would ship dead copies, refuse on dead pins, and could start acting once a relative import is published as a ref.
- **Overrides apply one step.** Go `replace`, Cargo `[patch]` and npm `overrides` never redirect a replacement again; chaining would need a cycle refusal in four resolvers, and a value nobody fetches would still be pinned and upgraded.
- **Specifiers, not a type-only classification.** Which imports are type-only depends on the author's style; a TypeScript program would tie the file set to a compiler configuration the builds no longer read.
- **A used override is an edge of the root.** Redirecting the dependent's edge alone leaves the copy classed as third-party code, unpackaged and with its errors demoted; teaching packaging, records, deploy and publish one by one gives each its own rule to forget.
- **`OVERRIDE_OUTDATED` on a minor or major, not on patches.** Telo's breaking changes ship as minors, and a missing code export fails only at load. A warning on every patch would be ignored. `telo upgrade` cannot report it: it edits import text and loads no graph.
- **No check that a copy's dependencies are installed inside it.** Resolving them above the package root is correct in a workspace.
- **`UNUSED_DECLARATION`, not a new code.** It already means an Application declares something nothing uses.

## Example

The versions below are the first ones published with a `source` layer; `sql` 0.35.0 predates it. The `Orders` application imports only the pinned `sqlite` backend, whose own pinned import reaches `oci://ghcr.io/telorun/sql@0.36.0`. The `sql` module's `Query` controller must change. A copy imported by relative path gets no registry identity, so without an override the load would hold both the copy and the original, and `SQLite.Query` would keep running the original.

Before:

```yaml
kind: Telo.Application
metadata: { name: Orders, version: 1.0.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.21.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
targets:
  - name: count
    invoke:
      kind: SQLite.Query
      connection: { kind: SQLite.Connection, file: ":memory:" }
    inputs: { sql: "SELECT 1 AS n", bindings: [] }
```

Ejecting `sql` and linking it. The ref names no version, so the copy starts from the one `sqlite` pins, even when a newer one is published:

```console
$ telo module eject oci://ghcr.io/telorun/sql ./vendor/sql --link .
Version 0.36.0, the one ./telo.yaml loads
Verified oci://ghcr.io/telorun/sql@0.36.0#sha256-Qz8vXo1kR4bT2nLw9cYfP3aHjE6uMdS0gVt7iBxN5pk
Wrote ./vendor/sql (33 files; omitted nodejs/sql.mjs, rebuilt from nodejs/src)
Linked ./telo.yaml: overrides["oci://ghcr.io/telorun/sql"] = ./vendor/sql
Install dependencies in: ./vendor/sql/nodejs
```

The same under `-o json`, `telo module eject oci://ghcr.io/telorun/sql ./vendor/sql --link . -o json`:

```json
{
  "module": "oci://ghcr.io/telorun/sql",
  "version": "0.36.0",
  "integrity": "sha256-Qz8vXo1kR4bT2nLw9cYfP3aHjE6uMdS0gVt7iBxN5pk",
  "directory": "vendor/sql",
  "files": [
    "telo.yaml",
    "LICENSE",
    "nodejs/package.json",
    "nodejs/src/column-readers.ts",
    "nodejs/src/engine-failures.ts",
    "nodejs/src/index.ts",
    "nodejs/src/row-sweep.ts",
    "nodejs/src/schema/declaration-snapshot.ts",
    "nodejs/src/schema/declared-schema.ts",
    "nodejs/src/schema/enum-reference.ts",
    "nodejs/src/schema/migration-runner.ts",
    "nodejs/src/schema/normalize-enum.ts",
    "nodejs/src/schema/normalize-table.ts",
    "nodejs/src/schema/plan-renames.ts",
    "nodejs/src/schema/reclaim-policy.ts",
    "nodejs/src/schema/row-statements.ts",
    "nodejs/src/schema/schema-driver.ts",
    "nodejs/src/schema/schema-ledger.ts",
    "nodejs/src/schema/schema-reconciler.ts",
    "nodejs/src/schema/schema-run.ts",
    "nodejs/src/schema/seed-rows.ts",
    "nodejs/src/schema/sql-schema.ts",
    "nodejs/src/schema/store-instant-values.ts",
    "nodejs/src/schema/table-reference.ts",
    "nodejs/src/sql-command-controller.ts",
    "nodejs/src/sql-connection-base.ts",
    "nodejs/src/sql-connection-ref.ts",
    "nodejs/src/sql-connection.ts",
    "nodejs/src/sql-fragments.ts",
    "nodejs/src/sql-query-controller.ts",
    "nodejs/src/sql-run.ts",
    "nodejs/src/sql-selection-controller.ts",
    "nodejs/src/sql-transaction-controller.ts"
  ],
  "omitted": ["nodejs/sql.mjs"],
  "packageRoots": ["vendor/sql/nodejs"],
  "rewritten": [
    { "manifest": "telo.yaml", "path": "overrides[\"oci://ghcr.io/telorun/sql\"]", "source": null, "to": "./vendor/sql" }
  ]
}
```

After — the application has no import of `sql` to rewrite, so only the override is written:

```yaml
kind: Telo.Application
metadata: { name: Orders, version: 1.0.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.21.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
overrides: { "oci://ghcr.io/telorun/sql": ./vendor/sql }
targets:
  - name: count
    invoke:
      kind: SQLite.Query
      connection: { kind: SQLite.Connection, file: ":memory:" }
    inputs: { sql: "SELECT 1 AS n", bindings: [] }
```

The copy's generated `./vendor/sql/nodejs/package.json`:

```json
{
  "name": "@telorun/sql",
  "private": true,
  "type": "module",
  "dependencies": { "kysely": "0.28.20" }
}
```

No `tsconfig.json` ships. The `layers:` key of the published `sql` `telo.yaml`, which the publisher writes, gains one selector-less entry:

```yaml
layers:
  - role: library
    selector: { format: js }
    blob: sha256:bdd4e56b148a2edb8676c813c11cb2a0bc3ed618d899a80e03119db0d49891c3
    integrity: sha256-cSjMJdAQsJTblJT99hCzVdMrrYAuxSP6T-Gusd_quj4
  - role: source
    blob: sha256:5f1c0e7ab2d94386c1f7e02b9d58a364f0b7c92e18d3a6540fbe7291c8a45d36
    integrity: sha256-Vb3kTz9Qm1xRc7Ls5nWd0yHf8uJp2aGe6iKo4tNvXwE
  - role: common
    blob: sha256:3338ff4705bb9273e721f16fe5b45547753b1216f52a26eaacde521c0161ed4f
    integrity: sha256-DS7t92xNPM_LO9jbJn7stpWC4cwGrU3GKxcLduvPwgc
  - role: sbom
    blob: sha256:9a41c2e07d3b58f6e1a0c4d7b92f3e85a6d01c7f4b8e2a9d35c6f0e1b7a4d829
    integrity: sha256-Pq7wXc2Lm9vRt4Ys1Bn6Kd0Hf3Ju8Ga5Ze2Io7Ux9Ns
```

Running before the install fails. Today the message ends at the bundler's line:

```console
$ telo run .
ERR_CONTROLLER_BUILD_FAILED: Failed to build controller from source "/work/orders/vendor/sql/nodejs/src/index.ts":
Could not resolve "kysely"
```

After:

```console
$ telo run .
ERR_CONTROLLER_BUILD_FAILED: Failed to build controller from source "/work/orders/vendor/sql/nodejs/src/index.ts":
Could not resolve "kysely". If it is a dependency of /work/orders/vendor/sql/nodejs, install that package's dependencies there and run again. tsconfig.json is not read, so an alias belongs in package.json "imports".
```

The user installs dependencies in `./vendor/sql/nodejs` and edits `nodejs/src/`. `telo run` builds the controller from source, the load holds one `sql` module, and the edit runs in `SQLite.Query`; kinds keep their names.

Later, `telo upgrade` moves `SQLite` to a release that pins `sql` 0.37.0, and the copy is a minor behind:

```console
$ telo check .
telo.yaml:5:14  warning  OVERRIDE_OUTDATED  overrides["oci://ghcr.io/telorun/sql"] is 0.36.0, but oci://ghcr.io/telorun/sqlite@0.22.0 imports 0.37.0. Eject 0.37.0 and reapply your change, or merge it into the copy and raise its metadata.version.
```

A finding in `sqlite` that an edit to the copy causes is reported as every published dependency's own findings are, a warning at `imports.SQLite`; the application's own use of what broke is an error at that use.

With `./vendor/sql` deleted, the finding is at the override, once:

```console
$ telo check .
telo.yaml:5:14  error  IMPORT_UNRESOLVED  overrides["oci://ghcr.io/telorun/sql"]: ./vendor/sql/telo.yaml does not exist
```

On a host without the bundler the copy cannot be built, and its bundle was omitted. Before:

```console
$ telo run .
pkg:telo controller bundle not found at "/work/orders/vendor/sql/nodejs/sql.mjs"
```

After:

```console
$ telo run .
pkg:telo controller bundle not found at "/work/orders/vendor/sql/nodejs/sql.mjs". Its source is at /work/orders/vendor/sql/nodejs/src/index.ts, but this host cannot build it: esbuild is not available.
```

When nothing the application loads names the repository by version — an application whose only import of `sql` is the linked `Sql: ./vendor/sql`, relinked into a new directory — the newest is taken and eject says so:

```console
$ telo module eject oci://ghcr.io/telorun/sql ./vendor/sql-next --link .
Version 0.36.1, the newest: nothing ./telo.yaml loads names oci://ghcr.io/telorun/sql by version
Verified oci://ghcr.io/telorun/sql@0.36.1#sha256-Tn2wQa8cJ5vR1xLm4bKd7pYs0hE3uFg9iZo6NjC2kVw
Wrote ./vendor/sql-next (33 files; omitted nodejs/sql.mjs, rebuilt from nodejs/src)
Linked ./telo.yaml: imports.Sql ./vendor/sql -> ./vendor/sql-next
Linked ./telo.yaml: overrides["oci://ghcr.io/telorun/sql"] ./vendor/sql -> ./vendor/sql-next
Install dependencies in: ./vendor/sql-next/nodejs
```

Moving to a later copy replaces the override:

```console
$ telo module eject oci://ghcr.io/telorun/sql@0.36.1 ./vendor/sql-0.36.1 --link .
Verified oci://ghcr.io/telorun/sql@0.36.1#sha256-Tn2wQa8cJ5vR1xLm4bKd7pYs0hE3uFg9iZo6NjC2kVw
Wrote ./vendor/sql-0.36.1 (33 files; omitted nodejs/sql.mjs, rebuilt from nodejs/src)
Linked ./telo.yaml: overrides["oci://ghcr.io/telorun/sql"] ./vendor/sql -> ./vendor/sql-0.36.1
Install dependencies in: ./vendor/sql-0.36.1/nodejs
```

An application that also imports `sql` directly has both edges linked, and its object-form entry loses `integrity:`. Before, `./invoicing/telo.yaml`:

```yaml
kind: Telo.Application
metadata: { name: Invoicing, version: 1.0.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.21.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
  Sql:
    source: oci://ghcr.io/telorun/sql@0.36.0
    integrity: sha256-Qz8vXo1kR4bT2nLw9cYfP3aHjE6uMdS0gVt7iBxN5pk
targets:
  - name: count
    invoke:
      kind: Sql.Query
      connection: { kind: SQLite.Connection, file: ":memory:" }
    inputs: { sql: "SELECT 1 AS n", bindings: [] }
```

```console
$ telo module eject oci://ghcr.io/telorun/sql ./invoicing/vendor/sql --link ./invoicing
Version 0.36.0, the one ./invoicing/telo.yaml loads
Verified oci://ghcr.io/telorun/sql@0.36.0#sha256-Qz8vXo1kR4bT2nLw9cYfP3aHjE6uMdS0gVt7iBxN5pk
Wrote ./invoicing/vendor/sql (33 files; omitted nodejs/sql.mjs, rebuilt from nodejs/src)
Linked ./invoicing/telo.yaml: imports.Sql oci://ghcr.io/telorun/sql@0.36.0 -> ./vendor/sql
Linked ./invoicing/telo.yaml: overrides["oci://ghcr.io/telorun/sql"] = ./vendor/sql
Install dependencies in: ./invoicing/vendor/sql/nodejs
```

After:

```yaml
kind: Telo.Application
metadata: { name: Invoicing, version: 1.0.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.21.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
  Sql:
    source: ./vendor/sql
overrides: { "oci://ghcr.io/telorun/sql": ./vendor/sql }
targets:
  - name: count
    invoke:
      kind: Sql.Query
      connection: { kind: SQLite.Connection, file: ":memory:" }
    inputs: { sql: "SELECT 1 AS n", bindings: [] }
```

Under `-o json` (`telo module eject oci://ghcr.io/telorun/sql ./invoicing/vendor/sql --link ./invoicing -o json`), `rewritten` holds one entry per place written, in file order and in the shape `telo release imports -o json` returns; `path` names the place as diagnostics do, and `source` is what stood there, `null` for an added override key:

```json
{
  "module": "oci://ghcr.io/telorun/sql",
  "version": "0.36.0",
  "integrity": "sha256-Qz8vXo1kR4bT2nLw9cYfP3aHjE6uMdS0gVt7iBxN5pk",
  "directory": "invoicing/vendor/sql",
  "files": [
    "telo.yaml",
    "LICENSE",
    "nodejs/package.json",
    "nodejs/src/column-readers.ts",
    "nodejs/src/engine-failures.ts",
    "nodejs/src/index.ts",
    "nodejs/src/row-sweep.ts",
    "nodejs/src/schema/declaration-snapshot.ts",
    "nodejs/src/schema/declared-schema.ts",
    "nodejs/src/schema/enum-reference.ts",
    "nodejs/src/schema/migration-runner.ts",
    "nodejs/src/schema/normalize-enum.ts",
    "nodejs/src/schema/normalize-table.ts",
    "nodejs/src/schema/plan-renames.ts",
    "nodejs/src/schema/reclaim-policy.ts",
    "nodejs/src/schema/row-statements.ts",
    "nodejs/src/schema/schema-driver.ts",
    "nodejs/src/schema/schema-ledger.ts",
    "nodejs/src/schema/schema-reconciler.ts",
    "nodejs/src/schema/schema-run.ts",
    "nodejs/src/schema/seed-rows.ts",
    "nodejs/src/schema/sql-schema.ts",
    "nodejs/src/schema/store-instant-values.ts",
    "nodejs/src/schema/table-reference.ts",
    "nodejs/src/sql-command-controller.ts",
    "nodejs/src/sql-connection-base.ts",
    "nodejs/src/sql-connection-ref.ts",
    "nodejs/src/sql-connection.ts",
    "nodejs/src/sql-fragments.ts",
    "nodejs/src/sql-query-controller.ts",
    "nodejs/src/sql-run.ts",
    "nodejs/src/sql-selection-controller.ts",
    "nodejs/src/sql-transaction-controller.ts"
  ],
  "omitted": ["nodejs/sql.mjs"],
  "packageRoots": ["invoicing/vendor/sql/nodejs"],
  "rewritten": [
    { "manifest": "invoicing/telo.yaml", "path": "imports.Sql", "source": "oci://ghcr.io/telorun/sql@0.36.0", "to": "./vendor/sql" },
    { "manifest": "invoicing/telo.yaml", "path": "overrides[\"oci://ghcr.io/telorun/sql\"]", "source": null, "to": "./vendor/sql" }
  ]
}
```

A later `--link` to `./invoicing/vendor/sql-0.36.1` moves both `imports.Sql` and the override.

Without `--link`, `-o json` carries `"rewritten": []`. Ejecting a module with native addons keeps every platform's addon and omits only the rebuilt bundle:

```console
$ telo module eject oci://ghcr.io/telorun/sqlite@0.21.0 ./vendor/sqlite
Verified oci://ghcr.io/telorun/sqlite@0.21.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
Wrote ./vendor/sqlite (36 files, 20 of them native addons; omitted nodejs/sqlite.mjs, rebuilt from nodejs/src)
Install dependencies in: ./vendor/sqlite/nodejs
```

A module with staged files gets its `sources:` block back where the published manifest had `layers:`, so `telo sbom` and `telo audit` still know what they are. `http-server`'s `source` layer holds this `sources.yaml`, the authored block byte for byte:

```yaml
sources:
  scalar:
    version: 1.80.0
    purl: pkg:npm/%40scalar/fastify-api-reference
    contains:
      - { purl: pkg:npm/%40scalar/api-reference, version: 1.80.0 }
    url: https://registry.npmjs.org/@scalar/{upstream}/-/{upstream}-{version}.tgz
    archive: tar.gz
    notices: [./notices/scalar.LICENSE]
    entries:
      ./assets/scalar/standalone.js:
        { upstream: api-reference, member: package/dist/browser/standalone.js, sha256: 9ddcc35592b1943605a8a8bd0a637d5173cdb31311d61c0c96b75212a6841acf, executable: false }
      ./notices/scalar.LICENSE:
        { upstream: fastify-api-reference, member: package/LICENSE, sha256: 380cd0a6ad700e1f821f2a509f0dd9ff835041cee2d43daf5dedc1adb2bcc620, executable: false }
```

After `telo module eject oci://ghcr.io/telorun/http-server@0.53.0 ./vendor/http-server`, `./vendor/http-server/telo.yaml` holds those bytes where the published one had `layers:`, and the copy has no `sources.yaml`.

A library author links from an application that loads the library. `./audit-log` (below, under Refused cases) exports a `SQLite.Connection`; its test application `./audit-log/tests/audit.yaml`, before:

```yaml
kind: Telo.Application
metadata: { name: AuditLogTest, version: 1.0.0 }
imports:
  AuditLog: ..
  SQLite: oci://ghcr.io/telorun/sqlite@0.21.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
targets:
  - name: count
    invoke:
      kind: SQLite.Query
      connection: !ref AuditLog.db
    inputs: { sql: "SELECT 1 AS n", bindings: [] }
```

```console
$ telo module eject oci://ghcr.io/telorun/sql ./vendor/sql --link ./audit-log/tests/audit.yaml
Version 0.36.0, the one ./audit-log/tests/audit.yaml loads
Verified oci://ghcr.io/telorun/sql@0.36.0#sha256-Qz8vXo1kR4bT2nLw9cYfP3aHjE6uMdS0gVt7iBxN5pk
Wrote ./vendor/sql (33 files; omitted nodejs/sql.mjs, rebuilt from nodejs/src)
Linked ./audit-log/tests/audit.yaml: overrides["oci://ghcr.io/telorun/sql"] = ../../vendor/sql
Install dependencies in: ./vendor/sql/nodejs
```

After — the override redirects the library's own pinned `sqlite` import of `sql` too, and `./audit-log/telo.yaml` is untouched:

```yaml
kind: Telo.Application
metadata: { name: AuditLogTest, version: 1.0.0 }
imports:
  AuditLog: ..
  SQLite: oci://ghcr.io/telorun/sqlite@0.21.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
overrides: { "oci://ghcr.io/telorun/sql": ../../vendor/sql }
targets:
  - name: count
    invoke:
      kind: SQLite.Query
      connection: !ref AuditLog.db
    inputs: { sql: "SELECT 1 AS n", bindings: [] }
```

### Refused cases

`./billing/telo.yaml` never reaches `sql`:

```yaml
kind: Telo.Application
metadata: { name: Billing, version: 1.0.0 }
targets:
  - name: openSite
    invoke: { kind: Telo.OpenUrl }
    inputs: { url: "https://billing.acme.example" }
```

`./audit-log/telo.yaml` is a library:

```yaml
kind: Telo.Library
metadata: { name: AuditLog, version: 0.2.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.21.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
exports: { resources: [db] }
---
kind: SQLite.Connection
metadata: { name: db }
file: ":memory:"
```

```console
$ telo module eject oci://ghcr.io/telorun/sql ./vendor/sql
error: ./vendor/sql is not empty. Nothing was fetched.

$ telo module eject oci://ghcr.io/telorun/sql@0.36.0 ./vendor/sql --link ./billing
error [module_not_imported]: nothing ./billing/telo.yaml (Telo.Application) loads imports oci://ghcr.io/telorun/sql; a ref to it written as an overrides: value would count. Nothing was written.

$ telo module eject oci://ghcr.io/telorun/sql@0.36.0 ./vendor/sql --link ./audit-log
error: --link takes a Telo.Application; ./audit-log/telo.yaml is a Telo.Library. Link from an application that loads it, such as its test application. Nothing was fetched.

$ telo module eject oci://ghcr.io/telorun/sql@0.35.0 ./vendor/sql
error [source_not_published]: oci://ghcr.io/telorun/sql@0.35.0 publishes no source layer: the version predates published sources, the transport serving it serves no layers, or it bundles code no registry serves. Other versions: telo module versions oci://ghcr.io/telorun/sql
```

Malformed and unused overrides, in `./orders-draft/telo.yaml`:

```yaml
kind: Telo.Application
metadata: { name: OrdersDraft, version: 1.0.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.21.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
overrides:
  "oci://ghcr.io/telorun/sql@0.36.0": ../vendor/sql
  "oci://ghcr.io/telorun/sqll": ../vendor/sql
targets:
  - name: count
    invoke:
      kind: SQLite.Query
      connection: { kind: SQLite.Connection, file: ":memory:" }
    inputs: { sql: "SELECT 1 AS n", bindings: [] }
```

and in a library, `./audit-log-draft/telo.yaml`:

```yaml
kind: Telo.Library
metadata: { name: AuditLogDraft, version: 0.2.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.21.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
overrides: { "oci://ghcr.io/telorun/sql": ../vendor/sql }
exports: { resources: [db] }
---
kind: SQLite.Connection
metadata: { name: db }
file: ":memory:"
```

```console
$ telo check ./orders-draft ./audit-log-draft
orders-draft/telo.yaml:6:3  error  SCHEMA_VIOLATION  overrides: property name "oci://ghcr.io/telorun/sql@0.36.0" must match pattern "^(?!oci://.*@)[^#]+$"
orders-draft/telo.yaml:7:3  warning  UNUSED_DECLARATION  overrides["oci://ghcr.io/telorun/sqll"] is declared, but no import this application loads names that repository
audit-log-draft/telo.yaml:5:1  error  SCHEMA_VIOLATION  Telo.Library has no property "overrides"
```

An override whose target cannot be imported, in `./orders-bad-target/telo.yaml`; a failed import suppresses the file's other findings, so it gets its own application:

```yaml
kind: Telo.Application
metadata: { name: OrdersBadTarget, version: 1.0.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.21.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
overrides: { "oci://ghcr.io/telorun/sqlite": ../billing }
targets:
  - name: count
    invoke:
      kind: SQLite.Query
      connection: { kind: SQLite.Connection, file: ":memory:" }
    inputs: { sql: "SELECT 1 AS n", bindings: [] }
```

```console
$ telo check ./orders-bad-target
orders-bad-target/telo.yaml:5:14  error  INVALID_IMPORT_TARGET  overrides["oci://ghcr.io/telorun/sqlite"]: ../billing/telo.yaml is a Telo.Application, which cannot be imported
```

An override value that is no import source, in `./orders-bad-source/telo.yaml`, where `sqlite` still names `sql`:

```yaml
kind: Telo.Application
metadata: { name: OrdersBadSource, version: 1.0.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.21.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
overrides: { "oci://ghcr.io/telorun/sql": "oci:/registry.acme.example/sql@0.36.1" }
targets:
  - name: count
    invoke:
      kind: SQLite.Query
      connection: { kind: SQLite.Connection, file: ":memory:" }
    inputs: { sql: "SELECT 1 AS n", bindings: [] }
```

```console
$ telo check ./orders-bad-source
orders-bad-source/telo.yaml:5:14  error  INVALID_IMPORT_SOURCE  overrides["oci://ghcr.io/telorun/sql"]: 'oci:/registry.acme.example/sql@0.36.1' is not an import source; write a relative path or a ref such as oci://host/repository@version
```

A remote fork with no pin, in `./orders-fork/telo.yaml`:

```yaml
kind: Telo.Application
metadata: { name: OrdersFork, version: 1.0.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.21.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
overrides: { "oci://ghcr.io/telorun/sql": "oci://registry.acme.example/sql@0.36.1" }
targets:
  - name: count
    invoke:
      kind: SQLite.Query
      connection: { kind: SQLite.Connection, file: ":memory:" }
    inputs: { sql: "SELECT 1 AS n", bindings: [] }
```

```console
$ telo publish ./orders-fork oci://registry.acme.example/orders-fork
error [import_unpinned]: overrides["oci://ghcr.io/telorun/sql"] oci://registry.acme.example/sql@0.36.1 has no pin. Run telo upgrade ./orders-fork to write one.

$ telo deploy ./orders-fork
error [ERR_DEPLOY_IMPORT_UNPINNED]: orders-fork/telo.yaml: overrides["oci://ghcr.io/telorun/sql"] names 'oci://registry.acme.example/sql@0.36.1' with no integrity pin. Run `telo upgrade` to write one.

$ telo upgrade ./orders-fork
  =  SQLite  already at 0.21.0, pinned
  +  overrides["oci://ghcr.io/telorun/sql"]  already at 0.36.1, pinned
```

After, the override in `./orders-fork/telo.yaml` is pinned, and both commands accept it:

```yaml
kind: Telo.Application
metadata: { name: OrdersFork, version: 1.0.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.21.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
overrides: { "oci://ghcr.io/telorun/sql": "oci://registry.acme.example/sql@0.36.1#sha256-Lw8rTq3nZ1vYc6Jm9hXk4sPb2dUe7gAo5fRi0tKyNxM" }
targets:
  - name: count
    invoke:
      kind: SQLite.Query
      connection: { kind: SQLite.Connection, file: ":memory:" }
    inputs: { sql: "SELECT 1 AS n", bindings: [] }
```

Editing that fork links it like any other module. The override value names the fork's repository, so it is a site and is rewritten; no import names the fork's repository, so no key is written for it:

```console
$ telo module eject oci://registry.acme.example/sql@0.36.1 ./orders-fork/vendor/sql --link ./orders-fork
Verified oci://registry.acme.example/sql@0.36.1#sha256-Lw8rTq3nZ1vYc6Jm9hXk4sPb2dUe7gAo5fRi0tKyNxM
Wrote ./orders-fork/vendor/sql (33 files; omitted nodejs/sql.mjs, rebuilt from nodejs/src)
Linked ./orders-fork/telo.yaml: overrides["oci://ghcr.io/telorun/sql"] oci://registry.acme.example/sql@0.36.1#sha256-Lw8rTq3nZ1vYc6Jm9hXk4sPb2dUe7gAo5fRi0tKyNxM -> ./vendor/sql
Install dependencies in: ./orders-fork/vendor/sql/nodejs
```

After:

```yaml
kind: Telo.Application
metadata: { name: OrdersFork, version: 1.0.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.21.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
overrides: { "oci://ghcr.io/telorun/sql": ./vendor/sql }
targets:
  - name: count
    invoke:
      kind: SQLite.Query
      connection: { kind: SQLite.Connection, file: ":memory:" }
    inputs: { sql: "SELECT 1 AS n", bindings: [] }
```

Under `-o json`, `rewritten` holds one entry, at `"path": "overrides[\"oci://ghcr.io/telorun/sql\"]"`, whose `source` is the pinned fork ref. Moving to a newer fork version takes two steps: write its ref back as the value, `"oci://ghcr.io/telorun/sql": "oci://registry.acme.example/sql@0.36.2"`, then link it the same way; back to upstream, `telo module eject oci://ghcr.io/telorun/sql@0.38.0 ./vendor/sql-0.38.0 --link ./orders-fork` moves the one value.

A module whose build relied on `tsconfig.json` moves that to the module's own files. Before, `./acme-greeting/nodejs/tsconfig.json` held `{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }` and `./acme-greeting/nodejs/src/index.ts` imported `./src/format.ts` as `"@/format"`. After the fixed build configuration, that import no longer resolves:

```console
$ telo run ./acme-greeting/tests/greet.yaml
ERR_CONTROLLER_BUILD_FAILED: Failed to build controller from source "/work/acme-greeting/nodejs/src/index.ts":
Could not resolve "@/format". If it is a dependency of /work/acme-greeting/nodejs, install that package's dependencies there and run again. tsconfig.json is not read, so an alias belongs in package.json "imports".
```

The alias moves to `./acme-greeting/nodejs/package.json`, and the import becomes `"#format"`:

```json
{
  "name": "@acme/greeting",
  "private": true,
  "type": "module",
  "imports": { "#format": "./src/format.ts" }
}
```

A JSX entry rendering with a runtime other than React names that runtime in the file. Before, `./acme-widgets/nodejs/tsconfig.json`:

```json
{ "compilerOptions": { "jsx": "react-jsx", "jsxImportSource": "preact" } }
```

After, the first line of `./acme-widgets/nodejs/src/panel.tsx`, with the `tsconfig.json` left to the type-check:

```tsx
/** @jsxImportSource preact */
```

A copy shared by several applications, outside this one's directory, in `./orders-shared/telo.yaml`:

```yaml
kind: Telo.Application
metadata: { name: OrdersShared, version: 1.0.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.21.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
overrides: { "oci://ghcr.io/telorun/sql": ../forks/sql }
targets:
  - name: count
    invoke:
      kind: SQLite.Query
      connection: { kind: SQLite.Connection, file: ":memory:" }
    inputs: { sql: "SELECT 1 AS n", bindings: [] }
```

`telo run`, `telo package` and `telo deploy` use `../forks/sql` as it is. Publishing outside a release workspace treats it as a sibling at its derived destination:

```console
$ telo publish ./orders-shared oci://registry.acme.example/orders-shared
error [sibling_not_published]: 1 imported sibling does not resolve at its published location — publish it first: overrides["oci://ghcr.io/telorun/sql"] ../forks/sql -> oci://registry.acme.example/forks/sql@0.36.0
```

Publishing the fork there first, or moving the copy inside `./orders-shared`, lets the application publish. When `./orders-shared` is a module of a release workspace and `./forks/sql` is not, the plan refuses it first:

```console
$ telo release check
error  IMPORT_TARGET_NOT_RELEASED  orders-shared imports '../forks/sql' by relative path at overrides["oci://ghcr.io/telorun/sql"]. It lies outside orders-shared, so publishing writes the import as the ref the workspace assigns it — but the workspace releases no module there. Import a module the workspace releases, or move the copy inside orders-shared.
```

Inside a release workspace, a consumer overriding a module with the workspace's own copy is respelled with its imports. Before, `examples/orders/telo.yaml`:

```yaml
kind: Telo.Application
metadata: { name: OrdersExample, version: 1.0.0 }
imports:
  SQLite: ../../modules/sqlite
overrides: { "oci://ghcr.io/telorun/sql": ../../modules/sql }
targets:
  - name: count
    invoke:
      kind: SQLite.Query
      connection: { kind: SQLite.Connection, file: ":memory:" }
    inputs: { sql: "SELECT 1 AS n", bindings: [] }
```

```console
$ telo release imports examples/orders --as=published -o json
{
  "ok": true,
  "as": "published",
  "dryRun": false,
  "check": false,
  "rewritten": [
    { "manifest": "examples/orders/telo.yaml", "path": "imports.SQLite", "source": "../../modules/sqlite", "to": "oci://ghcr.io/telorun/sqlite@0.21.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ" },
    { "manifest": "examples/orders/telo.yaml", "path": "overrides[\"oci://ghcr.io/telorun/sql\"]", "source": "../../modules/sql", "to": "oci://ghcr.io/telorun/sql@0.36.0#sha256-Qz8vXo1kR4bT2nLw9cYfP3aHjE6uMdS0gVt7iBxN5pk" }
  ],
  "keptRelative": [],
  "errors": []
}
```

After:

```yaml
kind: Telo.Application
metadata: { name: OrdersExample, version: 1.0.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.21.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
overrides: { "oci://ghcr.io/telorun/sql": "oci://ghcr.io/telorun/sql@0.36.0#sha256-Qz8vXo1kR4bT2nLw9cYfP3aHjE6uMdS0gVt7iBxN5pk" }
targets:
  - name: count
    invoke:
      kind: SQLite.Query
      connection: { kind: SQLite.Connection, file: ":memory:" }
    inputs: { sql: "SELECT 1 AS n", bindings: [] }
```

A release workspace whose module `modules/orders` imports `sqlite` by a pinned ref plans from the manifest cache. On an empty cache with the registry unreachable, and with a cached manifest's bytes edited:

```console
$ telo release status
error [import_unreachable]: modules/orders: imports.SQLite oci://ghcr.io/telorun/sqlite@0.21.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ cannot be read: ghcr.io did not answer. Run again when it is reachable, or warm the cache with telo install.
$ echo $?
75

$ telo release check
error [import_pin_mismatch]: modules/orders: imports.SQLite oci://ghcr.io/telorun/sqlite@0.21.0 is cached with bytes whose pin is sha256-Xr4tQ9mLp2vNc7Ws1Bk6Hd0Jf3Gu8Ya5Ze2Io7Ux9Ns, not sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ.
```

A module bundling a private workspace package publishes without its source. `./modules/reporting/telo.yaml`:

```yaml
kind: Telo.Library
metadata: { name: Reporting, version: 0.4.0 }
exports: { kinds: [Render] }
---
kind: Telo.Definition
metadata: { name: Render }
extends: Telo.Operation
controllers: ["pkg:telo/local/js?path=./nodejs/reporting.mjs&local_path=./nodejs/src/index.ts#Render"]
schema: { type: object, additionalProperties: false }
inputType: { type: object, properties: { total: { type: number } }, required: [total] }
outputType: { type: object, properties: { text: { type: string } }, required: [text] }
```

with `./modules/reporting/nodejs/package.json`:

```json
{
  "name": "@acme/reporting",
  "private": true,
  "type": "module",
  "dependencies": { "@acme/format": "workspace:*" }
}
```

```console
$ telo publish ./modules/reporting oci://registry.acme.example/reporting
warning: source not published, so this version cannot be ejected: nodejs/src/index.ts bundles @acme/format, a private workspace package. Move it into the module or publish it.
Published oci://registry.acme.example/reporting@0.4.0
```

## Verify

- A published stdlib module with JS source has exactly one selector-less `source` entry in `layers:`; `console`'s holds only its JS code, and its copy runs an edited controller on Node. `telo run` from a cold cache and `telo install --platform …` fetch no `source` blob.
- Installing in a package root of an extracted copy gives each direct dependency at the version the published bundle inlined, and each entry builds and runs. `ui-react`'s copy lists `react` and `react-dom` at `19.2.3`; `mcp-server`'s lists no `@telorun/http-dispatch`.
- `http-server`'s bundle holds no `http-dispatch` code, its tests pass, and its installed copy serves a route with an edit in place.
- Every standard-library controller and browser bundle is byte-identical before and after the fixed build configuration. A copy under a project whose root `tsconfig.json` sets `paths`, `experimentalDecorators` and `jsxImportSource` builds the same bundle as one under an empty directory. No copy holds a `tsconfig.json` the layer shipped, and `telo deploy build` lists none among its inputs.
- `ui-react-radix` publishes a `source` layer with no warning although it imports types from `ui-react` by relative path.
- With its dependencies installed, `telo sbom ./vendor/sqlite` lists `pkg:npm/better-sqlite3` and `pkg:generic/sqlite` at the original's versions with no `SBOM_INCOMPLETE`; an ejected `http-server` lists `@scalar/fastify-api-reference` and `@scalar/api-reference` at `1.80.0`.
- An ejected `sqlite`'s `sources:` block equals the authored one, its `telo.yaml` has no `layers:`, no `sources.yaml` is in the copy, and `telo release stage` on it in a release workspace verifies every entry and fetches nothing.
- `tesseract-lang/spa` publishes no `source` layer, and its copy holds its built files and no `sources:` block. No published `telo.yaml` holds `sources:`.
- A copy listed in a workspace, its dependencies hoisted above it, builds.
- `telo release status` plans no `sql` bump for any of these:
  - an edit confined to `modules/sql/nodejs/tests/`;
  - a `devDependencies` or `scripts` edit;
  - a `lib`, `types`, `declaration` or `target` edit in the shared base `tsconfig.json`;
  - a lockfile refresh that moves no inlined package;
  - a telo release that touches no module.

  An edit under `nodejs/src/` plans one.
- An untracked `scratch.ts` beside the entry and an edit to a colocated `*.test.ts` leave the `source` integrity unchanged. `sql`'s layer holds `nodejs/src/schema/schema-driver.ts`, which its code imports only as a type.
- A parent with a nested `chat/telo.yaml` publishes two `source` layers, each listed only in its own index, and eject writes both with the nested import's relative pin dropped.
- The Example's `reporting` module publishes with the warning and no `source` entry, as does one importing `../../shared/format.ts`; ejecting either gives `source_not_published`.
- With `@acme/format@1.2.0` not private and absent from the test registry, `telo publish` succeeds with the `source` layer and contacts no npm registry; the copy's `nodejs/package.json` lists `"@acme/format": "1.2.0"`. A workspace package publishing only `dist` publishes on every run.
- In a workspace whose module imports `sqlite` by a pinned `oci://` ref: after `telo install`, with the network off, `telo release status` plans and its layer digests equal a later real publish; on an empty cache with the registry unreachable it fails naming `imports.SQLite` and the ref, exit 75; with a cached manifest's bytes edited it fails with `import_pin_mismatch`. One invocation planning several modules that reach `sql` reads its manifest once.
- Eject refusals:
  - a tampered layer blob makes eject write nothing;
  - a pre-source version exits non-zero with `source_not_published`;
  - before install, where no `node_modules` above the copy holds the dependency, running an ejected module fails with `ERR_CONTROLLER_BUILD_FAILED` naming the package root.
- Prebuilt files:
  - an ejected `sql` holds no `nodejs/sql.mjs`, and on a host without the bundler its load fails naming that file;
  - an ejected `sqlite` holds all 20 `native:` addons.
- The Example's `Orders` application, with an edit under `./vendor/sql/nodejs/src`:
  - runs the edit in `SQLite.Query`;
  - holds one `sql` module in its load;
  - fetches no blob of `oci://ghcr.io/telorun/sql`, under `telo run` and `telo install` alike;
  - reports a schema error in the copy at `./vendor/sql/telo.yaml`'s own line, exit 1;
  - with an unedited ejected `http-client` linked beside dependencies that carry warnings today, keeps `telo check`'s exit status and warning count unchanged;
  - runs the edit offline from its `telo package` output, lists `./vendor/sql` as a local module in `telo sbom`, and publishes it nested and pinned;
  - with `./vendor/sql` deleted, gives one `IMPORT_UNRESOLVED` at `overrides["oci://ghcr.io/telorun/sql"]`.
- `OVERRIDE_OUTDATED`, on both analyzers: `sqlite` asking for `sql` 0.37.0 over a 0.36.0 copy gives one warning and exit 0; asking for 0.36.4, or a copy raised to 0.37.0, gives none; two importers asking for 0.37.0 and 0.38.0 give one naming 0.38.0.
- An `https://` repository whose path holds `/@acme/` is accepted as an `overrides:` key and links.
- `telo deploy` refuses `OrdersFork` until its override is pinned, and `telo upgrade` pins it.
- `OrdersFork` with a wrong pin on its override value is refused with the import's integrity refusal by `telo check` and by both kernels at boot, while the redirected `sqlite` edge's own pin is never checked.
- A scoped `Telo.Import` of `oci://ghcr.io/telorun/sql@0.36.0` under that application resolves to `./vendor/sql` in `telo check` and at run time alike, pinned in `tests/check-run-agreement.yaml`.
- `--link ./invoicing` leaves `imports.Sql` with `source: ./vendor/sql`, no `integrity:` and no other byte changed.
- A test application importing `./audit-log` and linked to `./vendor/sql` loads one `sql` module, and an edit in the copy runs through `SQLite.Connection`.
- `OrdersShared` publishes with `sibling_not_published` naming the override, and succeeds once `oci://registry.acme.example/forks/sql@0.36.0` is published, its published `telo.yaml` holding the override pinned. In a release workspace, `telo release check` gives the `IMPORT_TARGET_NOT_RELEASED` shown.
- In `Orders`, the unversioned `--link` ref writes `0.36.0`, verified against `sqlite`'s own pin, with `0.36.1` published.
- `Invoicing`, linked to `./vendor/sql` and then to `./vendor/sql-0.36.1`, loads one `sql` module and names the first directory nowhere. Emptying `./vendor/sql` and repeating the first command succeeds.
- An application importing only `http-client`, linked, then with `./vendor/http-client` emptied and the unversioned command repeated, succeeds, prints the newest-version line and changes no other byte; relinking it unversioned into a new directory also takes the newest version and says so.
- Linking the fork in `OrdersFork` leaves exactly one key; the load holds one `sql` module, fetches neither remote `sql`, and gives no `UNUSED_DECLARATION`. A following upstream link to `./vendor/sql-0.38.0` changes only that value. With the value set back to `oci://registry.acme.example/sql@0.36.2`, the unversioned fork link writes `0.36.2` and moves the value; without that edit it exits with `module_not_imported`, `<dir>` and the application untouched.
- `Orders` with a leftover `overrides: { "oci://ghcr.io/telorun/postgres": ./vendor/postgres }` publishes with `./vendor/postgres` deleted, holding an unbuildable copy, or with an unpinned remote value in its place; the published `telo.yaml` has no such key, no layer holds `./vendor/postgres`, and editing the entry plans no bump. An application whose relative `Sql: ../sql` publishes as a ref to `oci://registry.acme.example/sql`, beside an unused override keyed by that repository, publishes without the override and its published run loads `../sql`'s artifact. A hand-written `A → B`, `B → ./dir` resolves edges naming A to B's remote under both `telo check` and `telo run`.
- A fixture's `shape.ts` reached only by `import { Shape } from "./shape.js"` used as a type, a JSDoc `import("./types.js")` target and a `#types` alias target all land in the `source` layer.
- `--link` refusals:
  - `--link ./billing`, and an application holding only a stale override, exit non-zero with `module_not_imported`, and `<dir>` and the application are untouched;
  - `--link ./audit-log` exits 2, fetches nothing and leaves `./vendor/sql` absent.
- A dry-run publish of an unedited ejected `sqlite` builds a controller bundle holding no `sql` code, with `@telorun/sql` external. A third-party module importing `sql` by a pinned `oci://` ref, with `@telorun/sql` in its code, publishes, and its load holds one `sql` module scope.
- The Example's malformed overrides give the two `SCHEMA_VIOLATION`s, the `UNUSED_DECLARATION`, `OrdersBadTarget`'s `INVALID_IMPORT_TARGET`, `OrdersBadSource`'s `INVALID_IMPORT_SOURCE` and, for `OrdersFork`, the `import_unpinned` shown; the linked `Orders` and an application whose only `sql` import is direct give no `UNUSED_DECLARATION`. A child application's load ignores its parent's overrides.
- `telo release imports examples/orders --as=published` writes the override value shown, `--as=relative` returns the file byte-identical, and `--check` passes on the relative form; with `sql` plan-bumped the value is a `keptRelative` entry with `cause: plan-bumped` and exit 1; a value naming a non-workspace fork or a copy inside the consumer is left alone. Eject and `telo release imports` entries parse with one schema, and neither payload has an `alias` or `override` member.
- Publishing the ejected copy back to the original destination at the unchanged version is refused by the pin gate.
- A pre-source runtime loads a republished module unchanged.
