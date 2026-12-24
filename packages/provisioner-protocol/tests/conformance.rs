use serde_json::{json, Value};
use std::fs;
use std::time::Duration;
use telorun_provisioner_protocol::*;

fn vectors(name: &str) -> Value {
    let path = format!("{}/conformance/{name}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"))).unwrap()
}

fn items<'a>(value: &'a Value, key: &str) -> &'a Vec<Value> {
    value[key].as_array().unwrap_or_else(|| panic!("{key} is not an array"))
}

fn bytes(value: &Value) -> Vec<u8> {
    serde_json::to_vec(value).unwrap()
}

#[test]
fn claim_ids() {
    let v = vectors("ids.json");
    for id in items(&v, "valid") {
        let text = id.as_str().unwrap();
        assert_eq!(ClaimId::parse(text).unwrap().as_str(), text);
    }
    for case in items(&v, "invalid") {
        let err = ClaimId::parse(case["id"].as_str().unwrap()).unwrap_err();
        assert_eq!(err.to_string(), case["error"].as_str().unwrap(), "{}", case["id"]);
    }
    for case in items(&v, "controlPlane") {
        let got = ClaimId::from_control_plane_id(case["id"].as_str().unwrap());
        match case.get("claimId") {
            Some(id) => assert_eq!(got.unwrap().as_str(), id.as_str().unwrap()),
            None => assert_eq!(got.unwrap_err().to_string(), case["error"].as_str().unwrap()),
        }
    }
}

#[test]
fn claim_id_makes_its_path() {
    assert_eq!(ClaimId::parse("abcdefgh").unwrap().path(), "/v1/claims/abcdefgh");
}

fn check_shape<T: std::fmt::Debug>(section: &Value, read: impl Fn(&[u8]) -> Result<T, ShapeError>) {
    for body in items(section, "valid") {
        read(&bytes(body)).unwrap_or_else(|e| panic!("{body}: {e}"));
    }
    for case in items(section, "invalid") {
        let err = read(&bytes(&case["body"])).unwrap_err();
        assert_eq!(err.to_string(), case["error"].as_str().unwrap(), "{}", case["body"]);
    }
}

#[test]
fn bodies_are_read_as_the_schema_says() {
    let v = vectors("bodies.json");
    check_shape(&v["offering"], Offering::from_slice);
    check_shape(&v["claimRequest"], ClaimRequest::from_slice);
    check_shape(&v["claimValues"], ClaimValues::from_slice);
    check_shape(&v["pending"], Pending::from_slice);
}

#[test]
fn retry_after_backoff_and_delay() {
    let v = vectors("retry.json");
    for case in items(&v, "retryAfter") {
        let want = case["seconds"].as_u64().map(Duration::from_secs);
        assert_eq!(retry_after(case["header"].as_str().unwrap()), want, "{}", case["header"]);
    }
    for case in items(&v, "backoff") {
        let attempt = case["attempt"].as_u64().unwrap() as u32;
        assert_eq!(backoff(attempt), Duration::from_secs(case["seconds"].as_u64().unwrap()), "attempt {attempt}");
    }
    for case in items(&v, "delayAfter") {
        let attempt = case["attempt"].as_u64().unwrap() as u32;
        let got = delay_after(case["header"].as_str(), attempt);
        assert_eq!(got, Duration::from_secs(case["seconds"].as_u64().unwrap()), "{case}");
    }
}

fn call_of(name: &str) -> Call {
    match name {
        "getOffering" => Call::GetOffering,
        "putClaim" => Call::PutClaim,
        "deleteClaim" => Call::DeleteClaim,
        other => panic!("call {other}"),
    }
}

fn body_of(case: &Value) -> Vec<u8> {
    if let Some(text) = case.get("bodyText") {
        return text.as_str().unwrap().as_bytes().to_vec();
    }
    if let Some(n) = case.get("bodyOfBytes") {
        let mut body = br#"{"internal":{}}"#.to_vec();
        body.resize(n.as_u64().unwrap() as usize, b' ');
        return body;
    }
    if let Some(f) = case.get("fieldBytes") {
        let value = "a".repeat(f["length"].as_u64().unwrap() as usize);
        return bytes(&json!({ "internal": { f["field"].as_str().unwrap(): value } }));
    }
    case.get("body").map(bytes).unwrap_or_default()
}

