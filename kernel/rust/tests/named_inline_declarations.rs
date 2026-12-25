//! A declaration named where another holds it is a resource of its module: a `!ref` and
//! `exports.resources` name it, and its name collides as any other does.

use std::path::PathBuf;

use serde_json::json;
use telo_kernel::Kernel;

fn fixture(name: &str) -> String {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name).join("telo.yaml").display().to_string()
}

#[test]
fn is_named_by_a_reference_and_exported() {
    let mut kernel = Kernel::new();
    kernel.load(&fixture("named-inline")).expect("manifest loads");
    assert_eq!(kernel.run_targets().expect("targets run"), vec![json!("first"), json!("second"), json!("exported")]);
}

#[test]
fn collides_with_another_resource_of_its_library() {
    let err = Kernel::new().load(&fixture("named-inline-duplicate")).expect_err("load must fail");
    assert_eq!(err.code, "ERR_DUPLICATE_RESOURCE", "{err}");
    assert_eq!(err.message, "Resource 'hello' is already registered");
}
