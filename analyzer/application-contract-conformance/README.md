# Application contract conformance vectors

What a root Application asks of whoever runs it — its `variables:`, `secrets:` and `ports:` entries with their channels and requiredness — read from one document and the requirements handed in, frozen as data. Both analyzers read every row and answer it identically.

## Format

`vectors.json` holds `rows`, each:

- `name` — what the row pins;
- `document` — the module document, as loaded and migrated;
- `requirements` — `{ inputs, dimensions }`: each input `{ block, name, required, requiredWhen? }` and each dimension `{ key, values, env, member? }`, as the analysis decides them;
- `contract` — the contract read from them, or `null` for a document that is no `Telo.Application`. Compared as JSON values, key order aside.

A port entry is `{ name, description, required, requiredWhen?, env, default?, arg, protocol, transport, exposure }`: `protocol` the application protocol (`''` when none is declared), `transport` `tcp` | `udp`, `exposure` `network` | `local`.

## Runners

- `analyzer/nodejs/tests/application-contract-conformance.test.ts` — `readApplicationContract`.
- `analyzer/rust/tests/application_contract_conformance.rs` — `read_application_contract`.
