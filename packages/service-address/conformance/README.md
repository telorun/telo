# Service address conformance vectors

`service-address.json` is the executable form of the package README. Every implementation
(`@telorun/service-address` in Node, `telorun-service-address` in Rust) loads it and must agree with each row.

- `addresses` — the one spelling (`normalized`) of `text`, or `refused`.
- `same` — whether `left` and `right` spell one address.
