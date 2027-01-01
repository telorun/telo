//! Each module is created along the order the Node kernel computes for it, and what that order cannot
//! decide is refused.

use telo_kernel::{Kernel, KernelError};

/// Loads the application of `files`, by path and text.
fn load(files: &[(&str, &str)]) -> Result<(), KernelError> {
    let dir = tempfile::tempdir().expect("temp dir");
    for (path, text) in files {
        let path = dir.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).expect("create dir");
        std::fs::write(path, text).expect("write manifest");
    }
    Kernel::new().load(&dir.path().join("app/telo.yaml").display().to_string())
}

fn assert_refused(files: &[(&str, &str)], code: &str, message: &str) {
    let err = load(files).expect_err("the load is refused");
    assert_eq!((err.code.as_str(), err.message.as_str()), (code, message));
}

/// A kind of operation holding another at `next`, whose controller the text leaves to be written in:
/// `<Module>.<Kind>`, between angle brackets.
macro_rules! kind {
    ($module:literal, $name:literal) => {
        concat!(
            "---\nkind: Telo.Definition\nmetadata: { name: ", $name, " }\nextends: Telo.Operation\ncontrollers: [\"<", $module, ".", $name, ">\"]\n",
            "schema: { type: object, properties: { next: { x-telo-ref: { kind: Telo.Operation, use: dependency } } } }\n"
        )
    };
}

const CHAIN: &str = concat!(
    "kind: Telo.Application\nmetadata: { name: App }\n",
    kind!("App", "First"), kind!("App", "Second"), kind!("App", "Third"),
    "---\nkind: Self.First\nmetadata: { name: first }\nnext: !ref second\n",
    "---\nkind: Self.Second\nmetadata: { name: second }\nnext: !ref third\n",
    "---\nkind: Self.Third\nmetadata: { name: third }\n",
);

const BESIDE_A_LIBRARY: &str = concat!(
    "kind: Telo.Application\nmetadata: { name: App }\n",
    kind!("App", "Own"),
    "---\nkind: Self.Own\nmetadata: { name: own }\n",
    "---\nkind: Telo.Import\nmetadata: { name: Store }\nsource: ../store\n",
);

const TWO_LIBRARIES: &str = "kind: Telo.Application\nmetadata: { name: App }\nimports: { Store: ../store, Shop: ../shop }\n";

const SHARING_A_NAME: &str = concat!(
    "kind: Telo.Application\nmetadata: { name: App }\nimports: { Store: ../store }\n",
    kind!("App", "Holder"), kind!("App", "Borrower"), kind!("App", "Db"),
    "---\nkind: Self.Holder\nmetadata: { name: holder }\nnext: !ref db\n",
    "---\nkind: Self.Borrower\nmetadata: { name: borrower }\nnext: !ref Store.db\n",
    "---\nkind: Self.Db\nmetadata: { name: db }\n",
);

const STORE: &str = concat!(
    "kind: Telo.Library\nmetadata: { name: Store }\nexports: { resources: [db] }\n",
    kind!("Store", "Db"), kind!("Store", "Base"),
    "---\nkind: Self.Db\nmetadata: { name: db }\nnext: !ref base\n",
    "---\nkind: Self.Base\nmetadata: { name: base }\n",
);

const SHOP: &str = concat!("kind: Telo.Library\nmetadata: { name: Shop }\n", kind!("Shop", "Till"), "---\nkind: Self.Till\nmetadata: { name: till }\n");

/// Each resource is of a kind of its own, which a failure to create it names. Every order is the one
/// Node's `prepare` answers for the module, a library's standing where its import does: with the
/// controllers of the kinds before one buildable and no other, that one is what fails.
#[test]
fn creates_every_resource_in_the_order_node_computes() {
    let console = format!("pkg:cargo/telorun-console?local_path={}/../../modules/console/rust#writeline_controller", env!("CARGO_MANIFEST_DIR"));
    let cases: [(&str, &[&str]); 4] = [
        (CHAIN, &["App.Third", "App.Second", "App.First"]),
        (BESIDE_A_LIBRARY, &["Store.Base", "Store.Db", "App.Own"]),
        (TWO_LIBRARIES, &["Store.Base", "Store.Db", "Shop.Till"]),
        (SHARING_A_NAME, &["Store.Base", "Store.Db", "App.Db", "App.Borrower", "App.Holder"]),
    ];
    for (app, order) in cases {
        for (place, kind) in order.iter().enumerate() {
            let controlled = |text: &str| {
                order.iter().enumerate().fold(text.to_string(), |text, (at, kind)| {
                    let controller = if at < place { console.as_str() } else { "pkg:npm/unbuilt?local_path=./unbuilt#Unbuilt" };
                    text.replace(&format!("<{kind}>"), controller)
                })
            };
            let err = load(&[("app/telo.yaml", &controlled(app)), ("store/telo.yaml", &controlled(STORE)), ("shop/telo.yaml", &controlled(SHOP))])
                .expect_err("one kind cannot be built");
            assert_eq!(err.code, "ERR_CONTROLLER_NOT_FOUND", "{err}");
            assert!(err.message.starts_with(&format!("kind '{kind}': ")), "{order:?}, {kind}: {err}");
        }
    }
}

