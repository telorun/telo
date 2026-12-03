//! `TELO_OCI_MIRRORS` and `TELO_SOURCE_MIRROR`: the vectors every kernel answers
//! (`kernel/registry-mirror-conformance/vectors.json`), and a pull through a loopback
//! mirror of a registry that does not exist.

mod support;

use std::cell::RefCell;
use std::fs;
use std::path::PathBuf;

use serde_json::Value;
use support::{regular, tar_gz, Layer, TestRegistry};
use telo_analyzer::ManifestSource;
use telo_kernel::bundle::module_artifact::LayerFetcher;
use telo_kernel::bundle::source_mirror::SourceMirror;
use telo_kernel::manifest_sources::oci_source::OciSource;
use telo_kernel::transports::oci::oci_mirrors::OciMirrors;
use telo_kernel::transports::oci::oci_pull_client::{pull_in_order, PullPlace};
use telorun_oci_client::{OciError, OciFailure, RegistryRead};

fn vectors(section: &str, rows: &str) -> Vec<Value> {
    let file = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../registry-mirror-conformance/vectors.json");
    let suite: Value = serde_json::from_str(&fs::read_to_string(file).unwrap()).unwrap();
    let rows = suite[section][rows].as_array().expect("a list of rows").clone();
    assert!(!rows.is_empty());
    rows
}

fn text<'a>(row: &'a Value, key: &str) -> &'a str {
    row[key].as_str().unwrap_or_else(|| panic!("{key} of {row}"))
}

fn strings(value: &Value) -> Vec<String> {
    value.as_array().unwrap().iter().map(|item| item.as_str().unwrap().to_string()).collect()
}

#[test]
fn the_places_each_list_gives_a_registry() {
    for row in vectors("mirrors", "places") {
        let mirrors = OciMirrors::parse(row["value"].as_str()).unwrap();
        let places: Vec<Value> = mirrors
            .endpoints_of(text(&row, "registry"))
            .iter()
            .map(|endpoint| {
                serde_json::json!({
                    "address": endpoint.address(),
                    "mirror": endpoint.namespace.is_some(),
                    "url": endpoint.url("acme/tool", "manifests/1.0.0"),
                })
            })
            .collect();
        assert_eq!(Value::Array(places), row["places"], "{}", row["id"]);
    }
}

#[test]
fn the_lists_that_are_refused() {
    for row in vectors("mirrors", "refusals") {
        let refusal = OciMirrors::parse(Some(text(&row, "value"))).expect_err(text(&row, "id"));
        assert_eq!((refusal.code.as_str(), refusal.message.as_str()), ("ERR_OCI_MIRRORS_INVALID", text(&row, "message")));
    }
}

#[test]
fn the_place_each_pull_ends_at() {
    for row in vectors("mirrors", "fallback") {
        let registry = text(&row, "registry");
        let endpoints = OciMirrors::parse(Some(text(&row, "value"))).unwrap().endpoints_of(registry);
        let places: Vec<PullPlace<String>> = endpoints
            .iter()
            .map(|endpoint| PullPlace {
                client: endpoint.address(),
                address: endpoint.address(),
                mirror: endpoint.namespace.is_some(),
            })
            .collect();
        let asked = RefCell::new(Vec::new());
        let attempt = |address: &String| {
            let answer = &row["answers"][asked.borrow().len()];
            asked.borrow_mut().push(address.clone());
            let failure = match answer.as_str() {
                Some("unreachable") => OciFailure::Unreachable,
                Some("altered") => OciFailure::DigestMismatch {
                    read: RegistryRead::Blob,
                    expected: "sha256:a".to_string(),
                    received: "sha256:b".to_string(),
                },
                _ => match answer.as_u64().unwrap() {
                    200 => return Ok(()),
                    status => OciFailure::Reply { status: status as u16, read: RegistryRead::Manifest },
                },
            };
            Err(OciError { message: "failed".to_string(), failure: Some(failure) })
        };
        let direct = format!("https://{registry}");
        match pull_in_order(&places, attempt, |_| false) {
            Ok(pulled) => assert_eq!(pulled.mirror.unwrap_or(direct), text(&row, "servedBy"), "{}", row["id"]),
            Err(failed) => {
                assert_eq!(failed.asked_of, strings(&row["asked"]), "{}", row["id"]);
                assert_eq!(failed.mirror.unwrap_or(direct), text(&row, "failedAt"), "{}", row["id"]);
            }
        }
        assert_eq!(*asked.borrow(), strings(&row["asked"]), "{}", row["id"]);
    }
}

