//! A resource's depth at creation is measured beside the values of it validated on their own.
//! Each answer is the Node kernel's, except where this kernel cannot tell which values those are.

use telo_kernel::{Kernel, KernelError};

/// A kind with a reference slot whose `inputs:` names `args`, a step body and a field of its
/// own, `extra` declared beside them, and the operation the slot and the steps call.
fn kinds(extra: &str) -> String {
    let controller = format!(
        "pkg:cargo/telorun-console?local_path={}/../../modules/console/rust#writeline_controller",
        env!("CARGO_MANIFEST_DIR")
    );
    format!(
        r##"---
kind: Telo.Definition
metadata: {{ name: Note }}
extends: Telo.Operation
controllers: ["{controller}"]
schema: {{ type: object }}
---
kind: Telo.Definition
metadata: {{ name: Parcel }}
extends: Telo.Operation
controllers: ["{controller}"]
schema:
  type: object
  properties:
    handler: {{ x-telo-ref: {{ kind: Telo.Operation, use: call, inputs: /args }} }}
    args: {{ type: object, default: {{}} }}
    steps: {{ type: array, items: {{ $ref: "telo://manifest#/$defs/Step" }} }}
    tree: {{}}
{extra}---
kind: Self.Note
metadata: {{ name: note }}
"##
    )
}

/// `levels` lists, one inside the other.
fn nested(levels: usize) -> String {
    format!("{}0{}", "[".repeat(levels), "]".repeat(levels))
}

const APP: &str = "kind: Telo.Application\nmetadata: { name: App, version: 1.0.0 }\n";
const PARCEL: &str = "---\nkind: Self.Parcel\nmetadata: { name: parcel }\n";

/// Creates every resource of the manifest in `files`' first entry.
fn create(files: &[(&str, String)]) -> Result<(), KernelError> {
    let dir = tempfile::tempdir().expect("temp dir");
    for (path, text) in files {
        let path = dir.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).expect("create dir");
        std::fs::write(path, text).expect("write manifest");
    }
    Kernel::new().load(&dir.path().join(files[0].0).display().to_string())
}

/// The map a slot's `inputs:` names and a step's, each 100 levels deep, so past the limit from
/// the resource's root.
#[test]
fn creates_a_resource_whose_argument_maps_reach_the_limit_on_their_own() {
    let body = format!(
        "handler: !ref note\nargs: {{ tree: {tree} }}\nsteps: [{{ name: post, invoke: !ref note, inputs: {{ tree: {tree} }} }}]\n",
        tree = nested(99)
    );
    create(&[("app/telo.yaml", format!("{APP}{}{PARCEL}{body}", kinds("")))]).expect("the resource is created");
}

/// In a library, whose resources the application's analysis does not judge.
#[test]
fn refuses_a_resource_nested_past_the_limit_outside_them() {
    let library = format!("kind: Telo.Library\nmetadata: {{ name: Goods, version: 1.0.0 }}\n{}{PARCEL}tree: {}\n", kinds(""), nested(100));
    let err = create(&[("app/telo.yaml", format!("{APP}imports: {{ Goods: ../lib }}\n")), ("lib/telo.yaml", library)]).expect_err("refused");
    assert_eq!(err.code, "ERR_SCHEMA_NESTING_EXCEEDED", "{err}");
    assert_eq!(
        err.message,
        "Self.Parcel (Goods.Parcel)/parcel: the resource cannot be validated — it is nested deeper than the 100 levels a validation follows: nest it less deeply."
    );
}

/// The kind points a field at the schema of a need type, which this kernel does not derive. The
/// Node kernel creates the resource.
#[test]
fn refuses_a_deep_resource_whose_own_values_it_cannot_find() {
    let kinds = kinds("    place: { x-telo-schema-from: Telo.DurableDirectory/properties/fields }\n");
    let body = format!("place: {{ path: /var/lib/acme }}\nhandler: {{ kind: Self.Note }}\nargs: {{ tree: {} }}\n", nested(99));
    let err = create(&[("app/telo.yaml", format!("{APP}{kinds}{PARCEL}{body}"))]).expect_err("refused");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert_eq!(
        err.message,
        "`Self.Parcel (App.Parcel)/parcel`: nests past the 100 levels a validation follows, and this kernel cannot tell which of its values are validated on their own: its kind's schema reaches a kind whose schema this kernel does not derive"
    );
}