/// `Link` is read whole; `Placed` takes a field's schema from a need type's, which this kernel does not
/// derive, so what a resource of it refers to is not. Neither can be built.
const KINDS: &str = "---
kind: Telo.Definition
metadata: { name: Link }
extends: Telo.Operation
controllers: [\"pkg:npm/unbuilt?local_path=./unbuilt#Unbuilt\"]
schema: { type: object, properties: { next: { x-telo-ref: { kind: Telo.Operation, use: dependency } } } }
---
kind: Telo.Definition
metadata: { name: Placed }
extends: Telo.Operation
controllers: [\"pkg:npm/unbuilt?local_path=./unbuilt#Unbuilt\"]
schema:
  type: object
  additionalProperties: false
  properties:
    next: { x-telo-ref: { kind: Telo.Operation, use: dependency } }
    place: { x-telo-schema-from: Telo.DurableDirectory/properties/fields }
    size: { type: integer }
";

const APP: &str = "kind: Telo.Application\nmetadata: { name: App }\n";
const IMPORTING: &str = "kind: Telo.Application\nmetadata: { name: App }\nimports: { Lib: ../lib }\n";
const LIB: &str = "kind: Telo.Library\nmetadata: { name: Goods }\nexports: { resources: [holder] }\n";
const LOOP: &str = "---\nkind: Self.Link\nmetadata: { name: one }\nnext: !ref two\n---\nkind: Self.Link\nmetadata: { name: two }\nnext: !ref one\n";
/// Holds a declaration of its own, which is not drawn out of it.
const HOLDER: &str = "---\nkind: Self.Placed\nmetadata: { name: holder }\nplace: { path: /var/lib/acme }\nnext: { kind: Self.Link, metadata: { name: held } }\n";

const UNSUPPORTED: &str = "ERR_UNSUPPORTED_MANIFEST_FEATURE";

/// A library's own loop, which the application's analysis does not judge, and an application's, where
/// a library declares what is not read: that analysis is then silent.
#[test]
fn refuses_declarations_that_wait_for_each_other() {
    let found = "Circular dependency detected:\n  Self.Link \"one\"\n    \u{2192} Self.Link \"two\"\n    \u{2192} Self.Link \"one\"";
    let library = format!("kind: Telo.Library\nmetadata: {{ name: Goods }}\n{KINDS}{LOOP}");
    let in_library = format!("Circular dependency in imported library 'Goods': {found}");
    assert_refused(&[("app/telo.yaml", IMPORTING), ("lib/telo.yaml", &library)], "ERR_CIRCULAR_DEPENDENCY", &in_library);
    let application = format!("{IMPORTING}{KINDS}{LOOP}");
    assert_refused(&[("app/telo.yaml", &application), ("lib/telo.yaml", &format!("{LIB}{KINDS}{HOLDER}"))], "ERR_CIRCULAR_DEPENDENCY", found);
}

/// Its kind's schema judges it first; what stands before it is created first, unless what is read
/// already loops.
#[test]
fn refuses_a_resource_whose_references_are_not_all_read_where_it_is_created() {
    let refused = |kind: &str| format!("`{kind}/holder`: this kernel cannot tell every declaration it holds or refers to: its kind's schema is one this kernel does not derive");
    assert_refused(&[("app/telo.yaml", &format!("{APP}{KINDS}{HOLDER}"))], UNSUPPORTED, &refused("Self.Placed (App.Placed)"));

    let library = |documents: &str| load(&[("app/telo.yaml", IMPORTING), ("lib/telo.yaml", &format!("{LIB}{KINDS}{documents}"))]).expect_err("refused");
    assert_eq!(library(&format!("{HOLDER}size: none\n")).code, "ERR_RESOURCE_SCHEMA_VALIDATION_FAILED");
    let earlier = "---\nkind: Self.Link\nmetadata: { name: earlier }\n";
    assert_eq!(library(&format!("{earlier}{HOLDER}")).code, "ERR_CONTROLLER_NOT_FOUND");
    let looping = library(&format!("{earlier}{LOOP}{HOLDER}"));
    assert_eq!((looping.code.as_str(), looping.message), (UNSUPPORTED, refused("Self.Placed (Goods.Placed)")));
}

/// A library one of whose references its own check refuses is created as written, and what a holder
/// there declares inline would still be left uncreated.
#[test]
fn refuses_such_a_resource_in_a_library_created_as_written() {
    // `Taking` holds a `Link` alone, and `holder` is a `Placed`.
    let mismatched = concat!(
        "---\nkind: Telo.Definition\nmetadata: { name: Taking }\nextends: Telo.Operation\n",
        "controllers: [\"pkg:npm/unbuilt?local_path=./unbuilt#Unbuilt\"]\n",
        "schema: { type: object, properties: { link: { x-telo-ref: { kind: Self.Link, use: dependency } } } }\n",
        "---\nkind: Self.Taking\nmetadata: { name: taking }\nlink: !ref holder\n",
    );
    assert_refused(
        &[("app/telo.yaml", IMPORTING), ("lib/telo.yaml", &format!("{LIB}{KINDS}{HOLDER}{mismatched}"))],
        UNSUPPORTED,
        "`Self.Placed (Goods.Placed)/holder`: this kernel cannot tell every declaration it holds or refers to: its kind's schema is one this kernel does not derive",
    );
}

/// The module document is created by no step of its own: it is refused before anything is.
#[test]
fn refuses_a_boot_step_naming_what_no_declaration_read_declares() {
    let application = format!("{APP}targets: [{{ name: start, invoke: !ref held }}]\n{KINDS}---\nkind: Self.Link\nmetadata: {{ name: earlier }}\n{HOLDER}");
    assert_refused(
        &[("app/telo.yaml", &application)],
        UNSUPPORTED,
        "`Telo.Application/App`: this kernel cannot tell every declaration it holds or refers to: it names what a declaration this kernel does not read may declare",
    );
}
