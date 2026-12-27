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
- Layer role `source` in the `layers:` index — singleton per index, no selector, holds the module's own files its JS builds read, with a generated `package.json` and `tsconfig.json`, and the module's `sources:` block.
- `sources.yaml` at the root of the `source` layer — the `sources:` block the publisher removed from `telo.yaml`, which eject puts back into the copy's manifest.
- `telo module eject <ref> <dir>` — writes the verified module into `<dir>` as an editable working copy.
- `telo module eject --link <manifest>` — rewrites the import sites of the ejected module in `<manifest>` (a file, or a directory holding `telo.yaml`) to `<dir>`, and on a `Telo.Application` writes its `overrides:` entry.
- `-o json` result of `telo module eject`: `{ module, version, integrity, directory, files, omitted, packageRoots, rewritten, override }`.
- `overrides:` on `Telo.Application` — a map from a module repository to an import source, applied to every import edge of the application's load graph.
- Eject failure codes `source_not_published`, `module_not_imported`.
- `OVERRIDE_OUTDATED` — `telo check` warning at an `overrides:` entry whose target is a major or minor behind what a redirected import asks for.
- `telo publish` warning that a module's source is not published, naming the file or package no registry serves.

**Changed**
- Published module artifacts gain the `source` layer; every module with JS source or a `sources:` block republishes once (its `layers:` index changes its pin).
- `UNUSED_DECLARATION` also covers an `overrides:` entry no loaded import uses.
- `http-dispatch` declares `exports.code` for `@telorun/http-dispatch`, so `http-server` no longer inlines it.
- `ERR_CONTROLLER_BUILD_FAILED` for an unresolved bare specifier names the package root and says its dependencies are not installed.
- The "controller bundle not found" failure says, when the module's source is present, that this host cannot build it.
- An error in an imported artifact stays an error, not a warning, when that artifact reaches a module an override supplies.
- `IMPORT_UNRESOLVED` and `INVALID_IMPORT_TARGET` are also reported at `overrides.<key>`, and `import_unpinned` covers an override source.
- `telo upgrade` moves and pins a remote `overrides:` source; `telo deploy` refuses a used one without a pin (`ERR_DEPLOY_IMPORT_UNPINNED`).
- `kernel/specs/module-artifact.md` gains the `source` role and a Source layer section, and its account of why `sources:` leaves `telo.yaml` says that the `source` layer carries the block and that an edit to it moves the pin.

**Removed**
- None.

## Vocabulary

`+1 −0` — the `source` layer role belongs to the artifact format and is Surface only.

**`overrides:` on `Telo.Application`.**
- **Need** — the Example's `Orders` application imports only `oci://ghcr.io/telorun/sqlite` pinned, and its `SQLite.Query` runs the `sql` module's controller. A copy of `sql` must replace the original that `sqlite`'s own pinned import reaches, and the application has no import of `sql` to point at the copy; without a root-level substitution that manifest cannot be written.
- **Existing vocabulary** loses: an `imports:` entry redirects only the edges its own module declares, never one inside a pinned dependency.
- **A module** loses: substitution happens while the import graph is loaded, before any module's kinds exist.
- **Widening `imports:`** (an entry flagged to apply graph-wide) loses: an alias is a name in one module's scope, while an override is keyed by repository and binds no name; one key would carry two meanings.
- **Replacing a term** loses: nothing existing redirects transitive edges.
- **Future uses** — trying a fix to a deep dependency before its release (`overrides: { "oci://ghcr.io/telorun/http-client": ../forks/http-client }`), and pointing every edge at a fork published elsewhere (`overrides: { "oci://ghcr.io/telorun/postgres": "oci://registry.acme.example/postgres@0.18.2#sha256-Hk3pV9qLx2mN7cR4tY1wZ8bF5sD0aJ6uE3gK9iO2lQe" }`).
- **Editor** — completion and hover for the key, and the key pattern refusing a version or pin, come from the built-in `Telo.Application` schema through the generic schema reader every Application key uses, and studio renders it through its generic schema-driven form, as it does any map-valued key. The value is a plain string; no new editor work.

## Impact

**Performance** — None on any hot path: load adds one map lookup per import edge only when `overrides:` is present, and no runtime or cache warm fetches the `source` layer. Release cost: every module with JS source or a `sources:` block republishes once (over 120 language-data modules among them), and afterwards a comment-only or type-only edit in shipped source releases the module and its pinned dependents, which the stripped bundle alone did not. So does an edit to `sources:` that changes no staged byte, such as a moved upstream URL.

