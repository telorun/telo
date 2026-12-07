//! `conformance/documents.json` and `closure-key.json`, and what no vector holds.

use serde_json::{json, Map, Value};
use telo_agent_protocol::*;

fn vectors(text: &str) -> Value {
    serde_json::from_str(text).unwrap()
}

fn documents() -> Value {
    vectors(include_str!("../conformance/documents.json"))
}

fn rows<'a>(value: &'a Value) -> impl Iterator<Item = &'a Value> {
    let rows = value.as_array().unwrap();
    assert!(!rows.is_empty());
    rows.iter()
}

/// A body's text with every object's members in the order of their names' bytes: which item first passes a bound
/// shared by several lists depends on the order the lists are read in, and `Value`'s own order changes with
/// `serde_json`'s `preserve_order`, which another crate of the workspace turns on.
fn text(value: &Value) -> String {
    match value {
        Value::Object(members) => {
            let mut members: Vec<_> = members.iter().collect();
            members.sort_by(|a, b| a.0.cmp(b.0));
            let members: Vec<_> = members
                .iter()
                .map(|(name, value)| format!("{}:{}", Value::String((*name).clone()), text(value)))
                .collect();
            format!("{{{}}}", members.join(","))
        }
        Value::Array(items) => format!("[{}]", items.iter().map(text).collect::<Vec<_>>().join(",")),
        other => other.to_string(),
    }
}

/// A body read by its name's reader and written back.
fn read(name: &str, body: &Value) -> Result<Value, ShapeError> {
    let body = text(body);
    let body = body.as_bytes();
    fn written<T: serde::Serialize>(read: T) -> Value {
        serde_json::to_value(read).unwrap()
    }
    match name {
        "enrollRequest" => read_enroll_request(body).map(written),
        "enrollResponse" => read_enroll_response(body).map(written),
        "desired" => read_desired(body).map(written),
        "observed" => read_observed(body).map(written),
        "observedResponse" => read_observed_response(body).map(written),
        "logBatch" => read_log_batch(body).map(written),
        "logBatchResponse" => read_log_batch_response(body).map(written),
        "closureStored" => read_closure_stored(body).map(written),
        _ => panic!("no document {name}"),
    }
}

/// A document with one member set, or taken out where there is no value, by its pointer.
fn set(document: &mut Value, pointer: &str, value: Option<&Value>) {
    let (holder, name) = pointer.rsplit_once('/').unwrap();
    let name = name.replace("~1", "/").replace("~0", "~");
    match (document.pointer_mut(holder).unwrap(), value) {
        (Value::Object(members), Some(value)) => drop(members.insert(name, value.clone())),
        (Value::Object(members), None) => drop(members.remove(&name).unwrap()),
        (Value::Array(items), Some(value)) => items[name.parse::<usize>().unwrap()] = value.clone(),
        _ => panic!("{pointer}"),
    }
}

/// A document as a row changes it: one member by its pointer, each of `changes`, or a list made of `times`
/// copies of one item (`repeat`).
fn changed(document: &Value, row: &Value) -> Value {
    let mut document = document.clone();
    if let Some(repeat) = row.get("repeat") {
        let item = document.pointer(repeat["of"].as_str().unwrap()).unwrap().clone();
        let list = vec![item; usize::try_from(repeat["times"].as_u64().unwrap()).unwrap()];
        set(&mut document, repeat["list"].as_str().unwrap(), Some(&Value::Array(list)));
    } else if let Some(changes) = row.get("changes") {
        for change in changes.as_array().unwrap() {
            set(&mut document, change["pointer"].as_str().unwrap(), change.get("value"));
        }
    } else {
        set(&mut document, row["pointer"].as_str().unwrap(), row.get("value"));
    }
    document
}

#[test]
fn every_document_is_read_whole_and_written_as_it_was() {
    let vectors = documents();
    for (name, document) in vectors["documents"].as_object().unwrap() {
        assert_eq!(read(name, document).as_ref(), Ok(document), "{name}");
    }
}

