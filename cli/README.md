# Telo CLI

The Telo CLI is the command-line interface for the Telo kernel. It loads and runs YAML manifests on your local machine, watches them for changes during development, statically validates them with `telo check`, pre-installs controllers with `telo install`, refreshes `imports:` pins with `telo upgrade`, rewrites legacy spellings with `telo migrate`, formats manifests with `telo format`, lists what an application reads from the environment with `telo needs report`, writes its `.env` / `.env.local` with `telo env template`, ships an application as a single executable with `telo package`, and lists the built-in vocabulary with `telo builtins`, signs in to Telo Cloud, a runner or a control plane with `telo auth login`, and to hubs with `telo hub login`, deploys applications to a control plane with `telo deploy`, selects the files a change reaches with `telo changed`, plans version bumps for modules, packages, crates, images and charts with `telo release`, publishes module artifacts to an OCI registry with `telo publish`, and announces them to a hub with `telo module register`.

For installation and a first run, see the [getting started guide](../docs/guides/getting-started.md).

## Global options

These apply to every command.

- `-o, --output text|json` — Encoding of the CLI's **own** output. Default `text`. Under `json`, **stdout carries one machine-readable document and nothing else**, while prose, progress and warnings keep going to **stderr** in both formats — so a script parses stdout and a human still sees why something failed. `telo run` is exempt: the application writes to the same two descriptors and neither is the CLI's to claim, so its machine surface is `--debug` instead. Under `json`, stdout is never coloured; stderr keeps its colour. An unrecognised format is an error, not a fallback to text.
- `--verbose` — Verbose CLI logging on stderr.
- `--help, -h` — The usual.
- `--version` — The telo this is: `X` for a release, `X+unreleased` for a build made from a working copy while `X` is pending — the version `telo builtins` and a run's `Kernel.Starting` event report too.

**Machine output shapes.** Commands that report a *result* (`check`, `install`, `upgrade`, `migrate`, `publish`, `release`) emit an envelope `{ ok, … }` under `-o json` and nothing on stdout under `text`. Commands that produce a *document* (`cel`, `search`, `module versions|manifest|digest|resources|kinds`) write that document under either format — their older per-command `--json` flags predate `-o` and keep working — and never mix an error envelope into it: a failure there is prose on stderr plus a non-zero exit.

**The cache root.** Every command that reads or writes the cache resolves its location the same way, in this order:

1. `TELO_CACHE_DIR`, if set — it names the cache root itself (the directory holding `manifests/`, `npm/`, …).
2. For a remote entry (`oci://`, `http(s)://`), the per-user `remote` cache — `$XDG_CACHE_HOME/telo/remote`, else `~/.cache/telo/remote` (`~/Library/Caches/telo/remote` on macOS, `%LOCALAPPDATA%\telo\remote` on Windows), shared by every remote entry.
3. `.telo/cache/` beside the nearest `telo-workspace.yaml` above the manifest — so one repository has one cache, whatever the manifest's depth.
4. `.telo/cache/` beside the manifest, when no marker exists above it.

