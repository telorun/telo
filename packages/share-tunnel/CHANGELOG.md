# Changelog

## 0.2.2 - 2026-12-31
### Fixed
* A shared `telo run` can no longer be crashed, or made to exhaust its memory, by crafted WebSocket frames from the relay (GHSA-w7p6-25gg-jppr, GHSA-rx28-c24h-x234).

## 0.2.1 - 2026-12-29
### Fixed
* The published JavaScript holds no comment and is ASCII, so Node keeps it in memory at one byte per character; type declarations keep their documentation.

## 0.2.0 - 2026-12-13
### Added
* The credential provider port names what a token is for as `resource` (RFC 8707), the control plane's address, in place of `runnerUrl`: the request's `resource`, a `sign-in-required` answer's `resource` and the `startShareTunnel` option `resource`. Breaking for a provider written against `runnerUrl`.
* The tunnel protocol `telo-share-2` gains one relay-to-client control message, `nonce`, sent right after the relay's `hello` and whenever its DPoP nonce window turns. The engine keeps the newest nonce from a `401` or a `nonce` message and carries it in every `auth` and every reconnect's upgrade proof, so a share is held across any number of nonce windows. `readRelayControlMessage` reads it; the specification and vectors cover it.
* Tunnel generation 2, `telo-share-2`, replaces generation 1, which no client or relay speaks any more: each `ports` entry is `{ name, port, hosts }`, `hosts` the secondary hosts `<label>--<port>-<id>.<base domain>` announced for the port (`setPorts` takes them as `hosts`, none when absent), a share holding at most 64 hosts; a relay answers an upgrade whose DPoP proof carries no nonce `401` with `DPoP-Nonce`, and the engine upgrades again once with it, carrying the newest nonce in every later proof; a tunnel whose host names another share than its path closes `4404`. The relay is the control plane's. `assertSharePorts` is replaced by `announcedPorts`, and `SHARE_HOSTS_MAX` is exported.

## 0.1.1 - 2026-12-05
### Fixed
* The client engine runs under Bun: it loads the npm `ws` package under the alias `ws-npm`, since Bun replaces the specifier `ws` with a builtin that exposes no raw socket, on which every connection crashed.

## 0.1.0 - 2026-11-22
### Added
* New package: the share tunnel protocol, generation 1 (WebSocket subprotocol telo-share-1) — a normative spec with vectors for every client and relay to replay — and the client engine a shared run uses: one WebSocket to the runner's relay carrying HTTP/2, each visitor request and WebSocket forwarded to the announced local port, reconnecting with the fence epoch, warning once per distinct reason, renewing its credential before expiry through an injected runner credential provider, and ending on a lost share or an unsupported runner.
