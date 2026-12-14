//! How a kind's rules inherit along `extends`. Mirrors `../../nodejs/src/rule-inheritance.ts`:
//! a merge-form child's `x-telo-resource-rules` and `x-telo-referrer-rules` are its ancestors'
//! plus its own, the ancestors' first; a rule's identity is unique along the chain.

use serde_json::Value;

pub const RESOURCE_RULES_ANNOTATION: &str = "x-telo-resource-rules";
pub const REFERRER_RULES_ANNOTATION: &str = "x-telo-referrer-rules";

pub const RULE_ANNOTATIONS: [&str; 2] = [RESOURCE_RULES_ANNOTATION, REFERRER_RULES_ANNOTATION];

/// A rule entry's identity along the chain, or `None` for an entry with no code, which its
/// strict half reports.
pub fn rule_identity(annotation: &str, entry: &Value) -> Option<String> {
    let code = entry.as_object()?.get("code")?.as_str()?;
    if annotation == RESOURCE_RULES_ANNOTATION {
        return Some(code.to_string());
    }
    Some(format!("{code}\u{0}{}", entry.get("referrer").and_then(Value::as_str).unwrap_or_default()))
}

/// `inherited` followed by `own`. A non-array side contributes nothing; with no array on either
/// side, `own` as written.
pub fn join_inherited_rules(inherited: Option<&Value>, own: Option<&Value>) -> Option<Value> {
    match (inherited, own) {
        (Some(Value::Array(inherited)), Some(Value::Array(own))) => Some(Value::Array(inherited.iter().chain(own).cloned().collect())),
        (inherited @ Some(Value::Array(_)), _) => inherited.cloned(),
        (_, own) => own.cloned(),
    }
}
