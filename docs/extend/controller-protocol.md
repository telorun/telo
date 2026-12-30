---
sidebar_label: Controller Protocol
slug: /extend/controller-protocol
description: "What crosses between a Telo kernel and a controller: the closed set of operations, the two carriers that deliver them, and what a controller may and may not count on when the kernel running it is written in another language."
---

# The controller protocol

A controller you publish today will be loaded by kernels you have never seen, in
languages you did not write it for. What holds that together is a single contract
— the **controller protocol** — that says exactly which operations cross between
a kernel and a controller, in which direction, and what each carries.

The normative document is
[`kernel/specs/controller-protocol.md`](../../kernel/specs/controller-protocol.md); the
operations themselves are data, one JSON file per message under
`sdk/controller-protocol/messages/`. This page is the orientation: what the
protocol is for, what it deliberately leaves out, and the handful of rules that
decide whether your controller can be hosted at all.

## Two carriers, one set of messages

A controller reaches its kernel over one of two carriers:

- **In process, through the C ABI** — a native controller `dlopen`ed by the
  kernel that runs it.
- **Out of process, as framed messages** — length-prefixed binary frames over a
  dedicated channel, which is how a kernel in one language runs controllers
  written in another.

The important part is what the two have in common: **no operation exists on one
carrier only**. The ABI's next generation carries the protocol's messages rather
than being a contract of its own, so a controller's behaviour does not change
with how it happens to be loaded. Both carriers report the same generation number
in their handshake, and a mismatch is refused rather than negotiated down.

A peer that breaks the contract mid-session — a frame or message the protocol
does not permit — is not skipped: that carrier instance is finished, and every
call into it fails with `ERR_CONTROLLER_PROTOCOL_VIOLATION`. That is a different
fact from a host that exited (`ERR_CONTROLLER_HOST_EXITED`, which is also what the
kernel sees when an out-of-process host refuses a frame and closes its
connection) and from a peer that was never compatible
(`ERR_CONTROLLER_HOST_INCOMPATIBLE`).

## Writing a controller that can be hosted

The message set is **closed at a generation**. If your controller needs an
operation the protocol does not name, it cannot be hosted out of process, and the
kernel refuses the pairing with `ERR_CONTROLLER_HOST_INCOMPATIBLE` rather than
half-loading it.

In practice that rules out exactly one thing, and it is worth knowing why: **the
kernel's own module registry is outside the protocol**. Loading a module,
registering a kind or a definition, wiring an import, spawning a child evaluation
context, reading a manifest graph — none of those name a message. They are things
a kernel does natively over its own state, and no kernel ever runs inside a
controller host, so a controller that reaches for one has asked its host to be a
kernel.

Everything a controller normally does is in the set: building and tearing down an
instance, returning effect chains, holding the kernel open, reporting observed
state, dispatching to another resource, opening zones and spans, resolving
references and schemas, expanding a manifest's expressions, streaming bytes,
logging, recording metrics, running a child manifest, serving a socket the host owns, and reaching its
own module's files.

## The rules that most often surprise people

**Dispatch always goes back through the kernel.** If you hold a live instance you
resolved from a `!ref`, do not call its entry point directly. The invocation
contract, execution zones, tracing, observed state and durable journaling all hang
off the kernel's dispatch chokepoint, and a direct call is silently outside all
five. Across a process boundary you could not do it anyway — what you hold is a
proxy exposing only the entry points of the target kind's role.

**A slot that only dispatches never hands you the instance**, in process either.
What you hold there is a proxy: the target's identity and its role's entry points,
resolved to the live instance at each dispatch. In process, any other member is
still answered by the live instance, and its first read writes a `debug` record,
`telo.ref.use_undeclared`; across a process it is not there at all. Declare
`dependency` in the slot's `use` for a target you also read.

**You never evaluate a Telo expression.** A compiled CEL value is code, and code
belongs to the side that compiled it. In a manifest crossing the boundary, every
unevaluated expression appears as a placeholder object, and you ask the kernel to
expand the one you need, supplying whatever extra bindings your handler scope
adds. That is also what stops a controller reading an unevaluated expression as a
literal string.

