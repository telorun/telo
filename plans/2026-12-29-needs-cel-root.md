---
status: done
priority: medium
depends-on: []
packages: [analyzer, kernel, cli, packages/ide-support, ide/vscode, modules, examples, benchmarks, apps/hub, docs]
refinement: ready
---

# A need is read as `needs.<name>`

## Problem

Every block of outside values is read under its own name (`variables.x`, `secrets.x`, `ports.x`), except `needs:`, which is read under `resources`. This newsletter links to its own public address, and passes that address to a library writing the mail footer:

```yaml
kind: Telo.Application
metadata: { name: Newsletter }
ports: { http: { env: PORT, default: 8080, protocol: http } }
needs:
  site: { kind: Telo.PublicUrl, optional: true, parameters: { port: http } }
imports:
  Http: oci://ghcr.io/telorun/http-server@0.53.0#sha256-X-fi8H1PDLCIhoQomoRrCSQ79DkSvgCkcwXPCG0XrrE
  Console: oci://ghcr.io/telorun/console@0.21.1#sha256-3fBRm5z2vX1e3VODt_0E7d2xMgvP0eOPa5kmGByIcbo
  Mailer:
    source: ./mailer
    variables:
      linked: !cel "resources.site != null"
      baseUrl: !cel "resources.site != null ? string(resources.site.url) : ''"
targets:
  - !ref server
  - name: footer
    invoke: !ref Mailer.footer
  - invoke: { kind: Console.WriteLine }
    inputs: { output: !cel "steps.footer.result" }
  - invoke: { kind: Telo.OpenUrl }
    inputs: { url: !cel "resources.site != null ? resources.site.url : resources.server.status.localUrl" }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
openapi: { info: { title: Newsletter, version: 1.0.0 } }
mounts:
  - { path: /, mount: { kind: Http.Reference } }
```

```yaml
# mailer/telo.yaml
kind: Telo.Library
metadata: { name: Mailer }
variables:
  linked: { type: boolean, default: false }
  baseUrl: { type: string, default: "" }
exports: { resources: [footer] }
---
kind: Telo.Value
metadata: { name: footer }
value: !if
  if: !cel "variables.linked"
  then: !interpolate "Unsubscribe: ${{ variables.baseUrl }}/unsubscribe"
  else: Reply STOP to unsubscribe.
```

A reader looks for a resource named `site` and finds none. An authoring agent writes `needs.site.url`, following the other blocks, and is refused.

The shared root also gives wrong results, because a need is settled before the first resource exists and a resource's reading is not:

- **A false refusal.** Both `Mailer` inputs above are `CEL_UNKNOWN_IDENTIFIER`, "evaluated before any resource exists", although the need's value already exists; `secrets.token` in the same place is accepted.
- **One expression, two rules.** `resources.x != null` in an `!if` is legal when `x` is an optional need and `BRANCH_UNDECIDABLE` when it is an ordinary resource. The expression does not show which.

## Constraints

None.

## Surface

**Added**

- `needs` — CEL root: `needs.<name>.<field>` reads an entry of the module's own `needs:` block.

**Changed**

- `resources` — CEL root: no longer holds the module's needs.
- `variables:` / `secrets:` of an `imports:` entry — their expressions may read `needs`.
- `CEL_UNKNOWN_FIELD` — for `resources.<need>` names `needs.<need>`. For `needs.<resource>` it names `resources.<resource>` where `resources` is readable, and elsewhere says why it is not.
- `CEL_UNKNOWN_IDENTIFIER` — for `resources.<need>` in an import's `variables:` / `secrets:` names `needs.<need>`.
- `BRANCH_UNDECIDABLE` — for `resources.<need>`, in a condition or in an import value a library's choice reads, names `needs.<need>` and `needs.<need> != null`; also raised for it in a template body's condition. Its list of what a choice may read gives `needs.<name> != null` for an optional need and `resources.<name> != null` for an optional resource input. Reported at `imports.<Alias>.needs.<need>.<field>` for a computed supply, once and labelled with the configurations needing it, where a choice that is reached depends on it: an exported declaration's, or one in a template body some declaration runs, at any depth. No longer raised for a literal one, nor for a computed one no reached choice needs; the same holds for `variables:` and `secrets:`.
- `NEED_OPTIONAL_REFERENCED`, `CALLABLE_DEFINITION_INVALID`, `ERR_REF_UNRESOLVED` — where their text advises reading a need, it names `needs.<need>`.
- `BINDING_NAME_RESERVED` — also refuses a binding named `needs`.
- `Telo.CelEnvironment` — a `context` entry named `needs` is `SCHEMA_VIOLATION`, as `secrets` is.
- `needs.<need path>` — the dimension key of a need, in place of `resources.<need path>`: in `telo needs report -o json`, `telo module manifest --json`, `telo describe`, the deploy contract's `inputs` and `needs`, the configurations the editor lists, `Kernel.Starting`, and the `(when …)` labels and `data.configurations` of `telo check`.