#[test]
fn the_request_a_source_download_makes() {
    for row in vectors("sources", "requests") {
        let mirror = SourceMirror::parse(row["value"].as_str()).unwrap();
        let request = mirror.map(|mirror| mirror.request_for(text(&row, "url")));
        assert_eq!(request.as_deref(), row["request"].as_str(), "{}", row["id"]);
    }
}

#[test]
fn the_source_mirrors_that_are_refused() {
    for row in vectors("sources", "refusals") {
        let refusal = SourceMirror::parse(Some(text(&row, "value"))).expect_err(text(&row, "id"));
        assert_eq!((refusal.code.as_str(), refusal.message.as_str()), ("ERR_SOURCE_MIRROR_INVALID", text(&row, "message")));
    }
}

const LIBRARY: &str = "kind: Telo.Library\nmetadata:\n  name: Lib\n  version: 1.0.0\n";
const ORIGIN: &str = "origin.invalid";

/// A mirror holding one module, the module's pinned ref at a registry that does not
/// exist, and its one layer's digest.
fn mirrored() -> (TestRegistry, String, String) {
    let mirror = TestRegistry::start(false);
    let files = vec![regular("a.txt", b"a")];
    let published = mirror.publish("acme/lib", "1.0.0", LIBRARY, "", &[Layer { role: "common", selector: None, files }]);
    let pinned = published.pinned.replace(mirror.host(), ORIGIN);
    (mirror, pinned, published.blobs[0].clone())
}

fn source_through(mirror: &TestRegistry) -> OciSource {
    OciSource::through(OciMirrors::parse(Some(&format!("*=http://{}", mirror.host()))).unwrap())
}

#[test]
fn reads_the_manifest_a_layer_and_a_digest_there_alone_under_the_modules_own_identity() {
    let (mirror, pinned, blob) = mirrored();
    let source = source_through(&mirror);
    assert_eq!(source.read(&pinned).unwrap().source, format!("oci://{ORIGIN}/acme/lib@1.0.0"));
    assert_eq!(source.fetch_layer(&pinned, &blob).unwrap(), vec![regular("a.txt", b"a")]);
    assert!(source.manifest_digest(&pinned).unwrap().is_some());
    let targets = mirror.targets();
    assert_eq!(targets.len(), 4, "{targets:?}");
    for target in targets {
        assert!(target.ends_with(&format!("?ns={ORIGIN}")), "{target}");
    }
}

#[test]
fn names_the_mirror_in_a_failure() {
    let (mirror, pinned, blob) = mirrored();
    let source = source_through(&mirror);
    let at = format!("http://{}", mirror.host());

    let absent = format!("oci://{ORIGIN}/acme/absent@1.0.0");
    let missing = source.read(&absent).err().unwrap().to_string();
    assert_eq!(missing, format!("nothing exists at {absent} (asked of {at})."));

    let (base, _) = pinned.split_once('#').unwrap();
    let other = source.read(&format!("{base}#sha256-deadbeefdeadbeefdeadbeefdeadbeef")).err().unwrap().to_string();
    assert!(other.contains(&format!("served by the mirror {at}")), "{other}");

    mirror.tamper_blob(&blob, tar_gz(&[regular("a.txt", b"altered")]));
    let altered = source.fetch_layer(&pinned, &blob).unwrap_err();
    assert_eq!(altered.code, "ERR_MODULE_LAYER_INTEGRITY");
    assert!(altered.message.contains(&format!("The mirror {at} returned different bytes")), "{altered}");
}
