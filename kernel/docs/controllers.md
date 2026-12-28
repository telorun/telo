---
description: "v1.0 spec: controller loader resolves Package URLs (PURLs) to implementations with type, namespace, version, qualifiers"
---

# Telo Controller Loader Specification (v1.0 Draft)

## Overview

When a `Telo.Definition` resource is initialized, the kernel must locate and load the
controller module that implements that resource kind. Controllers are identified by
**Package URLs (PURLs)** — a standard, registry-agnostic URI format.

The **Controller Loader** resolves a PURL to an executable module and returns a controller
instance. The resolution strategy is defined below and is the same regardless of the host
language or runtime.

---

## 1. Controller PURL Format

A controller PURL follows the [Package URL specification](https://github.com/package-url/purl-spec):

```
pkg:<type>/<namespace>/<name>@<version-spec>[?<qualifiers>][#<entry>]
```

| Component      | Description                                                                    |
| -------------- | ------------------------------------------------------------------------------ |
| `type`         | Package registry type: `npm`, `cargo`, `golang`, `pypi`, etc.                  |
| `namespace`    | Registry namespace or scope (e.g. `@telorun` for npm, `github.com/org` for Go) |
| `name`         | Package name within the namespace                                              |
| `version-spec` | SemVer constraint (e.g. `>=0.1.0`, `^1.2.0`, `1.0.0`)                          |
| `qualifiers`   | Key-value pairs; see [Section 2](#2-qualifiers)                                |
| `entry`        | Export entry point within the package; see [Section 3](#3-entry-points)        |

A `Telo.Definition` lists one or more PURL candidates. The loader selects the first
candidate whose `type` matches the current runtime (e.g. `npm` for Node.js/Bun).

```yaml
kind: Telo.Definition
metadata:
  name: Server
  module: Http
controllers:
  - pkg:npm/@telorun/http-server@>=0.1.0?local_path=./nodejs#http-server
  - pkg:cargo/telorun-http-server@>=0.1.0?local_path=./rust#http-server
  - pkg:golang/github.com/telorun/http-server@>=0.1.0?local_path=./go#http-server
```

Only one candidate is loaded per initialization — the first one the runtime can handle.

### 1.1 `pkg:telo/local/<format>` — bundled delivery

A controller may instead ship **inside its own module's artifact** rather than being
fetched from an ecosystem registry. This is the direction the standard library has
taken; `pkg:npm` remains supported for third-party modules and for modules whose
dependencies cannot be inlined.

```
pkg:telo/local/<format>?path=<file>[&local_path=<source>][&siblings=<globs>][&os=…&arch=…&libc=…&abi=…][#<export>]
```

| Segment            | Meaning                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------- |
| `type=telo`        | Telo-delivered, not fetched from an ecosystem registry                                      |
| `namespace=local`  | Bundled in the module artifact (the namespace leaves room for a fetched controller)         |
| `name=<format>`    | The artifact format the loader dispatches on: `js`, `napi`, `dylib`, `wasm`                 |
| `path`             | The file in the module's payload, relative to `telo.yaml`                                   |
| `#export`          | Named export within it; omit to use the whole module as the controller                      |

Format is explicit because bundling is the one delivery mode not tied to an
ecosystem's runtime (npm ⇒ JS, cargo ⇒ Rust; a bundle is just files). A format
this runtime cannot host is env-missing, so a candidate list falls through to one
it — or another runtime's kernel — can load.

| Format  | Hosted by   | What `path=` names                                                          |
| ------- | ----------- | --------------------------------------------------------------------------- |
| `js`    | Node kernel | an ES module bundle, imported                                               |
| `napi`  | Node kernel | an N-API addon (`.node`), opened with `require`; ABI-stable, so no `abi`    |
| `dylib` | Rust kernel | a shared library over the Rust controller ABI, stating `abi=telo-<version>` — without it `telo check` reports `CONTROLLER_DYLIB_ABI_MISSING` |
| `wasm`  | none yet    | —                                                                           |

**Delivering a native controller prebuilt.** A Rust (or C++, or Zig) controller
reaches a host with no toolchain as one prebuilt candidate per platform tuple,
ahead of the source-built fallbacks. Each kernel takes the first candidate it can
host whose platform matches, so the Node kernel loads the `napi` addon and the Rust
kernel the `dylib`:

```yaml
controllers:
  - pkg:telo/local/napi?path=./native/linux-amd64-gnu/solver.node&os=linux&arch=amd64&libc=gnu#solve
  - pkg:telo/local/napi?path=./native/darwin-arm64/solver.node&os=darwin&arch=arm64#solve
  - pkg:telo/local/dylib?path=./native/linux-amd64-gnu/libacme_solver.so&os=linux&arch=amd64&libc=gnu&abi=telo-3
  - pkg:cargo/acme-solver?local_path=./rust#solve
```

The prebuilt files are staged, not committed: a `sources:` block names the release
archive each comes from, a kernel reading a source checkout fetches the one it
opens on first use, `telo release stage` fetches them all, and publish ships each in
the controller layer of its selector (see [Native Files](../../docs/extend/native-files.md)).
Reported reach follows the formats — `telo module manifest --json` lists `napi` under
`nodejs` and `dylib` under `rust`, with no language for either.

The `path=` entry point is part of the module's payload **because `controllers:`
names it**; it does not have to be restated in `files:`. See the
[module artifact spec](../specs/module-artifact.md) for how candidates partition
into layers, and for the `os`/`arch`/`libc`/`abi` selector axes.

### 1.2 One bundle per module

A module builds **one** bundle, and each of its kinds selects a controller out of
it with the `#export` fragment:

```yaml
# modules/sql/telo.yaml — six kinds, one bundle
controllers:
  - pkg:telo/local/js?path=./nodejs/sql.mjs&local_path=./nodejs/src/index.ts#SqlQueryController
```

Not a packaging preference. A bundle is a module graph, so a shared source file
compiled into two bundles is **two module scopes**, and any state the module keeps
beside its instances — a registry, a `WeakMap`, a counter — silently becomes two of
them. Per-kind bundles made that the default for every multi-kind module. One
bundle makes it unrepresentable: there is no second graph for a second copy to
live in.

The cost is that laziness is per module rather than per kind — instantiating one
kind evaluates the module's whole controller surface. In bytes it is a reduction,
since a dependency shared by two kinds was previously inlined twice.

### 1.3 `exports.code:` — what a *dependent module* imports

A module whose code another module imports declares an entry point for it beside
the kinds and instances it already exports:

```yaml
exports:
  kinds:
    - Connection
  code:
    - specifier: "@telorun/sql"
      format: js
      path: ./nodejs/sql.mjs
      source: ./nodejs/src/index.ts
```

It sits under `exports:` because that is what it is — a third surface crossing the
module boundary, gated the same way. Data rather than a PURL because this entry
never fetches: `controllers:` needs a package URL to be able to name `pkg:npm` or
`pkg:cargo`, while this always names a file the module already ships, so
`pkg:telo/local/` would be constant segments before the first real datum. `format`
plus the optional `os` / `arch` / `libc` / `abi` build the same selector a controller
candidate does.

`specifier` is the bare specifier a dependent's sources import — `import
{ SqlConnectionBase } from "@telorun/sql"`. The kernel joins the two through the
import graph: the dependent declares `Sql: ../sql`, that module declares what
`@telorun/sql` means, and the loader resolves the import to **that module's** entry
point instead of letting the bundler copy its source into the dependent.

Consequences worth knowing:

- The specifier is declared **by the library, once** — never restated per consumer,
  and never disagreed about by two of them.
- **One specifier, one entry point.** Subpaths (`@telorun/sql/connection`) are not
  representable; reproducing npm's `exports` map inside the artifact would import a
  package manager's resolution semantics into Telo. Importing one is a build error.
- The entry point is usually the *same file* as the module's controllers, so a
  library and its own kinds share one module scope, and so does every dependent.
- Only **module-owned** libraries are resolved this way. A third-party dependency
  (`kysely`, `pg`) has no module artifact to resolve against and is inlined as
  before.
- A build that reaches a sibling library's sources by any other route — a relative
  path into its tree, a transitive hop — is a hard build error rather than a silent
  extra copy.

---

## 2. Qualifiers

### `local_path`

The controller's **source**, relative to the definition file (`Telo.Definition` YAML).
Its meaning is per delivery mode, but the principle is the same in all of them: while
the declaring module is a working copy on disk, the source is what is authoritative,
so the runtime builds from it rather than loading a possibly stale prebuilt artifact.

- **`pkg:npm`** — the local package directory. Resolution stops there; no registry or
  cache is consulted.

  ```
  pkg:npm/@telorun/http-server@>=0.1.0?local_path=./nodejs#http-server
  ```

- **`pkg:cargo`** — the crate directory. The loader runs `cargo build` and loads the
  resulting native addon.

- **`pkg:telo/local/js`** — the TypeScript entry point `path=` was built from. The
  loader bundles it and imports the result, so editing a controller and re-running
  picks the edit up with no build step.

  ```
  pkg:telo/local/js?path=./nodejs/http-server.mjs&local_path=./nodejs/src/index.ts#ServerController
  ```

  It is the module's single entry point (§1.2), so every kind of one module names
  the same `local_path` and differs only in its fragment. An `exports.code:` entry
  names it too, through its own `source:` field.

For the bundled mode the gate is the **absence of a module artifact**, not the shape
of the base URI: a published module served from the on-disk manifest cache also has a
local base, and its payload is still its layer. `local_path` is inert in a published
artifact, which ships no sources. It contributes nothing to the layer selector, so it
never affects which layer a host fetches.

---

## 3. Entry Points

The `#entry` fragment selects a controller out of the delivered artifact. What it
selects differs by delivery mode, because the two artifacts are different things:

- **`pkg:npm`** — a package **export key** of the form `"./<entry>"`.

  ```
  pkg:npm/@telorun/http-server@>=0.1.0#http-server-api
  ```

  resolves the `"./http-server-api"` export key in the package's export map. With
  no fragment, the package's default export (`.`) is used.

- **`pkg:telo/local/js`** — a **named export of the bundle**. Since a module is one
  bundle, this is what tells one kind's controller from another's:

  ```
  pkg:telo/local/js?path=./nodejs/sql.mjs&local_path=./nodejs/src/index.ts#SqlQueryController
  ```

  The export is whatever the entry point exposes under that name — typically a
  namespace re-export of the controller's own file (`export * as SqlQueryController
  from "./sql-query-controller.js"`). With no fragment, the whole bundle is the
  controller, which only makes sense for a module with exactly one.

- **`pkg:telo/local/napi`** — a **property of the addon's exports object**, since a
  `.node` file has no ES module shape. A controller built with the Rust SDK's
  `#[controller(entry = "script")]` exports `script.create`, selected by `#script`.

---

## 4. Resolution

### 4.1 Bundled (`pkg:telo/local/<format>`)

Nothing is fetched. The loader picks the candidate this host can run — rejecting a
format it cannot host, and a platform selector it does not match, **before** any
transfer, so a candidate list never downloads every platform on the way to the right
one — and then asks the declaring module's artifact for that selector's layer
directory. A module already on disk resolves `path=` beside its own manifest. A
`napi` addon is loaded from there as it is: it is never built from `local_path`, and
it imports nothing by bare specifier, so none of the preparation below applies.

The bundle imports `@telorun/sdk` as a plain bare specifier, but it lives in an
extract directory with no `node_modules` path to it. The loader generates a package
for each realm-collapse name in a `node_modules/` beside the bundle, re-exporting
the kernel's own loaded copy; standard resolution then finds them on every runtime.
That collapses *identity* as well as resolution, so `Stream` / `InvokeError`
`instanceof` checks hold across the kernel/controller boundary.

**Sibling libraries resolve the same way, one step out** (§1.3). For each specifier
the declaring module's imports provide, the loader materializes that module's
`library` layer — or builds its entry from source, when it is a working copy — and
writes a generated package beside the bundle: a `package.json` and a shim that
re-exports the materialized entry. A published artifact ships files rather than a
`package.json`, so there is nothing to link to that standard resolution would
accept; generating one keeps the whole mechanism inside the loader and off the
artifact contract. Every consumer's shim re-exports the *same* file, and Node keys
its module registry by resolved URL, so one library is one module scope however
many shims point at it.

A published layer tree or a build is never written into: the loader imports the
bundle from a **linked entry** under `<cache root>/linked/`, which holds the bundle's
files with its generated packages beside it, named by a digest of the entries it
holds and every generated file (a module sitting on disk beside its manifest gets
them written in place). The bundles a load imports and the libraries they import
form a graph, and each strongly connected set of it is one linked entry, so two
libraries that import each other are each loaded from one file and run as one
module scope. Two dependents that legitimately resolve *different versions* of one
library get two entries and never write over each other. That case is real: the import pin is the granularity, so a graph where two
dependents pin different versions runs two scopes. It is a warning rather than an
error, since the two are genuinely different code.

When the module is a working copy and `local_path` resolves on disk, the loader
builds the bundle from source instead, caching it under
`<entry-manifest-dir>/.telo/cache/controller-src/`. A build is reused while **every
input it read** and the build options are as they were — so an edit anywhere in the
source graph builds again — and each cache entry is named by a digest of the bundle
it holds, so two concurrent kernel processes that race produce identical bytes at
identical paths.
Each build is written to a private directory and renamed into place, so a reader
sees a whole bundle or none. A build an edit superseded stays while it was used in
the last 24 hours — a running kernel renews its mark every hour — and is then
reclaimed by a later build.

A missing file, an unparseable PURL, a non-`local` namespace, an unhostable format
and a non-matching platform are all **env-missing** (fall through to the next
candidate). A bundle that imports but is malformed is a hard `ERR_CONTROLLER_INVALID`,
and a source that fails to build is `ERR_CONTROLLER_BUILD_FAILED` — a real user-code
failure is never masked as env-missing.

### 4.2 npm (`pkg:npm`)

Every controller — registry tag, `file:`, and `local_path` alike — is installed
into an install root of its own under the workspace cache's `npm/` directory,
inside a runner directory keyed by a hash of **the realm packages' content plus the
host `os`/`arch`/`libc`/`abi`**.

The realm packages are generated: one for `@telorun/sdk` and one for `@telorun/cel`,
each re-exporting the instance the running kernel has already loaded and carrying
that kernel's version. They are the packages a bundled controller gets (§4.1),
published once at `npm/realm/<digest>/<package name>/` — the digest covers every
file's path and content — and each root depends on them by `file:`. npm records
that dependency by a path relative to the root, in `package.json`, in
`package-lock.json` and as the target of the symlink it materializes under
`node_modules`, and that path never leaves the cache. So a root is usable from
wherever the cache is seen, and two runners share a runner directory, and the roots
in it, exactly when each can load everything they hold:

| | |
|---|---|
| another telo version | another SDK surface or version → separate roots |
| different architecture, C library or Node module version | separate roots — a native build is not interchangeable |
| another installation of one telo version on one platform (a host and a container over one checkout) | **one** root |
| the workspace mounted elsewhere, at any depth, or copied (`WORKDIR /build` … `COPY --from=build /build /srv`) | **one** root, so an image finds the tree `telo install` warmed for it |
| several manifests in one workspace | **one** runner directory: the key names the runner, never the app |

Each runner directory carries a `.telo-install-root.json` marker naming the
key's own inputs, written once when the directory is created. Nothing reads it;
it is there so a hashed directory can be traced back to the runner that wrote it.

A sibling `.telo/cache/manifests/` tree, written by the same
`telo install` pass, holds the YAML of every transitively-imported
`Telo.Library` so boot can resolve manifests without any network I/O. See [Module System](./modules.md#7-manifest-cache) for the cache
layout; this section covers controller resolution only.

```
<workspace>/.telo/cache/npm/realm/<realm digest>/
  @telorun/sdk/            # package.json + index.mjs, re-exporting the kernel's instance
  @telorun/cel/
<workspace>/.telo/cache/npm/<realm+platform hash>/
  .telo-install-root.json  # the key's inputs: realm digest + platform
  <root digest>/           # one install root per controller
    package.json           # the realm packages as file: deps, the controller under its alias
    node_modules/
      @telorun/
        sdk/               # symlink → ../../../../realm/<realm digest>/@telorun/sdk
        cel/
      <alias>/             # the controller package, with its bundle beside its entry
```

A root's name is a digest of its whole dependency set — the realm packages wired in
as `file:../../realm/<realm digest>/<package name>`, the controller under its
version-scoped alias (`local_path` present → `file:<resolved-path>`; otherwise
`npm:<name>@<version>` against the configured registry) — and the entry it is
loaded by. Each realm package hands back the object the kernel published into the
process, so the kernel and every controller share one constructor for `Stream` (and
any other class-identity-sensitive type), whichever root a controller was imported
from, and however the kernel itself was delivered: a checkout, an npm install, or
one bundled file holding the SDK inside it.

The fragment (`#entry`) selects an export key on the resolved package. Without
a fragment, the package's `.` export is used.

---

## 5. Package Export Resolution

Once the package root is located, the loader resolves the entry file:

1. Read `package.json` (or the language-equivalent manifest).
2. Look up the entry key (e.g. `"./http-server-api"`) in the export map.
3. If the export map contains condition keys, prefer them in this order:
   - Runtime-specific key (e.g. `bun` before `import` in a Bun runtime)
   - `import`, `default`, `require` (in that order for JS/TS runtimes)
4. If no export map is present, fall back to the `module` or `main` field (JS only).
5. If the resolved path does not exist verbatim, attempt common extensions (`.js`, `.ts`).

---

## 6. Controller Module Interface

A controller module must export at least one of `create` or `register`.

```
register(ctx)   — called once before any resource is initialized; optional
create(resource, ctx) → instance | null   — called once per resource; required
```

The loader validates the loaded module against this contract and throws if neither
`create` nor `register` is exported.

A controller for a **callable kind** (`extends: Telo.Callable`) receives a function
context — `resolveControllerFile`, `resolveNativeFile`, `log`, `effect` — and its instance
carries a synchronous `call(args)`, which the kernel binds to the kind's signature
(`kernel/specs/invocation-contract.md` §7.4). A Rust function built with the SDK's
`#[function(entry = "…")]` exports, under napi, a namespace `<entry>` carrying
`createFunction(configJson, ctx)`; the loader creates its instance as an effect of
`create`, so teardown and reload destroy it, and crosses each call as typed frames
(`kernel/specs/durable-execution.md` §6). Natively the same function is the
`telo_function__<entry>` symbol of ABI version 3 (`abi=telo-3`).

---

## 7. Cross-process install safety

Several Telo processes against one cache (CLI + IDE, watch + run, parallel CI
shards, a kernel and its process-isolated child applications) install with no lock between them.
An install root is never changed once it exists: the loader installs it whole —
the realm packages with lifecycle scripts off, then the controller with its
scripts, then its bundle — in a directory of its own process beside the root's
name, and renames it into place. Renaming within one parent keeps every relative
path npm records valid. A root that exists is complete and is only read; two
processes installing one root at once each install it and one copy stands, and a
process importing from a root never sees it change, whatever another installs.
A different dependency set is a different root, so no install evicts a
controller another process is loading. A temporary directory a killed process
left behind is never read.

The legacy global cache at `~/.cache/telo/npm/` is no longer used. Earlier
installs of Telo may have left it behind; it can be removed by hand and the
loader will not consult it.

---

## 8. Error Codes

| Code                       | Condition                                                   |
| -------------------------- | ----------------------------------------------------------- |
| `ERR_CONTROLLER_NOT_FOUND` | No PURL candidates matched the current runtime, or the PURL |
|                            | list was empty                                              |
| `ERR_CONTROLLER_INVALID`   | Module loaded successfully but exports neither `create` nor |
|                            | `register`                                                  |
