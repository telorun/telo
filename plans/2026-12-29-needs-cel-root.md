---
status: draft
priority: medium
depends-on: []
packages: [analyzer, kernel, cli, packages/ide-support, packages/language-server, packages/editor-protocol, modules, examples, starters, apps/hub, docs]
refinement: not-started
---

# A need is read as `needs.<name>`

## Problem

Every block of outside values is read under its own name (`variables.x`, `secrets.x`, `ports.x`), except `needs:`, which is read under `resources`:

```yaml
kind: Telo.Application
metadata: { name: Hello }
needs:
  site:
    kind: Telo.PublicUrl
    optional: true
    parameters: { port: http, primary: true }
    env: { url: PUBLIC_URL }
targets:
  - !ref server
  - invoke: { kind: Telo.OpenUrl }
    inputs: { url: !cel "resources.?site.?url.orValue('http://localhost:' + string(dyn(ports.http)))" }
```

A reader looks for a resource named `site` and finds none. An authoring agent writes `needs.site.url`, following the other blocks, and is refused.

The shared root also gives wrong results, because a need is settled before the first resource exists and a resource's reading is not:

- **A false refusal.** An import cannot be configured from a need. This is `CEL_UNKNOWN_IDENTIFIER`, "evaluated before any resource exists", although the need's value already exists; `secrets.token` in the same place is accepted:

  ```yaml
  imports:
    Mailer:
      source: ./mailer
      variables: { baseUrl: !cel "string(resources.site.url)" }
  ```

- **One expression, two rules.** `resources.x != null` in an `!if` is legal when `x` is an optional need and `BRANCH_UNDECIDABLE` when it is an ordinary resource. The expression does not show which.

## Constraints

None.

## Surface

**Added**

- `needs` — CEL root: `needs.<name>.<field>` reads an entry of the module's own `needs:` block.
- `NEED_READ_UNDER_RESOURCES` — warning on a need read as `resources.<need>`; `telo migrate` rewrites it.

**Changed**

- `resources` — CEL root: no longer holds the module's needs.
- `variables:` / `secrets:` of an `imports:` entry — their expressions may read `needs`.
- `CEL_UNKNOWN_FIELD` — for `resources.<need>` names `needs.<need>`, and for `needs.<resource>` names `resources.<resource>`.
- `telo needs report -o json` — `reportVersion` is `2`; a need's key in `dimensions` and `requiredWhen` is `needs.<need path>`.
- `telo module manifest --json`, the deploy contract's `inputs`, the editor protocol's contract, `Kernel.Starting` and the `(when …)` labels and `data.configurations` of `telo check` — the same key change.
- `Telo.CelEnvironment` — may not declare a binding named `needs`.

**Removed**

- `resources.<need>` as a current spelling — rewritten at load.

## Vocabulary

+1 −0

- **`needs`** (CEL root)
  - **Need:** the `Mailer` import above. It cannot be written today: the need's value exists, but the only root it is read under is withheld there.
  - **Existing vocabulary:** `resources` could admit needs by name in import inputs. That is one more per-name exception inside a root that otherwise means "published by an instance".
  - **A module:** cannot bind a CEL root.
  - **Widening an existing term:** `variables` would have to hold structured, typed fields and share names with declared variables.
  - **Replacing one:** `resources` is still needed for resources and a library's `resources:` inputs.
  - **Future uses:** choosing what an import is given by a need's presence:

    ```yaml
    imports:
      Store:
        source: ./store
        variables: { shared: !cel "needs.database != null" }
    ```

  - **Editor:** completion lists the module's needs after `needs.` and the need type's fields after the name; hover shows the field's type and description; go-to-definition and rename reach the `needs:` entry. The generic typed-root completion and hover supply the first two. Definition and rename need the root added to the readers that treat a need as a resource today.

## Impact

**Performance:** none at run time. At load, a module declaring needs pays one scan of its expressions; a module declaring none pays nothing.
**Complexity:** one migration selector and one operation that reach inside CEL, kept in both the Node and Rust halves. In exchange, `resources` loses its need special cases.

## Solution

**A declared block is read under its own name.** GitHub Actions reads its `needs`, `secrets`, `vars` and `inputs` contexts this way. The example becomes:

```yaml
targets:
  - !ref server
  - invoke: { kind: Telo.OpenUrl }
    inputs: { url: !cel "needs.?site.?url.orValue('http://localhost:' + string(dyn(ports.http)))" }
```

**What `needs` holds.** Exactly the entries of the reading module's own `needs:` block, whether supplied from the environment, whole, or field by field at the import. It is closed: an undeclared name or field is `CEL_UNKNOWN_FIELD`. An optional need is nullable, and an unguarded read is `CEL_NULLABLE_ACCESS`.

**What stays under `resources`.** Resources the module declares, a fulfilment it writes (a document it creates), and a library's `resources:` inputs (live instances).

**Declarations do not change.** Needs keep the module's one namespace: `!ref site` works as before, and a need sharing a name with a resource, import alias or kind is still `DUPLICATE_RESOURCE_NAME`.

**Scope.**

