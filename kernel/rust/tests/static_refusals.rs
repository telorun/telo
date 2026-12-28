//! What no check-conformance row can hold: a refusal prints the diagnostics it carries, and a
//! construct only this kernel cannot read is its own refusal, ahead of every other.

use std::path::Path;

use telo_kernel::{Kernel, KernelError};

fn load(files: &[(&str, &str)]) -> (tempfile::TempDir, KernelError) {
    let dir = tempfile::tempdir().expect("temp dir");
    for (path, text) in files {
        let path = dir.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).expect("create dir");
        std::fs::write(path, text).expect("write manifest");
    }
    let entry = dir.path().join("app/telo.yaml");
    let err = Kernel::new().load(&entry.display().to_string()).expect_err("load must fail");
    assert_no_sentinel(&err);
    (dir, err)
}

/// A refusal that names a tagged marker object means one reached a stage that reads values.
fn assert_no_sentinel(err: &KernelError) {
    assert!(!err.to_string().contains("__tagged"), "a sentinel reached a value-reading stage: {err}");
}

fn source(dir: &Path, path: &str) -> String {
    dir.join(path).display().to_string()
}

/// The refusal names its cause wherever it is written, not its headline alone.
#[test]
fn a_refusal_prints_the_diagnostics_it_carries() {
    let (_dir, err) = load(&[
        ("app/telo.yaml", "kind: Telo.Application\nmetadata: { name: App }\nimports: { Lib: ../lib }\n"),
        (
            "lib/telo.yaml",
            "kind: Telo.Library\nmetadata: { name: CapLib }\n---\nkind: Telo.Definition\nmetadata: { name: Misplaced }\nextends: Telo.Template\n",
        ),
    ]);
    assert!(
        err.to_string().starts_with(
            "[ERR_MANIFEST_VALIDATION_FAILED] Manifest validation failed\n  [EXTENDS_NOT_DECLARABLE] Imported library 'CapLib'"
        ),
        "{err}"
    );
}

#[test]
fn a_construct_this_kernel_cannot_read_is_refused_first() {
    let (dir, err) = load(&[(
        "app/telo.yaml",
        "kind: Telo.Application\nmetadata: { name: App }\nname: 1\nname: 2\n---\nkind: Thing\nvalue: !cel \"1 + 1\"\n---\nkind: Thing\nvalue: !nope x\n",
    )]);
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert_eq!(
        err.message,
        format!(
            "'{}', document 3, line 10, column 14: unsupported YAML tag `!nope`; this kernel recognises: !cel, !include-bytes, !include-text, !interpolate, !literal, !module-path, !native-path, !path, !ref, !sql",
            source(dir.path(), "app/telo.yaml")
        )
    );
    assert!(err.diagnostics.is_empty());
}

/// A well-formed http(s) import reaches the transport this kernel lacks; only a malformed one
/// is refused before it, as no module reference.
#[test]
fn a_well_formed_https_import_is_still_a_construct_this_kernel_cannot_read() {
    let (_dir, err) = load(&[("app/telo.yaml", &app("imports: { Web: \"https://x.test/lib\" }\n"))]);
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert!(err.message.contains("import 'Web' resolves through a transport"), "{err}");
}

fn console() -> String {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../modules/console").display().to_string()
}

fn app(rest: &str) -> String {
    format!("kind: Telo.Application\nmetadata: {{ name: App }}\n{rest}")
}

const NO_ENGINE: &str = "and this kernel has no expression engine";

/// A resource holding `field`, of a kind that evaluates each field where the resource is created.
fn load_evaluated(field: &str) -> KernelError {
    let schema = "{ type: object, additionalProperties: false, properties: { text: { type: string, x-telo-eval: compile }, nested: { type: object, x-telo-eval: compile } } }";
    load(&[("app/telo.yaml", &thing_app(field)), ("lib/telo.yaml", &kind_library(schema))]).1
}

