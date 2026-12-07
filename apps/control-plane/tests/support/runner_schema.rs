//! Holds an answer of `/runner/v1` to the shape the runner protocol's schema names for its route and status, in
//! the keywords that schema is written in.

use serde_json::Value;

use super::Answered;

fn schema() -> Value {
    serde_json::from_str(include_str!("../../../../packages/runner-protocol/runner-protocol-schema.json")).unwrap()
}

/// Panics unless `answered` is what the route table names for `route` (`POST /v1/shares`) and its status.
pub fn conforms(route: &str, answered: &Answered) {
    let schema = schema();
    let responses = &schema["x-telo-routes"][route]["responses"];
    assert!(responses.is_object(), "the runner protocol has no route {route}");
    let status = answered.status.to_string();
    let named = responses.get(&status).or_else(|| responses.get(format!("{}xx", &status[..1]).as_str()));
    let Some(named) = named else { panic!("{route} answers no {status}: {}", answered.body) };
    match named.as_str() {
        None => assert!(answered.bytes.is_empty(), "{route} {status} answers no body"),
        Some(name) => {
            let mut problems = Vec::new();
            check(&schema, &schema["$defs"][name], &answered.body, "", &mut problems);
            assert!(problems.is_empty(), "{route} {status} is no {name}: {problems:?} in {}", answered.body);
        }
    }
}

/// Panics unless `event` is a `RunEvent` of the schema.
pub fn conforms_event(event: &Value) {
    let schema = schema();
    let mut problems = Vec::new();
    check(&schema, &schema["$defs"]["RunEvent"], event, "", &mut problems);
    assert!(problems.is_empty(), "no RunEvent: {problems:?} in {event}");
}

fn holds(root: &Value, shape: &Value, value: &Value) -> bool {
    let mut problems = Vec::new();
    check(root, shape, value, "", &mut problems);
    problems.is_empty()
}

fn check(root: &Value, shape: &Value, value: &Value, at: &str, problems: &mut Vec<String>) {
    if let Some(reference) = shape["$ref"].as_str() {
        let name = reference.trim_start_matches("#/$defs/");
        return check(root, &root["$defs"][name], value, at, problems);
    }
    for part in shape["allOf"].as_array().into_iter().flatten() {
        check(root, part, value, at, problems);
    }
    if let Some(options) = shape["oneOf"].as_array() {
        let held = options.iter().filter(|option| holds(root, option, value)).count();
        if held != 1 {
            problems.push(format!("{at}: holds {held} of its oneOf"));
        }
    }
    if let Some(options) = shape["anyOf"].as_array() {
        if !options.iter().any(|option| holds(root, option, value)) {
            problems.push(format!("{at}: holds none of its anyOf"));
        }
    }
    if let Some(not) = shape.get("not") {
        if holds(root, not, value) {
            problems.push(format!("{at}: holds what it must not"));
        }
    }
    if let Some(condition) = shape.get("if") {
        let branch = if holds(root, condition, value) { shape.get("then") } else { shape.get("else") };
        if let Some(branch) = branch {
            check(root, branch, value, at, problems);
        }
    }
    if let Some(words) = shape["enum"].as_array() {
        if !words.contains(value) {
            problems.push(format!("{at}: is none of {words:?}"));
        }
    }
    if let Some(text) = value.as_str() {
        let length = text.chars().count() as u64;
        if shape["minLength"].as_u64().is_some_and(|least| length < least) || shape["maxLength"].as_u64().is_some_and(|most| length > most) {
            problems.push(format!("{at}: is {length} characters long"));
        }
    }
    let mut refuse = |why: String| problems.push(format!("{at}: {why}"));
    if let Some(expected) = shape.get("const") {
        if value != expected {
            refuse(format!("is not {expected}"));
        }
    }
    if let Some(kind) = shape["type"].as_str() {
        let fits = match kind {
            "object" => value.is_object(),
            "array" => value.is_array(),
            "string" => value.is_string(),
            "integer" => value.is_i64() || value.is_u64(),
            "boolean" => value.is_boolean(),
            other => panic!("the checker reads no type {other}"),
        };
        if !fits {
            return refuse(format!("is no {kind}"));
        }
    }
    if let (Some(pattern), Some(text)) = (shape["pattern"].as_str(), value.as_str()) {
        if !matches_pattern(pattern, text) {
            refuse(format!("does not match {pattern}"));
        }
    }
    if let (Some(least), Some(number)) = (shape["minimum"].as_i64(), value.as_i64()) {
        if number < least {
            refuse(format!("is below {least}"));
        }
    }
    if let Some(members) = value.as_object() {
        for required in shape["required"].as_array().into_iter().flatten().filter_map(Value::as_str) {
            if !members.contains_key(required) {
                problems.push(format!("{at}/{required}: is required"));
            }
        }
        let properties = shape["properties"].as_object();
        for (name, member) in members {
            match properties.and_then(|properties| properties.get(name)) {
                Some(property) => check(root, property, member, &format!("{at}/{name}"), problems),
                None if shape["additionalProperties"] == false => problems.push(format!("{at}/{name}: is not a member")),
                None => {}
            }
        }
    }
    if let Some(items) = value.as_array() {
        for (index, item) in items.iter().enumerate() {
            check(root, &shape["items"], item, &format!("{at}/{index}"), problems);
        }
    }
}

/// The patterns the schema's answers hold, each as code: a pattern it does not know fails the test.
fn matches_pattern(pattern: &str, text: &str) -> bool {
    let word = |text: &str, rest: fn(u8) -> bool| text.bytes().all(rest);
    match pattern {
        "^[a-z][a-z0-9_]*$" => {
            text.starts_with(|letter: char| letter.is_ascii_lowercase())
                && word(text, |byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
        }
        "^[a-z][a-z0-9-]*$" => {
            text.starts_with(|letter: char| letter.is_ascii_lowercase())
                && word(text, |byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        }
        "^[A-Za-z_][A-Za-z0-9_]*$" => {
            text.starts_with(|letter: char| letter.is_ascii_alphabetic() || letter == '_')
                && word(text, |byte| byte.is_ascii_alphanumeric() || byte == b'_')
        }
        "^[a-z0-9]{12}$" => text.len() == 12 && word(text, |byte| byte.is_ascii_lowercase() || byte.is_ascii_digit()),
        "^/(body|query/[^/]+|path/[^/]+)(/.*)?$" => {
            let named = |prefix: &str| {
                text.strip_prefix(prefix).and_then(|rest| rest.split('/').next()).is_some_and(|name| !name.is_empty())
            };
            text == "/body" || text.starts_with("/body/") || named("/query/") || named("/path/")
        }
        other => panic!("the checker reads no pattern {other}"),
    }
}
