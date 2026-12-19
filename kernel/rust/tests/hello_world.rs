//! End-to-end: the kernel loads a manifest, imports an unmodified
//! standard-library module, builds and dlopens its Rust controller, and
//! dispatches one invocation through the contract.

mod support;

use std::path::PathBuf;

use sha2::{Digest, Sha256};
use telo_kernel::manifest_sources::local_manifest_cache_source::resolve_cache_root;
use telo_kernel::Kernel;

fn fixture(name: &str) -> String {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
        .join("telo.yaml")
        .display()
        .to_string()
}

/// The crate directory and package name of the first `pkg:cargo` controller of the module the
/// application at `manifest` imports, read from the two manifests rather than spelled out.
fn cargo_controller_of(manifest: &str) -> (PathBuf, String) {
    let application = std::fs::read_to_string(manifest).unwrap();
    let source = application
        .lines()
        .skip_while(|line| line.trim() != "imports:")
        .nth(1)
        .and_then(|line| line.split_once(':'))
        .map(|(_, source)| source.trim())
        .expect("the fixture imports one module");
    let module_dir = PathBuf::from(manifest).parent().unwrap().join(source);
    let module = std::fs::read_to_string(module_dir.join("telo.yaml")).unwrap();
    let purl = module
        .split_once("pkg:cargo/")
        .and_then(|(_, rest)| rest.split(|c: char| c == ',' || c == ']' || c.is_whitespace()).next())
        .expect("the module names a pkg:cargo controller");
    let (name, query) = purl.split_once('?').unwrap();
    let local_path = query
        .split('&')
        .find_map(|pair| pair.strip_prefix("local_path="))
        .and_then(|path| path.split('#').next())
        .expect("the controller names its local_path");
    (module_dir.join(local_path).canonicalize().unwrap(), name.to_string())
}

#[test]
fn runs_the_hello_world_manifest() {
    let mut kernel = Kernel::new();
    kernel.load(&fixture("hello-world")).expect("manifest loads");
    let results = kernel.run_targets().expect("targets run");

    // `console.WriteLine` returns the unrendered text, so the result proves the
    // Rust controller ran rather than merely that nothing failed.
    assert_eq!(results, vec![serde_json::json!("Hello from Telo!")]);
}

/// The library a `pkg:cargo` build produced is published as a content entry of the shared
/// cache, under the digest of its bytes and its platform file name, where the kernel loads it
/// from — never cargo's output, which the next build replaces in place.
#[test]
fn publishes_the_built_library_under_the_digest_of_its_bytes() {
    let mut kernel = Kernel::new();
    kernel.load(&fixture("hello-world")).expect("manifest loads");
    kernel.run_targets().expect("targets run");

    let built = std::fs::read(support::build_console_cdylib()).unwrap();
    let digest: String = Sha256::digest(&built).iter().map(|byte| format!("{byte:02x}")).collect();
    let (crate_dir, crate_name) = cargo_controller_of(&fixture("hello-world"));
    let file_name = format!(
        "{}{}{}",
        std::env::consts::DLL_PREFIX,
        crate_name.replace('-', "_"),
        std::env::consts::DLL_SUFFIX
    );
    let published = resolve_cache_root(&crate_dir)
        .unwrap()
        .join(format!("cargo/native/libraries/sha256-{digest}"))
        .join(file_name);
    assert_eq!(std::fs::read(&published).ok(), Some(built), "{}", published.display());
}

/// A resource declared in an `include:` partial is created in the module's scope, and an
/// authored module-level `Telo.Import` document is the import the load's graph resolved.
#[test]
fn runs_a_resource_declared_in_a_partial_through_an_authored_import() {
    let mut kernel = Kernel::new();
    kernel.load(&fixture("partial-resources")).expect("manifest loads");
    let results = kernel.run_targets().expect("targets run");
    assert_eq!(results, vec![serde_json::json!("Hello from a partial!")]);
}

