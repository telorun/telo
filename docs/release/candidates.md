---
slug: /release/candidates
description: "telo release apply --candidate versions each planned unit <final>-rc.<k> and consumes no fragment, so the final release is planned later from the same change notes."
---

# Release candidates

A candidate publishes what is about to be released under a prerelease version, so
it can be installed and tried before the final. It consumes no change note, so
the final is planned later from the same ones.

```console
$ npx telo-release apply --candidate
✓  apps/worker  0.9.1 → 0.9.2-rc.1
✓  packages/client  1.4.3 → 1.5.0-rc.1
✓  packages/core  1.4.3 → 1.5.0-rc.1
✓  apps/api  2.0.4 → 2.1.0-rc.1
   apps/worker/package.json
   packages/client/package.json
   packages/core/package.json
   apps/api/package.json
   .changes/ledger.yaml
```

`apply --candidate[=<id>]` versions each planned unit `<final>-<id>.<k>` (default
id `rc`) and consumes no fragment, so a plain `apply` later plans the final from
the final entries plus every pending fragment and removes the candidate records.
`k` is per unit, shared within a group, and rises only when what the unit ships
differs from its last candidate or a unit it depends on moves, so the next
candidate republishes only what moved. There is no state file: whether a release
is a candidate is the caller's, per call.

Publish candidates under a dist-tag named by the id (`rc`) and leave `latest`
alone, so consumers who do not ask for a prerelease never see one.
