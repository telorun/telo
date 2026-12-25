//! An `oci://` import resolved by the kernel: from its published layers, and from the
//! workspace manifest cache both kernels share.

mod support;

use std::fs;

use sha2::{Digest, Sha256};
use support::{regular, tar_gz, Layer, TestRegistry, LEGACY_LAYER};
use telo_analyzer::artifact_selector::PlatformAxis;
use telo_analyzer::sources::integrity::sha256_base64url;
use telo_kernel::bundle::files_integrity::compute_files_integrity;
use telo_kernel::Kernel;

const EMBEDDING_LIBRARY: &str = "kind: Telo.Library\nmetadata:\n  name: Lib\n  version: 1.0.0\n";
const EMBEDDING_DEFINITION: &str =
    "---\nkind: Telo.Definition\nmetadata:\n  name: Thing\n  description: !include-text NOTICE.txt\nextends: Telo.Operation\ncontrollers: [pkg:cargo/unbuilt-thing?local_path=./unbuilt#Thing]\n";

fn app_importing(dir: &std::path::Path, source: &str) -> std::path::PathBuf {
    let app = dir.join("telo.yaml");
    fs::write(&app, format!("kind: Telo.Application\nmetadata:\n  name: App\nimports:\n  Lib: {source}\n")).unwrap();
    app
}

/// An embed in an imported module reads the file out of the module's own layers,
/// materialized for it, not beside the manifest's registry ref.
#[test]
fn resolves_an_embed_of_an_imported_module_from_its_layers() {
    let registry = TestRegistry::start(false);
    let published = registry.publish(
        "acme/lib",
        "1.0.0",
        EMBEDDING_LIBRARY,
        EMBEDDING_DEFINITION,
        &[Layer {
            role: "common",
            selector: None,
            files: vec![regular("NOTICE.txt", b"MIT\n")],
        }],
    );
    let workspace = tempfile::tempdir().unwrap();
    let app = app_importing(workspace.path(), &published.pinned);

    let mut kernel = Kernel::new();
    kernel.load(app.to_str().unwrap()).expect("the embed resolves from the common layer");

    assert!(registry.requests().iter().any(|path| path.ends_with(&published.blobs[0])), "{:?}", registry.requests());
}

/// A `!native-path` in an imported module names what the module's own `native` layer for
/// this host holds.
#[test]
fn resolves_a_native_path_of_an_imported_module_from_its_native_layer() {
    let registry = TestRegistry::start(false);
    let axis = |axis| telo_kernel::bundle::module_artifact::host_platform_target().axes.get(axis).unwrap();
    let (os, arch) = (axis(PlatformAxis::Os), axis(PlatformAxis::Arch));
    let owner = format!(
        "{EMBEDDING_LIBRARY}native: [{{ name: notice, format: text, os: {os}, arch: {arch}, path: ./native/NOTICE.txt }}]\n"
    );
    let published = registry.publish(
        "acme/lib",
        "1.0.0",
        &owner,
        &EMBEDDING_DEFINITION.replace("!include-text NOTICE.txt", "!native-path notice"),
        &[Layer {
            role: "native",
            selector: Some(serde_json::json!({ "format": "text", "os": os, "arch": arch })),
            files: vec![regular("native/NOTICE.txt", b"MIT\n")],
        }],
    );
    let workspace = tempfile::tempdir().unwrap();
    let app = app_importing(workspace.path(), &published.pinned);

    Kernel::new().load(app.to_str().unwrap()).expect("the path resolves from the native layer");

    assert!(registry.requests().iter().any(|path| path.ends_with(&published.blobs[0])), "{:?}", registry.requests());
}

/// A module published before layers has nowhere its files can be read from; that
/// is the error, not a missing file at a path the author never wrote.
#[test]
fn refuses_an_embed_of_a_module_published_without_layers() {
    let registry = TestRegistry::start(false);
    let manifest = format!("{EMBEDDING_LIBRARY}{EMBEDDING_DEFINITION}");
    let blob = registry.push_blob(tar_gz(&[
        regular("telo.yaml", manifest.as_bytes()),
        regular("NOTICE.txt", b"MIT\n"),
    ]));
    registry.push_manifest("acme/lib", "1.0.0", &[(LEGACY_LAYER, &blob)]);
    let workspace = tempfile::tempdir().unwrap();
    let app = app_importing(
        workspace.path(),
        &format!("oci://{}/acme/lib@1.0.0#sha256-{}", registry.host(), sha256_base64url(manifest.as_bytes())),
    );

    let err = Kernel::new().load(app.to_str().unwrap()).expect_err("the embed has no files to read");

    assert_eq!(err.code, "ERR_MODULE_FILES_UNAVAILABLE", "{err}");
}

