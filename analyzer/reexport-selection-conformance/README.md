# Re-export selection conformance vectors

What a `Telo.Library` re-exports through the imports it marks `reexport: true`, frozen as data: every analyzer and every kernel reads the same selection off a loaded graph, so each answers every vector identically.

## The rule

A *contract* of the library is a module declaring an abstract on the `extends` chain of a selected kind. The *selection* starts with the library's own concrete kinds and grows until nothing more joins; a contract's concrete kind joins by one of three steps, each asking whether one kind *is or extends* another:

1. **operation** — it has a single-valued reference slot (reached through properties only, no list item, no map value) whose declared kind is a contract kind a selected kind is or extends; a `Telo.*` kind never counts;
2. **closed variant** — it extends a contract abstract that types a reference slot of a selected kind, and no kind of the library extends that abstract;
3. **zone** — one of its zone requirements (at the schema root or a top-level field) names a kind a selected kind is or extends; a requirement naming no kind never counts.

A kind's slots and zone requirements are its own and its ancestors'. Its slots also include those inside every named shape its schema reaches through a non-local `$ref` (or a `!ref <Shape>` where a schema belongs), transitively, each slot's kind read in the shape's own module; a slot is single-valued only when its whole path, through every shape, is. This one reading serves the three steps and what is brought.

Re-exported, under the marked import whose target declares each and only where that module exports it:

- every selected kind;
- every concrete kind a selected kind's slot declares, and in turn every concrete kind the slots of one so brought declare, while the kind brought is a marked import's, until nothing more is added;
- every named shape or instance a selected or brought kind's document names — a `$ref` or `!ref` in its own or an ancestor's `schema`, `status` and template bodies (`resources`, `invoke`, `run`, `provide`, `mount`, `targets`; a `!ref` to a resource the template itself declares names that resource), and its `inputType` / `outputType` / `params` / `returns` as the nearest kind on its chain declares them;
- every instance a marked import's module declares whose kind is selected or brought, whether or not that kind is exported;
- then, transitively, every shape or instance a brought one names in its own document (`$ref` or `!ref`).

Abstracts and a contract's other kinds are never brought.

A computed name already exported — by an own kind, a written `exports` entry or an earlier marked import — is a duplicate, reported at the later import. A written `<Alias>.<Name>` entry that is the computed entry itself is no duplicate: the computed one is dropped.

## Format

`vectors/<id>/` is one vector:

- `telo.yaml` — the library under test. Every module it imports sits beside it under the vector's own directory, imported by relative path; nothing is fetched.
- `expected.json` — `{ "entries": [ … ], "duplicates": [ … ] }`:
  - each entry `{ list, name, alias, owner }`: `list` is `kinds` or `resources`, `alias` the marked import it comes through, `owner` the declaring module's name. Ordered by the marked imports' `imports:` order, kinds before resources, then by name in code-point order;
  - each duplicate `{ entry, first }`: `entry` the refused computed entry, `first` what took the name — `{ by: "own", owner }`, `{ by: "entry", owner, index, entry }` (a written entry of the same list, `entry` its text), or `{ by: "import", owner, alias }` — in the same order as the entries.

## Vectors

- `operation` — a single-valued slot brings its kind, with the shapes it names (a contract's `!ref` and a `$ref`); a list slot, a capability-typed slot, an unrelated kind and an unexported shape bring nothing.
- `closed-variant`, `closed-variant-own-variant` — the contract's variants of an abstract the library's slot takes, brought only while the library declares none of its own.
- `zone` — a requirement at the schema root and one at a field bring their kinds; a kindless one brings nothing.
- `two-hops` — the trail's slot brings a plan extending another contract's abstract, which makes that module a contract and brings its zone-requiring kind; a kind whose slot takes the workflow joins in turn; a kind sharing a module and nothing else is not brought.
- `nested-shapes` — a shape names a second, which names a third: all three come with the kind; a named shape its owner does not export and an exported one nothing names stay out.
- `shape-slots` — slots inside the shapes a kind takes, two shapes deep, bring a concrete kind and make an abstract's variants closed; a slot inside a shape a list holds is no single-valued slot; a kind nothing reaches stays out.
- `bring-closure` — a kind brought through a slot brings the kind its own slot declares, and each brings the shapes its document names.
- `template-names` — a `!ref` in a template body brings the shape it names; one naming the template's own resource brings nothing.
- `ready-instances` — a contract's instance of a kind selected as a closed variant comes along though that kind is not exported; an instance of a kind nothing reaches stays out.
- `collision` — an own kind, a written entry and an earlier marked import each holding a computed name.
- `empty` — a marked import that is no contract brings nothing.

## Runners

- `analyzer/nodejs/tests/reexport-selection-conformance.test.ts` — the Node analyzer's reader, `libraryReexports`.
- `analyzer/rust/tests/reexport_selection_conformance.rs` — the Rust analyzer's reader, `library_reexports`, which the Rust kernel reads too.
