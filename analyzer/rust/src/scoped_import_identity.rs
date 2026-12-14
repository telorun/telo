//! What a `Telo.Import` declared as a scope member names. A PARTIAL twin of
//! `../../nodejs/src/scoped-import-identity.ts`: where one is declared and the `UNDEFINED_KIND`
//! sentence for a kind spelled through one. The readers of the flattening's stamps on a scoped
//! import (its holders, reach, place and anchor) are owed to 3b-7b Part B with the instance half
//! of flatten; the members beneath a set of manifests to 3b-7c Part B.

/// Where a scoped `Telo.Import` is declared: the holder whose scope holds it and that scope's
/// field.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScopedImportPlace {
    pub alias: String,
    pub holder: String,
    pub field: String,
}

/// The `UNDEFINED_KIND` sentence for a kind spelled through a scoped import.
pub fn scoped_import_kind_message(kind: &str, place: &ScopedImportPlace) -> String {
    let ScopedImportPlace { alias, holder, field } = place;
    format!(
        "Kind '{kind}': '{alias}' is a Telo.Import declared in the `{field}:` scope of '{holder}', which gives that scope its exported instances (`!ref {alias}.<name>`, `resources.{alias}.<name>`) and no kinds or functions. To use its kinds or functions, import that module under 'imports:'."
    )
}
