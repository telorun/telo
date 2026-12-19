# @telorun/editor-protocol

The contract between an **editor host** (VS Code, telo studio, any LSP client)
and a **telo language-server engine** — the part of the conversation LSP itself
does not define. An editor edits a module against one chosen telo version; that
version's engine produces every diagnostic and language feature, and the host
supplies everything the engine cannot do itself: files, imports, the hub.

This README is the specification. The TypeScript types in `src/index.ts` and
[`editor-protocol-schema.json`](./editor-protocol-schema.json) (for hosts written
in other languages) are its projections; the package has no dependencies.

## The engine

Telo `X` publishes its engine as `@telorun/language-server@X`: one
self-contained ES module, `dist/language-server.mjs`, with no imports. Its
`package.json` declares `teloEditorProtocol`, the protocol generation the engine
speaks — a host offers only versions whose generation it speaks.

The module exports one entry:

```ts
serve(port: { postMessage(message): void; addEventListener("message", (event) => void): void }): void
```

`port` carries **LSP JSON-RPC message objects** (not framed text) in both
directions; the engine reads each message from `event.data`. A Web Worker scope,
a `MessagePort` and a Node `parentPort` adapted to `addEventListener` all fit.
The host loads the module into a worker, calls `serve(self)` there, and speaks
LSP to the worker.

**The engine performs no I/O of its own** — no `fetch`, no filesystem. Every
byte it reads arrives through the `telo/*` requests below, which is what lets one
build run in a browser, a desktop app and an extension host alike, and what
leaves transports, credentials, caches and integrity checks with the host.

## Handshake

The host sends a standard `initialize`. The engine answers:

- `serverInfo: { name: "telo", version: "<identity>" }` — the engine's
  **identity**. The published package reports `X`, the telo version the engine
  implements (the surface generation `requires: telo:` ranges are written
  against) and exactly the version of the `@telorun/language-server` package it
  was published as. Every other build — a development checkout, a main-branch
  deployment — reports `X+unreleased`, `X` being the version the tree records (read from
  the tree alone, never from a release plan; only a package's own pack embeds
  exactly `X`): it implements `X` but is not the published `X`, so it never
  shares an identity with a published engine. An engine published as a release
  candidate reports `X.Y.Z-rc.N`, and a checkout recording one
  `X.Y.Z-rc.N+unreleased`; hosts read their precedence as `X.Y.Z`. A host orders
  identities and tests them against `requires: telo:` intervals by semver
  precedence (build metadata ignored), and tells engines apart by the whole
  string.
