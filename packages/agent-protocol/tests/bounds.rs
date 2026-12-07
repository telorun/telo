//! The bounds an answer and a report are read by, measured: each holds the worst of what it carries, and is
//! the smallest whole MiB that does. A text is at its bound in characters JSON writes six bytes for.

use serde_json::{json, Map, Value};
use telo_agent_protocol::bounds::*;
use telo_agent_protocol::*;

const MIB: usize = 1024 * 1024;

fn documents() -> Value {
    let vectors: Value = serde_json::from_str(include_str!("../conformance/documents.json")).unwrap();
    vectors["documents"].clone()
}

/// Text of `characters` characters, each written as `\u0001`.
fn free(characters: usize) -> String {
    "\u{1}".repeat(characters)
}

fn word(characters: usize) -> String {
    "a".repeat(characters)
}

fn id(prefix: &str) -> String {
    format!("{prefix}_{}", "A".repeat(64))
}

fn digest() -> String {
    format!("sha256:{}", "a".repeat(64))
}

const AT: &str = "2026-12-01T00:00:00.123456789Z";

/// The longest host: four labels of 63.
fn host() -> String {
    [word(63), word(63), word(63), word(63)].join(".")
}

/// An object of exactly `bytes` bytes of JSON.
fn json_of(bytes: usize) -> Value {
    json!({ "a": "x".repeat(bytes - r#"{"a":""}"#.len()) })
}

fn length(value: &Value) -> usize {
    serde_json::to_vec(value).unwrap().len()
}

fn outcome() -> Value {
    json!({ "code": word(64), "message": free(MESSAGE_CHARACTERS), "detail": free(MESSAGE_CHARACTERS) })
}

/// The smallest whole MiB that holds `bytes`.
fn mib_holding(bytes: usize) -> usize {
    bytes.div_ceil(MIB) * MIB
}

/// A deployment of exactly `bytes` bytes of JSON, its provenance and origin at their bounds, its variables making
/// up the rest.
fn deployment_of(bytes: usize) -> Value {
    let mut deployment = documents()["desired"]["deployments"][0]["deployment"].clone();
    deployment["provenance"] = json!({
        "repository": free(2048), "commit": "a".repeat(64), "path": free(1024), "dirty": true,
        "gitIgnoredFiles": 9_007_199_254_740_991_u64,
    });
    deployment["origin"] = json!({ "address": free(2048), "deploymentId": id("dpl"), "stage": word(63) });
    for at in 0.. {
        let now = length(&deployment);
        if now >= bytes {
            assert_eq!(now, bytes, "a deployment is padded to its size exactly");
            break;
        }
        let variable = |value: String| json!({ "name": format!("V{at}"), "source": { "from": "value", "value": value }, "need": null });
        let empty = length(&variable(String::new())) + 1;
        let value = "x".repeat((bytes - now).saturating_sub(empty).min(VALUE_CHARACTERS));
        deployment["environment"].as_array_mut().unwrap().push(variable(value));
    }
    deployment
}

fn contract() -> Value {
    json!({
        "application": { "name": free(256), "version": free(256), "description": free(8192) },
        "entry": free(2048),
        "inputs": json_of(INPUTS_BYTES),
        "needs": json_of(NEEDS_BYTES),
    })
}

fn facts() -> Value {
    let capabilities: Map<String, Value> = (0..CAPABILITIES)
        .map(|at| {
            let capability = json!({ "status": "unavailable", "code": free(64), "message": free(MESSAGE_CHARACTERS) });
            (format!("a{at:031}"), capability)
        })
        .collect();
    let offering = json!({
        "id": free(64), "name": free(128), "access": ["single-writer", "shared"], "defaultFor": ["single-writer", "shared"],
        "expandable": true, "guarantee": "single-machine", "performance": "standard",
    });
    let most = 9_007_199_254_740_991_u64;
    json!({
        "driver": {
            "name": word(32), "label": free(64), "settingsSchema": json_of(SETTINGS_SCHEMA_BYTES),
            "requirements": vec![free(MESSAGE_CHARACTERS); REQUIREMENTS],
        },
        "engine": { "name": free(128), "version": free(128), "apiVersion": free(64) },
        "machine": { "name": free(255), "system": free(255), "kernel": free(255) },
        "platform": { "os": free(32), "arch": free(32), "libc": free(32) },
        "capacity": { "cpuMillicores": most, "memoryMiB": most, "instances": most, "instance": { "cpuMillicores": most, "memoryMiB": most } },
        "allocated": { "cpuMillicores": most, "memoryMiB": most, "instances": most },
        "disk": { "totalMiB": most, "freeMiB": most },
        "limits": {
            "memoryMiB": most, "instance": { "cpuMillicores": most },
            "preparation": { "timeoutSeconds": most, "memoryMiB": most, "cpuMillicores": most },
            "grants": vec!["prepare"; GRANTS],
        },
        "routingAddresses": vec![free(255); ROUTING_ADDRESSES],
        "edge": edge(),
        "caSha256": "a".repeat(64),
        "storageOfferings": vec![offering; STORAGE_OFFERINGS],
        "capabilities": capabilities,
        "certificateHosts": vec![host(); HOSTS],
        "refusedHosts": vec![host(); HOSTS],
        "details": json_of(DETAILS_BYTES),
    })
}

/// The longest IP address there is.
const LONGEST_IP: &str = "0000:0000:0000:0000:0000:ffff:255.255.255.255";

fn edge() -> Value {
    json!({ "url": format!("https://{}", word(292)), "ca": free(CERTIFICATES_BYTES) })
}

/// A report at its worst but for its items.
fn report() -> Value {
    let most = 9_007_199_254_740_991_u64;
    json!({
        "run": word(64), "sequence": most, "at": AT, "revision": free(128), "completeSince": most,
        "agent": { "version": free(128), "generation": most, "features": vec![word(64); FEATURES] },
        "facts": facts(),
        "update": { "version": free(128), "status": "failed", "outcome": outcome() },
        "teardown": { "purge": true },
        "environments": [], "volumes": [], "preparations": [], "checks": [], "forwards": [],
    })
}

fn environment_item() -> Value {
    let instance = json!({
        "label": word(32), "deploymentId": id("dpl"), "state": "unready", "run": 9_007_199_254_740_991_u64,
        "startedAt": AT, "readyAt": AT, "health": { "checkedAt": AT, "ready": false, "accepting": false },
        "lastExit": { "at": AT, "code": i32::MIN, "signal": free(32), "reason": "out_of_memory" },
    });
    let route = json!({
        "need": word(1024), "port": word(128), "at": { "type": "host", "host": host() }, "use": "address",
        "routing": "refused", "tls": "issuing", "certificate": { "issuer": free(255), "notAfter": AT },
        "message": free(MESSAGE_CHARACTERS), "checkedAt": AT,
    });
    let mut held = deployment_of(DEPLOYMENT_BYTES);
    held["contract"] = contract();
    json!({
        "environmentId": id("env"), "generation": 9_007_199_254_740_991_u64, "relation": "unlisted",
        "names": { "project": free(128), "stage": free(128), "app": free(128), "label": word(24) },
        "state": "running",
        "deployment": { "deploymentId": id("dpl"), "status": "failed", "startedAt": AT, "finishedAt": AT, "outcome": outcome() },
        "serving": { "deploymentId": id("dpl"), "closureDigest": digest(), "since": AT },
        "health": "degraded",
        "replicas": { "wanted": 9_007_199_254_740_991_u64, "ready": 9_007_199_254_740_991_u64 },
        "scaling": outcome(),
        "instances": vec![instance; INSTANCES],
        "routes": vec![route; ROUTES],
        "held": { "deployment": held, "replicas": REPLICAS, "suspended": false, "volumeIds": vec![id("vol"); MOUNTS] },
        "movedToTargetId": id("tgt"),
    })
}

fn volume_item() -> Value {
    json!({
        "volumeId": id("vol"), "generation": 1, "relation": "ahead", "environmentId": id("env"), "state": "failing",
        "capacityMiB": 9_007_199_254_740_991_u64, "usedMiB": 9_007_199_254_740_991_u64, "directory": free(4096),
        "outcome": outcome(),
        "copy": { "id": id("vcp"), "round": 9_007_199_254_740_991_u64, "sentChunk": 9_007_199_254_740_991_u64,
                  "appliedChunk": 9_007_199_254_740_991_u64, "complete": false },
    })
}

fn preparation_item() -> Value {
    let diagnostic =
        Diagnostic { severity: Some(free(32)), code: Some(free(128)), message: free(DIAGNOSTIC_CHARACTERS), file: None, line: None, column: None }
            .located(Some("a/".repeat(500)), Some(9_007_199_254_740_991), Some(9_007_199_254_740_991));
    let refusal = PreparationRefusal { code: free(128), message: free(DIAGNOSTIC_CHARACTERS) };
    let (mut diagnostics, mut refusals) = (vec![diagnostic; DIAGNOSTICS], vec![refusal; DIAGNOSTICS]);
    fit_diagnostics(&mut diagnostics, &mut refusals);
    let most = 9_007_199_254_740_991_u64;
    json!({
        "id": id("prp"), "generation": most, "fencingToken": most, "status": "succeeded",
        "closure": { "key": digest(), "digest": digest(), "bytes": most, "unpackedBytes": most, "files": most },
        "contract": contract(), "outcome": outcome(), "diagnostics": diagnostics, "refusals": refusals,
    })
}

fn forward_item() -> Value {
    json!({
        "environmentId": id("env"), "generation": 9_007_199_254_740_991_u64, "relation": "unlisted",
        "state": "refused", "from": vec![LONGEST_IP; ROUTING_ADDRESSES], "message": free(MESSAGE_CHARACTERS),
    })
}

fn session_item() -> Value {
    let event = json!({ "seq": 9_007_199_254_740_991_u64, "event": json_of(FRONT_EVENT_BYTES) });
    let route = json!({ "host": host(), "port": 65_535, "state": "unprogrammed", "reason": free(MESSAGE_CHARACTERS) });
    json!({
        "sessionId": word(32), "generation": 9_007_199_254_740_991_u64, "state": "failed",
        "message": free(MESSAGE_CHARACTERS),
        "front": { "generation": 9_007_199_254_740_991_u64, "features": vec![word(64); 32], "instance": "a".repeat(32),
                   "expiresAt": AT },
        "events": vec![event; SESSION_EVENTS], "routes": vec![route; SESSION_ROUTES],
        "agent": { "code": "agent_runtime_unavailable", "reason": free(SESSION_AGENT_REASON_BYTES) },
    })
}

fn share_item() -> Value {
    let route = json!({ "host": host(), "state": "unprogrammed", "reason": free(MESSAGE_CHARACTERS) });
    json!({ "shareId": word(12), "generation": 9_007_199_254_740_991_u64, "routes": vec![route; SHARE_HOSTS] })
}

fn check_item() -> Value {
    let result = json!({ "code": free(64), "status": "fail", "message": free(MESSAGE_CHARACTERS) });
    json!({ "id": id("chk"), "generation": 1, "finishedAt": AT, "results": vec![result; CHECK_RESULTS] })
}

#[test]
fn a_report_holds_its_worst_item_beside_the_agents_worst_facts() {
    let items = [
        ("environments", environment_item()),
        ("volumes", volume_item()),
        ("preparations", preparation_item()),
        ("checks", check_item()),
        ("forwards", forward_item()),
        ("sessions", session_item()),
        ("shares", share_item()),
    ];
    let mut worst = 0;
    for (list, item) in items {
        let mut body = report();
        body[list] = json!([item]);
        let bytes = serde_json::to_vec(&body).unwrap();
        read_observed(&bytes).unwrap_or_else(|refused| panic!("{list}: {refused}"));
        worst = worst.max(bytes.len());
    }
    assert_eq!(OBSERVED_BYTES, mib_holding(worst), "the worst report is {worst} bytes");
    eprintln!("the worst report is {worst} bytes");
    // As many items as a report holds, each as small as one is.
    let mut body = documents()["observed"].clone();
    let small = documents()["observed"]["volumes"][0].clone();
    body["environments"] = json!([]);
    body["preparations"] = json!([]);
    body["checks"] = json!([]);
    body["forwards"] = json!([]);
    body["sessions"] = json!([]);
    body["shares"] = json!([]);
    body["volumes"] = json!(vec![small; OBSERVED_ITEMS]);
    let bytes = serde_json::to_vec(&body).unwrap();
    assert!(read_observed(&bytes).is_ok() && bytes.len() <= OBSERVED_BYTES);
}

#[test]
fn diagnostics_are_kept_as_they_fit() {
    let diagnostic = Diagnostic {
        severity: None,
        code: None,
        message: "x".repeat(DIAGNOSTIC_CHARACTERS),
        file: None,
        line: None,
        column: None,
    };
    let refusal = PreparationRefusal { code: "a".into(), message: "x".repeat(DIAGNOSTIC_CHARACTERS) };
    let (mut diagnostics, mut refusals) = (vec![diagnostic; DIAGNOSTICS], vec![refusal; DIAGNOSTICS / 2]);
    fit_diagnostics(&mut diagnostics, &mut refusals);
    assert!(diagnostics_bytes(&diagnostics, &refusals) <= PREPARATION_DIAGNOSTICS_BYTES);
    // The refusals come first, all of them; the diagnostics take what is left.
    assert_eq!(refusals.len(), DIAGNOSTICS / 2);
    assert!(!diagnostics.is_empty() && diagnostics.len() < DIAGNOSTICS);
}

/// An environment item at its worst: a deployment at its bound, every route, and one retained version.
fn present_environment() -> Value {
    let route = json!({
        "need": word(1024), "port": word(128), "at": { "type": "host", "host": host() }, "use": "address",
        "certificate": { "type": "internal" },
        "forwardedFrom": vec![LONGEST_IP; ROUTING_ADDRESSES], "certificateAttempt": 9_007_199_254_740_991_u64,
    });
    let artifact = json!({ "type": "image", "reference": free(512), "digest": digest() });
    let retained = json!({
        "deploymentId": id("dpl"),
        "closure": { "key": digest(), "digest": digest(), "bytes": 9_007_199_254_740_991_u64, "missing": false },
        "runtime": { "telo": free(128), "kernel": free(32), "artifacts": vec![artifact; ARTIFACTS] },
    });
    json!({
        "state": "present", "environmentId": id("env"), "generation": 9_007_199_254_740_991_u64,
        "names": { "project": free(128), "stage": free(128), "app": free(128), "label": word(24) },
        "deployment": deployment_of(DEPLOYMENT_BYTES),
        "retained": [retained],
        "replicas": REPLICAS, "suspended": false, "routes": vec![route; ROUTES], "holdSeconds": HOLD_SECONDS,
    })
}

/// An answer at its worst but for its items.
fn answer() -> Value {
    let mut answer = documents()["desired"].clone();
    for list in ["deployments", "volumes", "preparations", "logTails", "checks", "forwards", "removed"] {
        answer[list] = json!([]);
    }
    answer["cursor"] = json!(free(256));
    answer["listing"] = json!({ "complete": false });
    answer["features"] = json!(vec![word(64); FEATURES]);
    answer["controlPlaneCa"] = json!(free(CERTIFICATES_BYTES));
    answer["release"] = json!({ "version": free(128), "reference": free(512), "update": "automatic" });
    answer["teardown"] = json!({ "purge": true });
    answer["controlPlaneHosts"] = json!(vec![host(); CONTROL_PLANE_HOSTS]);
    answer["settings"] = json!({
        "generation": 9_007_199_254_740_991_u64, "values": json_of(SETTINGS_BYTES), "grants": vec!["prepare"; GRANTS],
    });
    answer
}

#[test]
fn an_item_holds_a_deployment_at_its_bound_with_every_route() {
    let item = present_environment();
    assert!(length(&item) <= DESIRED_ITEM_BYTES, "the worst item is {} bytes", length(&item));
    let mut body = answer();
    body["deployments"] = json!([item]);
    read_desired(&serde_json::to_vec(&body).unwrap()).unwrap();
}

#[test]
fn a_forward_with_every_route_is_an_item_within_its_bound() {
    let at = json!({ "type": "host", "host": host() });
    let route = json!({ "at": at, "to": at, "certificate": { "type": "acme" } });
    let item = json!({
        "state": "present", "environmentId": id("env"), "generation": 9_007_199_254_740_991_u64,
        "edge": edge(), "routes": vec![route; ROUTES],
    });
    check_desired_item(DesiredKind::Forward, &serde_json::to_vec(&item).unwrap()).unwrap();
    let mut body = answer();
    body["forwards"] = json!([item]);
    read_desired(&serde_json::to_vec(&body).unwrap()).unwrap();
}

#[test]
fn an_answer_holds_its_worst_head_and_one_item_at_its_bound() {
    let mut item = present_environment();
    let padding = DESIRED_ITEM_BYTES - length(&item);
    // Up to its bound, by more of what it is wanted to know.
    item["deployment"] = deployment_of(DEPLOYMENT_BYTES + padding);
    assert_eq!(length(&item), DESIRED_ITEM_BYTES);
    let mut body = answer();
    body["deployments"] = json!([item]);
    let bytes = serde_json::to_vec(&body).unwrap();
    read_desired(&bytes).unwrap();
    assert_eq!(DESIRED_BYTES, mib_holding(bytes.len()), "the worst answer is {} bytes", bytes.len());
    eprintln!("the worst answer is {} bytes", bytes.len());
}

#[test]
fn a_deployment_is_checked_as_its_target_is_sent_it() {
    let mut deployment = documents()["desired"]["deployments"][0]["deployment"].clone();
    deployment["inputs"] = json!({ "enc": "A".repeat(43), "ciphertext": "A".repeat(CIPHERTEXT_CHARACTERS + 1) });
    let sent = serde_json::to_vec(&deployment).unwrap();
    assert!(sent.len() < DEPLOYMENT_BYTES);
    let refused = check_deployment(&sent).unwrap_err();
    assert_eq!((refused.pointer.as_str(), refused.bound), ("/inputs/ciphertext", true), "{refused}");
    // What is refused for another reason than a bound says so.
    deployment["inputs"]["ciphertext"] = json!("not base64url!");
    let refused = check_deployment(&serde_json::to_vec(&deployment).unwrap()).unwrap_err();
    assert_eq!((refused.pointer.as_str(), refused.bound), ("/inputs/ciphertext", false), "{refused}");
    // A target is sent at most its bound, whatever is within it.
    check_deployment(&serde_json::to_vec(&deployment_of(DEPLOYMENT_BYTES)).unwrap()).unwrap();
    let refused = check_deployment(&serde_json::to_vec(&deployment_of(DEPLOYMENT_BYTES + 1)).unwrap()).unwrap_err();
    assert_eq!((refused.pointer.as_str(), refused.bound), ("", true), "{refused}");
    assert_eq!(refused.message, format!("must hold at most {DEPLOYMENT_BYTES} bytes of JSON"));
}

#[test]
fn an_item_is_held_to_its_bound_at_the_longest_generation() {
    let mut item = present_environment();
    let padding = DESIRED_ITEM_BYTES - length(&item);
    item["deployment"] = deployment_of(DEPLOYMENT_BYTES + padding);
    check_desired_item(DesiredKind::Environment, &serde_json::to_vec(&item).unwrap()).unwrap();
    // One byte more, at a short generation that keeps it within the bound as it is, could be sent at the longest.
    item["generation"] = json!(1);
    let last = item["deployment"]["environment"].as_array_mut().unwrap().last_mut().unwrap();
    last["source"]["value"] = json!(format!("{}x", last["source"]["value"].as_str().unwrap()));
    assert!(length(&item) < DESIRED_ITEM_BYTES);
    let refused = check_desired_item(DesiredKind::Environment, &serde_json::to_vec(&item).unwrap());
    assert!(refused.as_ref().is_err_and(|refused| refused.bound && refused.pointer.is_empty()), "{refused:?}");
}
