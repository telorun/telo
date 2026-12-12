//! The strict half of a kind's `x-telo-referrer-rules`. A PARTIAL twin of
//! `../../nodejs/src/validate-referrer-rules.ts`'s `validateReferrerRuleDeclarations`: of an
//! entry's keys, only `resolveInputs:` (pointers into what the slot reaching the resource passes,
//! typed by the kind's own `inputType`) and `in:` (a collection of the declaring resource, never
//! beside `peers:`) are judged, each `REFERRER_RULE_INVALID` at the key. The rest of the strict
//! half, and the rules' evaluation against their referrers, have no twin here.

use serde_json::Value;

use crate::resource_rule::{parse_rule_pointer, pointer_segments};
use crate::schema_error_report::json_stringify;
use crate::validate_resource_rules::Reach;

pub const REFERRER_RULES_ANNOTATION: &str = "x-telo-referrer-rules";
pub const REFERRER_RULE_INVALID: &str = "REFERRER_RULE_INVALID";

/// One malformed rule entry, at the key that is wrong.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReferrerRuleIssue {
    pub path: String,
    pub message: String,
}

/// The kind's `inputType` along `extends`, as a `resolveInputs:` rule types `inputs` by it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InputTypeReading {
    /// It declares a schema.
    Declared,
    /// Nothing along `extends` declares one.
    None,
    /// It declares one this analysis does not read as a schema.
    Unread,
}

/// What a kind's rules are judged against.
pub struct ReferrerRuleDeclarationContext<'a> {
    pub input_type: InputTypeReading,
    /// Whether the kind's `inputType` declares what a `resolveInputs:` pointer names.
    pub inputs_declare: &'a dyn Fn(&str) -> Reach,
    /// Why an `in:` pointer names no collection of this kind, or `None` when it names one or
    /// the kind's schema is not read here.
    pub self_collection: &'a dyn Fn(&str) -> Option<String>,
}

/// Every malformed `resolveInputs:` and `in:` of the rules a kind document `manifest` declares
/// in its own `schema:`.
pub fn validate_referrer_rule_declarations(manifest: &Value, context: &ReferrerRuleDeclarationContext) -> Vec<ReferrerRuleIssue> {
    let Some(entries) = manifest.get("schema").and_then(|schema| schema.get(REFERRER_RULES_ANNOTATION)).and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut issues = Vec::new();
    for (index, entry) in entries.iter().enumerate() {
        if !entry.is_object() {
            continue;
        }
        let at = format!("schema.{REFERRER_RULES_ANNOTATION}[{index}]");
        let mut issue = |path: String, message: String| issues.push(ReferrerRuleIssue { path, message });
        validate_resolve_inputs_declaration(entry, &at, &mut issue, context);
        validate_in_declaration(entry, &at, &mut issue, context);
    }
    issues
}

/// `resolveInputs:` — pointers into what the slot reaching this kind passes, typed by this kind's
/// own `inputType`, so the kind must declare one and each pointer must name something it
/// declares.
fn validate_resolve_inputs_declaration(
    entry: &Value,
    at: &str,
    issue: &mut dyn FnMut(String, String),
    context: &ReferrerRuleDeclarationContext,
) {
    let Some(resolve_inputs) = entry.get("resolveInputs") else { return };
    let Some(pointers) = resolve_inputs.as_array() else {
        issue(
            format!("{at}.resolveInputs"),
            "'resolveInputs' must be a list of JSON Pointers into the inputs this kind is called with.".into(),
        );
        return;
    };
    if context.input_type == InputTypeReading::None {
        issue(
            format!("{at}.resolveInputs"),
            "'resolveInputs' binds the inputs this kind is called with, typed by its 'inputType', and this kind declares \
             none — declare the members a caller passes in 'inputType'."
                .into(),
        );
        return;
    }
    for (i, pointer) in pointers.iter().enumerate() {
        match pointer.as_str() {
            Some(pointer) if pointer_segments(pointer).is_some() && !pointer.is_empty() && pointer != "/" => {
                if (context.inputs_declare)(pointer) == Reach::Absent {
                    issue(
                        format!("{at}.resolveInputs[{i}]"),
                        format!("'resolveInputs' names '{pointer}', which this kind's 'inputType' does not declare, so no call ever binds it."),
                    );
                }
            }
            _ => issue(
                format!("{at}.resolveInputs[{i}]"),
                "Each 'resolveInputs' entry must be a JSON Pointer starting with '/', naming an input member.".into(),
            ),
        }
    }
}

