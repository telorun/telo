//! A kind's `throws:` along `extends`. A PARTIAL twin of `../../nodejs/src/throws-ceiling.ts`:
//! the block governing a kind (`effectiveThrows`) and the display message each code carries
//! (`declaredDisplayMessageEntries`), which the effective kind folds. The ceiling, the codes
//! outside it, whether a kind's codes feed a throw union and the kind-only declarer are read by
//! nothing here yet.

use indexmap::IndexMap;
use serde_json::Value;

use crate::extends_resolution::{ancestors_from, DefResolver};
use crate::kind_declaration::Definition;
use crate::schema_opaque_value::is_array_index;

/// The `throws:` a definition writes, `null` included; none for a synthesized kind, whose
/// definition declares none.
pub(crate) fn throws_of<'d>(definition: &Definition<'d>) -> Option<&'d Value> {
    if definition.synthesized().is_some() {
        return None;
    }
    definition.document().get("throws")
}

/// `definition`, then its `extends` chain, nearest first.
pub(crate) fn self_and_ancestors<'r, 'd>(definition: &'r Definition<'d>, resolve: &DefResolver<'_, 'r, 'd>) -> Vec<&'r Definition<'d>> {
    let mut chain = vec![definition];
    chain.extend(ancestors_from(definition.extends(), resolve));
    chain
}

/// The `throws:` block governing `definition`: the nearest declaration along `extends`, itself
/// first. A block replaces an ancestor's and never merges.
pub fn effective_throws<'r, 'd>(definition: &'r Definition<'d>, resolve: &DefResolver<'_, 'r, 'd>) -> Option<&'d Value> {
    self_and_ancestors(definition, resolve).into_iter().find_map(throws_of)
}

/// The display message one code carries, and where it is declared.
#[derive(Debug, Clone, PartialEq)]
pub struct DeclaredDisplayMessageEntry {
    pub display_message: Value,
    /// The code's declared `data` schema, when it declares one.
    pub data: Option<Value>,
    /// `<module>.<Name>` of the definition declaring it.
    pub declarer: String,
}

/// `throwsDeclarerName`: `<module>.<Name>` of a definition, its name alone with no module.
pub fn throws_declarer_name(definition: &Definition) -> String {
    let name = definition.name().unwrap_or("?");
    match definition.module().filter(|module| !module.is_empty()) {
        Some(module) => format!("{module}.{name}"),
        None => name.to_string(),
    }
}

/// `Object.entries` of a `codes:` value: an object's own keys, array indexes first ascending,
/// a list's by index; nothing else holds an object entry.
pub(crate) fn code_entries(codes: &Value) -> Vec<(String, &Value)> {
    match codes {
        Value::Object(map) => {
            let mut entries: Vec<(String, &Value)> = map.iter().map(|(key, value)| (key.clone(), value)).collect();
            entries.sort_by_key(|(key, _)| match is_array_index(key) {
                Some(index) => (0, index),
                None => (1, 0),
            });
            entries
        }
        Value::Array(items) => items.iter().enumerate().map(|(index, value)| (index.to_string(), value)).collect(),
        _ => Vec::new(),
    }
}

/// The display messages `definition`'s codes carry: per code, the nearest declaration along
/// `extends` giving it a `displayMessage`, itself first — kept from an ancestor whose block the
/// kind replaces.
pub fn declared_display_message_entries<'r, 'd>(
    definition: &'r Definition<'d>,
    resolve: &DefResolver<'_, 'r, 'd>,
) -> IndexMap<String, DeclaredDisplayMessageEntry> {
    let mut out: IndexMap<String, DeclaredDisplayMessageEntry> = IndexMap::new();
    for declarer in self_and_ancestors(definition, resolve) {
        let Some(codes) = throws_of(declarer).and_then(|block| block.get("codes")) else { continue };
        for (code, entry) in code_entries(codes) {
            if out.contains_key(&code) {
                continue;
            }
            let Some(entry) = entry.as_object() else { continue };
            let Some(display_message) = entry.get("displayMessage") else { continue };
            let data = entry.get("data").filter(|data| data.is_object() || data.is_array()).cloned();
            out.insert(code, DeclaredDisplayMessageEntry { display_message: display_message.clone(), data, declarer: throws_declarer_name(declarer) });
        }
    }
    out
}