/// A field this kernel does not implement must stop the load, not be dropped.
/// The fixture is a manifest the Node kernel runs happily — the disagreement is
/// the point, and it has to be loud.
#[test]
fn refuses_a_manifest_using_a_feature_it_does_not_implement() {
    let mut kernel = Kernel::new();
    let err = kernel
        .load(&fixture("unsupported-variables"))
        .expect_err("load must fail");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert!(err.message.contains("variables"), "{err}");
}

/// A role this kernel does not enter is refused when its resource is created, never run as an
/// operation.
#[test]
fn refuses_a_resource_whose_role_it_does_not_host() {
    let err = Kernel::new().load(&fixture("unsupported-role")).expect_err("load must fail");
    assert_eq!(err.code, "ERR_ROLE_UNSUPPORTED", "{err}");
    assert_eq!(
        err.message,
        "resource 'seed' has kind 'UnsupportedRole.Seed', whose role 'Telo.Task' this kernel does not host yet. It hosts Telo.Operation resources only; run it on the Node kernel."
    );
}

/// A bare `targets:` entry naming an operation invokes it once with `{}`: the operation's own
/// input contract refuses what it lacks.
#[test]
fn invokes_a_bare_operation_target_with_no_inputs() {
    let mut kernel = Kernel::new();
    kernel.load(&fixture("bare-operation-target")).expect("manifest loads");
    let err = kernel.run_targets().expect_err("the operation requires `output`");
    assert_eq!(err.code, "ERR_INPUT_INVALID", "{err}");
    assert!(err.message.contains("output"), "{err}");
}

/// Trace export is not implemented here: a manifest declaring `tracing:` would
/// otherwise run with every span it asked for silently absent.
#[test]
fn refuses_a_manifest_exporting_trace_spans() {
    let mut kernel = Kernel::new();
    let err = kernel
        .load(&fixture("unsupported-tracing"))
        .expect_err("load must fail");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert!(err.message.contains("`tracing:`"), "{err}");
    assert!(err.message.contains("exporting trace spans"), "{err}");
}

/// Needs are not implemented here: a library declaring them would run with each
/// need silently unbound.
#[test]
fn refuses_a_library_declaring_needs() {
    let mut kernel = Kernel::new();
    let err = kernel
        .load(&fixture("unsupported-needs"))
        .expect_err("load must fail");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert!(err.message.contains("`needs:`"), "{err}");
}

#[test]
fn refuses_an_import_supplying_needs() {
    let mut kernel = Kernel::new();
    let err = kernel
        .load(&fixture("unsupported-need-supply"))
        .expect_err("load must fail");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert!(err.message.contains("import 'Lib' passes `needs:`"), "{err}");
}

#[test]
fn refuses_a_need_type_document() {
    let mut kernel = Kernel::new();
    let err = kernel
        .load(&fixture("unsupported-need-type"))
        .expect_err("load must fail");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert!(err.message.contains("`Telo.NeedType` 'SigningKey'"), "{err}");
}

/// The step grammar is not hosted here: a sequence is refused by name.
#[test]
fn refuses_a_sequence() {
    let mut kernel = Kernel::new();
    let err = kernel
        .load(&fixture("unsupported-sequence"))
        .expect_err("load must fail");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert!(err.message.contains("'greet' declares `Telo.Sequence`"), "{err}");
}

/// A boot entry's `retry:` and `timeout:` need the step engine, which this kernel does not
/// host: the load is refused at the first, before anything runs once unbounded.
#[test]
fn refuses_a_boot_entry_retried_or_bounded_as_a_step() {
    let mut kernel = Kernel::new();
    let err = kernel
        .load(&fixture("unsupported-boot-step-fields"))
        .expect_err("load must fail");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert!(err.message.ends_with(
        "document 1, line 14, column 12: targets[0].retry declares a step's `retry:`; this kernel does not run the step grammar yet"
    ), "{err}");
}

/// CEL is not evaluated here: a declared `Telo.Value` is refused by name.
#[test]
fn refuses_a_value() {
    let mut kernel = Kernel::new();
    let err = kernel
        .load(&fixture("unsupported-value"))
        .expect_err("load must fail");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert!(
        err.message.contains("'greet' declares `Telo.Value`; this kernel does not evaluate CEL yet"),
        "{err}"
    );
}

