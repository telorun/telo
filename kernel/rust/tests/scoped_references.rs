//! A `!ref` is read where it is written: through the execution scopes of the
//! declarations enclosing it, innermost out, then the module.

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

#[test]
fn resolves_a_name_its_enclosing_scope_declares() {
    let mut kernel = Kernel::new();
    kernel.load(&fixture("scoped-reference")).expect("manifest loads");
    assert_eq!(kernel.run_targets().expect("targets run"), vec![json!("scoped")]);
}

/// The application and the library it imports each read a name through the scope a library
/// kind declares, both against the load's one registration.
#[test]
fn resolves_a_scoped_name_in_each_module_of_one_load() {
    let mut kernel = Kernel::new();
    kernel.load(&fixture("scoped-reference-across-modules")).expect("manifest loads");
    assert_eq!(kernel.run_targets().expect("targets run"), vec![json!("across")]);
}

/// An inline declaration holding a `!ref` at a slot whose union also takes a string: the value
/// is judged with the `!ref` kept as written, so the holder's references resolve.
#[test]
fn resolves_the_references_of_a_holder_whose_inline_value_holds_a_reference() {
    let mut kernel = Kernel::new();
    kernel.load(&fixture("inline-reference-at-union-slot")).expect("manifest loads");
    assert_eq!(kernel.run_targets().expect("targets run"), vec![json!("resolved")]);
}

/// An inline value holding an expression leaves the references beside it resolved; the holder
/// is refused when it is created.
#[test]
fn refuses_an_expression_in_an_inline_value_when_its_holder_is_created() {
    let err = Kernel::new().load(&fixture("inline-expression-at-slot")).expect_err("load must fail");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert_eq!(err.message, "Self.Holder/holder: field `target.weight` holds `!cel`, and this kernel has no expression engine");
}

/// Beneath a declaration whose reach is not read, a scope it declares could shadow any
/// name, so the name is left unresolved and the load refuses it, naming why.
#[test]
fn refuses_a_name_beneath_a_declaration_whose_scopes_are_not_read() {
    let err = Kernel::new().load(&fixture("unread-reference-reach")).expect_err("load must fail");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert_eq!(
        err.message,
        "`Self.Holder (UnreadReferenceReach.Holder)/holder`: field `source.metadata.note` holds `!ref greeter`, which this kernel cannot resolve: a declaration enclosing it is of a kind whose schema this kernel does not derive, so the scopes it may declare are not read"
    );
}

/// A name a `Telo.Import` declared as a scope member exports is not resolved by this kernel.
#[test]
fn refuses_a_name_a_scoped_import_exports() {
    let err = Kernel::new().load(&fixture("scoped-import-reference")).expect_err("load must fail");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert_eq!(
        err.message,
        "`Self.Holder (ScopedImportReference.Holder)/holder`: field `then` holds `!ref Inner.greeter`, which this kernel cannot resolve: it names a `Telo.Import` declared as a scope member, whose exports this kernel does not resolve"
    );
}

/// A scoped `Telo.Import` whose source is missing refuses the load at the member, as `telo check` reports it.
#[test]
fn refuses_a_scoped_import_whose_source_is_missing() {
    let err = Kernel::new().load(&fixture("scoped-import-missing")).expect_err("load must fail");
    assert_eq!(err.code, "ERR_IMPORT_UNRESOLVED", "{err}");
    let [finding] = err.diagnostics.as_slice() else { panic!("one finding: {err}") };
    assert_eq!(finding.code.as_deref(), Some("IMPORT_UNRESOLVED"));
    let data = finding.data.as_ref().expect("located finding");
    assert_eq!(data.path.as_deref(), Some("with[0]"));
    assert_eq!(data.resource.as_ref().map(|resource| resource.name.as_str()), Some("holder"));
}
