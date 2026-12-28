//! Every scoped `Telo.Import` a module's declarations write — in an `x-telo-scope` field of a
//! declaration, or of a member of one, at any depth — by the module declaring its holder, then by
//! its alias, in written order. A PARTIAL twin of `../../nodejs/src/scoped-import-index.ts` over
//! one configuration, as Node's plain driver reads it: every member present. Each entry's
//! holding, the document and keys it is written at, its declaration and member, the options on
//! the way (`Alternatives`) and the union's reading by alias are owed to 3e-19.
//!
//! A holder whose scope fields this analysis cannot read — its kind's effective schema is not
//! derived here (`ReachUnread`) — is recorded where it is written: an alias whose first scoped
//! import could be declared there answers unread, never none. So is a holder the analyzed set
//! skipped whole (`AnalyzedSet::holder_reach_of`): the declarations Node extracts from
//! it are not in the set, and one of them may write a scoped import (`HolderReach`).

use std::collections::HashMap;

use indexmap::IndexMap;
use serde_json::Value;

use crate::assemble_analyzed_set::HolderUnread;
use crate::definition_reference_reach::ReachUnread;
use crate::inline_imports::IMPORT;
use crate::kind_declaration::is_kind_document;
use crate::scoped_import_identity::ScopedImportPlace;
use crate::system_kinds::is_module_document;

/// One scoped `Telo.Import`, where it is written.
#[derive(Debug, Clone)]
pub struct ScopedImportEntry {
    pub place: ScopedImportPlace,
    /// Its rank among everything the index read, in written order.
    order: usize,
}

/// The scoped imports of every module, by declaring module, then alias, in written order — and,
/// by module, each holder not read, ranked in the same order.
#[derive(Debug, Default)]
pub struct ScopedImportIndex {
    entries: HashMap<String, IndexMap<String, Vec<ScopedImportEntry>>>,
    unread: HashMap<String, Vec<(usize, ScopedImportReading)>>,
}

/// What a kind's alias names among a module's scoped imports: the first one written, or — where a
/// holder before it, or any holder when none is found, is not read — nothing this analysis can
/// say.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScopedImportReading {
    Named(ScopedImportPlace),
    /// A holder's scope fields are not read.
    Unread(ReachUnread),
    /// A holder is skipped whole, so the declarations Node extracts from it are not indexed.
    HolderReach(HolderUnread),
}

impl ScopedImportIndex {
    /// What `alias` names among the scoped imports of `module`; none where no scoped import of
    /// that module carries it.
    pub fn named(&self, module: &str, alias: &str) -> Option<ScopedImportReading> {
        let first = self.entries.get(module).and_then(|aliases| aliases.get(alias)).and_then(|entries| entries.first());
        let unread = self.unread.get(module).and_then(|holders| holders.first());
        match (first, unread) {
            (Some(entry), Some((at, why))) if *at < entry.order => Some(why.clone()),
            (Some(entry), _) => Some(ScopedImportReading::Named(entry.place.clone())),
            (None, Some((_, why))) => Some(why.clone()),
            (None, None) => None,
        }
    }
}

/// The scoped imports `declarations` write; `scope_fields_of` names the scope fields of a holder
/// declared in a module, its kind read there, and `holder_reach` why a holder's reach is not read.
pub fn scoped_import_index(
    declarations: &[Value],
    scope_fields_of: &dyn Fn(&Value, Option<&str>) -> Result<Vec<String>, ReachUnread>,
    holder_reach: &dyn Fn(&Value) -> Option<HolderUnread>,
) -> ScopedImportIndex {
    let mut index = ScopedImportIndex::default();
    let mut order = 0usize;
    for m in declarations {
        let Some(kind) = m.get("kind").and_then(Value::as_str) else { continue };
        if kind == IMPORT || is_module_document(kind) || is_kind_document(m) {
            continue;
        }
        let module = m.get("metadata").and_then(|metadata| metadata.get("module")).and_then(Value::as_str);
        let Some(name) = name_of_member(m) else { continue };
        let mut walk = Walk { index: &mut index, order: &mut order, module, scope_fields_of, holder_reach };
        walk.visit(m, name);
    }
    index
}

struct Walk<'a, 'f> {
    index: &'a mut ScopedImportIndex,
    order: &'a mut usize,
    module: Option<&'a str>,
    scope_fields_of: &'f dyn Fn(&Value, Option<&str>) -> Result<Vec<String>, ReachUnread>,
    holder_reach: &'f dyn Fn(&Value) -> Option<HolderUnread>,
}

impl Walk<'_, '_> {
    fn key(&self) -> String {
        self.module.unwrap_or_default().to_string()
    }