**Your standard streams are not the process's.** A controller's `stdin`, `stdout`
and `stderr` are three well-known flow-controlled channels belonging to your
resource and your session. The host process's own output — a panic message, a
runtime's warning — is forwarded separately and unchanged. Writing diagnostics to
standard error is still forbidden; that is what the logger is for. Writing to
standard output as *data*, the way a console module does, is a different and
perfectly legitimate thing.

**Cancellation is pushed, not polled.** You poll your token as often as you like:
it is a local mirror, seeded when the call arrived and updated by a notification.
A cancellation and a durable suspension are **signals**, not errors — anything
that catches must rethrow them, including your own `try`.

**A sink is written to directly.** A `Telo.Sink` never receives a dispatch, and a
sink write must not fail back into the runtime: a failure is counted out of band.
Synchronous flush is a capability you declare, not a guarantee the runtime makes
— say `false` and a kernel will not block on you.

## Effects across the boundary

`init()` and `run()` return what undoes them, and that survives the boundary
intact — but with a twist worth understanding. A chain is **yours**: the kernel
receives an ordered list of step reasons and a handle, and drives the chain one
step at a time, threading each result into the next. Each inverse reaches the
kernel **the moment your body produces it**, not when the step finishes. That is
what makes the generator form honest: a body that fails halfway has already
registered exactly the allocations it completed, and the frame unwinds precisely
those.

Everything else about effects — frames, LIFO recovery, disposal, what a failed
`init()` does — is
[`kernel/specs/revertible-effects.md`](../../kernel/specs/revertible-effects.md) and is
unchanged by which carrier you are on.

## Reentrancy, and the one deadlock to know about

Some requests are **synchronous**: you send one and block until it answers.
Some are **reentrant**: while one is outstanding, the other end may send you a
request, and you **must** serve it.

The two meet in one place. You ask the kernel to expand an expression and block.
The expression reaches a module function whose controller is you. The kernel sends
you that call on the same connection — and if your reader is blocked waiting for
your own response, nothing ever moves again. A conforming implementation never
blocks its reader on dispatch. If you are writing a carrier rather than a
controller, this is the rule to get right first; nothing in a manifest will tell
you that you got it wrong.

## Needs: opening a fulfilment, reporting what you found

A kind that consumes a need whole declares a reference slot whose kind is a need
type, and its controller never holds the fulfilment as an instance. It **asks**:
`Need.Resolve` names the slot by a JSON Pointer into its own manifest and gets the
fulfilment back as a value — its fields, which of them are sensitive, and the
constraints and parameters of the outermost need it came through. Only a slot of
your own kind answers; any other pointer is `ERR_REF_UNRESOLVED`.

If the slot `observes` the need's `version` or `features`, you report what you
found on the real thing with `Need.Verify` — the version as semver text, the
features present — and **the kernel compares**. Never compare a range in your
controller: a mismatch comes back as `ERR_NEED_UNMET`, already worded and carrying
the need, its type, where its value came from and the required against the actual
in `data`. The report is due by the end of your startup (when `init()` returns for
a provider, `run()` for a service, the first `run()` or `invoke()` otherwise),
whether or not the need states a constraint; missing it, or reporting a version
that is not semver, is `ERR_NEED_OBSERVATION_INVALID`. In Node the two messages
are `ctx.resolveNeed(pointer)` and `ctx.verifyNeed(pointer, observation)` — see
[a kind that consumes and verifies a need](./consuming-needs.md).

## A refusal outside a dispatch: asking for its display message

The kernel attaches the display message a kind declares for a code
(`throws.codes.<CODE>.displayMessage`) to an error leaving a dispatch of that
kind. A refusal you render yourself before any dispatch — a server answering a
request too large to read — leaves none, so you ask: `Throws.DisplayMessage`
names the code and the refusal's `data`, and answers with the record your kind
declares (or the built-in one for an ambient code), or nothing. The kernel holds
`data` to the code's declared `data` schema first; a mismatch is
`ERR_OUTPUT_INVALID`. In Node it is `ctx.declaredDisplayMessage(code, data)`.

