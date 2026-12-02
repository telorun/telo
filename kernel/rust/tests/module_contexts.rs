//! A kind is resolved in the module context of the resource naming it, through that module's
//! own aliases, so what one import's kind means never depends on another import's.

use std::path::PathBuf;

use serde_json::json;
use telo_kernel::Kernel;

fn fixture(name: &str) -> String {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
        .join("telo.yaml")
        .display()
        .to_string()
}

/// Two libraries share one `metadata.name`: `A.client` takes an integer and dispatches the
/// line writer, which answers a non-text output with `""`; `B.client` takes text and dispatches
/// the plain writer, which answers it with itself. Either kind resolved through the other
/// import's module would refuse its input.
#[test]
fn two_modules_sharing_a_name_each_dispatch_their_own_kind() {
    let mut kernel = Kernel::new();
    kernel.load(&fixture("distinct-modules-one-name")).expect("manifest loads");
    let results = kernel.run_targets().expect("targets run");
    assert_eq!(results, vec![json!(""), json!("b")]);
}

/// One library imported at two isolated sites: each import's `Client` is the same definition,
/// with the same contract and controller.
#[test]
fn one_library_imported_twice_resolves_to_equal_definitions() {
    let mut kernel = Kernel::new();
    kernel.load(&fixture("same-library-twice")).expect("manifest loads");
    let results = kernel.run_targets().expect("targets run");
    assert_eq!(results, vec![json!(""), json!("")]);
}
