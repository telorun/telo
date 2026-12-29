---
description: "v1.0 spec: the layered module artifact — how a published Telo module is partitioned into layers, how the pinned layer index addresses and verifies them, how a runtime selects the layers it needs, and the bill of materials every artifact carries"
---

# Telo Module Artifact Specification (v1.0)

## 0. Status, scope, and how to read this

This is a **runtime conformance specification**. It defines how a published Telo
module is laid out as an artifact and how a runtime — Node.js today, Rust and Go
later — locates, verifies and materializes the parts of it that runtime needs.
Two implementations that disagree here cannot load each other's published
modules, which is why the rules are normative rather than descriptive.

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHOULD**, **SHOULD NOT**,
**MAY**, and **RECOMMENDED** are to be interpreted as described in RFC 2119.

**In scope:** the layer model and roles, the selector grammar and its matching
rule, the `layers:` index shape, addressing and verification, the OCI mapping,
materialization semantics, the modules a module ships inside its artifact, and
the artifact's bill of materials (§7).

**Out of scope:** how an author's `files:` / `assets:` patterns are matched (a
publisher concern), controller loading and the `pkg:` PURL grammar (see the
controller-delivery section of `CLAUDE.md`), and transports other than OCI —
layers are an OCI concept, and no other transport publishes a payload.

## 1. Layers and roles

A published module artifact is a set of **layers**. Each layer is an independently
addressable, independently verifiable archive of files, and a runtime MUST be able
to fetch any one of them without fetching the others.

Every layer has exactly one **role**:

| Role | Cardinality | Contents |
| --- | --- | --- |
| `manifest` | exactly one | `telo.yaml`, and the manifests of the modules nested inside the artifact (§6) |
| `controller` | zero or more | the entry-point files of the controller candidates sharing one selector, plus whatever their sibling declarations claim |
| `library` | zero or more | the entry point this module's `exports.code:` entry of one selector names — what a *dependent module's* code resolves this module's declared specifier to |
| `native` | zero or more | the files of every `native:` entry sharing one selector, a directory entry's whole tree included — platform-specific files the runtime does not import as code |
| `browser` | zero or more | the built ES modules of every `exports.browser:` entry sharing one selector, with the files built beside each (§1.3) — code a page imports, and never controller code |
| `assets` | zero or one | the files the author claimed via `assets:` |
| `common` | zero or one | every remaining file `files:` selected |
| `sbom` | zero or one | `sbom.cdx.json`, the artifact's bill of materials (§7) — a layer that **describes the artifact and holds no module file** |

`telo.yaml` MUST be its own layer. Without that, reading a manifest would pull
the whole artifact and selective fetch would be defeated at the first step.

A `controller`, `library`, `native` or `browser` layer MUST carry a selector (§2),
and there is at most one layer of each such role per selector. `assets`,
`common` and `sbom` are singletons and MUST NOT carry one.

A layer of a role that describes the artifact and holds no module file —
`sbom` alone today — is never extracted into a module directory (§5.2). A
publisher MUST give every artifact it publishes with a `layers:` index an
`sbom` layer.

### 1.1 Why `library` is its own role

A module's controller entry points are reached only when one of *its* kinds is
instantiated. Its library entry point is reached when a **dependent** module's
code imports it, which can happen without this module's kinds being used at all.
The two are therefore materialized by different events, and a role is exactly the
thing a runtime keys materialization on.

It is per selector rather than a singleton for the same reason a controller layer
is: a module's `js` entry point and its future Rust one are different files, and a
consumer resolves the one its own runtime can import.

A file MAY be named by both an `exports.code:` entry and a `controllers:` candidate
— that is the normal shape, since a module is one bundle whose controllers are
selected by PURL fragment. Such a file MUST be placed in the `library` layer. That
is the weaker precondition: a consumer must reach it without loading this module's
controllers, while the reverse never holds.

### 1.2 The sink rule

A controller candidate's or an `exports.code:` entry's file is part of the payload
because the manifest names it. A publisher MUST include it whether or not `files:`
selects it — the manifest already declares it, and requiring both would mean
every module restates in `files:` what `controllers:` says. `files:` governs
what the manifest cannot otherwise name: assets, static files, sidecars.

A `native:` entry's file is part of the payload for the same reason, and a
publisher MUST place it in the `native` layer of that entry's selector — never in
`common`, `assets` or a code layer, even when `files:`, `assets:` or a sibling
declaration also selects it. Entries of several names sharing one selector share
that layer. A publisher MUST refuse a file a `native:` entry names that a
controller candidate, an `exports.code:` entry or an embed also names, since a
file extracts from exactly one layer, and MUST refuse a `native:` entry whose file
does not exist, naming the entry. The `native:` block is published unchanged.

An entry with `entry: directory` names a directory instead of a file, and every
file and link beneath it is the entry's: a publisher MUST place all of them in that
layer and MUST NOT leave any out. Nothing else may name a file inside it. A
publisher MUST refuse such an entry whose directory does not exist or holds no file,
naming the entry.

The `sources:` block — where each staged file is fetched from — is authoring
input, and a publisher MUST remove it from the published `telo.yaml`, before any
digest of that text is taken: an importer's pin hashes the published text, so a
block no consumer reads would otherwise turn a moved upstream URL with unchanged
bytes into a new version of the module and of everything importing it. The
notice files each source names are part of the payload and belong in the
`common` layer. A publisher MUST refuse a staged file whose bytes or execute bit
do not match its pin, and a staged directory whose digest (§3.3) does not.

**Authoring-input blocks.** The blocks a publisher removes from the published
`telo.yaml` are, today, `sources:` alone. A tool that judges a module as a
consumer's runtime reads it — a runtime-requirement measurement above all — MUST
leave every block on this list out, since no consumer ever reads one. A block
added to this list is added here, and nowhere else.

A file named `LICENSE` at the module root is the module's own license text. A
publisher MUST include it whether or not `files:` selects it, and place it in
the `common` layer: `metadata.license` names a license, and an artifact that
names one without carrying its text and copyright line cannot be redistributed
under a license whose condition is that the notice travels with the copy. A
module with no such file publishes none.