## Showing a text in the request's language

The application lists its translations once, and every module is translated
through that set. `Translations.Lookup` negotiates a language from a preference
list — RFC 4647 lookup per entry against the served languages, a malformed or
unserved entry skipped, the application's `lang:` when none is left — and shows
each text record you send in it: the translation as a record whose `lang` is the
language reached, or your own record when nothing translates it. Every answer
carries the fallback and the served languages too, and `keyed`: the layered keyed
texts of every set the instance's kind names in `x-telo-text-keys` (set kind,
then language, then key), empty when it names none. An inbound transport
negotiates once per request and exposes the result as `lang`. Asked from `init()`
before every catalog exists, it fails with the deferral the kernel retries. In
Node it is `ctx.translations` (`negotiate`, `translate`, `translateAll`,
`languages()`, `fallback`, `keyed()`).

## Resolving the viewer's time zone

The application declares its default zone once, the root Application's `timeZone:` (`UTC` without it). `TimeZone.Resolve` takes the zone names you have for the viewer, in your order of preference, each `{ timeZone, source, suppliedBy }` — `source` the place you read it from, `suppliedBy` `application` for one the application's own data produced or `client` for one the viewer's client reported — and answers the first that names an IANA zone, spelled as given, else the application's zone. A name that is no zone is skipped and logged as `telo.time_zone.candidate_rejected`, at `warn` for an application's and `debug` for a client's, never refused. In Node it is `ctx.resolveTimeZone(candidates)`.

## Pointing a failure at the input it is about

A failure may carry `inputPointer`, an RFC 6901 pointer into the inputs of the
dispatch that raised it (`/expected/rows`). The caller says where it wrote those
inputs: a `Dispatch.Invoke` / `Dispatch.InvokeResolved` context may carry
`inputsAt`, a pointer into the calling resource's own declaration
(`/steps/1/inputs`). Where the failure leaves that dispatch the kernel joins the
two into the error's `location` — the calling resource's kind, name and module and
the pointer — and keeps the first location attached. `inputsAt` belongs to the one
dispatch that carries it: never forward the context you received with it to a call
of your own. A failure you rethrow keeps its `inputPointer` and `location`
unchanged. In Node the options are `new InvokeError(code, message, data,
{ inputPointer })` and the context member `inputsAt`.

## Calling the declarations that name your target

A slot whose `x-telo-ref` declares `callsCoReferrers: { kind, slot }` says that
dispatching your resource calls the co-referrers of the slot's target: every
module-scope declaration of `kind` (or a kind extending it) whose own `slot`
names the same declaration in the same module instance. `Ref.CoReferrers` names
your slot by pointer (`/event`) and answers them, each as `Ref.Resolve` answers a
target, in application load order — the root, then its imports depth-first in
`imports:` order (a `shared` library at its first reach), each module instance's
declarations in the order its documents are read, a template instance's body
entries after them. The set is read at the call, so a reconcile that adds one
reaches your next dispatch; asked before the application has initialized it
fails with the deferral the kernel retries. Dispatch each through
`Dispatch.InvokeResolved` with the context you were handed, so each has its own
span and sees your zones and cancellation — how you run them and what you do with
a failure is your kind's. In Node it is `ctx.resolveCoReferrers(slot)`, answering
`{ target, instance }` per co-referrer for `ctx.invokeResolved(target.ref.kind,
target.ref.name, instance, inputs, ctx)`.

## Preparing a document your users stored

