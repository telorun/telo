//! `x-telo-retry-for` — what the retry policy at a kind's field re-attempts, which codes the kind
//! raises into that loop itself, and whether the loop honours the callee's `retryable` marks. A
//! twin of the reading half of `../../nodejs/src/retry-for-slot.ts` (`readRetryFor`,
//! `retryForFields`) and of its strict half, `retry_for_problems` (`RETRY_FOR_INVALID`), held to
//! both by `analyzer/repeat-safety-conformance/vectors.json`. The throws-pass reader
//! (`retryForReads`) has no twin here, so no throws union reads a slot's dispatch through it.
//!
//! `slot` names the reference slot whose dispatch is re-attempted; without it the policy
//! re-attempts the resource's own call, or the calls made through it. `codes` goes with `slot`
//! alone. `honorsRetryable` is `true`, or `{ unless: /<field> }` withdrawing it where that field
//! is written. Lenient here: anything unreadable reads as absent.

use indexmap::IndexMap;
use serde_json::Value;
use telorun_sdk_core::manifest_path::{append_concrete_key, ConcretePathKey};

use crate::ref_slot::{ref_slot_possible_uses, transfers_control};
use crate::value_schema_slot::schema_children;

pub const RETRY_FOR_ANNOTATION: &str = "x-telo-retry-for";

const RETRY_POLICY_FRAGMENT: &str = "RetryPolicy";
const RETRY_ATTEMPTS_FRAGMENT: &str = "RetryAttempts";
const KEYS: [&str; 3] = ["slot", "codes", "honorsRetryable"];

/// That a loop stops once an attempt may have taken effect.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct HonorsRetryable {
    /// The top-level field whose presence withdraws the promise.
    pub unless: Option<String>,
}

/// The annotation, read.
#[derive(Debug, Clone, PartialEq)]
pub struct RetryFor {
    /// The top-level reference slot whose dispatch the policy re-attempts, as the pointer is
    /// written.
    pub slot: Option<String>,
    /// Codes the holder raises into the loop itself, each with its `data` schema when it has one.
    pub codes: IndexMap<String, Option<Value>>,
    pub honors_retryable: Option<HonorsRetryable>,
}

/// One problem with an annotation: where it is written, from the definition document.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RetryForProblem {
    pub path: String,
    pub message: String,
}

/// The single top-level property a pointer names (`/invoke` → `invoke`).
fn top_level_field(pointer: &Value) -> Option<String> {
    let rest = pointer.as_str()?.strip_prefix('/')?;
    if rest.is_empty() || rest.contains('/') {
        return None;
    }
    Some(rest.replace("~1", "/").replace("~0", "~"))
}

fn is_code(code: &str) -> bool {
    let mut chars = code.chars();
    chars.next().is_some_and(|first| first.is_ascii_uppercase()) && chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
}

/// `honorsRetryable` as written, `None` when it is malformed.
fn read_honors_retryable(raw: &Value) -> Option<HonorsRetryable> {
    if raw == &Value::Bool(true) {
        return Some(HonorsRetryable::default());
    }
    let written = raw.as_object().filter(|written| written.len() == 1)?;
    Some(HonorsRetryable { unless: Some(top_level_field(written.get("unless")?)?) })
}

/// The annotation on one schema node, `None` when it is absent or unreadable.
pub fn read_retry_for(node: &Value) -> Option<RetryFor> {
    let raw = node.get(RETRY_FOR_ANNOTATION)?.as_object()?;
    if raw.get("slot").is_some_and(|slot| top_level_field(slot).is_none()) {
        return None;
    }
    let honors = match raw.get("honorsRetryable") {
        None => None,
        Some(written) => Some(read_honors_retryable(written)?),
    };
    if !raw.contains_key("slot") && (honors.is_none() || raw.contains_key("codes")) {
        return None;
    }
    let mut codes = IndexMap::new();
    if let Some(written) = raw.get("codes") {
        for (code, meta) in written.as_object()? {
            if !is_code(code) || !meta.is_object() {
                return None;
            }
            codes.insert(code.clone(), meta.get("data").filter(|data| data.is_object()).cloned());
        }
    }
    Some(RetryFor { slot: raw.get("slot").and_then(Value::as_str).map(str::to_string), codes, honors_retryable: honors })
}

/// Every top-level field of a kind's schema carrying the annotation, in declaration order.
pub fn retry_for_fields(schema: &Value) -> Vec<(String, RetryFor)> {
    let Some(properties) = schema.get("properties").and_then(Value::as_object) else { return Vec::new() };
    properties.iter().filter_map(|(field, node)| Some((field.clone(), read_retry_for(node)?))).collect()
}

/// Every way a kind's `x-telo-retry-for` annotations are malformed or misplaced —
/// `RETRY_FOR_INVALID` at the annotation. `name` is the kind's `metadata.name`.
pub fn retry_for_problems(name: &str, schema: &Value) -> Vec<RetryForProblem> {
    let mut problems = Vec::new();
    if !schema.is_object() {
        return problems;
    }
    let properties = schema.get("properties").and_then(Value::as_object);
    visit(name, schema, schema, "schema", None, properties, &mut problems);
    problems
}