    fn next(&mut self) -> usize {
        *self.order += 1;
        *self.order
    }

    fn visit(&mut self, holder: &Value, name: &str) {
        // Its extractions land after its own members, so it is unread from here on.
        if let Some(why) = (self.holder_reach)(holder) {
            let (at, key) = (self.next(), self.key());
            self.index.unread.entry(key).or_default().push((at, ScopedImportReading::HolderReach(why)));
        }
        let fields = match (self.scope_fields_of)(holder, self.module) {
            Ok(fields) => fields,
            Err(why) => {
                let (at, key) = (self.next(), self.key());
                self.index.unread.entry(key).or_default().push((at, ScopedImportReading::Unread(why)));
                return;
            }
        };
        for field in fields {
            let Some(Value::Array(items)) = holder.get(&field) else { continue };
            for item in items {
                self.item(item, name, &field);
            }
        }
    }

    fn item(&mut self, value: &Value, holder: &str, field: &str) {
        let Some(kind) = value.as_object().and_then(|_| value.get("kind")).and_then(Value::as_str) else { return };
        let Some(name) = name_of_member(value) else { return };
        if kind == IMPORT {
            let entry = ScopedImportEntry {
                place: ScopedImportPlace { alias: name.to_string(), holder: holder.to_string(), field: field.to_string() },
                order: self.next(),
            };
            let key = self.key();
            self.index.entries.entry(key).or_default().entry(name.to_string()).or_default().push(entry);
            return;
        }
        if is_module_document(kind) || is_kind_document(value) {
            return;
        }
        self.visit(value, name);
    }
}

fn name_of_member(value: &Value) -> Option<&str> {
    value.get("metadata").and_then(|metadata| metadata.get("name")).and_then(Value::as_str)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kind_declaration::Synthesized;
    use serde_json::json;

    fn holder(module: &str, name: &str, with: Value) -> Value {
        json!({ "kind": "Acme.Holder", "metadata": { "name": name, "module": module }, "with": with })
    }

    fn import(alias: &str) -> Value {
        json!({ "kind": "Telo.Import", "metadata": { "name": alias }, "source": "./lib" })
    }

    /// A holder's kind read in its module: every holder here is declared in one.
    fn with_fields(holder: &Value, module: Option<&str>) -> Result<Vec<String>, ReachUnread> {
        match (holder["kind"].as_str(), module) {
            (Some("Acme.Holder"), Some(_)) => Ok(vec!["with".to_string()]),
            (Some("Acme.Unread"), Some(_)) => Err(ReachUnread::SynthesizedKind(Synthesized::KeyedTranslations)),
            _ => Ok(Vec::new()),
        }
    }

    fn place(alias: &str, holder: &str) -> Option<ScopedImportReading> {
        Some(ScopedImportReading::Named(ScopedImportPlace { alias: alias.into(), holder: holder.into(), field: "with".into() }))
    }

    /// A scoped import is named in its holder's module alone, the first written winning, and one
    /// a member's own scope declares is found beneath it.
    #[test]
    fn names_the_first_scoped_import_of_the_module() {
        let declarations = [
            holder("B", "other", json!([import("Inner")])),
            holder("A", "outer", json!([holder("A", "member", json!([import("Inner")])), import("Inner")])),
        ];
        let index = scoped_import_index(&declarations, &with_fields, &|_| None);
        assert_eq!(index.named("A", "Inner"), place("Inner", "member"));
        assert_eq!(index.named("B", "Inner"), place("Inner", "other"));
        assert_eq!(index.named("C", "Inner"), None);
        assert_eq!(index.named("A", "Other"), None);
    }

    /// A holder whose scope fields are not read leaves every alias of its module unread unless a
    /// scoped import of it is written first.
    #[test]
    fn answers_unread_where_a_holder_before_the_first_import_is_not_read() {
        let unread = json!({ "kind": "Acme.Unread", "metadata": { "name": "dark", "module": "A" } });
        let declarations = [holder("A", "first", json!([import("Early")])), unread, holder("A", "last", json!([import("Late")]))];
        let index = scoped_import_index(&declarations, &with_fields, &|_| None);
        assert_eq!(index.named("A", "Early"), place("Early", "first"));
        assert_eq!(index.named("A", "Late"), Some(ScopedImportReading::Unread(ReachUnread::SynthesizedKind(Synthesized::KeyedTranslations))));
        assert_eq!(index.named("A", "None"), Some(ScopedImportReading::Unread(ReachUnread::SynthesizedKind(Synthesized::KeyedTranslations))));
        assert_eq!(index.named("B", "Late"), None);
    }
}