A kind whose users write manifest documents of their own — an alert rule kept
in a table, a saved query, a dashboard panel — has each one judged and evaluated
as a declaration of your module without it ever becoming a resource.
`Declaration.Prepare` carries the document's text and `references`: for each
reference slot the document has, the JSON Pointer into the document and a
pointer into your own declaration whose value fills it (`{ "/source": "/source" }`
hands the document the source your resource was declared with, crossing
references and template bodies as `telo check` does). The document is checked
exactly as `telo check` checks a declaration written in your module, and its
expressions read only the bindings its kind declares and `clock` — never your
application's variables, secrets or resources — so a user cannot reach what the
module author can. A document may declare inline what its kind only reads — a
rule group its rules, at a slot whose every `use` is `dependency` or `schema` —
and then the group and its rules are judged as one unit, the group's own rules
over them included, each finding at the pointer where it is written
(`/rules/0/condition`); a pointer in `references` may run through one
(`/rules/0/source`). An inline declaration at a slot that dispatches to what it
holds (`call`, `detached`, a trigger) is refused: what the document may call
comes only from `references`. The answer is its `diagnostics`, each with a
pointer into the document and, where it is about one of a kind's own rules, that
rule's `code` as `rule` (`RULE_NAME_DUPLICATE` beside
`RESOURCE_RULE_VIOLATED`), so you can tell your users which one broke, and a `message` that
is the sentence true at that pointer, without the kind, name or tag `telo check` puts before it
(`'row.oders' is not defined (available: orders)`); and, when none is an error, a handle and the
document as a controller of its kind receives its own, each inline declaration
in place, prepared by its own kind and never created: evaluate a per-call field
— one inside an inline declaration included — through `Value.Expand` on the
handle, and send `Declaration.Release` when you drop it (your resource's
teardown releases whatever is left). Only a malformed request is refused. In
Node it is `ctx.prepareDeclaration(text, { references })`, answering
`{ diagnostics, declaration }` with `declaration.manifest`,
`declaration.expandValue(value, context, budget?)` and `declaration.release()`.

The document itself is bounded too, before it is judged: 256 KiB of text, 30,000
values (every list item and mapping member), 5,000 expressions (each `!cel`, and
each hole of an `!interpolate`) and 1,000 declarations (itself and each it writes
inline), an alias counted at each place it stands. Past one of them it is
`PREPARED_LIMIT_EXCEEDED`, its `data: { limit, maximum }` naming which — `bytes`,
`values`, `expressions` or `declarations` — so you can say it in your own words.
Nesting past 100 levels is `SCHEMA_NESTING_EXCEEDED`, and text that is not valid
YAML is `MANIFEST_PARSE_FAILED`. All of them point at the whole document (`""`),
so you report every mistake of your users from one list of diagnostics.