/// A tag-pinned import boots with no request from a cache laid out as
/// `kernel/cache-layout-conformance/vectors.json` places it — the layout `telo install`
/// of either kernel leaves: the tag reached only through its index entry, the copy under
/// the OCI manifest digest, the module's files in the tree both kernels name.
#[test]
fn boots_a_tag_pinned_import_from_a_warmed_cache_with_no_network() {
    let hex = |bytes: &[u8]| -> String { Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect() };
    let workspace = tempfile::tempdir().unwrap();
    fs::write(workspace.path().join("telo-workspace.yaml"), "modules: []\n").unwrap();
    // A registry that holds nothing: any request reaching it is a cache miss.
    let registry = TestRegistry::start(false);
    let notice = vec![regular("NOTICE.txt", b"MIT\n")];
    let blob = format!("sha256:{}", hex(b"the common layer's tar.gz"));
    let manifest = format!(
        "{EMBEDDING_LIBRARY}layers: [{{ role: common, blob: \"{blob}\", integrity: \"{}\" }}]\n{EMBEDDING_DEFINITION}",
        compute_files_integrity(&notice)
    );
    let oci_digest = hex(b"the OCI manifest the tag reached");
    let repo = format!("oci://{}/acme/lib", registry.host());
    let pinned = format!("{repo}@1.0.0#sha256-{}", sha256_base64url(manifest.as_bytes()));

    let manifests = workspace.path().join(".telo/cache/manifests");
    let name = format!("{repo}@1.0.0");
    let entry = manifests.join("index").join(format!("{}.json", &hex(name.as_bytes())[..32]));
    fs::create_dir_all(entry.parent().unwrap()).unwrap();
    fs::write(&entry, format!("{{\"name\":\"{name}\",\"digest\":\"sha256:{oci_digest}\"}}\n")).unwrap();
    let module = manifests.join("oci").join(registry.host().replace(':', "%3A")).join("acme/lib");
    let copy = module.join(format!("sha256-{oci_digest}/telo.yaml"));
    fs::create_dir_all(copy.parent().unwrap()).unwrap();
    fs::write(&copy, &manifest).unwrap();
    let tree = module.join("1.0.0/.trees").join(&hex(format!("{pinned}\n{blob}").as_bytes())[..32]);
    fs::create_dir_all(&tree).unwrap();
    fs::write(tree.join("NOTICE.txt"), "MIT\n").unwrap();

    let app_dir = workspace.path().join("apps/app");
    fs::create_dir_all(&app_dir).unwrap();
    let app = app_importing(&app_dir, &pinned);

    let mut kernel = Kernel::new();
    kernel.load(app.to_str().unwrap()).expect("the warmed import resolves");

    assert!(registry.requests().is_empty(), "{:?}", registry.requests());
}

/// One module imported at two majors is refused before anything is created, at the import
/// reaching the losing version.
#[test]
fn refuses_a_module_imported_at_two_major_versions() {
    let registry = TestRegistry::start(false);
    let library = |version: &str| format!("kind: Telo.Library\nmetadata:\n  name: Store\n  version: {version}\n");
    let old = registry.publish("acme/store", "1.0.0", &library("1.0.0"), "", &[]).pinned;
    let new = registry.publish("acme/store", "2.0.0", &library("2.0.0"), "", &[]).pinned;
    let workspace = tempfile::tempdir().unwrap();
    let app = workspace.path().join("telo.yaml");
    fs::write(&app, format!("kind: Telo.Application\nmetadata:\n  name: App\nimports:\n  Old: {old}\n  New: {new}\n")).unwrap();

    let err = Kernel::new().load(app.to_str().unwrap()).expect_err("two majors are refused");

    assert_eq!(
        err.to_string(),
        format!(
            "[ERR_MANIFEST_VALIDATION_FAILED] Module 'oci://{host}/acme/store' is imported at incompatible major versions: 1.0.0 here and 2.0.0 elsewhere in the same graph. Major versions can carry breaking changes and cannot be reconciled automatically — align every importer on one major.\n  [MODULE_VERSION_CONFLICT] Module 'oci://{host}/acme/store' is imported at incompatible major versions: 1.0.0 here and 2.0.0 elsewhere in the same graph. Major versions can carry breaking changes and cannot be reconciled automatically — align every importer on one major.",
            host = registry.host()
        )
    );
}

