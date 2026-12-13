# Design notes

Why the kinds of this module are shaped the way they are.

## A token set's expiry is absolute

`TokenSet.expiresAt` is epoch milliseconds, not the lifetime the server reported: a
duration stops meaning anything the moment the value is stored. The shape is declared
once and referenced wherever it flows (an exchange or a device grant into
`GrantWrite.tokens`), so the wiring does not depend on two literals agreeing.

## The server and the registration are two resources

`AuthorizationServer` describes the remote party; `Client` describes this
application's standing with it, and holds the credentials. The cardinality is
one-to-many: a terminal registration and a web registration against one issuer share
one server resource and one discovery fetch.

Discovery is lazy and memoized, never done when the application starts: an
application that never authenticates never fetches, and an unreachable
authorization server does not stop an application from starting. A full explicit
endpoint set skips discovery altogether.

## A token source's key is a default

`TokenSource.key` is a default, not an identity: a browser-served flow serves many
users from one resource, and the set of accounts is a runtime fact. Every operation
takes a per-call `key` that overrides it.

## The pending authorization is always written

`Authorization` always records the pending request. The terminal flow never reads it
back (it carries the verifier through `steps.*`) and its time to live expires it, so
there is one code path and no switch.

## The loopback pair is two kinds

`RedirectListener` binds its socket in `run()`, never `init()`. Listed in a sequence's
`targets:`, it is bound before the steps build the consent URL, so the URL carries a
port that did not exist a moment earlier and the socket is already accepting while
the user reads it.

`RedirectAwait` is a separate kind rather than one kind with an operation
discriminator: a `targets:` slot accepts a runnable or service and a step's `invoke:`
accepts an invocable, so no single capability satisfies both.

## A callback reaches its authorization by reference

The two halves of a browser flow run in different requests, share no `steps.*`
scope, and may not even run on the same instance, so `Callback.authorization` is the
only thing that pairs them. Reading the store, client and key space through that
reference removes the failure where two resources point at different stores and
every callback reports an unknown request.

## Access tokens outside HTTP

`AccessToken` is public for use outside HTTP entirely — a message header, a database
connection string. Inside HTTP, attach a `Credential` to the client instead, so there
is no unauthenticated request for anything to bypass authentication with.

## A missing issuer is refused where it is promised

`TokenExchange` verifies `iss` against the declared issuer. When the server advertises
that it sends the parameter, a missing one is refused rather than skipped, since a
missing `iss` is exactly what a mix-up attack produces.