**Removed**

- `resources.<need>` — refused, naming `needs.<need>`.

## Vocabulary

+1 −0

- **`needs`** (CEL root)
  - **Need:** the `Mailer` import above. It cannot be written today: the need's value exists, but the only root it is read under is withheld there.
  - **Existing vocabulary:** `resources` could admit needs by name in import inputs. That is one more per-name exception inside a root that otherwise means "published by an instance".
  - **A module:** cannot bind a CEL root.
  - **Widening an existing term:** `variables` would have to hold structured, typed fields and share names with declared variables.
  - **Replacing one:** `resources` is still needed for resources and a library's `resources:` inputs.
  - **Future uses:** handing an import a host value the application was given, here a directory that outlives a restart:

    ```yaml
    kind: Telo.Application
    metadata: { name: Archive }
    needs:
      data: { kind: Telo.DurableDirectory }
    imports:
      Store:
        source: ./store
        variables: { directory: !cel "needs.data.path" }
    targets:
      - invoke: !ref Store.compact
    ```

  - **Editor:** completion lists the module's needs after `needs.` and the need type's fields after the name; hover shows the field's type and description. The generic typed-root completion and hover supply both. Go-to-definition jumps from `needs` to the block and from `needs.site` to its entry, by adding the root to the reader that does this for `variables`, `secrets` and `ports`. The VS Code grammar colours `needs` like those roots. Rename does not offer a need.

## Impact

**Performance:** None.
**Complexity:** one reader that words the "is a need" hint, called by the field check and the choice check. In exchange, `resources` loses its need special cases.

## Solution

**A declared block is read under its own name.** GitHub Actions reads its `needs`, `secrets`, `vars` and `inputs` contexts this way. The library does not change; the application becomes:

```yaml
kind: Telo.Application
metadata: { name: Newsletter }
ports: { http: { env: PORT, default: 8080, protocol: http } }
needs:
  site: { kind: Telo.PublicUrl, optional: true, parameters: { port: http } }
imports:
  Http: oci://ghcr.io/telorun/http-server@0.53.0#sha256-X-fi8H1PDLCIhoQomoRrCSQ79DkSvgCkcwXPCG0XrrE
  Console: oci://ghcr.io/telorun/console@0.21.1#sha256-3fBRm5z2vX1e3VODt_0E7d2xMgvP0eOPa5kmGByIcbo
  Mailer:
    source: ./mailer
    variables:
      linked: !cel "needs.site != null"
      baseUrl: !cel "needs.site != null ? string(needs.site.url) : ''"
targets:
  - !ref server
  - name: footer
    invoke: !ref Mailer.footer
  - invoke: { kind: Console.WriteLine }
    inputs: { output: !cel "steps.footer.result" }
  - invoke: { kind: Telo.OpenUrl }
    inputs: { url: !cel "needs.site != null ? needs.site.url : resources.server.status.localUrl" }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
openapi: { info: { title: Newsletter, version: 1.0.0 } }
mounts:
  - { path: /, mount: { kind: Http.Reference } }
```

