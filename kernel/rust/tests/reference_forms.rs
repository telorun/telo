//! A reference is told from an inline declaration by the resolved-reference
//! marker, never by a `name`: a resource of a kind declaring a `name` field is
//! accepted, while `{ kind, name }` at a reference slot, for a kind declaring
//! none, is the legacy object form of a reference — refused in the entry's own
//! module by the load's analysis, read as the reference it means in an imported
//! library.

use std::path::PathBuf;

use telo_kernel::{Kernel, KernelError};

fn fixture(name: &str) -> String {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
        .join("telo.yaml")
        .display()
        .to_string()
}

#[test]
fn runs_a_resource_whose_kind_declares_a_name_field() {
    let mut kernel = Kernel::new();
    kernel.load(&fixture("name-field")).expect("manifest loads");
    assert_eq!(kernel.run_targets().expect("targets run"), vec![serde_json::json!("named")]);
}

/// The entry's own reference forms are the load's analysis's: one
/// `ERR_MANIFEST_VALIDATION_FAILED` carrying each as `telo check` reports it.
fn refusal_findings(name: &str) -> Vec<(String, String)> {
    let err = Kernel::new().load(&fixture(name)).expect_err("load must fail");
    assert_eq!(err.code, "ERR_MANIFEST_VALIDATION_FAILED", "{err}");
    assert_eq!(err.message, "Manifest validation failed");
    err.diagnostics
        .iter()
        .map(|d| (d.code.clone().unwrap_or_default(), d.message.clone()))
        .collect()
}

#[test]
fn refuses_the_object_form_at_a_reference_slot() {
    assert_eq!(
        refusal_findings("object-reference-form"),
        [
            (
                "INVALID_REFERENCE_FORM".to_string(),
                "Self.Server (ObjectReferenceForm.Server)/server: object reference '{ kind, name }' at 'mounts[0].mount' is not supported; write it as '!ref usersApi'".to_string()
            ),
            // The form is read as the reference it means, which names nothing here.
            (
                "UNRESOLVED_REFERENCE".to_string(),
                "Self.Server (ObjectReferenceForm.Server)/server: reference at 'mounts[0].mount' → resource 'usersApi' not found".to_string()
            )
        ]
    );
}

#[test]
fn refuses_a_target_written_as_the_object_form() {
    assert_eq!(
        refusal_findings("bare-target-object-form"),
        [(
            "INVALID_REFERENCE_FORM".to_string(),
            "Telo.Application/BareTargetObjectForm: object reference '{ kind, name }' at 'targets[0]' is not supported; write it as '!ref greeter'".to_string()
        )]
    );
}

#[test]
fn reads_a_library_object_form_as_the_reference_it_means() {
    Kernel::new()
        .load(&fixture("library-object-form"))
        .expect("a library carrying the legacy form loads");
}

#[test]
fn refuses_a_library_marker_when_the_import_loads_it() {
    let err = Kernel::new()
        .load(&fixture("library-marker-form"))
        .expect_err("load must fail");
    assert_eq!(err.code, "ERR_INVALID_REFERENCE_FORM", "{err}");
    assert_eq!(
        err.message,
        "Self.Server (LibraryMarkerForm.Server)/server: '__ref' at 'mounts[0].mount' is not supported — it marks a reference the loader resolved; write a reference as '!ref usersApi'"
    );
}

/// The documents after `module` of a module whose resource `server`, holding `fields`, is of a kind
/// with slots declared under `allOf` and beside it, and `declared` besides.
fn serving(module: &str, declared: &str, fields: &str) -> String {
    let console = format!("{}/../../modules/console/rust", env!("CARGO_MANIFEST_DIR"));
    let kind = |name: &str, schema: &str| {
        format!("---\nkind: Telo.Definition\nmetadata: {{ name: {name} }}\nextends: Telo.Operation\ncontrollers: [\"pkg:cargo/telorun-console?local_path={console}#writeline_controller\"]\nschema: {schema}\n")
    };
    let slot = "{ x-telo-ref: { kind: Telo.Operation, use: call } }";
    let server = format!("{{ type: object, allOf: [{{ properties: {{ front: {slot} }} }}], properties: {{ back: {slot}, data: {{ type: object }}, {declared} }} }}");
    format!(
        "{module}{}{}{}---\nkind: Self.Api\nmetadata: {{ name: api }}\n---\nkind: Self.Server\nmetadata: {{ name: server }}\n{fields}\n",
        kind("Api", "{ type: object }"),
        kind("Named", "{ type: object, properties: { name: { type: string } } }"),
        kind("Server", &server)
    )
}