/// A resource is refused where it is created.
#[test]
fn a_resource_holding_an_expression_is_refused_at_creation() {
    let err = load_evaluated("text: !cel \"'x'\"");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert_eq!(err.message, format!("Lib.Thing/t: field `text` holds `!cel`, {NO_ENGINE}"));
}

/// A kind document is refused at registration, a schema keyword included.
#[test]
fn a_kind_document_holding_an_expression_is_refused_at_registration() {
    let (_dir, err) = load(&[
        ("app/telo.yaml", &app("imports: { Lib: ../lib }\n")),
        (
            "lib/telo.yaml",
            "kind: Telo.Library\nmetadata: { name: Lib }\n---\nkind: Telo.Definition\nmetadata: { name: Thing }\nextends: Telo.Operation\nschema:\n  type: object\n  properties:\n    a: { default: !interpolate \"p ${{ 1 }}\" }\n",
        ),
    ]);
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert_eq!(
        err.message,
        format!("Telo.Definition/Thing: field `schema.properties.a.default` holds `!interpolate`, {NO_ENGINE}")
    );
}

#[test]
fn a_module_doc_field_holding_an_expression_is_refused() {
    let (_dir, err) = load(&[("app/telo.yaml", &app("lang: !cel \"'en'\"\n"))]);
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert_eq!(err.message, format!("Telo.Application/App: field `lang` holds `!cel`, {NO_ENGINE}"));
}

#[test]
fn an_import_supplying_an_expression_is_refused() {
    let (_dir, err) = load(&[
        ("app/telo.yaml", &app("imports:\n  Lib: { source: ../lib, variables: { x: !sql \"SELECT ${{ 1 }}\" } }\n")),
        ("lib/telo.yaml", "kind: Telo.Library\nmetadata: { name: Lib }\n"),
    ]);
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert_eq!(
        err.message,
        format!("Telo.Application/App: field `imports.Lib.variables.x` holds `!sql`, {NO_ENGINE}")
    );
}

/// A target is consumed when it runs, so the load goes through and the run refuses.
#[test]
fn a_target_holding_an_expression_is_refused_when_it_runs() {
    let dir = tempfile::tempdir().expect("temp dir");
    let entry = dir.path().join("telo.yaml");
    std::fs::write(
        &entry,
        app(&format!(
            "imports: {{ Console: {} }}\ntargets:\n  - invoke: !ref Console.writeLine\n    inputs: {{ output: !cel \"'x'\" }}\n",
            console()
        )),
    )
    .expect("write manifest");
    let mut kernel = Kernel::new();
    kernel.load(&entry.display().to_string()).expect("the load consumes no target");
    let err = kernel.run_targets().expect_err("the target is refused");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert_eq!(
        err.message,
        format!("Telo.Application/App: field `targets[0].inputs.output` holds `!cel`, {NO_ENGINE}")
    );
}

/// The pass descends into every object under a consumed value, a nested declaration included.
#[test]
fn an_expression_inside_a_nested_declaration_is_refused_with_the_path_through_it() {
    let err = load_evaluated("nested: { kind: Lib.Thing, text: !cel \"'x'\" }");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert_eq!(err.message, format!("Lib.Thing/t: field `nested.text` holds `!cel`, {NO_ENGINE}"));
}

fn inline_input_type_library(default: &str) -> String {
    format!(
        "kind: Telo.Library\nmetadata: {{ name: Lib }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Thing }}\nextends: Telo.Operation\ncontrollers: [pkg:cargo/unbuilt-thing?local_path=./unbuilt#Thing]\ninputType:\n  kind: Telo.JsonSchema\n  schema:\n    type: object\n    properties:\n      a: {{ type: string, default: {default} }}\n"
    )
}

/// An inline `inputType` is a nested declaration whose schema default reaches a controller.
#[test]
fn an_expression_in_an_inline_input_type_default_is_refused() {
    let (_dir, err) = load(&[
        ("app/telo.yaml", &app("imports: { Lib: ../lib }\n")),
        ("lib/telo.yaml", &inline_input_type_library("!cel \"'x'\"")),
    ]);
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert_eq!(
        err.message,
        format!("Telo.Definition/Thing: field `inputType.schema.properties.a.default` holds `!cel`, {NO_ENGINE}")
    );
}

