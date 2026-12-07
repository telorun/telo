//! `localhost` and every name beneath it are loopback, answered without a resolver
//! (`kernel/specs/localhost-names.md`): the vectors every kernel answers
//! (`kernel/localhost-resolution-conformance/vectors.json`), and a pull through a
//! mirror addressed by such a name.

mod support;

use std::fs;
use std::path::PathBuf;

use serde_json::{json, Value};
use support::{regular, Layer, TestRegistry};
use telo_analyzer::ManifestSource;
use telo_kernel::bundle::module_artifact::LayerFetcher;
use telo_kernel::manifest_sources::oci_source::OciSource;
use telo_kernel::transports::oci::oci_mirrors::OciMirrors;
use telorun_oci_client::localhost_addresses;

#[test]
fn answers_the_conformance_vectors() {
    let file = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../localhost-resolution-conformance/vectors.json");
    let suite: Value = serde_json::from_str(&fs::read_to_string(file).unwrap()).unwrap();
    let rows = suite["rows"].as_array().expect("a list of rows");
    assert!(!rows.is_empty());
    for row in rows {
        let answered = localhost_addresses(row["name"].as_str().unwrap())
            .map(|addresses| addresses.iter().map(|ip| json!(ip.to_string())).collect::<Vec<_>>());
        assert_eq!(answered.map(Value::Array).unwrap_or(Value::Null), row["addresses"], "{}", row["id"]);
    }
}

#[test]
fn pulls_through_a_mirror_named_beneath_localhost() {
    let mirror = TestRegistry::start(false);
    let library = "kind: Telo.Library\nmetadata:\n  name: Lib\n  version: 1.0.0\n";
    let files = vec![regular("a.txt", b"a")];
    let published = mirror.publish("acme/lib", "1.0.0", library, "", &[Layer { role: "common", selector: None, files }]);
    let pinned = published.pinned.replace(mirror.host(), "origin.invalid");
    let port = mirror.host().rsplit_once(':').unwrap().1;
    let source = OciSource::through(OciMirrors::parse(Some(&format!("*=http://mirror.localhost:{port}"))).unwrap());

    assert_eq!(source.read(&pinned).unwrap().source, "oci://origin.invalid/acme/lib@1.0.0");
    assert_eq!(source.fetch_layer(&pinned, &published.blobs[0]).unwrap(), vec![regular("a.txt", b"a")]);
}
