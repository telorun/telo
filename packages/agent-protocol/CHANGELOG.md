# Changelog

## 0.2.0 - 2026-12-05
### Added
* New Rust crate telo-deploy-agent-protocol: the contract between a control plane and its deploy agents, generation 1 — enrollment, the desired and the observed state, log batches and their redaction, archive and closure transfers, and application inputs sealed to an agent by HPKE. What an agent sends is read closed, with the first member at fault named by JSON Pointer; what it reads is open. A test-support feature holds a fake agent that speaks the whole wire.