#[test]
fn a_literal_in_an_inline_input_type_default_is_resolved_not_refused() {
    let dir = tempfile::tempdir().expect("temp dir");
    for (path, text) in [
        ("app/telo.yaml", app("imports: { Lib: ../lib }\n")),
        ("lib/telo.yaml", inline_input_type_library("!literal \"${{ x }}\"")),
    ] {
        let path = dir.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).expect("create dir");
        std::fs::write(path, text).expect("write manifest");
    }
    Kernel::new().load(&dir.path().join("app/telo.yaml").display().to_string()).expect("the literal is text");
}

/// A tag without a hole is still an expression sentinel, not a plain value.
#[test]
fn a_hole_less_interpolate_or_sql_is_refused() {
    for tag in ["interpolate", "sql"] {
        let err = load_evaluated(&format!("text: !{tag} \"no holes\""));
        assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
        assert_eq!(err.message, format!("Lib.Thing/t: field `text` holds `!{tag}`, {NO_ENGINE}"));
    }
}

/// A source the engine cannot read is its own refusal, carrying the engine's message.
#[test]
fn an_unreadable_interpolation_is_refused_with_the_engines_message() {
    let err = load_evaluated("text: !interpolate \"a ${{ 1\"");
    assert_eq!(err.code, "ERR_MANIFEST_VALIDATION_FAILED", "{err}");
    assert!(err.message.contains("Lib.Thing/t: field `text`: "), "{err}");
    assert!(err.message.contains("!interpolate"), "{err}");
}

/// A target is consumed when it runs: `!literal` is its text.
#[test]
fn a_target_resolves_a_literal_when_it_runs() {
    let dir = tempfile::tempdir().expect("temp dir");
    let entry = dir.path().join("telo.yaml");
    std::fs::write(
        &entry,
        app(&format!(
            "imports: {{ Console: {} }}\ntargets:\n  - invoke: !ref Console.writeLine\n    inputs: {{ output: !literal \"costs ${{{{ 5 }}}}\" }}\n",
            console()
        )),
    )
    .expect("write manifest");
    let mut kernel = Kernel::new();
    kernel.load(&entry.display().to_string()).expect("the load consumes no target");
    let results = kernel.run_targets().expect("the targets run");
    assert_eq!(results, vec![serde_json::json!("costs ${{ 5 }}")]);
}

/// A file embed on the Application is never read: the load is refused, as Node's is.
#[test]
fn an_include_in_a_target_is_refused_at_load() {
    let (_dir, err) = load(&[
        ("app/note.txt", "from a file"),
        (
            "app/telo.yaml",
            &app(&format!(
                "imports: {{ Console: {} }}\ntargets:\n  - invoke: !ref Console.writeLine\n    inputs: {{ output: !include-text note.txt }}\n",
                console()
            )),
        ),
    ]);
    assert_eq!(err.code, "ERR_MANIFEST_VALIDATION_FAILED", "{err}");
    let found = err
        .diagnostics
        .iter()
        .find(|d| d.code.as_deref() == Some("INCLUDE_OUTSIDE_RESOURCE"))
        .expect("INCLUDE_OUTSIDE_RESOURCE");
    assert_eq!(found.data.as_ref().and_then(|d| d.path.as_deref()), Some("targets[0].inputs.output"));
    assert!(found.message.starts_with("Telo.Application/App: `!include-text note.txt` at 'targets[0].inputs.output' is never read"), "{err}");
}

/// A kind taking one string field, which no controller backs: a `!literal` that reached
/// schema validation as text passes it and fails later, one that stayed a marker fails it.
fn string_field_app(value: &str) -> String {
    app(&format!(
        "imports: {{ Lib: ../lib }}\n---\nkind: Lib.Thing\nmetadata: {{ name: t }}\ntext: {value}\n"
    ))
}

