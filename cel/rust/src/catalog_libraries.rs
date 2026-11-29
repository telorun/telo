//! The versioned libraries of the function catalog — `catalog-libraries.ts`.
//!
//! A host-backed or non-deterministic catalog function belongs to one library and the
//! version it joined at; a host evaluating outside the engine names the libraries it supplies
//! as `name: version`, and a function is supplied only when its library is named at a version
//! at or above the one it joined at. Every function reads the entries it is given, so a test
//! can inject a catalog; Node's default argument is [`function_catalog`].
//!
//! Node items with no twin: none.

use std::collections::BTreeMap;

use crate::function_catalog::CatalogFunction;

/// The library an entry belongs to, and the version it joined at.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct CatalogLibrary {
    pub name: String,
    pub version: u32,
}

/// A library the catalog knows, with every version that exists (`1` … the newest).
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct KnownCatalogLibrary {
    pub name: String,
    pub versions: Vec<u32>,
}

/// Whether a function is supplied, and when not, which library and version it is missing.
#[derive(Clone, PartialEq, Eq, Debug)]
pub enum CatalogFunctionSupply {
    Supplied,
    Missing {
        library: String,
        /// The version the function joined its library at.
        joined_at: u32,
        /// The version the host names, absent when it names the library at none.
        supplied_version: Option<u32>,
    },
}

/// Whether `name` is supplied by `libraries`. A name the catalog does not hold and a function
/// with no library are supplied: nothing outside the engine provides them.
pub fn catalog_function_supply(name: &str, libraries: &[(String, u32)], entries: &[CatalogFunction]) -> CatalogFunctionSupply {
    let Some(library) = entries.iter().find(|entry| entry.name == name).and_then(|entry| entry.library.as_ref()) else {
        return CatalogFunctionSupply::Supplied;
    };
    let named = libraries.iter().find(|(held, _)| *held == library.name).map(|(_, version)| *version);
    match named {
        Some(version) if version >= library.version => CatalogFunctionSupply::Supplied,
        _ => CatalogFunctionSupply::Missing {
            library: library.name.clone(),
            joined_at: library.version,
            supplied_version: named,
        },
    }
}

/// Every library of the catalog and its versions, sorted by name.
pub fn catalog_known_libraries(entries: &[CatalogFunction]) -> Vec<KnownCatalogLibrary> {
    let mut newest: BTreeMap<&str, u32> = BTreeMap::new();
    for library in entries.iter().filter_map(|entry| entry.library.as_ref()) {
        let top = newest.entry(library.name.as_str()).or_insert(0);
        *top = (*top).max(library.version);
    }
    newest
        .into_iter()
        .map(|(name, top)| KnownCatalogLibrary { name: name.to_string(), versions: (1..=top).collect() })
        .collect()
}

/// The functions a library holds at `version`: every one that joined at or before it, sorted.
pub fn catalog_library_members(name: &str, version: u32, entries: &[CatalogFunction]) -> Vec<String> {
    let mut members: Vec<String> = entries
        .iter()
        .filter(|entry| entry.library.as_ref().is_some_and(|library| library.name == name && library.version <= version))
        .map(|entry| entry.name.clone())
        .collect();
    members.sort();
    members
}

/// What is wrong with the entries' library declarations: a host-backed or non-deterministic
/// function has one, a pure function has none, a name is a camelCase word, a version is
/// positive and every version up to the newest holds a function that joined at it.
pub fn catalog_library_problems(entries: &[CatalogFunction]) -> Vec<String> {
    let mut problems = Vec::new();
    for entry in entries {
        let needs = entry.host_backed || !entry.deterministic;
        match (&entry.library, needs) {
            (None, true) => problems.push(format!(
                "{}: it is {}, so it belongs to a library",
                entry.name,
                if entry.host_backed { "host-backed" } else { "non-deterministic" }
            )),
            (Some(_), false) => problems.push(format!("{}: it is pure, and a pure function belongs to no library", entry.name)),
            _ => {}
        }
        if let Some(library) = &entry.library {
            let mut chars = library.name.chars();
            let camel = chars.next().is_some_and(|first| first.is_ascii_lowercase()) && chars.all(|ch| ch.is_ascii_alphanumeric());
            if !camel {
                problems.push(format!("{}: a library name is a camelCase word", entry.name));
            }
            if library.version < 1 {
                problems.push(format!("{}: a library version is a positive integer", entry.name));
            }
        }
    }
    for library in catalog_known_libraries(entries) {
        for version in &library.versions {
            let held = entries
                .iter()
                .any(|entry| entry.library.as_ref().is_some_and(|l| l.name == library.name && l.version == *version));
            if !held {
                problems.push(format!("library {}: version {version} has no function that joined at it", library.name));
            }
        }
    }
    problems
}
