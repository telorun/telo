//! A library marking its contract's import `reexport: true` re-exports the operations its kinds
//! take, so an application importing the backend alone declares one under the backend's alias.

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

/// `Memory.Put` is the contract's own `Put`: its contract and controller dispatch the target.
#[test]
fn a_re_exported_kind_resolves_to_its_owners_definition() {
    let mut kernel = Kernel::new();
    kernel.load(&fixture("reexport")).expect("manifest loads");
    let results = kernel.run_targets().expect("targets run");
    assert_eq!(results, vec![json!("Stored through the backend's alias")]);
}