const THING_LIBRARY: &str = "kind: Telo.Library\nmetadata: { name: Lib }\nexports: { kinds: [Thing] }\n---\nkind: Telo.Definition\nmetadata: { name: Thing }\nextends: Telo.Operation\ncontrollers: [pkg:cargo/unbuilt-thing?local_path=./unbuilt#Thing]\nschema:\n  type: object\n  properties:\n    text: { type: string }\n  required: [text]\n  additionalProperties: false\n";

#[test]
fn a_literal_reaches_schema_validation_as_its_text() {
    let (_dir, err) = load(&[
        ("app/telo.yaml", &string_field_app("!literal \"${{ not an expression }}\"")),
        ("lib/telo.yaml", THING_LIBRARY),
    ]);
    assert_ne!(err.code, "ERR_MANIFEST_VALIDATION_FAILED", "{err}");
    let (_dir, err) = load(&[("app/telo.yaml", &string_field_app("7")), ("lib/telo.yaml", THING_LIBRARY)]);
    assert_refused_by_analysis(&err, "[SCHEMA_VIOLATION] Lib.Thing/t: /text must be string");
}

/// The one diagnostic an analysis refuses the load with, as `telo check` words it.
fn assert_refused_by_analysis(err: &KernelError, finding: &str) {
    assert_eq!(err.to_string(), format!("[ERR_MANIFEST_VALIDATION_FAILED] Manifest validation failed\n  {finding}"));
}

fn kind_library(schema: &str) -> String {
    format!("kind: Telo.Library\nmetadata: {{ name: Lib }}\nexports: {{ kinds: [Thing] }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Thing }}\nextends: Telo.Operation\ncontrollers: [pkg:cargo/unbuilt-thing?local_path=./unbuilt#Thing]\nschema: {schema}\n")
}

fn thing_app(fields: &str) -> String {
    app(&format!("imports: {{ Lib: ../lib }}\n---\nkind: Lib.Thing\nmetadata: {{ name: t }}\n{fields}\n"))
}

/// A value type's own refusal carries its own code, naming the field and the reason, never
/// the value.
#[test]
fn a_literal_its_value_type_refuses_carries_the_type_s_own_code() {
    let (_dir, err) = load(&[
        ("app/telo.yaml", &thing_app("url: not a url")),
        ("lib/telo.yaml", &kind_library("{ type: object, properties: { url: { type: string, x-telo-type: Telo.Url } } }")),
    ]);
    assert_refused_by_analysis(
        &err,
        "[URL_INVALID] Lib.Thing/t: /url is not a Telo.Url: it does not begin with a scheme ('postgres:', 'https:')",
    );
}

/// A failed union reports what the judge decides, as `telo check` does.
#[test]
fn a_union_the_value_matches_no_branch_of_reports_the_alternatives() {
    let (_dir, err) = load(&[
        ("app/telo.yaml", &thing_app("mode: 7")),
        ("lib/telo.yaml", &kind_library("{ type: object, properties: { mode: { anyOf: [{ type: string }, { type: boolean }] } } }")),
    ]);
    assert_refused_by_analysis(
        &err,
        "[SCHEMA_VIOLATION] Lib.Thing/t: /mode matches no alternative — expected a string, or a boolean",
    );
}

/// `format: path-template` is the path-template reader's verdict.
#[test]
fn a_path_naming_a_variable_twice_is_refused_by_its_format() {
    let (_dir, err) = load(&[
        ("app/telo.yaml", &thing_app("path: /x/{id}/{id}")),
        ("lib/telo.yaml", &kind_library("{ type: object, properties: { path: { type: string, format: path-template } } }")),
    ]);
    assert_refused_by_analysis(
        &err,
        "[SCHEMA_VIOLATION] Lib.Thing/t: /path must be a path-template: '{id}' appears twice — each variable names one segment at offset 8 of \"/x/{id}/{id}\"",
    );
}

