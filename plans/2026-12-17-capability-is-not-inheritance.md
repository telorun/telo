---
status: done
priority: medium
depends-on: []
packages: [analyzer, kernel, sdk, packages/ide-support, apps/authoring-agent]
refinement: not-started
---

# Capability is not inheritance

## Problem

A kind's `capability:` names the lifecycle role a kernel drives it through (`Telo.Invocable`, `Telo.Service`, …). `extends:` names the kind it specializes. The guides say the two never mix: a capability "names the lifecycle role only … no code path reads a capability as an inheritance edge".

The analyzer's kind registry does read it as one. A kind with `capability: Telo.Invocable` is stored as a child of `Telo.Invocable`, which is stored as a child of `Telo.Executable`, in the same index that holds `extends:`. Every reader that asks "which kinds extend X" — the slot check, the creation answer, referrer and resource rules, peer binding, the kernel's `passes` guard — therefore treats every kind of a role as a subtype of the role.

Consequences a manifest author can hit today:

- The kernel and the analyzer disagree. The kernel's zone acceptance walks `extends:` only, so a zone requirement that names a role is accepted for different kinds by `telo check` and `telo run`.
- A kind written as `capability: Telo.Service` with `extends: Telo.Executable` is accepted at both a Service slot and an Executable slot, although its role is `Telo.Service`.
- A future change to what a role accepts cannot be made without also changing what inheritance means, because the two share one edge. The follow-up that gives UI components a role of their own would run into this.

## Constraints

None.

## Surface

**Added**

None.

**Changed**

- `REFERENCE_KIND_MISMATCH` and `INVALID_REFERENCE` at a slot that names a role — the message names the candidate's capability and the capabilities the slot takes (for example "`Telo.Executable` takes a kind whose capability is `Telo.Invocable` or `Telo.Runnable`") instead of listing every implementation. Messages at slots that name an ordinary kind are unchanged.
- A zone requirement that names a role — the kernel accepts the same entry kinds as `telo check`.
- `extends: Telo.Executable` with no `capability:` — the kind has no role, so a slot naming a role or `Telo.Executable` no longer accepts it.

**Removed**

None.

## Vocabulary

+0 −0

Nothing is added to the built-in vocabulary. `capability:` and `extends:` keep their meaning.

## Impact

- **Performance:** None on a hot path. The role-player and acceptance answers are built once per registration and cached until the next one, linear in the size of the answer.
- **Complexity:** the registry holds two relations instead of one edge type shared by both, and one acceptance rule is read by every reader instead of each walking the index its own way. The kernel's separate `extends`-only zone walk goes away.

## Solution

### The two relations

- **Subtyping** is the `extends:` chain and nothing else. The index holds `extends:` edges only; every kind has at most one parent.
- **Role** is a kind's effective capability: its own `capability:`, else the nearest one along its `extends:` chain. A role is decided as soon as any capability is found on the resolved part of the chain. `telo check` refuses a chain that declares two different ones (`EXTENDS_CAPABILITY_MISMATCH`); the kernel has no guard of its own, so a mismatched kind in an imported library still runs.
- **The role hierarchy** is read from the closed roster alone, never from the registry. `Telo.Executable` is not a role and not declarable; its sub-roles are `Telo.Invocable` and `Telo.Runnable`. No other roster entry has a parent or children. "Roles under R" is R itself (when R is a role) plus every roster entry whose roster chain reaches R, so `Telo.Executable` covers `Telo.Invocable` and `Telo.Runnable`, and every other role covers only itself.

So `capability:` adds no subtype edge, while `extends:` may name a built-in role, whose entry then sits on the chain and gives the kind that role. `Telo.Executable` declares no capability, so extending it gives none.

### One acceptance rule

"Candidate K is assignable to constraint C" is one predicate, shared by every reader:

- **C names a role or `Telo.Executable`:** K is accepted when K's role is among the roles under C and K is not C itself. That includes ordinary abstracts that carry a role and every concrete kind. An abstract that carries a `capability:` takes part only through its role; its subtypes join the set because they inherit the role, not because they extend it.
- **C is an ordinary abstract:** K is accepted when C is on K's `extends:` chain. C's own capability plays no part: a kind with the same role that does not extend C is rejected, as today.
- **C is a concrete kind:** K is accepted when K is C, or C is on K's `extends:` chain.

Unchanged: a library's `resources:` stand-in is satisfied by identity at an abstract slot, and `ABSTRACT_KIND_INSTANTIATED` still refuses an abstract declared as a resource.

