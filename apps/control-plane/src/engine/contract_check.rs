//! Holds an environment's values to what a prepared application declares. No Node twin.
//!
//! Only what every configuration of the application refuses is refused here: an input some configuration
//! alone requires, and a value whose type says more than its text, are the application's to judge.

use std::collections::BTreeMap;

use serde_json::{Map, Value};
use telorun_deploy_protocol::shapes::DeploymentError;
use telorun_deploy_protocol::{OutcomeCode, SchemaNode};

use crate::model::application::{Application, Input};
use crate::model::contract::contract_of;
use crate::model::deployments::outcome;

/// The values a deployment recorded; an erased variable is there with none.
pub struct RecordedValues {
    pub variables: BTreeMap<String, Option<String>>,
    /// The fields of each need that were set.
    pub needs: BTreeMap<String, Vec<String>>,
}

/// Why the application cannot be run with these values. Names alone are told.
pub fn check_values(application: &Application, values: &RecordedValues) -> Option<DeploymentError> {
    let invalid = invalid(application, values);
    if !invalid.is_empty() {
        return Some(outcome(OutcomeCode::InputsInvalid, invalid.join("; ")));
    }
    let missing = missing(application, values);
    (!missing.is_empty()).then(|| outcome(OutcomeCode::InputsMissing, format!("not set: {}", missing.join(", "))))
}

fn missing(application: &Application, values: &RecordedValues) -> Vec<String> {
    let inputs = &application.inputs;
    let mut missing = Vec::new();
    for input in inputs.variables.iter().chain(&inputs.secrets) {
        let wanted = input.required && input.required_when.is_none() && input.default.is_none();
        if wanted && !input.env.is_empty() && !values.variables.contains_key(&input.env) {
            missing.push(input.env.clone());
        }
    }
    for need in application.report.needs.iter().filter(|need| need.host_need().is_none()) {
        let set = values.needs.get(&need.path);
        let wanted = need.required && !need.optional && need.required_when.is_none();
        if set.is_none() && !wanted {
            continue;
        }
        let has = |field: &String| set.is_some_and(|fields| fields.contains(field));
        for (field, _) in need.fields.iter().filter(|(field, of)| of.required && !has(field)) {
            missing.push(format!("{} {field}", need.path));
        }
    }
    missing
}

fn invalid(application: &Application, values: &RecordedValues) -> Vec<String> {
    let contract = contract_of(application);
    let mut invalid = Vec::new();
    for name in values.variables.keys().filter(|name| contract.reserved.contains(*name)) {
        invalid.push(format!("{name} is the host's to set"));
    }
    for (need, fields) in &values.needs {
        if contract.host_supplied.contains(need) {
            invalid.push(format!("the need {need} is the host's to supply"));
        }
        if let Some(declared) = application.report.needs.iter().find(|declared| &declared.path == need) {
            for field in fields.iter().filter(|field| !declared.fields.contains_key(*field)) {
                invalid.push(format!("the need {need} has no field {field}"));
            }
        }
    }
    let inputs = &application.inputs;
    for input in inputs.variables.iter().chain(&inputs.secrets) {
        if let Some(Some(value)) = values.variables.get(&input.env) {
            if let Some(why) = refused(input, value) {
                invalid.push(format!("{} {why}", input.env));
            }
        }
    }
    invalid
}

/// What of a declared input can be judged of text, by the keywords both sides read alike.
const JUDGED: [&str; 8] =
    ["type", "enum", "const", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "maxLength"];

fn refused(input: &Input, text: &str) -> Option<String> {
    let kind = input.schema.get("type")?.as_str()?;
    if input.schema.contains_key("x-telo-type") {
        return None;
    }
    let value = match kind {
        "string" => Value::from(text),
        "integer" => match text.trim().parse::<i64>() {
            Ok(number) => Value::from(number),
            // Beyond what is judged here.
            Err(_) if is_integer(text.trim()) => return None,
            Err(_) => return Some("is not an integer".to_owned()),
        },
        "number" => match text.trim().parse::<f64>() {
            Ok(number) if number.is_finite() => Value::from(number),
            _ => return Some("is not a number".to_owned()),
        },
        "boolean" => match text {
            "true" => Value::from(true),
            "false" => Value::from(false),
            _ => return Some("is neither true nor false".to_owned()),
        },
        "object" | "array" => {
            let value = serde_json::from_str::<Value>(text).ok();
            let fits = value.is_some_and(|value| if kind == "object" { value.is_object() } else { value.is_array() });
            return (!fits).then(|| format!("is not a JSON {kind}"));
        }
        _ => return None,
    };
    let judged: Map<String, Value> = input
        .schema
        .iter()
        .filter(|(keyword, _)| JUDGED.contains(&keyword.as_str()))
        .map(|(keyword, of)| (keyword.clone(), of.clone()))
        .collect();
    let found = SchemaNode::read(&Value::Object(judged)).ok()?.violations(&value);
    found.into_iter().next().map(|violation| violation.message)
}

