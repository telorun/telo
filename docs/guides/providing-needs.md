---
description: "Provision what an application needs before starting it: read the needs report, set one environment variable per field, and know how each variable is named, read and checked."
---

# Providing needs

An application, and every library it imports, may declare **needs** — typed
requests for something it cannot create itself, such as the address and
credentials of a database (see [Declaring a need](./declaring-a-need.md)).
A need that no import supplies reaches the application being run, and is read
from the environment when it loads. Nothing is fetched, provisioned or asked of
a host at boot. The one other door is an application that runs it: a parent
starting it with `App.Instance` supplies its needs by name (see
[Needs supplied by a parent](#needs-supplied-by-a-parent)).

Whoever starts the application — a person, a CI job, an operator — reads the
needs report, provides each entry, and sets its environment variables.

## The needs report

```bash
telo needs report ./shop
```

lists, with nothing booted, every need the application reads from the
environment, and then the child applications its resources run:

```
databaseAccess  DatabaseAccess (oci://ghcr.io/acme/postgres-types)
  declared by ./
  version >=16.0.0
  features pgvector
  url  DATABASE_URL  bound, required, sensitive

Orders.cache  DatabaseAccess (oci://ghcr.io/acme/postgres-types)  optional
  declared by ./orders
  url  TELO_NEED_ORDERS__CACHE__URL  derived, required, sensitive
  schema  TELO_NEED_ORDERS__CACHE__SCHEMA  derived, optional

data  DurableDirectory (Telo)  required when DATABASE_URL is unset
  declared by ./
  parameters {"size":"1Gi","access":"single-writer"}
  path  TELO_NEED_DATA__PATH  derived, required
```

A need supplied at an import is not in it: it is the importer's, not the
environment's. A supply written behind a choice — `needs: { db: !if { if: !cel
"variables.flag1", then: !ref db } }`, at an import of the application or at a
library's own import through what the application binds its input to — is a
supply only where the option taken writes it: the report lists the need
`required when` the other options are taken, and a run on one of those reads
it from the environment as it reads an unsupplied one. The report carries no values. Beside each need's type it says
whether the application needs it: `optional`, `required`, `required when
<sentence>` for one only some configurations need, or nothing for one no
configuration reaches — the sentence names the variables that decide it, as
`telo run <app> --help` does.

Under `-o json` it is a versioned document — fields are added within a
version, never changed:

```json
{
  "reportVersion": 1,
  "dimensions": [
    { "key": "needs.databaseAccess", "values": ["present", "absent"], "env": ["DATABASE_URL"] }
  ],
  "needs": [
    {
      "path": "Orders.cache",
      "declaredBy": "./orders",
      "type": { "module": "oci://ghcr.io/acme/postgres-types", "name": "DatabaseAccess" },
      "version": null,
      "features": [],
      "parameters": {},
      "optional": true,
      "required": false,
      "fields": {
        "url": {
          "env": "TELO_NEED_ORDERS__CACHE__URL",
          "envSource": "derived",
          "required": true,
          "sensitive": true
        },
        "schema": {
          "env": "TELO_NEED_ORDERS__CACHE__SCHEMA",
          "envSource": "derived",
          "required": false,
          "sensitive": false
        }
      }
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `dimensions` | Every dimension the application's configurations are decided over — a `variables:` / `secrets:` value a choice reads, an optional need's presence (`needs.<need path>`), a library's optional resource input's (`resources.<input>`) — as `{ key, values, env, member? }`: its key, its values (`present` / `absent` for a presence), the environment variables its value is read from (a need's required field variables, plus `TELO_HOST_STATE_DIR` for a `Telo.DurableDirectory` and the URL templates for a `Telo.PublicUrl`), and `member` for a dimension projecting one member off its input. A `requiredWhen` is keyed by these. |
| `path` | The need path: its name beneath each importer's alias, `.`-separated. A `lifecycle: shared` library's needs sit beneath its own name, directly under the root. |
| `declaredBy` | The module declaring the need. |
| `type.module`, `type.name` | The need type: the module declaring it, and its name there — `Telo` for a type the kernel declares (`Telo.PublicUrl`, `Telo.PublicHostPattern`, `Telo.DurableDirectory`). A type's identity does not depend on the module's version. |
| `version` | The version range the fulfilment must be within (`>=16.0.0`), or `null` when the need states none. A consumer of the need reports the real version and the kernel refuses one outside it with `ERR_NEED_UNMET`, naming the variable it was read from. |
| `features` | The features the fulfilment must carry, `[]` when it asks for none. Checked the same way. |
| `parameters` | What the need asks of its fulfilment, as the need type's `parameters` schema admits, with every default that schema declares filled in — so a host reads `size: 1Gi` from a `Telo.DurableDirectory` that wrote no parameters, and never restates a type's defaults. `{}` when the type declares none. |
| `optional` | Whether the application runs without it. |
| `required` | Whether some configuration of the application needs it — one whose resources and fields that exist there read it, `!ref` it or forward it to a library needing it. An optional need is never required. |
| `requiredWhen` | The configurations needing it, as partial assignments keyed by dimension (`[{ "needs.databaseAccess": "absent" }]`; a dimension an entry leaves out holds every value); absent when every configuration or none needs it. |
| `fields.<field>.env` | The one environment variable the field is read from. |
| `fields.<field>.envSource` | `bound` — named by the application's `env:`; `derived` — from the need path. |
| `fields.<field>.required` | Whether the need type requires the field. |
| `fields.<field>.sensitive` | Whether the field is sensitive — the need type marks it `x-telo-sensitive`, or its value type declares a sensitive member (a `Telo.Url`'s password): its value is redacted wherever it is logged. |

A dimension's `key` is a label: it is compared only with the `dimensions` of its
own document, and its spelling may differ between telo releases. To provide a
value, read `env`, and `path` for a need; never take a key apart.

A module location (`declaredBy`, `type.module`) is a registry or URL location
with no `@<version>` and no `#<pin>`, or — for a module on the filesystem — its
path relative to the application's directory, prefixed `./`; a module's
`telo.yaml` is named by its directory, as an import names it. The application
itself is `./`.

A manifest the kernel would refuse has no report: `telo needs report` prints
the refusals instead and exits 1, with nothing on stdout.

## One environment variable per field

Each field of a need is read from exactly one name:

- **Bound** — the application's own need may name it with `env:`
  (`env: { url: DATABASE_URL }`). A bound name replaces the derived one; the two
  are never both read.
- **Derived** — every other field: `TELO_NEED_`, then each segment of the need
  path and the field, in upper case with `_` at its word boundaries, joined by
  `__`. A word boundary falls before an uppercase letter that follows a lowercase
  letter or a digit, and before the last uppercase letter of a run that a
  lowercase letter follows.

| Need path | Field | Variable |
|---|---|---|
| `Orders.databaseAccess` | `url` | `TELO_NEED_ORDERS__DATABASE_ACCESS__URL` |
| `HTTPServer.dbAccess` | `url` | `TELO_NEED_HTTP_SERVER__DB_ACCESS__URL` |
| `sessionKey` | `value` | `TELO_NEED_SESSION_KEY__VALUE` |

Two fields that would read one name — two aliases one word boundary apart, or a
need's name that a `variables:` / `secrets:` / `ports:` entry already binds —
are refused before anything runs (`NEED_ENV_NAME_COLLISION` at `telo check`,
which builds every imported library whole, and `ERR_NEED_ENV_NAME_COLLISION` at
load). Rename an alias or a need, or bind a name with `env:`.

Renaming an import alias or a need moves its derived names: a variable an
operator set for the old path is no longer read, and the report shows the new
one.

## How a need is read

1. **Supplied at an import** — whole or field by field — or, for an
   application's own need, **supplied by name by the parent running it**. Its
   variables are not read, and no host value answers it.
2. **Otherwise from the environment**, at load, before any resource
   initializes:
   - each set variable is decoded against its field's schema as a root
     variable's is — integers and booleans read as such, an object or array as
     JSON, a host path resolved against the working directory. A value that does
     not decode is refused with the application's other input failures, as one
     `ERR_MANIFEST_VALIDATION_FAILED` naming the variable; a sensitive field's
     value is never printed;
   - when any variable of a need is set, every required one must be
     (`ERR_NEED_PARTIALLY_SUPPLIED`, naming which are set and which are not);
   - a required need with none set is `ERR_NEED_UNMET`, naming its path, its
     type, the declaring module and every variable to set — when the
     configuration the application starts in needs it (`required`,
     `requiredWhen` above). One it does not need, and an optional need, with
     none set is `null`, so the database example starting on PostgreSQL never
     asks for the `data` directory it reads only on SQLite.
3. **Otherwise asked for**, when `telo run` is at a terminal and those two
   refusals are the only reason the load would fail: each missing required field
   is asked like any other missing input (a sensitive one without echo), its
   answer read as the variable's text would be and delivered only into the need
   — never set as the variable. A generated key or password is never asked for
   (see [Generated keys and passwords](#generated-keys-and-passwords)). See
   [Being asked for what is missing](./configuration.md#being-asked-for-what-is-missing).

A need whose presence, or a closed member of whose field, decides an `!if` /
`!switch` (`needs.<name> != null`, `needs.<name>.url.scheme`) is read
first, before the documents are expanded, so the branch the application starts
on is known before anything is created: an optional need is `present` when
every required variable of it is set (or, for `Telo.DurableDirectory`, when
`TELO_HOST_STATE_DIR` answers it, and for a generated key or password, when
`TELO_HOST_SECRET_SEED` does), `absent` when none is, and some but not all
set is `ERR_NEED_PARTIALLY_SUPPLIED` there. So is the presence of every optional
need a library leaves to the environment in the configuration taken — read once
the choices are decided, since a supply a choice writes decides whether the need
is left there — whether or not a choice reads it, since it decides which of the
library's needs the application needs. The value
each such dimension took is in `Kernel.Starting`'s `configuration`, keyed by the
need's path (`needs.databaseAccess`, `needs.Orders.databaseAccess`). A
library's choice reads the need its import bound, never the environment a
second time.

Once read, a need's variables are hidden from the running application, by
exact name: a controller reading one through `process.env` or `ctx.env` gets
`undefined` and a warning. A need's values reach only the module that declared
it, as `needs.<name>.<field>`.

## Public addresses

An application declares every address it is reached at as a need of a
kernel-declared type naming a port — one address as `Telo.PublicUrl`, a family
of tenant hosts as `Telo.PublicHostPattern` (see
[Writing a need type](../extend/need-types.md#kernel-declared-address-types)). Its
`Http.Server` mounts name those needs, so the manifest never holds a domain
name; whoever runs it is the **host** of those addresses.

### What a host does

A host serves an application's addresses in one of two modes.

**Report mode** — the host reads the needs and supplies every one. Every kind
of address is servable this way.

1. It reads `telo needs report -o json`. Each address need gives its type,
   `parameters` (`port`, `primary`, `customDomains`) and the variable its field
   is read from.
2. It gives each `Telo.PublicUrl` a URL that collides with no other, routes its
   host to the port and sets `url`. `primary` marks the need it gives its main
   address.
3. It gives each `Telo.PublicHostPattern` a pattern in either form that
   collides with no other, routes every matching host to the port and sets
   `pattern`.
4. It may route further domains — exact, or `*.` wildcards — to the port of a
   `customDomains` need. It supplies nothing for them.

**Template mode** — the host states its naming and the kernel derives each
address.

1. It sets `TELO_HOST_PUBLIC_URL_TEMPLATE`, and
   `TELO_HOST_PUBLIC_URL_SECONDARY_TEMPLATE` when it can serve several
   addresses on one port. It reads nothing about the application before boot.
2. It routes each host the kernel announces on `Kernel.PortsResolved` — a
   port entry carries `publicUrls: [{ need, host }]` when a `Telo.PublicUrl`
   names that port — to its port, again on every load.
3. It answers `Telo.PublicUrl` only. A pattern or a `customDomains` need comes
   from the environment, and whoever sets it acts as the host for it.

In both modes the host routes without changing the request (the path
unchanged, `Host` as the client sent it), never routes one hostname and port
to two ports, supplies origins, owns TLS, certificates and DNS, may redirect a
domain instead of routing it, and leaves unsupplied any need it cannot serve —
the load is then `ERR_NEED_UNMET`, naming the variable.

### Deriving addresses from the templates

A `Telo.PublicUrl` whose variable is not set is answered from the two host
values. Each is an `http` or `https` origin with nothing after the host or
port, `{port}` optional in its host; the secondary's host must hold `{label}`,
and the main template must not. Any other value is `ERR_NEED_HOST_VALUE_INVALID`,
naming the variable and never its value. The templates are read only when the
application declares a `Telo.PublicUrl`.

1. **The label** of a need is its name lowercased, `_` written `-`: `admin` is
   `admin`, `admin_api` is `admin-api`.
2. **The base** of a need is the main template with `{port}` replaced by its
   port's number; a main template without `{port}` is one base for every need.
3. **Among the needs sharing a base,** the primary gets the base; with no
   primary there, the only need sharing it gets it.
4. **Every other need** gets the secondary template with `{label}` and
   `{port}` replaced. With no secondary template it is not answered, and is
   `ERR_NEED_UNMET` unless its variable is set.
5. **A derived first label** over 63 octets, or starting or ending with `-`, is
   `ERR_NEED_HOST_VALUE_INVALID`, naming
   `TELO_HOST_PUBLIC_URL_SECONDARY_TEMPLATE` and the need.

With `TELO_HOST_PUBLIC_URL_TEMPLATE=https://{port}-s1.example.dev` and
`TELO_HOST_PUBLIC_URL_SECONDARY_TEMPLATE=https://{label}--{port}-s1.example.dev`,
a primary `site` on port 8080 reads `https://8080-s1.example.dev` and an `admin`
beside it `https://admin--8080-s1.example.dev`. A `Telo.PublicHostPattern` is
never answered from a template. Both host values are hidden from the running
application, as a need's variables are, and an application started with
`App.Instance` does not inherit them.

### Collisions

Before any resource initializes, two address needs no host could route apart
are refused with `ERR_NEED_PUBLIC_URL_COLLISION`, naming both needs, their
ports and the host:

- on one port, two URLs with the same host, or two patterns with the same
  literal suffix in the same form — matching ignores the port;
- on two ports, the same host or pattern on the same effective port (the
  explicit one, or 80 for `http` and 443 for `https`).

`http://localhost:8080` and `http://localhost:8081` on two ports do not
collide. An exact host a pattern on the same port also matches is not a
collision: the server's precedence decides.

### Locally

Set each address need's variable: `TELO_NEED_SITE__URL=http://localhost:8080`,
`TELO_NEED_ADMIN__URL=http://admin.localhost:8080`, and for a pattern
`TELO_NEED_TENANTS__PATTERN=http://*.tenants.localhost:8080` — browsers resolve
`*.localhost` to loopback.

### Sharing a local run

`telo run --share` is a template-mode host for one local run. It takes a share
from a runner, hands the share's two templates to the kernel verbatim as
`TELO_HOST_PUBLIC_URL_TEMPLATE` and `TELO_HOST_PUBLIC_URL_SECONDARY_TEMPLATE`
(composing no hostname itself, so the runner stays the authority on its naming),
and tells the runner on every load which `tcp` ports `Kernel.PortsResolved`
announced. Each port is reachable at its own `<port>-<id>` address, plus every
`Telo.PublicUrl` address the templates derive; a `Telo.PublicUrl` whose variable
you set keeps it, and a pattern or `customDomains` need still comes from the
environment. Setting either template beside `--share` is refused, since the
share is the host. See [Sharing a local run](./sharing-a-local-run.md).

## Durable directories

An application asks for persistent storage on disk as a need of the
kernel-declared type `Telo.DurableDirectory` (see
[Writing a need type](../extend/need-types.md#kernel-declared-durable-directories)).
Its one field, `path`, is a directory; the application reads it as
`needs.<name>.path`.

### What the application may rely on

- **`size`** — `parameters.size`, a whole number followed by `Mi`, `Gi` or `Ti`
  (`512Mi`, `5Gi`, `1Ti`), default `1Gi`. It is the least the application
  needs: a host may give more, and may refuse a size it cannot give. Nothing
  measures it; a full directory reaches the application as the operating
  system's own error (`ENOSPC`). Any other spelling (`5GB`) is refused before
  the application runs.
- **`access`** — `single-writer` (default) or `shared`.
  - `single-writer`: at most one running instance of the application has the
    directory at any moment, a rollout or a restart included. A host never runs
    two at once over it, and the application may rely on that — SQLite does.
  - `shared`: every instance has the directory at once, on different machines.
    File locking across them is not reliable, so the application coordinates
    its own writes. SQLite is not safe on a `shared` directory.
- **What persists** — the contents survive restarts, reloads, new deployments
  and new versions of the application, for as long as the host keeps the
  storage. The directory is empty the first time. Nothing here is a backup.
- **Usable before it is used** — however the path was supplied, the kernel
  checks that it names a directory the process can write to, and creates it
  when absent: before any resource initializes for one read from its variable
  or the state directory below, when the import initializes for one an import
  supplies field by field, and when it is created for a fulfilment the
  manifest writes. Otherwise it is refused with `ERR_NEED_DIRECTORY_UNUSABLE`,
  naming the need, where the path came from and what was wrong — not a
  directory, not writable, cannot be created — never what the directory holds.

### What a host does

A host supplies a durable directory in one of two ways.

**Per need** — each need gets storage of its own, with its own size and
access. The host reads `telo needs report -o json`, mounts a volume for each
`Telo.DurableDirectory`, and sets the variable the report lists for its `path`
field to the mount (`TELO_NEED_UPLOADS__PATH`, or the name `env:` binds). It
sets no `TELO_HOST_STATE_DIR`. A renamed need gets a new path and a new
variable, so the host sees a need it has no storage for; recovering the old
storage under the new name is the host's job.

**One state directory** — the host sets `TELO_HOST_STATE_DIR` to a directory
it owns for this one application. Every `Telo.DurableDirectory` whose variable
is not set is then the directory `<state dir>/needs/<need path>`, the need path
written `.`-separated (`needs/uploads`, `needs/Orders.uploads`), created at load
when absent. Nothing is stored beside it, so the same state directory gives the
same directories on every restart, reload and redeployment.

A state directory serves exactly one application: two applications sharing
one would read each other's directories. `TELO_HOST_STATE_DIR` is hidden from
the running application, as a need's variables are, and an application started
with `App.Instance` does not inherit it — it is handed a state directory of its
own instead (below).

### Child applications under a state directory

An application started by a resource that runs a child (`App.Instance`) gets
its own state directory, `<state dir>/apps/<path>`, the path being the
resource's module path and name joined with `.`: `apps/web` at the root,
`apps/Admin.web` for the `web` of a library imported as `Admin`; a resource declared in a `with:` scope sits beneath its
holder, as a scoped import's needs do (`apps/seq.web`). The kernel creates the
directory at load, and it is the
child's `TELO_HOST_STATE_DIR`, so the child's durable directories sit at
`apps/web/needs/<need path>` and its own children nest beneath it.

The needs report lists those child applications too. `-o json` carries them as
`applications: [{ path, needs }]`, each `path` spelled as the directory is
(`web`, `Admin.web`, `seq.web`) and `needs` the needs the child reads from the
environment as an application of its own; a child that runs children of its own
carries them as `applications` beneath it. A child whose source is computed is
only known when it starts, so it is listed with no needs. A child that does not
load refuses the report.

### Renamed needs under a state directory

Renaming a need, or the import alias it is reached through, gives it a new
path, and so a new, empty directory; renaming a child application's instance
does the same for `<state dir>/apps/`. At load, an entry under
`<state dir>/needs/` that no `Telo.DurableDirectory` need of the application
names, or under `<state dir>/apps/` that no child application of it names, is
an orphan:

- when the load would create a fresh directory while an orphan exists, it is
  refused with `ERR_NEED_ORPHANED` before any resource initializes, naming both
  paths. Move the old directory to the new path to keep its files, or delete it;
- otherwise the orphan is reported as a warning (`NEED_ORPHANED`).

Nothing is moved or deleted automatically.

### Locally

Set the need's variable to a directory — `TELO_NEED_UPLOADS__PATH=./data/uploads`,
read against the working directory — or set the state directory once for
every need:

```bash
TELO_HOST_STATE_DIR=./data telo run ./shop
```

With neither the environment nor an env file naming `TELO_HOST_STATE_DIR`,
`telo run` sets it for you, without asking and under `--no-input` too:
`<workspace dir>/.telo/state/<app directory relative to it>/_` — `.telo/state/_`
for an application at the workspace directory (the one holding
`telo-workspace.yaml`, else the application's own), `.telo/state/apps/web/_` for
`apps/web`. Each application gets a state directory of its own, so two of them
declaring `uploads` never share a directory or report each other's as orphans;
the `_` leaf keeps one application's directory from ever being another's
`needs/` or `apps/`. It is derived on every run from where the application is,
so nothing is saved, and `TELO_CACHE_DIR` does not move it. A packaged
executable that is not a desktop app, and an application run from an `http(s)`
or `oci://` address, anchor at the working directory instead
(`.telo/state/_`). A desktop host keeps its per-user `state/`, and a runner sets
its own value, which wins. `.telo/` holds the disposable `cache/` and this
`state/`: delete `.telo/cache` to clear the cache, never the whole of `.telo`.

## Generated keys and passwords

An application or library that needs key material or a password asks for it
as a need of one of two kernel-declared types, written with no import:

```yaml
needs:
  sessionKey: { kind: Telo.GeneratedSecretKey, parameters: { bytes: 32, encoding: base64url } }
  dbPassword:
    kind: Telo.GeneratedPassword
    parameters:
      length: 24
      characterSets:
        - { characters: abcdefghijklmnopqrstuvwxyz, minimum: 1 }
        - { characters: ABCDEFGHIJKLMNOPQRSTUVWXYZ, minimum: 1 }
        - { characters: "0123456789", minimum: 1 }
```

- **`Telo.GeneratedSecretKey`** — field `key` (sensitive): exactly `bytes`
  bytes (16–1024) written in `encoding` — `base64url` (unpadded),
  `base64url-padded`, `base64` (RFC 4648 §4, padded) or `hex` (lowercase).
- **`Telo.GeneratedPassword`** — field `password` (sensitive): exactly
  `length` characters (1–1024) drawn from the union of `characterSets`, at
  least `minimum` (default 0) of each set. A set's `characters` are printable
  ASCII (`!` to `~`), no character twice within or across sets, and the
  minimums sum to at most `length`.

Both parameters of each type are required, on a library's need as on an
application's; a parameter outside these rules is refused before the
application runs.

### Where the value comes from

In this order:

1. a `needs:` supply at the import or the `App.Instance` reaching the need;
2. the field's variable — `TELO_NEED_<PATH>__KEY` / `TELO_NEED_<PATH>__PASSWORD`
   (`TELO_NEED_SESSION_KEY__KEY`), or the name the need's `env:` binds;
3. the host value `TELO_HOST_SECRET_SEED` — 32 bytes as unpadded base64url —
   from which the kernel derives the value.

A field of either type is never asked for at a terminal. With none of the
three, the load is refused with `ERR_NEED_UNMET`, naming `TELO_HOST_SECRET_SEED`
and the need's variable; a seed that is not 32 bytes of unpadded base64url is
refused with `ERR_NEED_HOST_VALUE_INVALID`, naming the variable and never its
value.

At a terminal, `telo run` asks one question in place of the fields — the host
value is the one missing input, marked as one the host can make:

```text
TELO_HOST_SECRET_SEED is not set — generate one and save it to .env.local? [Y/n]
```

The file is the workspace's sensitive env file (the last sensitive entry of
`env.files`, `.env.local` by default, beside the manifest, or in the working
directory for a packaged app). Yes generates 32 random bytes, appends
`TELO_HOST_SECRET_SEED=<seed>` there (with a warning when the file is not
git-ignored) and goes on; every later run reads the seed from that file, so the
keys and passwords stay the same. Generating and saving are one step — a seed is
never used unsaved — so a file that cannot be written refuses the run naming it,
and No ends in `ERR_NEED_UNMET`. Under `--no-input`, a pipe or CI nothing is
asked and nothing is written; a `--watch` session asks once. It never arises for
a desktop host or a runner's session, which supply the seed themselves.

```bash
export TELO_HOST_SECRET_SEED=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d =)
telo run ./shop
```

**A supplied value is held to the need's parameters.** A key must decode under
its `encoding` to exactly `bytes` bytes and be that encoding's canonical text
(lowercase hex, padding exactly as the encoding names); a password must be
exactly `length` characters of its sets with every `minimum` met. That holds
for the variable, a parent's or importer's `needs:` supply and a fulfilment's
`fields:`: a literal that fails is refused by `telo check`, and any value that
fails is refused with `ERR_NEED_VALUE_INVALID` before any resource
initializes, naming the need, where the value came from and the rule broken —
never the value.

### The derived value's identity

The kernel never stores a derived value: it is a pure function of the seed and
of the outermost need's kind, need path and parameters (defaults filled), so
the same seed gives the same value on every restart, reload and resume, and
two needs, the two types or two parameter sets never share one. The derivation
is HKDF-SHA256 over the seed; its exact rule and the vectors every kernel meets
are in [the generated-secret vectors](../../kernel/generated-secret-conformance/README.md).

- **Renaming the need, moving it into a library, or changing a parameter gives
  a new value**, and nothing reports it — a library's need sits at
  `<Alias>.<need>`. To keep a value across such a move, keep the old root need
  and forward it whole to the library's need: the library then reads the
  root's value.
- **Two applications under one seed share a value** for one need path, type and
  parameter set. A seed serves exactly one application, as a state directory
  does; give each application its own.
- `TELO_HOST_SECRET_SEED` is hidden from the running application, as a need's
  variables are, and an application started with `App.Instance` never inherits
  it: a child declaring either type is refused at its start unless its
  instance supplies the need (`needs: { sessionKey: !ref sessionKey }`), and
  then reads the parent's value.

A need forwarded whole states every parameter of the need it supplies with an
equal value: a library asking for 32 bytes breaks on 64, so "at least" does not
apply, and a differing `bytes`, `encoding` or `characterSets` is refused by
`telo check` and before the application runs.

## Desktop hosts

`Telo.DesktopHost` is the need a desktop application asks the desktop shell for.
When neither of its variables is set, `telo run` is the desktop host: it shows
the application's windows and tray icons itself, keeps one instance running per
`identifier` (a second start shows the first one's windows and exits 0), serves
the windows' origin on `127.0.0.1` at a port it remembers across launches, and
supplies that port to the root's `ports:` entry the need names, so its variable
needs no value. A start with no display, or on macOS older than 14, is refused
before anything runs (`ERR_DESKTOP_HOST_UNAVAILABLE`). Under `telo run --watch` one host serves every generation, keeping the windows and tray icons across edits.

While the application starts, the host shows the need's splash screen
(`splashScreen`: `false` for none, a drawn screen, or a page of the module; see
`desktop`'s hosts guide) until the application's first visible window replaces
it. An input nothing supplies is asked in a form in a separate window (a masked
field for a secret, a choice for an `enum`); `--no-input` refuses instead, as in
a terminal. If the application fails to boot, that window shows the same
diagnostics `telo run` prints, and the run exits 1 when you close it.

Only the application's own windows reach the origin: a window's first load is
on a second loopback port of the host's own — the host origin, assigned at every
launch — which exchanges a one-time code for a cookie and sends the window on to
its page; cookies ignore the port, so the cookie works on both. The host answers
`403` to a request without the cookie or with another `Host` or `Origin`. Every
page the host itself shows a window is served on the host origin, so the web app
owns every path of its own origin. The origin is
`http://127.0.0.1:<port>`; the port is the `default:` of the root's `ports:`
entry when it declares one, else a number remembered in the application's
per-user directory. When it cannot be bound a new one is recorded and
`DESKTOP_ORIGIN_CHANGED` names both origins, so browser storage keyed by the
origin is lost once. Where the session has no tray, a `Desktop.TrayIcon` is
skipped with `DESKTOP_TRAY_UNAVAILABLE` and windows declared `visible: false` are
shown. The helper that owns the windows, `telo-desktop-host`, is the packaged
app's own, a source checkout's build, or the release's download; set
`TELO_HOST_DESKTOP_HELPER` to an absolute path to use another (a test and
development seam). `telo package` writes the application as a macOS `.app`, a
Windows GUI `.exe` or a Linux executable
([Packaging an app](./packaging-an-app.md)).

Another shell supplies the need like every root need, from the environment: its
control channel is `TELO_NEED_<NEED>__ENDPOINT` (a `unix:` or `npipe:` address)
and `TELO_NEED_<NEED>__TOKEN` (sensitive), or the names the need's `env:` binds.
`telo run` then starts no helper, takes no lock, binds no port and admits
nothing. Setting one and not the other is refused as partly supplied.
`telo needs report` lists the parameters (`identifier`, `productName`, `icon` as
a module-relative path, `port`, `showInDock`, `callbackPaths`, `splashScreen`) and both
variables. A runner never supplies one.

### External sign-in

A web app that signs in through an external identity provider needs no change to
run in a window. A navigation to another origin never loads in the window: an
`http` or `https` one opens in the system browser, and the sign-in returns
through the origin, so the app's own redirect address works.

- Declare the return paths on the need (`callbackPaths: [/auth/callback]`), and
  register `http://127.0.0.1:<port>/auth/callback` with the provider. A provider
  that accepts any loopback port needs nothing more; one that matches the
  redirect address exactly needs the root's `ports:` entry to declare a
  `default:`, since the origin is then the same on every launch.
- The return may be a `GET`, or a `POST` of `application/x-www-form-urlencoded`
  (`response_mode=form_post`; the web app needs a urlencoded body parser). The
  browser shows "Return to <productName> to finish signing in." and the host
  replays the request inside the window that left, so the session lands in the
  window, not the browser. A `POST` is replayed through a page on the host
  origin, so it reaches the app with the host origin as `Origin`: an app that
  allowlists the `Origin` of its callback must accept it, as a `form_post`
  callback already must accept the provider's.
- One return is accepted per external navigation, on exactly the declared path;
  anything else is `403`.
- A popup flow that relies on `window.opener` is not supported: the system
  browser has no opener.
- The host cannot tell a genuine return from a forged one. The app's own `state`
  or PKCE check is the protection.

#### A signed-in web app in a window

Wrap the web app you already have. The wrapper starts it with `App.Instance`,
hands it the port the host supplies, and shows it in a `Desktop.Window`; the web
app is unchanged and still runs on its own with `telo run`. This one wraps an
app in `./web` that signs in through an OIDC-style provider.

```yaml
kind: Telo.Application
metadata: { name: NotesDesktop, version: 1.0.0 }
imports:
  App: oci://ghcr.io/telorun/app@<version>
  Desktop: oci://ghcr.io/telorun/desktop@<version>
ports: { http: { env: PORT, protocol: http, default: 53817 } }
needs:
  desktopHost:
    kind: Telo.DesktopHost
    parameters:
      identifier: com.acme.notes
      productName: Notes
      icon: !module-path icon.png
      port: http
      callbackPaths: [/auth/callback]
targets:
  - !ref web
  - !ref mainWindow
---
kind: App.Instance
metadata: { name: web }
source: ./web
ports: { http: !cel "ports.http" }
---
kind: Desktop.Window
metadata: { name: mainWindow }
host: !ref desktopHost
title: Notes
size: { width: 960, height: 640 }
```

- **The window's navigation to the provider opens in the system browser.** When
  the provider sends the browser back to `/auth/callback`, a path named in
  `callbackPaths`, the host shows the return page there and replays the request
  in the window, which ends signed in. A provider answering with `form_post` is
  handled the same way.
- **The redirect address is `http://127.0.0.1:53817/auth/callback`.** A provider
  that matches the redirect address exactly needs a fixed port, which is why the
  root port declares `default: 53817`. An app that does not need that leaves the
  default out and lets the host remember a port.
- **The wrapper passes the port down, not the other way round.** The host
  supplies the root's `http` port, and `ports: { http: !cel "ports.http" }` gives
  the same number to the child, so the window's origin and the web app's
  listener are one address.
- **The wrapper checks clean on its own.** `Assert.Manifest` with `expect: {}`
  over the wrapper's `source` is enough to pin that; how the host returns a
  sign-in is the host's to test.

Spec: `kernel/specs/desktop-host.md` §5.

## Deployed with `telo deploy`

A [control plane](https://github.com/telorun/platform/blob/main/docs/self-hosting.md) is the host of what `telo deploy` deploys to
it, and supplies needs by kind, per app and stage:

- **Public addresses** — each `Telo.PublicUrl` need is `https://<label>.<base domain>`
  for the main one and `https://<label>--<need>.<base domain>` for every other, or a
  port of the machine where there is no base domain. `telo deploy domains add <app>
  <host>` and `telo deploy addresses set <app> <need> <host>` give a need a domain of
  your own.
- **Durable directories** — each `Telo.DurableDirectory` need is a volume that outlives
  every version. `telo deploy volumes list` shows them, `volumes set <app> <need>
  --size <n>Gi` sizes one, and `volumes move` hands one to a renamed need; until it is
  moved, a deployment whose need was renamed is refused rather than given an empty
  directory. More than one replica beside a `single-writer` directory is refused.
- **Offerings** — a host admin registers an application that serves the provisioner
  protocol as a named offering of one need type (`telo deploy offerings create postgres
  postgres-provisioner -s production --allow-project acme`; `offerings list`, `update`
  and `delete` manage them). A need nothing else supplies, and which the app's running
  configuration requires, is then claimed from the oldest fitting offering on the
  environment's own target, else the oldest elsewhere. An offering fits when it is of the
  need's type, open to the project, and covers its version range and features. `telo deploy needs set <app> <need> --offering <name>`
  chooses one for any other need, optional ones included. `telo deploy claims list
  [app]` shows what each need is supplied through, and `claims delete <app> <claim>`
  deletes a detached one at once; a version that stops declaring a need leaves its claim
  detached for 30 days. No data moves between offerings: an app that names another
  offering starts empty, and naming the old one again within the 30 days takes its data
  back. A version that renames a need whose claim holds data is refused until it keeps
  the old name or names an offering for the new one.
- **Generated keys and passwords** — derived from a secret seed each environment has of
  its own, the same across deployments.
- **Every other need** — saved with `telo deploy needs set <app> <need>
  <field[=value]>…`, where a bare field is asked for hidden; the set replaces the
  need's whole value, and the fields it drops are printed first. A variable never
  supplies a need: `TELO_*` names and the variables a need or a port is read from are
  refused as variables.

Saving a value deploys nothing by itself; `--redeploy`, or the question a terminal
asks, applies it. A deployment missing a required need's value is refused, naming it.

## Needs supplied by a parent

An application started by another with `App.Instance` is a root of its own, and
does not inherit its parent's host values. The parent supplies the child's own
needs by the child's need names, in the two forms an import takes — a `!ref` to
a need or fulfilment of its own, handed over whole, or a map of the need type's
fields:

```yaml
kind: App.Instance
metadata: { name: agent }
source: ../telo.yaml
needs:
  agentState:
    path: !cel "variables.scratch.joinPath('agent-state')"
```

A need supplied this way is answered by that value alone, before the child's
environment variables and before `TELO_HOST_STATE_DIR`, the address templates
or `TELO_HOST_SECRET_SEED` would answer it, and a `supply: root` type is accepted. `telo check` follows
the parent's `source:` and refuses, before anything runs, a name the child does
not declare (naming the needs it does), a field its type does not declare or a
literal the type refuses, a required field a map leaves out, a `!ref` to
anything but a need or fulfilment of the child's type, a need of the parent
stating less than the child's (its version range, its features, a durable
directory's access or size) or, for any other type, a parameter the child's
need states with another value, and a generated key or password its parameters
refuse. The child refuses at load what only the values
decide: a required field an expression left out (`ERR_NEED_PARTIALLY_SUPPLIED`)
and a durable directory it cannot use (`ERR_NEED_DIRECTORY_UNUSABLE`, naming the
parent's `App.Instance`). A sensitive
field is redacted in the child as its need type marks it. This is how a test
gives each application it starts storage of its own.

## See also

- [Declaring a need](./declaring-a-need.md)
- [Configuring an application](./configuration.md)
- [Diagnostics reference — needs](../reference/diagnostics.md#needs)
