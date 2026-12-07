# Localhost resolution vectors

Which names a runtime answers with loopback addresses itself, frozen as data: every kernel, and every client library that resolves for one, reads `vectors.json` and answers each row identically. The rule is `kernel/specs/localhost-names.md`.

## Format

`vectors.json` is `{ "rows": [ … ] }`, each row `{ id, name, addresses }`:

- `name` — the host name asked for, as a URL or a connection names it.
- `addresses` — the addresses the runtime answers without asking a resolver, in order of preference; `null` when the name goes to the resolver unchanged.

## Runners

- `kernel/nodejs/tests/localhost-resolution.test.ts` — the Node kernel's lookup.
- `kernel/rust/tests/localhost_names.rs` — the Rust kernel's registry and source downloads, through `telorun-oci-client`'s resolver.
- `packages/http-transport/src/localhost_names.rs` — `telorun-http-transport`'s connector.