/// A referrer rule's `in:` — a collection of THIS kind, as on a resource rule, and never beside
/// `peers:`, which iterates the referrer's.
fn validate_in_declaration(entry: &Value, at: &str, issue: &mut dyn FnMut(String, String), context: &ReferrerRuleDeclarationContext) {
    let Some(collection) = entry.get("in") else { return };
    if entry.get("peers").is_some() {
        issue(
            format!("{at}.in"),
            "'in' iterates a collection of this resource and 'peers' a collection of the referrer; a rule takes one of \
             them, so write two rules."
                .into(),
        );
        return;
    }
    let Some(pointer) = collection.as_str().filter(|pointer| parse_rule_pointer(pointer).is_some()) else {
        issue(
            format!("{at}.in"),
            format!(
                "'in' must be a JSON Pointer to a collection of this kind, optionally with '*' and repeated groups '(…)*', got {}.",
                json_stringify(Some(collection))
            ),
        );
        return;
    };
    if let Some(problem) = (context.self_collection)(pointer) {
        issue(format!("{at}.in"), problem);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{LoadError, ManifestSource, ReadManifest};
    use crate::{analyze, load_graph, ManifestLoader};

    struct Source(&'static str);

    impl ManifestSource for Source {
        fn supports(&self, _: &str) -> bool {
            true
        }

        fn read(&self, path: &str) -> Result<ReadManifest, LoadError> {
            match path {
                "/app/telo.yaml" | "/app" => Ok(ReadManifest { text: self.0.to_string(), source: "/app/telo.yaml".to_string() }),
                _ => Err(LoadError::Failed(format!("{path}: not found"))),
            }
        }
    }

    fn refused(app: &'static str) -> Vec<(String, String)> {
        let loader = ManifestLoader::new(vec![Box::new(Source(app))]);
        let graph = load_graph(&loader, "/app/telo.yaml").expect("graph loads");
        analyze(&graph)
            .into_iter()
            .filter(|diagnostic| diagnostic.code.as_deref() == Some(REFERRER_RULE_INVALID))
            .map(|diagnostic| (diagnostic.data.and_then(|data| data.path).unwrap_or_default(), diagnostic.message))
            .collect()
    }

    /// `resolveInputs:` names members of the kind's own `inputType`, and needs one; `in:` names a
    /// collection of the kind. (`in:` naming nothing, and
    /// beside `peers:`, are rows of `analyzer/check-conformance/`.)
    #[test]
    fn holds_resolve_inputs_to_the_input_contract_and_in_to_a_collection() {
        let found = refused(
            r#"kind: Telo.Application
metadata: { name: App }
---
kind: Telo.Definition
metadata: { name: Rating }
capability: Telo.Type
inputType: { type: object, properties: { shape: { type: object } } }
schema:
  type: object
  properties: { property: { type: string }, marks: { type: array, items: { type: string } } }
  x-telo-referrer-rules:
    - resolveInputs: [/shape]
      in: /marks
      condition: !cel "true"
      code: GOOD
      message: holds.
    - resolveInputs: [/shpae, shape]
      in: /property
      condition: !cel "true"
      code: BAD
      message: holds.
---
kind: Telo.Definition
metadata: { name: Bare }
capability: Telo.Type
schema:
  type: object
  x-telo-referrer-rules:
    - resolveInputs: [/shape]
      condition: !cel "true"
      code: NONE
      message: holds.
"#,
        );
        assert_eq!(
            found,
            [
                (
                    "schema.x-telo-referrer-rules[1].resolveInputs[0]".to_string(),
                    "'resolveInputs' names '/shpae', which this kind's 'inputType' does not declare, so no call ever binds it.".to_string()
                ),
                (
                    "schema.x-telo-referrer-rules[1].resolveInputs[1]".to_string(),
                    "Each 'resolveInputs' entry must be a JSON Pointer starting with '/', naming an input member.".to_string()
                ),
                (
                    "schema.x-telo-referrer-rules[1].in".to_string(),
                    "'in' points at '/property', which is not a collection. A rule iterates an array or a map; omit 'in' for a rule about the resource as a whole.".to_string()
                ),
                (
                    "schema.x-telo-referrer-rules[0].resolveInputs".to_string(),
                    "'resolveInputs' binds the inputs this kind is called with, typed by its 'inputType', and this kind declares none — declare the members a caller passes in 'inputType'.".to_string()
                ),
            ]
        );
    }
}
