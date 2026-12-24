# Conformance vectors

JSON read by `tests/conformance.rs`; a reader in any language passes when it reaches the same result for each case.

- `ids.json`: claim ids that are valid and invalid with the error each gets, and the control plane form (`clm_…`).
- `bodies.json`: per shape (`Offering`, `ClaimRequest`, `ClaimValues`, `Pending`) bodies that read, some with members the protocol does not know yet or a null or absent `external`, and bodies that do not, each with its `error` (a JSON Pointer and the problem).
- `retry.json`: `Retry-After` clamped to 5..=60 seconds (a date reads as absent), the backoff by attempt (5 seconds doubling to 60) and the two together.
- `answers.json`: whole answers (status, headers, body) of each call, and failures with no answer, with the outcome: `offering`, `ready`, `gone`, `pending` (`accepted`, `transient` or `malformed`, with message and delay) or `refused`; size bounds and the status classes included.