- `needs` is in scope wherever `variables` is: resource fields, `!if` / `!switch` conditions, template bodies, handler contexts and boot targets.
- It is newly readable in an import's `variables:` and `secrets:`, in applications and libraries. When that value decides a choice inside the library, the need's presence is a dimension there, as an optional secret's is.
- It is withheld where `secrets` is: delegated fields and stored documents.
- A template body reads the needs of the module that defines the kind. No `with:` member or body entry can hide a need.

**Sensitive fields.** A sensitive need field passed to an import's input is treated exactly as `secrets.<x>` passed there. No rule is added.

**Dimension keys.** A need's key is `needs.` and its path: `needs.databaseAccess`, `needs.Orders.databaseAccess`, `needs.databaseAccess.url.scheme`. An optional `resources:` input of a library keeps `resources.<input>`. The need's `path` in the report and every `TELO_NEED_*` variable are unchanged. Versions the hub already stores keep their old keys and stay readable, since each carries its own `dimensions`.

**Old manifests keep loading.** A core migration rewrites `resources.<need>` to `needs.<need>` before CEL is compiled, using the need names of the module that owns the file. Partials get their owner's names.

- **Rewritten**, in every tag that holds CEL, in partials, inline declarations and template bodies: `resources.site`, `resources.?site`, `resources["site"]`, `resources[?"site"]`, and `"site" in resources`, inside `has(…)` too.
- **Left alone:** a computed index; `resources` bound as a local by a comprehension or `cel.bind`; a kind's `examples`; and any read in a document that declares a `with:` member or body entry under the need's name, where the name may mean that one.
- **Reported** only in the entry module's own files, as `NEED_READ_UNDER_RESOURCES`. Every other diagnostic inside a rewritten expression still points at the text as written.
- **The entry stays data.** Migrations gain a selector for reads of one CEL root whose member is a key of a named block of the module document, and an operation renaming that root. Only core entries may use them. The Rust analyzer gets the same selector, operation and entry, checked by shared vectors. The Rust kernel refuses `needs:` and does not change.

## Decisions

- **`needs` is the only current spelling.** Keeping both roots would leave two spellings of one value in completion, rename and report keys forever.
- **Not a hint alone.** A message explaining why the expected spelling is wrong would leave the import refusal and the two `!if` rules in place.
- **Replacing a need with a local fulfilment changes its reads.** They move from `needs.x` to `resources.x`, because the module now creates the value in init order. `!ref` uses do not change, and `telo check` names each read.
- **An ambiguous document is not guessed at.** Where a nested declaration shares a need's name, an old read that meant the need becomes `CEL_UNKNOWN_FIELD` and is fixed by hand, in a published library as well. Guessing could silently read a different value.
- **`reportVersion: 2`.** Fields may be added within a version but not change meaning, and the keys do.

## Verify

- The example with `needs.?site.?url` passes `telo check`. It opens `PUBLIC_URL` when that is set and localhost when it is not.
- `needs.typo` is `CEL_UNKNOWN_FIELD` listing only needs; `needs.server` names `resources.server`; `needs.site.url` on an optional need is `CEL_NULLABLE_ACCESS`.
- The `Mailer` import with `!cel "string(needs.site.url)"` passes `telo check` and boots with the URL; `resources.server.x` there is still refused.
- An import passing `needs.database != null` to a library variable that decides an `!if` is checked in both configurations.
- `telo check` and the kernel agree on every refusal above.
- A library reading `resources.<need>` in a partial, an inline declaration, an `!interpolate` hole, an optional read and a literal index loads in a consumer with no warning. Checked as the entry, it gives one warning per read; after `telo migrate` it gives none and only those reads changed.
- A template body entry named like a need keeps its `resources.<name>` reads after `telo migrate`.
- A type error inside a rewritten expression is reported at the column the author wrote.
- `telo needs report -o json` prints `reportVersion: 2` and `needs.…` keys, and `Kernel.Starting` and the `telo check` labels print the same keys. A library's optional `resources:` input still prints `resources.<input>`.
- Replacing a need with a fulfilment without editing its readers fails at each one, naming `resources.<name>`.
- Node and Rust give the same rewrite and warning for every shared vector.

## Bookkeeping

- **Manifests:** `telo migrate` over every in-repo manifest, example, starter and fixture reading a need, then `telo release floor`.
- **Docs:** the guides on declaring needs, providing needs and choosing by configuration; the need-type and consuming-needs pages; the diagnostics reference; the manifest-migrations guide; the specs on application arguments and the deploy contract; the editor protocol README; the CLI README; the hub guides; the root, analyzer, migrations, kernel and CLI `CLAUDE.md` files.
- **Authoring primer:** the new root, and its statement that `ports` is never in scope in an import's inputs, which is wrong for an application declaring ports.
- **Ledger:** no entry; this is a spelling, not a new feature.
- **Fragments:** `Added`, stating the new spelling, the automatic rewrite, and the report's new version and keys.
- **Platform:** `telorun/platform` must accept `reportVersion: 2` and `needs.` keys, in the change that moves its telo pin past this release.
