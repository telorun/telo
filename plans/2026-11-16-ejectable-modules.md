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
- Layer role `source` in the `layers:` index — singleton per index, no selector, holds a module's own build inputs.
- `telo module eject <ref> <dir>` — writes the verified module into `<dir>` as an editable working copy.
- `telo module eject --link <manifest>` — rewrites the import sites of the ejected module in `<manifest>` (a file, or a directory holding `telo.yaml`) to `<dir>`, and on a `Telo.Application` writes its `overrides:` entry.
- `-o json` result of `telo module eject`: `{ module, version, integrity, directory, files, omitted, packageRoots, rewritten, override }`.
- `overrides:` on `Telo.Application` — a map from a module repository to an import source, applied to every import edge of the application's load graph.
- Publish failure codes `source_dependency_unresolved`, `source_input_outside_module`, `source_path_not_found`.
- Eject failure codes `source_not_published`, `link_target_unreached`.

**Changed**
- Published module artifacts gain the `source` layer; every module republishes once (its `layers:` index changes its pin).
- `ERR_CONTROLLER_BUILD_FAILED` for an unresolved bare specifier names the package root and says its dependencies are not installed.
- `kernel/specs/module-artifact.md` gains the `source` role and a Source layer section.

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

**Performance** — None on any hot path: load adds one map lookup per import edge only when `overrides:` is present, and no runtime or cache warm fetches the `source` layer.

**Complexity** — Four pieces to maintain:
- the publisher's source selection and its npm and Cargo package-manifest normalizer, with three refusals;
- `telo module eject` with `--link` site rewriting;
- override resolution in both analyzers' loaders (which `telo check`, `telo install` and the language server read) and in the kernels' runtime import loading;
- a new role in four layer-index readers (Node and Rust, analyzer and kernel).

A `tsconfig.json` `compilerOptions` change still moves every module that ships one.

## Solution

### Publishing the source

Publish writes one `source` layer whenever the published manifest keeps a source pointer:
- a controller candidate's `local_path`;
- an `exports.code` entry's `source`;
- an `exports.browser` entry's `source`.

The publisher keeps all three in the published manifest. A module with no pointer (manifest-only, or prebuilt native controllers whose crate is named only by the stripped `sources:` block) publishes none, so binary-only delivery stays possible without a flag. There is no opt-in or opt-out.

**What the layer holds** — the build inputs and nothing else:
- for a JS pointer, the directory holding the pointed-at file (e.g. `nodejs/src/`) whole, every bundle input inside the module directory outside it, the code package's normalized `package.json`, and its flattened `tsconfig.json`;
- for a `pkg:cargo` pointer, the crate's build-input set — the one the `sources:` `build: { cargo }` digest already reads.

Tests colocated under the entry directory ship. Test trees outside it, docs and other `tsconfig*.json` files do not, so a test-only, doc-only or tooling-only edit changes no layer and moves no pin.

**Which files** — within that set, a file is excluded by:
- the `.gitignore` files between the anchor and the file, where the anchor is the directory holding the `telo-workspace.yaml` marker above the module, else the module directory;
- the fixed exclusions `node_modules/` and `target/`;
- any file another layer already carries (built bundles, browser entries and their `.siblings.json`, `common`, `assets`, `native`).

Per-user excludes, `.git/info/exclude` and the presence of `.git` are never read, so one tree gives one layer on every machine. Matching goes through `@telorun/glob`, so a Rust publisher selects identically. Selection executes no module code.

A nested module's own `layers:` index carries its own `source` layer for the code it owns; a file belongs to the innermost module directory containing it.

**Normalizing package manifests** — done by the publisher. The published `package.json` keeps only:
- `name`, `private`, `type`, `sideEffects`, `imports`;
- `dependencies`, `optionalDependencies`, `peerDependencies`, `peerDependenciesMeta`.