/// There is no host to open a URL in: a declared `Telo.OpenUrl` is refused by name.
#[test]
fn refuses_open_url() {
    let mut kernel = Kernel::new();
    let err = kernel
        .load(&fixture("unsupported-open-url-resource"))
        .expect_err("load must fail");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert!(err.message.contains("Telo.OpenUrl is not supported by this kernel"), "{err}");
}

/// Text records are not built here: a controller of a kind holding a `Text` would
/// receive a raw message where the Node kernel hands it a record.
#[test]
fn refuses_a_resource_whose_kind_holds_a_text() {
    let mut kernel = Kernel::new();
    let err = kernel
        .load(&fixture("unsupported-text"))
        .expect_err("load must fail");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert!(err.message.contains("holds a `Text`"), "{err}");
}

/// Translations are not read here: an application listing them would show
/// every text untranslated.
#[test]
fn refuses_an_application_listing_translations() {
    let mut kernel = Kernel::new();
    let err = kernel
        .load(&fixture("unsupported-translations"))
        .expect_err("load must fail");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert!(err.message.contains("`translations:`"), "{err}");
}

/// No transport here resolves a viewer's zone, so the default zone is refused
/// rather than ignored.
#[test]
fn refuses_an_application_declaring_a_time_zone() {
    let mut kernel = Kernel::new();
    let err = kernel
        .load(&fixture("unsupported-time-zone"))
        .expect_err("load must fail");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert!(err.message.contains("`timeZone:`"), "{err}");
}

#[test]
fn refuses_text_translations() {
    let mut kernel = Kernel::new();
    let err = kernel
        .load(&fixture("unsupported-text-translations"))
        .expect_err("load must fail");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert!(err.message.contains("'polish' declares `Telo.TextTranslations`"), "{err}");
}

#[test]
fn refuses_keyed_translations_before_a_catalog_of_their_kind() {
    let mut kernel = Kernel::new();
    let err = kernel
        .load(&fixture("unsupported-keyed-translations"))
        .expect_err("load must fail");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert!(err.message.contains("declares `Telo.KeyedTranslations` 'Translations'"), "{err}");
}

#[test]
fn refuses_an_evaluation_environment() {
    let mut kernel = Kernel::new();
    let err = kernel
        .load(&fixture("unsupported-cel-environment"))
        .expect_err("load must fail");
    assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
    assert!(err.message.contains("declares `Telo.CelEnvironment` 'Painter'"), "{err}");
}

#[test]
fn reports_a_kind_whose_controller_this_kernel_cannot_host() {
    let mut kernel = Kernel::new();
    let err = kernel
        .load(&fixture("javascript-only-kind"))
        .expect_err("load must fail");
    // The module itself loaded — the failure is scoped to the one kind that has
    // no Rust controller, which is what deferred resolution buys.
    assert_eq!(err.code, "ERR_CONTROLLER_NOT_FOUND", "{err}");
    assert!(err.message.contains("Console.WriteStream"), "{err}");
}

/// No expansion construct is expanded here: a tag, a `...` splice and a family
/// member's reference are each refused at load, naming the construct and where.
#[test]
fn refuses_expansion_constructs() {
    for (fixture_name, construct, at) in [
        ("unsupported-expansion", "`!if`", "`targets[0]`"),
        ("unsupported-splice", "a `...` splice", "`columns....`"),
        ("unsupported-family-ref", "`!ref stores[each.key]`", "`targets[0]`"),
    ] {
        let err = Kernel::new().load(&fixture(fixture_name)).expect_err("load must fail");
        assert_eq!(err.code, "ERR_UNSUPPORTED_MANIFEST_FEATURE", "{err}");
        assert!(err.message.contains(construct), "{err}");
        assert!(err.message.contains(at), "{err}");
        assert!(err.message.contains("line "), "{err}");
    }
}