**Complexity** — Four pieces to maintain:
- the publisher's `source` layer: a file set and two generated files read off the build, the `sources:` block, a reader of type-only relative imports, a closed list of bundler-read `tsconfig.json` options, and one warning;
- `telo module eject` with `--link` site rewriting;
- override resolution in both analyzers' loaders (which `telo check`, `telo install` and the language server read) and in the kernels' runtime import loading, with used overrides recorded as edges of the root, one severity rule and one diagnostic (`OVERRIDE_OUTDATED`);
- a new role in four layer-index readers (Node and Rust, analyzer and kernel).

## Solution

### Publishing the source

Publish writes one `source` layer whenever the authored manifest has a `sources:` block or the published one keeps a **source pointer**:
- a `pkg:telo/local/js` candidate's `local_path`;
- an `exports.code` entry's `source`;
- an `exports.browser` entry's `source`.

The publisher keeps all three in the published manifest. A `pkg:cargo` candidate is not a source pointer: its crate depends on `telorun-sdk`, which no registry serves, so a copy could not build it. The role names no language, so crates can join the layer unchanged once that dependency is published. A module with neither publishes no `source` layer; one with only a `sources:` block, such as a language-data module, publishes a layer holding `sources.yaml` alone. There is no opt-in or opt-out.

**What the layer holds** is read off the build that made the bundles, never off directories, ignore files or declared fields, `sources.yaml` excepted:
- the module's own files the build read — inside the module directory and beneath no `node_modules`;
- the module's own files those import only as types (`import type`, `export type`, `import("…")` of a relative path), followed transitively, since the person editing the copy opens them;
- a generated `package.json`;
- a generated `tsconfig.json`;
- `sources.yaml`, when the module declares `sources:`.

A file another layer carries is not repeated. Tests, docs and scratch files are absent unless shipped code imports them, so editing them moves no pin. Ambient `.d.ts` files nothing imports are absent too, and so is a file outside the module that its code imports only as a type (`ui-react-radix` names `ui-react`'s contract that way). The copy still builds; an editor shows those type imports unresolved.

A nested module's own `layers:` index carries its own `source` layer for the code it owns; a file belongs to the innermost module directory containing it.

**`package.json`** keeps `name`, `private`, `type`, `sideEffects`, `imports` and `browser`. Its `dependencies` are generated: each package the module's own files import and the build inlined, at the exact inlined version. No declared dependency field is copied. Packages the kernel supplies (`@telorun/sdk`, a sibling module's `exports.code`) are never inlined, so they never appear. The `sbom` layer already lists every inlined package with its version, so these versions move no pin the artifact would not move anyway.

**`tsconfig.json`** holds only the options that change the bundle, with `extends` resolved: `baseUrl`, `paths`, `jsx`, `jsxFactory`, `jsxFragmentFactory`, `jsxImportSource`, `experimentalDecorators`, `useDefineForClassFields`, `verbatimModuleSyntax`. A `paths` target outside the module is dropped. `target` is never written; `useDefineForClassFields` is, when the resolved behaviour differs from the bundler's default. It ships beside every generated `package.json`, `{}` when none is set: the bundler reads the nearest one going up, so without it a copy inside a TypeScript project would build with that project's options.

**`sources.yaml`** holds the authored `sources:` block and nothing else. Publish removes the block from `telo.yaml` because no consumer reads it, but a copy needs it: it names each staged native addon and asset for `telo sbom` and `telo audit`, pins the files on disk, and lets `telo release stage` replace them. The notices it names ship in `common`. A crate named by `build.cargo` does not ship, so `telo release stage --pin` of such a source fails in a copy, naming the crate. A nested module's block is in its own `source` layer.

No lockfile ships. A copy's transitive third-party dependencies resolve at install time and may differ from those inlined in the published bundle, and the guide says so. Other packages' code is referenced by version, never vendored.

**When the source cannot be rebuilt elsewhere**, publish succeeds, leaves that module's `source` layer out, `sources.yaml` with it, and prints a warning naming the cause:
- a file outside the module directory the build read through a relative path;
- an inlined workspace package that is `private: true` or has no version. A package installed under `node_modules` counts as servable; no registry is asked.

**Standard library** — `http-dispatch` is the one sibling module package still inlined from source and served by no registry. It gains an `exports.code` entry for `@telorun/http-dispatch`, as every other module library has, so the kernel supplies it and `http-server`'s copy installs.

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
- When any module in the artifact declares a source pointer and its index has no `source` layer (a version older than this feature, a transport serving no layers, or code no registry serves), eject refuses with `source_not_published`, naming the module, the version, both causes and `telo module versions`.
- A module with no pointer ejects with its built files kept, and with its `sources:` block when its version published one.

### Linking the copy

`--link <manifest>` takes a file, or a directory holding `telo.yaml`; it has no default.

