# Value types

One JSON file per value type, read as one lexically ordered set. A **value type**
is what `x-telo-type` names in a schema node: what the value at this slot is,
beyond what JSON Schema's `type` vocabulary can say.

The files live **here**, beside the language halves rather than inside either,
because every runtime that hosts Telo needs the identical vocabulary — the Rust
half resolves `!include-bytes` into a `Telo.Bytes` slot in a kernel with no CEL
engine anywhere near it. A registry written as one language's code would be a
second registry, hand-copied, drifting silently. JSON because it is the only
format all three runtimes embed with no generation step: Rust has `include_str!`,
Go has `//go:embed`, TypeScript has neither and only `resolveJsonModule`.

`scripts/copy-value-type-entries.mjs` (the SDK's `prepare`) copies them into
`sdk/nodejs/src/value-types/entries/` and emits the barrel from the same
directory listing, so a file that exists always loads — a hand-maintained list is
the one place this mechanism could fail silently.

## An entry

An entry declares **how the value is represented** and nothing about any runtime.

| key              | meaning                                                                       |
| ---------------- | ----------------------------------------------------------------------------- |
| `name`           | `Telo.`-qualified. The closed vocabulary an author writes at the name slot.    |
| `representation` | `json` — an ordinary value; or `instance` — not JSON at all.                   |
| `base`           | `json` only: the JSON Schema type the name refines. The schema still validates. |
| `celType`        | `json` only, optional: the CEL type a value carries when JSON Schema cannot name it. |
| `binding`        | `instance` only: a stable symbolic key each runtime maps to its own identity.  |
| `encoding`       | Non-live `instance` only, required: the symbolic name of the one plain JSON form. |
| `plainSchema`    | Non-live `instance` only, required beside `encoding`: the JSON Schema of the text its encoding writes, the type's [plain JSON form](#plain-json-form). |
| `fromHost`       | `json` over `string` only: the anchor a host-supplied relative path resolves against. Makes the type a host path. |
| `live`           | An instance whose consumption has effects, so it is exempt from validation.    |
| `members`        | Non-live `instance`: the members a value holds, each a JSON Schema. They are the CEL fields of its type, its object authoring form beside its text, and — through `x-telo-sensitive: true` — what of it is redacted. Its encoding must build a value from them. On a `json` entry over `object`: the entry is a structural shape (below), and no member may declare `x-telo-sensitive`. |
| `acceptsText`    | Non-live `instance` with an `encoding` only: `{ code }`. A CEL `string` stands at a slot of the type and is read through the encoding when the resource holding it is created, or — at a contract — when the call is dispatched. Every refusal of the type is `code` statically, at every site a literal is written (a resource field, a call's `inputs:`, a schema-derived slot, a need supply, an import's `variables:` / `secrets:`, a `default:`), and `ERR_<code>` at runtime: raised as itself at creation and at an import, carried as an entry inside `ERR_INPUT_INVALID` / `ERR_OUTPUT_INVALID` at a contract boundary and inside `ERR_MANIFEST_VALIDATION_FAILED` at load. |
| `integerForm`    | Non-live `instance` with an `encoding` only: `{ unit }`. A JSON integer written where text is decoded is read as the text `<integer><unit>` through the encoding (`Telo.Duration`: `250` is `250ms`). The encoding must read `0<unit>`, or the entry is a startup error. |
| `bind`           | Structural shape only: `{ address, port }`, the members that are a local bind endpoint's interface and port. Its presence makes a value of the type a bind endpoint, which the port checks find by this key. |
| `functions`      | `instance` only: the CEL functions a value of the type answers when called (`url.resolve(href)`), a non-empty list of `{ name, params, returns, description }` — `params` and `returns` a callable's (`params` each `{ name, schema, description? }`, `returns` `{ schema, nullable?, description? }`). Each is implemented by the runtime's binding row under its name; one with no implementation there is a startup error. No name may be a member's. |
| `parameters`     | Named type parameters. Each is optional and defaults to *any*. A parameter's own keys: `name`, `description`, `element` (its argument is what iterating a value yields), `member` (its argument is a schema the member of that name must satisfy), `hostEntry` (its argument is a token, `file` or `directory`, saying what a host path names — only on a `fromHost` type, at most one), `hostMediaType` with `signatures` (its argument is a media type, a key of `signatures`, saying what the file a host path names starts with — only on a `fromHost` type, at most one), `hostContains` (its argument is a list of relative paths a directory a host path names must hold — only on a `fromHost` type, at most one), `bound` (`minimum`, `maximum`, `exclusiveMinimum` or `exclusiveMaximum`: its argument is a value of the type, below), `token` (`{ pattern, suffixSeparator? }`: its argument is a token or a non-empty list of tokens, each fully matching the RE2 `pattern`, read as a set — a source fits a slot when the slot's set holds each of its tokens; under a `suffixSeparator`, a source token also stands for what follows that separator in it, a slot's token only for itself), `memberType` and `memberArgument` (structural shapes only, below). `token`, `memberType` and `memberArgument` each take no other role. |
| `description`    | What `telo builtins` and the generated docs section print.                     |

`binding` is deliberately **not** a constructor name — that is a fact about one
language. Each runtime carries a binding table (`sdk/nodejs/src/value-type.ts`,
`sdk/rust/core/src/value_type.rs`) mapping the key to its own identity. A `binding`
with no row in the host's table is a **hard startup error**, never a skipped
assertion: a type that cannot be asserted would silently exempt every slot that
declares it.

A `json` entry without `celType` is a **nominal brand**: its CEL type is its own
name, degrading to `base`'s CEL type where a slot declares no brand
(`Telo.TcpPort`). With `celType` it is no brand — its values carry that CEL type
itself. `uint` over `integer` is the only type carried BEYOND a base
(`Telo.Uint64`): its JSON form is an ordinary integer, and a declared output
normalizes to a CEL `uint` the way an `integer` output normalizes to an int64. A
plain number is exact only up to 2^53 − 1, so a wider one is refused at a
`Telo.Uint64` slot (the literal `18446744073709551615` already reads as 2^64);
write it as a CEL uint, `!cel "18446744073709551615u"`.

A port brand takes the token parameter `protocol`, the application protocol the
port speaks (`x-telo-type: { name: Telo.TcpPort, protocol: mqtt }`); an
Application's `ports.<name>` carries its entry's `protocol`, so a port declared
`http` read where a slot declares `mqtt` is `CEL_TYPE_ARGUMENT_MISMATCH`. A token
outside the parameter's pattern is `X_TELO_TYPE_ARGUMENT_INVALID`. A slot may take
several protocols as a list (`protocol: [http, https]`); a port fits when its
protocol is one of them. A domain-prefixed protocol may end in `+` and the IANA name of
the protocol it runs over — the parameter's `suffixSeparator` — and such a port fits a
slot naming either: `acme.example/sync+http` fits a slot of `http`, and a slot of
`acme.example/sync+http` takes no port declared `http` or `acme.example/sync`.

In CEL a brand converts to its base with the base's own conversion —
`int(ports.http)`, `string(variables.dataDir)` — and flows into a slot that
declares no brand, but a plain value does not flow INTO a brand that declares
`fromHost` (below): a plain string is not a host path.

## Host paths

`fromHost` names where a relative path SUPPLIED BY THE HOST is anchored — the
closed set is `working-directory` (`HOST_ANCHORS`), each runtime mapping the name
to its own implementation, and one it cannot map is a startup error. Its presence
makes the type a host path, and a host path is absolute wherever it is held: the
`x-telo-type` keyword refuses a relative one, statically as `HOST_PATH_RELATIVE`
and at creation (a computed one) as `ERR_HOST_PATH_RELATIVE`. The one place a
relative value is read is an Application `variables:` / `secrets:` entry's env
value, or the `default:` standing in for it, which the kernel resolves against the
anchor at load. Absoluteness is judged host-neutrally (`isAbsoluteHostPath`:
POSIX, drive letter, UNC), so the static check and the runtime assertion agree
whichever machine runs them. A file that ships with the module is not a host path
at all until `!module-path` — or `!native-path`, for what a `native:` entry ships —
resolves it to one. A host path is extended with
`.joinPath('sub/dir')`, which keeps it a host path and joins with the separator of
the machine running it; `+` would make it a plain string, which is refused where
a host path is required.

### What a host path names

A host-path slot may say what its path names when something is there:
`x-telo-type: { name: Telo.HostPath, entry: directory }` (or `entry: file`).
The parameter is found by its `hostEntry` flag, never by its name, and its
argument is a token from a closed vocabulary — `directory` names a directory,
`file` anything that is not one, links followed — which each runtime maps to its
own filesystem query (one it cannot map is a startup error, as for an anchor).
Omitted means either, in both directions, and two arguments compare by equality.
Existence is not part of the type: an absent path is never refused by it, since
what uses the path may create it.

It is checked wherever the kind of entry is known:

- a `!module-path` the module ships, whose entry the loader records, or a
  `!native-path` naming a whole `native:` entry, at a slot naming the other kind —
  `HOST_PATH_ENTRY_MISMATCH`;
- a plain chain from a variable declaring the other `entry`, at a resource field
  (`HOST_PATH_ENTRY_MISMATCH`), at an import's `variables:` against the library's
  input (`HOST_PATH_ENTRY_MISMATCH`), and at a call's `inputs:`
  (`CEL_TYPE_ARGUMENT_MISMATCH`);
- an existing path of the other kind, when the resource holding it is created
  (`ERR_HOST_PATH_ENTRY_MISMATCH`), and when an Application variable or secret
  declaring `entry` is read at load (inside `ERR_MANIFEST_VALIDATION_FAILED`,
  naming the variable and its environment variable) — and a path the filesystem
  will not answer for the same way (`ERR_HOST_PATH_UNREADABLE`);
- a token outside the vocabulary is `X_TELO_TYPE_ARGUMENT_INVALID`.

### What a host path's file holds

A host-path slot may also say what media type its file holds:
`x-telo-type: { name: Telo.HostPath, entry: file, mediaType: image/png }`. The
parameter is found by its `hostMediaType` flag, never by its name, and its
argument is one of the keys of the parameter's own `signatures` — today
`image/png`, `image/jpeg`, `image/gif`, `image/webp` and `application/pdf`.
Each key lists alternative signatures, each a pattern of lower-case hex byte
pairs read from the file's first byte, `??` standing for any byte
(`52494646????????57454250` is a WebP's `RIFF`, its size, then `WEBP`); a file
holds the type when its leading bytes match one of them. Only the leading bytes
are read — as many as the longest signature — and nothing else about the file
(its size, its dimensions) is judged. A directory holds no media type. Omitted
means any, in both directions, two arguments compare by equality, and an absent
path is never refused.

It is checked where the entry is (above), with `HOST_PATH_CONTENT_MISMATCH`:

- a `!module-path` the module ships, whose leading bytes the loader reads through
  its manifest source (`ManifestSource.readHead`; a source that cannot read leaves
  the file to the runtime), at a slot declaring another type — the message names
  the type found, or says the head carries none known;
- a plain chain from a variable declaring another `mediaType`, at a resource
  field and at an import's `variables:`, and at a call's `inputs:`
  (`CEL_TYPE_ARGUMENT_MISMATCH`);
- an existing path that is a directory, or a file whose head does not carry the
  type, when the resource holding it is created
  (`ERR_HOST_PATH_CONTENT_MISMATCH`, after `ERR_HOST_PATH_ENTRY_MISMATCH`), and
  when an Application variable or secret declaring `mediaType` is read at load;
- a media type with no signature is `X_TELO_TYPE_ARGUMENT_INVALID`.

### What a host path's directory holds

A directory slot may say which entries it holds:
`x-telo-type: { name: Telo.HostPath, entry: directory, contains: [index.html, assets/app.js] }`.
The parameter is found by its `hostContains` flag, never by its name, and its
argument is a non-empty list of distinct relative paths, each `/`-separated with no
empty, `.` or `..` segment and no `\` or `:`, which each runtime joins onto the
path with its own separator. An entry is held when anything is there. Something
at the path that is not a directory holds none of them. Omitted means nothing is
required, an absent path is never refused, and the argument never makes two host
paths incompatible — what a directory holds is judged where it is read, never
from what a source declares.

It is checked with `HOST_PATH_CHILD_MISSING`:

- a `!module-path` the module ships naming a directory: the loader asks the
  module's source, beside what the claim names, about every entry any host-path
  slot of the graph (or a built-in) lists, and records what it found on the tag,
  so a slot listing an entry the directory lacks — or a file where the directory
  is wanted — is refused at a resource field, at a need parameter (any depth) and
  where an import hands one to a library input or a need field declaring
  `contains`;
- an existing path that is a file, or a directory lacking an entry, when the
  resource holding it is created (`ERR_HOST_PATH_CHILD_MISSING`, after the entry
  and content refusals), when an Application variable or secret declaring
  `contains` is read at load, and a need parameter when the application loads;
- an argument that is not such a list, or one beside `entry: file` or a
  `mediaType` (a file holds no entries, a directory no media type), is
  `X_TELO_TYPE_ARGUMENT_INVALID`.

## Types with members

An instance declaring `members` (`Telo.Url`) carries its own CEL type: its value is
a host object holding its members, under its own type key, and the members are the
type's FIELDS — read by `.`, `.?` and `has()`, an undeclared one `CEL_UNKNOWN_FIELD`.
`string(value)` is its plain encoding's text. The CEL face is registered from the
entry alone, on every environment, so no runtime names the type in code.

A URL's text is its identity, kept exactly as read: `string(url)` of
`HTTP://Acme.example:80/a/./b?x=1&x=2#top` is that text, while its members are what
the WHATWG URL Standard derives from it — `scheme` `http`, `host` `acme.example`, no
`port` (the scheme's default), `path` `/a/b`, `query` `{ x: ["1", "2"] }` (each key to
the list of its values, in the order read) and `fragment` `top`. A key spelling an array
index (`0`, `7`) comes first, ascending, then the rest in the order read — the order an
object enumerates its keys in, which the members are in Node — and every runtime follows it,
in reading a query and in writing one. They are parsed once,
when the value is built. As the Standard tells a null component from an empty one, `query`
and `fragment` are present exactly when the text has a `?` / `#`: `https://a.example/?#`
holds `query` `{}` and `fragment` `""`, `https://a.example/` neither.

## Functions

An instance declaring `functions` answers each as a method: `Telo.Url` declares
`resolve(string)`, so `steps.page.result.baseUrl.resolve(href)` resolves a link as a
browser resolves one against its page (WHATWG "parse with base"). A function's
parameters and result are typed from its declared schemas — a `nullable` result is the
declared type joined with `null`, so a member read off it — off the call itself, or off a
name it is bound to (`cel.bind`, a step's result) unguarded — is `CEL_NULLABLE_ACCESS`;
`url.resolve(href).?host` reads it as a presence read. Each runtime implements a function
in its binding row (`functions` in Node's `VALUE_TYPE_BINDINGS`, `functions` on the Rust
`Binding`), and both CEL hosts and the analyzer register every declared function from
the entries alone, naming no type. `resolve` answers null where the reference names no
URL.

It is written two ways, both read through its encoding: as its TEXT, or as an
OBJECT of its members, each a literal or an expression, escaped by the encoding.
`acceptsText` also admits a CEL `string` wherever the type is wanted, built into the
value when its resource is created or, for a call's argument or result, when the call is
dispatched. A parameter
binding a member (`scheme` binds `scheme`) takes a schema as its argument —
`x-telo-type: { name: Telo.Url, scheme: { enum: [postgres, postgresql] } }` — and a
value whose member it refuses is refused like one that does not read, the refusal
listing the `enum`; the member's CEL type stays what `members` declares.

A member marked `x-telo-sensitive: true` (a URL's `password`) makes a value holding
it secret: every log record, trace payload and span attribute writes such a value as
`[redacted]` wherever it was built (the SDK's `holdsSensitiveMember`, read from this
entry), and where the kernel decodes or builds one at load — a resource's
configuration, an environment value, a fulfilment, an import's supply — its whole text
and that member also join the redaction set, so text derived from it is redacted too.
A value built at dispatch joins no set. A need-type field of the type is sensitive in
`telo needs report` and marked sensitive by `Need.Resolve` when its value holds one.

A value of such a type crosses the typed frame tagged with its type's name, its
payload its plain encoding's text (`{"$telo":"Telo.Url","value":"<url-text>"}`), so a
journaled or delivered one comes back the same type. The frame's tag set is the
domain's own plus one per such entry, derived rather than listed.

## Structural shapes

A `json` entry over `object` that declares `members` is a STRUCTURAL SHAPE
(`Telo.ListenAddress`): its value is an ordinary object, it has no CEL type name of
its own and no brand, and nothing about it exists at runtime. A slot naming one
stands for the object its members compose — the SDK's `structuralShapeSchema`, with
a Rust twin, which every reader of a schema reads (the analyzer's CEL types, the
validators, an editor's form):

- each member becomes a property, conjoined with the slot's own property of the same
  name, so a kind narrows a member (`tls: { properties: { cert: … } }`) — merged where
  the two agree, both under `allOf` where they clash, a slot's `description` winning;
- the slot's other properties are kept, and every other keyword of the slot
  (`required`, `additionalProperties`) applies to the whole object.

Two parameter roles reach into a member's own value type, each found by its flag:

- `memberType: { member, types, default }` — the argument is a token, a key of
  `types`, picking the value type the member carries (`transport: udp` makes `port` a
  `Telo.UdpPort`); omitted, `default`.
- `memberArgument: { member, parameter, when: { present | absent: <member> } }` — the
  argument is handed to the member's value type as its `parameter`, only where the
  named sibling member is present (or absent) on the value; it takes that
  parameter's form. With no written object to judge (an expression), it is left out.

So `x-telo-type: { name: Telo.ListenAddress, protocol: http, tlsProtocol: https }`
holds `port` to `http` when `tls` is absent and to `https` when it is present; a
port declared otherwise is `CEL_TYPE_ARGUMENT_MISMATCH` at the port, at `telo check`
and at load. `bind` marks the type a local bind endpoint — a bind, never a connect
target — whose written address the port checks hold to the port's exposure
(`PORT_LOOPBACK_BIND`, `PORT_LOCAL_BIND_EXPOSED`).

## Plain encodings

`encoding` names the canonical JSON form of an instance, as a symbol each runtime
maps to its own codec (`PLAIN_ENCODINGS` in `sdk/nodejs/src/plain-encoding.ts`).
Every non-live instance declares exactly one; a `live` one declares none, because
it is never serialized. An encoding with no codec in the host is a hard startup
error.

| encoding       | written as                          | read                              |
| -------------- | ----------------------------------- | --------------------------------- |
| `base64url`    | base64url without padding           | the same form                     |
| `rfc3339`      | RFC 3339 in UTC with a trailing `Z`, fraction trimmed | RFC 3339 with any offset and one to nine fractional digits |
| `cel-duration` | seconds with an `s` suffix (`5400s`) | any CEL duration string (`1h30m`, `30d`; units `ns` to `w`) within ±315576000000s; through `Telo.Duration`'s integer form, an integer number of milliseconds |
| `url-text`     | the text the value was read from, exactly; a value built from members as the WHATWG URL Standard serializes them, each member first escaped by its component (every byte that is not RFC 3986 unreserved percent-encoded with upper-case hex, a path keeping its `/`; an IPv6 host in brackets; the query in the order written, each value of a key's list its own entry) | any absolute URL the WHATWG URL Standard reads — a fragment and repeated query keys included — that holds no tab or line break and neither begins nor ends with a space or control character, which the parser would strip |

`url-text` is pinned for every runtime by `encodings/url-text.json` beside the
entries — texts read to their members (each written back as itself) or refused with
their reason, objects of members built to their text or refused, references resolved
against a base or to none — which the Node and Rust codecs both run. A subdirectory,
so the entry copy, which reads this directory's own `*.json`, never takes it for an
entry.

## Plain JSON form

The plain JSON form of a schema is the schema of the JSON a value it declares is
written in: what a document for a reader outside the kernel (an OpenAPI document, a
browser renderer's bindings) shows. It has one definition, at every depth of the
schema:

- a non-live `instance` node is its entry's `plainSchema`, the node's other keywords
  kept, `x-telo-type` and its arguments dropped;
- a `json` node is its `base` type (a written `type` kept), with `format: uint64` where
  its values are CEL uints (`Telo.Uint64`);
- a `live` node is left as written, as is a node naming no value type.

Lowering is idempotent. CEL reaches it as `plainSchema(map): map`, in the catalog
library `plainSchema` v1; the SDKs as `plainSchemaOf` (Node) and `plain_schema_of`
(`telorun-sdk-core`). Each entry's `plainSchema`:

| type             | `plainSchema` |
| ---------------- | ------------- |
| `Telo.Bytes`     | `{ type: string, contentEncoding: base64url, pattern: "^(?:[A-Za-z0-9_-]{4})*(?:[A-Za-z0-9_-]{2,3})?$" }` — the pattern is unpadded base64url, a length of 1 mod 4 refused |
| `Telo.Timestamp` | `{ type: string, format: date-time }` |
| `Telo.Duration`  | `{ type: string, pattern: … }` — the `cel-duration` grammar |
| `Telo.Url`       | `{ type: string, format: uri }` |

Every pattern is valid in both RE2 and ECMA-262. `plain-schemas/vectors.json` pins the
form for both runtimes: lowering rows (each `expect` re-lowered to itself) and, per
entry, texts with whether the encoding reads each and whether the `plainSchema`
accepts it — a text the encoding reads and the schema refuses fails both runners. A
subdirectory, like `encodings/`, so the entry copy never reads it.

CEL's `string(duration)` — and so a duration in an `!interpolate` hole — renders
through `cel-duration`, and `string(timestamp)` through `rfc3339`, so each reads the
same interpolated as serialized.

`cel-duration` is not the grammar of the string duration fields many kinds still
declare, which a controller reads with the SDK's deprecated `parseDurationMs`: that
one reads a single number and unit (`30d`), where CEL's grammar also reads compounds
(`1h30m`, `1d12h`) and fractions per term, and has the units `ns`, `us`, `µs`, `ms`,
`s`, `m`, `h`, `d` and `w`. Moving such a field to `Telo.Duration` changes which
literals it accepts, so it is a breaking change for the kind.

A value is decoded from its encoding only where it arrives from outside, and at
exactly the sites `kernel/specs/invocation-contract.md` §4.6 lists: a literal at a
resource's own config slot, an Application `variables:` / `secrets:` env var or
its `default:`, and a literal at any slot typed from elsewhere — a call's
argument map (a step's `inputs:`, a reference slot's `inputs:` pointer, a
template's top-level `inputs:`, a boot target's inline step), an
`x-telo-schema-from` slot, an `x-telo-value-schema-from` row. One reader
enumerates those sites for `telo check` and for the kernel alike
(`analyzer/nodejs/src/derived-slots.ts`), so the two never disagree about which
value is read against which schema. Everywhere else the slot holds the instance
in both directions: a computed value must already be one, an embed's text is
never decoded, and anything else written there is refused. A transport decodes the
same way when a request arrives, against the schema its route declares.

Where a value is WRITTEN for a reader outside Telo — a transport body, a log
line, a debug-wire payload, a CLI document — it is written in this plain form
keyed on the value, never type-tagged (`writePlainJson` / `toPlainJson` in
`sdk/nodejs/src/plain-json.ts`; `kernel/specs/invocation-contract.md` §4.7). A
reader that is a Telo runtime — the durable journal, a remote step, the function
C ABI — gets the typed frame instead, whose tagged payloads are these same
encodings (`kernel/specs/durable-execution.md` §6). In Rust the instance types are
`Timestamp`, `Duration`, `Bytes` and `Uint64` in `telorun-sdk`, whose serde impls
write the plain form and read either.

## Bounds

A parameter declaring `bound` takes a value of the type itself as its argument,
written as the type's plain encoding (or its integer form), and every value at the
slot must be at least it (`minimum`), at most it (`maximum`), above it
(`exclusiveMinimum`) or below it (`exclusiveMaximum`) —
`x-telo-type: { name: Telo.Duration, minimum: 0s }`. The names are JSON Schema's for
the same bounds on a number. Only a non-live instance with an encoding declares
one, each kind of bound at most once, and its binding must be ORDERED — each
runtime's table carries the ordering (`compare` in Node, `ordered` in Rust), and a
bound over a binding with none is a startup error, since nothing could hold a value
to it.

The bound is held by the `x-telo-type` keyword wherever the slot is asserted: a
literal statically (`SCHEMA_VIOLATION` at a resource's field, `CONTRACT_INPUTS_MISMATCH`
at a call's `inputs:`), a resource's configuration when it is created, a computed
result after compile-time evaluation, and a contract at dispatch — the refusal
naming the bound and the value (`must be a Telo.Duration at least 0s, not -1s`).
An argument that does not read as a value of the type is
`X_TELO_TYPE_ARGUMENT_INVALID`, and holds nothing. Bounds constrain values, not
types: two slots of one type with different bounds are compatible, as two numbers
with different `minimum`s are. The Rust kernel asserts no value type, so it holds
no bound either.

## Integer forms

An entry declaring `integerForm: { unit }` admits a second plain form: a JSON
integer, read as the text `<integer><unit>` through the type's own encoding — so
the encoding's grammar and range decide what it holds, and a negative integer is
a negative value exactly as its text is. `Telo.Duration` declares `unit: ms`, which
is what keeps a duration slot reading a field that used to take integer
milliseconds (`initialDelay: 250`) unchanged. It is read at exactly the sites text
is decoded (above), by the same walk, in both runtimes: `decodePlainInteger` in
Node, `Duration`'s serde form in Rust (`integer_unit_of_binding`). Only an integer
every runtime reads exactly counts — magnitude at most 2^53 − 1, a number with a
zero fraction counting as the integer it equals — and any other number is left
for the slot's assertion to refuse, its message naming both forms. Two things are
deliberately NOT read through it: a digit-only STRING (`"250"`, an environment
variable's text) is text, read only by the encoding; and an expression yielding a
CEL `int` is not a duration — a computed value must already be one, and
`duration('250ms')` is how CEL makes one, so the static type check is unchanged.

A `default:` at an instance slot is filled as plain JSON by a validator that
decodes nothing, so a kind leaves a duration's default out of its schema and
states it in the field's description, filling it where it reads the field.

Adding a value type is one file here plus one row per runtime that can represent
it, and a codec row when it names a new encoding. A **representation** cannot be
module-defined — it needs code plus a binding row — while a **shape** can, as an
ordinary `Telo.JsonSchema` resource named by `!ref`.
