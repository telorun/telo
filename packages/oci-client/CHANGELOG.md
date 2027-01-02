# Changelog

## 0.5.0 - 2027-01-02
### Added
* `startInMemoryRegistry` takes `denyStatus` and `tokenStatus`, so a test can have its registry deny access or its token service fail.
### Fixed
* A registry read whose token service answers `429` or `5xx` now fails with that status, so it is retried as temporary, instead of failing as the registry's `401`.

## 0.4.0 - 2026-12-29
### Added
* `egressFetch(env)` is a `fetch` following `TELO_EGRESS`, and `fetchRequest(fetch)` makes the `request` an `OciClient` sends with.

  - `OciClient` takes no `egress` option: pass a `request` with the policy you want, as `fetchRequest(guardedFetch(list))`.
  - `egressGuard`, `isPrivateAddress` and `EgressDeniedError` are gone; `@telorun/egress-policy` has the last and `isPublicAddress`.
  - Rust: `EgressAgent` and `EgressRefusal` replace `assert_public_egress`, `is_private_address` and `EgressError`.
### Fixed
* The published JavaScript holds no comment and is ASCII, so Node keeps it in memory at one byte per character; type declarations keep their documentation.
### Security
* `TELO_EGRESS=public-only` judges the address each module and artifact fetch connects to, so a redirect or a name that resolves again to a private address is refused with no connection to it.

  - It refuses every non-public range, and a private address written as IPv4-mapped, NAT64 or IPv4-compatible IPv6.
  - Fetches under it connect directly, ignoring `HTTP_PROXY` and `HTTPS_PROXY`.
  - `telo publish` judges the repository of a `vcs:` revision the same way.

## 0.3.0 - 2026-12-13
### Added
* A registry on a loopback address (localhost, a name under .localhost, 127.0.0.0/8, [::1], with or without a port) is reached over plain HTTP, as the Rust crate already did; every other registry stays HTTPS. The client follows redirects itself and refuses one to plain HTTP off this machine. New subpath export @telorun/oci-client/in-memory-registry: an in-memory OCI registry for tests, with its contract suite.
* The Rust crate resolves `localhost` and every name beneath it to 127.0.0.1 and ::1 without a resolver call (RFC 6761), in the egress guard and in `OciClient`'s requests; `localhost_agent(config)` builds any other blocking ureq agent on the same rule, and `localhost_addresses(host)` is the rule itself.
* The Rust crate speaks plain HTTP to every loopback registry: localhost, *.localhost, 127.0.0.0/8 and ::1, a trailing dot and case ignored.

## 0.2.0 - 2026-12-05
### Added
* New package @telorun/oci-client and its Rust crate telorun-oci-client: the OCI registry client Telo's tools share. It answers a registry's bearer or basic challenge with the Docker credentials of the host it asks, refuses non-public hosts under TELO_EGRESS=public-only, reads manifests, tags and digests, pushes blobs and manifests, streams a blob while holding it to its digest, and asks one endpoint: the registry itself or a mirror of it, with ns on every request. The crate is the read half: one state machine that does no I/O, driven blocking over ureq (OciClient, the default feature) or over tokio and telorun-http-transport (AsyncOciClient, feature tokio), where dropping a pull ends it. It also answers a manifest's bytes as served with their media type, HEAD requests and tags.
