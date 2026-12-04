//! Every entry of `exports.kinds` / `exports.resources` exporting a name an earlier entry of
//! the same list exports — `A.Table` beside `B.Table`, `Table` twice, or a local name beside a
//! re-export of it. An importer names an export by its name alone, so one name exported twice
//! resolves to one of them only; it is refused even when both lead to the same owner, and a
//! kind and an instance or shape may share a name. A non-string entry is `INVALID_EXPORT`'s.
//! The one rule this analyzer and the kernel read. Mirrors
//! `../../nodejs/src/export-duplicates.ts`.

use std::collections::HashMap;

use serde_json::Value;

/// An entry exporting a name an earlier entry of the same list already exports.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExportDuplicate {
    /// `kinds` or `resources`.
    pub list: &'static str,
    pub index: usize,
    pub entry: String,
    /// The earliest entry exporting the same name.
    pub first_index: usize,
    pub first_entry: String,
    pub name: String,
}

/// The duplicates of a module document's `exports` block, `kinds` first, each list in order.
pub fn export_duplicates(exports: Option<&Value>) -> Vec<ExportDuplicate> {
    let Some(exports) = exports.and_then(Value::as_object) else { return Vec::new() };
    let mut out = Vec::new();
    for list in ["kinds", "resources"] {
        let Some(entries) = exports.get(list).and_then(Value::as_array) else { continue };
        let mut first: HashMap<&str, usize> = HashMap::new();
        for (index, entry) in entries.iter().enumerate() {
            let Some(entry) = entry.as_str() else { continue };
            let name = exported_name(entry);
            match first.get(name) {
                None => {
                    first.insert(name, index);
                }
                Some(&earlier) => out.push(ExportDuplicate {
                    list,
                    index,
                    entry: entry.to_string(),
                    first_index: earlier,
                    first_entry: entries[earlier].as_str().unwrap_or_default().to_string(),
                    name: name.to_string(),
                }),
            }
        }
    }
    out
}

/// The name an entry exports: the text after its first dot (`Alias.Name`), else the whole entry.
fn exported_name(entry: &str) -> &str {
    match entry.find('.') {
        Some(dot) if dot > 0 => &entry[dot + 1..],
        _ => entry,
    }
}

/// The diagnostic code of a duplicate; the kernels raise it `ERR_`-prefixed.
pub fn export_duplicate_code(duplicate: &ExportDuplicate) -> &'static str {
    if duplicate.list == "kinds" {
        "EXPORT_KIND_DUPLICATE"
    } else {
        "EXPORT_RESOURCE_DUPLICATE"
    }
}

/// What is wrong with a duplicate, after the place it is written: `exports.<list>[<index>]: `.
pub fn export_duplicate_sentence(duplicate: &ExportDuplicate) -> String {
    let what = if duplicate.list == "kinds" { "a kind" } else { "an instance or a shape" };
    format!(
        "'{}' exports the name '{}', which exports.{}[{}] ('{}') already exports. An importer names {what} by its exported name alone, so each name is exported once — remove one of the two entries.",
        duplicate.entry, duplicate.name, duplicate.list, duplicate.first_index, duplicate.first_entry
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reports_a_later_entry_of_one_list_naming_both_and_lets_a_kind_and_a_shape_share_a_name() {
        let exports = json!({ "kinds": ["A.Table", "Table", "B.Table"], "resources": ["Table", 7, "C.Item", "Item"] });
        let found = export_duplicates(Some(&exports));
        let summary: Vec<_> =
            found.iter().map(|d| (d.list, d.index, d.first_index, d.name.as_str())).collect();
        assert_eq!(summary, [("kinds", 1, 0, "Table"), ("kinds", 2, 0, "Table"), ("resources", 3, 2, "Item")]);
        assert_eq!(export_duplicate_code(&found[2]), "EXPORT_RESOURCE_DUPLICATE");
        assert_eq!(
            export_duplicate_sentence(&found[0]),
            "'Table' exports the name 'Table', which exports.kinds[0] ('A.Table') already exports. An importer names a kind by its exported name alone, so each name is exported once — remove one of the two entries."
        );
    }
}