#[test]
fn what_an_agent_sends_is_closed_and_one_member_is_refused() {
    let vectors = documents();
    for row in rows(&vectors["refused"]) {
        let document = row["document"].as_str().unwrap();
        let refused =
            read(document, &changed(&vectors["documents"][document], row)).expect_err(&row["name"].to_string());
        assert_eq!(refused.pointer, row["pointer"], "{}: {refused}", row["name"]);
    }
}

#[test]
fn what_is_within_the_bounds_is_read() {
    let vectors = documents();
    for row in rows(&vectors["accepted"]) {
        let document = row["document"].as_str().unwrap();
        read(document, &changed(&vectors["documents"][document], row))
            .unwrap_or_else(|refused| panic!("{}: {refused}", row["name"]));
    }
}

#[test]
fn what_an_agent_reads_is_open_and_carried() {
    let vectors = documents();
    for row in rows(&vectors["carried"]) {
        let document = changed(&vectors["documents"]["desired"], row);
        let read = read("desired", &document).unwrap_or_else(|refused| panic!("{}: {refused}", row["name"]));
        // A member that is not known is ignored; a word or a kind that is not known is written as it was.
        if vectors["documents"]["desired"].pointer(row["pointer"].as_str().unwrap()).is_some() {
            assert_eq!(read, document, "{}", row["name"]);
        }
    }
}

#[test]
fn what_would_be_guessed_is_refused_in_an_answer_too() {
    let vectors = documents();
    for row in rows(&vectors["strict"]) {
        let refused =
            read("desired", &changed(&vectors["documents"]["desired"], row)).expect_err(&row["name"].to_string());
        assert_eq!(&refused.pointer, row.get("refused").unwrap_or(&row["pointer"]).as_str().unwrap(), "{refused}");
    }
}

#[test]
fn an_item_is_checked_as_its_agent_reads_it_in_an_answer() {
    let vectors = documents();
    let base = &vectors["documents"]["desired"];
    let lists = [
        ("deployments", DesiredKind::Environment),
        ("volumes", DesiredKind::Volume),
        ("preparations", DesiredKind::Preparation),
        ("logTails", DesiredKind::LogTail),
        ("checks", DesiredKind::Check),
        ("forwards", DesiredKind::Forward),
        ("sessions", DesiredKind::Session),
        ("shares", DesiredKind::Share),
    ];
    let of_desired = |row: &&Value| row.get("document").is_none_or(|document| document == "desired");
    let answers = ["accepted", "carried", "strict"]
        .iter()
        .flat_map(|rows| vectors[rows].as_array().unwrap().iter().filter(of_desired))
        .map(|row| changed(base, row));
    let (mut held, mut refused) = (0, 0);
    for answer in std::iter::once(base.clone()).chain(answers) {
        for (list, kind) in &lists {
            for item in answer[list].as_array().into_iter().flatten() {
                let mut alone = base.clone();
                for (other, _) in &lists {
                    alone[*other] = json!([]);
                }
                alone["removed"] = json!([]);
                alone[*list] = json!([item]);
                let read = read_desired(alone.to_string().as_bytes());
                let checked = check_desired_item(kind.clone(), item.to_string().as_bytes());
                assert_eq!(read.is_ok(), checked.is_ok(), "{list}: {item}: {read:?} {checked:?}");
                match checked {
                    Ok(()) => held += 1,
                    Err(_) => refused += 1,
                }
            }
        }
    }
    assert!(held > 0 && refused > 0, "{held} held, {refused} refused");
}