**What `needs` holds.** Exactly the entries of the reading module's own `needs:` block, whether supplied from the environment, whole, or field by field at the import. It is closed: an undeclared name or field is `CEL_UNKNOWN_FIELD`. An optional need is nullable, and an unguarded read is `CEL_NULLABLE_ACCESS`.

**What stays under `resources`.** Resources the module declares, a fulfilment it writes (a document it creates), and a library's `resources:` inputs (live instances).

**Declarations do not change.** Needs keep the module's one namespace: `!ref site` works as before, and a need sharing a name with a resource, import alias or kind is still `DUPLICATE_RESOURCE_NAME`.

**Scope.**

- `needs` is in scope wherever `variables` is: resource fields, `!if` / `!switch` conditions, template bodies, handler contexts and boot targets.
- It is newly readable in an import's `variables:` and `secrets:`, in applications and libraries. When that value decides a choice inside the library, the need's presence is a dimension there, as an optional secret's is.
- It is withheld where `secrets` is: delegated fields and stored documents.
- A template body reads the needs of the module that defines the kind. No `with:` member or body entry can hide a need, and `resources.<name>` there always means the member or entry.
- Whatever an import supplies for a need is a binding, read by the same rule as its `variables:` / `secrets:` binding in every choice the importer's analysis holds: a template body's, and an exported declaration's. A computed one is a value not known: a choice settled without it is decided, and only one depending on it is refused.
- The Rust half does not change: its analyzer checks no CEL root, and its kernel refuses `needs:`.

**Sensitive fields.** A sensitive need field passed to an import's input is treated exactly as `secrets.<x>` passed there. No rule is added. Here a library passes its own need, a generated key, to a library that asks for a plain secret:

```yaml
kind: Telo.Application
metadata: { name: Shop }
imports:
  Accounts: ./accounts
targets:
  - invoke: !ref Accounts.seal
    inputs: { text: visitor-1 }
```

```yaml
# accounts/telo.yaml
kind: Telo.Library
metadata: { name: Accounts }
needs:
  cookieKey: { kind: Telo.GeneratedSecretKey, parameters: { bytes: 32, encoding: base64url } }
imports:
  Session: { source: ./session, secrets: { signingKey: !cel "needs.cookieKey.key" } }
exports: { resources: [Session.seal] }
```

```yaml
# accounts/session/telo.yaml
kind: Telo.Library
metadata: { name: Session }
secrets: { signingKey: { type: string } }
exports: { resources: [seal] }
---
kind: Telo.Value
metadata: { name: seal }
inputType:
  kind: Telo.JsonSchema
  schema: { type: object, properties: { text: { type: string } }, required: [text], additionalProperties: false }
value: !cel "hmac('sha256', secrets.signingKey, inputs.text)"
```

**The old spelling is refused, with the new one named.** A complete application holding each mistake:

```yaml
kind: Telo.Application
metadata: { name: Broken }
ports: { http: { env: PORT, default: 8080, protocol: http } }
needs:
  site: { kind: Telo.PublicUrl, optional: true, parameters: { port: http } }
imports:
  Mailer:
    source: ./mailer
    variables: { linked: true, baseUrl: !cel "string(resources.site.url)" }
targets:
  - !ref greeting
  - invoke: { kind: Telo.OpenUrl }
    inputs: { url: !cel "resources.site.url" }
  - invoke: { kind: Telo.OpenUrl }
    inputs: { url: !cel "needs.site.url" }
  - invoke: { kind: Telo.OpenUrl }
    inputs: { url: !cel "needs.greeting" }
  - !if
    if: !cel "resources.site != null"
    then: { invoke: !ref greeting }
---
kind: Telo.Value
metadata: { name: greeting }
value: Hello
```