- `capabilities.experimental.telo.protocol: 3` — the generation it speaks.
- `capabilities.experimental.telo.viewModel: true` — the engine serves the
  [engine-served requests](#engine-served-requests-host--engine) and sends
  [`telo/viewModelChanged`](#teloviewmodelchanged-engine--host-notification).
  Absent, a host sends neither request.
- `capabilities.experimental.telo.kindSchema: true` — the engine serves
  [`telo/kindSchema`](#telokindschema) and gives each kind of a view model's
  `moduleGraph` its `schemaDigest`. Absent, a host reads kind schemas itself.
- The standard capabilities it serves: full text sync, completion, hover,
  definition, rename with `prepareRename`, signature help, `semanticTokens/full`
  (the legend is in the capabilities), `codeAction` (quick fixes),
  `codeLens`, and `workspace/executeCommand` for the commands below.

A host verifies every handshake: `serverInfo.name` is `telo`, the protocol is a
generation the host speaks, and an engine the host downloaded as version `X`
reports exactly `X`. An engine failing any of these is refused, not run.

The engine reads the client's `workspace.codeLens.refreshSupport`,
`workspace.semanticTokens.refreshSupport` and
`workspace.didChangeWatchedFiles.dynamicRegistration` capabilities; with the
last it registers a watcher for `**/*.yaml` and re-analyses what a changed file
feeds.

## URIs

Documents are `file:` URIs; a remote module is named by its import source as
written (`oci://host/repo@1.2.0`, `https://…`). One `file:` location has many
spellings, so the protocol fixes **one canonical form** and identity is
equality of canonical forms:

- there is no query and no fragment;
- a local file has an empty authority (`file:///…`; `file://localhost/…` is the
  same location), and a file on a UNC share has the share's host as its
  authority, ASCII-lowercased and percent-encoded like a path segment —
  `\\ServerA\share\x` is `file://servera/share/x`, and the four-slash
  spelling `file:////ServerA/share/x` folds to that same form;
- the path is its UTF-8 bytes, each percent-encoded except the unreserved
  characters `A–Z a–z 0–9 - . _ ~` and `/`, with uppercase hex digits —
  `My Project (copy)` is `My%20Project%20%28copy%29`;
- a local Windows drive is written `/<lowercase letter>%3A/` — `C:\Users\u` is
  `file:///c%3A/Users/u`; the drive rule does not apply under a UNC host.

An engine emits every `file:` URI in canonical form. A host compares URIs only
by their canonical forms — a document the editor opened under another spelling
of the same location is the same document — and does not rewrite the URIs in
the messages it passes along.

## Host-served requests (engine → host)

A relative path is resolved against the **directory of the file** its `base`
names.

| Method | Params | Result |
| --- | --- | --- |
| `telo/read` | `{ uri }` | `{ uri, text }` — the text and the **canonical** location it was read from: a directory resolves to its `telo.yaml` (`TELO_MODULE_FILENAME`), an `oci://` tag to the reference the host resolved — or `null` when nothing exists at `uri`. |
| `telo/exists` | `{ base, relative }` | `boolean` — whether a file or directory exists there. |
| `telo/listDirectory` | `{ uri }` | `[{ name, kind }]`, or `null` when `uri` names nothing or a file. `kind` is `file`, `directory`, `symlink` or `other`, read without following links — a symbolic link is `symlink` whatever it points at. |
| `telo/hub/searchRefs` | `{ query }` | `[{ ref, latestVersion, description? }]` — refs the configured hub matches `query` against. |
| `telo/hub/listVersions` | `{ ref }` | `[{ version, integrity? }]`, newest first; `[]` for a ref the hub does not track. |

Any other failure — an unreachable registry, a hub that did not answer, a
permission error — is a **JSON-RPC error** carrying its reason, never a silent
`null`: the engine reports it (a load failure becomes a diagnostic; a failed hub
lookup is logged through `window/logMessage` and, where a user asked for it,
shown). Hub lookups feed completion and upgrade lenses only.

The engine expands `include:` globs itself, by walking `telo/listDirectory`
from the including file's directory — collecting `file` entries and descending
into `directory` ones, never through a link, as the kernel does — so a host
serves directories, never patterns, and every host matches a glob exactly as the
kernel does. `telo/read` and `telo/exists` do follow links.

Remote modules are read through `telo/read` like any document: the host owns
the transport (`oci://`, `https://`, a manifest cache) and any integrity check.
A candidate version an import upgrade considers is read as its versioned ref
(`oci://host/repo@1.3.0`).

## `telo/requirements` (engine → host notification)

Sent after each analysis of an **owner module** — a `telo.yaml`, or a manifest
analysed standalone:

```json
{
  "owner": "file:///ws/app/telo.yaml",
  "documents": ["file:///ws/app/telo.yaml", "file:///ws/app/routes.yaml"],
  "ranges": [
    { "module": "file:///ws/app/telo.yaml", "text": ">=0.100.0",
      "interval": { "min": { "version": "0.100.0", "inclusive": true } } },
    { "module": "oci://ghcr.io/telorun/sql@0.25.0", "text": ">=0.90.0 <0.120.0",
      "interval": { "min": { "version": "0.90.0", "inclusive": true },
                    "max": { "version": "0.120.0", "inclusive": false } } }
  ]
}
```

- `owner` — the owner module's URI.
- `documents` — the owner and every partial it includes. A host routes these
  documents to the engine it chose for `owner`.
- `ranges` — every `requires: telo:` range in the owner's import closure, one
  per declaring module. The owner declares one exactly when an entry's `module`
  equals `owner`. `interval` is the range reduced to its edges by the engine,
  through the analyzer's own range reader; an absent edge is open. A host only
  compares plain versions against it — it never parses a range.

A range the analyzer refuses as malformed is reported as a diagnostic and does
not appear here.

## `telo/viewModelChanged` (engine → host notification)

`{ owner, revision }` — sent after each analysis of an owner module (beside
`telo/requirements`), when an owner's load or analysis fails, and when the
engine stops analysing an owner. `owner` is the owner's canonical URI;
`revision` is an integer that increases with every send for that owner. A host
holding a view model for `owner` at a lower revision asks for it again; after
an owner is dropped, `telo/viewModel` answers `null`.

## Engine-served requests (host → engine)

Sent by a host, served by an engine, and only to an engine advertising
`viewModel` (`telo/kindSchema`: `kindSchema`). Each names an `owner` and is routed to the engine the host chose
for that owner, like the owner's documents.

| Method | Params | Result |
| --- | --- | --- |
| `telo/viewModel` | `{ owner, configuration? }` | the owner's [view model](#the-view-model), or `null` when the engine is not analysing `owner`. When the owner's last load or analysis failed, the request fails with a JSON-RPC error (`RequestFailed`, `-32803`) whose message is the reason, until an analysis succeeds. |
| `telo/celCompletion` | `{ owner, resource: { kind, name }, path, tag, text, offset }` | LSP `CompletionItem[]` for a CEL value typed into a structured form field, which is not document text yet; `[]` when the engine is not analysing `owner`. |
| `telo/knownValues` | `{ owner, resource: { kind, name }, path }` | `{ value, description? }[]`: the names the analyzer holds a literal at that field to, each with its description as text; `[]` when the field has none or the engine is not analysing `owner`. |
| `telo/kindSchema` | `{ owner, kind }` | `{ kind, digest, schema, newDeclaration? }` for the canonical `kind` (a `moduleGraph.kinds[].id`), or `null` when the engine is not analysing `owner` or nothing it reads declares `kind`. |

`telo/celCompletion` answers what completion inside that value would offer were
it written in the document: `path` is the field's concrete path within the
resource (`routes[0].handler.inputs.x`), `tag` the tag it is written under
without its `!` (`cel`, `interpolate`), `text` the value without its tag and
`offset` the cursor's offset into `text`. A `textEdit` range is a
line/character range in `text`.

### `telo/kindSchema`

`schema` is the kind's **author-facing schema**, what a form draws one of its
resources with: a kind extending another without `base:` takes its parent's
properties merged under its own (to any depth), a `base:` child only its own,
as `telo check` reads them. It is **self-contained**: every reference leaving
it — a named shape or a kind of any module, a JSON Pointer into one, an
`x-telo-schema-from` anchored at a kind — is rewritten to a local
`#/$defs/<key>` and what it names hoisted there, resolved in the module
declaring the schema it is written in; a reference naming nothing loaded stays
as written. Every kind or evaluation environment an `x-telo-*` annotation
names, in the kind's schema and in every hoisted `$defs` document, is canonical
(`<Module>.<Name>`) as resolved in the module that wrote it; a name resolving
to nothing stays as written. A declarable built-in kind's `schema` is the one
the built-in vocabulary declares.

`newDeclaration` is what a new declaration of the kind is written with beside
`kind` and `metadata`: the members of `schema` a new resource cannot be valid
without and that have one value to start from (an empty list, a constant, an
object built the same way), judged against the kind as `telo check` judges a
resource. A host writes them, in order, after `kind` and `metadata.name` of a
named declaration, or after `kind` of an inline one, and composes none of its
own. The field is additive: absent, a host writes no members.

`digest` is a content hash of `schema` and `newDeclaration` together, so a
schema held from one engine is never paired with another engine's members, and
it equals the kind's `schemaDigest` in the view model of the same analysis. A
host caches answers by digest and asks again only for a digest it does not
hold, so a model re-sent per revision carries no schema and an edit leaving a
kind's schema alone costs no request.

`telo/knownValues`'s `path` is the field's concrete path within the resource
(`routes[0].inputs.action`). The list is open: a value outside it is still
legal when computed.

Every `path` in this protocol — these params, a diagnostic's `data.path`, the
view model's places — is spelled by Telo's manifest path grammar,
`sdk/manifest-path/README.md`: a key holding `.`, `[`, `]`, `"`, `*`, `(`, `)`
or `|` is a quoted key in brackets (`tokens["font.body"]`).

## The view model

What a structured editor — a module canvas, a schema form, a reference picker —
reads about one owner module. It is computed from the same analysis the
engine's diagnostics come from, at the module's own telo version, and is plain
JSON. JSON Schemas in it are plain JSON objects.

- `owner`, `revision` — as in `telo/viewModelChanged`.
- `moduleGraph` — the owner module drawn as a graph (below), or `null`. When
  the module writes `!if` / `!switch` choices it is drawn in one configuration:
  the request's `configuration` (an assignment `{ "<dimension path>": value }`;
  a dimension it leaves out, or gives a value outside the dimension's domain,
  takes its default), else every dimension's default.
- `configurations?` — present when the module writes a choice:
  `dimensions` (`{ key, values, default }` per dimension a choice reads — a
  variable or secret declared `enum` / `const` / boolean, a member a value
  type's argument binds, a `default: null` input's presence, a need's presence,
  and for a library its `resources.<input>` presence; `default` is the declared
  `default:`, a presence dimension's `absent`, else the first value) and
  `selected`, the complete assignment `moduleGraph` is drawn in.
- `moduleRootSchema` — the schema of the owner's module document kind
  (`Telo.Application` / `Telo.Library`), or `null`.
- `applicationContract` — the owner Application's contract: `variables`,
  `secrets` and `ports`, each entry `{ name, description, required,
  requiredWhen?, env, … }` (a port also `default?`, `arg`, `protocol` — the
  application protocol, `''` when none —, `transport` `tcp` | `udp` and
  `exposure` `network` | `local`), and the `dimensions` a `requiredWhen` is
  keyed by — what `telo module manifest --json` reports for the same
  application. `null` for a Library. Absent from an engine that predates the
  member: a host then has no contract to read.
- `kindSpellings` — every `kind:` spelling in the owner's import closure
  (template bodies' entries included), every constraint key of
  `refConstraints` and every spelling in their `userFacing` lists, mapped to
  the canonical `<module>.<Kind>` it resolves to in the owner's scope; a
  spelling only a graph node carries (a body entry of another module's
  template) maps to that node's `canonicalKind`. A spelling that resolves to
  nothing is absent.
- `refConstraints` — per reference-slot constraint (each kind an `x-telo-ref`
  in the closure's kinds names, as written and canonical, and each kind a port
  or a row's dispatch site in the graphs names): `accepted`, the canonical kinds
  that satisfy it, sorted; `userFacing`, the alias-form kinds a new resource
  satisfying it could be declared with. A constraint that resolves to nothing
  is absent.
- `contracts` — per canonical kind declaring an invocation contract,
  `{ inputType?, outputType? }`, resolved along `extends`.
- `outputRefusals` — one entry per `x-telo-ref` in the closure's kinds that
  declares an `outputType`: `kind` (the canonical kind declaring it),
  `pointer` (the JSON Pointer of the `x-telo-ref` node within that kind's
  `schema`, as the kind's author wrote it — a host finds a slot by where it
  sits, never by comparing `outputType`s, which the engine reads after
  migration), and `refusals`, mapping a resource name of the owner module to
  why it cannot fill that slot by what it returns, one line per definite
  mismatch. A resource absent from `refusals` can fill it. The verdict
  `telo check` reports as `REFERENCE_OUTPUT_MISMATCH`.
- `templates` — per canonical kind with a template body in the closure:
  `kindId`, `name`, `module?`, `role?` (inherited along `extends`),
  `definition` (the definition document as analysed, its `metadata.source` a
  document URI), `graph`, the body drawn as a module, and `outputRefusals`,
  shaped as the owner's but judging the body's entries, keyed by entry name —
  a name in a body is never looked up among the owner's resources.
- `referenceSites` — every reference written in the owner module's resources
  and in its module document (`targets:`, `imports:` and the rest): `source`
  (`{ kind, name }` of the resource writing it, the module document as itself),
  `path` (the slot's concrete path within it) and `target` (the name held, as
  written — `Alias.name` across an import).
- `documents` — the canonical URI of each document the analysis read from an
  open buffer, mapped to the LSP version it read (the `version` of the
  `didOpen` / `didChange` that carried that text). A host that has since sent
  a later version of any of them holds text this model was not computed from:
  the model is **stale**, and a host acting on its paths (writing at a
  `referenceSites` path, deciding a resource is unreferenced) waits for the
  next revision. A document read from the host rather than a buffer is
  absent.

A **module graph** is `{ root?, nodes, edges, regions, kinds }`:

- a **node** is a resource or the module root: `id`, `kind` (as written),
  `name`, `role?`, `canonicalKind?` (when `kind` is not already
  canonical), `unknownKind?`, `ownership` (`root`, `named`, `inline`, `scoped`,
  `imported`, `injected`, `enclosing`, `forwarded`), `owner?` / `ownerSite?`
  (the node and site declaring an owned declaration), `module?`, `external?`,
  `alias?`, `ports`, `rows`, `rowArrays` (`{ field, kind, names?, addEntries? }`
  per array the kind can hold rows in; `names` — `resource` or `kind` — on a
  list whose entries are plain name strings says what an entry names, written
  bare for the module's own or `<Alias>.<Name>` through an import, never as a
  `!ref`; `addEntries` lists the list's new entries, one per branch of its
  item's `oneOf` / `anyOf` (or one where the item has none), each
  `{ path, members, variant?, variantLabel?, unfilled }`: `members` written in
  order with the entry itself last — the fresh step name where the grammar
  names every step, each required member that has one value, every other
  required member as `null` — `variant` the branch's identity as a row of the
  written entry reads it (its required keys, sorted, joined by `+`, `if+then`)
  and `variantLabel` its title, both absent off a union, and `unfilled` the
  paths written `null` for the author to fill, empty for a complete entry; an
  entry is stated only when every schema finding its write adds sits at one of
  its `unfilled` paths, so `[]` means none is. A boot list offers its object
  spellings (`{ ref }`, an invoke step), never the bare reference its port's
  site writes. An "empty" entry is the one whose `unfilled` holds the site the
  list's port writes a reference at. An engine that predates `addEntries`
  states `addEntry` instead — `{ path, members }`, or `null` where no entry is
  valid — and one older still neither, whose host appends an empty entry),
  `throws?` (`{ codes, unbounded }`), `root?`, `display?` (`{ kind, name }`,
  what a root stands for where it is not the module document — a template
  body's root is the definition, `Telo.Definition` and its name; absent from an
  engine that predates it), `choice?`, `choices?` and `family?`. A declaration-position `!if` / `!switch` is ONE node
  identified by its name: `choice` is `{ path: "", tag, alternatives, selected }`
  (an alternative is `{ key, kind? }` — `then`, `else`, `default` or a case key,
  `absent` for an `!if` with no `else:`; `selected` the key the drawn
  configuration takes), and only the node's `kind` follows the configuration,
  never its `id`. `choices` lists the choices written in the node's fields (the
  same shape, `path` the written field path). `family` (`{ source, as }`) marks
  a `!for-each` at a declaration position of a template body: one node under
  the family's name, with no node per element. A declaration written at a site
  (`invoke: { kind: …, … }`, at any depth) is an `inline` node with its own
  ports, rows, row arrays and throws: `owner` is its immediate holder (a node,
  or another `inline` node), `ownerSite` the concrete path on it, and its id is
  its host row's id plus the site's key within the row (`/invoke`, or `#inline`
  when the row's own value is the declaration), else `<owner>#inline:<path>` at
  a port slot outside an array — never an index the loader names it by. Edges
  written inside it leave from it. It is docked on its site: the host row's
  `targetNode` names it with `dispatch.inline` set, a port slot's `targetNode`
  with `inline` set;
- a **port** is a reference slot the kind declares, filled or not: `slot` (its
  field-map path), `refs` (accepted constraints, canonical), `roles`,
  `array`, `class`, `slots` (`{ path, target?, targetNode?, inline?, members? }`
  per occupancy), `addPath?`, `addMembers?`, `addAlternatives?`, `rowOwned?`
  and `acceptsInline?` (the slot may hold a declaration written at the site;
  absent from an engine that predates it). The engine states every site it
  makes up — `addPath`, the path of a slot it synthesizes for an unwritten
  value, and each of `addAlternatives` (`{ path, refs, members? }`, the other
  spellings of the new entry a folded list of references hides, such as a boot
  target's `invoke` step) — together with what is written there: `addMembers`
  and a slot's `members` are `{ path, value }` entries a host writes, in order,
  before the reference, in the same edit (a tagged union's tag, a required
  empty list). Paths are concrete (`navigation.items[2].type`): a key is
  written after a `.`, an index in brackets, and a key holding `.`, `[`, `]`
  or `"` (or an empty one) as a JSON string in brackets
  (`tokens["font.body"]`); a port's `slot` is spelled the same way, with `[]`
  for every item of a list and a `{}` segment for every key of a map. An empty
  list is omitted. A site no value makes valid is not stated, and a port left with
  neither a slot nor a site is not emitted. A model from an engine that
  predates the members carries none, and a host writes the reference alone. A
  host ignores any member of these shapes it does not know;
- a **row** is an ordered entry of a node: `id`, `kind` (`step`, `entry`,
  `target`, `repeat`, `reference`, `export`; `inline` from an engine that
  predates `inline` nodes), `name?`, `path`, `array`,
  `index`, `depth`, `parent?`, `target?`, `targetNode?`, `inputs?`, `match?`,
  `variant?`, `variantLabel?`, `predicate?`, `branches?` (`{ path, empty,
  addEntries? }` per step array the row's grammar variant declares, written or
  not, `addEntries` as a row array's), `catches?`, `dispatch?`
  (`{ path, refs, inline?, acceptsInline?, alternatives? }`, where the call is
  written and what may fill it, each alternative `{ path, refs,
  acceptsInline? }`), `declares?` / `unknownKind?` (an older engine's `inline`
  row), `repeat?` and `emitted?`. A
  `repeat` row is a `!for-each` in a list (`{ source, as }`), identified by its
  source and its ordinal among the list's repeats of that source; `emitted` is
  the identity text of a step a repeat emitted, which carries it in place of a
  `name`. A boot target row carries `variant` / `variantLabel` read off its
  entry's branch as a step row does, and so does a step list's bare reference,
  a row of its list like the others; a library's `exports.browser` entry is
  an `export` row named by its `specifier`, with no `target`. A template body
  dispatching through `invoke:` / `provide:` has, as its root's only row, a
  `reference` row named by the field, with `dispatch` `{ path, refs: [] }`
  (any entry may fill it) and an edge to the entry it names;
- an **edge** is a reference site, classed: `id`, `from`, `to?`, `toName`,
  `class` (`flow`, `holds`, `shape`, `data`), `use` (the slot's declared uses:
  `schema`, `dependency`, `call`, `detached`, `trigger.inbound`,
  `trigger.consumer`), `slot`, `path`, `row?`, `inputs?`, `boot?`, `scoped?`,
  `read?` and `call?`;
- a **region** is a containment: `id`, `kind` (`inline`, `scope`, `zone`),
  `owner`, `site`, `members`, and for a zone `attributes?` (attribute → the
  author's reason) and `boundaries?` (`{ from, toName, escaping }`);
- a **kind** is a kind declaration in scope: `id` (canonical), `name`,
  `module?`, `abstract`, `role?` (its own, else the nearest along
  `extends`; an engine predating `kindSchema` gives its own only),
  `extendsId?`, `extendsName?`, `instances` (node ids), `template`, `own`,
  `exported?`, `builtin?` and, on the owner's `moduleGraph` of an engine
  advertising `kindSchema`, `schemaDigest` (the digest
  [`telo/kindSchema`](#telokindschema) answers for it). Every kind the engine's
  built-in vocabulary lets a module declare is listed too, as `Telo.<Name>`
  with `module` `Telo`, `builtin: true` and `own: false`, its `instances` the
  module's own; an engine predating this lists none, and the field is
  additive. A kind is looked up by `id`, never by `name` alone, since a
  module may declare a kind of a built-in's name.

## `Diagnostic.data`

Every diagnostic the engine publishes may carry:

```ts
{ fix?: { replacement: string; tag?: "ref" | "cel" | "module-path" | "path" },
  resource?: { kind: string; name: string },
  path?: string,
  configurations?: Array<Record<string, unknown>> }
```

`fix` is a mechanically applicable repair — the whole corrected value at the
diagnostic's range, written behind the YAML tag `tag` when present, in place of the
tag the value is already written behind, if any. A host
returns the diagnostic unchanged in a `textDocument/codeAction` request's
context, and the engine answers with the quick fix that applies it. `resource`
and `path` locate the offending value inside a manifest (a host may use them to
place a diagnostic on a form field). `Diagnostic.tags` carries LSP's
`Deprecated` / `Unnecessary`. `configurations` is present only on a diagnostic
that holds in some configurations of the application and not all (a diagnostic
in every configuration carries none): a list of **partial assignments**, each
`{ "<dimension path>": <JSON value> }` — an enum, const or boolean as itself,
a presence dimension as `"present"` / `"absent"`, an absent dimension input as
`null`. An entry names only the dimensions it narrows, each to one value; a
dimension it leaves out holds every value, so the diagnostic holds in a
configuration when **some entry agrees with it on every key the entry names**
(an entry naming none holds everywhere). A block spanning several values of a
dimension is one entry per value. The list is empty when the diagnostic holds
in no configuration (a branch nothing takes). The configuration label lives in
`message` only.

## Commands

| Command | Arguments | Effect |
| --- | --- | --- |
| `telo.upgradeImport` | `[{ uri, aliases }]` | Recomputes the document's import upgrades and applies those of `aliases` through `workspace/applyEdit`. |
| `telo.upgradeAllImports` | `[{ uri, aliases }]` | Same, for every alias the summary lens named. |
| `telo.refreshImportUpgrades` | — | Drops cached version lists and verdicts, then `workspace/codeLens/refresh`. |

The engine's code lenses over an `imports:` block name the first two.

## Generations

`TELO_EDITOR_PROTOCOL` is the generation this package describes (`3`).
Generation 2 made `Diagnostic.data.configurations` a list of partial
assignments; generation 1 listed complete ones, so a host reading entries as
complete would misread every diagnostic. A complete assignment reads correctly
as a partial one.
Generation 3 names a kind's role: `capability` on a module-graph node, kind and
template graph is `role`, and a port's `capabilities` is `roles`. A host of
generation 3 may also offer generation 2 engines, reading `capability` /
`capabilities` as `role` / `roles`, with `Telo.Invocable` and `Telo.Runnable`
read as `Telo.Operation` and `Telo.Task`.
**Additions within a generation are negotiated by capability**: a new request, a
new optional field or a new command is advertised by the side that has it and
used only when advertised, so an older host and a newer engine (or the reverse)
keep working. **An incompatible change bumps the generation**: a host speaking
generation `N` offers only engines whose `teloEditorProtocol` is one it reads, and an
engine refuses nothing — it simply is not selected.

**A receiver must ignore what it does not know**, so that an addition within a
generation never breaks the other side: a member it does not know is ignored,
and an enumeration value it does not know is read as that enumeration's
least-capable value — a `telo/listDirectory` entry `kind` as `other` (neither
read as a file nor descended into), a `Diagnostic.data.fix.tag` as no fix
offered. `editor-protocol-schema.json` is written the same way: its objects are
open and its enumerations admit any string, so a message carrying a later
addition still validates.