Eject first loads the importer's graph, with its existing overrides applied except the one for the ejected repository. Only that load is fetched before `<dir>` is complete. An import that cannot be resolved does not stop it, so repeating the command into an emptied `<dir>` works.

**Version** — a ref without a version takes the version that graph loads, verified against that import's own pin, and eject prints it. Version reconciliation already picks one per repository. When no loaded import names a version, the newest is taken. A version written in the ref is the user's choice and is used as given.

**Import sites** — a site in the importer or its partials belongs to the ejected repository when its source names that repository (host and repository path, at any version, tag or pin), or, on an Application, when it resolves to the place the current override for that repository names. The second half keeps a later link from leaving a direct import on the old copy.

Eject then:
- **Rewrites** each such site to the relative path from its declaring file to `<dir>`, unpinned. An object-form entry gets its `source` respelled and its `integrity:` removed. Edits are byte splices; other bytes are untouched.
- **Overrides** — when the importer is a `Telo.Application`, writes or replaces `overrides: { <repository>: <relative path to dir> }`.
- **Refuses** with `module_not_imported` when nothing an Application loads imports the repository, or when a Library has no import site naming it. A Library cannot link a module it reaches only transitively, because it has no `overrides:`. When some import failed to resolve and nothing else reaches the repository, eject reports those failures instead.

A Library takes a newer copy by ejecting into the same emptied directory without `--link`, or by changing its one relative path; the refusal says so.

The importer is written only after `<dir>` is complete.

### Overrides

`overrides:` on a `Telo.Application`:
- **Key** — a module repository (`oci://<host>/<repository>`, or an http(s) URL without fragment). Its schema pattern refuses a `#` anywhere and an `@` in an `oci://` key (an http(s) path may hold a scope such as `/@acme/`), so a key carrying a version or pin is `SCHEMA_VIOLATION` at `overrides.<key>`.
- **Value** — an import source, with the same grammar and refusals as an `imports:` source.

An override applies at every resolution of an import edge under the application, before anything is fetched:
- in the analyzer's loader (Node and Rust), which `telo check`, `telo install` and the language server read;
- in the kernels' runtime import loading, scoped `Telo.Import` included.

An edge whose repository equals a key resolves to the override instead, and the original is never fetched. Version reconciliation then runs over the graph as resolved, matching repositories with the same location reader. Dependents' bytes and pins are unchanged, and `telo check` and both kernels resolve identically.

**In the load graph** an override some import uses is an edge the root application writes, and every redirected edge points at its target and carries the override's source; the original ref is kept only as what was asked for. A relative target is therefore the user's own module to every reader: `telo package` and `telo deploy` build and carry it, and `telo sbom` and `telo audit` record it as local, deciding that from the module's origin and not from who imported it.

**Where findings go:**
- an error inside the copy — at the copy's own file and line;
- a dependent artifact the copy breaks — an error at the root's `imports.<Alias>`. An artifact's errors stay errors when it reaches, at any depth, a module an override supplies: nobody published that pair, so the application's author owns it;
- a target that is missing or not importable — `IMPORT_UNRESOLVED` or `INVALID_IMPORT_TARGET` once, at `overrides.<key>`;
- a target behind what is asked — `OVERRIDE_OUTDATED`, a warning at `overrides.<key>`, when a redirected import asks for a higher major, or the same major and a higher minor, than the target's `metadata.version`. It names the highest version asked for and its importer. A patch difference and a target ahead are silent. It ends when the user re-ejects, or merges the change and raises the copy's `metadata.version`. Asked versions are read from the refs in loaded modules, so the original is still never fetched.

**Other rules:**
- **Unused entries** — an entry whose repository no loaded import names, and whose target none resolves to, gets `UNUSED_DECLARATION`. It is not loaded, packaged or deployed.
- **Nested modules** — an override covers edges into the root module of that repository. A nested-path edge into another artifact keeps its original.
- **Pins** — an overridden edge's pin and `integrity:` are not verified; that is the root's trust decision, and the guide says so.
- **Child applications** — a child application is its own root, so its parent's overrides do not apply to it.
- **Libraries** — `Telo.Library` has no `overrides` key in its schema.
- **Publish, upgrade and deploy** — the one reader of a manifest's import sources also returns `overrides:` values, so publish treats each as an import source, used or not: a relative copy inside the application ships nested and pinned, and a remote fork needs a pin (`import_unpinned`), which `telo upgrade` writes.

### Bookkeeping

