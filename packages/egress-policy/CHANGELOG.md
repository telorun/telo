# Changelog

## 0.2.0 - 2026-12-29
### Added
* New package @telorun/egress-policy and its Rust crate telorun-egress-policy: a fetch, an undici connector and a TCP dial that refuse a connection to a non-public or unlisted address as it opens.
  - `guardedFetch(list)` judges every connection, redirects and re-resolved names included, on Node.js and Bun.
  - `DestinationList` takes `public`, hosts, `host:port`, `*.suffix`, IP addresses and CIDR ranges.
  - `EgressDeniedError` carries the host and the refused address; `egressDenialOf(err)` finds it in a failed fetch.