fn visit(
    name: &str,
    root: &Value,
    node: &Value,
    path: &str,
    top_level: Option<&str>,
    properties: Option<&serde_json::Map<String, Value>>,
    problems: &mut Vec<RetryForProblem>,
) {
    if node.get(RETRY_FOR_ANNOTATION).is_some() {
        let at = format!("{path}.{RETRY_FOR_ANNOTATION}");
        match top_level {
            None => problems.push(RetryForProblem {
                path: at.clone(),
                message: format!(
                    "'{name}' declares `{RETRY_FOR_ANNOTATION}` at '{at}', where nothing reads it. It belongs on a named top-level property of the kind's schema holding a retry policy."
                ),
            }),
            Some(field) => annotation_problems(name, node, &at, field, properties, problems),
        }
    }
    for child in schema_children(node) {
        let child_path = match &child.at {
            None => format!("{path}.{}", child.keyword),
            Some(ConcretePathKey::Key(at)) => format!("{path}.{}.{at}", child.keyword),
            Some(ConcretePathKey::Index(at)) => format!("{path}.{}.{at}", child.keyword),
        };
        let is_top_level = std::ptr::eq(node, root) && child.keyword == "properties";
        let field = match (&child.at, is_top_level) {
            (Some(ConcretePathKey::Key(at)), true) => Some(at.as_str()),
            _ => None,
        };
        visit(name, root, child.schema, &child_path, field, properties, problems);
    }
}

fn annotation_problems(
    name: &str,
    node: &Value,
    at: &str,
    field: &str,
    properties: Option<&serde_json::Map<String, Value>>,
    problems: &mut Vec<RetryForProblem>,
) {
    let mut problem = |path: String, message: String| problems.push(RetryForProblem { path, message: format!("'{name}' {message}") });
    let Some(raw) = node[RETRY_FOR_ANNOTATION].as_object() else {
        problem(
            at.to_string(),
            format!("`{RETRY_FOR_ANNOTATION}` must be an object: {{ slot?: /<field>, codes?: {{ <CODE>: {{ description, data? }} }}, honorsRetryable?: true | {{ unless: /<field> }} }}."),
        );
        return;
    };
    for key in raw.keys().filter(|key| !KEYS.contains(&key.as_str())) {
        problem(
            append_concrete_key(at, key),
            format!("`{RETRY_FOR_ANNOTATION}` has no key '{key}' — only 'slot', 'codes' and 'honorsRetryable'."),
        );
    }
    let tied = raw.contains_key("slot");
    let fragment = node.get("x-telo-fragment").and_then(Value::as_str);
    if fragment != Some(RETRY_POLICY_FRAGMENT) && (tied || fragment != Some(RETRY_ATTEMPTS_FRAGMENT)) {
        problem(
            at.to_string(),
            format!("annotates '{field}', which does not hold a retry policy. Write the field as `$ref: telo://manifest#/$defs/RetryPolicy` beside the annotation."),
        );
    }
    if let Some(written) = raw.get("honorsRetryable") {
        match read_honors_retryable(written) {
            None => problem(
                format!("{at}.honorsRetryable"),
                "writes 'honorsRetryable' as neither `true` nor { unless: /<field> }, naming one top-level field of the kind.".to_string(),
            ),
            Some(HonorsRetryable { unless: Some(unless) }) if !properties.is_some_and(|declared| declared.contains_key(&unless)) => {
                problem(
                    format!("{at}.honorsRetryable.unless"),
                    format!("names '{}', which is no field the kind's 'schema:' declares.", written["unless"].as_str().unwrap_or_default()),
                );
            }
            Some(_) => {}
        }
    }
    if !tied {
        if !raw.contains_key("honorsRetryable") {
            problem(at.to_string(), format!("says nothing at '{field}': write the 'slot' the policy re-attempts, 'honorsRetryable', or both."));
        }
        if raw.contains_key("codes") {
            problem(format!("{at}.codes"), "lists 'codes' with no 'slot': a kind retrying its own call declares its codes in `throws:`.".to_string());
        }
        return;
    }
    let slot = &raw["slot"];
    match top_level_field(slot) {
        None => problem(format!("{at}.slot"), "names its slot with 'slot', a JSON Pointer to one top-level field of the kind (/invoke).".to_string()),
        Some(target) => {
            let slot_text = slot.as_str().unwrap_or_default();
            let uses = properties.and_then(|declared| declared.get(&target)).and_then(ref_slot_possible_uses);
            match uses {
                None => problem(
                    format!("{at}.slot"),
                    format!("names '{slot_text}' as the slot '{field}' retries, but the kind declares no reference slot there."),
                ),
                Some(uses) if !uses.is_empty() && !uses.iter().any(|use_| transfers_control(use_)) => problem(
                    format!("{at}.slot"),
                    format!(
                        "names '{slot_text}' as the slot '{field}' retries, but that slot transfers no control — a held dependency is never dispatched, so nothing there is re-attempted."
                    ),
                ),
                Some(_) => {}
            }
        }
    }
    let Some(codes) = raw.get("codes") else { return };
    let Some(codes) = codes.as_object() else {
        problem(format!("{at}.codes"), "lists its own codes as a map: { <CODE>: { description, data? } }.".to_string());
        return;
    };
    for (code, meta) in codes {
        let where_ = format!("{at}.codes.{code}");
        if !is_code(code) {
            problem(where_.clone(), format!("names code '{code}', which is not an upper-case code (ERR_QUEUE_TIMEOUT)."));
        }
        let Some(meta) = meta.as_object().filter(|meta| meta.get("description").is_some_and(Value::is_string)) else {
            problem(where_, format!("describes code '{code}' with no 'description' — say when the kind raises it."));
            continue;
        };
        for key in meta.keys().filter(|key| key.as_str() != "description" && key.as_str() != "data") {
            problem(append_concrete_key(&where_, key), format!("describes code '{code}' with '{key}' — only 'description' and 'data'."));
        }
        if meta.get("data").is_some_and(|data| !data.is_object()) {
            problem(format!("{where_}.data"), format!("types code '{code}''s data with something that is not a JSON Schema object."));
        }
    }
}
