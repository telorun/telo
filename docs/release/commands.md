---
slug: /release/commands
description: "Every telo release command: add, status, check, apply, tag, order, verify, baseline and adopt, with their options, markdown output and tag formats."
---

# Release commands

`telo-release` (from `@telorun/release`) and `telo release` are one command tree.
`telo release` adds Telo modules as an ecosystem, plus the
[commands only Telo has](./modules.md#commands-for-modules).

```console
$ npx telo-release add        # write a fragment describing a change
$ npx telo-release status     # what would bump, and why
$ npx telo-release check      # the same computation, with an exit code
$ npx telo-release order      # one row per unit and anchor, in publish order
$ npx telo-release apply      # write versions, changelogs and the ledger
$ npx telo-release apply --candidate   # version each planned unit <final>-rc.<k>
$ npx telo-release tag        # tag each unit apply moved, by its tag format
$ npx telo-release verify     # reconcile the ledger against the registries
$ npx telo-release baseline   # record units with no ledger entry, bumping nothing
$ npx telo-release adopt changesets    # one-time import of a changesets setup
```

A command line the parser refuses (an unknown command or option, a missing
argument, a value outside its choices) runs nothing and exits 2.

| Option | Meaning |
| --- | --- |
| `-o json` | Machine output, on every command. |
| `-o markdown` | The plan as a document, on `status`, `check` and `apply` ([below](#markdown-output)). |
| `--base <ref>` | The git ref the changed-files reading diffs against, by default `origin/main`. It only decides whether a changelog entry is requested. |
| `--carried-by <ref>` | Drop every pending fragment that ref already carries. |
| `--registry <oci://host/org>` | `telo release` only: publish destination base for modules whose anchor and `release.ecosystems.telo` name none. |

## add

`add --unit <path> --kind <Kind> --body "…"` writes a fragment. See
[Describing a change](./describing-a-change.md).

## status

`status` prints the plan with its attribution. See
[Reading a plan](./reading-a-plan.md).

## check

**`check` does not fail because a payload moved.** Under a toolchain bump every
unit's digest moves; demanding sixty hand-written fragments for that would be a tax
on nobody's behalf. It fails when no consistent plan can be formed:

- a fragment naming a unit that does not exist (`FRAGMENT_UNKNOWN_UNIT`),
- a bump above `maxBump` (`MAX_BUMP_EXCEEDED`),
- a unit whose version locations, the `package.json`, `Cargo.toml`,
  `pyproject.toml`, `Chart.yaml` or `telo.yaml` of each anchor, disagree
  (`UNIT_VERSION_MISMATCH`),
- a version that disagrees with its ledger entry,
- digests taken against a different registry base,
- a destination collision or an anchor with none (`DESTINATION_COLLISION`,
  `NO_DESTINATION_KNOWN`).

It *warns* (`CHANGELOG_ENTRY_REQUESTED`) when any unit's own files changed and no
fragment names it; the unit still releases as an unattributed patch. Modules add
[checks of their own](./modules.md#what-check-adds-for-modules).

## order

`order -o json` emits `{ key, ecosystem?, path, version, destination?, group?, tag }`
per unit and anchor, a dependency before its dependents; `path` is the directory
to publish from. A publish script walks it and dispatches each row on its
`ecosystem`.

## apply

`apply` writes the new version into every anchor of each planned unit
(`package.json`; `Cargo.toml` and its `Cargo.lock` entry; a chart's `version` and
`appVersion`; `pyproject.toml`'s `project.version` and the `uv.lock`, `poetry.lock`
and `pdm.lock` entries recording it; a module's `telo.yaml`), prepends an entry to
the `CHANGELOG.md` of each unit a fragment names, records in the ledger the digests of what will actually
be published, and deletes the fragments it consumed. Version rewriting is a
byte-splice over the author's own text, so a bump lands as a one-line diff rather
than a re-serialized file.

A crate also has its entry moved in the `Cargo.lock` that records it: its own,
else the nearest one above it. A lockfile left behind still names the version the
crate had, so every `cargo --locked` invocation has to re-resolve, which means
reaching the network, which `--locked` forbids: the build fails on whichever
machine runs a locked cargo command before an unlocked one has silently repaired
the file.

`--candidate[=<id>]` plans [release candidates](./candidates.md), and `--date
<YYYY-MM-DD>` sets the date of the changelog entries.

## Markdown output

`-o markdown` on `status`, `check` and `apply` prints the plan as a CommonMark
document on stdout, so a pipeline can use it as a release pull request body or as
release notes with no renderer of its own; it is written only when the command
succeeds, and any other command refuses the format. Units with changelog entries
come first, each under a level-2 heading with its key and `<from> → <to>`, the
level and reasons, the release group and its tag, and its entries under level-3
kind headings exactly as `CHANGELOG.md` shows them; the units with no entry follow
in one closing section. Nothing is cut unless you pass `--max-length <n>`, the
most Unicode code points the document may hold. The first of these stages that
fits is printed: the full document; the no-entry section as one paragraph; that
plus every entry cut to a computed length; every unit as one paragraph with no
entries; one sentence with the counts. A plan that fits in none exits 1, naming
the shortest length its document can take. `--max-length` without `-o markdown`
is a usage error.

## Tags

`tag` tags the commit it runs at, for each unit the last `apply` moved (candidates
included), with the unit's **tag format** rendered at its new version. Run it on
the release commit and push the tags before anything publishes. `--dry-run` lists
the tags without creating them. The format is text with the placeholders `{key}`
(the unit's path), `{name}` (its short label) and `{version}`; it must contain
`{version}`.

```yaml
release:
  tagFormat: "{name}/{version}"
  units:
    - path: apps/web
    - { path: apps/api, tagFormat: "api-v{version}" }
```

- The default is `{key}@{version}` (`engine@0.136.0`), and `v{version}` for the
  unit at the workspace root, since `.@1.0.0` is not a legal git ref.
- `release.tagFormat` sets the workspace's format, and a unit entry's own
  `tagFormat` wins over it.
- `name` on a unit entry is a label only `{name}` reads, defaulting to the last
  segment of the unit's key; the root unit has none, so a `{name}` format there
  needs one. Nothing addresses a unit by `name`.
- A format with no `{version}`, an unknown placeholder or a stray brace is refused
  when the marker is read (`WORKSPACE_TAG_INVALID`); `{name}` on a unit with no
  name, or a tag git refuses, when the units are resolved
  (`WORKSPACE_TAG_INVALID`); and two units whose formats could render the same tag
  (`{name}{version}` over units named `a` and `a1`) are refused before any tag
  exists (`WORKSPACE_TAG_COLLISION`).
- The ledger, never a tag, is what the planner reads, so changing a format replans
  nothing and only shapes future tags.
- Read a tag from the `tag` field of the `status`, `check`, `apply` or `order`
  JSON instead of formatting it yourself; a package's links name that tag
  (`blob/<tag>/…`).

## verify and baseline

`verify` compares the [ledger](./ledger.md) with the registries, and `--write`
re-records it from what they serve. `baseline` records units that have no ledger
entry yet. Both are how a project [adopts the ledger](./ledger.md#seeding-it).

## adopt changesets

`adopt changesets` converts a changesets setup once: it writes a `release.units`
entry per package, turns `fixed` groups into `release.groups` and `ignore` into
`!` entries, converts each pending change file into a fragment (`major`, `minor`
and `patch` become `Changed`, `Added` and `Fixed`), records the published npm
content in the ledger, refuses `linked` groups, deletes `.changeset/`, and lists
the CI steps and dependencies it left for you to rewrite.
