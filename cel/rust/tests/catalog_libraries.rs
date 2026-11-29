//! The catalog's versioned libraries — the twin of `cel/nodejs/tests/catalog-libraries.test.ts`:
//! the validator, the supply answer on an injected catalog, and the pin that holds a
//! released version's membership still, read from the fixture Node's test reads.

use telorun_cel::{
    catalog_function_supply, catalog_known_libraries, catalog_library_members, catalog_library_problems, function_catalog,
    CatalogFunction, CatalogFunctionSupply, CatalogLibrary, CelEnvironment, CelEnvironmentOptions, RegisterCatalogOptions,
    register_function_catalog,
};

const PINNED: &str = include_str!("../../nodejs/tests/__fixtures__/catalog-libraries.json");

fn library(name: &str, version: u32) -> Option<CatalogLibrary> {
    Some(CatalogLibrary { name: name.into(), version })
}

fn entry(name: &str, deterministic: bool, host_backed: bool, library: Option<CatalogLibrary>) -> CatalogFunction {
    CatalogFunction {
        name: name.into(),
        signature: String::new(),
        signatures: Vec::new(),
        category: String::new(),
        summary: String::new(),
        deterministic,
        host_backed,
        library,
        checks_literal_arguments: false,
        deprecated: None,
    }
}

#[test]
fn are_declared_exactly_where_a_function_is_host_backed_or_non_deterministic() {
    assert_eq!(catalog_library_problems(function_catalog()), Vec::<String>::new());
}

#[test]
fn pin_every_released_versions_membership() {
    let pins: serde_json::Value = serde_json::from_str(PINNED).unwrap();
    let pins = pins.as_object().unwrap();
    let known = catalog_known_libraries(function_catalog());
    let mut names: Vec<&str> = pins.keys().map(String::as_str).collect();
    names.sort();
    assert_eq!(known.iter().map(|l| l.name.as_str()).collect::<Vec<_>>(), names);
    for library in known {
        let versions = pins[&library.name].as_object().unwrap();
        assert_eq!(library.versions.iter().map(u32::to_string).collect::<Vec<_>>(), versions.keys().cloned().collect::<Vec<_>>());
        for version in library.versions {
            let pinned: Vec<String> =
                versions[&version.to_string()].as_array().unwrap().iter().map(|m| m.as_str().unwrap().to_string()).collect();
            assert_eq!(catalog_library_members(&library.name, version, function_catalog()), pinned);
        }
    }
}

#[test]
fn fail_the_validator_on_a_missing_and_on_a_superfluous_library() {
    assert_eq!(catalog_library_problems(&[entry("a", true, true, None)]).len(), 1);
    assert_eq!(catalog_library_problems(&[entry("b", false, false, None)]).len(), 1);
    assert_eq!(catalog_library_problems(&[entry("c", true, false, library("x", 1))]).len(), 1);
    assert_eq!(catalog_library_problems(&[entry("d", true, true, library("x", 2))]).len(), 1);
}

#[test]
fn refuses_a_function_that_joined_after_the_version_supplied() {
    let mut injected = function_catalog().to_vec();
    injected.push(entry("sha384", true, true, library("hashing", 2)));
    let hashing_1 = [("hashing".to_string(), 1)];
    assert_eq!(catalog_function_supply("size", &[], &injected), CatalogFunctionSupply::Supplied);
    assert_eq!(
        catalog_function_supply("sha256", &[], &injected),
        CatalogFunctionSupply::Missing { library: "hashing".into(), joined_at: 1, supplied_version: None }
    );
    assert_eq!(
        catalog_function_supply("sha384", &hashing_1, &injected),
        CatalogFunctionSupply::Missing { library: "hashing".into(), joined_at: 2, supplied_version: Some(1) }
    );
    assert_eq!(catalog_function_supply("sha384", &[("hashing".to_string(), 2)], &injected), CatalogFunctionSupply::Supplied);
}

#[test]
fn registers_only_the_functions_of_the_libraries_a_host_names() {
    let mut environment = CelEnvironment::new(CelEnvironmentOptions { unlisted_variables_are_dyn: true, ..Default::default() });
    register_function_catalog(
        &mut environment,
        RegisterCatalogOptions { libraries: Some(vec![("base64".into(), 1)]), ..RegisterCatalogOptions::default() },
    );
    assert!(!environment.check("sha256('a')").valid);
    assert!(environment.check("base64Encode('a')").valid);
}
