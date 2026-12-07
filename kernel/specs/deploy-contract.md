---
description: "Normative: the versioned machine contract between releases of telo for deploying — the telo deploy build and telo deploy prepare commands, their documents, the tree a closure is, generations, and how one release obtains and runs another."
---

# Deploy contract

Normative. A deployment names the exact telo it is checked, built and prepared with, so the telo
asking and the telo asked are rarely the same build. They speak through two commands of a
versioned machine contract. The Node reference is the CLI's `src/deploy/` and
`src/commands/deploy.ts`. The archive is `@telorun/application-archive`'s, the release signature
`@telorun/release-signature`'s; each README is the specification of its half.

`cli/rust` implements neither command, obtains no release, and owes both — generation 2's fetch of
the packages a lockfile fixes included.

## 1. Generations

1. The contract's generation is an integer, today `1` and `2`. A change a reader of the documents
   below could not ignore is a new generation; anything else is an added member. Generation 2 is
   generation 1 with `build` taking a source tree (§2.1).
2. A release lists the generations it answers in its signed payload, `contracts: { deploy: [1, 2] }`.
   The asking telo uses the highest one both know. Deploying a source archive (the workspace as
   Studio sends it, `@telorun/application-archive`'s README) needs generation 2: a release without it
   is refused `telo_version_unsupported` before any preparation.
3. With none in common it refuses as `telo_version_unsupported`: telling to upgrade the asking telo
   when every generation offered is newer, naming the lowest supported version when they are older.
   A release with no `release.dsse.json` is refused the same way; there is no unsigned path.
4. A release answers each generation for at least 180 days after its successor.

## 2. The commands

1. Both commands are absent from help and completion and take none of the CLI's own options: their
   `--output` is a directory, not a format.
2. Standard output is exactly one JSON document, UTF-8; standard error is human progress.
3. The exit status is `0` when the document says `ok: true`, `1` when it says `ok: false`, and `2`,
   with no document, for a generation the release does not answer or an invocation outside the
   contract.
4. Documents are open: a reader ignores members it does not know.

### 2.1 `telo deploy build <manifest> --contract <1 | 2> [--root <dir>] --output <dir>`

`<manifest>` is absolute — a manifest, or a directory holding `telo.yaml` — and `<dir>` an absolute
path of an empty directory, created when absent. `--root` is the absolute root of the tree the
command is given and is required exactly under generation 2; `<manifest>` lies inside it. A missing
`--root` under 2, one under 1, and a manifest outside it are invocations outside the contract (exit `2`). The command checks the application and writes its
archive. The document:

| Member | Meaning |
|---|---|
| `contract`, `telo` | the generation, and the release answering |
| `ok` | false when any error diagnostic or refusal exists; `archive` is then null |
| `diagnostics` | as `telo check -o json` reports them, warnings included; `file` is a `/`-separated path relative to `--root` (generation 2), or to the workspace root, else the manifest's directory (generation 1), never absolute and never holding `..` — a place outside the tree is reported at the manifest — with `line` and `column` 1-based |
| `refusals` | `{ code, message, details? }`, `code` one of §3 |
| `archive` | `{ file, digest, bytes, unpackedBytes, files }` — `file` absolute, in `<dir>`; `files` counts the archive's entries, its index included |
| `application` | `{ name, version?, description? }`, null when the manifest is no application that loads |
| `inputs` | `{ variables, secrets, ports }`, each entry as `telo module manifest --json` reports an application's; null unless checked clean. A port entry is `{ name, description, required, requiredWhen?, env, default?, arg, protocol, transport, exposure }`: `protocol` the application protocol (`http`, `mqtt`, …), `transport` `tcp` \| `udp`, `exposure` `network` \| `local` — a `local` port is never exposed beyond the machine |
| `needs` | the `telo needs report` document; null unless checked clean |
| `sources` | the absolute path of every file read to make the archive, each one there: the inputs of each build included, with the `package.json` and the `tsconfig.json` (its `extends` chain too) that govern those that are the author's and no installed package's; a file reached through a link as the link and what it leads to; a package fetched by its lockfile entry (generation 2) as that lockfile, never as where it was laid out |

Under generation 2 `<manifest>` may lie in a source tree: a workspace as a source archive unpacks
(`src/…`), with no `node_modules`. A package a build imports is read where it is installed, else
fetched by the nearest committed lockfile at or above the importing file, up to the workspace's
`telo-workspace.yaml` and never above `--root`:

1. The lockfiles read are `package-lock.json` and `npm-shrinkwrap.json` of `lockfileVersion` 2 or 3,
   and `pnpm-lock.yaml` of `lockfileVersion` 9. A package resolves as the installer would place it:
   by the install paths of an npm lockfile, by the importers and snapshots of a pnpm one, a workspace
   link to its directory in the tree.
2. A package is fetched from its entry's `resolved` URL (a pnpm entry without `resolution.tarball`:
   `https://registry.npmjs.org/<name>/-/<unscoped name>-<version>.tgz`), through `TELO_SOURCE_MIRROR`
   when it is set — then the URL itself is never asked (`registry-mirrors.md` §4) — and held to the
   entry's `integrity` (Subresource Integrity, the strongest algorithm listed deciding).
