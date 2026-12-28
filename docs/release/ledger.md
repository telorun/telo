---
slug: /release/ledger
description: "The release ledger records each unit's version and the digest of what was published, so a pull request can be planned without credentials and a registry can be checked against it."
---

# The ledger

`.changes/ledger.yaml` records, per unit, its version and the digest of each
layer **as published**, nested by ecosystem and anchor. A Telo module's entry also records the `registry:` base its digests were taken against. It is what a [plan](./reading-a-plan.md)
compares the tree with.

```yaml
units:
  apps/api:
    version: 2.1.0
    layers:
      npm:
        .: sha256-29b2…
      docker:
        .: sha256-LERt…
  packages/core:
    version: 1.5.0
    layers:
      npm:
        .: sha256-Wr80…
```

A unit declaring a `payload:` records it under the reserved key `payload`, and a
candidate keeps a `candidate: { version, layers }` record beside the final entry.

That is what lets the pull request gate and the publish gate compute **the same
number**. The gate reads the ledger, so it needs no merge base, no shallow-clone
workaround and no credentials.

**The ledger is a cache; the registry is the authority.** A committed digest can
disagree with what is published (a hand edit, an `apply` whose publish then
failed, a push made outside the pipeline), so `telo publish` still reads the registry
and `verify` reconciles the two on demand, per layer through each ecosystem's
read-back. A layer with no read-back (`docker`, a declared `payload`) keeps its
digest and is reported unverifiable. A *missing* entry is not drift: it means
nothing is published, which is the right reading for a new unit.

`verify` compares **the ledger against the registry**, not your working copy
against it. Those are different questions: the working copy differs from what is
published on any commit after a release, which is normal and is what `check`
plans a bump for.

## Seeding it

An empty ledger is a valid state: every unit reads as never-published, so
nothing drifts and only declared fragments and their propagation appear in a
plan. That is correct but blind: the digest half of the system is switched off
until the ledger knows what is out there, and a unit that no fragment ever named
is never planned from its edits. Adopt a project that already has published
things in two steps. First, against the registries:

```console
$ npx telo-release verify --write
```

That records everything a registry can answer for (it is also the repair for a
ledger that has drifted out of step with what is published). Then:

```console
$ npx telo-release baseline
```

`baseline` records, at its current version, every unit that still has no ledger
entry (the ones with no registry read-back, such as an image, a declared payload
or a `pypi` unit with no `registry`, take the digest of the working copy, the same
one `apply` would record) and changes nothing else: no version, changelog,
fragment or tag. A unit that already has an entry is skipped, since an entry
records a publish and overwriting it would hide unreleased drift; naming one with
`--unit <key>` is an error pointing to `verify --write`. A version a registry says
is not published, and a unit at a candidate version, are reported and left without
an entry. `--unit` (repeatable) narrows it and `--dry-run` lists what it would
record. A second run records nothing and exits 0, and `verify --write` keeps what
`baseline` recorded for layers with no read-back.