fn is_integer(text: &str) -> bool {
    let digits = text.strip_prefix('-').unwrap_or(text);
    !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn application() -> Application {
        let inputs = json!({
            "variables": [
                { "name": "count", "env": "COUNT", "required": true, "schema": { "type": "integer", "minimum": 1 } },
                { "name": "mode", "env": "MODE", "required": true, "schema": { "type": "string", "enum": ["a", "b"] } },
                { "name": "region", "env": "REGION", "required": true, "default": null, "schema": { "type": "string" } },
                { "name": "debug", "env": "DEBUG", "required": true, "requiredWhen": [{ "x": "y" }], "schema": { "type": "boolean" } },
                { "name": "since", "env": "SINCE", "required": false, "schema": { "type": "string", "x-telo-type": "Telo.Timestamp" } },
            ],
            "secrets": [{ "name": "key", "env": "API_KEY", "required": true, "schema": { "type": "string" } }],
            "ports": [{ "name": "http", "env": "PORT", "protocol": "http", "transport": "tcp", "exposure": "network" }],
        });
        let of = |path: &str, module: &str, kind: &str, fields: Value, required: bool| json!({ "path": path, "type": { "module": module, "name": kind }, "required": required, "fields": fields });
        let url = json!({ "url": { "env": "DB_URL", "required": true, "sensitive": true }, "schema": { "env": "DB_SCHEMA" } });
        let report = json!({ "needs": [
            of("db", "Sql", "Access", url, true),
            of("cache", "Sql", "Access", json!({ "url": { "env": "CACHE_URL", "required": true } }), false),
            of("site", "Telo", "PublicUrl", json!({ "url": { "env": "SITE" } }), true),
        ] });
        Application::read(inputs, report).unwrap()
    }

    fn judged(variables: &[(&str, &str)], needs: &[(&str, &[&str])]) -> Option<(String, String)> {
        let values = RecordedValues {
            variables: variables.iter().map(|(name, value)| ((*name).to_owned(), Some((*value).to_owned()))).collect(),
            needs: needs
                .iter()
                .map(|(need, fields)| ((*need).to_owned(), fields.iter().map(|field| (*field).to_owned()).collect()))
                .collect(),
        };
        check_values(&application(), &values).map(|error| (error.code, error.detail.unwrap()))
    }

    #[test]
    fn what_every_configuration_requires_is_missing_by_name() {
        let all = [("COUNT", "3"), ("MODE", "a"), ("API_KEY", "k")];
        assert_eq!(judged(&all, &[("db", &["url"])]), None);
        let (code, detail) = judged(&[("COUNT", "3")], &[]).unwrap();
        assert_eq!((code.as_str(), detail.as_str()), ("inputs_missing", "not set: MODE, API_KEY, db url"));
        // One set in part, though nothing requires it.
        let (code, detail) = judged(&all, &[("db", &["url"]), ("cache", &[])]).unwrap();
        assert_eq!((code.as_str(), detail.as_str()), ("inputs_missing", "not set: cache url"));
    }

    #[test]
    fn a_value_that_cannot_be_one_is_invalid_and_is_not_quoted() {
        let with = |name: &'static str, value: &'static str| {
            let mut all = vec![("COUNT", "3"), ("MODE", "a"), ("API_KEY", "k")];
            all.retain(|(known, _)| *known != name);
            all.push((name, value));
            judged(&all, &[("db", &["url"])])
        };
        for (name, value) in
            [("COUNT", "three"), ("COUNT", "0"), ("MODE", "c"), ("DEBUG", "yes"), ("PORT", "80"), ("DB_URL", "x")]
        {
            let (code, detail) = with(name, value).unwrap();
            assert_eq!(code, "inputs_invalid", "{name}");
            assert!(detail.contains(name), "{detail}");
        }
        assert_eq!(with("SINCE", "whenever"), None);
        assert_eq!(with("COUNT", "99999999999999999999"), None);
        assert_eq!(judged(&[], &[("site", &["url"])]).unwrap().0, "inputs_invalid");
        assert_eq!(judged(&[], &[("db", &["nope"])]).unwrap().0, "inputs_invalid");
    }
}