```console
$ telo check ./broken.yaml
broken.yaml:9:46  error  Telo.Import/Mailer: !cel: 'resources' is not available here: an import's variables and secrets are configuration, evaluated before any resource exists; 'site' is a need — write 'needs.site'  CEL_UNKNOWN_IDENTIFIER
broken.yaml:13:25  error  Telo.Application/Broken: !cel: 'resources.site' is not defined: 'site' is a need — write 'needs.site'  CEL_UNKNOWN_FIELD
broken.yaml:15:25  error  Telo.Application/Broken: !cel: 'needs.site' may be null — guard it (e.g. 'needs.site != null && …' or 'needs.site == null ? … : needs.site.url') before accessing '.url'  CEL_NULLABLE_ACCESS
broken.yaml:17:25  error  Telo.Application/Broken: !cel: 'needs.greeting' is not defined: 'greeting' is a resource — write 'resources.greeting'  CEL_UNKNOWN_FIELD
broken.yaml:19:14  error  Telo.Application/Broken: The condition of '!if' is decided before boot, but it reads 'resources.site', and 'site' is a need — write 'needs.site' ('needs.site != null' tests its presence). A choice reads only literals, 'module.<field>', a call to a module function written in CEL, the whole value of a 'variables:' entry declared 'enum', 'const' or 'type: boolean', a member its declaration binds to an 'enum' or 'const' argument, an input's presence ('… != null', for an entry declaring 'default: null'), the presence of an optional need ('needs.<name> != null') or resource input ('resources.<name> != null'), or a member its need type's field binds to an 'enum' or 'const' argument.  BRANCH_UNDECIDABLE

5 errors
```

The hint has one reader, used by the field check and the choice check. It works from the expression, so it covers `.?site`, `["site"]`, `has(…)` and deeper reads, and stays silent where `needs` is not readable or a template body's own entry has the name.

- An import value that a library's choice reads, such as `linked` in the Problem, gets both `CEL_UNKNOWN_IDENTIFIER` and `BRANCH_UNDECIDABLE`, each naming `needs.site`; one edit clears both.
- In a template body, a null test on an unknown `resources.<name>` passes today and silently takes the absent branch. For a need's name, the library's own check refuses it.

A message advises `resources.<name>` only where `resources` is readable. In an import's inputs it repeats that site's own refusal, so `needs.greeting` there is `CEL_UNKNOWN_FIELD`: "'needs.greeting' is not defined: 'greeting' is a resource, and 'resources' is not available here: an import's variables and secrets are configuration, evaluated before any resource exists; pass the value through a variable of the importing module".

**The name is reserved**, as `secrets` is:

```yaml
kind: Telo.Library
metadata: { name: Menus }
imports: { Console: oci://ghcr.io/telorun/console@0.21.1#sha256-3fBRm5z2vX1e3VODt_0E7d2xMgvP0eOPa5kmGByIcbo }
exports: { kinds: [Announcement] }
---
kind: Telo.Definition
metadata: { name: Announcement }
extends: Telo.Operation
schema:
  type: object
  properties: { lines: { type: array, items: { type: string } } }
  required: [lines]
  additionalProperties: false
resources:
  - kind: Telo.Sequence
    metadata: { name: printLines }
    steps:
      - !for-each
        in: !cel "self.lines"
        as: needs
        emit: { invoke: { kind: Console.WriteLine }, inputs: { output: !cel "needs.value" } }
invoke: !ref printLines
---
kind: Telo.CelEnvironment
metadata: { name: Browser }
context:
  type: object
  properties: { row: { type: object }, needs: { type: object } }
```

```console
$ telo check ./menus.yaml
menus.yaml:20:13  error  Telo.Definition/Announcement: A '!for-each' binds 'needs', but 'needs' is a name CEL reads in every expression here. Name the binding with 'as:', choosing a name nothing in scope already reads.  BINDING_NAME_RESERVED
menus.yaml:28:47  error  Telo.CelEnvironment/Browser: /context/properties/needs is not allowed here  SCHEMA_VIOLATION

2 errors
```

**Dimension keys.** A need's key is `needs.` and its path: `needs.databaseAccess`, `needs.Orders.databaseAccess`, `needs.databaseAccess.url.scheme`. An optional `resources:` input of a library keeps `resources.<input>`. The need's `path` in the report and every `TELO_NEED_*` variable are unchanged.

