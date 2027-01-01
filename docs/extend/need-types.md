---
sidebar_label: Need Types
slug: /extend/need-types
description: "Declare what a module can ask its host or importer for — the fields a fulfilment hands over, which are required and sensitive, the parameters a need may state, whether fulfilments are versioned or carry features, and whether a module asks for one at most — with a Telo.NeedType."
---

# Writing a need type

A **need type** describes something a module can ask for: the fields a
fulfilment of it hands over, which of them are required, and what a need may
state about it. Any library may declare and export one; Telo owns no list.

```yaml
kind: Telo.Library
metadata: { name: Postgres }
exports:
  kinds: [DatabaseAccess]
---
kind: Telo.NeedType
metadata:
  name: DatabaseAccess
  description: The address and credentials of one database.
fields:
  url: { type: string, x-telo-sensitive: true }
  schema: { type: string }
required: [url]
version: semver
features: [pgvector, postgis]
parameters:
  type: object
  properties:
    size: { type: string }
  additionalProperties: false
```

| Key | What it declares |
| --- | --- |
| `fields` | A JSON Schema property map: what every fulfilment hands over. |
| `required` | The fields every fulfilment must yield. A name that is not a field is `NEED_FIELD_UNDECLARED`. |
| `parameters` | The JSON Schema of the `parameters:` a need may state — literals, and `!module-path` at a `Telo.HostPath` parameter. A need of a type with none states none. |
| `version` | `semver` when fulfilments are versioned. Only then may a need state a `version:` range. |
| `features` | The closed list of feature names a fulfilment may carry. A need may ask for a subset. |
| `supply` | `root` when a need of the type is fulfilled only through a root need, forwarded whole. |
| `unique` | `true` when a module declares at most one need of the type. |

The document registers the kind `<Module>.<Name>` — `Postgres.DatabaseAccess`
here — exported through `exports.kinds` and gated like any other kind. A
need type has no `extends`.

## What the kind is

A resource of the kind is a **fulfilment**. Its role is `Telo.Provider`, so
every field is evaluated at startup and readable at startup, it takes part in
the init order, and no `targets:` entry accepts it. It is served by the kernel's
one need-type controller, so a need type ships no controller of its own, and its
published reading is exactly its fields — which is what `resources.<name>` is
typed from, closed to the fields the type declares. A need of the type is read as
`needs.<name>`, typed the same way.

A fulfilment the module writes itself holds its values under `fields:`. The
kind's schema is closed: `fields` takes exactly the type's fields, requires
its required ones, and is itself required when the type requires a field, so an
editor offers only the declared fields and marks the required ones. A key the
type does not declare is `NEED_FIELD_UNDECLARED` and a missing required field
`NEED_SLOT_MISMATCH`, each reported once.

```yaml
kind: Postgres.DatabaseAccess
metadata: { name: mainDatabase }
fields:
  url: postgres://localhost:5432/main
```

The kind carries the document's `metadata` as written: a `description` and
`categories` describe it like any kind's, and `metadata.deprecated` makes
declaring a fulfilment of it a `DEPRECATED_KIND` warning.

Every need is bound at load to one fulfilment: one the importer hands down whole,
one built from an import's field-by-field supply, or one the module writes
itself. See [Declaring a need](../guides/declaring-a-need.md).

## Versions and features

`version: semver` and `features:` let a need say more than which fields it wants:
`version: ">=15.0.0"` (a conjunction of explicit comparators — the `requires:`
grammar, with no `^`, `~`, `||` or bare version) and
`features: [pgvector]`. A need stating either on a type that does not declare it,
a range outside the grammar or a feature the type does not list is
`NEED_PARAMETERS_INVALID`.

A stated constraint is a claim about the real thing behind the fulfilment, so
something must check it: a kind that opens the fulfilment declares an observing
slot (`observes: [version, features]`), reports what it found, and the kernel
compares. A constraint no observing slot can reach is refused
(`NEED_CONSTRAINT_UNVERIFIED`). A pure provisioning request — a disk size, a
region — is a `parameters` field, which nothing has to observe. See
[A kind that consumes and verifies a need](./consuming-needs.md).

## Parameters

A need's `parameters:` are read when the application loads, before anything is
evaluated, so each is a literal. The one tag a parameter takes is `!module-path`,
where the type declares the parameter a `Telo.HostPath`: it names a file or
directory that ships with the module declaring the need.

```yaml
# the need type
parameters:
  type: object
  additionalProperties: false
  properties:
    logo: { x-telo-type: { name: Telo.HostPath, entry: file, mediaType: image/png } }
---
# a module asking for it, with logo.png beside its telo.yaml
needs:
  printer:
    kind: Printing.LabelPrinter
    parameters: { logo: !module-path logo.png }
```