fn describe(outcome: &Outcome) -> Value {
    match outcome {
        Outcome::Offering(o) => json!({ "kind": "offering", "type": { "module": o.need_type.module, "name": o.need_type.name },
            "version": o.version, "features": o.features, "external": o.external }),
        Outcome::Ready(v) => json!({ "kind": "ready", "internal": v.internal, "external": v.external }),
        Outcome::Gone => json!({ "kind": "gone" }),
        Outcome::Pending { reason, message, delay } => json!({ "kind": "pending",
            "reason": match reason { PendingReason::Accepted => "accepted", PendingReason::Transient => "transient", PendingReason::Malformed => "malformed" },
            "message": message, "delaySeconds": delay.as_secs() }),
        Outcome::Refused { message } => json!({ "kind": "refused", "message": message }),
    }
}

/// Field-size cases state their sizes instead of holding 32 KiB of text.
fn summarize(mut value: Value) -> Value {
    if value["kind"] == "ready" && value["internal"].as_object().is_some_and(|m| m.values().any(|v| v.as_str().is_some_and(|s| s.len() > 100))) {
        let sizes: serde_json::Map<String, Value> =
            value["internal"].as_object().unwrap().iter().map(|(k, v)| (k.clone(), json!(v.as_str().unwrap().len()))).collect();
        value.as_object_mut().unwrap().remove("internal");
        value["internalFieldBytes"] = Value::Object(sizes);
    }
    value
}

#[test]
fn answers_are_classified_into_outcomes() {
    let v = vectors("answers.json");
    for case in items(&v, "cases") {
        let name = case["name"].as_str().unwrap();
        let attempt = case["attempt"].as_u64().unwrap_or(0) as u32;
        let outcome = if let Some(kind) = case.get("transport") {
            classify_transport(
                match kind.as_str().unwrap() {
                    "refused" => TransportFailure::Refused,
                    "reset" => TransportFailure::Reset,
                    "timedOut" => TransportFailure::TimedOut,
                    other => panic!("transport {other}"),
                },
                attempt,
            )
        } else {
            let body = body_of(case);
            let header = |n: &str| case["headers"][n].as_str().map(str::to_owned);
            let (retry, content) = (header("retry-after"), header("content-type"));
            let answer = Answer {
                status: case["status"].as_u64().unwrap() as u16,
                retry_after: retry.as_deref(),
                content_type: content.as_deref(),
                body: &body,
            };
            classify(call_of(case["call"].as_str().unwrap()), &answer, attempt)
        };
        assert_eq!(summarize(describe(&outcome)), case["outcome"], "{name}");
    }
}

#[test]
fn secret_values_stay_out_of_debug_and_errors() {
    let values = ClaimValues::from_slice(br#"{"internal":{"url":"hunter2-secret"},"external":{"url":"hunter3-secret"}}"#).unwrap();
    let shown = format!("{values:?} {:?}", Outcome::Ready(values.clone()));
    assert!(!shown.contains("secret") && shown.contains("url=<redacted>"), "{shown}");
    for body in [&br#"{"internal":{"url":"hunter2-secret","n":5}}"#[..], br#"{"internal":{"url":"hunter2-secret"} trailing hunter2-secret"#] {
        let outcome = classify(Call::PutClaim, &Answer { status: 200, retry_after: None, content_type: None, body }, 0);
        assert!(!format!("{outcome:?}").contains("hunter2"), "{outcome:?}");
    }
}

#[test]
fn schema_names_the_shapes_the_readers_read() {
    let schema: Value = serde_json::from_str(include_str!("../provisioner-protocol-schema.json")).unwrap();
    for name in ["Offering", "ClaimRequest", "ClaimValues", "Pending", "Problem", "ClaimId"] {
        assert!(schema["$defs"].get(name).is_some(), "{name}");
    }
    assert_eq!(schema["$defs"]["ClaimId"]["pattern"], "^[a-z][a-z0-9]{7,31}$");
}