A `native:` entry names a logical `name`, the selector axes `format`, `os`,
`arch` and optionally `libc` and `abi`, and a module-relative `path`, which is
the in-layer path — of one file, or with `entry: directory` of the directory every
in-layer path of the entry lies beneath. Because a module-relative path names one file whichever layer
holds it (§5), two entries of different selectors MUST NOT share a path, and no
entry's path may run through another entry's path as a directory.

A file that `files:` selected and that no controller candidate, no `exports.code:`
entry, no `native:` entry and no `assets:` pattern claimed MUST be placed in the
`common` layer.

A runtime MUST materialize the `common` layer whenever it materializes any of that
module's `controller` or `library` layers, **and** whenever it resolves a module-relative file
reference (§5.1). Both, because `common` is the sink for two different kinds of
unclaimed file: a controller's undeclared sidecar, and a static file the author did
not claim via `assets:`. A module that ships static files but has no bundled
controller would otherwise have no route to its own payload at all. This is what
makes the partition safe to derive: a
sidecar an entry point loads at runtime but the manifest cannot name — a `.wasm`
beside its glue, a native library opened by the dynamic linker — is on disk before
the controller that needs it is imported. A forgotten declaration therefore costs
bytes, never a load failure.

Both author declarations are OPTIONAL and only ever buy laziness. Omitting
`assets:` moves those files into `common`, where they are fetched alongside
controllers instead of on demand; omitting a sibling declaration moves that file
into `common`, where every controller-hosting runtime fetches it instead of only
the platform that needs it.

### 1.3 Browser entries

A module ships code for a browser by declaring it on its module document:

```yaml
exports:
  browser:
    - specifier: "@acme/badges"
      path: ./browser/badges.js
      source: ./browser/src/badges.tsx
      abi: ui-1
      external: [react, react/jsx-runtime]
      exports: [StatusPill]
```

| Field | Required | Meaning |
| --- | --- | --- |
| `specifier` | yes | the import-map key a page imports the entry by, and the name a resource refers to it by; unique within the block |
| `path` | yes | module-relative path of the built ES module |
| `source` | in a source checkout | module-relative path of the file `path` is built from |
| `abi` | no | `<family>-<version>` — the host contract the entry is written against |
| `external` | no | bare specifiers the HOST supplies; they MUST NOT be bundled |
| `exports` | no | the export names a resource may name; the built entry MUST have each |

A browser entry's selector is `format: esm` — implied, and MUST NOT be written —
plus its `abi` when it states one. An entry MUST NOT state `os`, `arch` or `libc`:
it is the same file on every platform. `abi` matches nothing a kernel reports; it
is the page's to compare.

**Entries are built, never read.** A publisher MUST build each entry from its
`source` as an ES module for a browser, and the entries of one module declaring
the identical `external` set MUST be one build with code splitting, so that code
two of them share is a single file both import. Entries declaring different sets
are separate builds.

The `browser` layer of a selector holds, for each of its entries: the file at
`path`; every file its build produced that the entry loads — shared chunks, and
a stylesheet when its sources import one; and a **sibling list** at
`<path>.siblings.json`. The sibling list is what lets a reader holding only the
extracted layer answer which files an entry loads. A file two entries of
different selectors share MUST be in the layer of each.

The sibling list is a JSON object:

```json
{ "files": [ { "path": "browser/chunks/shared-4F2A.js" } ] }
```

- `files` lists every file the entry loads besides itself, each as an object
  whose `path` is the file's module-relative POSIX path. A publisher MUST sort
  the list by `path` and MUST serialize the document one way — the keys in the
  order shown, no insignificant whitespace, one trailing newline — because the
  file is inside its layer's `integrity`.
- A reader MUST ignore a member it does not know, on the document and on each
  `files` item, so the list can gain fields without a new layer role.
- **Confinement.** Every `path` MUST name a regular file inside the layer the
  sibling list is in. A reader MUST refuse an entry whose list names an absolute
  path, a path leaving the layer (`..`, or a link leading outside it) or a path
  naming no file, and MUST NOT read or serve that path.
- A declared entry whose sibling list is absent or is not this shape MUST be
  refused; it is never read as an entry that loads nothing.
- **The name is reserved.** `<path>.siblings.json` beside a declared entry is
  the build's. A publisher MUST refuse a module in which an `!include-*` or
  `!module-path` tag, a `files:` / `assets:` pattern, a `native:` entry or a
  code entry puts an author's file at that path.

A `browser` layer is **not** a code layer in the sense of §1.1: it is never
materialized by controller resolution. A controller MAY import an entry it
resolved, from the very file a page is served, where the entry needs nothing a
page alone has: no `external`, whose names nothing answers there, and no DOM. A
runtime that hosts JavaScript MUST make that import work whatever surrounds the
files, for every entry it builds or extracts: the directory it builds entries into,
and the tree of a browser layer (§5), hold at their root a `package.json` of
`{"type":"module"}`, which is in no layer and no sibling list. A file a module's own
directory carries already built is served and imported where it stands, with nothing
added beside it: such an entry MUST be a `.mjs` file, or have a `package.json` of
`{"type":"module"}` above it in the module, to be imported in a project whose own
`.js` files are CommonJS.

### 1.4 License notices of built code

A publisher that builds a controller candidate's or an `exports.code:` entry's file
from source SHOULD ship it without comments and in ASCII, which costs a runtime
half the memory of a text holding one wider character. A publisher that cuts the
comments MUST ship the license notices among them — those of the module's own code
and of every package the build inlined — as a UTF-8 text file at `<path>.LEGAL.txt`,
`<path>` being the file's own.

- The file is in every layer that holds the file at `<path>`, and only there. It is
  covered by the layer's `integrity` as any file is.
- When the built code carries no notice there MUST be no such file. A runtime MUST
  NOT require it, and reads nothing from it.
- **The name is reserved.** `<path>.LEGAL.txt` beside an entry point a publisher
  builds is the build's. A publisher MUST refuse a module in which an `!include-*`
  or `!module-path` tag, a `files:` / `assets:` pattern, a `native:` entry or
  another code entry puts an author's file at that path.

## 2. Selectors

A **selector** is the tuple a code entry — a `controllers:` candidate or an
`exports.code:` entry — or a `native:` entry is chosen by:

```
selector := format , [ os ] , [ arch ] , [ libc ] , [ abi ]
```

