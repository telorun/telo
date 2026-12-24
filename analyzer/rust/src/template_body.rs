//! A templated kind's body: the `resources:` entries a `Telo.Definition` declares. A PARTIAL twin
//! of `../../nodejs/src/template-body.ts`: `templateBodyEntries`, which flatten reads. The bodies
//! with their nested kinds resolved (`templateBodies`), the sibling an entry's reference names and
//! the CEL regions of a body are owed to 3d-18 with the template bodies.

use serde_json::Value;

use crate::kind_declaration::DEFINITION_KIND;
use crate::types::kind_of;

/// A kind document's template bodies: what instantiating it declares and runs.
pub const TEMPLATE_BODY_FIELDS: [&str; 6] = ["resources", "invoke", "run", "provide", "mount", "targets"];

/// One `resources:` entry of a template body.
#[derive(Debug, Clone)]
pub struct TemplateBodyEntry<'m> {
    pub index: usize,
    /// `resources[<index>]`.
    pub prefix: String,
    pub manifest: &'m Value,
    pub kind: &'m str,
}

/// The `resources:` entries `m` declares as a template body — empty for anything that is not a
/// `Telo.Definition` with a `resources:` array.
pub fn template_body_entries(m: &Value) -> Vec<TemplateBodyEntry<'_>> {
    if kind_of(m) != Some(DEFINITION_KIND) {
        return Vec::new();
    }
    let Some(bodies) = m.get("resources").and_then(Value::as_array) else { return Vec::new() };
    bodies
        .iter()
        .enumerate()
        .filter(|(_, body)| body.is_object())
        .filter_map(|(index, body)| {
            let kind = body.get("kind")?.as_str()?;
            Some(TemplateBodyEntry { index, prefix: format!("resources[{index}]"), manifest: body, kind })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_a_definitions_entries_with_a_text_kind_only() {
        let definition = json!({ "kind": "Telo.Definition", "resources": [{ "kind": "Telo.Value" }, { "kind": 5 }, "x", { "kind": "Telo.Sequence" }] });
        let entries: Vec<(usize, String, &str)> = template_body_entries(&definition).into_iter().map(|entry| (entry.index, entry.prefix, entry.kind)).collect();
        assert_eq!(entries, [(0, "resources[0]".into(), "Telo.Value"), (3, "resources[3]".into(), "Telo.Sequence")]);
        assert!(template_body_entries(&json!({ "kind": "Telo.Abstract", "resources": [{ "kind": "Telo.Value" }] })).is_empty());
    }
}