/// A library's own string holding a `${{` no hole can be read out of is refused before
/// anything is created, at the import reaching the library.
#[test]
fn a_library_string_left_holding_an_interpolation_is_refused_at_its_import() {
    let (_dir, err) = load(&[
        ("app/telo.yaml", &string_field_app("ok")),
        (
            "lib/telo.yaml",
            &format!("{THING_LIBRARY}---\nkind: Self.Thing\nmetadata: {{ name: priced }}\ntext: \"costs ${{{{ 5\"\n"),
        ),
    ]);
    assert_eq!(
        err.to_string(),
        "[ERR_MANIFEST_VALIDATION_FAILED] Manifest validation failed\n  [UNTAGGED_INTERPOLATION] Telo.Import/Lib: the imported library 'Lib' holds a plain string with '${{' that no hole can be read out of (Self.Thing (Lib.Thing)/priced 'text'), so it fails to load with ERR_UNTAGGED_INTERPOLATION. It is the library's to fix; import a version that writes it as !interpolate or !literal."
    );
}

/// The text a `!literal` resolves to is the author's, never an untagged interpolation.
#[test]
fn a_literal_holding_an_interpolation_is_no_untagged_one() {
    let (_dir, err) = load(&[
        ("app/telo.yaml", &string_field_app("!literal \"costs ${{ 5\"")),
        ("lib/telo.yaml", THING_LIBRARY),
    ]);
    assert_ne!(err.code, "ERR_UNTAGGED_INTERPOLATION", "{err}");
}

/// A library exporting one name twice is refused where its export table is built, so its
/// importer is refused too; Node raises it inside its init-failure aggregate, which this kernel
/// does not build, so no check-conformance row can hold the run.
#[test]
fn a_library_exporting_one_name_twice_is_refused_at_its_import() {
    let (_dir, err) = load(&[
        ("app/telo.yaml", &app("imports: { Lib: ../lib }\n")),
        (
            "lib/telo.yaml",
            "kind: Telo.Library\nmetadata: { name: DupLib }\nexports: { kinds: [Shape, Shape] }\n---\nkind: Telo.Definition\nmetadata: { name: Shape }\nextends: Telo.Type\n",
        ),
    ]);
    assert_eq!(err.code, "ERR_EXPORT_KIND_DUPLICATE", "{err}");
    assert_eq!(
        err.message,
        "Library 'DupLib' exports.kinds[1]: 'Shape' exports the name 'Shape', which exports.kinds[0] ('Shape') already exports. An importer names a kind by its exported name alone, so each name is exported once — remove one of the two entries."
    );
}

/// A dependency's `passes` naming nothing its kind declares refuses the load at the import
/// reaching it, as `tests/check-run-agreement.yaml`'s `passesUnreachedAtRuntime` pins for the
/// Node kernel: every definition this kernel registers was judged by the load's analysis, so the
/// refusal is that analysis's, before any module is created.
#[test]
fn a_dependency_kind_passing_from_nowhere_is_refused_at_its_import() {
    let (_dir, err) = load(&[
        ("app/telo.yaml", "kind: Telo.Application\nmetadata: { name: PassesApp }\nimports: { Lib: ../lib }\n"),
        (
            "lib/telo.yaml",
            "kind: Telo.Library\nmetadata: { name: PassesLib }\nexports: { kinds: [Field, Form] }\n---\n\
             kind: Telo.Definition\nmetadata: { name: Field }\nextends: Telo.Type\n\
             inputType: { type: object, additionalProperties: false, properties: { model: { type: object } } }\n---\n\
             kind: Telo.Definition\nmetadata: { name: Form }\nextends: Telo.Type\n\
             schema:\n  type: object\n  additionalProperties: false\n  properties:\n\
             \x20   model: { x-telo-ref: { kind: Telo.Type, use: schema } }\n\
             \x20   fields: { type: array, items: { x-telo-ref: { kind: Self.Field, use: call, passes: { model: 2/modle } } } }\n",
        ),
    ]);
    assert_eq!(
        err.to_string(),
        "[ERR_MANIFEST_VALIDATION_FAILED] Manifest validation failed\n  [X_TELO_REF_INVALID_PASSES] Imported library 'PassesLib', \
         reached through import 'Lib': Telo.Definition 'Form': x-telo-ref at 'schema.properties.fields.items' declares \
         'passes.model: 2/modle', but '/modle' names nothing the schema declares 2 levels above the slot's value, so the call \
         would pass nothing."
    );
}