**Leniency.** The "ancestry fully resolved" test walks `extends:` only. A candidate the registry never saw is accepted. For an ordinary constraint, a candidate whose chain is unresolved is accepted. For a role constraint, a candidate is accepted only when no capability was found and its chain is unresolved; a declared capability is a verdict even with a missing parent.

**The one query splits into three.**

- *Subtypes* — nominal only; used where a schema cache is released.
- *Role players* — kinds whose role is among the roles under R, built from "role → kinds that declare it" and the subtype index, cached until the next registration.
- *Assignable kinds* — the acceptance set, built from the two above.

Readers that move to assignable kinds: the slot check and its mismatch message, the accepted set and the creation answer (assignable minus abstracts, the same filter as today), the implementations list of an abstract-instantiation refusal, referrer-rule and resource-rule kind matching, peer binding, zone acceptance in the analyzer **and** the kernel, the kernel's `passes` guard, and the editor's expansion of a role into its leaf capabilities (now read from the roster).

### `extends:` naming a role

It stays legal. `extends: Telo.Invocable` alone gives the kind that role, so a role slot and a step's `invoke:` accept it. `extends: Telo.Executable` alone gives no role: role slots refuse the kind, while a step's `invoke:`, which has its own rule, still accepts it. `extends: Telo.Template` alone gives the role of the built-in documents, which neither accepts.

### Does any manifest change meaning

No manifest in the repo changes. No authored `extends:` names a role apart from one example in the kernel's resource-reference doc, and no `referrer:`, `zone:` or `reachable` filter names one. Every kind whose capability and `extends:` chain disagree is already refused by `telo check`. For other manifests the two relations give the same answers except in three cases:

1. A `capability:` beside `extends: Telo.Executable` (`capability: Telo.Service`) — no longer accepted at an executable slot.
2. `extends: Telo.Executable` with no `capability:` — no longer accepted at an executable slot.
3. Partial context: a candidate with a declared capability that does not fit a role slot, whose parent is not loaded, becomes a mismatch instead of a lenient accept.

Studio's step-slot picker lists the same kinds before and after this plan. Which kinds belong in it is the separate follow-up about UI components' capability.

### Polyglot and kernel

The Rust analyzer stores `extends:` edges only plus the declared-role index, and gains the subtype, role-player and assignable queries. The Rust kernel already refuses every `extends:` after analysis. The Node kernel replaces its zone `extends`-walk with the analyzer's predicate and reads assignable kinds in the `passes` guard. `telo release floor` has nothing to measure: the grammar is unchanged.

### Documentation

The analyzer guide (the roster paragraph, the `Telo.Executable` paragraph and the `capability` bullet), the kernel guide's "Capability governs wiring" line, the root guide's Capabilities section (a kind's role is its capability or the nearest along `extends:`), the kind-inheritance doc, the kernel's inheritance and resource-reference docs, a comment in the SDK types, and the authoring agent's primer (the closed-roster paragraph, and `Telo.Executable` described as a slot constraint that accepts any kind whose capability is `Telo.Invocable` or `Telo.Runnable`). The hub's library-design guide states neither model and is unchanged. One `Added` fragment each for the analyzer and the kernel states what changes, and a `Fixed` one covers the authoring agent.

## Verify

1. **Unit, both analyzers:** a kind with only `capability: Telo.Invocable` has no parent; the subtypes of `Telo.Invocable` exclude it and the assignable kinds of `Telo.Executable` include it; the assignable kinds of an ordinary abstract equal its `extends:` subtree exactly; a kind with only `extends: Telo.Invocable` has that role; `capability: Telo.Service` with `extends: Telo.Executable` is not assignable to `Telo.Executable`. The same rows pass in Node and Rust.
2. **No behaviour change:** every existing module test and check-conformance vector passes; the only edited expectations are the reworded messages at role-constrained slots; Studio's step-slot picker lists the same kinds before and after.
3. **Capability conformance:** a `slots` section (each roster entry → the roles it accepts), run by every runner whose runtime gives a slot or zone verdict — the Node analyzer, the Rust analyzer and the Node kernel's zone matching. The Rust kernel gives neither, so it runs no `slots` (the runner list in the vectors' README).
4. **Manifest tests:** a kind with only `extends: Telo.Invocable` is accepted at an executable slot and a step's `invoke:`, and runs. In the check/run agreement suite, `capability: Telo.Service` with `extends: Telo.Executable` at an executable slot is `REFERENCE_KIND_MISMATCH` from `telo check`, and `telo run` refuses with it.
5. **Zones:** a zone requirement naming a role is accepted for the same entry kinds by the analyzer and the kernel, pinned by a kernel zone unit test.
6. **Source sweep:** no reader outside the ancestry module walks a capability as an edge.