/// An application importing [`serving`] as a library.
fn load_library(declared: &str, fields: &str) -> Result<(), KernelError> {
    let dir = tempfile::tempdir().expect("temp dir");
    std::fs::create_dir(dir.path().join("lib")).expect("create dir");
    std::fs::write(dir.path().join("lib/telo.yaml"), serving("kind: Telo.Library\nmetadata: { name: Goods }\n", declared, fields)).expect("write manifest");
    let entry = dir.path().join("telo.yaml");
    std::fs::write(&entry, "kind: Telo.Application\nmetadata: { name: App }\nimports: { Lib: ./lib }\n").expect("write manifest");
    Kernel::new().load(&entry.display().to_string())
}

/// [`serving`] as the application loaded.
fn load_application(declared: &str, fields: &str) -> Result<(), KernelError> {
    let dir = tempfile::tempdir().expect("temp dir");
    let entry = dir.path().join("telo.yaml");
    std::fs::write(&entry, serving("kind: Telo.Application\nmetadata: { name: Goods }\n", declared, fields)).expect("write manifest");
    Kernel::new().load(&entry.display().to_string())
}

/// A slot under `allOf` is a slot, and plain data holding the key is none: the Node kernel's answer.
#[test]
fn refuses_each_marker_of_a_library_on_a_line_of_its_own() {
    let marker = "{ __ref: true, kind: Self.Api, name: api }";
    let err = load_library("", &format!("front: {marker}\nback: {marker}\ndata: {marker}")).expect_err("load must fail");
    assert_eq!(err.code, "ERR_INVALID_REFERENCE_FORM", "{err}");
    let mut lines: Vec<&str> = err.message.lines().collect();
    lines.sort();
    let refused = |slot: &str| {
        format!("Self.Server (Goods.Server)/server: '__ref' at '{slot}' is not supported — it marks a reference the loader resolved; write a reference as '!ref api'")
    };
    assert_eq!(lines, [refused("back"), refused("front")]);
}

/// Its kind points a field at the schema of a need type, which this kernel does not derive, so
/// where the resource holds references is not read, and the analysis says nothing of the entry's own.
/// The Node kernel reads each, and refuses every one of the entry's.
#[test]
fn refuses_a_form_where_its_slots_are_not_read() {
    for module in [load_library, load_application] {
        let load = |fields: &str| module("place: { x-telo-schema-from: Telo.DurableDirectory/properties/fields }", &format!("place: {{ path: /var/lib/acme }}\n{fields}"));
        for (field, form, value) in [("data", "{ kind, name }", "{ kind: Self.Api, name: api }"), ("front", "__ref", "{ __ref: true, kind: Self.Api, name: api }")] {
            let err = load(&format!("{field}: {value}")).expect_err("load must fail");
            assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
            assert_eq!(
                err.message,
                format!("`Self.Server (Goods.Server)/server`: field `{field}` holds `{form}`, which this kernel cannot tell from other data: that is told by the schema of a kind this kernel does not derive")
            );
        }
        // A kind declaring `name` is not told it holds `{ kind, name }`; the declaration is one this
        // kernel cannot draw out, so its holder is refused rather than created without it.
        let err = load("front: { kind: Self.Named, name: house }").expect_err("load must fail");
        assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
        assert_eq!(
            err.message,
            "`Self.Server (Goods.Server)/server`: this kernel cannot tell every declaration it holds or refers to: its kind's schema is one this kernel does not derive"
        );
    }
}