A key is a label compared only with the `dimensions` of its own document, and its spelling may differ between telo releases. The providing-needs guide and the application-arguments spec state this. So `reportVersion` stays `1`, the deploy contract keeps generations `1` and `2`, and versions the hub already stores stay readable.

An application that keeps its notes on disk only where it has no public address:

```yaml
kind: Telo.Application
metadata: { name: Notes }
ports: { http: { env: PORT, default: 8080, protocol: http } }
needs:
  site: { kind: Telo.PublicUrl, optional: true, parameters: { port: http }, env: { url: PUBLIC_URL } }
  data: { kind: Telo.DurableDirectory }
targets:
  - !if
    if: !cel "needs.site == null"
    then: { invoke: { kind: Telo.Value, value: !cel "string(needs.data.path)" } }
```

`telo needs report ./notes.yaml -o json` changes in two strings, `resources.site` before and `needs.site` after:

```json
{
  "reportVersion": 1,
  "dimensions": [
    {
      "key": "needs.site",
      "values": ["present", "absent"],
      "env": ["PUBLIC_URL", "TELO_HOST_PUBLIC_URL_TEMPLATE", "TELO_HOST_PUBLIC_URL_SECONDARY_TEMPLATE"]
    }
  ],
  "needs": [
    {
      "path": "site",
      "declaredBy": "./notes.yaml",
      "type": { "module": "Telo", "name": "PublicUrl" },
      "version": null,
      "features": [],
      "parameters": { "port": "http" },
      "optional": true,
      "required": false,
      "fields": { "url": { "env": "PUBLIC_URL", "envSource": "bound", "required": true, "sensitive": false } }
    },
    {
      "path": "data",
      "declaredBy": "./notes.yaml",
      "type": { "module": "Telo", "name": "DurableDirectory" },
      "version": null,
      "features": [],
      "parameters": { "size": "1Gi", "access": "single-writer" },
      "optional": false,
      "required": true,
      "requiredWhen": [{ "needs.site": "absent" }],
      "fields": { "path": { "env": "TELO_NEED_DATA__PATH", "envSource": "derived", "required": true, "sensitive": false } }
    }
  ],
  "applications": []
}
```

## Decisions

- **`needs` is the only spelling.** Keeping both roots would leave two spellings of one value in completion and report keys forever.
- **Not a hint alone.** A message explaining why the expected spelling is wrong would leave the import refusal and the two `!if` rules in place.
- **No migration at load.** A rewrite would have to understand CEL scoping, need names, partials and shadowing, in Node and Rust, for one rename. It would still miss an untagged `"${{ resources.site.url }}"` and every document where a nested declaration shares the need's name. The cost is that a published module reading its needs the old way breaks once: `crawl-sqlite` and `playwright-local` are republished, and their users run `telo upgrade`.
- **Replacing a need with a local fulfilment changes its reads.** They move from `needs.x` to `resources.x`, because the module now creates the value in init order. `!ref` uses do not change, and `telo check` refuses each read at its own line. A read in an import's `variables:` / `secrets:` has no `resources` spelling: the value goes through a variable of the importing module, or the library declares a need and the import supplies it with `!ref`.
- **No rename in the editor.** Renaming a need also changes its `TELO_NEED_*` variables and breaks importers' `needs:` maps, which lie outside the workspace.

## Verify