/// A name two `reexport: true` imports both bring is refused where the library's export table is
/// built, naming both owners; the app's load does not compute the library's own verdict.
#[test]
fn a_name_two_marked_imports_bring_is_refused_at_the_import() {
    let operation = |module: &str| {
        format!("kind: Telo.Library\nmetadata: {{ name: {module} }}\nexports: {{ kinds: [Submit] }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Submit }}\nextends: Telo.Operation\ncontrollers: [pkg:cargo/unbuilt-submit?local_path=./unbuilt#Submit]\n")
    };
    let (_dir, err) = load(&[
        ("app/telo.yaml", &app("imports: { Lib: ../lib }\n")),
        (
            "lib/telo.yaml",
            "kind: Telo.Library\nmetadata: { name: Relays }\nimports:\n  Jobs: { source: ../jobs, reexport: true }\n  Outbox: { source: ../outbox, reexport: true }\n---\nkind: Telo.Definition\nmetadata: { name: Relay }\nextends: Telo.Operation\ncontrollers: [pkg:cargo/unbuilt-relay?local_path=./unbuilt#Relay]\nschema:\n  type: object\n  properties:\n    queued: { x-telo-ref: { kind: Jobs.Submit, use: call } }\n    logged: { x-telo-ref: { kind: Outbox.Submit, use: call } }\n",
        ),
        ("jobs/telo.yaml", &operation("AcmeJobs")),
        ("outbox/telo.yaml", &operation("AcmeOutbox")),
    ]);
    assert_eq!(err.code, "ERR_EXPORT_KIND_DUPLICATE", "{err}");
    assert_eq!(
        err.message,
        "Library 'Relays' imports.Outbox: 'Submit' is re-exported from both AcmeJobs (import Jobs) and AcmeOutbox (import Outbox). An importer names a kind by its exported name alone, so each name is exported once — remove 'reexport: true' from one of the imports, or rename one of the two."
    );
}

/// An instance or shape a `reexport: true` import brings is refused as a written resource
/// re-export is: this kernel re-exports no instance.
#[test]
fn an_instance_a_marked_import_brings_is_a_construct_this_kernel_cannot_read() {
    let (dir, err) = load(&[
        ("app/telo.yaml", &app("imports: { Lib: ../lib }\n")),
        (
            "lib/telo.yaml",
            "kind: Telo.Library\nmetadata: { name: Senders }\nimports: { Store: { source: ../store, reexport: true } }\n---\nkind: Telo.Definition\nmetadata: { name: Sender }\nextends: Telo.Operation\ncontrollers: [pkg:cargo/unbuilt-sender?local_path=./unbuilt#Sender]\ninputType: !ref Store.item\n",
        ),
        (
            "store/telo.yaml",
            &format!(
                "kind: Telo.Library\nmetadata: {{ name: AcmeStore }}\nexports: {{ resources: [item] }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Item }}\nextends: Telo.Operation\ncontrollers: [pkg:cargo/telorun-console?local_path={}/rust#writeline_controller]\n---\nkind: Self.Item\nmetadata: {{ name: item }}\n",
                console()
            ),
        ),
    ]);
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert_eq!(
        err.message,
        format!(
            "'{}' re-exports resource 'Store.item' through `reexport: true` on import 'Store'; this kernel does not implement re-export yet",
            source(dir.path(), "lib/telo.yaml")
        )
    );
}