3. Fetching is extraction of the tarball, its leading directory stripped and its links left out, as
   npm installs it. No lifecycle script runs and nothing the package holds is executed.
4. An import no installed package and no lockfile entry supplies, a lockfile that cannot be read
   (`yarn.lock`, `bun.lock`, `bun.lockb`, `deno.lock`, another `lockfileVersion`), two readable
   lockfiles fixing one directory, an entry with no `http(s)` URL or no integrity, a fetch that fails
   and bytes off their integrity are each an error diagnostic at the manifest of the module whose
   build imports it, naming the file.

Generation 1 fetches nothing: an absent package fails the build.

The asking telo alone uses git, credentials and the network to the host deployed to. It starts the
release with an environment without `TELO_DEPLOY_*`, `TELO_HOST_*` and `TELO_NEED_*`.

### 2.2 `telo deploy prepare --contract 1 --entry <path | oci://…#pin> --platform <os/arch[/libc]> --abi <family-n> --output <dir>`

Turns an unpacked archive, or a published application, into a closure (§5) at `<dir>`, for a
platform that need not be the one it runs on.

1. `<path>` lies in `<dir>/app`, absolute or relative to `<dir>`; an `oci://` reference carries a pin.
   A diagnostic's `file` is relative to `<dir>/app`; one reported outside it (a cached module, a
   pinned reference) names no `file`, `line` or `column`.
   `<dir>` is absolute and holds nothing beside `app` and an empty `cache`.
2. `libc` is `gnu` or `musl`; `glibc` reads as `gnu`, which is how the closure records it.
3. It reads `TELO_CACHE_DIR`, which when set is `<dir>/cache`, `TELO_OCI_MIRRORS` and
   `TELO_SOURCE_MIRROR` (`registry-mirrors.md`), and no other setting. Generation 2 prepares as 1 does.
4. It runs no module code: modules are fetched and verified, their expressions compiled, and no
   controller is imported.
5. The document is `{ contract, telo, ok, diagnostics, refusals }`, and the closure is complete
   exactly when `ok` is true.

## 3. What is refused

Both commands run the full `telo check` of the application and of every application it runs,
imported libraries' own verdicts included, and refuse on any error. A failure of the work itself —
a file that is not there, a build that fails, a module that cannot be fetched — is an error
diagnostic at the manifest it concerns. Three conditions a correct application may have are
refusals:

| Code | Meaning |
|---|---|
| `ERR_DEPLOY_SOURCE_TOO_LARGE` | the archive exceeds its bounds (100 MiB compressed, 512 MiB, 20 000 entries) |
| `ERR_DEPLOY_IMPORT_UNPINNED` | a local module names a remote import, or a remote application it runs, with no integrity pin |
| `ERR_DEPLOY_CONTROLLER_NOT_PORTABLE` | a kind something declares a resource of has no controller that is a file: a package manager or a crate build would have to deliver it |