fn named_library(name: &str, version: &str, imports: &[(&str, &str)], extra: &str) -> String {
    let imports: String = imports.iter().map(|(alias, source)| format!("  {alias}: {source}\n")).collect();
    let imports = if imports.is_empty() { String::new() } else { format!("imports:\n{imports}") };
    format!("kind: Telo.Library\nmetadata:\n  name: {name}\n  version: {version}\n{imports}{extra}")
}

/// An application importing `Base` at 1.1.0 beside a library importing it at 1.0.0, the
/// older one published with `owner_extra` on its owner document and `rest` after it.
fn app_reaching_two_bases(registry: &TestRegistry, owner_extra: &str, rest: &str) -> (tempfile::TempDir, String) {
    let old = registry.publish("acme/base", "1.0.0", &named_library("Base", "1.0.0", &[], owner_extra), rest, &[]).pinned;
    let new = registry.publish("acme/base", "1.1.0", &named_library("Base", "1.1.0", &[], ""), "", &[]).pinned;
    let user = registry.publish("acme/user", "1.0.0", &named_library("User", "1.0.0", &[("Base", &old)], ""), "", &[]).pinned;
    let workspace = tempfile::tempdir().unwrap();
    let app = workspace.path().join("telo.yaml");
    fs::write(&app, format!("kind: Telo.Application\nmetadata:\n  name: App\nimports:\n  New: {new}\n  User: {user}\n")).unwrap();
    let path = app.to_str().unwrap().to_string();
    (workspace, path)
}

/// A replaced version's resource documents are not read for findings: the run is not refused for them.
#[test]
fn does_not_refuse_for_resource_documents_of_a_replaced_version_that_do_not_parse() {
    let registry = TestRegistry::start(false);
    let (_workspace, app) = app_reaching_two_bases(&registry, "", "---\nkey: [unclosed\n");

    Kernel::new().load(&app).expect("the replaced version is not loaded");
}

/// A replaced version's owner fields are not read for its artifact: a malformed `layers:` there
/// refuses the load only while that version is the one loaded.
#[test]
fn does_not_refuse_for_malformed_owner_fields_of_a_replaced_version() {
    let registry = TestRegistry::start(false);
    let (_workspace, app) = app_reaching_two_bases(&registry, "layers: 5\n", "");
    Kernel::new().load(&app).expect("the replaced version is not loaded");

    let alone = registry.publish("acme/alone", "1.0.0", &named_library("Alone", "1.0.0", &[], "layers: 5\n"), "", &[]).pinned;
    let workspace = tempfile::tempdir().unwrap();
    let alone_app = app_importing(workspace.path(), &alone);
    Kernel::new().load(alone_app.to_str().unwrap()).expect_err("loaded, the same fields refuse");
}

/// Only imports written in loaded files select a version: `Acme` 1.0.0 asks for `Deep` 2.0.0 but
/// 1.1.0, the one loaded, asks for 1.0.0, which is therefore the one loaded.
#[test]
fn loads_the_version_only_loaded_files_ask_for() {
    let registry = TestRegistry::start(false);
    // Each version embeds its own file, fetched only when the module is loaded.
    let publish = |repo: &str, name: &str, version: &str, imports: &[(&str, &str)]| {
        let layer = Layer { role: "common", selector: None, files: vec![regular("NOTICE.txt", format!("{name} {version}").as_bytes())] };
        registry.publish(repo, version, &named_library(name, version, imports, ""), EMBEDDING_DEFINITION, &[layer])
    };
    let deep_old = publish("acme/deep", "Deep", "1.0.0", &[]);
    let deep_new = publish("acme/deep", "Deep", "2.0.0", &[]);
    let acme_old = publish("acme/acme", "Acme", "1.0.0", &[("Deep", &deep_new.pinned)]);
    let acme_new = publish("acme/acme", "Acme", "1.1.0", &[("Deep", &deep_old.pinned)]);
    let workspace = tempfile::tempdir().unwrap();
    let app = workspace.path().join("telo.yaml");
    fs::write(
        &app,
        format!("kind: Telo.Application\nmetadata:\n  name: App\nimports:\n  Old: {}\n  New: {}\n", acme_old.pinned, acme_new.pinned),
    )
    .unwrap();

    Kernel::new().load(app.to_str().unwrap()).expect("one version of each is loaded");

    let fetched = registry.requests();
    let layer_fetched = |published: &support::Published| fetched.iter().any(|path| path.ends_with(&published.blobs[0]));
    assert!(layer_fetched(&acme_new) && layer_fetched(&deep_old), "{fetched:?}");
    assert!(!layer_fetched(&acme_old) && !layer_fetched(&deep_new), "{fetched:?}");
}