/// Metrics are not implemented here: an application listing a metric sink would run with every
/// point it asked for silently absent, so the block is refused, and so is a metric sink declared
/// without it. Node runs both, so no check-conformance row can hold either.
#[test]
fn an_application_exporting_metrics_is_refused() {
    let (dir, err) = load(&[(
        "app/telo.yaml",
        &app("metrics:\n  sinks:\n    - { kind: Telo.LogMetricSink, interval: 10s }\n"),
    )]);
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert_eq!(
        err.message,
        format!(
            "'{}' declares `metrics:`; this kernel does not implement exporting metrics yet",
            source(dir.path(), "app/telo.yaml")
        )
    );
}

#[test]
fn a_metric_sink_is_refused() {
    let (_dir, err) = load(&[(
        "app/telo.yaml",
        &app("---\nkind: Telo.LogMetricSink\nmetadata: { name: metricLog }\n"),
    )]);
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert!(err.message.contains("'Telo.LogMetricSink'"), "{err}");
}

const MIGRATING_LIBRARY: &str = "kind: Telo.Library\nmetadata: { name: Lib }\nexports: { kinds: [Thing] }\nmigrations:\n  LIB_OLD_RENAMED:\n    reason: Renamed.\n    rules:\n      - { rewrite: Self.Thing, match: { type: object, required: [old] }, move: { /old: /new } }\n---\nkind: Telo.Definition\nmetadata: { name: Thing }\nextends: Telo.Operation\ncontrollers: [pkg:cargo/unbuilt-thing?local_path=./unbuilt#Thing]\nschema: { type: object, properties: { new: { type: string } } }\n";

/// A library migration this kernel does not apply is refused before any resource is created,
/// where a node may be its candidate.
#[test]
fn a_library_migration_that_may_apply_is_refused_at_load() {
    let (dir, err) = load(&[
        ("app/telo.yaml", &app("imports: { Lib: ../lib }\n---\nkind: Lib.Thing\nmetadata: { name: thing }\nold: x\n")),
        ("lib/telo.yaml", MIGRATING_LIBRARY),
    ]);
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    let entry = source(dir.path(), "app/telo.yaml");
    assert_eq!(
        err.message,
        format!(
            "'{entry}', imports.Lib: Lib ({}) declares the manifest migration LIB_OLD_RENAMED, which may apply at {entry}:5:1, and this build does not apply library migrations",
            source(dir.path(), "lib")
        )
    );
}

#[test]
fn a_node_no_rule_may_rewrite_is_not_refused_for_the_library() {
    let dir = tempfile::tempdir().expect("temp dir");
    for (path, text) in [
        ("app/telo.yaml", app("imports: { Lib: ../lib }\n---\nkind: Other.Gadget\nmetadata: { name: other }\nold: x\n")),
        ("lib/telo.yaml", MIGRATING_LIBRARY.to_string()),
    ] {
        let path = dir.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).expect("create dir");
        std::fs::write(path, text).expect("write manifest");
    }
    let err = Kernel::new().load(&dir.path().join("app/telo.yaml").display().to_string()).expect_err("Other names no import");
    assert_ne!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
}

/// A `!ref` to the module's own name names its module document, which is no kind a target takes:
/// the load's analysis refuses it where it is written.
#[test]
fn a_reference_to_the_module_itself_is_refused() {
    let (_, err) = load(&[("app/telo.yaml", "kind: Telo.Application\nmetadata: { name: App }\ntargets: [!ref App]\n")]);
    assert_eq!(err.code, "ERR_MANIFEST_VALIDATION_FAILED", "{err}");
    let mismatch = err.diagnostics.iter().find(|d| d.code.as_deref() == Some("REFERENCE_KIND_MISMATCH")).expect("the mismatch is reported");
    assert_eq!(mismatch.data.as_ref().and_then(|data| data.path.as_deref()), Some("targets[0]"));
    assert_eq!(
        mismatch.message,
        "Telo.Application/App: reference at 'targets[0]' → 'Telo.Application' extends 'Telo.Template', not 'Telo.Executable' or 'Telo.Service' — 'Telo.Executable' takes a 'Telo.Operation' or a 'Telo.Task'"
    );
}
