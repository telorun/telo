# Changelog

## 0.6.0 - 2027-01-02
### Added
* A workspace key holding a list of strings can refuse single entries (`itemRefusal`), reported as `WORKSPACE_INVALID_VALUE` at the entry.

## 0.5.3 - 2026-12-29
### Fixed
* The package README's link to the versioning and releases guide opens the guide.
* The published JavaScript holds no comment and is ASCII, so Node keeps it in memory at one byte per character; type declarations keep their documentation.

## 0.5.0 - 2026-12-13
### Added
* A Helm chart's `dependencies[]` entry whose `repository` is `file://<relative dir>` leading to another chart anchor is an import edge, and `apply` (final and candidate) rewrites its plain `version` to that chart's new version, keeping the operator (`=`, `~`, `^`, `>=`); a compound range is left as written, as a cargo path dependency's requirement is. The chart's evidence vendors such dependencies offline into a scratch copy, ignoring the working copy's own `charts/` and `Chart.lock`, so a clean checkout digests the same bytes as a stale one. Helm evidence refuses a scratch directory or a Chart.lock it cannot remove rather than ignoring the failure.
### Fixed
* A plan with `continueCandidates` judges a unit whose version is a candidate against its recorded candidate, continuing that unit's own series, so a settled candidate is not planned; and a candidate's number rises when a unit it imports or whose version it holds moves in the same plan, so `apply --candidate` run again plans nothing.
### Security
* serde_json is updated to 1.0.157, fixing RUSTSEC-2026-0649 (a RawValue read from a map skipped JSON validation) and RUSTSEC-2026-0650 (a crafted RawValue could bypass the nesting limit and overflow the stack).

## 0.4.0 - 2026-12-05
### Added
* The marker schema gains a mapping key type, read by the host that declares the block, so a block can hold a map under free keys.

## 0.3.3 - 2026-11-24
### Fixed
* A bundle whose inlined files include another unit's version file is planned whenever that unit moves, as a payload holding its version, so a bundle embedding a sibling's version is released with it instead of in a follow-up release.
* The pypi simple-index page scan runs in linear time, so a registry page of unclosed anchors can no longer stall a release.
* Trailing-slash trimming of registry URLs and unit keys, and the tag stripping of a PyPI index page, no longer use regular expressions that can run slowly on adversarial input; behaviour is unchanged.
### Security
* The ledger evidence the planner collects per ecosystem and anchor, and the ledger file it reads and writes, are held in prototype-less containers, so an anchor named `__proto__` is plain data and round-trips through the ledger.

## 0.3.2 - 2026-11-23
### Fixed
* A unit's payload files, which the version-location rule reads, are the workspace files its payload is derived from: those it holds and those an adapter reports it reads into itself.

## 0.3.1 - 2026-11-22
### Security
* Refreshed locked dependency versions within their declared ranges, as part of a workspace-wide refresh that clears known security advisories.

## 0.3.0 - 2026-11-19
### Added
* `baseline [--unit <key>…] [--dry-run]` records the current state of every unit with no ledger entry without bumping anything, so a repository that already has published things can adopt `release` with `verify --write` then `baseline`; units with an entry are skipped and unpublished or candidate units are reported.
* `-o markdown` on `status`, `check` and `apply` prints the plan as a CommonMark document for a release PR or release notes, and `--max-length <n>` fits it to `n` code points in stated stages, refusing when none fits. A multi-line changelog entry now keeps its continuation lines indented, so a list or code block stays inside its item.
* Tag formats: `release.tagFormat` and a unit entry's own `tagFormat` (placeholders `{key}`, `{name}`, `{version}`; default `{key}@{version}`, `v{version}` for the root unit) set the tag `release tag` creates, and a unit entry's `name` is the label `{name}` reads. A bad format or a collision between two units' tags is refused (`WORKSPACE_TAG_INVALID`, `WORKSPACE_TAG_COLLISION`), and every unit in the JSON of `status`, `check` and `apply` and every `order` row carries its rendered `tag`.
* The `pypi` ecosystem: a directory with a `pyproject.toml` whose `[project]` carries `name` is an anchor, versioned from `project.version`, digested from the sdist its `[build-system]` backend builds through PEP 517, read back from an optional simple-API `registry`, and linked to sibling projects through uv, Poetry, PDM and Hatch path dependencies, with `apply` moving the linked requirement and the `uv.lock`, `poetry.lock` and `pdm.lock` entries. `version: pyproject.toml` and TOML pointers such as `/tool/poetry/version` also work on a unit with no ecosystem.
* `WORKSPACE_UNIT_PAYLOAD_EMPTY` names each anchor's reason and says to declare `payload:` beside `ecosystem:` or exclude the unit, and `WORKSPACE_UNIT_VERSION_UNRESOLVED` shows both `version: <file>` and `version: { file, pointer }`. An ecosystem hook `afterStamp` receives a journal callback, and an apply refuses a file that exists but cannot be read instead of recording it as absent.
### Fixed
* The browser-safety check of the release planner's main entry now words its refusal of an in-repository package as one @telorun/release must not depend on, instead of calling the package not MIT.

