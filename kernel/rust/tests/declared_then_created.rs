//! Every module of a load is declared before anything is created, and every declaration a module
//! holds, written inline or not, is created.

use std::path::PathBuf;

use serde_json::json;
use telo_kernel::Kernel;

fn fixture(name: &str) -> String {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name).join("telo.yaml").display().to_string()
}

/// Neither the library nor the resource written before the reference can be created.
#[test]
fn refuses_an_unresolved_reference_before_the_first_creation() {
    let err = Kernel::new().load(&fixture("refusal-before-creation")).expect_err("load must fail");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert_eq!(
        err.message,
        "`Broken.Greet/later`: field `data.of` holds `!ref nowhere`, which names no module-level declaration, and this kernel resolves no name on demand"
    );
}

#[test]
fn creates_a_declaration_written_inline_under_the_name_its_place_gives_it() {
    let err = Kernel::new().load(&fixture("unnamed-inline-at-slot")).expect_err("load must fail");
    assert_eq!(err.code, "ERR_ROLE_UNSUPPORTED", "{err}");
    assert_eq!(
        err.message,
        "resource 'greeter_settings' has kind 'UnnamedInlineAtSlot.Settings', whose role 'Telo.Provider' this kernel does not host yet. It hosts Telo.Operation resources only; run it on the Node kernel."
    );
}

#[test]
fn a_boot_step_dispatches_the_declaration_it_holds() {
    let mut kernel = Kernel::new();
    kernel.load(&fixture("inline-boot-steps")).expect("manifest loads");
    assert_eq!(
        kernel.run_targets().expect("targets run"),
        [json!("a named step"), json!("an unnamed step"), json!("a named declaration"), json!("a reference to it")]
    );
}

/// A kind document or an import is one only as a document of its module; written at a slot of a
/// library, where the load's analysis does not judge it, it is refused rather than left out.
#[test]
fn refuses_a_kind_document_or_an_import_written_at_a_slot() {
    for (inline, name, kind) in
        [("{ kind: Telo.Definition, metadata: { name: Inner } }", "Inner", "Telo.Definition"), ("{ kind: Telo.Import, source: ./other }", "holder_next", "Telo.Import")]
    {
        let dir = tempfile::tempdir().expect("temp dir");
        std::fs::create_dir(dir.path().join("lib")).expect("create dir");
        let library = format!(
            "kind: Telo.Library\nmetadata: {{ name: Lib }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Holder }}\nextends: Telo.Operation\ncontrollers: [\"pkg:npm/unbuilt@1.0.0\"]\nschema:\n  type: object\n  properties:\n    next: {{ x-telo-ref: {{ kind: Telo.Operation, use: call }} }}\n---\nkind: Self.Holder\nmetadata: {{ name: holder }}\nnext: {inline}\n"
        );
        std::fs::write(dir.path().join("lib/telo.yaml"), library).expect("write manifest");
        let entry = dir.path().join("telo.yaml");
        std::fs::write(&entry, "kind: Telo.Application\nmetadata: { name: App }\nimports: { Lib: ./lib }\n").expect("write manifest");
        let err = Kernel::new().load(&entry.display().to_string()).expect_err("load must fail");
        assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
        assert_eq!(
            err.message,
            format!("resource '{name}' declares built-in kind '{kind}', which this kernel cannot instantiate as a standalone resource. Only `Telo.JsonSchema` used inline as a type is supported.")
        );
    }
}
