//! A kind whose union gives one property two eval modes is refused when it is registered, the named
//! shapes its schema reaches read. Mirrors `../../nodejs/tests/eval-mode-branch-conflict.test.ts`.

use telo_kernel::Kernel;

/// In a shape, where the load's analysis says nothing.
#[test]
fn refuses_a_kind_reaching_a_shape_that_gives_one_property_two() {
    let dir = tempfile::tempdir().expect("temp dir");
    let entry = dir.path().join("telo.yaml");
    let manifest = r#"
kind: Telo.Application
metadata: { name: App }
---
kind: Telo.JsonSchema
metadata: { name: Content }
schema:
  type: object
  properties:
    body:
      oneOf:
        - { type: object, properties: { text: { type: string, x-telo-eval: compile } } }
        - { type: object, properties: { text: { type: string } } }
---
kind: Telo.Definition
metadata: { name: Card }
extends: Telo.Operation
controllers: ["pkg:cargo/unbuilt?local_path=./unbuilt#Card"]
schema: { type: object, properties: { content: { $ref: telo://Self/Content } } }
"#;
    std::fs::write(&entry, manifest).expect("write manifest");
    let err = Kernel::new().load(&entry.display().to_string()).expect_err("the kind is refused");
    assert_eq!(err.code, "ERR_EVAL_MODE_BRANCH_CONFLICT", "{err}");
    assert_eq!(
        err.message,
        "Telo.Definition 'Card' reaches the named shape 'Content' (telo:App/Content), which declares a union at 'schema.properties.body' whose branches give 'text' two eval modes: oneOf[0] makes it evaluated at load (`x-telo-eval: compile`), and oneOf[1] makes it a literal (no `x-telo-eval`). Every branch is read at one path before a value picks one, so a property means the same in each: give it the same `x-telo-eval` in every branch declaring it, or another name where it means something else."
    );
}
