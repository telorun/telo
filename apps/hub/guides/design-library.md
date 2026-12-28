# Designing a library

A `Telo.Library` is Telo's unit of reuse: an importable manifest with its own
scope, its own input contract (`variables`, `secrets`, `resources`) and a
list of what importers may see (`exports`). A library inside another module's directory is private and ships in its artifact.

The exact schema of every kind and each module's `imports:` line (version and
integrity pin) come from the [hub](https://hub.telo.run) (`get_kinds`);
snippets write `<ref>@<version>#<pin>`. A `Telo.*` kind and every schema
fragment is built in: import nothing; `get_kinds` returns it at the `telo` you pass. Never write a `JS.Script`: compose a kind
from existing kinds, specialize one, or give new runtime behaviour a
controller in its own module.

## Library or application

- A **`Telo.Application`** is a runnable entry point: it binds the host
  environment (`env:` / `arg:` on its `variables`, `secrets`, `ports`), owns
  `targets:`, and is **never imported**.
- A **`Telo.Library`** is loaded only by an importer. It has no `targets:`,
  reads no environment (`env:` in a library is `LIBRARY_ENV_KEY_REJECTED`) and gets every value from its importer.

Keep behaviour in libraries and the application thin wiring.

A **starter** is a manifest copied once; a **blueprint** a whole-application
library, updated by bumping the import; a **template** only
a definition's body (below).

A blueprint serving HTTP requires `authentication` (`$ref: "telo://Http/Authentication"`)
and forwards it to its mount, so an open one says `{ anonymous: allow }`.

`include:` splits a file into partials: one scope, no contract.

## What to export

- **`exports.resources` — ready-made instances.** Importers write `!ref <Alias>.<name>` and read
  `resources.<Alias>.<name>.<field>`.
- **`exports.kinds` — types the importer instantiates.** Importers write `kind: <Alias>.<Kind>`.
- **A named shape** is exported in `exports.resources`, used as
  `$ref: "telo:<Alias>/<Shape>"`.

| Situation | Export |
| --- | --- |
| Importers need several of these, each configured their way | the kind |
| One configured thing everyone uses — a connection, a client, an operation | the instance |
| Importers should not know which backend you chose | the instance |
| Exactly one may exist | the instance, and not the kind |

**One import instead of two.** A library exporting a configured backend
instance leaves its importer one import. A **backend** marks the import of each contract it implements (a module
whose kind `extends` an abstract) `reexport: true`:
`imports: { Sql: { source: ../sql, reexport: true } }`. Each load
re-exports the contract's selection, the concrete kinds that operate on,
vary or zone-join a kind you declare (`Sql.Query`) and the shapes they name;
nothing is hand-listed. A name an own kind or another marked import
exports is `EXPORT_KIND_DUPLICATE` there. A shared half
(`<name>-sql`) marks nothing.

**A stack of services** whose resources importers reference (a store, a
server's address): export them and one `Telo.Target` naming the services in
order, booted as `targets: [!ref <Alias>.stack]`. When the importer's config
shapes the composition and needs nothing back, export a kind whose body
`targets:` its entries.

**A feature of several pages** is a kind `extends: Ui.Router` whose body
`invoke:`s a `Ui.PageRouter` holding them; an importer mounts it in one
`mounts` entry. Link its own pages by `!ref` (its front page included, never by
the router's name), never a literal `href`, which takes no mount prefix.

**A screen part** is a kind `extends: Ui.Element` (a templated one `invoke:`s a
`Ui.Stack`; a `base:` kind sits over a built-in element). It stands in any node
slot, beside the built-in nodes, with no wrapper; `invoke` alone is its whole
contract, in any language. Export a kind, never an instance, where it reads a
root its placement binds (`data`, `row`): each placement is typed on its own.

**Singletons.** Inside the library, your own kinds, exported or not, are `Self.<Kind>`. Declare the
instance as `kind: Self.<Kind>`, export the instance, withhold the kind:
importers can use it but cannot construct another.

```yaml
kind: Telo.Library
metadata:
  name: Greetings
  version: 1.0.0
  description: Greets a person by name.
variables:
  greeting: { type: string, default: Hello }
exports:
  resources: [greeter]
---
kind: Telo.Value
metadata: { name: greeter }
inputType:
  kind: Telo.JsonSchema
  schema: { type: object, required: [name], properties: { name: { type: string } } }
outputType:
  kind: Telo.JsonSchema
  schema: { type: object, required: [message], properties: { message: { type: string } } }
value:
  message: !cel "variables.greeting + ', ' + inputs.name + '!'"
```

Both lists also take `<Alias>.<name>` to re-export what an import of yours owns,
keeping its identity. A name is exported
once per list (`EXPORT_KIND_DUPLICATE` / `EXPORT_RESOURCE_DUPLICATE`).
Without `exports` nothing is gated: write one.

## Announcing events

A library tells importers something happened with a business event. Import
`domain-events` as `Domain`, declare a `Domain.Event` (a named shape: the
payload's schema), export it in `exports.resources`, emit it with the payload
as `inputs`.

```yaml
exports:
  resources: [createUser, UserCreated]
---
kind: Domain.Event
metadata: { name: UserCreated }
schema:
  type: object
  required: [userId, email]
  properties: { userId: { type: string }, email: { type: string } }
---
# a step inside createUser
- name: announce
  invoke: { kind: Domain.Emit, event: !ref UserCreated }
  inputs: { userId: !cel "inputs.userId", email: !cel "inputs.email" }
```

The importer reacts with a named top-level handler. `invoke` is any operation
or task, `when` filters on `event`, omitted `inputs` is `{}`, and
`inputs: !cel "event"` forwards the payload whole:

```yaml
kind: Domain.Handler
metadata: { name: queueWelcomeEmail }
event: !ref Iam.UserCreated
invoke: { kind: QueueSql.TransactionalEnqueue, queue: !ref welcomeEmails }
inputs:
  id: !interpolate "welcome-${{ event.userId }}"
  message: { email: !cel "event.email" }
```

Handlers run inside the emitter's call and join its transaction: a failing
handler rolls the library's writes back, and the emit fails with
`ERR_DOMAIN_EVENT_HANDLER_FAILED` (`data: { event, handler }`). Keep external
I/O out of handlers; after-commit work is an outbox enqueue. No handler in a `with:` scope. Generic over a store?
Key your zone on it; its kind enlists the connection
(`x-telo-zone-enlists: /connection`).

An event a contract library declares for its implementations to announce
needs `lifecycle: shared`, or each import has its own. The implementing kind
announces from its template body (an inline `Domain.Emit` at its controller's
`use: call` slot); `telo check` warns at a handler no emit names.

## Calls not safe to repeat

A kind whose repeat has a second effect (a send, a charge) declares
`x-telo-violates-zone: { repeated: <reason> }` at its schema root: `telo check`
refuses it under a retry, a queue consumer or a durable body. On `inputType`, mark
the provider's key `x-telo-idempotent-input: true`, a safe value
`{ enum: [GET], defaultAt: /method }`.
Mark a `throws` code `retryable: true` only when nothing took effect: a plain
`retry:` on the call then repeats just it. `retryable: false`, on any kind, marks a
failure every repeat would meet again: retries stop at once.
A slot that may re-run provides the zone `repeated`.

## Making a kind

A `Telo.Definition` registers a kind. Its `extends:` chain ends in one built-in
role (`Telo.Operation`, `Telo.Task`, `Telo.Service`, `Telo.Provider`,
`Telo.Component`, `Telo.Mount`, …). A flow slot names `Telo.Executable`; a service that is also
called is two kinds.

| Your kind is… | Use |
| --- | --- |
| an assembly of several existing kinds | a **templated definition** |
| one existing kind, preconfigured or narrowed | **inheritance**: `extends` + `base:` |
| a contract several implementations will fulfil | a **`Telo.Abstract`** |
| new runtime behaviour nothing exposes | a controller-backed kind in a module of its own |

### Templated composition

The kind declares internal `resources:` and forwards its role's entry point to
one with `invoke:` (operation or component), `provide:` (provider), `run:` (task or service)
or `mount:` (mount).
`inputs:` and `result:` are top-level siblings: what is passed to the target,
and how its answer is reshaped.

```yaml
kind: Telo.Definition
metadata:
  name: RowCount
  description: Counts the rows of one database table and returns the number.
extends: Telo.Operation
schema:
  type: object
  required: [connection, table]
  additionalProperties: false
  properties:
    connection:
      x-telo-ref: { kind: Sql.Connection, use: dependency }
    table: { type: string, pattern: "^[a-z_][a-z0-9_]*$" }
outputType:
  kind: Telo.JsonSchema
  schema: { type: object, required: [count], properties: { count: { type: integer } } }
resources:
  - kind: Sql.Query
    metadata: { name: query }
    connection: !cel "self.connection"
invoke: !ref query
inputs:
  sql: !cel "'SELECT count(*) AS count FROM ' + self.table"
result:
  count: !cel "int(result.rows[0].count)"
```

- **`self`** is the instance's configuration, typed from `schema:`, in scope
  in the body; a field the instance leaves out reads as its schema
  `default:`. `self.name` is your kind's `name` field; the resource's name is
  `self.metadata.name`. `inputs` (caller's arguments) is in scope in the top-level
  `inputs:` of an operation or a task; `result` (typed from the target's
  `outputType`) in `result:`.
- **A `pattern:` is RE2** (no lookaround): exclude with `not:`. A field
  holding JSON Schema `$ref`s `telo://manifest#/$defs/JsonSchema7`; a path
  template field declares `format: path-template`.
- **Each `resources:` entry is an ordinary declaration of its own kind.**
  A name that kind binds is in scope where it binds it — `inputs` inside a
  `Telo.Sequence`'s steps (its `inputType`), `item` in an iteration,
  `request` in a route, `error` in a `catch:`. A part written inline (a
  chart's mark), here or in `base:`, is a declaration of its own; a data shape
  is not.
- **Name every entry with a literal** and name the dispatch target with a
  `!ref` to it (`invoke: !ref query`). A name computed from `self`, or a bare
  string or `{ kind, name }` there is deprecated; a `!ref` naming no entry is
  `TEMPLATE_DISPATCH_UNKNOWN`. A reference inside an entry names a sibling
  entry or a resource of the declaring module.
- **A consumer's list or map becomes many entries with `!for-each`** (`in:` a
  bare `self.<path>` the consumer writes literally; `each.value` / `each.key` /
  `each.index` in `emit:`), and `!if` / `!switch` choose a value, an item or an
  entry's kind from what the consumer wrote. A `!for-each` entry is a family — the tag carries `metadata: { name: crons }`, `emit:` is one
  unnamed declaration — and `targets: [!for-each { in: !cel "self.jobs", emit:
  !ref crons[each.key] }]` starts its members. A computed source is
  `REPEAT_COMPUTED`. A module writing these tags declares a `requires: telo:`
  floor (`telo release floor`).
- **A reference the instance holds reaches an entry only through a bare
  `!cel "self.<path>"`** — one slot (`connection: !cel "self.connection"`) or
  a whole value holding several (`routes: !cel "self.routes"`). Never build
  such a value with an expression (`self.items.map(…)`): the reference is lost (`REF_SLOT_COMPUTED`). Declare the field already
  shaped as the entry expects and forward it whole. A bare
  path may continue past one of your reference slots into what the resource
  it names was declared with (`!cel "self.model.schemas.list"`), never into a
  member of its instance.
- **A forwarded value is checked as the entry's own field**, against the
  entry kind's schema, reference slots and CEL contexts, and reported on the
  importer's line. So your `schema:` declares only what your kind adds, never
  the entry's constraints or context blocks; it keeps every **reference slot** (`x-telo-ref`) beneath a
  forwarded value. A contradiction is `TEMPLATE_FORWARD_INCOMPATIBLE`.
- **Starting several things.** A service or task kind (no other) lists them in
  `targets: [!ref migrate, !ref server]`, started in order, never beside `run:`.
- `provide:` invokes its target with `inputs:`; a provider target takes none.

### Inheritance — one kind, specialized

`extends:` any kind, concrete or abstract (alias-qualified, `Self.<Kind>` for
your own), and omit `controllers:`. The child runs the parent's controller,
has its role (fixed down the chain), and **is** a parent instance: it fits every
slot the parent fits.

```yaml
kind: Telo.Definition
metadata:
  name: GithubClient
  description: >-
    An HTTP client for the GitHub REST API from a personal access token,
    accepted anywhere an HTTP client is.
extends: Http.Client
schema:
  type: object
  required: [token]
  additionalProperties: false
  properties:
    token: { type: string }
base:
  baseUrl: https://api.github.com
  headers:
    Authorization: !cel "'Bearer ' + self.token"
    Accept: application/vnd.github+json
---
kind: Telo.Definition
metadata:
  name: SearchRepos
  description: >-
    Searches GitHub repositories with a query string and returns the API's
    answer, through any GitHub client.
extends: Http.Request
schema:
  type: object
  required: [client, q]
  properties:
    client:
      x-telo-ref: { kind: Http.Client, use: dependency }
    q: { type: string }
base:
  client: !cel "self.client"
  inputs:
    url: /search/repositories
    method: GET
    query:
      q: !cel "self.q"
```

- **With `base:`** — the "super(…)" mapping — the child's own `schema:` is
  the whole author surface, and `base:` builds the parent's configuration
  from `self` once. Those own fields are construction inputs:
  evaluated at creation without any annotation, never published, and unable
  to read observed state (`resources.x.status…`), since nothing has run.
- **Without `base:`** the child is a pure extension: its surface is the
  parent's schema merged with its own, the whole configuration goes to the
  parent, and the fields it adds are published beside the parent's reading.
  A closed parent cannot take an added field
  (`EXTENDS_CLOSED_PARENT_ADDS_FIELD`): use `base:`.
- **Forward a reference bare**: `client: !cel "self.client"`; any wrapping
  fails.
- **Never `base:` beside a body** (`resources:`, `controllers:`, a dispatch
  verb): `BASE_WITH_TEMPLATE_BODY`.
- **A signature of your own.** `inputType` / `outputType` resolve to the
  nearest declaration along `extends` and replace — never merge. A child that
  declares its own contract also declares the mapping back: `inputs:` (its
  inputs → the parent's) for an `inputType`, `result:` (the parent's result →
  its own) for an `outputType`, or `telo check` reports
  `CONTRACT_MISSING_MAPPING`.

### Abstract contracts

A `Telo.Abstract` is a kind with no implementation: a contract that several
kinds fulfil by `extends`, so a consumer types its slot against the contract
and the application chooses the implementation. It `extends` the role its
implementations play, and declares the invocation contract and — optionally — the errors every implementation may
raise:

```yaml
kind: Telo.Abstract
metadata:
  name: Notifier
  description: >-
    Delivers one short text message to one recipient and returns the id the
    channel assigned. A refused recipient and an unavailable channel are
    distinct errors, so a caller can retry only what may succeed later.
extends: Telo.Operation
inputType:
  kind: Telo.JsonSchema
  schema:
    type: object
    required: [to, text]
    additionalProperties: false
    properties:
      to: { type: string }
      text: { type: string, maxLength: 1000 }
outputType:
  kind: Telo.JsonSchema
  schema: { type: object, required: [id], properties: { id: { type: string } } }
throws:
  codes:
    ERR_NOTIFY_REJECTED:
      description: The channel refused the recipient or the message.
    ERR_NOTIFY_UNAVAILABLE:
      description: The channel could not be reached. Retrying later may succeed.
```

- An implementation `extends: <Alias>.Notifier` (`Self.Notifier` in the same
  library) and is a templated kind, a specialization of a concrete kind, or a
  controller-backed kind in another module.
- `throws.codes` is a **ceiling**: a descendant that declares a
  `throws:` list of its own may name only codes within it
  (`THROWS_NOT_SUBSTITUTABLE`), so a caller's `catches:` / `try:` written
  against the contract stays complete for any backend. Raise failures under
  the contract's codes.
- Give a code the words a person is shown with `displayMessage:` beside its
  `description:` — a text in the library's `lang:` whose placeholders name
  only REQUIRED string or number properties of the code's `data` schema
  (`displayMessage: "The channel refused {$to}."` with `data: { type: object,
  required: [to], properties: { to: { type: string } } }`). Every failure
  under that code leaving the kind carries it as `error.displayMessage`.
- A kind that renders failures through a catch list (`x-telo-outcome-list:
  catches`) marks, in that list's `x-telo-context`, which members carry the
  caught code and data: `code: { type: string, x-telo-caught-member: code }`
  and `data: { type: object, x-telo-caught-member: data }`. A `when:` comparing a marked code chain with code
  literals proves coverage, and every marked data member is typed inside each
  entry from the codes it matches; a list marking no code proves nothing.
- A feature that must reach every running instance (a cache to drop, a
  configuration to reload) is not a transport of your own: publish on
  a `Broadcast.Channel` and subscribe with `Broadcast.Subscription`. A backend
  is its own module implementing the `@telorun/broadcast` interface (`settings`,
  `publish`, `subscribe`).
- Use an abstract only for several implementations or an importer-chosen
  backend. For a friendlier schema, specialize the concrete kind.
- A store in the app's SQL database splits three ways: a generic
  module (the abstract store and operations), a `<name>-sql` module (the
  engine-neutral abstract over `Sql.Connection`, the rules and shared
  controllers, importing no engine) and one module per engine
  (`<name>-postgres`, `<name>-sqlite`) holding only concrete kinds that narrow
  each slot to that engine's kinds. The store's table is a kind the author
  declares and lists in the engine's schema resource, which creates and
  migrates it; the module issues no DDL.
- Such a table kind `extends` the ENGINE's table kind with `base:` (its schema
  accepts nothing else) and has one parent, so a rule about stores sharing one
  table (two claiming one `name`) is a referrer rule on EACH engine's table kind,
  `coReferrers:` binding the other stores reaching it through `table`. A store
  refuses a `schema` on a `connection` other than its own.
- When the shared resource is another module's (a key/value store), the
  claimant's own RESOURCE rule with `coReferrers: /store` binds the others of
  its kind naming it (`!coReferrers.exists(o, o.name == self.name)`), twinned in its controller.
- A rule's binding is read narrowly: an unread member can't fail it.
- A mount kind that refuses callers itself declares its codes:
  `x-telo-raises: [<CODE>…]` on the field raising them, `x-telo-catches-for:
  { slot, raises: [<CODE>…] }` on each catch list rendering them, each in
  `throws.codes`. A catch-all there is typed by them; no handler owes coverage.
- A referenced kind types a binding or member from each referrer:
  `x-telo-context-from-referrer: <binding>[/<member>]`, with
  `x-telo-context-withheld: <reason>` beside it to refuse a read no referrer
  binds. A kind placed in many holders reads every root they bind:
  `additionalProperties: { x-telo-context-from-referrer: "*",
  x-telo-context-withheld: <reason> }` on its abstract's root `x-telo-context`.
  Export the kind, never an instance reading a root it does not bind.
  A kind called without an input an ancestor's `inputType` names (its contract
  or `inputs:` omits it) withholds that root in itself and all it holds.
  A root `x-telo-context` is in scope at every field, inherited without
  `base:`. `x-telo-context-from-path-template: "0/path"` types one as a path's
  variables; `x-telo-context-nullable-when: { at, matches, absent }` makes it
  nullable where the holder's field passes the schema `matches`.
- `x-telo-ref: { …, outputTo: { slot, member, from? } }`: the target's
  output (at `from`) is a sibling target's input member.
- `x-telo-ref: { …, inputs: /inputs, completedWhen: /prompt }`: where the
  boolean sibling `prompt` is `true`, the target obtains the inputs the map
  leaves unbound.
- `x-telo-ref: { …, inputType: { type: object, properties } }`: what the
  holder passes the target itself; the map supplies the rest. Past a type
  field a path reads the type: `source/outputType/*` is one stream item.
- A tree-shaped field (a query, a projection) states what each node's result
  holds with `x-telo-synthesized-schema` (`from`, `pick` / `omit`, `add`,
  `merge`, `either`, `cases`, `stringify`); a contract node `x-telo-value-schema-from:
  /expr` is typed from it, and `x-telo-property-name-of` holds a name to it.
- A rule's `kinds:` lists kinds `satisfies(<bound declaration>, kinds.<n>)`
  asks about, extending kinds included.
- To reuse a closed shape's members, point at them
  (`$ref: "telo://Self/Bound#/properties/inputs"`); never copy annotations.
- A verifier backed by an authorization server declares `issuer`, typed from
  `Auth.Issuer`: a reserved key a transport reads for discovery metadata.
- A credential source needing the body publishes `readsBody`. Single-use links
  and codes are `one-time`'s; a library hiding whether an account exists issues
  for every subject. Per-client guessing limits are the mount's
  `authentication.throttle`.

## The importer contract

A library's inputs are its public contract. Give each a `type`, a
`description`, and a `default` only where one is right for every importer.

- **`variables` / `secrets`** — JSON Schema entries, no `env:`. A credential
  is a `secret`; a base URL, a limit or a name is a `variable`. Anything an
  importer would want to point elsewhere (a vendor's base URL, a token) is an
  input from the start. What it supplies is checked against the entry at the
  import, statically and at init, so declare each entry's real type (`type: integer`,
  `x-telo-type: Telo.Url`); text in a value type's encoding is decoded first.
- **`resources`** — instances the library **borrows** from its importer,
  constrained by kind only:

  ```yaml
  kind: Telo.Library
  metadata: { name: Orders, version: 1.0.0, description: … }
  imports:
    Sql: oci://ghcr.io/telorun/sql@<version>#<pin>
  resources:
    connection:
      kind: Sql.Connection
      description: The database orders are written to.
  ```

  Inside, `!ref connection` and `resources.connection.<field>` work as for a
  local resource. The importer supplies `resources: { connection: !ref db }`
  at its import; the library never tears it down or exports it. Use it
  when two libraries share one instance.
  Mark an entry `optional: true` when the library can offer a default of its
  own: `resources.<input>` is then nullable, the default is a declaration-position
  `!if` on `resources.<input> == null`, and `!ref <input>` is legal only in a branch
  proving it present. A member that must be registered with a collector (a
  schema's tables, a server's mounts) is never such a default: only the
  collector's own module lists its members.
- **`needs`** — what the library depends on but cannot create (a database's
  address and credentials, a signing key), each entry naming a **need type**:
  `needs: { databaseAccess: { kind: Fx.DatabaseAccess, version?, features?, optional?, parameters? } }` — a stated `version` / `features` must reach a reference slot that `observes` it (`NEED_CONSTRAINT_UNVERIFIED`).
  Prefer a need over `variables` / `secrets` here: it is typed, an importer that does not use it writes nothing, and a sensitive
  field is redacted wherever it reaches. Inside, read it by field —
  `resources.databaseAccess.url` — or hand it whole to a slot taking its need
  type (`!ref databaseAccess`). The importer
  supplies it whole (`needs: { databaseAccess: !ref <its own need or
  fulfilment> }`) or field by field (`needs: { databaseAccess: { url: … } }`);
  one nobody supplies reaches the application, read from the environment at load (`TELO_NEED_<PATH>__<FIELD>`, or the name an application need's `env:` binds); a required one with none set is
  `ERR_NEED_UNMET`. A need type is a `Telo.NeedType` document (`fields`,
  `required`, `parameters`) exported through `exports.kinds`, named for what
  it hands over — `<Thing>Access` for the address and credentials
  of something outside the application. A host supplies a need type
  of your own from an application serving the provisioner protocol, which its
  admin registers as an offering. A library that serves HTTP and needs to know
  its own address (for absolute links, or to route by host with a mount's
  `hostnames`) declares `Telo.PublicUrl` /
  `Telo.PublicHostPattern` with no parameters; the application declares its
  own, naming a port, and forwards it whole — anything else is
  `NEED_ROOT_SUPPLY_REQUIRED`. A library that keeps files across restarts
  declares a `Telo.DurableDirectory` need (`size`, `access`) and reads it as
  `resources.<need>.path` — never a data directory as a variable; one
  directory forwarded to two needs is `NEED_DIRECTORY_FORWARDED_TWICE`. Never name a router like a need: they share one
  namespace.
- **`lifecycle`** — `isolated` (the default) gives every import declaration
  its own instantiation: for a library whose instances are the
  importer's (a client, a formatter). `shared` gives the application
  one instantiation every import at any depth resolves to: for a library that **owns** something several others need. Every
  import of a shared library must then agree on configuration and needs (`SHARED_LIBRARY_CONFLICT`).

## A library's own texts — by key

Texts an importer writes (a page title, a label in its manifest) are `Text`
values, translated by their source text; an input typed
`$ref: "telo://manifest#/$defs/Text"` takes one in the importer's `lang:`,
read as a `TextRecord`. Texts the LIBRARY shows on its own —
a button's "Save", a pager's range, a validation message — have stable ids and
are declared once by key, so translating them never collides with an
importer's identical text:

```yaml
kind: Telo.KeyedTranslations
metadata: { name: Translations }
keys:
  save: Save
  pagerRange:
    message: "{$first}–{$last} of {$total}"
    values: { first: { type: integer }, last: { type: integer }, total: { type: integer } }
```

The source wording is in the library's `lang:`, which it must declare. The
document declares the kind `<Library>.Translations`: export it, and an
application translates the keys in a catalog of it (`lang:` plus `messages:`)
listed in its `translations:`. A kind whose resources show the set names it on
its schema root, `x-telo-text-keys: [Self.Translations]`, and its controller
reads each key per served language from `ctx.translations.keyed()`; a kind
extending it shows the same sets unless it names its own. Anywhere else the
annotation is refused.

`telo check` warns `MESSAGE_TRANSLATION_MISSING` for every key a served language lacks;
keep a test application listing every catalog the library ships, so its check
proves the translations complete.

## Names, descriptions and metadata

- **Case encodes what a name denotes.** `PascalCase` for types — the
  library's `metadata.name` (it becomes the kind prefix, and holds no dot),
  kinds, import aliases, `Telo.JsonSchema` shapes. `camelCase` for values —
  resource instances, steps, `variables` / `secrets` / `resources` keys.
  A name matches `^[A-Za-z_][A-Za-z0-9_]*$` and is no CEL keyword: no hyphen,
  no dot. An application's `env:` is `SCREAMING_SNAKE_CASE`;
  directories and published repository names are `kebab-case`.
- **`metadata.description` is search text** on the library and on every kind:
  one paragraph of 40–60 words leading with what it does, in a searcher's
  words. No kind or role names, no backend names
  in a generic library, no comparison with siblings, no history. A kind's description states its operation, inputs, outputs
  and failure.
- **`metadata.categories`**: display labels, never repeated in the
  description. Reuse one: `AI`, `Compute`, `Configuration`, `Coordination`, `Data`,
  `Observability`, `Performance`, `Reliability`, `Scheduling`, `Storage`,
  `Streaming`, `Testing`, `Transport`, `Visualization`.
- **`metadata.license`** names the license of the library's own files (an
  SPDX identifier), its file beside `telo.yaml`.

## Keeping consumers working

A library renaming or reshaping what importers write ships the repair as
`migrations:` on its `Telo.Library`, keyed by diagnostic code: rules
`rewrite: Self.<Type>` with a closed `match` disjoint from the current schema,
changing only what it names (`remove`, `move`, `copy`, literal `set`). Prove
each with a fixture under `tests/__fixtures__/manifest-migrations/`; deleting
one breaks dependents.

## Declaring the runtime it needs — `requires:`

`requires: { telo: ">=<release>" }` is the oldest Telo that reads your syntax,
so an older runtime reports one `MODULE_REQUIRES_NEWER_RUNTIME` instead of a
schema error in your file. It is a floor only; an upper bound, `^`, `~`, a
bare version, `||` and wildcards are `REQUIRES_INVALID`. `telo release floor` measures it.

What measurement cannot see goes in `restrictions:`, each entry with a
`reason`: a runtime feature, a Node bound, a ceiling found after publishing.
To restrict a published version, publish a later one whose entry `versions:`
covers it.

## Inline or named

Declare a resource **inline at its use site** when it is held once (`invoke: { kind: Sql.Query, connection: !ref db }`), with a `metadata.name` only when something else names or exports it. Give it its own top-level document when several places hold it or it is listed in `targets:`. A router mounted on a server stays named, testable alone. For a kind declaring no `name` field, `{ kind, name }` is the removed reference form (`INVALID_REFERENCE_FORM`) — write `!ref <name>`.

## Testing a library

A library's tests live in its own `tests/` directory and **import the library
by relative path** — `Orders: ../` — so they see what an importer sees:

```yaml
kind: Telo.Application
metadata: { name: PlacesAnOrder, version: 1.0.0 }
imports:
  Orders:
    source: ../
    resources: { connection: !ref db }
  SQLite: oci://ghcr.io/telorun/sqlite@<version>#<pin>
  Assert: oci://ghcr.io/telorun/assert@<version>#<pin>
targets:
  - !ref placesAnOrder
---
kind: SQLite.Connection
metadata: { name: db }
file: ":memory:"
---
kind: Telo.Sequence
metadata: { name: placesAnOrder }
steps:
  - name: schema
    invoke: { kind: SQLite.Command, connection: !ref db }
    inputs: { sql: "CREATE TABLE orders (id text PRIMARY KEY, sku text NOT NULL)" }
  - name: place
    invoke: !ref Orders.placeOrder
    inputs: { id: o-1, sku: ABC }
  - name: assert
    invoke: { kind: Assert.Equals }
    inputs:
      actual: !cel "steps.place.result"
      expected: { id: o-1 }
```

- One file per behaviour, named after it, plus a suite (`tests/telo.yaml`, a
  `Test.Suite` with `include: ["*.yaml"]` and `exclude: ["telo.yaml",
  "**/__fixtures__/**"]`). Fixtures go under `tests/__fixtures__/`.
- Supply `variables`, `secrets` and `resources` at the import, as an
  importer would — a dummy secret, a local database, a mock server's URL.
  Never call a real third-party service: stand an `Http.Server` with canned
  routes in the test's `with:` scope and point the library's base-URL
  variable at it.
- Test an exported kind by declaring an instance of it in the test (`kind:
  <Alias>.<Kind>`); test an exported instance by invoking it.
- Pin each refusal the library owns — a resource rule, a malformed input —
  with a fixture manifest under `tests/__fixtures__/` that writes the mistake,
  run by `Assert.Manifest` expecting its diagnostic code (and `runFails` for
  what the kernel refuses at boot).
- A test that needs a real database or queue starts it as a container; see
  [Writing integration tests that start a real service](./write-integration-tests.md)
  (`guide_write_integration_tests` over MCP).
