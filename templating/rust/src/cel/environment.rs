//! The two environments — `environment.ts`.
//!
//! [`build_cel_language_environment`] is the bare CEL language under Telo's options;
//! [`build_cel_environment`] is the dialect built on it: Telo's function catalog with the
//! host's handlers, every value type's CEL face, and the live `Stream` type. A second engine
//! reproduces the two separately, so they are named separately.
//!
//! **A handler the host does not supply** gets the engine's own answer: evaluating its
//! function is the error value `unbound_function`, `<name>() is supplied by the host, and
//! this environment was given no implementation for it`. Node supplies stub handlers that
//! throw a message of their own instead; no vector observes the difference, and a test
//! names it.
//!
//! A registration refused here is a defect in the engine or the data, and panics naming
//! the entry.

use telorun_cel::{
    function_catalog_with, register_function_catalog, CatalogFunction, CelCatalogHandlers, CelEnvironment,
    CelEnvironmentOptions, FunctionDefinition, NominalTypeDefinition, RegisterCatalogOptions,
};

use std::sync::Arc;

use telorun_cel_value::CelValue;
use telorun_sdk_core::plain_schema_of;

use crate::cel::value_types::register_value_types;

/// The ten functions the host answers for — the engine's own seam, named here so a
/// consumer naming it need not name the engine.
pub type CelHandlers = CelCatalogHandlers;

/// The bare CEL language under Telo's options: the standard library and nothing else.
///
/// Unlisted names read as `dyn` because a host types only part of what a site may read;
/// optional types are on because the manifest surface uses them; heterogeneous list and
/// map literals unify to `dyn`, cel-go's default, which a manifest needs.
pub fn build_cel_language_environment() -> CelEnvironment {
    CelEnvironment::new(CelEnvironmentOptions {
        unlisted_variables_are_dyn: true,
        enable_optional_types: true,
        homogeneous_aggregate_literals: false,
        ..CelEnvironmentOptions::default()
    })
}

/// Every function the language declares, for documentation that tells the language and
/// the dialect apart.
pub fn cel_builtin_functions() -> Vec<FunctionDefinition> {
    build_cel_language_environment().definitions().functions
}

/// Telo's dialect: the language, the function catalog over `handlers` (its `plainSchema`
/// handler the SDK's plain form of a schema unless `handlers` supplies one), every value
/// type's CEL face, and the live `Stream` type.
pub fn build_cel_environment(mut handlers: CelHandlers) -> CelEnvironment {
    if handlers.plain_schema.is_none() {
        handlers.plain_schema = Some(Arc::new(|schema: &CelValue| Ok(plain_schema_of(schema))));
    }
    let mut environment = build_cel_language_environment();
    register_function_catalog(&mut environment, RegisterCatalogOptions { handlers, placeholders: catalog_placeholders(), ..RegisterCatalogOptions::default() });
    register_value_types(&mut environment);
    // A live handle: `dyn` underneath with no conversion and no member, so reading anything
    // off one is refused at check.
    environment
        .register_type(NominalTypeDefinition { name: "Stream".into(), base: "dyn".into(), ..Default::default() })
        .unwrap_or_else(|refusal| panic!("the Stream type does not register: {refusal}"));
    environment
}

/// The dialect's functions as the one listing surface answers them, each deprecation with
/// Telo's placeholders substituted.
pub fn cel_function_catalog() -> Vec<CatalogFunction> {
    function_catalog_with(&catalog_placeholders())
}

const CATALOG_PLACEHOLDERS_TEXT: &str = include_str!("../../../nodejs/src/cel/catalog-placeholders.json");

/// The expressions Telo supplies for the catalog's named placeholders — `_now` is the
/// manifest's `clock.now` — read in place from the data the Node twin reads.
pub fn catalog_placeholders() -> Vec<(String, String)> {
    let held: serde_json::Value =
        serde_json::from_str(CATALOG_PLACEHOLDERS_TEXT).unwrap_or_else(|cause| panic!("catalog-placeholders.json is not JSON: {cause}"));
    held.as_object()
        .unwrap_or_else(|| panic!("catalog-placeholders.json is not an object"))
        .iter()
        .map(|(name, source)| {
            let text = source.as_str().unwrap_or_else(|| panic!("catalog-placeholders.json: {name} is not text"));
            (name.clone(), text.to_string())
        })
        .collect()
}

const DIALECT_SUPPLIED_LIBRARIES_TEXT: &str = include_str!("../../../nodejs/src/cel/dialect-supplied-libraries.json");

/// The catalog libraries Telo's dialect answers itself under every host, as the pairs
/// `catalog_function_supply` takes — read in place from the data the Node twin's
/// `DIALECT_SUPPLIED_LIBRARIES` reads. `build_cel_environment` installs a real handler for
/// each member, so an expression evaluated before boot may call them.
pub fn dialect_supplied_libraries() -> Vec<(String, u32)> {
    let held: serde_json::Value = serde_json::from_str(DIALECT_SUPPLIED_LIBRARIES_TEXT)
        .unwrap_or_else(|cause| panic!("dialect-supplied-libraries.json is not JSON: {cause}"));
    held.as_object()
        .unwrap_or_else(|| panic!("dialect-supplied-libraries.json is not an object"))
        .iter()
        .map(|(name, version)| {
            let version = version
                .as_u64()
                .and_then(|version| u32::try_from(version).ok())
                .unwrap_or_else(|| panic!("dialect-supplied-libraries.json: {name} is not a version"));
            (name.clone(), version)
        })
        .collect()
}
