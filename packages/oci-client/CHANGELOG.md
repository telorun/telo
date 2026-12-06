# Changelog

## 0.2.0 - 2026-12-05
### Added
* New package @telorun/oci-client and its Rust crate telorun-oci-client: the OCI registry client Telo's tools share. It answers a registry's bearer or basic challenge with the Docker credentials of the host it asks, refuses non-public hosts under TELO_EGRESS=public-only, reads manifests, tags and digests, pushes blobs and manifests, streams a blob while holding it to its digest, and asks one endpoint: the registry itself or a mirror of it, with ns on every request. The crate is the read half: one state machine that does no I/O, driven blocking over ureq (OciClient, the default feature) or over tokio and telorun-http-transport (AsyncOciClient, feature tokio), where dropping a pull ends it. It also answers a manifest's bytes as served with their media type, HEAD requests and tags.
