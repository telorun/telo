//! The world a declaration's own checks read. A PARTIAL twin of
//! `../../../nodejs/src/own-checks/own-check-world.ts`: what the kind findings read — which
//! definition a declaration is judged against, each imported library's module document, and
//! which scoped import a kind's alias names. The libraries, call names, CEL facts,
//! validators, requests and configuration narrowing the other own checks read are owed to 3b-7b
//! Part 0 with `own-schema-checks.ts`.

use serde_json::Value;

use crate::declared_definition::DeclaredDefinitionScope;
use crate::scoped_import_index::ScopedImportReading;

/// What a declaration's own checks read.
pub struct OwnCheckWorld<'w, 'r, 'd> {
    /// Which definition a declaration's own checks read.
    pub declared_scope: &'w DeclaredDefinitionScope<'r, 'd>,
    /// The `Telo.Library` document of the imported module named so.
    pub library_document: &'w dyn Fn(&str) -> Option<&'w Value>,
    /// Which scoped `Telo.Import` the alias of `m`'s kind names among the scoped imports of the
    /// module declaring it — none for a kind with no alias.
    pub scoped_import_named: &'w dyn Fn(&Value, Option<&str>) -> Option<ScopedImportReading>,
}