`format` is REQUIRED and names the artifact format the layer's files are in
(`js`, `napi`, `wasm`, …). The platform axes `os`, `arch`, `libc` and `abi` are
OPTIONAL.

### 2.1 Vocabulary and normalization

Every selector value MUST match `[a-z0-9][a-z0-9_.-]*` after normalization, and
normalization is lowercasing with surrounding whitespace removed. An implementation
MUST reject a value that does not.

`os` and `arch` values MUST use the OCI/GOOS vocabulary (`linux`, `darwin`,
`windows`; `amd64`, `arm64`, …), not a language runtime's own names. A runtime whose
host API reports different names (Node's `win32` / `x64`) MUST map them at its own
boundary.

`libc` distinguishes C-library ABIs where `os`/`arch` cannot (`gnu` vs `musl`). It
exists because a glibc-linked binary will not run on a musl host.

A native entry's platform (`os`, `arch`, `libc`, `abi`) promises that the file loads
wherever the carrier runtime of that platform starts, so a native file MUST need nothing
that runtime does not itself need: on `libc: musl` that is musl's libc alone, and on
`gnu` libstdc++ and libgcc_s are allowed, since the glibc Node runtime needs them. A file
that needs a host library it cannot assume states a platform that does not promise it
(or documents the requirement).

`abi` names the runtime binary interface a native file is built against. Its value
MUST have the form `<family>-<version>` — `node-137` for Node's
`NODE_MODULE_VERSION` 137, `telo-3` for version 3 of the Rust controller ABI — and
an implementation MUST reject a value that does not, wherever it reads a selector.
The family is part of the identity because a bare number is not one: Bun reports
`process.versions.modules` as `137`, exactly as Node 24 does, and loads none of the
addons built against it, and the Rust controller ABI is numbered on a scale of its
own. A value published into an artifact cannot be requalified later. A runtime
reports the `abi` it loads (a Node runtime `node-<process.versions.modules>`, a
Rust runtime `telo-<controller ABI version>`) and MUST leave it undetermined when
it cannot name its family with certainty, as a Node-compatible runtime that is not
Node cannot. A file whose interface is stable across runtime releases, such as an
N-API addon, states no `abi` and so matches every host.

The set of **axis names** is closed; the set of **values** is deliberately open, so
a new architecture needs no specification change. The axis names and any value form
an axis requires are published as data at `analyzer/artifact-axes/axes.json`, which
every implementation reads.

### 2.2 Canonical key

The canonical key of a selector is its `axis=value` pairs, sorted
lexicographically and joined with `;`:

```
arch=amd64;format=napi;libc=gnu;os=linux
abi=node-137;arch=arm64;format=node;libc=musl;os=linux
```

Two selectors are the same selector if and only if their canonical keys are equal.
An implementation MUST use this equality when grouping files into layers and when
detecting two layers claiming one selector. Equality of *layers* is `(role,
selector)`: a module's `js` controller layer and its `js` library layer are two
layers, and only a repeat within one role is a collision.

### 2.3 Matching rule

A selector matches a target — the host a runtime is on, or a platform a cache is
being warmed for — under one rule applied per axis:

- an axis the **selector** omits accepts any target value;
- an axis the selector states MUST equal the target's value.

An axis the **target** leaves undetermined therefore matches only a selector that
does not constrain it. An implementation MUST NOT guess an undetermined target
axis: refusing to match is the safe direction, since the alternative is handing a
host a native binary for an ABI it cannot run.

### 2.4 Precedence

When several controller candidates match a target, precedence is **declaration
order in the manifest**, so the author controls it. An implementation MUST NOT
reorder candidates by specificity or any other derived score.

The same rule selects a native file. Controller code asks for one by its logical
`name`, and a runtime MUST resolve that name against the `native:` block of the
module declaring the controller the resource runs — the module declaring the
resource's kind, or, for a kind inheriting its controller through a concrete
`extends`, the ancestor declaring that controller — and MUST NOT resolve it
against the module that declared the resource. Of the entries carrying that
name, the first in declaration order whose selector matches the host wins.

A manifest asks for one with `!native-path <name>[/<path>]`, resolved against the
`native:` block of the module the tag is WRITTEN in — an imported library's own, and
the importing module's for a value an import hands its library. A runtime MUST resolve
the tag when it creates the resource holding it, before the resource's schema is
validated, never when an expression is evaluated, to the absolute path of the winning
entry or of `<path>` inside a directory entry, and MUST NOT hand the tag on unresolved.
It MUST fail with `ERR_NATIVE_FILE_UNAVAILABLE` when a `<path>` follows an entry that is
one file, names nothing in the directory, or leads out of it through a symbolic link.

When no entry of that name matches, or the module declares no entry of that
name, a runtime MUST fail the request with `ERR_NATIVE_FILE_UNAVAILABLE`, naming
the name, the host tuple with each axis the host leaves undetermined marked as
such, and the tuple of every entry the module declares for that name. It MUST
NOT fall back to another module's entries or to an entry of another name: a
native file is not a candidate list, so there is nothing to fall through to.

A module loaded from a source checkout has no layers. A runtime reads the file at
the winning entry's path. When a `sources:` entry stages that path, the runtime
MUST verify what is on disk against the entry — a file's bytes against its
`sha256` and its execute bit against `executable`, a link's stored target against
`target`, following a link to the entry it names, a directory's digest (§3.3) against
its `sha256` — before handing it out, and
MUST fail with `ERR_NATIVE_FILE_UNAVAILABLE` when the file is missing, unpinned
or does not match. When the module's `sources:` block does not read, a runtime
MUST NOT read any native file of the module, since the unreadable block may be
the one staging it. When no `sources:` entry stages the path, the file is checked
in and is read as it is — a symbolic link only when it leads to a file inside the
module. For an entry with `entry: directory` the runtime hands out the directory's
absolute path; one no `sources:` entry stages MUST hold at least one file and no link
leading out of it. A runtime MUST NOT fetch a staged file: staging is a publisher's step, and
fetching at load would put an upstream's availability on the boot path.

A bundled controller candidate a runtime opens from a source checkout is subject
to the same rules when a `sources:` entry stages its `path=`: a file that is
unpinned or does not match, or a module whose `sources:` block does not read,
fails with `ERR_STAGED_FILE_INVALID` rather than falling through to the next
candidate; a staged file that is absent falls through.

## 3. The layer index

A published `telo.yaml` MUST carry a `layers:` block on its owner document
(`Telo.Application` / `Telo.Library`) listing every layer of the artifact **except
the manifest layer**. Order MUST be preserved, since §2.4 precedence reads it.

Each entry has:

| Field | Required | Meaning |
| --- | --- | --- |
| `role` | yes | one of `controller`, `library`, `native`, `browser`, `assets`, `common`, `sbom` |
| `selector` | on `controller`, `library`, `native` and `browser` only | §2 |
| `blob` | yes | the layer's transport blob digest, `sha256:` + 64 lowercase hex |
| `integrity` | yes | the layer's content digest, `sha256-` + 43 base64url characters |

### 3.1 Unknown roles and axes are skipped, not rejected

An implementation MUST ignore an index entry whose `role` it does not recognize,
and MUST NOT fail the parse over one. Roles are added over time, and a runtime
that cannot name a role cannot need its layer — while rejecting would make the
whole manifest unreadable, so a module that gains a layer for a newer runtime
would stop loading on an older one entirely rather than merely lacking that layer.
Reading a manifest is the first step of every resolution, so this is the
difference between a degraded load and no load at all.

An implementation MUST likewise ignore an index entry whose `selector` carries an
axis it does not recognize, and MUST NOT fail the parse over one. It MUST skip the
entry whole: it MUST NOT read the entry with the unknown axis dropped. The
rationale differs from the role rule, since a runtime can genuinely need a layer
whose axis it cannot name. It rests instead on direction. Skipping can never
mis-match: at worst the runtime lacks a layer and reports that where the layer is
needed. Dropping the axis turns the entry into a less constrained selector, which
matches hosts the layer was never built for, and collides two layers that differ
only in that axis onto one address.

These rules cover the role and axis vocabularies only. A structurally invalid
entry — a missing or non-string `role`, a malformed digest, a value of a
recognized axis that violates §2.1, a `controller`, `library` or `native` entry
with no selector, a singleton role with one, a second layer claiming one `(role, selector)`
— remains an error: that is a malformed index rather than a newer one. A skipped
entry is still checked where its structure does not depend on the vocabulary: its
digests MUST be valid, and so MUST the recognized axes of an entry skipped for an
unknown axis. The `selector` of an entry skipped for an unknown role is not
examined, since what a selector means is defined by its role: an implementation
MUST NOT reject such an entry over its selector.

### 3.2 Why the index lives in `telo.yaml`

A Telo import is pinned to a hash of `telo.yaml` and nothing else. In OCI the layer
list lives one level up, in the OCI manifest, which is fetched by a reference that
is usually a mutable tag and which Telo never hashes. Digests held only there would
leave the pin proving nothing about the payload: a republish could swap the layers
and every importer's pin would still verify.

Pinning the OCI manifest's own digest from `telo.yaml` instead is circular —
`telo.yaml` is one of its layers, so it would have to contain the hash of something
containing itself.

The **manifest layer has no entry** for the same reason: a hash of `telo.yaml`
cannot sit inside `telo.yaml`. It is covered by the importer's `#sha256-…` pin
instead. The chain is therefore:

```
import pin → telo.yaml → layer blob digest → layer contents
```

The selector MUST be pinned alongside its digests, i.e. inside the index. A
selector carried only as transport metadata could be relabelled without changing
any digest, handing a host a valid layer for the wrong platform.

### 3.3 The two digests

`blob` **addresses** the layer and verifies its transfer. A runtime MUST fetch a
layer by this digest and MUST verify the received bytes against it before
extracting them. Because addressing comes from the pinned index, a runtime MUST NOT
consult the transport's own layer list to decide which blob a layer is — which also
means a republish that reorders layers is invisible rather than fatal.

`integrity` verifies the layer's **contents**. It is computed over the file set,
independent of archive framing: the SHA-256 of one line per entry of the layer,
sorted and joined with `\n`, rendered `sha256-<base64url>`. A layer entry is a
regular file, an executable file or a symbolic link, and its line MUST be:

| Entry | Line |
| --- | --- |
| regular file | `<path>\0<sha256(content)>` |
| executable file | `<path>\0<sha256(content)>\0x` |
| symbolic link | `<path>\0l\0<target>` |
| native directory | `<path>\0d\0<digest>` |

`<sha256(content)>` is the base64url digest of the file's bytes, and `<target>` is
the link's target exactly as the link stores it, unresolved. A file is executable
when any of its execute bits is set. A publisher reads that bit from the file's
mode, so a platform whose file system reports no execute bits publishes no
executable entries. The forms cannot collide: a path contains no `\0`, a digest is
43 base64url characters, and `l` and `d` are one character each.

**A native directory is one line.** Everything in the layer beneath the path of a
`native:` entry with `entry: directory` has no line of its own. The directory has
one, whose `<digest>` is the base64url SHA-256 of its entries' lines — the file,
executable and link lines above, each `<path>` relative to the directory — sorted
and joined the same way. Two rules hold inside it:

- for an entry whose `os` is `windows`, an executable file MUST have the
  regular-file line, since Windows keeps no execute bit, so the directory digests the
  same whichever system reads it;
- a file named `telo.yaml` has its line like any other: only the module's own, at the
  root, is excluded.

The `sha256` a `sources:` entry pins such a directory by is this digest in lowercase
hex, so a publisher computes the layer's `integrity` from the pin alone, without the
files. A runtime reads which paths are directories, and which of them are Windows',
from the `native:` block of the pinned `telo.yaml` the index is in.

The regular-file line is the only form that existed before executable and link
entries, and it MUST NOT change: every `integrity` already published covers regular
files alone, so it still verifies. The executable and link forms exist because a digest that
omitted the execute bit or a link's target would let a cache revalidated from disk
accept a file that lost its bit, or a link that was repointed or replaced by a file.

A runtime MUST verify `integrity` before extraction, and MAY re-derive it from files
already on disk — reading a link as a link and never following it — which is what
lets a cache validate an extracted layer without re-archiving it.

`telo.yaml` MUST be excluded from any `integrity` computation, so the manifest that
carries the index does not participate in a digest it contains.

### 3.4 Publish ordering

A publisher MUST write the index into `telo.yaml` **before pushing anything**, then
push every payload layer, then push the manifest layer last. The ordering keeps the
index non-circular: it names only layers other than the one carrying it.

The index MUST NOT be written after the manifest bytes have been handed to the
push. An importer's pin is a hash of the published `telo.yaml`, and a dependent
derives that hash from the bytes its dependency's builder produced — so a rewrite
between the two makes every such pin name bytes no registry serves.

A `blob` digest is therefore known before the blob is pushed, which requires the
layer's archive framing to be a **pure function of the files it covers**: a
publisher MUST NOT let a clock, a path outside the layer, or any other ambient
input reach the framed bytes. A publisher SHOULD verify each pushed blob against
the digest the index already claims and MUST fail rather than correct a
disagreement, since the manifest may already be pinned.

## 4. OCI mapping

A module artifact is one OCI artifact manifest with a **flat layer list**. An
implementation MUST NOT require an OCI image index (manifest list) to represent a
multi-platform module: the manifest and asset layers are platform-neutral, so an
index would duplicate them per platform entry and add a round trip for a selection
made from the pinned index anyway.

Media types:

- manifest layer — `application/vnd.telo.module.manifest.v1+tar`
- payload layer — `application/vnd.telo.module.layer.v1+tar`

The manifest layer is the **only** layer located through the OCI manifest, by its
media type. Its bytes are then verified against the import pin, which is what makes
addressing the rest of the artifact from the index inside them safe: tampering with
the OCI manifest can only change which blob is offered as the manifest, and a
substituted one fails the pin.

Payload descriptors SHOULD carry `run.telo.layer.role` and
`run.telo.layer.selector` annotations so native tooling can read the artifact's
shape. An implementation MUST NOT read them back: role and selector come from the
index.

### 4.1 Pre-layers artifacts

A single-blob artifact carrying `telo.yaml` and its whole payload in one layer of
media type `application/vnd.telo.module.v1+tar` predates this specification. An
implementation MUST still read `telo.yaml` out of such an artifact, since that blob
contains it and the resolution path wants nothing else — a module with no payload
is fully usable from it, and refusing would break every module published before
layers existed rather than only the ones with payloads.

Such an artifact carries no index, so §5 has nothing to materialize from. An
implementation MUST report that as an actionable error naming republication at the
point a layer is actually needed — never by silently reading the payload out of the
single blob, which would reintroduce the atomicity this specification exists to
remove.

## 5. Materialization

**Materializing** a set of layers means fetching each, verifying it per §3.3, and
extracting their files into one **tree**: the directory a module-relative path
resolves against for what that set serves, so a module-relative path resolves
identically however the module was delivered. The sets are fixed by §5.1: a
controller or library resolution's code layers with `common`, a module-relative
file access's `assets` with `common`, a native or browser layer alone.

A tree is a content entry of the shared cache (`runtime-seam.md` §9): named by a
digest of the module's pinned ref and the set's `blob` digests, at
`<module dir>/.trees/<name>`, and immutable once in place. `<name>` is the first
32 lowercase hex characters of SHA-256 over the UTF-8 bytes of the pinned ref as
the importer wrote it, pin included, followed, for each distinct `blob` digest of
the set in ascending byte order, by `\n` and the digest, and for a browser
layer, whose tree holds a file of the runtime's own (§1.3), by `\nlayout:` and the
number of the layout it is written in, `2` — a tree of an earlier layout is another
tree (`kernel/cache-layout-conformance/vectors.json`). Needing another set
is another tree, never extraction into one already in place, and a republish to
different bytes is another tree. A published module's directory is named by its
ref as the importer wrote it — `<cacheRoot>/manifests/oci/<host>/<repo…>/<tag>/`
for a tag, each of `<host>`, the components of `<repo…>` and `<tag>` an encoded
segment (`runtime-seam.md` §9) — never by the digest the tag reached, so a run reading the cached
manifest, one reading the registry, and a process that never read the tag itself
place the module identically; the trees in it keep a moved tag's sets apart. A
module-relative path resolves against the tree serving it, never against the
module directory. An implementation:

- MUST verify before extraction, never after;
- MUST reject an archive entry whose path escapes the module directory;
- MUST reject a layer carrying a symbolic link that breaks the link rule below,
  before extracting any of it, naming each such link's path and why;
- MUST extract a symbolic link as a symbolic link with its stored target, and MUST
  restore an executable file's execute bit;
- MUST build a tree whole under a name of its own process beside the tree's
  name and rename it into place, so a tree that exists is complete — its
  presence is the completion record, and an interrupted extraction leaves only a
  temporary nothing reads;
- MUST keep a tree already in place when two processes race, discarding its own
  copy, and MUST NOT take a lock;
- SHOULD memoize in-process, since many resources of one module resolve against
  one tree concurrently.

**Entry paths.** Entry paths MUST be unique within a layer, and no entry's path MAY
have another entry's path of the same layer as a proper prefix of its directory
components (`b` and `b/x` cannot both be entries). Otherwise one entry stands where
another needs a directory, and a link standing there redirects every write beneath
it wherever the link points. An implementation MUST check every entry of a layer
against these rules and the link rule before writing any of it, and MUST confirm,
before each write or removal, that the real path of the entry's parent directory is
inside the real tree, so a link another layer of the same tree wrote cannot
redirect it.

**The link rule.** A symbolic link MUST name a file of its own layer. Its target,
resolved against the directory holding the link, MUST NOT be absolute, MUST NOT
escape the module directory, and MUST be the path of another entry of the same
layer. When that entry is itself a link the rule is applied to it in turn, and the
chain MUST end at a regular or executable file of the layer; a chain that returns to
a link already visited breaks the rule. The rule rejecting an escaping entry path
says nothing about where a link points, and a target in another layer dangles
whenever that layer is not materialized, which §5.1 allows. A publisher MUST refuse
to publish a layer breaking the entry-path rules or the link rule, naming each
offending entry's module-relative path and why — for a link, whether its target
escapes the module, points at a directory, ships in another layer, or names
nothing.

A layer of a role that describes the artifact (§1) is the exception: it is
never extracted into a module directory, but stored as §5.2 says.

### 5.1 When each layer is materialized

- The **manifest** layer is materialized when the module is resolved.
- A **controller** layer is materialized when a candidate matching its selector
  wins controller resolution — and the platform check of §2.3 MUST run *before*
  materialization, or a candidate list would fetch every platform's layer on the
  way to the right one. The module's `library` layer of that same selector MUST be
  materialized with it, since the winning candidate's file may live there (§1.1).
- A **library** layer is materialized when a *dependent* module's code resolves
  this module's declared specifier, at the selector of the code doing the
  resolving. A runtime MUST NOT require that module's controllers to be loaded
  first: a library-only module has none.
- The **common** layer is materialized with any controller or library layer of
  that module (§1.2).
- A **native** layer is materialized when a native file resolution (§2.4) selects
  an entry whose selector is the layer's — that layer alone, with no `common`
  layer: a native file is opened by path rather than imported, so it has no
  undeclared sidecar for the sink to deliver. The entry is selected before
  anything is fetched, so a module shipping a layer per platform fetches one. A
  cache warm for a target materializes every native layer whose selector matches
  that target.
- A **browser** layer is materialized when a browser entry whose selector is the
  layer's is resolved by its specifier — that layer alone, with no `common`
  layer. A cache warm materializes **every** browser layer of a module, whatever
  platform or abi the warm is for: the layer is platform-neutral, and its `abi`
  describes the page rather than the process doing the warming. A runtime that
  serves no browser entry MAY skip browser layers entirely.
- The **assets** layer and the **common** layer are materialized on the first
  module-relative file access. Assets alone is not sufficient — see §1.2.

- The **sbom** layer is never materialized by a run. A cache warm (`telo
  install`, `telo package`) stores it (§5.2) whatever the target, and a reader
  of the record reads it from the store when present and otherwise fetches that
  layer alone.

A module whose assets are never read MUST NOT have its `assets` layer fetched. A
runtime MUST NOT materialize payload layers as a side effect of reading a manifest:
static analysis of a module reads its manifest and touches no payload.

### 5.2 The layer store

A layer of a role that describes the artifact is fetched and verified as §3.3
requires and then extracted into `<cache root>/layers/sha256-<blob hex>/`,
keyed by its `blob` digest — never into a module directory. Two modules sharing
one directory (a nested file manifest beside its owner, §6.4) each have such a
layer, holding a file at the same in-layer path, so a module directory could
hold only one of them.

`<cache root>` is the root the cache already resolves to: `TELO_CACHE_DIR`,
else the directory holding the workspace marker, else the entry's `.telo/cache`, and
in a packaged application's payload its sealed `cache/`, whose analysis key
covers `cache/layers/`. An implementation:

- MUST write the directory under a private temporary name and rename it into
  place, so a directory that exists is complete — its presence is the
  completion record, and no lock is taken;
- MUST re-derive the layer's `integrity` from that directory alone before
  reading it, and on a mismatch MUST remove the directory and fetch the layer
  again;
- MUST refuse an entry whose path leaves the directory, and apply the
  entry-path and link rules of §5 to the layer as a whole.

The store follows the one rule for a cache root that cannot be written
(`runtime-seam.md` §9): a read-only root is read and never written, and the
verified layer is returned from memory without a stored directory; a write that
fails anyway is the warning `TELO_CACHE_WRITE_FAILED` and the layer is likewise
returned from memory. The result names the stored directory only when the layer
is in the store; a caller whose purpose is storing — warming layers for `telo
install` or `telo package` — reports a layer it could not store as a gap naming
the cache root and `TELO_CACHE_DIR`, and a reader of the bill of materials, which
needs only the files, is unaffected.

A **packaged local module's** record — a module no registry holds — lives in the
same store, in the payload's sealed `cache/`, and the payload index references it
by the layer entry of `packaged-application.md` §3. Its reader never removes or
rewrites a copy there: a directory that is missing or whose integrity does not
re-derive is a refusal naming the module and the executable, not a layer to fetch.
A sealed root consulted for an artifact's layer that it lacks or that no longer
verifies is left as it is, and the layer is fetched into the working cache root.

## 6. Nested modules

A module may ship other modules inside its artifact: a library whose manifest
lies inside the publishing module's directory (`chat/telo.yaml`, or a file
manifest beside the root's, `ordering.yaml`). Such a **nested module** is not an
artifact of its own. Nothing addresses it by version, and it needs no
`metadata.version`.

### 6.1 Placement and the pin

- Its manifest rides in the parent's **manifest layer**, at its path relative to
  the artifact root, beside `telo.yaml`. A runtime reading the parent's manifest
  layer therefore holds every nested manifest, and reading any of them fetches
  no payload layer (§5.1).
- The importing manifest keeps the import relative and pinned:
  `source: ./chat#sha256-<hash>`, the hash being of the nested module's own
  published `telo.yaml`. The parent's pin covers the parent's `telo.yaml`, which
  carries that hash, so the chain of §3.2 extends to every nested manifest:
  `import pin → telo.yaml → nested pin → nested telo.yaml`.
- A nested manifest carries its **own `layers:` index** (§3), covering only its
  own files. Its layers are blobs of the parent's repository, listed in the
  parent's one OCI manifest beside the parent's own; a runtime addresses them by
  `blob` digest from the nested index, never from the OCI layer list.

### 6.2 Identity

A nested module's identity is

```
oci://<host>/<repo>@sha256:<digest>/<path>
```

where `<digest>` is the OCI manifest digest of the parent **as resolved** and
`<path>` is the module's path relative to the artifact root, `/`-separated. A
directory means its `telo.yaml`, otherwise the file — the rule a relative
import follows on disk; `./chat` and `./chat/telo.yaml` name one module. The
text after `@sha256:<digest>/` can only be a path, since a digest cannot contain
`/`. Authors never write this form: a runtime builds it while resolving.

The identity MUST be built from the digest, never from the tag the parent was
loaded by. The bytes behind a digest cannot change, so a cached nested module
cannot go stale when a tag moves, while a tag-built one would be served from a
cache after the tag moved and then fail the new parent's pin.

A parent loaded by digest supplies the digest as written. A parent loaded by
tag supplies the digest of the OCI manifest the registry served. For a parent served from a local manifest cache, the digest is the one its
tag's index entry named when the copy was reached (§6.3). A cache reaches a tag
only through that entry, so a parent served from it always has its digest; a
runtime never asks the registry to learn it.

A diagnostic about a nested module SHOULD name its parent as written
(`oci://ghcr.io/telorun/authoring-agent@0.29.3`) beside the path, so a reader
never has to look up a digest.

### 6.3 Resolution

A relative import declared in a module loaded from an `oci://` artifact
resolves to a nested module when its path, resolved against the importing
module's directory inside the artifact, stays inside the artifact root AND the
parent's manifest layer carries a module there. Otherwise it resolves to a
separate artifact exactly as before nested modules existed (`../lib` under
`oci://h/acme/app` is `oci://h/acme/lib`), so an artifact published before them
reads unchanged.

The nested manifest MUST be verified against the import's pin before it is
used; a mismatch is refused as any pin mismatch is. A runtime MAY answer "the
manifest layer carries it" from a cached copy of the nested manifest under the
parent's digest, and otherwise reads the manifest layer by digest.

A local manifest cache keeps an artifact's manifests as a mirror of its
manifest layer, under the OCI manifest digest: `oci/<host>/<repo…>/sha256-<hex>/`
holding its `telo.yaml` and each nested manifest at its path in the layer, unencoded.
`<host>`, each component of `<repo…>` and a tag are encoded segments
(`runtime-seam.md` §9): `oci://localhost:5000/acme/agent@1.0.0` is cached under
`oci/localhost%3A5000/acme/agent/`, and `V1.0` is the folder `%561.0`. Each
file is a content entry (`runtime-seam.md` §9). An artifact reached by tag is
cached under the digest the tag reached, and the tag itself is one entry of the
cache's index (`runtime-seam.md` §9), named `oci://<host>/<repo>@<tag>`:
`<cacheRoot>/manifests/index/<first 32 hex of SHA-256 of the name>.json` holding
exactly `{"name":"oci://<host>/<repo>@<tag>","digest":"sha256:<hex>"}` and a
newline, written after the copy and replaced whole when the tag is cached again
at another digest. A reader reaches a tag only through its index entry; an index
entry naming no cached copy is a miss. So a moved tag repoints one file and never leaves old
and new files of the closure mixed. Every digest-addressed cache folder is
spelled `sha256-<hex>` because `:` cannot appear in a Windows path. The digest
is never parsed back out of a path; it is read from the identity or an index
entry. A tag spelled `sha256-<64 hex>` is refused by the ref grammar (digests are
written `@sha256:<hex>`); its encoded folder, `%73ha256-…`, could not share the
digest's in any case.

### 6.4 Materialization

A nested module's directory is its directory inside the parent's: `<parent
module dir>/chat` for `chat/telo.yaml`, the parent's own directory for a nested
file manifest. Its trees live there under the rules of §5 and §5.1, applied to
its own index; a tree's name covers the nested module's own pinned ref, so a
nested file manifest sharing its parent's directory never shares a tree with it.
Module-relative resolution — `ctx.resolveModuleFile`, `!include-*`,
`!module-path` — resolves against the tree holding its files, as it does
against a module's directory on disk.

## 7. The bill of materials

Every artifact published with a `layers:` index carries one `sbom` layer whose
one file, at the layer's root, is `sbom.cdx.json`: a CycloneDX 1.6 JSON
document (`application/vnd.cyclonedx+json; version=1.6`) listing the
third-party components the artifact's own payload ships, as the producers that
built the payload reported them. The layer is listed in the pinned `layers:`
index and pushed before the manifest layer (§3.4), so the chain from the import
pin to `telo.yaml` to the layer's digest proves the record is the artifact's
own. A nested module (§6) carries its own `sbom` layer in its own index,
covering its own payload alone. This section is an additive amendment of v1.0:
an older runtime skips the role under §3.1.

### 7.1 The stored record

The record is a function of the payload and holds no fact that depends on where
the artifact lives. It MUST hold:

- `bomFormat` `CycloneDX`, `specVersion` `1.6`, `version` `1`;
- `metadata.component`, the **subject**: `type` — `library` for a
  `Telo.Library`, `application` for a `Telo.Application`, `data` for a
  `Telo.Builtins` archive — `name` (the module's `metadata.name`), `version`
  (its `metadata.version`, omitted when it has none) and `licenses` (from
  `metadata.license`; a `Telo.Builtins` archive's is `MIT`);
- `components`: one per package, version and revision, `type` `library`, with
  `bom-ref` and `purl` both the package URL with its version
  (`pkg:npm/%40napi-rs/canvas@1.0.10`), `name` (the purl's namespace and name,
  percent-decoded and joined by `/`), `version`, `cpe` when a producer gave one,
  `licenses` when a producer gave one, and one `telo:layer` property per layer
  the component occurs in. A component whose declaration has `vcs` carries it in
  its purl as the purl specification's `vcs_url` qualifier, valued
  `<url>@<revision>` and written in the canonical form of §7.5:

  ```
  pkg:generic/sqlite@3.51.3?vcs_url=git%2Bhttps%3A%2F%2Fgithub.com%2Fsqlite%2Fsqlite%40a5333afb9ad1aa473f8963b92caeaa955f47dc74
  ```

  Nothing else is added for it. A declared purl carries no `vcs_url` (the
  `package-url` format refuses one), so every such qualifier in a record comes
  from a declared `vcs` whose revision the publisher proved reachable. A reader
  turning a component into lookup input takes the qualifier out of the purl and
  splits its decoded value at its only `@` into the repository and the commit;
- `dependencies`: one `{ ref, dependsOn }` per package that contains another
  component, naming the components it contains.

It MUST NOT hold a subject `bom-ref`, hashes, module nodes, a `serialNumber`
or a timestamp: the pin hashes `telo.yaml`, which lists the record's
integrity, and a nested module's location is its parent's digest, so neither
can be written into the record.

A license is written as `{ "license": { "id": … } }` when it is a single
identifier (`[A-Za-z0-9.+-]+`, other than `UNLICENSED`), as `{ "expression": … }`
when it is an SPDX expression joining identifiers with `AND`, `OR` or `WITH`,
and as `{ "license": { "name": … } }` otherwise.

### 7.2 Producers

The record is the union of what the producers of the payload report. Reports of
one purl — qualifiers included — and version merge into one component carrying
every occurrence and the first license and CPE any report gave, so two
revisions of one version are two components. A publisher MUST verify that each
revision it writes is reachable from a branch or tag of its repository before
writing it. Publishing and deriving a record for
a module on disk run the same producers.

- **Bundles** (controller, library and browser builds). Every input
  contributing bytes to an output — an input tree-shaken away contributes none —
  is attributed by three ordered rules: (1) an input inside the artifact root
  (the publish root: a nested module's input in its parent's tree is its own
  code) and beneath no `node_modules` directory is the module's own code and is
  not listed; (2) otherwise, walking up from the input's real path, the nearest
  `package.json` declaring a `name` decides it — listed as `pkg:npm/<name>` at
  its `version` with its license when it declares a `version`, unattributed
  when it does not; a `package.json` declaring no `name` is passed over, and
  beneath `node_modules` the walk never climbs above the innermost
  `node_modules/<package>` or `node_modules/@<scope>/<package>` directory;
  (3) an input the walk attributes to nothing is unattributed. An unattributed
  input makes its layer incomplete (§7.3). Specifiers a build leaves external
  (the runtime's own packages, a sibling module's declared specifier, a browser
  entry's host-supplied `external`) contribute no input and are not listed.
- **Staging.** Each `sources:` entry with a `purl` — never carrying a `vcs_url`
  qualifier, which only its `vcs` produces — reports itself
  (`<purl>@<version>`, with its `cpe` and `vcs`) in every layer one of its staged
  entries lands in, and each of its `contains` entries as a component in the
  same layers, with its `cpe` and `vcs`, and a dependency from the source to it. A source's own notices are
  the module's files and give no occurrence.
- The module's own authored files — `assets:` / `files:` / `common` content,
  notices, embedded files, the manifest — are the module itself and are not
  listed. The runtime running a command is never listed.

### 7.3 Incompleteness

Compiled code the manifest declares that no producer reported makes the record
incomplete: a `native:` file, or a controller or `exports.code:` entry point, that
no build produced and no source with a `purl` stages; a staged entry of a
source without a `purl` (`build:`); a bundle input no package claims. The
subject then carries one `telo:incomplete` property per such layer. A reader
MUST treat a record carrying `telo:incomplete` as no complete record of the
module, so a new controller format fails closed until a producer covers it.

### 7.4 Occurrence properties

A `telo:layer` (on a component) or `telo:incomplete` (on the subject) property's
value names one layer of the artifact: `role=<role>`, then, when the layer has
a selector, `;` and the selector's canonical key (§2.2):

```
role=controller;format=js
role=native;abi=node-141;arch=arm64;format=node;os=darwin
role=assets
```

Every value, minus its `role=` pair, MUST equal the canonical key of a selector
in the module's `layers:` index, or be empty for a selector-less layer.

A local module that is packaged into an executable has no `layers:` index. Its
record's values name the layers the module would publish each file in, from the
partition `telo publish` would make, and the record keeps only the layers whose
selector matches the platform the payload was packaged for.

### 7.5 Canonical serialization

The record's bytes — and those of every document a reader composes from records
(§7.7) — are written one way, so republishing an unchanged module yields the
same digest:

- every array is ordered in UTF-16 code-unit order: `components` by `bom-ref`,
  `properties` by `name` then `value`, `dependencies` by `ref`, `dependsOn` and
  `compositions[].assemblies` by value, and any other array by each element's
  canonical serialization;
- every purl a writer composes (a component's `bom-ref` and `purl`, every
  reference to one) writes its qualifiers in canonical form: keys lower-case and
  sorted in UTF-16 code-unit order, and every octet of a value outside
  `A–Z a–z 0–9 - . _ ~` percent-encoded with upper-case hexadecimal digits;
- every member whose value is an empty array (`components`, `dependencies`,
  `dependsOn`, `properties`, `licenses`, …) is omitted; an array's entries never
  are, so a dependency with nothing beneath it is written `{ "ref": … }`;
- the result is serialized as RFC 8785 (JSON Canonicalization Scheme — object
  keys in UTF-16 code-unit order, ECMAScript number and string serialization,
  no insignificant whitespace) followed by one line feed.

The sibling list of §1.3 is written the same way. The vectors every writer
answers are `analyzer/bill-of-materials-conformance/`.

### 7.6 The reserved path

`sbom.cdx.json` is the record's. A publisher MUST refuse a module in which an
`!include-*` or `!module-path` tag, a `files:` / `assets:` pattern, a `native:`
entry, a code entry or a staged file puts an author's file at that path,
relative to the module's own root, naming it:

```
./sbom.cdx.json is the path the module's bill of materials is written to. Rename
the file or leave it out of `files:`.
```

### 7.7 What a reader adds

A reader composing records into one document (`telo sbom`, `telo module sbom`)
adds what the stored record cannot hold:

- the subject's and each module node's `bom-ref`: its integrity pin as
  `imports:` writes it (`sha256-<base64url>`); a local module never published
  uses its path relative to the entry's directory (`./`, `./modules/billing`),
  with `#` and `%` percent-encoded. Module nodes carry no `hashes`;
- one module node (`type` `library`, `name`, `version`, `licenses`) per pinned
  import and per nested module, read from the published `telo.yaml`; one pin
  yields one node however many imports reach it, and a dependency edge from its
  importer;
- each module's components, never merged across modules: a component's
  `bom-ref` becomes `<module bom-ref>#<component bom-ref>`, the record's
  `dependencies` are re-keyed to those references, and each module node
  `dependsOn` the components of its own record that no other of them contains;
- a module with no complete record marked `incomplete` in `compositions`
  (`{ "aggregate": "incomplete", "assemblies": [<module bom-ref>] }`) when the
  reader is asked to go on past it;
- `serialNumber`: `urn:uuid:` and a name-based UUID (version 5, RFC 9562) in the
  namespace `6e26d710-2125-542e-9bcb-b7aee122a299` (the version-5 UUID of
  `https://telo.run/sbom` in the URL namespace) over the canonical bytes (§7.5)
  of the composed document with `serialNumber` left out.
