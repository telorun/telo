---
sidebar_label: Native Files
slug: /extend/native-files
description: "Declare a module's platform-specific files — prebuilt addons, shared libraries, per-platform data, whole directory trees — once in a native: block, so publish ships each platform's files in their own layer and the platform-neutral bundle ships once."
---

# Native files

A module that needs a platform-specific file — a Node addon, a shared library
opened at run time, a per-platform data blob — declares it in a `native:` block
on its module doc. Each entry names one file, or [one whole directory](#a-whole-directory),
for one platform tuple:

```yaml
kind: Telo.Library
metadata:
  name: SQLite
  version: 1.0.0
native:
  - name: better-sqlite3
    format: node
    os: linux
    arch: amd64
    libc: gnu
    abi: node-137
    path: ./native/linux-amd64-gnu-node-137/better_sqlite3.node
  - name: better-sqlite3
    format: node
    os: darwin
    arch: arm64
    abi: node-137
    path: ./native/darwin-arm64-node-137/better_sqlite3.node
```

The block is legal on `Telo.Library` and `Telo.Application`. Controller
candidates stay platform-neutral: the platform matrix is written once, however
many kinds the module has.

## The entry

| Key | Required | Meaning |
| --- | --- | --- |
| `name` | yes | the logical name the file is known by; lowercase letters, digits, `.`, `-`, `_`, starting with a letter or digit |
| `format` | yes | the file's format — `node` for an addon built against one Node ABI, `napi` for an N-API addon; other formats are open vocabulary |
| `os` | yes | operating system, in the OCI/GOOS vocabulary (`linux`, `darwin`, `windows`) |
| `arch` | yes | CPU architecture, in the OCI/GOOS vocabulary (`amd64`, `arm64`, `arm`) |
| `libc` | no | `gnu` or `musl`; Linux only |
| `abi` | no | the runtime ABI, as `<family>-<version>` (`node-137`) |
| `entry` | no | `directory` when `path` is a directory shipped whole; without it the entry is one file |
| `path` | yes | the file or directory, relative to the module root |

`format`, `os`, `arch`, `libc` and `abi` form the entry's **selector** and are
read by the same rules as a bundled controller candidate's qualifiers:
values are lowercased, must be canonical tokens, and `abi` must have the
`<family>-<version>` form. The entry is closed — any other key is a schema
violation.

One name may have many entries, one per tuple. Several names may share a tuple.

## A whole directory

A program that ships as a tree — a server with its binaries, libraries and data
files — is one entry per platform with `entry: directory`:

```yaml
native:
  - name: runtime
    format: tree
    os: linux
    arch: amd64
    libc: gnu
    entry: directory
    path: ./native/linux-amd64-gnu
  - name: runtime
    format: tree
    os: windows
    arch: amd64
    entry: directory
    path: ./native/windows-amd64
sources:
  runtime:
    version: 4.2.0
    purl: pkg:generic/acme-runtime
    url: https://downloads.acme.example/runtime/{version}/runtime-{upstream}.tar.gz
    archive: tar.gz
    notices: [./notices/runtime.LICENSE]
    entries:
      ./native/linux-amd64-gnu: { upstream: linux-x64, member: runtime, sha256: 7b1f… }
      ./native/windows-amd64: { upstream: windows-x64, member: runtime, sha256: e02c… }
```

Everything beneath the path ships in the entry's `native` layer: files, execute
bits and symbolic links, whatever `files:` or `assets:` says of them. `ctx.resolveNativeFile("runtime")` answers the `file://` URI of the directory
itself, on disk whole. Nothing else may claim a file inside it: another `native:`
entry there is `NATIVE_PATH_NESTED`, a controller, an `exports.code:` entry or an
embed `NATIVE_PATH_CLAIMED`, and a `sources:` entry `SOURCE_ENTRY_NESTED` or
`SOURCE_ENTRY_UNCLAIMED`.

**A directory has one pin**, the `sha256` of its `sources:` entry, which `telo
release stage --pin` writes. It covers every path, every file's bytes and execute
bit and every link's target, so one changed byte, one file more or one file less
makes the directory stale, and it is staged again whole. The `executable` key is a
file's: on a directory it is `SOURCE_ENTRY_INVALID`. For an `os: windows` entry
execute bits are left out of the digest, since Windows keeps none, so such a
directory verifies on every system. A directory for another system that holds an
executable file cannot be verified on Windows.

`member` names the directory inside the archive; `member: .` is the whole archive.
A hard link inside it is staged as a copy of the file it names. The directory is
refused, and nothing of it is written, when an entry would not stay a file of the
directory: a path or a link leading out of it, a link to a directory or to nothing,
a hard link to a file outside it, a path occurring twice, a name holding a
backslash, or a device, socket or pipe.

## What an entry promises

An entry's platform promises that the file loads wherever the runtime of that platform
starts, so **a native file may need nothing that runtime does not itself need**. On
`libc: musl` that is musl's libc alone: Telo's own musl runtime links its C++ runtime in
and names nothing else, so a bare Alpine runs it. On `libc: gnu` libstdc++ and libgcc_s
are fine, because the official glibc Node needs them too. A third-party file that needs
a library beyond that — a prebuilt addon naming `libstdc++.so.6` for musl — must say so
in the module's documentation, or be rebuilt to meet the rule.

Meet it with one of:

- **a static C++ runtime**: link with `-static-libstdc++ -static-libgcc` (for a node-gyp
  addon, `LDFLAGS` in the environment), build in Alpine so the one library left is musl's
  libc, and refuse any build whose `readelf -d` lists another `NEEDED` entry;
- **a vendored sidecar library** the dynamic linker opens: ship the shared library as its
  own `native:` entry and give the addon an `$ORIGIN`-relative `RUNPATH`, so it is found
  beside the addon rather than on the host.

When the dynamic linker cannot open a file the kernel handed out, the failure
(`ERR_NATIVE_FILE_UNAVAILABLE`) names the module, the entry's platform and the library
the linker reported missing.

## What `telo check` reports

Each rule has its own code, anchored at the offending entry. Only the entry
module's own block is checked; a dependency's block is its publisher's to fix.

| Code | When |
| --- | --- |
| `NATIVE_NODE_ABI_MISSING` | a `format: node` entry states no `abi` — the addon loads on exactly one Node ABI, so it must say which |
| `NATIVE_NAPI_ABI_FORBIDDEN` | a `format: napi` entry states an `abi` — an N-API addon is ABI-stable and states none |
| `NATIVE_LIBC_OFF_LINUX` | an entry states `libc` for an `os` other than `linux`, where libc is never determined, so it could never match |
| `NATIVE_ENTRY_DUPLICATE` | two entries of one `name` state the same selector |
| `NATIVE_PATH_SHARED` | two entries of different selectors share one `path` |
| `NATIVE_PATH_NESTED` | one entry's `path` lies beneath another entry's `path`, whether that one is a file or a directory |
| `NATIVE_PATH_CLAIMED` | a `path` is also a controller candidate's `path=`, an `exports.code:` entry's `path` or an `!include-*` embed in the same module, or a directory holding one — the message names that declaration |
| `NATIVE_PATH_ESCAPES_MODULE` | a `path` is absolute, a URL, or climbs above the module root |
| `NATIVE_ENTRY_INVALID` | an empty required value, a `name` or selector value outside the token grammar, an `abi` outside `<family>-<version>`, a `path` that is a pattern or the module root, or one `path` written as a file by one entry and as a directory by another |

Paths must differ per tuple, and none may be both a file and a directory,
because every layer of a module extracts into one module directory. Put the
tuple in the path: `./native/<os>-<arch>[-<libc>][-<abi>]/…`.

The N-API and libc rules are rules about a selector, so a bundled controller
candidate and an `exports.code:` entry report them too, as
`CONTROLLER_NAPI_ABI_FORBIDDEN` / `CONTROLLER_LIBC_OFF_LINUX` and
`LIBRARY_NAPI_ABI_FORBIDDEN` / `LIBRARY_LIBC_OFF_LINUX`.

## How publish partitions it

`telo publish` places each entry's file in the `native` layer of its selector,
one layer per distinct selector; the files of several names on one tuple share
that layer. The partition printout lists native layers beside the others:

```
controller js: 1 file(s)
native node (linux/amd64/gnu/node-137): 1 file(s)
native node (darwin/arm64/node-137): 1 file(s)
```

- A `native:` claim wins over `files:`, `assets:` and a controller `siblings=`
  pattern that select the same file — the file never lands in `common`,
  `assets` or a controller layer. The file does not need a `files:` entry.
- A file a `native:` entry names that a controller candidate's `path=`, an
  `exports.code:` entry or an `!include-*` embed also names is refused: a file
  ships in exactly one layer. `telo check` reports the same conflict as
  `NATIVE_PATH_CLAIMED`.
- An entry whose file no `sources:` entry stages and that is not on disk fails,
  naming the entry; at publish a file no source stages must also be tracked by
  git, and a staged one must be on disk and match its pin.
- An `entry: directory` ships everything beneath its path. It fails when the
  directory is missing, for any platform's entry, and when it holds no file. One no
  source stages is checked in: git must track every file of it, and each link in it
  must lead to a file of it.
- The published `telo.yaml` carries the `native:` block unchanged, beside the
  generated `layers:` index, which lists one `role: native` entry per selector.

A module adopting `native:` declares `requires: telo:` at the release that
carries the block, since an older analyzer rejects the key on the module doc —
see [Runtime Requirements](./declaring-runtime-requirements.md).

## Naming a native file in a manifest: `!native-path`

`!native-path <name>` is the absolute path of what the `native:` entry of that name
ships for the machine running the manifest, and `!native-path <name>/<path>` of a file
or directory inside an entry that is a directory:

```yaml
kind: Telo.Library
metadata: { name: Tools, version: 1.0.0 }
imports: { Shell: oci://ghcr.io/telorun/shell@<version> }
native:
  - { name: runtime, format: tree, os: linux, arch: amd64, entry: directory, path: ./native/linux-amd64 }
  - { name: runtime, format: tree, os: darwin, arch: arm64, entry: directory, path: ./native/darwin-arm64 }
---
kind: Telo.Sequence
metadata: { name: initialize }
steps:
  - name: run
    invoke: { kind: Shell.Command, host: { kind: Shell.LocalHost } }
    inputs: { args: [!native-path runtime/bin/initialize, --quiet] }
```

- **Where it goes.** The value is a `Telo.HostPath`. Write the tag in any field of a
  resource that takes a path or text, a list item included, and in the `variables:`,
  `secrets:` and field-by-field `needs:` an import hands its library. A need's
  `parameters:` are read before any native file is on disk, so the tag there is
  `NEED_PARAMETERS_INVALID`.
- **Which module.** The `native:` block of the module the tag is written in, also when
  that module is an imported library.
- **When.** The tag is resolved once, when the resource holding it is created, by the
  rules of `ctx.resolveNativeFile` below: only the layer this machine needs is fetched,
  and in a source checkout the entry is staged and held to its pin. No file is claimed by
  the tag — the `native:` entry already ships it.
- **What it may name.** The source is written text, never an expression. `.` and `..`
  are folded out, and a path climbing out of the entry is refused. A link inside the
  directory is followed only as far as the directory: one leading out of it is refused.

`telo check` reports a tag that names nothing, whatever machine it runs on:

| Code | When |
| --- | --- |
| `NATIVE_NAME_UNDECLARED` | the module's `native:` block declares no entry of that name; the message lists the names it does declare |
| `NATIVE_PATH_INVALID` | the source is empty, a URL, a pattern or an absolute path; a path climbs out of the entry, or follows the name of an entry that is one file; or the tag is written where nothing reads it |

A path inside a directory that is not there is known only once the directory is on disk,
so it fails when the resource is created, as `ERR_NATIVE_FILE_UNAVAILABLE` — as does an
entry with none for this machine.

## Reading a native file from a controller

Controller code asks for a file by its logical name and gets a `file://` URI:

```ts
import { fileURLToPath } from "node:url";

const uri = await ctx.resolveNativeFile("better-sqlite3");
const db = new Database(filename, { nativeBinding: fileURLToPath(uri) });
```

- **Which module.** The name resolves against the module that declares the
  controller the resource runs: the module declaring the resource's kind, or,
  for a kind that inherits its controller through a concrete `extends`, the
  ancestor declaring it. An application instantiating a library's kind gets the
  library's file, never one of the same name the application declares.
- **Which entry.** The first entry of that name, in declaration order, whose
  tuple matches the host. The Node kernel reports `abi` as
  `node-<process.versions.modules>`; under Bun `abi` is undetermined, so no
  entry stating an `abi` matches there.
- **From a published artifact** only that entry's `native` layer is fetched,
  verified against the layer index, and extracted.
- **From a source checkout** the file is read at the entry's path. When a
  `sources:` entry stages it, the file must match its pin: a missing or stale
  file is staged on first use — fetched from its source, written only once its
  bytes and execute bit match the pin — and an unpinned one fails, naming
  `telo release stage --pin`. Only the entry this host needs is fetched. When the
  module's `sources:` block does not read, no native file of the module is read,
  since the unreadable block may be the one staging it. A file no source names is
  checked in and read as it is; a checked-in symbolic link is read only when it
  leads to a file inside the module.
- **A directory entry** answers the URI of the directory, by the same rules. In a
  source checkout its digest is derived once per process, and a missing or stale
  directory is staged whole beside its path and renamed into place.

A prebuilt controller staged by `sources:` gets the same treatment before it is
opened: a `pkg:telo/local/napi` addon on the Node kernel and a
`pkg:telo/local/dylib` library on the Rust kernel. One whose archive cannot be
fetched falls through to the next candidate — a stale copy on disk is never
opened. One that carries no pin, or whose archive does not hold the pinned file,
is `ERR_STAGED_FILE_INVALID`; any other staging failure — a lock that could not
be taken, a write that failed — is `ERR_STAGING_FAILED`.

Every failure is `ERR_NATIVE_FILE_UNAVAILABLE`. When no entry matches, the
message names the host tuple and every tuple the module ships for that name:

```
Cannot resolve native file 'better-sqlite3' of module 'oci://ghcr.io/telorun/sqlite@<version>':
no entry matches this host (os=linux, arch=arm64, libc=musl, abi=node-141). The module ships
it for: node (linux/amd64/gnu/node-137); node (darwin/arm64/node-137). A host outside that set
needs a release of the module that ships a native layer for it.
```

`telo install --platform os/arch[/libc] --abi <family>-<version>` warms the
`native` layers matching that target alongside its code layers. Without
`--abi`, no layer stating an `abi` is warmed, and install reports each one it
skipped.

## Where the files come from: `sources:`

A prebuilt file is rarely checked in. A `sources:` block beside `native:` says
which pinned upstream archive each file is extracted from. A kernel reading a
source checkout fetches a file the first time it is needed, and
`telo release stage` fetches every one:

```yaml
sources:
  better-sqlite3:
    version: 12.8.0
    url: https://github.com/WiseLibs/better-sqlite3/releases/download/v{version}/better-sqlite3-v{version}-{upstream}.tar.gz
    archive: tar.gz
    notices: [./notices/better-sqlite3.LICENSE]
    entries:
      ./native/linux-amd64-gnu-node-137/better_sqlite3.node:
        upstream: node-v137-linux-x64
        member: build/Release/better_sqlite3.node
        sha256: 4c9e0d…
        executable: false
```

The block is a map keyed by source name (a lowercase canonical token). Every
level is closed.

| Key | Required | Meaning |
| --- | --- | --- |
| `version` | yes | the upstream version, substituted for `{version}` |
| `purl` | yes, unless `build` is set | the versionless package URL of the package the staged files are a release of (`pkg:npm/%40napi-rs/canvas`); its version is `version` |
| `cpe` | no | the package's CPE 2.3 name, for scanners that match by CPE |
| `vcs` | no | `{ url, revision }`: the git repository and the commit the staged files are built from |
| `contains` | no | the code linked or bundled into the staged files, a list of `{ purl, version, cpe?, vcs? }` |
| `url` | yes | an `https://` URL template — plain `http://` only for a loopback host; its only placeholders are `{version}` and `{upstream}` |
| `archive` | yes | the archive's format; `tar.gz` is the one format |
| `notices` | yes, non-empty | module-relative notice files covering what the source ships — checked in, or staged as entries |
| `entries` | yes | a map keyed by the module-relative path each entry produces |
| `build` | no | how the files are built from your own source, keyed by build system: `cargo` names the module-relative directory of the crate, and `inputs` is the digest of its build inputs, `sha256-<base64url>`, written by `telo release stage --pin` |

An entry is one of three shapes:

- **a file** — `upstream` (substituted for `{upstream}`) and `member` (the
  path inside the archive; an npm registry tarball nests everything under
  `package/`), plus `sha256` (64 lowercase hex characters of the file's bytes)
  and `executable`, both written by `telo release stage --pin`;
- **a directory** — the entry's path is a `native:` entry with `entry: directory`:
  `upstream` and `member`, the directory inside the archive, plus `sha256`, the
  [directory's one digest](#a-whole-directory), written by `--pin`;
- **a link** — `target` alone, the link target exactly as it is stored,
  resolved relative to the link's own directory.

**One package per source.** `purl` names the package advisories are filed against — the
parent package of a platform-split release (`pkg:npm/%40napi-rs/canvas`, never
`canvas-linux-x64-gnu`) — so a source stages the files of one package; one that took several
is split into one source per package. A file upstream pre-bundled (a UI build) is listed under
its own identity, as a lockfile would list it. A source built from a crate with `build` may
omit `purl`.

**`contains`** is your declaration of what a staged binary links or bundles, such as the
SQLite a SQLite binding embeds. Revisit it whenever `version` changes. Each entry names a
versionless `purl`, the `version` carried and, for scanners that match by CPE, a `cpe`:

```yaml
    purl: pkg:npm/better-sqlite3
    contains:
      - { purl: pkg:generic/sqlite, version: 3.51.3, cpe: "cpe:2.3:a:sqlite:sqlite:3.51.3:*:*:*:*:*:*:*" }
```

`purl` and `contains[].purl` are in the `package-url` Telo format (a Package URL carrying no
version and no `vcs_url` qualifier: an `@` marks a version, so a literal one inside a name is
written `%40`, and the repository and commit are declared beside it as `vcs:`, below), and
`cpe` / `contains[].cpe` in the `cpe` format (a CPE 2.3 formatted string of 13 colon-separated
fields). A value they refuse, and a fetched source with no `purl`, are schema violations at
`telo check`. These keys are authoring input: the published `telo.yaml` carries no `sources:`.

**`vcs`** names the repository and commit embedded code is built from, on the source itself or
on a `contains` entry, so advisories filed against commits of that repository reach it — the
way most C libraries are tracked, since no package registry versions them:

```yaml
    contains:
      - purl: pkg:generic/sqlite
        version: 3.51.3
        cpe: "cpe:2.3:a:sqlite:sqlite:3.51.3:*:*:*:*:*:*:*"
        vcs: { url: "git+https://github.com/sqlite/sqlite", revision: a5333afb9ad1aa473f8963b92caeaa955f47dc74 }
```

`url` is in the `vcs-url` format — `git+https://<host>[:<port>]/<path>`, the SPDX and purl
notation, with no user name, no revision, no query and no fragment — and `revision` in the
`vcs-revision` format: the full commit id, 40 or 64 lower-case hexadecimal digits. A tag, a
branch or an abbreviated id is refused, because each can later name another commit. Declare
one revision per component, the commit the staged files were built from (a build that
vendors a library as a git submodule names it as the submodule's pin), and refresh it
whenever `version` changes. Two revisions of one version are two components of the record.

`version` (and the version in `cpe`) is always a release: for code built from a commit between
releases, the newest release that commit contains — never the unreleased version the code
reports, such as `1.83.0` or `1.6.38.git` — so a scanner matching by version reports every
advisory that release is open to and assumes no fix the commit lacks, while `vcs` names the
exact commit.

The record writes it into the component's package URL as the `vcs_url` qualifier — the only
place that qualifier comes from, since a declared `purl` carrying one is refused — and
`telo audit` and the hub then ask OSV about that commit once OSV records the repository in
any advisory. Name the repository whose history holds the commit — its own upstream, or the
fork the build really used. A host like GitHub answers a fork's commit through every
repository of the fork network, so a fork's commit written under the upstream's URL would
be judged by advisories that do not describe it. `telo publish` (and `telo release stage`)
read the repository's history over HTTPS before writing the record: a commit no branch or
tag of `url` reaches refuses the publish with `SOURCE_REVISION_UNREACHABLE` at its
`vcs.revision`, and a host that gives no history with `SOURCE_REPOSITORY_UNREADABLE` —
point `url` at a mirror that serves it, or remove `vcs` to leave the component unchecked.
`telo check` reads no network and checks only the two formats.

Entries are keyed by path because the manifest already names every staged file.
One `version` and one `url` serve every entry, so an upstream bump edits
`version` and re-runs `--pin`.

### What `telo check` reports

| Code | When |
| --- | --- |
| `SOURCE_URL_PLACEHOLDER_UNKNOWN` | the `url` uses a placeholder other than `{version}` or `{upstream}` |
| `SOURCE_URL_INSECURE` | the `url` is not `https://`, and not plain `http://` to a loopback host (`localhost`, `127.0.0.0/8`, `[::1]`) |
| `SOURCE_ENTRY_UNCLAIMED` | an entry's path is not a `native:` entry's path, not the `path=` of a controller candidate carrying a platform qualifier, not selected by an `assets:` pattern, and not one of the source's own `notices` |
| `SOURCE_ENTRY_UNPINNED` | a file entry carries no `sha256` / `executable`, or a directory entry no `sha256` — a kernel refuses to read it and publish to ship it |
| `SOURCE_BUILD_UNPINNED` | a `build` records no `inputs` — `telo release check` and publish refuse it |
| `SOURCE_LINK_TARGET_UNRESOLVED` | a link's `target` does not resolve to another entry of the same source, resolves to a directory entry, or resolves to one that ships in a different layer (another tuple's `native:` or candidate path, an asset, or a notice in `common`) |
| `SOURCE_LINK_CYCLE` | a link resolves to itself, or a chain of links never reaches a file entry |
| `SOURCE_ENTRY_INVALID` | an entry mixes the two shapes, a `sha256` is not 64 lowercase hex, a file's `sha256` and `executable` are not written together, a directory's entry carries `executable` or `target`, a required value is empty, or the path is not a single module-relative file or directory |
| `SOURCE_ENTRY_DUPLICATE` | two entries — in one source or in two — produce the same path |
| `SOURCE_ENTRY_NESTED` | one entry's path runs through another entry's path as a directory |
| `SOURCE_INVALID` | a source name outside the token grammar, an empty `version` or `url`, a `url` that is not absolute, a notice path that is not a single module-relative file or lies inside a `native:` directory, a `build.cargo` outside the module, or a `build.inputs` that is not `sha256-<base64url>` |

An unknown key, a missing required field, an `archive` other than `tar.gz`, a
`build` naming no build system, empty `notices` or an entry with neither shape
is a schema violation. Only the entry module's own block is checked.
`SOURCE_ENTRY_UNCLAIMED`, `SOURCE_ENTRY_UNPINNED`, `SOURCE_BUILD_UNPINNED` and a
link whose target ships in another layer are rules about how the block meets the
rest of the module; every other rule makes the block unreadable, and a kernel
reads no native file of a module whose block does not read.

### Staging

```console
$ telo release stage                          # fetch and verify every module's sources
$ telo release stage --module modules/sqlite  # narrow to one module (repeatable)
$ telo release stage --pin                    # fetch every file and directory entry and write its pins first
```

Plain `stage` walks the workspace's modules — and the libraries nested inside each
module's directory, which ship in its artifact and declare their own `sources:` —
and, for each entry:

- fails when a file or directory entry is unpinned, naming the entry and `--pin`;
- skips the fetch when the file is already on disk and matches its pin, so an
  unreachable upstream is fatal only for a file not yet staged;
- otherwise fetches the archive (once per URL per module), extracts `member`, and
  fails when it is missing, when its bytes do not hash to `sha256`, or when its
  executable bit differs from `executable`;
- writes the file with mode `0755` when executable and `0644` otherwise,
  creating directories, then creates the link entries, each once the file it
  leads to is staged;
- brings a directory entry to its one `sha256` the same way, the directory built
  whole beside its path and renamed into place.

A fetch — by `stage` or by a kernel staging on first use — follows at most ten
redirects, each held to the rule `SOURCE_URL_INSECURE` applies to the `url`
before it is requested and to `TELO_EGRESS` as it connects, and is bounded: five
minutes, a 512 MiB response and 2 GiB decompressed. With `TELO_SOURCE_MIRROR` set every fetch
asks that mirror instead of the `url`, a redirect may not leave it, and the pins
decide as before (a `--pin` then pins what the mirror served). Every failure names the module and,
where one applies, the source, the entry path and the URL. Nothing is locked: a
file is fetched, checked against its pin, written under a temporary name and
renamed into place, so a reader sees the old file or the staged one and never a
partial write, and two processes staging one file at once write the same bytes.
Within one process an archive is fetched once, and one file is staged once. A
kernel prints one line naming the entry, the module and the URL when a fetch
starts.

`stage` stages every tuple, which is what publish reads; a kernel stages only
what its resolutions reach. A fresh clone therefore runs a manifest with no
staging step.

`--pin` fetches every file and directory entry, writes `sha256` and `executable` — a
directory's `sha256` alone, and each `build`'s `inputs` — into `telo.yaml` as a byte splice, in block and flow
mappings alike, keeping the file's line endings, and nothing else in the file
changes. The edited text is read back with the same reader `telo check` uses and
written only when it carries exactly the pins computed, replacing the file in
one step. If any entry cannot be fetched, or the edit would not read back, the
manifest is left untouched. A following plain `stage` verifies.

Staged files are build output: a module adopting `sources:` adds its staged
paths to its own `.gitignore`.

### Staging a platform-neutral asset

A file every platform shares — a browser bundle a controller serves, a font
directory a library reads — is staged the same way and claimed by an `assets:`
pattern instead of a `native:` entry. It ships in the lazily fetched `assets`
layer, and its notice can be staged from the same archive:

```yaml
assets:
  - ./assets/
sources:
  scalar:
    version: 1.44.6
    url: https://registry.npmjs.org/@scalar/{upstream}/-/{upstream}-{version}.tgz
    archive: tar.gz
    notices: [./notices/scalar.LICENSE]
    entries:
      ./assets/scalar/standalone.js:
        { upstream: fastify-api-reference, member: package/dist/js/standalone.js, sha256: 0625…, executable: false }
      ./notices/scalar.LICENSE:
        { upstream: fastify-api-reference, member: package/LICENSE, sha256: 380c…, executable: false }
```

A controller reaches its own module's asset with `ctx.resolveControllerFile`,
which resolves against the module declaring the kind — not the application
that declared the resource, which is what `ctx.resolveModuleFile` resolves
against:

```ts
const uri = await ctx.resolveControllerFile("./assets/scalar/standalone.js");
```

From a source checkout, both calls and `!include-*` bring every module file a
`sources:` entry stages at or beneath the reference — one an `assets:` pattern
selects, or a notice — to its pin, staging a missing or stale one first, and fail
with `ERR_MODULE_FILES_UNAVAILABLE` when one is unpinned or cannot be staged. A
directory reference covers the module files inside it; a native file or a
prebuilt controller beneath it is left to its own resolution, which stages it for
this host alone. No module file resolves while the module's `sources:` block
does not read. From a published artifact the `assets` layer is verified against
the layer index instead.

A module adopting this declares `requires: telo: ">=0.91.0"`: an older
analyzer reports the entry as `SOURCE_ENTRY_UNCLAIMED`.

### Prebuilds of your own crates

A module that ships binaries built from a Rust crate in its own repository stages
them like any other prebuild — from the release assets the build published — and
names the crate under `build`:

```yaml
sources:
  solver:
    version: 0.12.1
    url: https://github.com/acme/solver/releases/download/v{version}/{upstream}.tar.gz
    archive: tar.gz
    notices: [./notices/solver.NOTICE]
    build:
      cargo: ./rust
      inputs: sha256-Zitbq_WbjT8oRgJ7k0aZJEioihYBzGGZAOULeFUBwpg
    entries:
      ./native/linux-amd64-gnu/solver.node:
        upstream: linux-amd64-gnu
        member: solver.node
        sha256: 9c1e…
        executable: false
```

`telo release stage --pin` records `inputs`: a digest over the files git tracks in
the crate and in every path crate it reaches transitively — through a path
dependency (resolving `workspace = true` against the workspace root's
`[workspace.dependencies]`) or through a `[patch]` entry substituting a path crate
for a registry one — the `Cargo.lock` packages those crates reach through the
lock's dependency graph, every `.cargo/config`, `.cargo/config.toml`,
`rust-toolchain` and `rust-toolchain.toml` git tracks from the crate's directory
up to the repository root, and from the workspace root's `Cargo.toml` the
inherited `[workspace.dependencies]` entries, `[patch]`, `[replace]`, `[profile]`
and `[workspace]`'s `resolver`, `package` and `lints`. A lock entry or workspace
dependency no such crate reaches is not an input, and neither is a file git does
not track — build output, an ignored file or one nobody added — wherever it sits;
a crate git does not track at all is refused. `telo release check` recomputes the
digest from the manifests, without running cargo, and fails naming the module and
the source when it differs, so binaries are never published older than the code
that builds them. A change to a crate every controller depends on — the SDK, the
controller ABI — fails the check for every source built on it; a change outside
those inputs fails none.

Release commands digest a staged file from its pin, publish verifies the staged
bytes against it and never fetches, and the published `telo.yaml` carries no
`sources:` block — see [Releasing Modules](./releasing-modules.md#staged-files).