- `Newsletter` passes `telo check`. With `TELO_NEED_SITE__URL` set it prints the unsubscribe link and opens that address; without it, it prints the reply line and opens localhost.
- An error placed in either branch of the library's `!if` is reported at the library's line under `(when needs.site is present)` or `(when needs.site is absent)`, beside the library's own `(when variables.linked is …)`.
- `Broken` gives exactly the five diagnostics above. `resources.?site`, `resources["site"]`, `has(resources.site)`, and the same read in an `!interpolate`, a partial, an inline declaration and a template body are refused the same way.
- The Problem's `Newsletter` gives `CEL_UNKNOWN_IDENTIFIER` and `BRANCH_UNDECIDABLE` at `linked`, both naming `needs.site`; writing `needs.site != null` clears both.
- In an `!if` and an `!switch`, each spelling of the old read gives exactly one `BRANCH_UNDECIDABLE` naming `needs.site != null`. In a template body's `!if` it is refused by the library's own check, with no consumer.
- `resources.nope != null` in a condition keeps today's reason with no hint, and `resources.<optional resource input> != null` stays accepted.
- `needs.typo` is `CEL_UNKNOWN_FIELD` listing only needs. `resources.server.status.localUrl` in an import's `variables:` is still refused.
- `telo check` and the kernel agree on every refusal above.
- A template body entry named like a need is read as `resources.<name>` with no finding.
- `Menus` gives exactly the two diagnostics above.
- `Shop` passes `telo check`, boots with `TELO_NEED_ACCOUNTS__COOKIE_KEY__KEY` or a host secret seed, and the key appears in no log or trace.
- A `!ref` to an optional need outside an `!if`, and a choice reading a resource, are refused in words naming `needs.<need>`.
- `telo needs report -o json` on `Notes` prints the document above. `Kernel.Starting`, `telo describe` and the `telo check` labels print the same keys. A library's optional `resources:` input still prints `resources.<input>`.
- A hub page for a version stored with `resources.…` keys shows the same "required when" sentence as before.
- Replacing a need with a fulfilment without editing its readers fails at each one: a resource field is told to write `resources.<name>`, and an import's input is told that `resources` is not available there. An import that supplies the library's need with `!ref` needs no edit.
- An application pinned to the previous `crawl-sqlite` gets a `telo check` warning at the import and fails at start; after `telo upgrade` it starts.
- A library imported twice, with `url: "postgres://…"` and `url: "sqlite://…"`, decides each import's choices by its own literal, in a template body and in an exported declaration; a fulfilment handed over with `!ref` decides like a literal. A library finding in the `postgres` branch is not reported at a `sqlite` import, and `telo needs report` lists no dimension for the need.
- `url: !interpolate "sqlite://${{ variables.host }}/y"` gives exactly one `BRANCH_UNDECIDABLE`, at `imports.Lib.needs.db.url`, and the run fails with it. With the choice private to the library it passes and runs.
- With a body choosing by `self.flag && needs.db.url.scheme == 'postgres'` (either operand first, or the second in a nested `!if`), a computed `url` passes `telo check` and runs for an instance with `flag: false`, and is refused once at the import for one with `flag: true`.
- `url: !cel "secrets.databaseUrl"` makes `secrets.databaseUrl.scheme` the only dimension. A supply behind `!if` takes each option's branch, its findings labelled by the importer's variable. A supplied optional need is present even where its field is computed.
- In the editor, `needs.` completes and hovers, go-to-definition on `needs.site` reaches its entry from a partial too, rename there makes no edit, and `needs` is coloured like `variables`.

## Bookkeeping

- **Manifests:** every in-repo module, example, fixture, benchmark and conformance vector reading a need is rewritten by hand, then `telo release floor` measures `crawl-sqlite` and `playwright-local`.
- **Docs:** the guides on declaring needs, providing needs and choosing by configuration; the guides listing the CEL roots (references and CEL, composing behaviour, logging, tracing); the consuming-needs, need-type and library-resource-inputs pages; the diagnostics reference; the application-arguments spec; the host-routing page of `http-server`; the CLI README; the hub guides on building UI and designing a library; the root, analyzer, kernel, CLI and examples `CLAUDE.md` files.
- **Declaring-a-need guide:** in its section on writing the fulfilment yourself, the limit above, recommending a library `needs:` entry over a `variables:` input for a value that may be either a need or a fulfilment.
- **Authoring primer:** the new root in place of each `resources.<need>`, and its statement that `ports` is never in scope in an import's inputs, which is wrong for an application declaring ports.
- **Ledger:** no entry; this is a spelling, not a new feature.
- **Fragments:** `Added`, stating the break: write `needs.<name>` instead of `resources.<name>`, and run `telo upgrade` for imported modules that declare needs.
- **Platform:** before release, confirm nothing in `telorun/platform` matches the `resources.` prefix of a dimension key.