- Fragments for `analyzer`, `kernel`, `sdk`, `cli`, `modules/http-dispatch` and `modules/http-server`.
- `telo release floor` on every adopter of `overrides:`, and on `http-dispatch` and `http-server`.
- The `OVERRIDE_OUTDATED` and `UNUSED_DECLARATION` rows of the diagnostics reference, and the modules guide's account of which module packages are inlined.
- A guide section on ejecting and overriding, saying that staged files keep their `sources:` and that replacing one means moving `version` and running `telo release stage --pin`.
- A benefits-ledger entry under For module authors / Standard library.
- `docs/authoring-primer.md` and the nested guides of the changed packages.
- `cli/rust` owes `telo module eject` (listed as polyglot debt, like `telo publish`), and `analyzer/rust` owes `UNUSED_DECLARATION`; the root edge, the severity rule and `OVERRIDE_OUTDATED` ship in both analyzers.

## Decisions

- **A layer role, not a separate artifact or `common`.** A role keeps the source inside the pin chain (import pin → `telo.yaml` → layer digest), and a role decides when a layer is materialized. A referrer artifact is reached through mutable registry metadata outside the pin; `common` would download source on every run.
- **One singleton layer per index, no selector.** Eject always takes all of it; no runtime selects part.
- **Always published, derived from source pointers.** An opt-in leaves the standard library unejectable; a publish flag would make one commit publish two artifacts.
- **Derived from the build, not from directories or declared fields.** Every byte of every layer is in the pin, so tests, docs, dev tooling, the release-written `version` or a type-only compiler option in the layer would release a module and cascade through its pinned dependents. A directory rule needs ignore files, an anchor and exclusions, and still sweeps in untracked files on a hand publish. `git ls-files` makes publish depend on git index state. An allow-list restates what the build reports. Declared dependency fields miss packages bundled from `devDependencies` (`react` in `ui-react`) and keep ones used only as types. Excluding the layer from the bump digest instead would leave a changed `telo.yaml` at an unmoved version, which the pin gate refuses. `sources.yaml` is the one declared part: no build reports where a staged file came from.
- **A warning, not a refusal, for source no registry can rebuild.** A refusal would stop authors with a private shared package from publishing modules that publish today.
- **`exports.code` for `http-dispatch`.** Shipping its files inside `http-server`'s layer duplicates them in each dependent and needs path remapping; an npm release line would serve code the kernel already supplies.
- **No Rust source yet.** Publishing the SDK crates would add a permanent release line for a copy nothing consumes.
- **The publisher generates, eject only extracts.** Only the publisher runs the build; eject stays a pure verified extraction any CLI can implement. Putting `sources:` back is a splice of verified layer bytes, not generation.
- **The `sources:` block travels in the `source` layer, not in the published `telo.yaml`.** Left there, every key it ever gains would raise the floor of the modules using it, and installs would have to learn not to stage a published module's files. Without it in the copy, `telo audit` stops at `SBOM_INCOMPLETE` for `sqlite` and silently stops checking the API reference vendored in `http-server`. Keeping the published `sbom` record beside the copy goes stale at the first edit.
- **References, never vendoring.** Vendoring copies every shared library into every dependent and redistributes third-party source under the module's license.
- **Omit JS bundles the copy's source replaces.** A kept bundle is the kernel's fallback when it cannot build, and would silently run old code after an edit. An explicit build failure on a host without the bundler is the better outcome.
- **No dependency install.** Lifecycle scripts execute module-supplied code at pull time.
- **A root override, not ejecting the chain.** An override changes how an edge resolves without touching any dependent's bytes or pin. This is the pattern Go `replace`, Cargo `[patch]`, npm `overrides` and Bazel `local_path_override` share, all honoured only at the root and applied before version selection. Ejecting every pinned module between the application and the copy would leave the user owning copies nobody edits, re-ejected on every upgrade. A forced winner inside reconciliation would fetch the original's whole closure first.
- **`--link` rewrites and overrides in one step.** Rewriting the application's own import alone never reaches transitive edges. A separate command would split the step the constraint puts on eject. Naming aliases would leave an unnamed alias on the original.
- **Under `--link`, the version comes from the graph.** Requiring one in the ref makes the user look up what a dependency's manifest pins, and a mistyped version lands under every pinned dependent.
- **Relinking matches the current override, with no origin recorded in the copy.** A key in every copy would serve only Libraries; matching on `metadata.name` confuses unrelated modules sharing one.
- **A used override is an edge of the root.** Redirecting the dependent's edge alone leaves the copy classed as third-party code, unpackaged and with its errors demoted; teaching packaging, records, deploy and publish one by one gives each its own rule to forget.
- **`OVERRIDE_OUTDATED` on a minor or major, not on patches.** Telo's breaking changes ship as minors, and a missing code export fails only at load. A warning on every patch would be ignored. `telo upgrade` cannot report it: it edits import text and loads no graph.
- **No check that a copy's dependencies are installed inside it.** Resolving them above the package root is correct in a workspace.
- **`UNUSED_DECLARATION`, not a new code.** It already means an Application declares something nothing uses.

