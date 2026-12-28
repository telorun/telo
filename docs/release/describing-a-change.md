---
slug: /release/describing-a-change
description: "Every change to a released unit ships a fragment: one file, one body, any number of units. The kind sets the bump level and the changelog section."
---

# Describing a change

Every change to a released unit ships a **fragment**: one file, one body, any
number of units. A fragment only says **what to write in the changelog**. Whether
a unit bumps at all [is not up to it](./reading-a-plan.md#what-decides-a-bump).

Write one with `add`:

```console
$ npx telo-release add --unit core --kind Fixed \
    --body "A stop between started and idle is no longer lost."
```

It writes a file under `.changes/pending/`:

```yaml
# .changes/pending/fixed-a-stop-between-started-and-idle.yaml
units:
  core: Fixed
body: A stop between started and idle is no longer lost.
```

One file, several units, one body, so a cross-cutting change is one fragment
rather than one per unit repeating a sentence. `--unit` repeats for a change that
spans units.

The `kind` drives both the level and the changelog section:

| Kind | Level |
| --- | --- |
| `Added`, `Deprecated` | minor |
| `Fixed`, `Security` | patch |
| `Changed`, `Removed` | major |

`--kind` defaults to `Fixed`.

A project sets the highest bump it allows with `release.maxBump`. A pre-1.0
project sets `minor`, because it intends to stay pre-1.0 and ships a breaking
change as a minor (`Added`, with the break described in the body): a plan that
needs a major is refused (`MAX_BUMP_EXCEEDED`), naming the units and the cause.
A project at 2.x leaves `maxBump` unset.

A polyglot component is addressed by its parent directory (`--unit core`, not
`core/nodejs`). Never write the file by hand: the command serializes the body
safely. A fragment file written before this form existed and naming `modules:`
is still read.