## 0.2.0 - 2026-11-15
### Added
* `@telorun/release` gains a Node-only `./node` entry and a `telo-release` bin: the whole `release` command tree (`add --unit`, `status`, `order`, `check`, `apply [--candidate[=<id>]]`, `verify [--write]`, `tag`, `adopt changesets`) over the `npm`, `cargo`, `docker` and `helm` ecosystems, each layer digested as a file set — the package manager's `pack` output (npm, pnpm, yarn classic and berry, bun; a packed `workspace:` / `catalog:` range is refused), `cargo package --list`, a Docker build context less its ignore file with the Dockerfile and ignore file always in it, and the chart `helm package` builds — plus a declared `payload:` (patterns or a `{ command }`), `metafile:` inline edges, and read-back from the npm registry, crates.io and an OCI chart registry. An ecosystem's settings are written at an anchor (`ecosystem: { docker: { ".": { context: ., name: web } } }`) or for every anchor under the new `release.ecosystems` block (`telo` and `helm` take `registry`, `docker` takes `registry`, `name` and `context`); a setting written flat on an entry, `release.registry` and `release.modules` are refused naming where each went, and an anchor that publishes with no registry is `NO_DESTINATION_KNOWN`. `order` emits one row per unit and package (`{ key, ecosystem, path, version, destination, group, imports }`), `status` / `check` / `apply` report their plan under `units`, `tag` tags `<unit>@<version>` for what the last committed apply moved, and `apply` writes each unit's `CHANGELOG.md` at its directory. `telo release` is that tree with the `telo` ecosystem registered, its `floor`, `stage` and `imports` subcommands and `requires:` checks kept, and `apply` rewriting `requires: telo: ">=unreleased"` to the surface the telo line is planned at; `telo release add --module` is now `--unit`.
* The release planner is its own MIT package, `@telorun/release`, with a browser-safe entry holding the whole release model: release units listed in `telo-workspace.yaml` under `release.units` (string-or-object entries, `!` excludes, last match wins), each shipping through the ecosystems it lists — a name, an order-free set, or a map of ecosystem to the anchor directories inside the unit holding that ecosystem's package — with `version`, `payload`, `metafile`, `versionFiles`, `ignore` and `maxBump` per entry, and `groups` and `maxBump` beside them. It ships the `npm`, `cargo`, `docker` and `helm` ecosystems' recognition and version files, resolves each unit's version from a declared `version:` or the one anchor that keeps one (`WORKSPACE_UNIT_VERSION_UNRESOLVED` otherwise), refuses an ecosystem no adapter serves (`WORKSPACE_ECOSYSTEM_UNAVAILABLE`), an anchor that is no literal directory in the unit or holds no package (`WORKSPACE_ANCHOR_INVALID`), one package claimed by two units (`WORKSPACE_ANCHOR_CLAIMED`), a unit left with no layer (`WORKSPACE_UNIT_PAYLOAD_EMPTY`) and a key none of an entry's ecosystems reads (`WORKSPACE_UNKNOWN_KEY`). The planner bumps a unit when its layers' digests move from the ledger, at the level its fragments, import edges, inline edges and the version locations of other units inside its payload give it; a group releases every member at one version, a level above `maxBump` is refused (`MAX_BUMP_EXCEEDED`, replacing the fixed rejection of `Changed` / `Removed`), locations that disagree are `UNIT_VERSION_MISMATCH`, and a candidate plan versions units `<final>-<id>.<k>` beside an untouched final entry. The ledger nests layers by ecosystem and anchor (`telo: { ".": … }`, `npm: { nodejs: … }`, `payload:`) and still reads the module ledger shape; fragments name `units:` and still read `modules:`; a changelog started under another heading becomes `# Changelog`. `release.modules` and `release.registry` are refused naming `release.units`: a module is now an entry listing `ecosystem: telo` with its `registry:`, an image module one listing `[telo, docker]`, and a module's npm and Cargo packages are found from its controller locators and `sources:` crates rather than fixed `nodejs/` and `rust/` subpaths.
### Fixed
* A crate's layer reads a `license-file` or `readme` its manifest names outside the crate from where it is, as `cargo package` does, instead of refusing it as missing.
* An npm layer digests the packed `package.json` with each dependency map in name order: pnpm writes the workspace ranges it resolves in the order its resolution finishes, so the same package packed twice could digest differently and be planned again.
* `apply` now moves a dependent crate's `version` requirement on a path dependency it bumps, keeping its operator, so a candidate of a crate others name with a requirement still resolves; and an apply that fails after it began stamping — a version file, a host hook, or the reading the ledger is recorded from — restores every file it wrote and records no ledger. A host's `check` gate now receives the plan the gate formed.
* On Windows, packing an npm package for its evidence starts the package manager through `cmd.exe`, every argument quoted: `npm`, `pnpm`, `yarn` and `bun` are `.cmd` shims there, which no spawn finds without a shell, so `telo-release status` and every command reading npm evidence failed to start the manager on Windows.
