use std::sync::LazyLock;

use serde_json::Value;

use crate::payloads::ReleaseKey;

struct EmbeddedRoots {
    test_roots: bool,
    roots: Vec<ReleaseKey>,
}

#[cfg(not(feature = "test-roots"))]
const FILE: &str = include_str!("../../release-roots.json");
#[cfg(feature = "test-roots")]
const FILE: &str = include_str!("../../test-roots.json");

static EMBEDDED: LazyLock<EmbeddedRoots> = LazyLock::new(|| {
    let file: Value =
        serde_json::from_str(FILE).expect("the embedded roots are JSON, which a test of this crate holds them to");
    let root = |root: &Value| {
        Some(ReleaseKey {
            keyid: root["keyid"].as_str()?.to_owned(),
            public_key: root["publicKey"].as_str()?.to_owned(),
        })
    };
    let roots: Option<Vec<_>> =
        file["roots"].as_array().map(Vec::as_slice).unwrap_or_default().iter().map(root).collect();
    // Anything but a plain `false` is the test roots.
    EmbeddedRoots { test_roots: file["testRoots"] != false, roots: roots.unwrap_or_default() }
});

/// Whether the embedded roots are the committed TEST roots, whose private keys anyone can derive: true
/// under the `test-roots` feature. A build with `TELO_REQUIRE_RELEASE_ROOTS=1` refuses to compile while
/// this is `true`.
pub fn embedded_roots_are_test_roots() -> bool {
    EMBEDDED.test_roots
}

/// The offline root keys the verifier trusts: one in use, one spare.
pub fn embedded_roots() -> &'static [ReleaseKey] {
    &EMBEDDED.roots
}
