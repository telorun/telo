//! A `!ref` at a field no slot types, which the analysis does not judge. The Node kernel hands its
//! holder the reference, resolved or not, and runs each manifest here.

use serde_json::json;
use telo_kernel::{Kernel, KernelError};

/// A kind whose `data` is free-form, its controller writing a line.
fn note_kind() -> String {
    let console = format!("{}/../../modules/console/rust", env!("CARGO_MANIFEST_DIR"));
    format!(
        "---\nkind: Telo.Definition\nmetadata: {{ name: Note }}\nextends: Telo.Operation\ncontrollers: [\"pkg:cargo/telorun-console?local_path={console}#writeline_controller\"]\nschema: {{ type: object, properties: {{ data: {{ type: object }} }} }}\n"
    )
}

/// `module`, a module document, with a resource `note` whose `data` holds `reference`.
fn holding(module: &str, reference: &str) -> String {
    format!("{module}{}---\nkind: Self.Note\nmetadata: {{ name: note }}\ndata: {{ of: !ref {reference} }}\n", note_kind())
}

fn app(rest: &str) -> String {
    format!("kind: Telo.Application\nmetadata: {{ name: App }}\n{rest}")
}

fn library(name: &str, rest: &str) -> String {
    format!("kind: Telo.Library\nmetadata: {{ name: {name} }}\n{rest}")
}

/// An application invoking the `note` of a library importing `Deps`, `reference` in its `data`.
fn through_a_library(reference: &str, deps_exports: &str) -> Vec<(&'static str, String)> {
    let deps = format!(
        "{}{}---\nkind: Self.Note\nmetadata: {{ name: shown }}\n---\nkind: Self.Note\nmetadata: {{ name: also }}\n---\nkind: Self.Note\nmetadata: {{ name: hidden }}\n",
        library("Deps", deps_exports),
        note_kind()
    );
    vec![
        ("app/telo.yaml", app("imports: { Lib: ../lib }\ntargets: [{ invoke: !ref Lib.note, inputs: { output: ran } }]\n")),
        ("lib/telo.yaml", holding(&library("Notes", "imports: { Dep: ../deps }\nexports: { resources: [note] }\n"), reference)),
        ("deps/telo.yaml", deps),
    ]
}

/// Loads the first of `files` and runs its targets.
fn run(files: &[(&str, String)]) -> Result<Vec<serde_json::Value>, KernelError> {
    let dir = tempfile::tempdir().expect("temp dir");
    for (path, text) in files {
        let path = dir.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).expect("create dir");
        std::fs::write(path, text).expect("write manifest");
    }
    let mut kernel = Kernel::new();
    kernel.load(&dir.path().join(files[0].0).display().to_string())?;
    kernel.run_targets()
}

fn assert_refused(files: &[(&str, String)], message: &str) {
    let err = run(files).expect_err("refused");
    assert_eq!((err.code.as_str(), err.message.as_str()), ("ERR_UNSUPPORTED_MANIFEST_FEATURE", message));
}

/// The module's own name resolves to its module document, handed on as any resolved reference is.
#[test]
fn a_field_naming_its_own_module_loads_and_runs() {
    let root = holding(&app("targets: [{ invoke: !ref note, inputs: { output: ran } }]\n"), "App");
    assert_eq!(run(&[("app/telo.yaml", root)]).expect("the application runs"), [json!("ran")]);
    assert_eq!(run(&through_a_library("Notes", "")).expect("the library loads"), [json!("ran")]);
}

#[test]
fn a_name_the_entry_does_not_declare_is_refused_where_its_holder_is_created() {
    assert_refused(
        &[("app/telo.yaml", holding(&app(""), "nowhere"))],
        "`Self.Note (App.Note)/note`: field `data.of` holds `!ref nowhere`, which names no module-level declaration, and this kernel resolves no name on demand",
    );
}

#[test]
fn a_name_a_library_does_not_reach_is_refused_naming_what_is_missing() {
    let exports = "exports: { resources: [shown, also] }\n";
    let refused = [
        ("Self.nowhere", exports, "which names no module-level declaration"),
        ("Dep.hidden", exports, "which import 'Dep' does not export (it exports: also, shown)"),
        ("Dep.hidden", "", "which import 'Dep' does not export (it exports: (nothing))"),
        ("Absent.note", exports, "whose alias 'Absent' names no import of this module"),
    ];
    for (reference, exports, missing) in refused {
        assert_refused(
            &through_a_library(reference, exports),
            &format!("`Self.Note (Notes.Note)/note`: field `data.of` holds `!ref {reference}`, {missing}, and this kernel resolves no name on demand"),
        );
    }
}

/// A kind's contract is no field of a resource: read when one of the kind is created, whatever the
/// reference names. The Node kernel runs the application, whose shape is declared, written inline
/// at a slot, and refuses only a name nothing declares.
#[test]
fn a_contract_naming_a_shape_is_refused_naming_its_kind_and_field() {
    for field in ["inputType", "outputType"] {
        let shape = "of: { kind: Telo.JsonSchema, metadata: { name: Line }, schema: { type: object } }";
        let slot = "of: { x-telo-ref: { kind: Telo.Type, use: schema } }";
        let entry = holding(&app(""), "note")
            .replace("data: { of: !ref note }", shape)
            .replace("data: { type: object }", slot)
            .replace("extends: Telo.Operation\n", &format!("extends: Telo.Operation\n{field}: !ref Line\n"));
        assert_refused(
            &[("app/telo.yaml", entry)],
            &format!("`Telo.Definition/Note`: field `{field}` holds `!ref Line`, which this kernel cannot resolve: it has no type registry yet"),
        );
    }
}

/// A boot entry is consumed when it runs, so its load goes through.
#[test]
fn a_name_a_boot_entry_passes_is_refused_when_the_entry_runs() {
    let dir = tempfile::tempdir().expect("temp dir");
    let entry = dir.path().join("telo.yaml");
    std::fs::write(&entry, holding(&app("targets: [{ invoke: !ref note, inputs: { output: !ref nowhere } }]\n"), "App")).expect("write manifest");
    let mut kernel = Kernel::new();
    kernel.load(&entry.display().to_string()).expect("the load consumes no target");
    let err = kernel.run_targets().expect_err("the entry is refused");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert_eq!(
        err.message,
        "`Telo.Application/App`: field `targets[0].inputs.output` holds `!ref nowhere`, which names no module-level declaration, and this kernel resolves no name on demand"
    );
}