It drops `version`, `scripts`, `devDependencies`, `files`, the entry fields and the descriptive fields. In the fields it keeps:
- a specifier the kernel supplies is removed: every name on the kernel's one list of realm names (`@telorun/sdk` and `@telorun/cel` today), read as data rather than restated by the publisher, and every specifier an imported module's `exports.code` declares (a sibling module's code package);
- a `catalog:` specifier becomes the range the catalog declares;
- a `workspace:` / `file:` / `link:` specifier becomes the exact version of the package installed for it.

`tsconfig.json` is flattened (an `extends` chain is inlined, `references` removed). For `Cargo.toml`:
- workspace inheritance is resolved;
- path dependencies become their published version;
- `[dev-dependencies]` is dropped.

No lockfile ships. A copy's third-party dependencies therefore resolve at install time and may differ from the versions inlined in the published bundle, and the guide says so. Third-party and other workspace code is referenced by version, never vendored.

**Refusals** — publish refuses with:
- `source_dependency_unresolved` — a dependency with no version a registry can serve: private, not installed, or a Cargo path dependency with no published version. The remedy it names is to move that package into the module or publish it.
- `source_input_outside_module` — a build input outside the module directory that no declared dependency owns.
- `source_path_not_found` — a pointer whose file or directory does not exist.

The standard library depends only on published core packages and sibling modules, so this forces no stdlib restructuring.

### Never fetched by a runtime

No controller, library, native, browser or module-file resolution touches the `source` layer, and neither does any cache warm (`telo install`, `--platform`) or `telo package`; only eject does. Older runtimes skip the unknown role. Both analyzers and both kernels' layer-index readers recognize `source` as a singleton; a selector on it is a malformed index.

### Ejecting

`telo module eject <ref> <dir>`:
- refuses a non-empty `<dir>` before fetching;
- verifies every layer it will write against `blob` and `integrity` before extracting any;
- is all-or-nothing under the artifact spec's path and link rules.

The unit of eject is an artifact: ejecting a ref into a nested module ejects its whole artifact.

It writes:
- every manifest of the manifest layer (nested ones included) with `layers:` removed; the `#sha256-…` pin of a relative import of a nested module is dropped, remote pins stay verbatim; edits are byte splices;
- the `source`, `common` and `assets` layers of every index;
- every `native:` file, for every platform — nothing in the published manifest says they are built from the module's own source;
- no prebuilt file whose source the copy holds:
  - a JS bundle named by a controller candidate's `path=`, or by an `exports.code` or `exports.browser` entry's `path`, whose `local_path` / `source` the copy holds. In a working copy the kernel builds from source whenever it can and falls back to a present bundle only when it cannot, so a kept bundle would silently run old code on a host without the bundler. Omitted, that host fails naming the bundle and saying its source cannot be built there.
  - a `napi` or `dylib` file that a later candidate in the same list builds from a crate the copy holds. Candidates are tried in declaration order, so a kept file would shadow every edit.

The copy keeps the `metadata.name`, `metadata.version` and measured `requires:` it was published with.

**Refs and dependencies:**
- Without `--link`, an unpinned ref is accepted and resolves to the newest version; the `integrity` of the fetched bytes is reported.
- Eject never installs dependencies, because lifecycle scripts would run module-supplied code at pull time. It names each package root that needs an install.
- The copy runs once its dependencies are installed: the kernel builds it from source. Type-checking it is not promised, because sibling module code packages and `@telorun/sdk` are supplied by the kernel at run time and are not installable by version.

**Refusals and fallbacks:**
- When any module in the artifact declares a source pointer and its index has no `source` layer (a pre-source version, a pre-layers artifact, a transport serving no layers), eject refuses with `source_not_published`, naming the module, the version and `telo module versions`.
- A module with no pointer ejects with its built files kept.

### Linking the copy

`--link <manifest>` takes a file, or a directory holding `telo.yaml`; it has no default. With `--link`, the ref must name a version, so the copy starts from a version the user chose; a ref without one is refused as an invalid invocation before anything is fetched.

Eject first loads the importer's graph; that load is the only fetch before `<dir>` is complete. It finds every import site in that module and its partials whose source names the ejected repository (host and repository path, at any version, tag or pin), and acts as follows:
- **Rewrite** — each such site becomes the relative path from its declaring file to `<dir>`, unpinned. An object-form entry gets its `source` respelled and its `integrity:` removed. Edits are byte splices; other bytes are untouched.
- **Override** — when the module is a `Telo.Application`, eject also writes or replaces `overrides: { <repository>: <relative path to dir> }`.
- **Refusal** — eject refuses with `link_target_unreached` when an Application's load graph reaches the repository through no edge, or when a Library has no import site naming it. A Library cannot link a module it reaches only transitively, because it has no `overrides:`.

The importer is written only after `<dir>` is complete.

### Overrides

`overrides:` on a `Telo.Application`:
- **Key** — a module repository (`oci://<host>/<repository>`, or an http(s) URL without fragment). Its schema pattern refuses an `@` or `#`, so a key carrying a version or pin is `SCHEMA_VIOLATION` at `overrides.<key>`.
- **Value** — an import source, with the same grammar and refusals as an `imports:` source.

An override applies at every resolution of an import edge under the application, before anything is fetched:
- in the analyzer's loader (Node and Rust), which `telo check`, `telo install` and the language server read;
- in the kernels' runtime import loading, scoped `Telo.Import` included.

An edge whose repository equals a key resolves to the override instead, and the original is never fetched. Version reconciliation then runs over the graph as resolved, matching repositories with the same location reader. Dependents' bytes and pins are unchanged, and `telo check` and both kernels resolve identically.

- **Nested modules** — an override covers edges into the root module of that repository. A nested-path edge into another artifact keeps its original.
- **Pins** — an overridden edge's pin is not verified; that is the root's trust decision, and the guide says so.
- **Child applications** — a child application is its own root, so its parent's overrides do not apply to it.
- **Libraries** — `Telo.Library` has no `overrides` key in its schema.
- **Publish** — publish treats an override source as an import source: a relative copy inside the application ships nested and pinned, and a remote fork needs a pin (`import_unpinned`).

### Bookkeeping

- Fragments for `analyzer`, `kernel`, `sdk` and `cli`.
- `telo release floor` on every adopter of `overrides:`.
- A guide section on ejecting and overriding.
- A benefits-ledger entry under For module authors / Standard library.
- `docs/authoring-primer.md` and the nested guides of the changed packages.
- `cli/rust` owes `telo module eject` (listed as polyglot debt, like `telo publish`).

## Decisions

- **A layer role, not a separate artifact or `common`.** A role keeps the source inside the pin chain (import pin → `telo.yaml` → layer digest), and a role decides when a layer is materialized. A referrer artifact is reached through mutable registry metadata outside the pin; `common` would download source on every run.
- **One singleton layer per index, no selector.** Eject always takes all of it; no runtime selects part.
- **Always published, derived from source pointers.** An opt-in leaves the standard library unejectable; a publish flag would make one commit publish two artifacts.
- **Build inputs only, with a reduced `package.json`.** Every byte of every layer is in the pin. Tests, docs, dev tooling, the release-written `version`, or a dependency on `@telorun/sdk` in the layer would release a module and cascade through its pinned dependents on every test edit, tooling bump or telo release. Excluding the layer from the bump digest instead would leave a changed `telo.yaml` at an unmoved version, which the pin gate refuses.
- **In-tree ignore files anchored at the workspace marker.** Per-user and `.git/info` rules differ between machines and would give one commit two pins. `git ls-files` makes publish depend on git index state. An explicit allow-list restates what the pointers already name.
- **The publisher normalizes, eject only extracts.** Only the publisher has the workspace that resolves `workspace:` / `catalog:`; eject stays a pure verified extraction any CLI can implement.
- **References, never vendoring.** Vendoring copies every shared library into every dependent and redistributes third-party source under the module's license.
- **Omit prebuilt files the copy's source replaces.** A kept JS bundle is the kernel's fallback when it cannot build, and a kept `.node` or `.so` ahead of a source-built candidate wins outright; either would silently run old code after an edit. An explicit build failure on a host without the bundler is the better outcome.
- **No dependency install.** Lifecycle scripts execute module-supplied code at pull time.
- **A root override, not ejecting the chain.** An override changes how an edge resolves without touching any dependent's bytes or pin. This is the pattern Go `replace`, Cargo `[patch]`, npm `overrides` and Bazel `local_path_override` share, all honoured only at the root and applied before version selection. Ejecting every pinned module between the application and the copy would leave the user owning copies nobody edits, re-ejected on every upgrade. A forced winner inside reconciliation would fetch the original's whole closure first.
- **`--link` rewrites and overrides in one step.** Rewriting the application's own import alone never reaches transitive edges. A separate command would split the step the constraint puts on eject. Naming aliases would leave an unnamed alias on the original.
- **`--link` requires a versioned ref.** An unversioned ref would fetch whatever is newest and substitute it under every pinned dependent without the user ever naming it. A required version makes the substituted version a visible choice, written in the command and reported by eject. Comparing it with the versions the graph pinned is not done.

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

Ejecting `sql` at the version `sqlite` pins, and linking it:

```console
$ telo module eject oci://ghcr.io/telorun/sql@0.35.0 ./vendor/sql --link .
Verified oci://ghcr.io/telorun/sql@0.35.0#sha256-Qz8vXo1kR4bT2nLw9cYfP3aHjE6uMdS0gVt7iBxN5pk
Wrote ./vendor/sql (40 files; omitted nodejs/sql.mjs, rebuilt from nodejs/src)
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
    "README.md",
    "selection.md",
    "docs/declarative-schema.md",
    "docs/nodejs-backend.md",
    "docs/transactions.md",
    "docs/writing-a-backend.md",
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

The user installs dependencies in `./vendor/sql/nodejs` and edits `nodejs/src/`. `telo run` builds the controller from source, the load holds one `sql` module, and the edit runs in `SQLite.Query`; kinds keep their names.

Moving to a later copy replaces the override:

```console
$ telo module eject oci://ghcr.io/telorun/sql@0.35.1 ./vendor/sql-0.35.1 --link .
Verified oci://ghcr.io/telorun/sql@0.35.1#sha256-Tn2wQa8cJ5vR1xLm4bKd7pYs0hE3uFg9iZo6NjC2kVw
Wrote ./vendor/sql-0.35.1 (40 files; omitted nodejs/sql.mjs, rebuilt from nodejs/src)
Linked ./telo.yaml: overrides["oci://ghcr.io/telorun/sql"] ./vendor/sql -> ./vendor/sql-0.35.1
Install dependencies in: ./vendor/sql-0.35.1/nodejs
```

Ejecting a module with native addons keeps every platform's addon and omits only the rebuilt bundle:

```console
$ telo module eject oci://ghcr.io/telorun/sqlite@0.20.0 ./vendor/sqlite
Verified oci://ghcr.io/telorun/sqlite@0.20.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
Wrote ./vendor/sqlite (44 files, 20 of them native addons; omitted nodejs/sqlite.mjs, rebuilt from nodejs/src)
Install dependencies in: ./vendor/sqlite/nodejs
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
Wrote ./vendor/sql (40 files; omitted nodejs/sql.mjs, rebuilt from nodejs/src)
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
$ telo module eject oci://ghcr.io/telorun/sql ./vendor/sql --link .
error: --link needs a ref naming a version, such as oci://ghcr.io/telorun/sql@0.35.0. Nothing was fetched.

$ telo module eject oci://ghcr.io/telorun/sql@0.35.0 ./vendor/sql --link ./billing
error [link_target_unreached]: ./billing/telo.yaml (Telo.Application) never reaches oci://ghcr.io/telorun/sql. Nothing was written.

$ telo module eject oci://ghcr.io/telorun/sql@0.35.0 ./vendor/sql --link ./audit-log
error [link_target_unreached]: ./audit-log/telo.yaml (Telo.Library) has no import of oci://ghcr.io/telorun/sql; a library can link only a module it imports itself. Nothing was written.

$ telo module eject oci://ghcr.io/telorun/sql@0.29.0 ./vendor/sql
error [source_not_published]: oci://ghcr.io/telorun/sql@0.29.0 declares controller sources but publishes no source layer. Pick a later version: telo module versions oci://ghcr.io/telorun/sql
```

Malformed overrides, in `./orders-draft/telo.yaml`:

```yaml
kind: Telo.Application
metadata: { name: OrdersDraft, version: 1.0.0 }
imports:
  SQLite: oci://ghcr.io/telorun/sqlite@0.20.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
overrides:
  "oci://ghcr.io/telorun/sql@0.35.0": ../vendor/sql
  "oci://ghcr.io/telorun/sqlite": "oci://registry.acme.example/sqlite@0.20.1"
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
audit-log-draft/telo.yaml:5:1  error  SCHEMA_VIOLATION  Telo.Library has no property "overrides"

$ telo publish ./orders-draft
error [import_unpinned]: overrides["oci://ghcr.io/telorun/sqlite"] oci://registry.acme.example/sqlite@0.20.1 has no pin.
```

Publish refusals:

```console
$ telo publish ./modules/reporting
error [source_input_outside_module]: nodejs/src/index.ts imports ../../shared/format.ts, outside the module directory, and no declared dependency owns it.
error [source_dependency_unresolved]: nodejs/package.json depends on @acme/format (workspace:*), which is private; move it into the module or publish it.
error [source_path_not_found]: controllers[0] local_path ./nodejs/src/index.ts does not exist.
```

## Verify

- A published stdlib module's `layers:` holds exactly one selector-less `source` entry. `telo run` from a cold cache and `telo install --platform …` fetch no `source` blob.
- With the workspace's lockfile, installing in each package root of an extracted copy and building each entry yields JS bundles byte-identical to the published layer files.
- `telo release status` plans no `sql` bump for any of these:
  - an edit confined to `modules/sql/nodejs/tests/`;
  - a `devDependencies` or `scripts` edit;
  - a `tsconfig.lib.json` edit;
  - a lockfile refresh within a catalog range;
  - a telo release that touches no module.

  An edit under `nodejs/src/` plans one.
- A module depending on `@telorun/cel` publishes with it removed from its `package.json`.
- A fixture whose `.gitignore` above the module ignores `*.swp`, with a per-user excludes file ignoring `scratch.ts`, publishes identical `source` bytes with and without `.git` present and with either excludes file set.
- A parent with a nested `chat/telo.yaml` publishes two `source` layers, each listed only in its own index, and eject writes both with the nested import's relative pin dropped.
- The Example's publish refusals report `source_input_outside_module`, `source_dependency_unresolved` and `source_path_not_found`.
- Eject refusals:
  - a tampered layer blob makes eject write nothing;
  - a pre-source version exits non-zero with `source_not_published`;
  - before install, running an ejected module fails with `ERR_CONTROLLER_BUILD_FAILED` naming the package root.
- Prebuilt files:
  - an ejected `sql` holds no `nodejs/sql.mjs`, and on a host without the bundler its load fails naming that file;
  - an ejected `sqlite` holds all 20 `native:` addons;
  - an ejected fixture with `[pkg:telo/local/napi…, pkg:telo/local/dylib…, pkg:cargo/x?local_path=./rust]` holds no `.node` or `.so`, and an edit in `rust/src` runs on both kernels.
- The Example's `Orders` application, with an edit under `./vendor/sql/nodejs/src`:
  - runs the edit in `SQLite.Query`;
  - holds one `sql` module in its load;
  - fetches no blob of `oci://ghcr.io/telorun/sql`, under `telo run` and `telo install` alike;
  - gets a schema break in the copy reported by `telo check` at the `sqlite` import that uses it.
- A scoped `Telo.Import` of `oci://ghcr.io/telorun/sql@0.35.0` under that application resolves to `./vendor/sql` in `telo check` and at run time alike, pinned in `tests/check-run-agreement.yaml`.
- `--link ./reporting` leaves `Sql: { source: ../vendor/sql }` with no `integrity:` and no other byte changed.
- `--link` refusals:
  - `--link ./billing` and `--link ./audit-log` exit non-zero with `link_target_unreached`, and `<dir>` and the importer are untouched;
  - an unversioned ref with `--link` fetches nothing.
- The Example's malformed overrides give the two `SCHEMA_VIOLATION`s and the `import_unpinned` shown. A child application's load ignores its parent's overrides.
- Publishing the ejected copy back to the original destination at the unchanged version is refused by the pin gate.
- A pre-source runtime loads a republished module unchanged.