## 4. What an archive holds

1. The manifests of the application, of each application it runs and of every module these reach by
   relative imports; every file those manifests name; their built controllers, library entries and
   browser entries, for every platform; and a module root's `LICENSE`.
2. Never: the TypeScript a module's code is built from, what lies in `node_modules`, `.git` or
   `.telo`, a file named `.env*`, or `telo-workspace.yaml`. A pattern or a directory simply does not
   reach them; a file claimed by its own name that is one of the last three kinds is refused.
3. A file an entry of `sources:` fetches by its pin is left to whoever prepares the archive. An
   unpinned one is carried.
4. A link is stored as what it leads to, at the link's path. One leading out of its module, nowhere,
   or back to a directory holding it is refused.
5. The executable bit is the owner's; where files have none, the mode git records.
6. One source gives one digest: a build's text names nothing of where it was built, so the checkout's
   path, the working directory, file times and other mode bits do not enter it. A dependency's file
   is named `<package>@<version>/<path inside the package>`, the version its own `package.json`
   states, so a hoisted install, a nested one, a virtual store and packages fetched by their lockfile
   entries give one digest.

## 5. A closure

A closure is a warmed tree, always read at the absolute path it was prepared at:

- `app/…` — the archive's, with the files its `sources:` fetch for the platform; absent for `oci://`
- `cache/` — a cache root (`manifests`, `layers`, `analysis`, `validators`, `yaml-parses`, `cel`)
- `closure.json` — `{ format: 1, telo, kernel, platform: { os, arch, libc, abi }, entry, application,
  inputs, needs, warnings }` (`inputs.ports` as in §2.1); `libc` is null where the platform states none, `entry` is a path in the
  tree or the `oci://` reference, `warnings` the diagnostics that refused nothing

`telo run --no-input <entry>` with `TELO_CACHE_DIR` naming the tree's `cache`, by the release and on
the platform it names, starts from it mounted read-only with no network: nothing is fetched, nothing
is written into the tree and no warning says otherwise. A cache root that cannot be written is
announced once, at `INFO`, and read as it is.

## 6. Obtaining a release

1. A release runs as its own signed executable, `telo-<version>-<target>.tar.gz` (`.zip` on Windows).
2. It is looked for in the cache; at the control plane, when it has a mirror, as the OCI artifact
   `ghcr.io/telorun/releases/telo:<version>` read through `/v2` with `ns=ghcr.io`; and in the GitHub
   release `v<version>`. The artifact's first two layers are the two envelopes; a listed file is the
   layer its signed SHA-256 names.
3. The asking telo verifies what it found by its own roots before a byte of it is run or kept.
   Anything that does not verify is `release_signature_invalid`, and no further place is asked. The
   keys set it verifies under is the one of the highest version among the envelope attached to the
   release, the one accepted last and the one this telo embeds, so a release signed by a key closed
   since still verifies where that key lists it. The accepted envelope is kept per user, as
   `release-keys.dsse.json` beside `credentials.json`, and only its version grows: an attached one a
   root vouches for and that is higher replaces it at once, even when the release carrying it is
   then refused. An accepted one above the embedded version that this telo cannot verify refuses
   every release, saying this telo is too old for the keys it once accepted.
4. The cache is `<carriers>/<version>/`: the program, the two envelopes, and a record of the archive
   it came out of and of every file's SHA-256, all rechecked before each use. A program kept without
   its signature is fetched again.
5. A place that does not have the release, or cannot be reached, passes to the next. With none left
   the refusal is `telo_release_unavailable`, naming each place and why.
6. Only an exact version is a release; a build made while a version is pending (`+unreleased`) is
   none, so its own number is fetched like any other. A telo asked for the release it is runs itself
   again as a child process, through the same command. A telo asked for its own `X+unreleased` identity runs itself again the same way; another build's `X+unreleased` is refused `telo_version_unsupported`, since only that build can deploy on it.