#[test]
fn a_kind_is_found_wherever_its_word_stands() {
    let line = |rest: &str| {
        let line = format!(
            r#"{{"time":"2026-12-01T00:00:10Z","content":{{"text":"hi","kind":"text"}},"instance":"a1","deploymentId":null,"run":0{rest},"stream":null,"truncated":false,"type":"line"}}"#
        );
        read_log_batch(format!(r#"{{"tailId":"ltl_0000000001","sequence":0,"entries":[{line}]}}"#).as_bytes())
    };
    let batch = line("").unwrap();
    assert!(matches!(&batch.entries[0], LogEntry::Line(line) if matches!(&line.content, LogContent::Text(_))));
    assert_eq!(line(r#","pid":1"#).unwrap_err().pointer, "/entries/0/pid");
    assert_eq!(line(r#","run":1"#).unwrap_err().pointer, "/entries/0/run");
}

#[test]
fn a_body_that_is_not_json_is_refused_whole() {
    let batch = documents()["documents"]["logBatch"].to_string();
    for body in ["", "{", &format!("{batch} {{}}"), &batch[..batch.len() - 1], "nope", "\u{feff}{}"] {
        let refused = read_log_batch(body.as_bytes()).unwrap_err();
        assert_eq!((refused.pointer.as_str(), refused.message.as_str()), ("", "is not JSON"), "{body}");
    }
    assert_eq!(read_log_batch(b"[]").unwrap_err().message, "must be an object");
    let twice = r#"{"tailId":"ltl_0000000001","tailId":"ltl_0000000002"}"#;
    assert_eq!(read_log_batch(twice.as_bytes()).unwrap_err().pointer, "/tailId");
}

#[test]
fn a_held_value_is_read_back_from_a_ledger() {
    let desired: Desired = serde_json::from_value(documents()["documents"]["desired"].clone()).unwrap();
    assert_eq!(desired.removed, vec![Removed { kind: DesiredKind::LogTail, id: "ltl_0000000009".into() }]);
    let kept = serde_json::to_string(&desired.deployments).unwrap();
    assert_eq!(serde_json::from_str::<Vec<DesiredEnvironment>>(&kept).unwrap(), desired.deployments);
    let refused = serde_json::from_str::<Vec<DesiredEnvironment>>(r#"[{"state":"gone"}]"#).unwrap_err().to_string();
    assert!(refused.contains("/state must be one of present, absent"), "{refused}");
}

#[test]
fn a_settings_schema_is_held_to_what_is_read() {
    let mut facts: Facts = serde_json::from_value(documents()["documents"]["enrollRequest"]["facts"].clone()).unwrap();
    let schema = settings_schema(&facts).unwrap().unwrap();
    assert_eq!(schema.violations(&json!({ "memoryMiB": 1 }))[0].pointer, "/memoryMiB");
    facts.driver.settings_schema = json!({ "properties": { "a": { "oneOf": [] } } }).as_object().cloned();
    assert_eq!(settings_schema(&facts).unwrap_err().pointer, "/facts/driver/settingsSchema/properties/a/oneOf");
    facts.driver.settings_schema = None;
    assert!(settings_schema(&facts).unwrap().is_none());
}

#[test]
fn closures_are_named_by_what_they_are_made_from() {
    let vectors = vectors(include_str!("../conformance/closure-key.json"));
    for row in rows(&vectors["rows"]) {
        let identity = &row["identity"];
        let mut version = identity["version"].clone();
        // Where it was had is no part of what it is.
        version["ref"] = "oci://registry.example/acme/shop".into();
        let version: PreparedVersion = serde_json::from_value(version).unwrap();
        let platform: ClosurePlatform = serde_json::from_value(identity["platform"].clone()).unwrap();
        let key = closure_key(&ClosureIdentity {
            version: &version,
            runtime: identity["runtime"].as_str().unwrap(),
            platform: &platform,
            contract: identity["contract"].as_u64().unwrap(),
        });
        assert_eq!(key, row["key"], "{}", row["name"]);
    }
}

#[test]
fn the_requests_are_one_table_both_sides_read() {
    let digest = format!("sha256:{}", "a".repeat(64));
    let parameters =
        [("key", digest.as_str()), ("digest", digest.as_str()), ("copy", digest.as_str()), ("n", digest.as_str())];
    let url = agent_url("https://telo.example.com/acme", AgentRequestId::GetClosure, &parameters, &[]).unwrap();
    assert_eq!(url, format!("https://telo.example.com/acme/agent/v1/closures/sha256%3A{}", "a".repeat(64)));
    let url = agent_url("https://telo.example.com/", AgentRequestId::Desired, &[], &[("after", "r 1")]).unwrap();
    assert_eq!(url, "https://telo.example.com/agent/v1/desired?after=r+1");
    for request in &AGENT_REQUESTS {
        assert_eq!(request.id.definition().id, request.id);
        let url = agent_url("https://x.example", request.id, &parameters, &[]).unwrap();
        let path = url.strip_prefix("https://x.example/agent/v1").unwrap();
        let (matched, found) = match_agent_request(request.method, path).unwrap();
        assert_eq!(matched.id, request.id);
        assert!(found.values().all(|value| *value == digest));
        assert_eq!(found.is_empty(), !request.path.contains('{'));
    }
    assert!(agent_url("https://x.example", AgentRequestId::GetClosure, &[], &[]).is_err());
    let url = agent_url("https://x.example", AgentRequestId::PutVolumeCopyChunk, &[("copy", "vcp_1"), ("n", "7")], &[]);
    assert_eq!(url.unwrap(), "https://x.example/agent/v1/volume-copies/vcp_1/chunks/7");
    for (method, path) in [
        ("DELETE", "/closures/x"),
        ("GET", "/closures/a/b"),
        ("GET", "/closures/"),
        ("GET", "/closures/%E0%A4%A"),
        // What is held is carried on the entry of a report: there is no request of its own.
        ("PUT", "/held/env_0000000001"),
    ] {
        assert!(match_agent_request(method, path).is_none(), "{method} {path}");
    }
}

#[test]
fn requests_carry_the_agents_credential_and_a_fencing_token_that_is_a_number() {
    let header = agent_authorization("agt_0000000001", "se:cret");
    let parsed = parse_agent_authorization(Some(&header));
    assert_eq!(parsed, Some(("agt_0000000001".into(), "se:cret".into())));
    assert_eq!(parse_agent_authorization(Some(header.trim_end_matches('='))), parsed);
    for other in ["", "Bearer tet_x", "Basic !", "Basic dXNlcjpzZWNyZXQ=", "Basic YWd0XzAwMDAwMDAwMDE=", "Basic "] {
        assert_eq!(parse_agent_authorization(Some(other)), None, "{other}");
    }
    assert_eq!(parse_agent_authorization(None), None);
    let tokens = ["7", "0", "-1", "+1", "07", "1e3", "", "99999999999999999"];
    assert_eq!(
        tokens.map(|token| parse_fencing_token(Some(token))),
        [Some(7), None, None, None, None, None, None, None]
    );
}

#[test]
fn every_secret_is_taken_out_however_it_is_spelled() {
    let input = |value: &str, secret| Input { value: value.into(), secret };
    let inputs = Inputs {
        values: [
            ("KEY", input("sk_live_123", true)),
            ("LONGER", input("sk_live_123456", true)),
            ("QUOTED", input("pa\"ss\\word", true)),
            ("LINES", input("-----BEGIN-----\r\nMIIEvQIBADAN\n", true)),
            ("BEYOND", input("zażółć-gęślą", true)),
            ("SHORT", input("eu", true)),
            ("PUBLIC", input("https://shop.example.com", false)),
        ]
        .map(|(name, input)| (name.to_owned(), input))
        .into(),
    };
    let redactor = Redactor::new(&inputs);
    for (text, redacted) in [
        ("key sk_live_123456 then sk_live_123", "key [redacted] then [redacted]"),
        ("MIIEvQIBADAN", "[redacted]"),
        ("ż zażółć-gęślą ż", "ż [redacted] ż"),
        ("eu at https://shop.example.com", "eu at https://shop.example.com"),
    ] {
        assert_eq!(redactor.redact(text), redacted);
    }
    let spelled = json!({ "password": "pa\"ss\\word" }).to_string();
    assert_eq!(redactor.redact(&spelled), r#"{"password":"[redacted]"}"#);

    let line = |content| {
        LogEntry::Line(LogLine {
            time: "2026-12-01T00:00:10Z".into(),
            instance: "a1".into(),
            deployment_id: None,
            run: 0,
            stream: None,
            truncated: false,
            content,
        })
    };
    let record: Map<String, Value> =
        json!({ "deep": [{ "sk_live_123": "x sk_live_123" }], "n": 1 }).as_object().unwrap().clone();
    let entry = redactor.redact_entry(line(LogContent::Record(LogRecord {
        severity: 9,
        level: "INFO".into(),
        message: "sk_live_123".into(),
        record,
    })));
    let content = &serde_json::to_value(entry).unwrap()["content"];
    assert_eq!(content["message"], "[redacted]");
    assert_eq!(content["record"], json!({ "deep": [{ "[redacted]": "x [redacted]" }], "n": 1 }));
    let entry = redactor.redact_entry(line(LogContent::Text(LogText { text: "sk_live_123".into() })));
    assert_eq!(serde_json::to_value(entry).unwrap()["content"]["text"], "[redacted]");
}

#[test]
fn the_frozen_routes_sit_outside_every_generation() {
    let vectors = vectors(include_str!("../conformance/frozen-routes.json"));
    assert_eq!(AGENT_PATH, format!("{FROZEN_PATH}/{}", vectors["served"].as_str().unwrap()));
    for row in rows(&vectors["rows"]) {
        let (method, path) = (row["method"].as_str().unwrap(), row["path"].as_str().unwrap());
        let below = path.strip_prefix(FROZEN_PATH).unwrap();
        match row["route"].as_str().unwrap() {
            "frozen" => {
                let (matched, found) = match_frozen_request(method, below).unwrap_or_else(|| panic!("{}", row["name"]));
                let wanted = row["request"].as_str().unwrap();
                let named = match matched.id {
                    FrozenRequestId::InstallScript => "install-script",
                    FrozenRequestId::DockerScript => "docker-script",
                    FrozenRequestId::Download => "download",
                };
                assert_eq!(named, wanted, "{}", row["name"]);
                let found: std::collections::BTreeMap<_, _> = found.iter().map(|(k, v)| (*k, v.as_str())).collect();
                let wanted: std::collections::BTreeMap<_, _> = row["parameters"]
                    .as_object()
                    .unwrap()
                    .iter()
                    .map(|(k, v)| (k.as_str(), v.as_str().unwrap()))
                    .collect();
                assert_eq!(found, wanted, "{}", row["name"]);
                // What a client writes is what a control plane matches.
                let parameters: Vec<_> = wanted.iter().map(|(k, v)| (*k, *v)).collect();
                let url = frozen_url("https://x.example", matched.id, &parameters).unwrap();
                assert_eq!(url.strip_prefix("https://x.example").unwrap(), path, "{}", row["name"]);
            }
            "generation" => {
                // Only the served generation's own requests match below its path, and no frozen route does.
                assert!(match_frozen_request(method, below).is_none(), "{}", row["name"]);
                let generation = row["generation"].as_str().unwrap();
                let rest = below.strip_prefix('/').unwrap().strip_prefix(generation).unwrap();
                let found = generation == vectors["served"].as_str().unwrap()
                    && match_agent_request(method, rest).is_some();
                assert_eq!(found, !row["request"].is_null(), "{}", row["name"]);
            }
            _ => assert!(match_frozen_request(method, below).is_none(), "{}", row["name"]),
        }
    }
    for file in rows(&vectors["files"]) {
        let (version, architecture) = (file["version"].as_str().unwrap(), file["architecture"].as_str().unwrap());
        assert_eq!(agent_image_file(version, architecture), file["file"]);
        assert_eq!(read_agent_image_file(file["file"].as_str().unwrap()), Some((version, architecture)));
    }
    for file in rows(&vectors["refused_files"]) {
        assert_eq!(read_agent_image_file(file.as_str().unwrap()), None, "{file}");
    }
    // The files of a release served with no credential, and only those.
    for file in rows(&vectors["release_files"]) {
        assert!(is_release_file(file["file"].as_str().unwrap(), file["version"].as_str().unwrap()), "{file}");
    }
    for file in rows(&vectors["refused_release_files"]) {
        assert!(!is_release_file(file["file"].as_str().unwrap(), file["version"].as_str().unwrap()), "{file}");
    }
}

#[test]
fn a_generation_not_served_names_the_release_to_move_to() {
    let said = json!({ "version": "0.145.0", "reference": "oci://ghcr.io/telorun/releases/control-plane:0.145.0" });
    assert_eq!(
        Successor::read(&said),
        Some(Successor {
            version: "0.145.0".into(),
            reference: "oci://ghcr.io/telorun/releases/control-plane:0.145.0".into()
        })
    );
    for refused in [json!(null), json!({ "version": "" , "reference": "x" }), json!({ "version": "1" })] {
        assert_eq!(Successor::read(&refused), None, "{refused}");
    }
}