It is a module file claim like one on a resource: `telo publish` and `telo
package` carry the file with no `files:` entry, a path naming nothing is
`MODULE_PATH_NOT_FOUND`, a path naming a directory where the parameter
declares `entry: file` (or the reverse) is `HOST_PATH_ENTRY_MISMATCH`, and a file
whose leading bytes are not the declared `mediaType` (a JPEG named `logo.png`) is
`HOST_PATH_CONTENT_MISMATCH`, naming the type found and the one declared, and a directory
missing an entry the parameter declares it holds (`contains: [index.html]`) is
`HOST_PATH_CHILD_MISSING`. A `!module-path` may sit at any depth of the parameters —
inside an object or a union branch (`splashScreen: { page: !module-path splash }`) —
wherever the type's schema holds a `Telo.HostPath` there. The kernel
resolves it at load, against the module declaring the need, so `ctx.resolveNeed`
hands the consuming kind the absolute path; `telo needs report` prints it
module-root-relative (`"./logo.png"`). Any other tag in `parameters:` — `!cel`,
`!interpolate`, `!include-text`, `!ref` — and a `!module-path` at a parameter that
is not a host path are `NEED_PARAMETERS_INVALID`. A plain relative string is a
relative host path, which is refused like everywhere else.

A need forwarded whole to another need of its type states every parameter that
need states (its type's defaults filled in) with an equal value, or it is
`NEED_FORWARD_INCOMPATIBLE`, at an import's `needs:` and at a child
application's alike: a value is made for the outermost need's parameters, so a
library asking for one thing must be handed exactly that. A library need that
states no parameters accepts any. `Telo.DurableDirectory` compares its own
parameters by order instead (below).

## One per module

`unique: true` says a module asks for at most one need of the type — the thing it
names is singular for the application, such as the one host it runs on. A second
need of the type in one module's `needs:` is `NEED_DUPLICATE`, naming both needs,
at `telo check`, and `ERR_NEED_DUPLICATE` at load. Two modules each declaring
one is not a duplicate.

## Sensitive fields

A field marked `x-telo-sensitive: true` holds a credential. Its value joins the
redaction set of the module context that owns the fulfilment and of every
module context bound to it, so it is printed as `[redacted]` wherever a log
line carries it, exactly as a `secrets:` value is. Redaction replaces the
value's text, so the mark must be `true` and the field must hold text — `type:
string`, or a value type written as its text such as `Telo.Url`
(`SENSITIVE_ANNOTATION_INVALID` otherwise — reported in an importer's check at
the import that reaches the library, and refused at load as
`ERR_SENSITIVE_ANNOTATION_INVALID`).

A field typed `Telo.Url` needs no mark to keep its credentials out of logs: the
type declares its `password` member sensitive, so a URL holding one has its
password and its whole text redacted the same way, the field is listed
sensitive by `telo needs report`, and `ctx.resolveNeed` marks it sensitive
whenever the value holds a password. Its `host` stays readable. Restrict the
scheme with the type's `scheme` argument:

```yaml
fields:
  url:
    x-telo-type: { name: Telo.Url, scheme: { enum: [postgres, postgresql] } }
```

A fulfilment writes such a field as the URL's text or as an object of its members
(`scheme`, `host`, `port`, `user`, `password`, `path`, `query`, `fragment`), which
the type escapes; a value it refuses is `URL_INVALID`, or `ERR_URL_INVALID` once an
expression produces it.

## Supplied only through the root

`supply: root` says a fulfilment of the type is only ever read from the
environment of the application being run, through one of its own needs, and
handed down whole at each import. Anything else is `NEED_ROOT_SUPPLY_REQUIRED`
at `telo check` and `ERR_NEED_ROOT_SUPPLY_REQUIRED` at load, the message naming
the case:

- a fulfilment of the type the module writes itself;
- a field-by-field supply of one at an import;
- a library's need of the type that reaches the root without being forwarded
  (it would otherwise be read from a derived `TELO_NEED_<LIBRARY>__…` name).

An application started with `App.Instance` is a root of its own: its address
needs are answered by what the parent supplies by name in the instance's
`needs:`, else read from its own environment; the parent's host values are not
passed to it.

## Kernel-declared address types

The kernel declares two need types an application states the addresses it is
reached at with. Both are `supply: root`, and a library declares them with no
parameters, having no `ports:` of its own.

| Type | Field | Parameters at the root |
| --- | --- | --- |
| `Telo.PublicUrl` | `url`, a `Telo.Url`: an `http` / `https` origin — a host and an optional port, no path, query, fragment or credentials | `port` (required), `primary`, `customDomains` |
| `Telo.PublicHostPattern` | `pattern`: `<scheme>://<hostname pattern>[:<port>]`, such as `https://*.tenants.example` or `https://*-tenants.example` | `port` (required) |

- **`port`** names a `tcp` key of the root's `ports:`.
- **`primary`** marks the application's main address; at most one per
  application. When the root declares exactly one `Telo.PublicUrl`, it is the
  primary without saying so.
- **`customDomains`** lets the host route further domains to the need's port,
  ones the application is never told about; at most one per port.
- **A pattern** has `*` only at the start of the first label: the whole label
  (`*.tenants.example`, one or more labels) or a prefix of it
  (`*-tenants.example`, characters inside that label). A tenant's address is
  `needs.<name>.pattern.replace('*', tenant)`.

A port that is missing, unknown or `udp`, a parameter on a library's address
need, two primaries and two `customDomains` needs on one port are
`NEED_PARAMETERS_INVALID`. How an address is supplied — environment, the host's
templates, collisions — is in [Providing needs](../guides/providing-needs.md); how a
server routes by them is `http-server`'s host-routing guide.

## Kernel-declared desktop host

`Telo.DesktopHost` (`supply: root`, `unique: true`) is the desktop shell an
application runs inside. Fields: `endpoint`, a `Telo.Url` of scheme `unix` or
`npipe` with no credentials, and `token`, sensitive. Parameters: `identifier`
(reverse-DNS) and `productName` are required; `icon` is a PNG file written
`!module-path`; `port` names a `tcp` key of `ports:`; `showInDock` defaults to
`true`; `callbackPaths` lists literal app-relative paths (`/auth/callback`)
with no query or fragment; `splashScreen` is `false`, a drawn screen (`image`,
`text`, `background`, `size`) or a page of the module (`page`, `size`) — its keys
and defaults are in `desktop`'s hosts guide. A library declares it with no parameters; a `udp` or
undeclared `port`, a malformed callback path or parameters on a library are
`NEED_PARAMETERS_INVALID`, as is a splash `page` beside `image`, `text` or
`background` (at that key), and a second one in a module is `NEED_DUPLICATE`.
Supply is in [Providing needs](../guides/providing-needs.md).

## Kernel-declared durable directories

`Telo.DurableDirectory` asks for persistent storage on disk. It is supplied
like any need type — whole, field by field, from its variable, or by a
fulfilment the module writes — and also from the host's state directory.

| Field | Parameters |
| --- | --- |
| `path`, a `Telo.HostPath`: a directory the application can write to | `size` (default `1Gi`; a whole number followed by `Mi`, `Gi` or `Ti`), `access` (`single-writer`, the default, or `shared`) |

Read the directory as `needs.<name>.path` and a file in it as
`needs.<name>.path.joinPath('app.db')`.

Forwarded whole to a library's need, it must give at least what that need asks
for, on top of the `version` / `features` rule:

- a `shared` directory supplying a `single-writer` need is
  `NEED_FORWARD_INCOMPATIBLE` — the library's assumption would not hold
  (`single-writer` into `shared` is allowed);
- a smaller `size` supplying a larger one is `NEED_FORWARD_INCOMPATIBLE`.

One directory — a need or a fulfilment — forwarded whole to two or more needs
is `NEED_DIRECTORY_FORWARDED_TWICE`, naming every target, since two libraries
would write over each other's files; a library that must share one with another
declares that in one library rather than by forwarding. Each is refused by
`telo check` and, as `ERR_<code>`, by the kernel at load. What `size` and
`access` promise, how a host supplies the directory and what the kernel checks
at load are in [Providing needs](../guides/providing-needs.md#durable-directories).

## Kernel-declared generated secrets

`Telo.GeneratedSecretKey` and `Telo.GeneratedPassword` ask for a secret the
host derives from its one seed (`TELO_HOST_SECRET_SEED`), so nobody has to
invent one in the exact format a library decodes. Neither is `supply: root` or
`unique`.

| Type | Field | Parameters (both required) |
| --- | --- | --- |
| `Telo.GeneratedSecretKey` | `key`, sensitive: the bytes in the encoding | `bytes` (16–1024), `encoding` (`base64url`, `base64url-padded`, `base64`, `hex`) |
| `Telo.GeneratedPassword` | `password`, sensitive | `length` (1–1024), `characterSets` (`{ characters, minimum }`, `minimum` default 0) |

A set's `characters` are printable ASCII; one character twice within or across
sets, or minimums summing past `length`, is `NEED_PARAMETERS_INVALID`. A value
supplied in place of the derivation — the need's variable, a `needs:` supply, a
fulfilment's `fields:` — is held to the need's parameters: a literal that fails
is `NEED_VALUE_INVALID`, any failing value `ERR_NEED_VALUE_INVALID` at load.
The value's identity, the order supplies are read in, and what a host does are
in [Providing needs](../guides/providing-needs.md#generated-keys-and-passwords).

## Naming a need type

A need type is named for what its fulfilment hands over. It is
`<Thing>Access` when that is the address and credentials of something outside
the application, `<Thing>` being the exact unit the credentials are scoped to —
`DatabaseAccess`, `ServerAccess`, `BucketAccess`, `ApiAccess`. It is the bare
noun when the fulfilment is the thing itself on the host. The name of the object
itself stays free for a kind that creates or owns it.

## See also

- [Declaring a need](../guides/declaring-a-need.md)
- [A kind that consumes and verifies a need](./consuming-needs.md)
- [Style guide](../guides/style-guide.md)
- [Diagnostics reference — needs](../reference/diagnostics.md#needs)