A monorepo therefore keeps its cache at the workspace root, which matters when you `COPY` a single app into an image — see [Docker image](../docs/deploy/docker.md#where-the-cache-lands).

**Environment variables the CLI reads** are listed in [Running in production](../docs/deploy/production.md#runtime-configuration).

## Exit status

- `0` — the command did its work.
- `1` — the work failed: a manifest that does not load or that `telo check` refuses, an application argument the manifest does not declare, a name `telo builtins` does not know.
- `2` — the invocation was refused before any work began, with the reason on stderr and nothing on stdout: an unknown flag, a missing argument or subcommand, a value outside an option's choices (`-o yaml`), `TELO_APP_CLI` set to anything but `1` or empty, a packaged application started with `TELO_APP_INFO`, `telo hub login` with no terminal, a malformed `TELO_HUB_API_KEY` (`telo hub status -o json` still writes its document), a `telo module register` that names nothing it can register.
- `75` — a temporary failure: the command failed only because a remote it needed could not be reached or answered `429` / `5xx`, so trying again later may work (`telo module manifest|versions|digest|sbom`, `telo hub login|status`, `telo module register` when every failure is a rate limit, an unanswering hub or registry, or a `--wait` that ran out, and `telo check`, `telo describe`, `telo needs report` and `telo env` when the only failures are remote imports that could not be read for that reason). The reason is still on stderr; the same failure with any other error beside it, or a `404`, a malformed reference or an integrity mismatch, exits `1`. `telo module versions --digests` prints the digests it read and exits `75` when some could not be read for that reason.

`telo run` and a packaged application exit with the application's own status; `2` there still means the CLI refused its own options before the manifest path. A closed stdout or stderr never changes that status: the application runs on, and what it writes there is lost. Any other command whose reader goes away (`telo describe … | head`) ends there. A first word that names no command is a manifest path, so `telo frobnicate` is a run of `./frobnicate`, and fails with `1`.

## Commands

### `telo run <path>` (default)

Load and run a Telo manifest. `run` is the default command, so `telo ./manifest.yaml` and `telo run ./manifest.yaml` are the same thing.

**Arguments:**

- `path` - Path to a YAML manifest file, a directory containing `telo.yaml`, an HTTP(S) URL, or a published application's OCI ref. A pinned ref — `oci://<host>/<repo>@<version>#sha256-<pin>` — is verified against its pin before anything runs, and a mismatch names the ref, the expected pin and the actual one; an unpinned ref runs unverified. See [Distributing an application](../docs/guides/distributing-an-application.md).

**Options:**

- `--watch, -w` - Watch the manifest files for changes and reload only what changed: the running application is reconciled with the files (`[watch] reloaded <Kind>/<name>, …`, or `[watch] nothing to reload`), so a server keeps its socket and connections across an edit to a handler. An edit the application refuses prints its diagnostics and `[watch] keeping the running application; waiting for changes`. A new kernel is built (`[watch] restarting: <reason>`) when the application document changed, when a reconcile failed after it had begun, and when nothing is running to keep: an application that finishes is torn down and its exit code reported (with `--debug` / `--inspect`, as `Kernel.Stopped` with its `exitCode`), and the next change runs it again. Under `--debug` / `--inspect` each accepted reconcile is one `Kernel.Reconciled` event.
- `--debug` - Write every kernel event, in order, to `.telo.debug.jsonl` next to the manifest. No network, no UI — the file is the machine-readable record of a run. `telo run` is exempt from `-o json` (the app owns stdout/stderr), so this is the machine surface for a run.
- `--inspect[=[host:]port]` - Start the live inspection endpoint (default `127.0.0.1:9230`), serve the inspection UI and open it in a browser. Holds the app open even when it would otherwise exit. The endpoint streams event payloads — inputs and outputs of every call — so binding a non-loopback host is warned about; mark credentials with [`x-telo-sensitive`](../docs/extend/sensitive-contract-fields.md) so they ride the wire as `[redacted]`.
- `--no-open` - With `--inspect`, do not open the browser.
- `--no-input` - Never ask for an input nothing supplies. Without it, a run whose stdin and stderr are both a terminal asks for each missing `variables:` / `secrets:` / `ports:` value and required need field (a secret without echo), then offers to save the answers to `.env` / `.env.local`; with it, or with no terminal, the load is refused naming them. Every runner passes it. See [Being asked for what is missing](../docs/guides/configuration.md#being-asked-for-what-is-missing).
- `--share[=<name>]` - Share every `tcp` port of the root Application, except one of protocol `telo.run/provisioner+http`, publicly through a control plane, and answer its `Telo.PublicUrl` needs from the share. `<name>` names the share; without it each real manifest path gets a UUID name of its own, kept in `share-names.json` in telo's per-user state directory. Needs an account sign-in to the control plane (`telo auth login <address>`); at a terminal without `--no-input`, a run with none asks `Sign in to <address> now? [Y/n]` first and runs that control plane's browser sign-in. Refused before boot with `ERR_SHARE_SIGN_IN_REQUIRED`, `ERR_SHARE_CONTROL_PLANE_AMBIGUOUS`, `ERR_SHARE_CONTROL_PLANE_UNSUPPORTED`, `ERR_SHARE_CONTROL_PLANE_UNRECOGNIZED`, `ERR_SHARE_APP_UNSUPPORTED`, `ERR_SHARE_HOST_VALUE_CONFLICT` or the failure `telo auth login <address>` would report; ends with `ERR_SHARE_LOST` (exit 1) when the share is deleted or taken over. See [Sharing a local run](../docs/guides/sharing-a-local-run.md).
- `--share-control-plane <address>` - The control plane a share goes to, as a deploy address: else `TELO_SHARE_CONTROL_PLANE`, else the only control plane this machine holds an account sign-in to (an OAuth sign-in kept by `telo auth login <address>`; deploy tokens and `TELO_DEPLOY_TOKEN` do not count; one on this computer — `localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]` — is skipped), else `https://cp.telo.run`. More than one such control plane and none named is `ERR_SHARE_CONTROL_PLANE_AMBIGUOUS` (exit 1). Legal only beside `--share`. `--share-runner` and `TELO_RUNNER_URL` were removed: each is refused with exit 2, naming this flag.
- `--no-cache-write` - Validate in-memory and read the existing cache, but never persist new entries (imported manifests, compiled validators, analysis stamp). For ephemeral, read-only runs (e.g. a prebuilt container whose deps are baked at `TELO_CACHE_DIR`); the cache is still used, only writes are suppressed.
- `--` - Ends `telo`'s own options. Every token after the manifest path is the application's own whether or not `--` appears: it is read against the `arg:` bindings of the root Application's `variables:` / `ports:` entries, and a token it does not declare is refused before boot. `telo run <path> --help` prints the application's usage. No controller reads the command line (spec: `kernel/specs/application-arguments.md`).

See [Global options](#global-options) for `--verbose`, `-o` and the cache root.


---

### `telo check <paths..>`

Statically validates one or more manifests without running them. Uses the Telo analyzer to check schema correctness, `x-telo-ref` references, CEL expression types, and resource scope visibility. Exits with code 1 if any errors are found.

```bash
telo check ./manifest.yaml
telo check ./modules/my-module/telo.yaml
telo check https://example.com/manifest.yaml
```

Accepts local paths, directories containing a `telo.yaml`, packaged executables (`telo package`), or HTTP(S) URLs.

Imports resolve through the same `.telo/cache/manifests/` cache `telo run` reads, and `check` writes through to it after a successful load (disable with `--no-cache-write`). Freshness depends on how the import addresses its target:

- **Pinned** (`…@1.2.3#sha256-…`, or an `@sha256:` reference) — verified against the hash on read, so a repeat check of a fully pinned manifest needs no network at all.
- **Mutable OCI tag** — revalidated with one `HEAD` per reference against the digest its index entry in `.telo/cache/manifests/index/` names. If the tag has moved, the check reads the copy under the new digest — from the cache when it holds one, else from the registry — and leaves the old copy in place; the cache write after the check records the new copy and then repoints the tag's index entry. A cache that cannot be written is only read, and the check still judges what the tag names now.
- **HTTP(S) URL** — never read from the cache by `check`, since a URL carries no version and an unpinned import would be served whatever was cached last. Always re-fetched (one request, the same cost revalidating would have).

One loader serves every path in a single invocation, so `telo check a b c` resolves a module shared between them once.

**Example output:**

```
manifest.yaml:14:5  error    No Telo.Definition found for kind "Http.Srver".  UNDEFINED_KIND
manifest.yaml:22:7  warning  variables.port is declared but never referenced in any CEL expression.  UNUSED_DECLARATION
manifest.yaml:31:3  error    Sql.Table/orders at 'indexes[0]': names a column this table does not declare.  SQL_INDEX_UNKNOWN_COLUMN  RESOURCE_RULE_VIOLATED

2 errors, 1 warning
```

Where a kind's own rule refused the resource, the rule's name stands before the code, and is `rule` beside `code` under `-o json`.

Every code is listed in the [diagnostics reference](../docs/reference/diagnostics.md),
along with what triggers it and how to fix it.

On success:

```
✓  No issues found
```


---

### `telo describe <manifest>`

Prints what an application or library does, read from its manifest with nothing booted: its inputs — every `variables:` / `secrets:` / `ports:` / `needs:` entry with its environment variable and command-line argument, and the resource fields whose expressions read it — what it starts at boot, and the tree of what each started resource reaches. Every entry point (a route, a schedule, a consumer) is labelled by what selects it (`routes path=/orders method=POST`), with what its handler can throw and, per code, which `catches:` entry renders it on each rung of the ladder — the route's own list, its router's, each server mounting it — or that nothing does. Resources declared and reached by nothing are listed last.

```bash
telo describe ./orders
telo describe -o json ./orders
```

Every value is shown as written: an expression with its tag (`!cel "variables.sweepEvery"`) and its type where the analyzer has one, a reference as `!ref <name>`, a literal mapping as `{k: v}`, and a string inside a list or a mapping quoted, so a literal string never reads as an expression or a mapping; nothing is evaluated. Under `-o json` an expression or reference is `{ "tag", "source", "type"? }` and a literal mapping `{ "map": { … } }`, so a literal never reads as an expression. A secret appears by name and binding, never by value or default. A resource is shown by its kind, what it throws and its deprecation — never its configuration — and a resource reached a second time is named rather than expanded again.

Under `-o json` it writes the outline document (`outlineVersion: 3`; a later version only adds to it — version 3 names each resource's `role`, version 2 lists a declaration written inline as a resource of its own, named by its row's `declaration` and `declares`, where version 1 had `inline` and `reference` rows): `module`, `inputs`, `boot`, `roots`, `entryPoints`, `resources` and `unreached`, every item identified by the id the editor's module graph gives the same manifest path. It reads a manifest as `telo check` reads one — a file, a directory holding `telo.yaml`, a packaged executable, or an HTTP(S) URL — a library included. A packaged executable describes byte for byte as its own manifest does. A manifest `telo check` refuses has no outline: its errors are printed on stderr, nothing on stdout, and the command exits 1.


---

### `telo install <paths..>`

Pre-downloads every controller declared by a manifest and its transitive imports into the on-disk cache, and persists every imported manifest's YAML alongside it. At runtime the kernel finds each controller already installed AND resolves every import from disk — boot does zero network I/O.

Installs run in parallel; failures are reported per controller and the command exits non-zero if any failed. **For a platform you NAME, a module layer that did not materialize is also a failure** — a fetch that could not complete, or a layer constraining an axis the target leaves undetermined (pass `--abi <family>-<version>` beside `--platform os/arch[/libc]`). The tree such an install produces is the only cache its consumer has — a baked image, a packaged application — so a skipped layer would otherwise surface as a boot failure on another machine. Without `--platform` the target is this machine, whose ABI is used automatically, and a gap is a warning: `telo run` here still fetches what it needs. Subsequent runs are idempotent — already-cached packages are skipped, and manifest cache files are overwritten with freshly fetched bytes.

It also warms every **child application** the manifest runs (a resource whose kind takes an application source, such as `App.Instance`: a local path or an `oci://` ref, transitively) into the same cache, since a child boots inside its parent's kernel, and stages the files a local module's `sources:` block declares — verified against their pins, which a run would otherwise download on first use. A child that cannot be loaded, or a staged file that does not match its pin, fails the install.

A path can also be a published application: `oci://<host>/<repository>@<version or digest>[#<pin>]`. It is warmed into the per-user remote cache (or `TELO_CACHE_DIR`), after which `telo run` of the same ref reads no registry: a digest or a pin never changes, and an entry named by version is read from the cache first. A wrong `#pin` is refused.

```bash
telo install ./apps/my-app/telo.yaml
telo install ./apps/a/telo.yaml ./apps/b/telo.yaml
telo install oci://registry.example.com/acme/shop@1.4.0#sha256-…
```

**Environment:**

- `TELO_PKG_MANAGER` — Override the package manager invoked for controller installs. Defaults to `npm`. Set to `pnpm` (or any compatible CLI) when the runtime environment ships a different manager.

The cache lives under the **cache root** — `.telo/cache/` beside the manifest, or beside `telo-workspace.yaml` when one sits above it (see [Global options](#global-options)):

- `.telo/cache/npm/` — controller node_modules tree (one install root per runner), for the modules that still deliver their controller from npm.
- `.telo/cache/controller-src/` — bundles built from a **local** module's controller sources. Only ever written for a module that is a working copy on disk: a published module ships a prebuilt bundle in its artifact and never reaches this path. A build is reused while every input it read is as it was, so an edit anywhere in the source graph builds again; each entry is named by a digest of the bundle it holds.
- `.telo/cache/manifests/oci/<host>/<repo…>/sha256-<hex>/telo.yaml` — manifests imported from an OCI registry, under the digest of the OCI manifest they were read from (`:` cannot be written on Windows), and a library shipped inside an artifact at its path in the manifest layer below it (`…/sha256-<hex>/chat/telo.yaml`, `…/sha256-<hex>/ordering.yaml`). An import by tag reaches its copy through the tag's index entry. A tag spelled `sha256-<64 hex>` is refused.
- `.telo/cache/manifests/oci/<host>/<repo…>/<tag>/` — a published module's home, named by the ref as written: its layer trees (`.trees/`).
- `.telo/cache/manifests/url/<host>/<path…>/sha256-<hex>/telo.yaml` — manifests imported via raw HTTP URLs, under the SHA-256 of their bytes, with their `include:` partials beside them. A pinned import reaches its copy through its pin, an unpinned one through its URL's index entry. The files such a module claims (`!include-text`, `!module-path`) are fetched on first use into its home, `url/<host>/<path…>/.files/sha256-<hex>/<path>`, and reused by every later load of the same manifest.
- `<host>`, each component of `<repo…>` and `<path…>`, `<tag>` and a URL's file name are written as the ref spells them with every byte outside `a-z 0-9 - . _` as `%XX` (`localhost:5000` is `localhost%3A5000`, `V1.0` is `%561.0`), so every operating system can hold the same cache (`kernel/specs/runtime-seam.md` §9).
- `.telo/cache/layers/sha256-<hex>/` — layers that describe an artifact rather than ship module files (today the `sbom` layer, the module's bill of materials), keyed by the layer's blob digest. `telo install` and `telo package` store every imported module's here; a module directory never holds one.
- `.telo/cache/manifests/index/<name hash>.json` — one per moving name, `{"name":…,"digest":"sha256:<hex>"}`, naming the copy the name was last read at: an OCI tag (`oci://<host>/<repo>@<tag>`, the OCI manifest digest), a manifest's URL (the digest of its bytes), a module file (`sha256:<manifest hex> <file URL>`). `telo check` revalidates a tag against its entry with one `HEAD` per reference, and a run reads it to identify the libraries shipped inside a cached artifact; a pinned import needs no entry for `check`, since its bytes are verified against the ref's own hash.

Every manifest entry is keyed `<transport>/<host>/<path…>/<version>/<file>`, the same grammar the
discovery hub uses for its cached manifests.

The whole `.telo/cache/` tree is portable: `COPY` the directory that holds it into your image and both caches travel with it. Without a workspace marker that is the manifest's own directory; with one it is the marker's — copy that, or pin the location with `TELO_CACHE_DIR` in both build and production stages.

**Example output:**

```
Installing 20 controllers for apps/my-app/telo.yaml
  ✓  pkg:telo/local/js?path=./nodejs/server.mjs
  ✓  pkg:telo/local/js?path=./nodejs/request.mjs
  ...

✓  20 installed in 3.2s
```

A bundled controller (`pkg:telo/local/js`) ships inside its module's own artifact, so
"installing" it is materializing that artifact's controller layer — nothing is fetched
from npm. A `pkg:npm` candidate still resolves through the npm cache above.

**Typical Dockerfile usage:**

```dockerfile
FROM telorun/node:latest-slim as build
WORKDIR /workspace
COPY --chown=node:node apps/my-app/ apps/my-app/
COPY --chown=node:node modules/ modules/
RUN telo install apps/my-app/telo.yaml

FROM telorun/node:latest-slim as production
WORKDIR /workspace
COPY --from=build --chown=node:node /workspace /workspace
CMD ["telo", "apps/my-app/telo.yaml"]
```

Available image variants:

- `telorun/node:<version>` — debian base, no rust toolchain.
- `telorun/node:<version>-slim` — debian-slim base, no rust toolchain (smallest footprint; recommended for production).
- `telorun/node:<version>-rust-<rust-version>` — slim + rust toolchain (controllers that compile native deps at install time).
- `telorun/node:<version>-rust-<rust-version>-slim` — the same image, under its historical name.

Every variant runs as the unprivileged `node` user (uid 1000) in `/workspace`, which it owns; copy files in with `--chown=node:node`.

`telo` runs Node with `--max-semi-space-size=4` (about 120–145 MB less resident memory), except the npm command on Windows, which keeps Node's default; set `NODE_OPTIONS=--max-semi-space-size=<MiB>` to choose another size (not possible in a single-file executable, which bakes it in). See [Memory](../docs/deploy/production.md#memory).

Pin to an exact CLI version for reproducible builds; `latest`, `<major>`, and `<major>.<minor>` are rolling tags.

The build stage materializes `.telo/cache/npm/` and `.telo/cache/manifests/` under the cache root; the production stage is a single `COPY` and does no network I/O at boot.


---

### `telo upgrade <paths..>`

Scans one or more manifests for remote `imports:` entries — an OCI ref (`oci://host/repo@tag`) — asks each ref's transport for the latest published version, and rewrites the source in place when a newer version is available. Both the scalar shorthand (`Alias: <src>`) and the object form (`Alias: { source: <src>, … }`) are handled. Version enumeration, ref reconstruction, and integrity hashing are all delegated to the transport that owns the ref's scheme, so every backend Telo can resolve is also upgradeable — the command never special-cases a scheme. The rewrite operates at the byte level: only the version characters of changed source values are spliced into the original file. Comments, indentation, folded block scalars (`>-` / `|`), quote style on the source value, and every other byte outside the rewritten ranges are preserved exactly. The on-disk YAML is mutated only when at least one import in the file changes.

Accepts the same path shapes as `check` / `install`: a manifest file, a directory containing a `telo.yaml`, or several of those mixed. By default only the imports declared in the files you pass are inspected; pass `--recursive` / `-r` to also follow relative (local) imports into their sibling manifests and upgrade those too.

```bash
telo upgrade ./apps/my-app/telo.yaml
telo upgrade ./apps/my-app                       # directory → ./apps/my-app/telo.yaml
telo upgrade ./apps/a ./apps/b --dry-run
telo upgrade ./apps/my-app --recursive           # follow ./relative imports too
telo upgrade ./manifest.yaml --include-prerelease
telo upgrade ./examples/todo-app --pin-local     # deprecated: telo release imports --as=published
```

**Options:**

- `--include-prerelease` — Consider versions with a SemVer prerelease segment (e.g. `1.0.0-beta.1`) when picking the latest. Off by default — prereleases are ignored unless the flag is set.
- `--dry-run` — Show the proposed rewrites without touching any files.
- `--recursive`, `-r` — Follow relative (local) imports and upgrade their manifests too. Cycle-safe, and each file is upgraded at most once even when reached from several manifests. Remote refs (OCI / HTTP) are always upgraded in place; recursion only descends into on-disk siblings.
- `--pin-local` — **Deprecated**, kept for one release: runs [`telo release imports --as=published`](#telo-release-imports-paths) on the manifests named on the command line (never on one reached through `--recursive`) before upgrading them, and prints that replacement on stderr. Its rewrites are reported in `upgrade`'s own output; an import left relative is not a failure here. An import it decides is not bumped by `upgrade`.
- `--registry <oci://host/org>` — With `--pin-local`: the publish destination base for modules whose workspace entry declares none, as for `telo release`.

**Behavior per import:**

| Pinned version state | Action | Log marker |
| --- | --- | --- |
| Equal to the latest published | leave unchanged | `=  already at <ver>` |
| Lower than the latest, and itself published | rewrite to latest | `↑  <old> → <new>` |
| Not present in the origin's version list | rewrite to latest (repair) — flagged with `(pinned version not published)`. Direction can be downward if the broken pin is higher than anything published. | `↑` or `↓` |
| Module not found (404) / no eligible versions after filtering | leave unchanged, report | `!  no published versions` |
| Remote ref with no comparable version — a bare `https://` URL, an OCI digest pin (`@sha256:…`), or a moving tag like `latest` | leave unchanged | `·  skipped (not version-pinned)` / `!  unparseable current version` |
| `source` is a relative / absolute local path | leave unchanged (or follow under `--recursive`) | `·  skipped (local import — use --recursive to follow)` |
| `source` is not a remote ref at all | leave unchanged | `·  skipped (not a remote ref)` |

A non-existent pin is always treated as broken and repaired against the origin — leaving an unbootable pin in place would defeat the point of the command — but the rewrite is annotated so the action is visible. Network or non-404 errors are surfaced per import and produce a non-zero exit code; other imports in the same file still get processed.

**Example output:**

```text
Upgrading apps/my-app/telo.yaml
  ↑  oci://ghcr.io/telorun/run  0.2.4 → 0.2.7
  ↑  oci://ghcr.io/telorun/http-server  0.19.1 → 0.20.0
  =  acme/lib  already at 2.0.0
  ↓  oci://ghcr.io/telorun/foo  9.9.9 → 0.4.1  (pinned version not published)
  !  oci://ghcr.io/telorun/does-not-exist  no published versions
  ·  ../sibling  skipped (local import — use --recursive to follow)

3 upgraded, 1 already current, 2 skipped
```


---

### `telo format [paths..]`

Rewrites manifests to the canonical layout. Layout only — the parsed data, tags included, is identical before and after.

- A list of plain scalars is written on one line: `enum: [as, break, const]`.
- A map of at most three entries whose values are plain scalars, scalar lists or such maps is written in flow style when it fits in 80 columns: `not: { enum: [a] }`.
- A collection holding a tag (`!cel`, `!ref`, …), a comment or a multi-line string stays block style, as does every document's top level.
- Comments, key order, quoting and blank lines are kept; only the text of the collections that change is rewritten.

```bash
telo format                       # every manifest under the current directory
telo format modules/http-server   # a directory
telo format 'modules/*/telo.yaml' # a glob
telo format --check               # write nothing; exit 1 when any file would change
```

A directory or glob search skips `node_modules`, `dist`, `.git`, `.telo` and `__fixtures__/`, and skips YAML whose first document has no dotted `kind` (workflows, lockfiles, Kubernetes manifests). A file named explicitly is always considered: inside `__fixtures__/` it is formatted, and a non-manifest is refused. A file that does not parse is reported with its line and column and the run exits 2; the other files are still processed. Exit status: 0 done (or nothing to change), 1 `--check` found files to change, 2 a refused or unparseable file.

Editors format the same way: the language server answers document formatting, and the VS Code extension formats every Telo manifest on save — any YAML file whose `kind:` names a dotted kind, whatever its filename.

**Example output:**

```text
formatted  modules/mine/telo.yaml

1 file formatted.
```

---

### `telo migrate <paths..>`

Rewrites legacy spellings in a manifest to their current form.

Telo occasionally renames something a manifest can say — a schema annotation, a keyword, a value grammar. Because published artifacts carry the old spelling and cannot be edited, the loader rewrites every legacy spelling **in memory** on the way in: the old form and the new one behave identically, on every kernel. `telo migrate` applies the same rewrites to your file, so the source says what the runtime already reads.

**Running it is never a prerequisite for your manifest to work.** It is a repair of the text, offered because `telo check` reports each legacy spelling as a deprecation warning and a warning you cannot act on is not actionable.

```bash
telo migrate ./manifest.yaml
telo migrate ./apps/my-app                  # directory → ./apps/my-app/telo.yaml
telo migrate ./apps/a ./apps/b
```

The rewrite operates at the byte level, exactly as `telo upgrade`'s does: comments, indentation, folded block scalars (`>-` / `|`), quote style and every byte outside the rewritten ranges are preserved. A file with nothing to migrate is not touched.

**Scope.** Only the manifest you name and its `include:` partials are rewritten. Imported modules are left alone — a published dependency is not yours to fix, and its author is the only person who can. That is the same rule that decides which deprecation warnings `telo check` shows you.

**Example output:**

```text
ref-slot-scalar-type  modules/mine/telo.yaml  3 rewrites

3 rewrites in 1 file. Imported modules were not touched.
```

`telo migrate` also applies the migrations the libraries you import declare about their own vocabulary (`migrations:` on a `Telo.Library`), over the whole import closure, writing only the named module's own files. A path may name a Library as well as an Application; a library is repaired by naming it, never through a consumer.

Inside a rewritten node, an entry kept at the same key or index with an equal value keeps its text byte for byte; anything rendered fresh loses its comments, and each is named on stderr:

```text
  telo.yaml:18:1  comment dropped: # Backfill before `name` becomes NOT NULL.
```

A rewrite that cannot be written in place — a block scalar's span, a node holding an anchor or an alias, or a hand-over group with such a member — is left as written and reported on stderr with its reason; each needs a hand edit:

```text
untagged-interpolation  telo.yaml
  not written: telo.yaml:12:20 (/targets/0/inputs/url) sits in a block scalar, which cannot carry the edit. Fix it by hand.
```

Every node that converged and is writable is written; the command exits `1` while any `MIGRATION_FAILED` remains in the loaded graph or anything is not written, and `0` otherwise. `telo upgrade` moves pins only: upgrade first, then run `telo migrate`.

Under `-o json` the payload is `{ ok, rewrites, unwritable, files: [{ file, rewrites: [{ migration, module?, count }], unwritable: [{ migration, path, reason }] }], failed: [{ migration, module, file, path, message }] }`, and `ok` is false exactly when the exit status is 1.


---

### `telo builtins [names..]`

Print the built-in vocabulary of this telo — every kind, fragment, value type, zone attribute and format a manifest uses without an import — as the `Telo.Builtins` archive the CLI was built with. With names, print only those entries, joined by `---` in argument order.

```bash
telo builtins                  # the whole archive
telo builtins Application Step # a kind (with or without `Telo.`) and a fragment
telo builtins Telo.Url atomic  # a value type and a zone attribute
```

**Arguments:**

- `names` - Entries to print: a kind or need type (`Application` or `Telo.Application`), a fragment (`Step`), a value type (`Telo.Url`), a zone attribute (`atomic`) or a format (`css-selector`). A name that selects nothing writes the names there are to stderr and exits `1`.

Under `-o json` the output is one JSON string. Another release's vocabulary is `telo module manifest oci://ghcr.io/telorun/telo@<X>`, where `X` is that release's version.

---

### `telo changed <globs..>`

List the files matching the globs that a change since a git ref reaches — what CI uses to run only the manifest tests a pull request can break.

```bash
telo changed 'modules/*/tests/*.yaml' --base origin/main
```

**Arguments:**

- `globs` - Telo-glob patterns resolved against the working directory; a leading `!` excludes. A `telo.yaml` is affected through its directory and its relative imports, any other Telo manifest through itself, its `__fixtures__/` and its relative imports, and any other file through itself.

**Options:**

- `--base <ref>` - Git ref the diff is taken against (a three-dot diff: `base...HEAD`). Default `origin/main`.

Output is one file per line, or `{ base, diffed, affected, unaffected }` under `-o json`. The exit code carries only failure: `0` is an answer, empty or not. When the diff cannot be taken (no merge base, base ref not fetched), every matched file is reported affected, with a warning on stderr. Outside a git repository the command fails.

---

### `telo release <subcommand>`

Plan and apply version bumps for every release unit of a workspace — Telo modules, and the npm packages, crates, images and charts beside them. A unit is a directory with one version and one changelog. Full guide: [Versioning and releases](../docs/release/overview.md), and [Releasing modules](../docs/release/modules.md) for Telo modules.

| Subcommand | What it does |
| --- | --- |
| `add` | Write a pending fragment (`.changes/pending/*.yaml`) describing a change: `--unit <path>` (repeatable, required; a polyglot component by its parent directory), `--body <changelog line>` (required), `--kind Added\|Changed\|Deprecated\|Removed\|Fixed\|Security` (default `Fixed`) |
| `status` | Show what would bump and why |
| `order` | One row per unit and anchor in publish order, a dependency before its dependents: `{ key, ecosystem?, path, version, destination?, group? }` |
| `check` | Fail when no consistent release plan can be formed |
| `apply` | Write versions, changelogs and the ledger, and consume the fragments; `--candidate[=<id>]` versions each planned unit `<final>-<id>.<k>` (default `rc`) and consumes none; `--date YYYY-MM-DD` sets the changelog date (default today) |
| `tag` | Tag the commit it runs at `<unit key>@<version>` for each unit the last `apply` moved; `--dry-run` lists them |
| `adopt changesets` | One-time import of a changesets setup: marker entries, groups, pending change files as fragments, the published npm layers |
| `verify` | Reconcile the ledger against the registry; `--write` re-records the ledger from what the registry serves |
| `stage` | Fetch and verify the files each module's `sources:` block declares; `--module <path>` (repeatable) limits it, `--pin` writes their pins into `telo.yaml` |
| `imports <paths..>` | Write each import of a workspace module in its published or its relative form — see below |

**Options (every subcommand):**

- `--registry <oci://host/org>` - Publish destination base for modules whose anchor and `release.ecosystems.telo` declare none; falls back to `TELO_OCI_REGISTRY`, then each module's own recorded base.
- `--base <ref>` - Git ref the changed-files reading diffs against (default `origin/main`). It decides only whether a changelog entry is requested.
- `--carried-by <ref>` - Git ref whose fragments are already carried (`status`, `check`, `apply`): a pending fragment of the same path and content at its merge base with `HEAD`, or written on it since, is dropped from the plan. Without it nothing is dropped.

```bash
telo release add --unit modules/sql --kind Fixed --body "Closes the pool on shutdown"
telo release status
```

#### `telo release imports <paths..>`

Rewrites the imports of release-workspace modules in the manifests named — never in one they reach — between the two forms a consumer in the same repository (an example, a starter, an application, a blueprint) writes them in: the relative path every branch commits, and the published reference a release tag carries.

```bash
telo release imports examples/todo-app --as=relative          # oci://…/sql@0.27.0#sha256-… → ../../modules/sql
telo release imports examples/todo-app --as=published         # ../../modules/sql → oci://…/sql@0.27.0#sha256-…
telo release imports examples/todo-app --as=relative --check  # exit 1 listing every import not in that form
```

- `--as=published` writes `<destination>@<version>#<pin>`: the module's version in the tree, the pin read from the registry for that version — never derived from the working copy. A module the release plan (`telo release status`) still bumps, and a version the registry does not have, are written relative instead, with the reason printed (`kept relative — modules/sql has an unreleased change (0.27.0 → 0.27.1: declared)`), and the command exits `1` — every import it could decide is still written. Building the plan builds every module of the workspace, once per invocation, and only when an import needs it.
- `--as=relative` writes the path from the manifest's directory to the module's directory, `../…/<dir>`, with no `telo.yaml` and no trailing slash, for every import whose repository is a workspace module's publish destination. The version in the reference is not consulted.
- An import of the module the manifest sits inside — the module's own test or fixture, a blueprint's `example/` — is always written relative, under either `--as`.
- Left alone: imports of modules outside the workspace, an image module, a target below the importing manifest's own directory (a nested library, which ships inside the importer), and a relative import already written relative.
- `--check` writes nothing and exits `1` listing every import whose form differs from what would be written (and, under `--as=published`, any import that would be left relative); `--dry-run` shows the rewrites, writes nothing and exits as the write would.
- `--as` is required; a missing or unknown value is a usage error (exit `2`).

The rewrite splices only the `source:` value, keeping its quote style and every other byte, so `--as=published` then `--as=relative` gives back a consumer written in the canonical form. Under `-o json` the payload is `{ ok, as, dryRun, check, rewritten: [{ manifest, alias, source, to }], keptRelative: [{ manifest, alias, source, reason }], errors: [{ manifest, alias?, source?, message }] }`.

---

### `telo publish <paths..>`

Publish one or more module artifacts to an OCI registry. For each manifest, the command:

1. Finds all `controllers` entries with a `local_path` qualifier (i.e. locally-developed packages).
2. Optionally bumps each controller package version with `--bump`.
3. Builds each controller package.
4. Publishes each controller package to its registry (currently npm). If the version already exists, the publish step is skipped — the command is idempotent.
5. Rewrites the PURL version specs in the manifest to exact static versions.
6. Bumps `metadata.version` in the manifest when `--bump` is given.
7. Pushes the artifact to an OCI registry — `telo.yaml` in its own layer, plus
   one layer per group of files the manifest declares (see below).

```bash
telo publish ./modules/my-module/telo.yaml
telo publish ./modules/my-module/telo.yaml --bump=patch
telo publish ./modules/a/telo.yaml ./modules/b/telo.yaml --bump=minor
telo publish ./modules/my-module/telo.yaml --dry-run
telo publish ./modules/my-module/telo.yaml --skip-controllers
```

**Declared revisions.** Before anything is built, every `vcs:` revision a `sources:` block declares — the module's and each library's nested inside its directory — is read against the history of its repository over HTTPS, with no local git: a commit is accepted only when a branch or tag of `vcs.url` reaches it, since the module's bill of materials makes that commit what OSV is asked about. One no branch or tag reaches is `SOURCE_REVISION_UNREACHABLE` at its `vcs.revision` line (`sources.<name>.contains[<i>].vcs.revision <sha> is not reachable from any branch or tag of <repository>. Write the commit the staged files were built from, and the repository whose history holds it.`); a host that gives no history — it does not speak git's version 2 protocol, offers no commits-only fetch, or fails after retries — is `SOURCE_REPOSITORY_UNREADABLE`, naming the host and the cause. Either exits 1 and pushes nothing. `telo release stage` runs the same check.

**Shipping files with `files:`**

A `Telo.Application` or `Telo.Library` may declare a `files:` list to ship files
alongside `telo.yaml` — bundled controllers, a built SPA served by `Http.Static`,
templates, seed data. Without it, only the manifest reaches the registry and a
relative `Http.Static` `root:` resolves to an empty directory on the consumer.

```yaml
kind: Telo.Application
metadata: { name: todo-app, version: 1.0.0 }
files:
  - public/**          # ship the built frontend
  - "!**/*.map"        # but not source maps
```

`files:` entries are ordered, `.gitignore`-style patterns (the same `ignore`
engine git uses): positive patterns opt files in, `!` patterns carve them out,
**last match wins**. They are resolved against the manifest directory. A small
always-on set is never shipped regardless of patterns: `node_modules/`,
`.git/`, `.telo/`, `.telobundle.*`.

When `files:` selects anything, `telo publish` **partitions** the selection into
layers and pushes each as its own blob: one layer per bundled-controller platform,
one for whatever the optional `assets:` list claims, and one for everything else.
It prints the partition so you can see where each file landed. The consumer then
fetches only what it needs — a Node host skips a Rust controller's binary, a
`linux/amd64` host skips the `darwin/arm64` one, and the asset layer is fetched
only if something actually reads a file from it.

Declaring `assets:` (a subset of `files:`) is what makes those files lazy:

```yaml
files:
  - nodejs/*.mjs
  - public/**
assets:
  - public/**
```

Omitting it is safe — the files still ship and still resolve, they are just
fetched alongside the module's controllers instead of on demand.

Every published artifact also carries an `sbom` layer holding `sbom.cdx.json`,
the module's bill of materials: the third-party packages its bundles inline and
its `sources:` stage, each with the layers it occurs in, in CycloneDX 1.6. It is
written by publish, never by you. `./sbom.cdx.json` is reserved, so a module
whose `files:`, `assets:`, `native:` entries, code entries or embedded files
name a file of its own at that path is refused, as `telo package` refuses it
for a local module. The partition printout names each bundled file no package
claims; the record marks its layer incomplete.

`telo run` materializes layers on demand, so nothing has to be pre-fetched.
`telo install` pre-fetches everything for one platform so a later run needs no
network; pass `--platform os/arch[/libc]` (e.g. `linux/arm64/musl`) when baking an
image for an architecture other than the build machine's.

**Options:**

- `--bump patch|minor|major` — Bump all controller package versions before publishing. Also bumps `metadata.version` in the manifest.
- `--dry-run` — Show what would happen without writing files or publishing anything.
- `--annotation <key>=<value>` — Write an annotation onto the pushed OCI manifest (repeatable). The key is reverse-domain (`com.example.note`); the `org.opencontainers.image.*` keys telo derives from `metadata` are refused. The pushed set replaces what a republish carried. Annotations are outside the integrity pin.
- `--skip-controllers` — Skip the controller build/publish/PURL-rewrite loop and only run static analysis and push the artifact to the OCI registry. Use this when controller packages have already been published by another tool (e.g. `telo release order` rows published by a CI script). Mutually exclusive with `--bump`.

A version that is already published can be pushed again only when it produces an identical `telo.yaml`; a changed one is refused, because a published version's pin never moves.

**Registering with a hub.** A release workspace module with [`registerOnPublish: true`](../docs/release/workspace-file.md#which-hubs-a-module-goes-to) is registered with its hubs after the push, as [`telo module register`](#registering-with-a-hub) would, with the same keys. The push alone decides the exit status and `ok`. A registration that fails is retried (at most 4 attempts, about 1, 2 and 4 seconds apart), and what still fails is a warning naming the command that redoes it:

```console
warning  published, but not registered with https://hub.acme.dev: no answer after 4 attempts.  hub_unavailable
  run: telo module register oci://ghcr.io/acme/sql --hub-url https://hub.acme.dev
```

The whole step, all hubs together, takes at most 60 seconds: one status read 5 seconds, one registration 30 or what is left. A refused key, a rejected ref, a TLS failure and a rate limit longer than the time left are not retried; a rate-limited registration counts as one of the 4 attempts. A prerelease and a failed push register nothing, and `--dry-run` reads each status once. A missed registration heals at the module's next final publish, an identical one included. A pipeline publishing many modules leaves the key off and runs `telo module register --workspace` once at the end, so a hub that is down costs it one wait rather than one per module.

Under `-o json` every entry of `modules` carries `registrations`, `[]` when nothing applies, each entry as [`telo module register`](#registering-with-a-hub) writes it.



---

### `telo package <manifest>`

Build a single executable that runs one application on a machine with no Node.js, no telo and no network. The file is the released `telo` binary for the chosen platform with the application's payload inside it: the manifest, every local file its graph reaches, the whole resolved import closure, already warmed, and a software bill of materials for each local module (read by `telo sbom` and `telo audit`).

```bash
telo package ./telo.yaml --out dist/orders
telo package ./telo.yaml --out dist/orders --platform linux/arm64
telo package inspect dist/orders
```

**Options:**

- `--out <file>` - Where to write the executable. Required; `.exe` is added for a windows platform.
- `--platform <os/arch[/libc]>` - The platform to package for (`linux/amd64`, `linux/arm64/musl`, `darwin/arm64`, …), in the same vocabulary `telo install --platform` takes. Defaults to the host; on linux an omitted `libc` means `gnu`. **A darwin platform can only be packaged on a macOS host**, because the payload rides in a Mach-O segment and the binary is re-signed afterwards.

The binary carries the telo that packaged it, enforced rather than assumed: there is no flag to choose another version, and only a *released* telo may download a carrier. A working copy and the release of the same version number are different code, so from a source checkout you build that checkout's own binary (`pnpm --filter @telorun/cli build:standalone`) and package with it; that binary is the carrier for its own platform, and packaging for another platform needs an installed release. Only that standalone binary can be a carrier: a single-file executable built from another program that bundles the telo starts that program rather than a packaged application, so it is the carrier for no platform. A payload carries only controllers that are files on the target machine: a closure whose kind is delivered from npm (`pkg:npm`) or built from a crate (`pkg:cargo`) is refused, naming the kind and the candidate.

Running the result: every argument belongs to the application, `.env` files are read from the working directory, and signals and exit codes behave exactly as under `telo run`. `TELO_APP_DIR` moves the directory it unpacks into (`~/.cache/telo/apps/<name>-<digest>` by default). `TELO_CACHE_DIR` is ignored inside a packaged app — the payload is its cache.

A packaged binary is a manifest source: `telo describe ./orders`, `telo check ./orders`, `telo needs report ./orders`, `telo env template ./orders`, `telo cel functions ./orders` and `telo run ./orders` read its payload, unpacked where the binary itself unpacks it, and execute nothing it carries. Reading changes nothing in that directory and asks no registry about a module the payload holds, so it works offline and leaves the binary's next start as it was.

**`TELO_APP_CLI=1` makes the binary the telo it carries** for one start, so it can be described, checked, inspected or run with every telo option where it is deployed: `TELO_APP_CLI=1 ./orders describe ./orders`, `TELO_APP_CLI=1 ./orders package inspect ./orders`, `TELO_APP_CLI=1 ./orders run --inspect --debug ./orders <app args>`. `./orders <args>` is exactly `TELO_APP_CLI=1 ./orders run ./orders <args>`, the `--debug` log included, written to the working directory. Unset or empty means the application; any other value is refused before anything starts, with exit status 2; every telo removes the variable from its own environment at start, so no application or child process sees it. `TELO_APP_INFO` is retired — a binary started with it refuses (exit status 2) and names `TELO_APP_CLI=1 <binary> package inspect <binary>`. The contract is `kernel/specs/packaged-application.md`.

Full guide: [Packaging an application](../docs/guides/packaging-an-app.md).


---

### `telo sbom <manifest>`

A software bill of materials (SBOM) is the list of every third-party component a piece of software ships, each with its exact version and package URL, which vulnerability scanners match against advisory databases. You need one when a scanner gates your CI, or when a customer or a regulator asks what your application contains. A Telo application usually declares no npm dependency of its own — the code its modules inline and the native files they ship appear in no lockfile — so its scanner has nothing to read until `telo sbom` writes the inventory.

```bash
telo sbom ./telo.yaml > brochure.cdx.json
telo sbom ./telo.yaml --platform linux/amd64/gnu --abi node-141 > brochure.cdx.json
telo sbom ./dist/orders --allow-incomplete > orders.cdx.json
```

It writes one CycloneDX 1.6 JSON document to stdout and a summary to stderr (`Brochure: 2 modules, 46 components, every selector`). The document covers the application's whole module closure: its own local modules, derived in place by the builders `telo publish` runs; every imported module's published record, for which only the module's `sbom` layer is read (from the cache `telo install` and `telo package` warm, otherwise fetched alone); the modules nested inside an artifact; and every child application a resource runs. A packaged executable is accepted wherever a manifest is, and its document covers the payload: each local module's record is read from the payload's own layer store (`telo package` writes it, for the packaged platform's layers only), nothing is built, and an edited or missing record is refused, naming the module and the executable, whatever the flags. Each module is a node, `bom-ref` its integrity pin (`sha256-…`), or for a module never published its path relative to the application's directory (`./`, `./modules/billing`); each module's components are listed beneath its own node, `<module bom-ref>#<component purl>`, never merged with another module's, so two modules inlining one package list it twice. The bytes are canonical: the same application gives the same document, serial number included.

**Options:**

- `--platform <os/arch[/libc]>` / `--abi <family>-<version>` — keep only what that target loads, spelled as on `telo install`. With neither, every selector is listed. A component's layer is kept when it has no selector or matches every axis the flags name; an axis the flags leave out keeps every value — unlike `telo install`, where a missing `--abi` skips every abi-specific layer. A component left in no layer is dropped; module nodes are always kept. `--platform linux/amd64/gnu` keeps both ABI variants of a native file, adding `--abi node-141` keeps one.
- `--allow-incomplete` — write the document past each module that has no complete record (below), marking its node `incomplete` in the document's `compositions` and reporting it as a warning; the exit status is then 0.

**What it refuses**, with nothing on stdout and exit status 1:

- A graph `telo check` refuses: its diagnostics are printed on stderr, as `telo check` prints them. `--allow-incomplete` does not change this.
- A local module whose build fails: the build's own error, at the definition whose controller did not build (`ERR_CONTROLLER_BUILD_FAILED`, naming the unresolved import). No flag lets it through — install the module's dependencies and run again.
- **`SBOM_INCOMPLETE`**: a module with no complete record — published before records existed (no `sbom` layer, or no `layers:` index at all), published with a record carrying `telo:incomplete` for code no producer reported, a local module whose bundle inlines a file no package with a name and version claims (each such file is listed beneath the error), or a local module of a packaged executable whose payload records none (packaged by a telo that did not write one — package it again). It is reported at the `imports:` entry your own module wrote to reach it — a transitive one names the chain (`Billing (…) imports HttpServer (…), which was published without …`) — with the remedy for that depth: import a version published with one (`telo upgrade`), or upgrade the import that pins it, ask its publisher to republish, or pass `--allow-incomplete`. An inventory that silently left modules out would turn a green scanner gate into a false pass, so partial output has to be asked for.

The diagnostics are written in `telo check`'s text format on stderr under either `-o` value; stdout holds the document or nothing.

---

### `telo audit <manifest>`

Checks an application against known vulnerabilities. It builds the same module closure [`telo sbom`](#telo-sbom-manifest) builds — local modules derived in place, every imported module's record, nested modules, child applications — sends each component's package URL and version — and, for embedded code declaring one, the git repository and commit it is built from — to [OSV](https://osv.dev), and reports each advisory at the import carrying it, with the upgrade that would remove it. It contacts no hub: a local module, a private registry and an advisory published today are all judged.

```bash
telo audit ./telo.yaml
telo audit ./telo.yaml --platform linux/amd64/gnu --abi node-141
telo audit ./telo.yaml --osv-url https://osv.internal.acme.dev -o json
```

`--platform`, `--abi` and `--allow-incomplete` mean what they mean on `telo sbom`. A summary goes to stderr (`Brochure: 2 modules, 46 components checked, every selector`), naming the endpoint when it is not the default.

**Five codes** come from it, each in `telo check`'s text format on stderr (and as `diagnostics` under `-o json`, the `telo check` envelope):

- **`COMPONENT_VULNERABLE`** (error): one per advisory, anchored at the `imports:` entry of your module that reaches the carrying module — a component of the application's own module at its module document. It names the advisory, its aliases, its summary, its severity as OSV records it and the component's fixed versions — for an advisory matched by a component's commit, `Fixed by commit <sha> of <repository>` — then the upgrade hint. There is no severity threshold: many OSV records carry no severity, so one that has none fails too; accept an advisory instead (below). Under `-o json` each carries `advisory` (`id`, `aliases`, `summary`, `severity`, `component`, `fixed`), `chain` (`{ alias, source }` per import from your module to the carrying one) and `upgrade`.
- **`COMPONENT_UNCHECKED`** (warning): a component OSV did not judge, reported at the import carrying it with its CPE. Either its package type is not matched by version and it declares no repository (`pkg:generic`, such as the SQLite an embedded binary links) — for a component of your own module the warning names where to declare `vcs:` (`sources.<name>.contains[<i>]`) — or it declares a repository OSV records no advisory against (a fork, a library nobody files advisories for), and the warning names the repository and commit: an empty answer for that revision is no verdict. It does not change the exit status. Hand `telo sbom`'s document to a scanner that matches by CPE (`telo sbom ./telo.yaml > app.cdx.json && grype sbom:app.cdx.json`).
- **`SOURCE_REVISION_UNREACHABLE`** / **`SOURCE_REPOSITORY_UNREADABLE`** (errors): a local module's `vcs.revision` is reachable from no branch or tag of its `vcs.url`, or the host gave no history of the repository (it refused git's version 2 protocol, or failed after retries) — anchored at the `vcs.revision` line. The audit reads the repository's commits itself for a module on disk, as `telo publish` does before writing a record; the component is then looked up by its package URL alone.
- **`ADVISORY_LOOKUP_FAILED`** (error, no location): OSV gave no answer after retries (a timeout, a failed connection, a 429 honouring `Retry-After` or a 5xx, with jittered backoff; at most 4 attempts of 30 s each and 120 s for the whole lookup). One failed request fails the run and no component is reported clean.

**The upgrade hint.** For a component of an imported module the hint is what `telo upgrade` would do to the *direct* import reaching it — the version it selects, by the same newest-first walk and prerelease rule. That version's closure is read from the registry (only `sbom` layers, under the same platform filter) and checked in a second request. The hint says the upgrade removes the advisory (`upgrade.resolves: true`), or that the selected version still carries it and names the module that pins it (`false`: ask that publisher, or accept the advisory), or that it cannot tell and why (`null`: the candidate is unrecorded, or the registry did not answer). For a component of a local module it names the dependency, or the `sources:` entry, to raise (`upgrade: null`). A hint never changes the exit status, and an accepted advisory gets none.

**Accepting an advisory.** The `audit:` block of the `telo-workspace.yaml` governing the application lists `ignore:` entries of `{ id, reason, expires }`, all required, `expires` a `YYYY-MM-DD` date. An entry matches an advisory whose id or any alias equals its `id`. A matched advisory is not an error: it is listed as ignored with its reason and expiry in the summary and as `ignored` in `-o json`. After `expires` the entry no longer applies and the advisory's `COMPONENT_VULNERABLE` names the expired entry and its position. A mistake inside `audit:` (`WORKSPACE_INVALID_VALUE`, `WORKSPACE_UNKNOWN_KEY`) refuses the run. See [Workspaces](../docs/release/workspace-file.md).

**The OSV endpoint** is `--osv-url`, else `TELO_OSV_URL`, else `https://api.osv.dev`; a value that is not an http or https URL refuses the invocation (exit 2). Every request of the run, the hint's included, goes there. There is no offline mode: offline, run `telo sbom` — answered from the cache `telo install` warms — into a scanner with a local database.

**Exit status:** 0 when no `COMPONENT_VULNERABLE` remains; 1 on a `COMPONENT_VULNERABLE`, a `SOURCE_REVISION_UNREACHABLE` or `SOURCE_REPOSITORY_UNREADABLE`, an `SBOM_INCOMPLETE` without `--allow-incomplete` (no OSV request is sent), an `ADVISORY_LOOKUP_FAILED`, a graph `telo check` refuses, a local module whose build fails, or a mistake inside `audit:`; 2 for a refused invocation.

---

### `telo search <query>`

Search resource kinds across every module the [hub](https://hub.telo.run) tracks, matched on name and description. This is how you find a kind before you know which module owns it.

**Arguments:**

- `query` - What the resource should do, in plain words.

**Options:**

- `--kinds` - Flat kind hits, one line per resource kind, instead of grouping by module
- `--json` - Emit the hub response as JSON
- `--hub-url <url>` - Base URL of the hub. Overrides `TELO_HUB_URL`.

```bash
telo search "key value store"
```

```
oci://ghcr.io/telorun/kv-store@<version>  —  Durable key/value storage with atomic conditional writes…
  Store  (Provider)  A configured durable key/value store: read a value with its version token…
oci://ghcr.io/telorun/cache@<version>  —  Caching of computed or fetched values under a key…
  Store   (Provider)   A configured cache backend that holds values under a key…
  Lookup  (Operation)  Reads a cached key and reports the outcome as a miss, a fresh hit or a stale hit…
```

Each hit prints the exact ref to paste into your `imports:` map, and the kinds that ref makes available.


---

### `telo module <subcommand> <ref>`

Inspect a module without importing it. `<ref>` is any form the runtime resolves: a local path, an `oci://` ref, or a direct URL. An `oci://` ref written with no version is read at the newest published version by `manifest`, `resources` and `kinds`, which say on stderr which one.

| Subcommand | What it prints |
| --- | --- |
| `versions` | The module's published versions, newest first (one entry for a local path or direct URL); with `--digests`, each with the digest `digest` prints for it, read in one process (`--json` writes `[{ version, digest }]`; a version whose digest cannot be read is `{ version, error }`, also named on stderr) |
| `manifest` | The module's `telo.yaml`, verified against the inline hash when the ref is pinned; `--json` adds the version read (`ref`), the pin an `imports:` entry writes (`integrity`, `sha256-<base64url>`) and, for an application, its contract (`application`) — each `variables:` / `secrets:` / `ports:` entry with `required` (some configuration of the application requires it), `requiredWhen` (the configurations that do, as partial assignments keyed by dimension, when not every one does) and a `default` only where one is declared, and `dimensions` (`{ key, values, env, member? }`), and for every module the role of each kind it declares (`kinds: [{ name, role }]`, `role` the built-in role its `extends:` chain reaches, `null` for none). A chain leaving the module through an import loads the import closure to read it, and one that does not load prints the loader's error and exits 1. An application's whole graph is loaded and analysed for it; one the analysis refuses prints its refusals on stderr, nothing on stdout, and exits 1 |
| `digest` | The version's content-identity digest — a cheap read that downloads no payload. It is not an import pin, and cannot be turned into one: take the pin from `manifest --json` |
| `resources` | The resource instances the module declares |
| `sbom` | The module's software bill of materials (SBOM — the third-party components it ships, which vulnerability scanners read) as a CycloneDX 1.6 document: for an artifact the record it was published with, read from its `sbom` layer alone (exactly one payload blob, none when the cache holds it); for a local path the record `telo publish` would write, derived in place. The subject's `bom-ref` is the pin (`./` for a local path) and the document gets a serial number; nothing else differs between the two. `--platform` / `--abi` filter as on [`telo sbom`](#telo-sbom-manifest). A record carrying `telo:incomplete` is printed with a warning naming its layers; an artifact published without one is `SBOM_INCOMPLETE` and exits 1. A module nested in an artifact is read by its identity, `oci://<host>/<repo>@sha256:<artifact digest>/<path>` (`manifest` prints its `telo.yaml` the same way), through its own `sbom` layer |
| `kinds` | The resource kinds the module defines, with role and whether each is exported (`--json`: `name`, `module`, `role`, `abstract`, `exported`, `description`) |

```bash
telo module versions oci://ghcr.io/telorun/console
telo module kinds oci://ghcr.io/telorun/console@<version>
```

#### Registering with a hub

`telo module register <refs or paths..>` announces published modules to a hub, so search finds them. A hub tracks every version by itself, so a module is registered once.

```console
$ telo module register oci://ghcr.io/jo/weather@1.0.0
oci://ghcr.io/jo/weather: version 1.0.0 dropped; a hub tracks every version
https://telo.sh (anonymous)
  registered          oci://ghcr.io/jo/weather  https://telo.sh  pending
```

**Which modules.**

- A ref is `oci://…` or `https://…`. A version or pin on an `oci://` ref, and a pin on an `https://` one, is dropped with a note. `http://` is refused.
- A path is a directory or a `telo.yaml` of a release workspace, registered at the destination `telo publish` would push it to. Any other manifest does not record where it is published: pass its ref.
- `--workspace` takes every module of the workspace at or above the working directory, applications included. It excludes refs and paths.
- A module named by ref or path is sent to the hub, which judges it; its registry is not asked.
- Under `--workspace`, the registry of a module the hub does not know is asked first. One it finds no final version of is left out as `unpublished`. One it denies access to (`401`, `403`) is left out as `unreadable`, with one warning, since it is either not published or private. Both exit `0`. A registry that cannot answer is a failure (`registry_unavailable`).

**Which hubs.** The first of: `--hub-url` (repeatable); the module's [`hubs`](../docs/release/workspace-file.md#which-hubs-a-module-goes-to), at its anchor or under `release.ecosystems.telo`; `TELO_HUB_URL`; `https://telo.sh`. A ref equal to a workspace module's destination follows that module's `hubs`. A sign-in never selects a hub. Each hub is printed, with the credential it gets, before anything is sent.

| A module with `hubs: []` | |
| --- | --- |
| `telo publish` | registers nothing |
| `--workspace` | left out as `no-hub`, even with `--hub-url` |
| named, by ref or path | exit 2 |
| named, with `--hub-url` | registered |

**Registering.** The status is read first and only what the hub does not know is registered, so a second run sends nothing and spends none of the rate limit. Hubs run side by side, each with its own requests (at most 4 at once), rate limit and key, and one failing never stops another. A lost connection, a timeout or a `5xx` gets at most 4 attempts with jittered backoff, within 2 minutes per request. A rate limit ends new registrations at that hub, the rest being `not-attempted`; an unreachable hub or a refused key ends that hub's work at once, and registrations already under way finish. One sent but never confirmed, cut short by Ctrl-C, by running out of time or by a rate limit, is `failed`, saying whether it was registered is unknown. A key goes only to the hub it belongs to, and a refused one is never retried anonymously ([`telo hub`](#telo-hub-subcommand)). Anonymous registration takes 5 modules per 10 minutes on `https://telo.sh`.

| Option | |
| --- | --- |
| `--workspace` | Every module of the release workspace |
| `--hub-url <address>` | The hub to register with; repeatable |
| `--wait` | Stay until every module that was not left out is registered and indexed at every hub, waiting out rate limits (at least 1 s, longer each time in a row). An indexing failure then fails the run; a wait longer than the time left ends it at once. It does not promise that a particular version is indexed |
| `--timeout <duration>` | How long `--wait` waits; `15m` by default |
| `--dry-run` | Read statuses, register nothing; under `--workspace`, the same modules are left out. Excludes `--wait` |

Exit status: 0 done; 1 a failure trying again will not fix; 75 only temporary failures; 2 the invocation was refused.

`-o json` writes `{ ok, dryRun, hubs, registrations }`. `hubs[]` is `{ address, credential, retryAfter }`, `credential` `environment`, `sign-in` or null. `registrations[]` holds one entry per module and hub, `{ hub, ref, given, module, ok, outcome, indexing, error }`:

| Member | |
| --- | --- |
| `given` | The arguments that named the module; `[]` under `--workspace` and in a publish |
| `module` | Its workspace path, or null |
| `outcome` | `registered`, `already-registered`, `would-register`, `unpublished`, `unreadable`, `no-hub`, `failed`, `not-attempted` |
| `indexing` | `{ status, latestVersion, error }` as the hub last said, or null |
| `error` | `{ code, message, temporary }`, or null; the codes are listed under [Registration failures](../docs/reference/diagnostics.md#registration-failures) |


---

### `telo needs report <manifest>`

Lists every need the application reads from the environment — each need reaching it that no import supplies, its own included — with the environment variable each field is read from, whether that name was bound by the application's `env:` or derived from the need path, whether the field is required and sensitive, and whether the application needs the need: `optional`, `required`, `required when <sentence>` for one only some configurations need (`required when DATABASE_URL is unset`), or nothing for one no configuration reaches. Nothing is booted and no value is printed: it is what whoever starts the application provisions from.

```bash
telo needs report ./shop
telo needs report -o json ./shop
```

Under `-o json` it writes a versioned document (`reportVersion: 1`, a `dimensions` list of `{ key, values, env, member? }` — every dimension the application's configurations are decided over, with the environment variables its value is read from — and a `needs` list of `path`, `declaredBy`, `type: { module, name }`, `version` (the range the need states, or `null`), `features` (the features it asks for, `[]` when none), `parameters`, `optional`, `required`, `requiredWhen` (the configurations needing it, keyed by dimension, absent when every configuration or none does) and `fields`, each field `{ env, envSource, required, sensitive }`). An application the kernel would refuse has no report: the refusals are printed on stderr, nothing on stdout, and the command exits 1. See [Providing needs](../docs/guides/providing-needs.md).


---

### `telo deploy <application>`

Deploys an application to a control plane — one you host ([Self-hosting](https://github.com/telorun/platform/blob/main/docs/self-hosting.md)), or any host of the deploy protocol — and manages what runs there. The application is a path (`.`, `..` or anything holding `/`) or a published one, `oci://<host>/<repository>@<version or digest>[#<pin>]`. **A bare first word is always a command**, so no app name is reserved: `telo deploy` alone prints the help, `telo deploy <command> --help` that command's own — its usage, its options, then the group's — and a word that is neither a command nor a path is refused (exit 2) and sends nothing.

```bash
telo deploy ./apps/shop                       # check, pack, upload, roll out, follow
telo deploy logs shop --follow
telo deploy variables set shop STRIPE_KEY     # asked for hidden; "Redeploy production now? [y/N]"
telo deploy promote shop production
telo deploy rollback shop -s production
```

The release named by the deployment's telo — `--telo`, else the marker's `telo:` (an `overrides` line, else `version`), else the telo the environment or app last ran, else this one — runs `telo check` over the application and every child application it runs, refusing on any error before anything is uploaded, and packs the **application archive**: the manifests, the files they claim and their built controllers and browser entries, never TypeScript sources, `node_modules`, `.git`, `.telo`, env files or the marker. Files the commit does not fix are refused by name (`modified`, `untracked`, `outside_repository`, `submodule_moved`, `lockfile_not_committed`, `lockfile_missing`) unless `--allow-dirty`; files the repository's own `.gitignore` declares produced are admitted and counted. A first deploy offers to create the project, the stage (`production`, or the one `-s` names) and the app, asks [which project](#which-project-a-deploy-goes-to) where none is linked or named, asks for the required inputs nothing supplies, and writes `deploy:` and `telo:` into `telo-workspace.yaml` (see [Workspaces](../docs/release/workspace-file.md#deploying-telo-and-deploy)).

**Which control plane, project, stage and app.** The control plane and project are the nearest `deploy:` block of a `telo-workspace.yaml`, or `.telo/deploy.json`, walking up from the working directory; else the only control plane signed in to and its only project (a deploy may [ask](#which-project-a-deploy-goes-to)). A command acts on the project's **default stage** unless `-s, --stage` names one, and prints `<app> · <stage>` first; the default is a mark kept at the control plane, the same for everyone, moved only by `telo deploy stages default`. A command printed for you to run next names `-s <stage>` exactly when that stage is not the default one it would reach without it. Where an app is the only operand it may be left out: the Application around the working directory, else the project's only app.

#### Which project a deploy goes to

A project linked to the directory or named by `--project` is used; one named by a slug that does not exist is created with that name and slug, after the question at a terminal or with `--create` anywhere. With none linked or named:

| Where | What `telo deploy` does |
| --- | --- |
| Terminal, no project on the host | asks `Project name:` (and a short name where the name gives no slug) |
| Terminal, one project, which holds the app or with `--create` | uses it |
| Terminal, one project, which does not hold the app | asks which: that project or `a new project` |
| Terminal, several projects | asks which: every project, then `a new project` |
| No terminal, one project | uses it |
| No terminal, several projects or none | exits 1 with `ERR_DEPLOY_PROJECT_REQUIRED`, creating nothing |

`a new project` is offered only to a credential that may create one (`canCreateProjects` of the control plane's answer, where it says it); where it may not, the only project is used after the usual confirmation. A marker that sends the stage to a control plane of its own and names no project there never has one chosen for it: a terminal asks, and without one the command exits 1.

**Options** (every command): `--project <id or slug>`, `--control-plane <address>`, `-s, --stage <stage>` where a command acts in a stage, and `-o json`. Deploying adds:

- `--telo <version>` — the telo it is deployed on, instead of the marker's or the one it ran before: an exact release, or this build's own identity (`X+unreleased`, as `telo --version` prints it), which this build checks and builds itself and only a control plane running an image of this build deploys. Another build's `X+unreleased` is refused (`telo_version_unsupported`): only that build can deploy on it.
- `--target <id or name>` — the target a project or stage this deploy creates runs on, [among those offered to you](#where-a-project-or-a-stage-runs). A deploy that creates neither ignores it.
- `--name <name>` — the app's name at the control plane; derived from `metadata.name` when left out.
- `--create` — create the missing project, stage and app without asking. Without a terminal a project is created only when `--project <slug>` names it.
- `--allow-dirty` — deploy files the commit does not fix, recorded on the deployment as dirty.
- `--accept-source` — create a new app where the control plane recorded this source for another app, moved or renamed.
- `--no-wait` — return once the deployment is queued, instead of following it to its end.

**Commands:**

| Command | What it does |
| --- | --- |
| `status [app] [--all-stages] [--exit-code]` | Each stage against this checkout: `up to date`, `behind`, `ahead`, `different` or `unknown`, in code, telo and values saved but not deployed. A deployment whose commit is not in this clone, or which was deployed with changes the commit does not hold, is compared by its archive: the same or other content, never behind or ahead. `--exit-code` exits 1 when a stage is behind. A stage that scales to zero adds `state  scaled to zero` or `state  scales to zero when idle`, and a failing scale adds `scale  failing  <code>` with the host's message and detail beneath it; `-o json` carries `scaleToZero`, `scaledToZero`, `scaleStatus`, `scaleErrorCode`, `scaleErrorMessage` and `scaleErrorDetail` on every stage. |
| `logs [app]` | What the app's instances write: `-f, --follow`, `--since`, `--until`, `--tail`, `--instance`, `--min-severity`, `--search`. An environment at zero prints `<app> is scaled to zero in <stage>.` on stderr, then what the host still has. |
| `restart [app]` / `suspend [app]` / `resume [app]` | Replace every instance with the values recorded; run none until resumed (answering 503); run the current deployment again. |
| `scale [app] [--replicas <n>] [--scale-to-zero \| --no-scale-to-zero]` | How many instances, 1 to 1000, and whether the environment runs only while connections arrive, changed in place. At least one is given, else exit 2 with nothing sent; `--scale-to-zero` against a host that does not serve `scale.toZero` fails before sending. Prints `replicas <n>  scales to zero \| always on  <status>`. |
| `promote <app> <stage> [--from <stage>] [--telo <version>] [--create]` | Deploy in a stage exactly what another stage runs, telo included, with this stage's values; to a stage on another control plane the archive is copied. |
| `rollback [app] [--to <deployment>]` | An earlier healthy deployment again, with the values recorded there. |
| `redeploy [app] [--deployment <id>]` | A deployment's version and telo again, with the values saved now. |
| `deployments list [app]` \| `show <app> <id>` \| `cancel <app> <id>` | The app's deployments, one of them, or cancel one queued, resolving or preparing. |
| `variables list [app]` \| `set <app> <NAME[=value]>… [--secret] [--from-file <path\|->]` \| `unset <app> <NAME>… [--erase-recorded]` | Variables; a bare `NAME` is asked for hidden, `--from-file` reads one bare `NAME`'s value (UTF-8, at most 32 KiB), `--erase-recorded` erases a leaked value from every recorded deployment. A secret's value is never shown. |
| `needs list [app]` \| `set <app> <need> <field[=value]>…` \| `set <app> <need> --offering <name>` \| `unset <app> <need>` | The values of needs the control plane does not supply itself, or the offering that does (`db  offering postgres`); `set` replaces the need's whole value and prints the fields it drops. Naming an offering starts the need empty, and the fields beside `--offering`, or neither, exit 2. |
| `addresses list [app]` \| `set <app> <need> <host>` | Each public need's address and why it is not routed (`error` code, message and detail); make a verified domain a need's address. |
| `domains list [app]` \| `add <app> <host> [--need <need>] [--extra]` \| `verify <app> <host>` \| `remove <app> <host>` | Custom domains: `add` shows the records to create, checks them, assigns and rolls out. |
| `volumes list [app]` \| `set <app> <need> [--size <n>Gi\|<n>Ti] [--offering <id>]` \| `move <app> <volume> <need>` \| `delete <app> <volume>` | A durable directory's volume: where it is, its size, handing it to a renamed need, deleting a detached one. |
| `claims list [app]` \| `delete <app> <claim>` | What an app's needs are supplied through: id, need (or `detached from <need>, deleted <time>`), offering and state, with the host's message where it gives one; without an app, the project's claims with each one's app and stage. `delete` deletes a detached claim and what it holds now; an attached one is refused. |
| `offerings create <name> <app> [--allow-project <slug>]…` \| `list` \| `update <name> (--allow-project <slug>… \| --all-projects \| --closed)` \| `delete <name>` | A host admin's registrations of provisioner applications: `create` names an app's environment in a stage, `list` prints each oldest first with its app and stage, target, type, version, features, who it is open to and why it is unavailable, `update` replaces who may make new claims (none or two of the three options exit 2), `delete` removes one that holds no claims. |
| `apps list` \| `update <app> [--name] [--slug] [--source <path\|oci://…>]` \| `delete <app> [--all-stages] [--purge] [--yes]` \| `restore <app>` | Apps; a deleted one can be restored for 30 days unless purged. |
| `stages list` \| `create <name>` \| `default <stage>` \| `update <stage>` \| `move <stage> --target <target> [--no-wait]` \| `delete <stage>` \| `reorder <stage>…` | Stages; `list` prints your role in each, where the control plane says it; `delete` removes a stage while no app deployed in it is still there — an app never deployed in it goes with it, its saved values included. `create` and `update` take `--slug`, `--target`, `--namespace`, `--protected` / `--no-protected`, and `update` `--name`. `move` takes the stage and every app in it to another target ([Moving a stage](#moving-a-stage)); `update --target` to another target is refused `stage_in_use` while an app is deployed in the stage, and prints the `move` command. |
| `members list` \| `add <account> --role <role> [--allow-stage <stage>…]` \| `update <account> [--role <role>] [--allow-stage <stage>… \| --all-stages]` \| `remove <account>` | [Who has a role in the project](#members-and-invitations). |
| `invitations create --role <role> [--allow-stage <stage>…]` \| `list` \| `revoke <id>` \| `accept` | Links that add a person to the project, and accepting one. |
| `projects list` \| `create <name> [--slug] [--stage <name>] [--target]` \| `link [project]` | Projects; `list` prints your role in each project as a whole; a name that gives no slug (no letter `a`–`z` and no digit) needs `--slug`; `link` writes the marker's `deploy:` inside a workspace, else `.telo/deploy.json`. |
| `targets list` \| `show` \| `enroll <name> [--base-domain <d>]… [--grant <grant>]…` \| `revoke` \| `update <target> …` \| `test` \| `drain <target> [--to <target>] [--no-wait]` \| `undrain <target>` \| `delete <target> [--yes] [--no-wait]` | Machines: `list` shows each one's state (`deleting`, `draining`, `forwarding` while it still answers addresses of applications that run elsewhere, else its status); `enroll` prints the command that installs an agent, with a single-use token; `update` takes `--name`, `--set <path>=<value>`, `--unset <path>`, `--base-domain`, `--default-base-domain` (what new applications get; no existing address changes), `--update automatic\|manual`, `--grant`, `--remove-grant`. `drain` lands nothing new on a target and moves what runs there to `--to` (else the default placement, else the only other target), following the moves until nothing more moves by itself — one line per application, `moved`, `moving (<status>)` or `blocked <code> <message>` — and exits 1 while one is blocked; run again, it tries the blocked ones again; `--no-wait` returns at once, and `show` prints the same lines; once nothing is left it names each DNS record that still leads a forwarded address to the target, with the addresses it leads, and the `delete` to run; `-o json` is `{ ok, target, environments, forwards }`. `undrain` stops it; what moved stays. `delete` has the machine remove everything the control plane put there, its agent included, and follows it until the target is gone — while its agent is connected up to ten minutes, and no longer than a minute after it is not — printing the command to run on a machine that did not answer; a target whose base domains have apps' addresses on several other targets is not deleted, and the refusal prints the `drain` command that hands the domains over; it first names what the machine runs that the control plane does not know, and each forwarded address that still leads to it, and asks, unless `--yes` (with nothing to name it asks nothing; with something and nobody at a terminal it exits 2). `-o json` is `{ ok, target, removed, command }`. `revoke` removes a deleted target at once. |
| `tokens list` \| `create <name> --role <role> [--expires <date\|instant\|<n>d>]` \| `revoke <id>` | Deploy tokens; a made token is the only thing printed on stdout, once. |
| `trusts list` \| `add github [<owner/name>] …` \| `add oidc --issuer <url> --claim <name>=<value>… --role <role> …` \| `remove <id>` | Identity token issuers trusted to deploy with no secret ([Deploy from CI](../docs/deploy/from-ci.md)). |

#### Members and invitations

On a control plane that serves `members`, a member is an account with a role in one project — `viewer`, `deployer` or `admin` — and optionally a limit to stages, which makes them a viewer in every other. `--allow-stage` takes a stage's slug or id and replaces the limit, `--all-stages` lifts it, and `update` leaves what is not given. An account's id (`acc_…`) is what `telo auth status` shows its owner. A member line is `<account>  <name>  <email>  <role>  <stages>`, with the address for the project's admins alone and `(blocked)` for a blocked account.

`invitations create` prints a link, or the token alone where the control plane serves no page for it, on stdout, once; it works once, for 7 days. `invitations accept` asks `Invitation:` (hidden), or reads standard input where it is no terminal, and takes the link or the token. It sends it only to the control plane the token names, which also names the project, so `--project` and `--control-plane` are refused (exit 2). Asked at the terminal, it shows what is offered and asks `[y/N]`; given on standard input, it does not ask. It uses the account sign-in of that control plane alone — `TELO_DEPLOY_TOKEN`, `TELO_DEPLOY_ID_TOKEN` and a kept deploy token are neither sent nor an error — and without one is `ERR_DEPLOY_NOT_SIGNED_IN`. Where a deploy token goes before the account in later commands, it ends by saying so. Text that is no invitation is `ERR_DEPLOY_INVITATION_INVALID`, with nothing sent. `-o json` is `{ ok, controlPlane, project, … }` with `members`, `member`, `invitations`, `token`, `url` and `record`, or `removed` / `revoked`, as the command answers.

#### Where a project or a stage runs

`--target` of `telo deploy`, `projects create`, `stages create`, `stages update` and `stages move` takes a target's id, sent as it is, or the name of one offered to you: for a new project, or in the project. It does not take rights over the host's targets; `telo deploy targets` does. Where several targets could run a new project or stage and none is the default, the refusal `placement_required` names those offered.

#### Moving a stage

`telo deploy stages move <stage> --target <target>` changes where a stage runs and takes its apps there: new apps go to the new target at once, and each app already in the stage serves where it is until it runs there. Addresses do not change. It follows the moves until nothing more moves by itself, prints one line per app (`moved`, `blocked <code> <message>`, or the name alone for one this request did not move), and exits 1 while one is blocked; run again, it tries the blocked ones again. `--no-wait` returns once the move has begun, and Ctrl-C leaves it running. Should the stage's target be drained meanwhile, the stage is on the drain's destination, which the closing lines name. A host that does not serve `stages.move` is refused before anything is sent. `-o json` is `{ ok, controlPlane, project, stage, environments }`.

`tokens create` and `trusts add` are limited to the command's project unless `--all-projects`, and to the stages repeated `--allow-stage` names. A value is never printed: only names reach stdout. Saving a variable, a need, a size or a domain deploys nothing by itself; `--redeploy`, or `Redeploy <stage> now? [y/N]` at a terminal, applies it.

**Credentials**, first found wins: `TELO_DEPLOY_TOKEN`, `TELO_DEPLOY_ID_TOKEN` exchanged at the control plane, then the sign-in `telo auth login` kept in `deploy-credentials.json` (version 1, in telo's per-user state directory beside `credentials.json`): a deploy token, else an account sign-in. An account sign-in is the one made under the control plane's `oauth` entry for `telo-cli`, else its first. `invitations accept` and the share commands use an account sign-in alone. `TELO_DEPLOY_CA_SHA256` pins the control plane's authority where the credential carries none. See [Environment variables](../docs/reference/environment-variables.md#deploying).

A failure is printed on stderr as `error  <message>  <code>` and, under `-o json`, as `{ ok: false, problem: { code, message } }`; it exits 1, a failed rollout included, and a refused invocation exits 2. The codes are in [Diagnostics](../docs/reference/diagnostics.md#deploying).


---

### `telo auth <subcommand>`

Signs this machine in to Telo Cloud with one approval, at the accounts service `TELO_ACCOUNTS_URL` names (default `https://accounts.telo.run`), kept in `credentials.json` in telo's per-user state directory — or to a control plane, kept in `deploy-credentials.json` beside it. `telo login` and `telo logout` are the same commands as `telo auth login` and `telo auth logout`.

- `telo auth login [--device-code]` - Opens the browser on the sign-in page, or prints a code to enter at an address over SSH, on Linux with no display or `BROWSER`, when no browser opens, or with `--device-code`. A new sign-in replaces and revokes the earlier one; when accounts cannot revoke it the login still succeeds with an `ERR_SIGN_IN_REVOKE_FAILED` warning. A failed login is `ERR_SIGN_IN_FAILED` (exit 1). `--runner` was removed: `telo auth login <address>` signs in to a control plane, and is refused with exit 2.
- `telo auth login <sign-in code or address>` - Signs in to a control plane. A sign-in code (`tsc_…`, which `telo-control-plane sign-in` prints on the control plane's machine) is exchanged at the address it carries; an address is asked how it signs in — a deploy token or a sign-in code asked for at the terminal, hidden, or a browser sign-in (an account sign-in, which `telo run --share`, `telo shares` and `telo deploy invitations accept` use) for a host that offers one. The deploy token kept is sent to that address alone. An account sign-in forgets the deploy token kept for the address, which would go before it, and says so; a sign-in that fails changes nothing. Where a control plane lists one `oauth` entry per client, the CLI takes `telo-cli` and uses no sign-in made under another, so one made before the control plane listed it is asked for once. A person's sign-in is named with their account's id (`as octocat, acc_…`). `-o json` writes `{ ok, address, verified, role, principal, expiresAt }`; a failure is one of the `ERR_DEPLOY_*` codes (exit 1).
- `telo auth logout [<address>]` - Without an address, revokes the Cloud sign-in at accounts and forgets it on this machine; exits 1 with `ERR_SIGN_IN_REVOKE_FAILED` when accounts could not revoke it, and `-o json` writes `{ ok, signedIn: false, issuer, problem? }`. With an address, forgets the sign-in to that control plane on this machine and prints the `telo deploy tokens revoke …` command that ends the token itself; `-o json` writes `{ ok, address, signedIn: false }`.
- `telo auth status` - Prints one line per control plane signed in to, each confirmed with it, then `Signed in to <issuer> as <username>` and the covered resources after confirming with accounts; exits 1 when signed out of Cloud or unconfirmed. `-o json` writes `{ ok, signedIn, issuer, account: { sub, username }, resources: { cloud }, verified, problem?, controlPlanes: [{ address, verified, role, principal?, problem? }] }`; `telo auth login -o json` writes the same document for Cloud.

A hub is not signed in to here: `telo auth login` and `logout`, given a hub's address, name the [`telo hub`](#telo-hub-subcommand) command to run, and `telo auth status` adds `Hub sign-ins: telo hub status` on stderr when a hub key is kept.

See [Sharing a local run](../docs/guides/sharing-a-local-run.md#signing-in).


---

### `telo hub <subcommand>`

The API keys this machine holds for hubs. A hub's sign-in is a key its operator issues; several hubs are signed in to side by side, each keeping its own.

- `telo hub login [address]` - Asks for the hub's API key at the terminal, hidden, confirms it with the hub and keeps it. Without an address it signs in to `TELO_HUB_URL`, else `https://telo.sh`, and the prompt names which; `telo-workspace.yaml` is never consulted. Without a terminal it exits 2: set `TELO_HUB_API_KEY` instead.
- `telo hub logout [address]` - Forgets the key on this machine, with no request. It prints the key's public id (`apk_…`), since the key stays valid until the hub's operator revokes it.
- `telo hub status` - Every hub with a key, in `TELO_HUB_API_KEY` or kept, each confirmed with it. An expired or revoked key is shown as a problem and kept.

`TELO_HUB_API_KEY` holds `<address>=<key>` pairs separated by whitespace. A key goes only to the hub at that exact address: the variable's pair for it, else the kept sign-in. An address is `https`, or `http` on this machine, written with no trailing slash. No key is printed, no redirect is followed, and `TELO_EGRESS` applies. Kept keys are in `hub-credentials.json`, in telo's per-user state directory, readable by you alone.

| `-o json` | Document |
| --- | --- |
| `login` | `{ ok, address, verified, principal, keyId, scopes, expiresAt }`; on failure `{ ok: false, address, problem: { code, message } }` |
| `logout` | `{ ok, address, signedIn: false }` |
| `status` | `{ ok, hubs: [{ address, credential, verified, principal, keyId, scopes, expiresAt, problem? }] }`, `credential` `environment` or `sign-in`; when the keys cannot be read, `{ ok: false, hubs: [], problem }` |

A failure exits 1, or 75 when only a hub that did not answer is at fault. The codes are listed under [Hubs](../docs/reference/diagnostics.md#hubs).


---

### `telo shares <subcommand>`

Manage the shares `telo run --share` took on a control plane. Both verbs take `--control-plane <address>` (else `TELO_SHARE_CONTROL_PLANE`, else the only non-loopback control plane this machine holds an account sign-in to, else `https://cp.telo.run`; more than one and none named is `ERR_SHARE_CONTROL_PLANE_AMBIGUOUS`), discover it as `telo deploy` does, refuse one that serves no shares (`ERR_SHARE_CONTROL_PLANE_UNSUPPORTED`) or whose discovery and runner identity disagree (`ERR_SHARE_CONTROL_PLANE_UNRECOGNIZED`) before asking for a credential, and need an account sign-in there (`ERR_SHARE_SIGN_IN_REQUIRED`); at a terminal they offer one first, and `--no-input` refuses instead. `--runner` and `TELO_RUNNER_URL` were removed: each is refused with exit 2, naming `--control-plane`.

- `telo shares list` - Your shares, newest activity first, as a table of `ID`, `NAME`, `APPLICATION`, `CONNECTED` and `LAST ACTIVE`. `-o json` writes `{ ok, shares }`.
- `telo shares delete <id>` - Delete a share; a run holding it ends with `ERR_SHARE_LOST`. Prints `Deleted share <id>`; an unknown, deleted or foreign id is the control plane's `404 not_found`.

A refusal is printed on stderr and exits 1; under `-o json` stdout carries `{ ok: false, code, message }`. See [Sharing a local run](../docs/guides/sharing-a-local-run.md).


---

### `telo env template <manifest>`

Writes every environment variable the application reads as env-file lines, with nothing booted: its `variables:`, `secrets:` and `ports:` entries bound by `env:`, and every need field `telo needs report` lists. Secrets and need fields marked sensitive go to the last entry the workspace's `env.files` marks sensitive (`.env.local` by default), everything else to the last entry that is not (`.env` by default); when the workspace declares no entry of the kind a value needs, the command refuses and names what to add to `env.files`.

```bash
telo env template ./shop             # print both files
telo env template ./shop --write     # add what is missing beside the manifest
```

Each variable is one **commented-out** line, grouped under `# variables`, `# ports`, `# secrets` and `# needs`, with a trailing comment only for what the line does not show — `required` (or `required when <sentence>` for an input only some configurations of the application need, nothing for one none needs), the entry's `description`, and a need field's path:

```
# variables
# BUCKET=                    # required
# TRACK_CRON='*/15 * * * *'
```

Nothing is uncommented: an empty `NAME=` would set the variable to the empty string, and a written default would override a later change to the manifest's `default:`. A value shown is the default the application uses while the variable is unset; a secret's default is never written. A value is quoted so telo's `.env` reader gives it back unchanged, and the trailing comment is dropped by that reader once a line is uncommented.

**Options:**

- `--write` — Add to those files beside the manifest the variables they do not already mention (set or commented out), as one block at the end, creating a file that is missing; a line already there is never changed. Warns when a sensitive file it wrote is not ignored by git.

Under `-o json` without `--write` it writes `{ files: [{ name, text }] }`; with `--write`, the envelope `{ ok, files: [{ path, created, added }] }`. An application the kernel would refuse gets no template, as for `telo needs report`.


---

### `telo cel <subcommand>`

Inspect and evaluate Telo's CEL environment — useful for checking an expression's syntax and result without wiring it into a manifest first.

| Subcommand | What it does |
| --- | --- |
| `functions [manifest]` | Lists the CEL functions and macros available in manifests — and, given a manifest, the module functions it can call. A macro carries `"category": "macro"` and the `receiver` it is written on under `--json` |
| `eval <expression>` | Evaluates an expression — the body of a `!cel` scalar |

```bash
telo cel eval "'a-' + string(1+2)"
# a-3
```

`eval` runs with no manifest loaded, so `variables`, `resources`, `steps` and the rest of the manifest scope are not available; it is for the pure-expression half of CEL.

## Embedding

`import { main } from "@telorun/cli"` runs the CLI on an argument list (`main(["--version"])`); importing the package runs nothing. `@telorun/cli/release-binary` exports the verified download of a published telo release for a platform, cached under the user cache. The CLI is MIT and serves no runner session: to run applications on this machine for an editor, use `telo-studio-server` from [Telo Studio](https://github.com/telorun/platform/blob/main/docs/studio.md), which bundles it.

## Examples

### Simple HTTP Server

Create a file `server.yaml`:

```yaml
kind: Telo.Application
metadata:
  name: Example
  version: 1.0.0
imports:
  Http: oci://ghcr.io/telorun/http-server@<version>
targets:
  - !ref Server
ports:
  http:
    env: PORT
    default: 8080
variables:
  audience:
    env: AUDIENCE
    type: string
    default: World
---
kind: Http.Server
metadata:
  name: Server
listen:
  port: !cel "ports.http"
mounts:
  - path: /api
    mount: !ref HelloApi
---
kind: Http.Api
metadata:
  name: HelloApi
routes:
  - request:
      path: /hello
      method: GET
    handler:
      kind: Telo.Value
      # `bindings:` names a temporary value: computed once, read by bare name
      # wherever this resource's expressions need it.
      bindings:
        who: !cel "variables.audience"
      value:
        message: !cel "'Hello, ' + who + '!'"
        greeted: !cel "who"
    returns:
      - status: 200
        content:
          application/json:
            body:
              message: !cel "result.message"
```

Run it:

```bash
telo server.yaml
```

Access it at `http://localhost:8080/api/hello`

### Watch Mode for Development

```bash
telo --watch ./manifest.yaml
```

In watch mode, each saved change is applied to the running application, replacing only what it changed; the application is built again only when its `Telo.Application` document changed or is affected, a reload failed after it had begun, or nothing is running. This is useful while developing. An application that finishes (a script with no server) runs to completion, its resources are torn down and its exit code is printed, and the session then waits for the next change; a server keeps serving across edits until you press Ctrl+C.

### Remote Manifests

You can run manifests directly from URLs without downloading them:

```bash
telo https://example.com/my-manifest.yaml
```