## Example

The `Orders` application imports only the pinned `sqlite` backend, whose own pinned import reaches `oci://ghcr.io/telorun/sql@0.35.0`. The `sql` module's `Query` controller must change. A copy imported by relative path gets no registry identity, so without an override the load would hold both the copy and the original, and `SQLite.Query` would keep running the original.

Before:

```yaml
kind: Telo.Application
metadata: { name: Orders, version: 1.0.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.20.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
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
Version 0.35.0, the one ./telo.yaml loads
Verified oci://ghcr.io/telorun/sql@0.35.0#sha256-Qz8vXo1kR4bT2nLw9cYfP3aHjE6uMdS0gVt7iBxN5pk
Wrote ./vendor/sql (34 files; omitted nodejs/sql.mjs, rebuilt from nodejs/src)
Linked ./telo.yaml: overrides["oci://ghcr.io/telorun/sql"] = ./vendor/sql
Install dependencies in: ./vendor/sql/nodejs
```

The same under `-o json`:

```json
{
  "module": "oci://ghcr.io/telorun/sql",
  "version": "0.35.0",
  "integrity": "sha256-Qz8vXo1kR4bT2nLw9cYfP3aHjE6uMdS0gVt7iBxN5pk",
  "directory": "vendor/sql",
  "files": [
    "telo.yaml",
    "LICENSE",
    "nodejs/package.json",
    "nodejs/tsconfig.json",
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
  "rewritten": [],
  "override": { "manifest": "telo.yaml", "module": "oci://ghcr.io/telorun/sql", "source": null, "to": "./vendor/sql" }
}
```

After — the application has no import of `sql` to rewrite, so only the override is written:

```yaml
kind: Telo.Application
metadata: { name: Orders, version: 1.0.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.20.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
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

Its generated `./vendor/sql/nodejs/tsconfig.json` is `{}`, since `sql` sets no option that changes the bundle. `ui-react-radix`, which compiles JSX, ships:

```json
{ "compilerOptions": { "jsx": "react-jsx" } }
```

The published `sql` manifest's index names the layer these came from:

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
Could not resolve "kysely". The dependencies of /work/orders/vendor/sql/nodejs are not installed; install them there and run again.
```

The user installs dependencies in `./vendor/sql/nodejs` and edits `nodejs/src/`. `telo run` builds the controller from source, the load holds one `sql` module, and the edit runs in `SQLite.Query`; kinds keep their names.

Later, `telo upgrade` moves `SQLite` to a release that pins `sql` 0.36.0, and the copy is a minor behind:

```console
$ telo check .
telo.yaml:5:14  warning  OVERRIDE_OUTDATED  overrides["oci://ghcr.io/telorun/sql"] is 0.35.0, but oci://ghcr.io/telorun/sqlite@0.21.0 imports 0.36.0. Eject 0.36.0 and reapply your change, or merge it into the copy and raise its metadata.version.
```

An edit that removes the `Enum` kind from `./vendor/sql/telo.yaml` breaks `sqlite`, whose own `Enum` extends it. The error stands at the import that brought `sqlite` in, and the check exits 1:

```console
$ telo check .
telo.yaml:4:3  error  EXTENDS_UNKNOWN_TARGET  imports.SQLite: oci://ghcr.io/telorun/sqlite@0.20.0 extends Sql.Enum, which overrides["oci://ghcr.io/telorun/sql"] (./vendor/sql) does not declare
```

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

Moving to a later copy replaces the override:

```console
$ telo module eject oci://ghcr.io/telorun/sql@0.35.1 ./vendor/sql-0.35.1 --link .
Verified oci://ghcr.io/telorun/sql@0.35.1#sha256-Tn2wQa8cJ5vR1xLm4bKd7pYs0hE3uFg9iZo6NjC2kVw
Wrote ./vendor/sql-0.35.1 (34 files; omitted nodejs/sql.mjs, rebuilt from nodejs/src)
Linked ./telo.yaml: overrides["oci://ghcr.io/telorun/sql"] ./vendor/sql -> ./vendor/sql-0.35.1
Install dependencies in: ./vendor/sql-0.35.1/nodejs
```

An application that also imports `sql` directly has both edges linked. Before, `./invoicing/telo.yaml`:

```yaml
kind: Telo.Application
metadata: { name: Invoicing, version: 1.0.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.20.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
  Sql: oci://ghcr.io/telorun/sql@0.35.0#sha256-Qz8vXo1kR4bT2nLw9cYfP3aHjE6uMdS0gVt7iBxN5pk
targets:
  - name: count
    invoke:
      kind: Sql.Query
      connection: { kind: SQLite.Connection, file: ":memory:" }
    inputs: { sql: "SELECT 1 AS n", bindings: [] }
```

```console
$ telo module eject oci://ghcr.io/telorun/sql ./invoicing/vendor/sql --link ./invoicing
Version 0.35.0, the one ./invoicing/telo.yaml loads
Verified oci://ghcr.io/telorun/sql@0.35.0#sha256-Qz8vXo1kR4bT2nLw9cYfP3aHjE6uMdS0gVt7iBxN5pk
Wrote ./invoicing/vendor/sql (34 files; omitted nodejs/sql.mjs, rebuilt from nodejs/src)
Linked ./invoicing/telo.yaml: imports.Sql oci://ghcr.io/telorun/sql@0.35.0 -> ./vendor/sql
Linked ./invoicing/telo.yaml: overrides["oci://ghcr.io/telorun/sql"] = ./vendor/sql
Install dependencies in: ./invoicing/vendor/sql/nodejs
```

After:

```yaml
kind: Telo.Application
metadata: { name: Invoicing, version: 1.0.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.20.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
  Sql: ./vendor/sql
overrides: { "oci://ghcr.io/telorun/sql": ./vendor/sql }
targets:
  - name: count
    invoke:
      kind: Sql.Query
      connection: { kind: SQLite.Connection, file: ":memory:" }
    inputs: { sql: "SELECT 1 AS n", bindings: [] }
```

Under `-o json`, `rewritten` holds one entry per site, in the shape `telo release imports -o json` returns, and `override.source` is the previous value, `null` when there was none:

```json
{
  "rewritten": [
    {
      "manifest": "invoicing/telo.yaml",
      "alias": "Sql",
      "source": "oci://ghcr.io/telorun/sql@0.35.0#sha256-Qz8vXo1kR4bT2nLw9cYfP3aHjE6uMdS0gVt7iBxN5pk",
      "to": "./vendor/sql"
    }
  ],
  "override": { "manifest": "invoicing/telo.yaml", "module": "oci://ghcr.io/telorun/sql", "source": null, "to": "./vendor/sql" }
}
```

A later `--link` to `./invoicing/vendor/sql-0.35.1` moves both `imports.Sql` and the override.

Ejecting a module with native addons keeps every platform's addon and omits only the rebuilt bundle:

```console
$ telo module eject oci://ghcr.io/telorun/sqlite@0.20.0 ./vendor/sqlite
Verified oci://ghcr.io/telorun/sqlite@0.20.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
Wrote ./vendor/sqlite (36 files, 20 of them native addons; omitted nodejs/sqlite.mjs, rebuilt from nodejs/src)
Install dependencies in: ./vendor/sqlite/nodejs
```

A module with staged files gets its `sources:` block back where the published manifest had `layers:`, so `telo sbom` and `telo audit` still know what they are. After `telo module eject oci://ghcr.io/telorun/http-server@"0.52.0" ./vendor/http-server`, the block in `./vendor/http-server/telo.yaml`:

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

A library importing `sql` directly gets its import rewritten, and its object-form entry loses `integrity:`. Before, `./reporting/telo.yaml`:

```yaml
kind: Telo.Library
metadata: { name: Reporting, version: 0.4.0 }
imports:
  Sql:
    source: oci://ghcr.io/telorun/sql@0.35.0
    integrity: sha256-Qz8vXo1kR4bT2nLw9cYfP3aHjE6uMdS0gVt7iBxN5pk
resources: { connection: { kind: Sql.Connection } }
exports: { resources: [totals] }
---
kind: Sql.Query
metadata: { name: totals }
connection: !ref connection
```

```console
$ telo module eject oci://ghcr.io/telorun/sql@0.35.0 ./vendor/sql --link ./reporting
Verified oci://ghcr.io/telorun/sql@0.35.0#sha256-Qz8vXo1kR4bT2nLw9cYfP3aHjE6uMdS0gVt7iBxN5pk
Wrote ./vendor/sql (34 files; omitted nodejs/sql.mjs, rebuilt from nodejs/src)
Linked ./reporting/telo.yaml: imports.Sql oci://ghcr.io/telorun/sql@0.35.0 -> ../vendor/sql
Install dependencies in: ./vendor/sql/nodejs
```

After, `./reporting/telo.yaml`:

```yaml
kind: Telo.Library
metadata: { name: Reporting, version: 0.4.0 }
imports:
  Sql:
    source: ../vendor/sql
resources: { connection: { kind: Sql.Connection } }
exports: { resources: [totals] }
---
kind: Sql.Query
metadata: { name: totals }
connection: !ref connection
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

`./audit-log/telo.yaml` reaches `sql` only through `sqlite`:

```yaml
kind: Telo.Library
metadata: { name: AuditLog, version: 0.2.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.20.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
exports: { resources: [db] }
---
kind: SQLite.Connection
metadata: { name: db }
file: ":memory:"
```

```console
$ telo module eject oci://ghcr.io/telorun/sql ./vendor/sql
error: ./vendor/sql is not empty. Nothing was fetched.

$ telo module eject oci://ghcr.io/telorun/sql@0.35.0 ./vendor/sql --link ./billing
error [module_not_imported]: nothing ./billing/telo.yaml (Telo.Application) loads imports oci://ghcr.io/telorun/sql. Nothing was written.

$ telo module eject oci://ghcr.io/telorun/sql@0.35.0 ./vendor/sql --link ./audit-log
error [module_not_imported]: ./audit-log/telo.yaml (Telo.Library) has no import of oci://ghcr.io/telorun/sql; a library can link only a module it imports itself. If it already imports a local copy, eject into that emptied directory without --link, or change its path. Nothing was written.

$ telo module eject oci://ghcr.io/telorun/sql@0.29.0 ./vendor/sql
error [source_not_published]: oci://ghcr.io/telorun/sql@0.29.0 publishes no source layer: the version predates published sources, or it bundles code no registry serves. Other versions: telo module versions oci://ghcr.io/telorun/sql
```

Malformed and unused overrides, in `./orders-draft/telo.yaml`:

```yaml
kind: Telo.Application
metadata: { name: OrdersDraft, version: 1.0.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.20.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
overrides:
  "oci://ghcr.io/telorun/sql@0.35.0": ../vendor/sql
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
  SQLite: oci://ghcr.io/telorun/sqlite@0.20.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
overrides: { "oci://ghcr.io/telorun/sql": ../vendor/sql }
exports: { resources: [db] }
---
kind: SQLite.Connection
metadata: { name: db }
file: ":memory:"
```

```console
$ telo check ./orders-draft ./audit-log-draft
orders-draft/telo.yaml:6:3  error  SCHEMA_VIOLATION  overrides key "oci://ghcr.io/telorun/sql@0.35.0" names a version; an override key is a repository without version or pin
orders-draft/telo.yaml:7:3  warning  UNUSED_DECLARATION  overrides["oci://ghcr.io/telorun/sqll"] is declared, but no import this application loads names that repository
audit-log-draft/telo.yaml:5:1  error  SCHEMA_VIOLATION  Telo.Library has no property "overrides"
```

A remote fork with no pin, in `./orders-fork/telo.yaml`:

```yaml
kind: Telo.Application
metadata: { name: OrdersFork, version: 1.0.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.20.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
overrides: { "oci://ghcr.io/telorun/sql": "oci://registry.acme.example/sql@0.35.1" }
targets:
  - name: count
    invoke:
      kind: SQLite.Query
      connection: { kind: SQLite.Connection, file: ":memory:" }
    inputs: { sql: "SELECT 1 AS n", bindings: [] }
```

```console
$ telo publish ./orders-fork oci://registry.acme.example/orders-fork
error [import_unpinned]: overrides["oci://ghcr.io/telorun/sql"] oci://registry.acme.example/sql@0.35.1 has no pin. Run telo upgrade ./orders-fork to write one.

$ telo deploy ./orders-fork
error [ERR_DEPLOY_IMPORT_UNPINNED]: orders-fork/telo.yaml: overrides["oci://ghcr.io/telorun/sql"] names 'oci://registry.acme.example/sql@0.35.1' with no integrity pin. Run `telo upgrade` to write one.

$ telo upgrade ./orders-fork
  =  SQLite  already at 0.20.0, pinned
  +  overrides["oci://ghcr.io/telorun/sql"]  already at 0.35.1, pinned
```

After, the override in `./orders-fork/telo.yaml` is pinned, and both commands accept it:

```yaml
kind: Telo.Application
metadata: { name: OrdersFork, version: 1.0.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.20.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
overrides: { "oci://ghcr.io/telorun/sql": "oci://registry.acme.example/sql@0.35.1#sha256-Lw8rTq3nZ1vYc6Jm9hXk4sPb2dUe7gAo5fRi0tKyNxM" }
targets:
  - name: count
    invoke:
      kind: SQLite.Query
      connection: { kind: SQLite.Connection, file: ":memory:" }
    inputs: { sql: "SELECT 1 AS n", bindings: [] }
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

`http-dispatch` declares its code so that `http-server` stops inlining it. The `exports:` block of `modules/http-dispatch/telo.yaml`, before:

```yaml
exports:
  kinds: [Cookie, HostCookie, Outcomes, Request, SecureCookie, UnprefixedCookie]
  resources: [CookieAttributeValue, RequestHead]
```

After:

```yaml
exports:
  kinds: [Cookie, HostCookie, Outcomes, Request, SecureCookie, UnprefixedCookie]
  resources: [CookieAttributeValue, RequestHead]
  code:
    - { specifier: "@telorun/http-dispatch", format: js, path: ./nodejs/http-dispatch.mjs, source: ./nodejs/src/index.ts }
```

## Verify

- A published stdlib module with JS source has exactly one selector-less `source` entry in `layers:`; `console`'s holds only its JS code, and its copy runs an edited controller on Node. `telo run` from a cold cache and `telo install --platform …` fetch no `source` blob.
- Installing in a package root of an extracted copy gives each direct dependency at the version the published bundle inlined, and each entry builds and runs. `ui-react`'s copy lists `react` and `react-dom` at `19.2.3`; `mcp-server`'s lists no `@telorun/http-dispatch`.
- `http-server`'s bundle holds no `http-dispatch` code, its tests pass, and its installed copy serves a route with an edit in place.
- A fixture with a `@/*` path alias and decorators builds from its copy to the published behaviour; `sql` ships `{}`, and `ui-react-radix` ships one holding only `jsx`, with a `source` layer and no warning although it imports types from `ui-react` by relative path. A copy under a project whose root `tsconfig.json` sets `experimentalDecorators`, `jsx` and a matching `paths` alias builds the same bundle as one under an empty directory.
- With its dependencies installed, `telo sbom ./vendor/sqlite` lists `pkg:npm/better-sqlite3` and `pkg:generic/sqlite` at the original's versions with no `SBOM_INCOMPLETE`; an ejected `http-server` lists `@scalar/fastify-api-reference` and `@scalar/api-reference` at `1.80.0`.
- An ejected `sqlite`'s `sources:` block equals the authored one, its `telo.yaml` has no `layers:`, no `sources.yaml` is in the copy, and `telo release stage` on it in a release workspace verifies every entry and fetches nothing.
- `tesseract-lang/spa` publishes a `source` layer holding only `sources.yaml`. No published `telo.yaml` holds `sources:`, and `telo release floor` measures the same floor with and without the block.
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
  - reports a schema error in the copy at `./vendor/sql/telo.yaml`'s own line, and removing a kind `sqlite` extends as an error at `imports.SQLite`, both exiting 1;
  - runs the edit offline from its `telo package` output, lists `./vendor/sql` as a local module in `telo sbom`, and publishes it nested and pinned;
  - with `./vendor/sql` deleted, gives one `IMPORT_UNRESOLVED` at `overrides["oci://ghcr.io/telorun/sql"]`.
- `OVERRIDE_OUTDATED`, on both analyzers: `sqlite` asking for `sql` 0.36.0 over a 0.35.0 copy gives one warning and exit 0; asking for 0.35.4, or a copy raised to 0.36.0, gives none; two importers asking for 0.36.0 and 0.37.0 give one naming 0.37.0.
- An `https://` repository whose path holds `/@acme/` is accepted as an `overrides:` key and links.
- `telo deploy` refuses `OrdersFork` until its override is pinned, and `telo upgrade` pins it.
- A scoped `Telo.Import` of `oci://ghcr.io/telorun/sql@0.35.0` under that application resolves to `./vendor/sql` in `telo check` and at run time alike, pinned in `tests/check-run-agreement.yaml`.
- `--link ./reporting` leaves `Sql: { source: ../vendor/sql }` with no `integrity:` and no other byte changed.
- In `Orders`, the unversioned `--link` ref writes `0.35.0`, verified against `sqlite`'s own pin, with `0.35.1` published.
- `Invoicing`, linked to `./vendor/sql` and then to `./vendor/sql-0.35.1`, loads one `sql` module and names the first directory nowhere. Emptying `./vendor/sql` and repeating the first command succeeds.
- `--link` refusals:
  - `--link ./billing` and `--link ./audit-log` exit non-zero with `module_not_imported`, and `<dir>` and the importer are untouched.
- The Example's malformed overrides give the two `SCHEMA_VIOLATION`s, the `UNUSED_DECLARATION` and, for `OrdersFork`, the `import_unpinned` shown; the linked `Orders` and an application whose only `sql` import is direct give no `UNUSED_DECLARATION`. A child application's load ignores its parent's overrides.
- Publishing the ejected copy back to the original destination at the unchanged version is refused by the pin gate.
- A pre-source runtime loads a republished module unchanged.
