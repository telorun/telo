//! `TELO_EGRESS=public-only` refuses a loopback registry and a loopback `sources:`
//! archive before any request.
//!
//! Its own test binary, because the policy is read from the process
//! environment and no other test may observe it set.

mod support;

use support::TestRegistry;
use telo_analyzer::source_entries::read_module_sources;
use telo_analyzer::ManifestSource;
use telo_kernel::bundle::source_staging::{ensure_staged_entry, StagingError};
use telo_kernel::manifest_sources::oci_source::OciSource;

#[test]
fn public_only_egress_refuses_a_loopback_registry() {
    let registry = TestRegistry::start(false);
    let library = "kind: Telo.Library\nmetadata:\n  name: S3\n  version: 1.2.0\n";
    let pinned = registry.publish("aws/telo-s3", "1.2.0", library, "", &[]).pinned;
    std::env::set_var("TELO_EGRESS", "public-only");

    let err = OciSource::default()
        .read(&pinned)
        .err()
        .expect("a loopback registry is refused");

    let refused = err.to_string();
    assert!(refused.contains("Connection to 127.0.0.1 refused"), "{refused}");
    assert!(refused.contains("TELO_EGRESS=public-only"), "{refused}");
    assert!(registry.requests().is_empty(), "{:?}", registry.requests());
}

#[test]
fn public_only_egress_refuses_a_loopback_archive_as_a_refusal() {
    let read = read_module_sources(&serde_json::json!({ "sources": { "lib": {
        "version": "1.0.0", "purl": "pkg:generic/lib", "url": "http://127.0.0.1:1/lib.tgz", "archive": "tar.gz",
        "notices": ["LICENSE"],
        "entries": { "native/x": { "upstream": "x", "member": "x", "sha256": "0".repeat(64), "executable": false } },
    } } }));
    let source = &read.sources[0];
    std::env::set_var("TELO_EGRESS", "public-only");

    let dir = tempfile::tempdir().unwrap();
    let Err(StagingError::Fetch(refused)) = ensure_staged_entry(dir.path(), source, &source.entries[0]) else {
        panic!("a loopback archive is refused");
    };
    assert!(refused.contains("the archive request http://127.0.0.1:1/lib.tgz was refused: "), "{refused}");
}
