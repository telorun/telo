# Changelog

## 0.3.0 - 2026-12-07
### Added
* `TeloVersion` admits a build's unreleased identity, `X+unreleased`, which a host runs only from an unreleased image of its own and otherwise refuses as `telo_version_unsupported` with `minimum` null.

## 0.2.0 - 2026-12-05
### Added
* New package @telorun/deploy-protocol and its Rust crate telorun-deploy-protocol: the contract between a deploy client and a control plane. Its README specifies generation 1 — discovery, credentials and token formats, roles, features, errors, concurrency, idempotency, deployments, promotion between control planes, values, targets and event streams — beside a JSON Schema of every request and response, from which the types, the request table and the codes of both languages are rendered, the helpers both sides need, the validation of a request by that schema, and conformance vectors both run. The npm package also has a conformance runner (@telorun/deploy-protocol/conformance and the telo-deploy-conformance command) and an in-memory host of the ten required requests for testing a client; the crate holds the schema as static data, reads every body as a serde type, closed for a request and open for an answer, and does no I/O.