A rule of your kind that could not be judged refuses the document. One that costs
too much over it is `PREPARED_LIMIT_EXCEEDED` with `limit: rules`, and one whose
condition fails is `RESOURCE_RULE_INVALID` or `REFERRER_RULE_INVALID`: each an
error naming the rule as `rule`. Write a rule over a list so that it stays cheap
[as the list grows](./resource-rules.md#budget). A rule that reads a creation-time
expression is judged on its value; one that reads a per-call expression, or through
a stand-in, is only reported as skipped.

No expression a user wrote can keep your process busy: every evaluation of a
document has a cost limit, 1,000,000 units unless you pass another, and one that
passes it is stopped. A unit is one read, call or element, plus the size of what
a function reads or builds, so an ordinary condition costs a few. While the
document is prepared, its creation-time expressions share one such limit, and
passing it is a diagnostic (`ERR_EVALUATION_LIMIT_EXCEEDED`). One that fails,
such as `string(1 / 0)`, is the diagnostic `ERR_EVALUATION_FAILED` at the
expression, and every declaration in the document is told of its own. Later, each
`Value.Expand` on the handle has its own and fails with that code and `data: {
limit: "evaluation", maximum }`, which you turn into your kind's own failure.
Give one piece of work — a rule over all its samples — one limit that grows with
its data: send `maxCost` and subtract the `cost` each answer reports. In Node,
hand one budget to every call:

```ts
import { CelCostBudget } from "@telorun/sdk";

const budget = new CelCostBudget(1_000_000 + 1_000 * samples.length);
for (const sample of samples) declaration.expandValue(condition, { sample }, budget);
```

A document may also be judged where its targets cannot be reached — by a
worker that stores a definition another process will run, or against a set of
handlers recorded earlier. `Ref.Contract` names a pointer into your own
declaration (`/handlers/article`) and answers what the target there is, as
plain JSON: its canonical `kind`, its `role`, and its `inputType` and
`outputType`, each self-contained, every named shape it reaches held under its
own `$defs`. Store it, and hand it back as a stand-in: `standIns` beside
`references` maps a pointer into the document to `{ kind, inputType?,
outputType? }`, and the slot is judged against a target of that kind holding
that contract — the kind the slot accepts, what its holder passes and feeds it,
the members the contract requires — exactly as against the target itself,
each finding at the document's pointer. A rule reading through the slot sees
the kind alone, and nothing is created or dispatched for it. In Node they are
`ctx.resolveContract(pointer)` and `ctx.prepareDeclaration(text, { standIns })`.

Your controller may need to know what a document says before it is judged: its
name, who it belongs to, or which places it writes a reference into, which
`references` then fills. Ask with `Declaration.Read` instead of parsing the text
yourself. It answers the document as plain data, an alias replaced by what it
names and a value behind a tag as `{ __tagged: true, engine, source }`, or the
diagnostics saying why the text cannot be read. It is the reading the document is
later judged by, so your decision and the judgement are about the same document,
and it holds to the limits above, so no text keeps your process busy. Nothing in
it is judged yet. In Node it is `ctx.readDeclaration(text)`, answering
`{ diagnostics, document }` at once:

```ts
const { diagnostics, document } = ctx.readDeclaration!(text);
if (!document) return { issues: diagnostics };
```

An editor for such documents offers the kinds one may hold. Ask for them with
`Declaration.Kinds` rather than listing them yourself: it takes the document's
kind (`Acme.Board`) and answers every kind the document may declare inline, at
any depth, each with the kinds it `extends`, its `description` and its `schema`,
from which a form is drawn. An abstract at a slot gives every kind satisfying it
that your module can name, so importing another library that implements
`Marks.Mark` adds its marks to the list. The kinds are written as the document
writes them, in `extends` and at the schema's reference slots too, so a slot
naming `Marks.Mark` offers the entries extending `Marks.Mark`. What the list
holds is what `Declaration.Prepare` accepts: a kind it lacks is refused in the
document. In Node it is `ctx.resolveDeclarationKinds(kind)`, answering the list
at once.

## Serving a socket the host owns

A process embedding the kernel may own a port's socket itself — to admit every
connection before a server sees it — and supply that port's connections to the
server configured with its number. `Listener.Claim` asks, by port number,
whether the host holds such a socket: it answers with a listener handle and the
socket's address, or with nothing, and then you bind as usual. A port another
server has claimed is `ERR_LISTENER_CLAIMED`. Claim where the server becomes
reachable — `run()` — and release it (`Listener.Release`) as that step's inverse.

Each admitted connection arrives as `Listener.Accept`: two one-way channels of
purpose `connection`, never an OS handle. The kernel opens the inbound one,
whose first bytes are those the host already read while admitting the
connection, so you read the connection exactly as the peer wrote it; you open
the outbound one and write to the peer through it, and closing it ends the
connection (with an `error`, resets it). A connection admitted before your
claim, or after a release, is held until the port is claimed again.
In Node it is `ctx.claimListener(port, accept)`, answering a `ClaimedListener`
(`address`, `suppliedBy` — `host` or `kernel` — and `release()`) or `null`, with each `HandedConnection` (`peer`,
`inbound`, `write`, `close`) passed to `accept`; `Http.Server` is the reference
(its `docs/host-supplied-sockets.md`).

A `udp` port's socket is claimed the same way, with `transport: udp` on the
claim, and is handed over as datagrams rather than connections — the shape of a
datagram socket's receive and send, not a stream. The answer names two channels
of purpose `datagram`: the kernel sends each datagram the socket receives on the
inbound one, and you send each datagram to go out on the outbound one. Every
chunk is one whole datagram of at most 65535 bytes, and its `peer` is the
sender coming in and the destination going out — always numeric
(`127.0.0.1:5353`, `[::1]:5353`, `[fe80::1%eth0]:5353`), never a name, which
nothing resolves. Grant at least 65535 bytes of credit on the inbound channel
first, and top it up as you read, so a whole datagram always fits. A datagram is
never waited for: what arrives before your claim, or while your credit is short,
is kept up to a bound and dropped beyond it, as a full socket buffer drops it.
A claim is answered in the form its transport names: refuse a listener handed
to a `udp` claim with no channels, or to a `tcp` claim with them.

A send resolves once the datagram is taken, and fails only for what is refused
before the socket: after the release, a `peer` outside that grammar, or more
than 65535 bytes. A datagram the socket refuses to send is dropped rather than
reported to you, and the kernel logs it as `telo.listener.send_refused` (the
OS error code, the destination and `server.socket.supplied_by`), once per claim
for each error code — as a held socket no server claimed is logged as
`telo.listener.unclaimed`. In Node it is
`ctx.claimDatagramListener(port, receive)`, answering a
`ClaimedDatagramListener` (`address`, `suppliedBy`, `send(data, peer)`,
`release()`) or `null`, with each `HandedDatagram` (`peer`, `data`) passed to
`receive`:

```js
const claim = await ctx.claimDatagramListener(port, ({ data, peer }) => {
  claim.send(data, peer).catch((error) => ctx.log.error("echo failed", { "error.message": error.message }));
});
```

## Recording metrics

`Meter.Create` creates an instrument — a counter, up-down counter, histogram or
gauge, or one of the three observable kinds — and answers an `instrument` handle.
Its `scope` names the instrumentation scope: `module` for the module that declares
your instance, `controller` for the module that declares its kind, which is where
a controller records its own behaviour. Its
identity is checked whether metrics are on or not: a name under the runtime's
`telo.` prefix, or a name created before with another kind or unit, is
`ERR_METRIC_INSTRUMENT_CONFLICT`, so a mistake surfaces at creation and not the day
someone attaches a sink. `Meter.Record` is a notification carrying one measurement
and its attributes, whose exemplar is the span its `context` carries. The controller
end fills `context` with the call being served, as it does for `Log.Write`; a message
without one belongs to no call. Recording is free when nothing is
exported: the kernel tells your session with `Meter.Enabled` whether any metric
sink is attached — a session starts with metrics off — and a host sends no
`Meter.Record` while they are.

An observable instrument is read once per collection: `Meter.Register` names your
callback (a controller-owned handle) and answers a `registration`; the kernel then
sends `Meter.Observe` for it and you answer the observations. It is reentrant,
since a collection may run while you are inside a call to the kernel. A failed
answer is logged by the kernel and that callback's observations are left out of
the collection. `Meter.Unregister` is the registration's inverse — return it in
the effect chain that registered it. In Node it is `ctx.meter` /
`ctx.controllerMeter` (`createCounter`, …, `createObservableGauge`); in Rust
`ctx.meter()` / `ctx.controller_meter()`.

## Generations, and `abi=telo-11`

Generation `3` is the shape shipping today: JSON in ABI buffers, described only by
the ABI crate's layout. Generation `11` is the one this specification defines, and
it is the generation in which the C ABI carries the protocol's messages. `4` to `10`
were withdrawn before any carrier spoke them: `4`'s value encoding named the typed
frame's millisecond timestamp payload (now RFC 3339 with a trimmed nanosecond
fraction), `6` was `5` plus the two need messages, `7` was `6` with a child run's
inputs carrying the child's needs and the declared display message, `8` was `7`
with the translations lookup, `9` was `8` plus `Span.Carrier`, `10` was `9`
plus `Ref.CoReferrers` and the three listener messages, and `11` is `10` plus the
six meter messages, the three unit-of-work messages with the `context` of `Log.Write`
and `Meter.Record`, `Schema.Synthesized`, `Ref.Contract`, the four prepared-declaration
messages with their stand-ins and the listener messages' datagram form. Every handshake in the vectors states `11`, and
`pnpm run check:controller-protocol` refuses a conformance vector whose handshake
states another generation.

**Do not write `abi=telo-11` into a module yet.** The ABI carrier has not landed,
and a kernel meeting that declaration refuses it. Published `abi=telo-3`
candidates stay valid — specifying a new generation does not retire the old one.
