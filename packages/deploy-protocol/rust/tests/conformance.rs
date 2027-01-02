//! Every file of `conformance/` that is about the crate's own answers; `scenarios.rs` runs the rest.

use std::time::{Duration, UNIX_EPOCH};

use serde_json::{json, Value};
use telorun_deploy_protocol::*;

fn vectors(text: &str) -> Value {
    serde_json::from_str(text).unwrap()
}

fn rows<'a>(value: &'a Value) -> impl Iterator<Item = &'a Value> {
    let rows = value.as_array().unwrap();
    assert!(!rows.is_empty());
    rows.iter()
}

fn text<'a>(row: &'a Value, member: &str) -> &'a str {
    row[member].as_str().unwrap_or_else(|| panic!("{member} of {row}"))
}

fn pairs(value: &Value) -> Vec<(String, String)> {
    let Some(members) = value.as_object() else { return Vec::new() };
    let written = |value: &Value| value.as_str().map_or_else(|| value.to_string(), str::to_owned);
    members
        .iter()
        .flat_map(|(name, value)| match value {
            Value::Array(items) => items.iter().map(|item| (name.clone(), written(item))).collect(),
            value => vec![(name.clone(), written(value))],
        })
        .collect()
}

fn borrowed(pairs: &[(String, String)]) -> Vec<(&str, &str)> {
    pairs.iter().map(|(name, value)| (name.as_str(), value.as_str())).collect()
}

fn pointers(found: &[Violation]) -> Vec<&str> {
    found.iter().map(|violation| violation.pointer.as_str()).collect()
}

#[test]
fn request_vectors_are_valid_and_found_by_the_table() {
    const BASE: &str = "https://telo.apps.example.com/deploy/v1";
    let vectors = vectors(include_str!("../../conformance/requests.json"));
    for vector in rows(&vectors) {
        let name = text(vector, "name");
        let id: RequestId = text(vector, "request").parse().expect(name);
        let definition = id.definition();
        assert_eq!(definition.id, id);
        match definition.request {
            Content::Json(shape) => {
                let body = vector.get("body").cloned().unwrap_or_else(|| json!({}));
                assert_eq!(violations(shape, &body), Some(vec![]), "{name}");
            }
            _ => assert!(vector.get("body").is_none(), "{name}"),
        }
        if id != RequestId::Discover {
            let (parameters, query) = (pairs(&vector["parameters"]), pairs(&vector["query"]));
            let url = request_url(BASE, id, &borrowed(&parameters), &borrowed(&query)).expect(name);
            let path = url.split('?').next().unwrap().strip_prefix(BASE).unwrap();
            let matched = match_request(definition.method, path).expect(name);
            assert_eq!(matched.request.id, id, "{name}");
            let found: Vec<_> = matched.parameters.iter().map(|(name, value)| (*name, value.as_str())).collect();
            let mut expected = borrowed(&parameters);
            expected.sort_unstable();
            assert_eq!(found, expected, "{name}");
            assert_eq!(query_violations(id, &query), [], "{name}");
        }
        let status = vector["response"]["status"].as_u64().unwrap();
        let (_, answer) = definition.responses.iter().find(|(known, _)| u64::from(*known) == status).expect(name);
        match answer {
            Content::Json(shape) => assert_eq!(violations(shape, &vector["response"]["body"]), Some(vec![]), "{name}"),
            Content::Stream(shape) => {
                let events = EventStreamDecoder::new().push(text(&vector["response"], "text").as_bytes()).unwrap();
                assert!(!events.is_empty(), "{name}");
                for event in events {
                    assert_eq!(violations(shape, &serde_json::from_str(&event.data).unwrap()), Some(vec![]), "{name}");
                }
            }
            _ => assert!(vector["response"].get("body").is_none(), "{name}"),
        }
    }
}

#[test]
fn refusal_vectors_are_problems_of_their_code_and_bad_bodies_are_refused() {
    let vectors = vectors(include_str!("../../conformance/refusals.json"));
    for vector in rows(&vectors["refusals"]) {
        let name = text(vector, "name");
        let body = &vector["response"]["body"];
        assert_eq!(violations("Problem", body), Some(vec![]), "{name}");
        let code: ProblemCode = text(body, "code").parse().expect(name);
        let status = vector["response"]["status"].as_u64().unwrap() as u16;
        assert!(code.info().status.contains(&status), "{name}");
        for (extension, _) in code.info().extensions {
            assert!(body.get(extension).is_some(), "{name}: {extension}");
        }
        assert!(text(vector, "request").parse::<RequestId>().is_ok(), "{name}");
        let document = body.to_string();
        let read = parse_problem(status, Some(PROBLEM_MEDIA_TYPE), document.as_bytes()).expect(name);
        assert_eq!(serde_json::to_value(read).unwrap(), *body, "{name}");
    }
    for vector in rows(&vectors["requests"]) {
        let found = violations(text(vector, "definition"), &vector["value"]).unwrap();
        assert!(pointers(&found).contains(&text(vector, "pointer")), "{}: {found:?}", vector["name"]);
    }
}

#[test]
fn effective_roles() {
    for vector in rows(&vectors(include_str!("../../conformance/roles.json"))) {
        let ids = |value: &Value| -> Option<Vec<String>> { serde_json::from_value(value.clone()).unwrap() };
        let listed = vector["sources"].as_array().unwrap();
        let limits: Vec<_> = listed.iter().map(|source| (ids(&source["projects"]), ids(&source["stages"]))).collect();
        let sources: Vec<RoleSource> = listed
            .iter()
            .zip(&limits)
            .map(|(source, (projects, stages))| RoleSource {
                role: source["role"].as_str(),
                projects: projects.as_deref(),
                stages: stages.as_deref(),
            })
            .collect();
        let place = &vector["place"];
        let project_id = text(place, "projectId");
        let stage_ids = ids(&place["stageIds"]);
        let place = match &stage_ids {
            Some(stage_ids) => RolePlace::Project { project_id, stage_ids },
            None => RolePlace::Stage { project_id, id: text(place, "id"), protected: place["protected"] == true },
        };
        let role = effective_role(&sources, place);
        assert_eq!(serde_json::to_value(role).unwrap(), vector["role"], "{}", vector["name"]);
    }
}

#[test]
fn tokens() {
    let vectors = vectors(include_str!("../../conformance/tokens.json"));
    for vector in rows(&vectors["valid"]) {
        let (name, content) = (text(vector, "name"), &vector["content"]);
        let token = decode_token(text(vector, "text")).expect(name);
        assert_eq!(token.kind.as_str(), text(content, "kind"), "{name}");
        assert_eq!(token.address, text(content, "address"), "{name}");
        assert_eq!(token.ca.as_deref(), content["ca"].as_str(), "{name}");
        assert_eq!(token.secret, text(content, "secret"), "{name}");
        if vector["reencodes"] != false {
            assert_eq!(encode_token(&token).unwrap(), text(vector, "text"), "{name}");
        }
        assert!(!format!("{token:?}").contains(&token.secret));
    }
    for vector in rows(&vectors["invalid"]) {
        let token = text(vector, "text");
        let refused = decode_token(token).expect_err(text(vector, "name")).to_string();
        assert!(token.len() <= 8 || !refused.contains(&token[4..]), "{refused}");
    }
    for vector in rows(&vectors["several"]) {
        let decoded = decode_tokens(text(vector, "text"));
        if vector["refused"] == true {
            assert!(decoded.is_err(), "{}", vector["name"]);
            continue;
        }
        let addresses: Vec<_> = decoded.unwrap().into_iter().map(|(_, content)| content.address).collect();
        assert_eq!(json!(addresses), vector["addresses"], "{}", vector["name"]);
    }
}

#[test]
fn addresses() {
    let vectors = vectors(include_str!("../../conformance/addresses.json"));
    for vector in rows(&vectors["addresses"]) {
        let address = text(vector, "text");
        if vector["refused"] == true {
            assert!(normalize_address(address).is_err(), "{address}");
            continue;
        }
        assert_eq!(normalize_address(address).expect(address), text(vector, "normalized"));
        assert_eq!(discovery_url(address).expect(address), text(vector, "discovery"));
    }
    for vector in rows(&vectors["same"]) {
        assert_eq!(same_address(text(vector, "left"), text(vector, "right")), vector["same"] == true, "{vector}");
    }
    for vector in rows(&vectors["origins"]) {
        assert_eq!(shares_origin(text(vector, "address"), text(vector, "url")), vector["shares"] == true, "{vector}");
    }
    for vector in rows(&vectors["repositories"]) {
        assert_eq!(without_credentials(text(vector, "text")), text(vector, "stored"));
    }
}

#[test]
fn headers() {
    let vectors = vectors(include_str!("../../conformance/headers.json"));
    for vector in rows(&vectors["etags"]) {
        assert_eq!(version_of_etag(text(vector, "text")), vector["version"].as_u64(), "{vector}");
    }
    for vector in rows(&vectors["idempotencyKeys"]) {
        assert_eq!(is_idempotency_key(text(vector, "text")), vector["valid"] == true, "{vector}");
    }
    for vector in rows(&vectors["retryAfter"]) {
        // 2026-12-01T10:00:00Z, the one instant the rows are read at.
        assert_eq!(vector["now"], "2026-12-01T10:00:00Z");
        let now = UNIX_EPOCH + Duration::from_secs(1_796_119_200);
        let expected = vector["milliseconds"].as_u64().map(Duration::from_millis);
        assert_eq!(retry_after(vector["text"].as_str(), now), expected, "{vector}");
    }
    for vector in rows(&vectors["problems"]) {
        let status = vector["status"].as_u64().unwrap() as u16;
        let read = parse_problem(status, vector["contentType"].as_str(), text(vector, "body").as_bytes());
        assert_eq!(serde_json::to_value(read).unwrap(), vector["problem"], "{}", vector["name"]);
    }
}

#[test]
fn event_streams() {
    let vectors = vectors(include_str!("../../conformance/event-stream.json"));
    for vector in rows(&vectors) {
        let chunks: Vec<&[u8]> = rows(&vector["chunks"]).map(|chunk| chunk.as_str().unwrap().as_bytes()).collect();
        let bytes = chunks.concat();
        for parts in [chunks, bytes.chunks(1).collect()] {
            let mut decoder = EventStreamDecoder::new();
            let events: Vec<_> = parts
                .into_iter()
                .flat_map(|part| decoder.push(part).unwrap())
                .map(|event| json!({ "id": event.id, "data": event.data }))
                .collect();
            assert_eq!(json!(events), vector["events"], "{}", vector["name"]);
            assert_eq!(decoder.last_event_id(), vector["lastEventId"].as_str(), "{}", vector["name"]);
        }
    }
    let written = encode_event(Some("3"), &json!({ "text": "a\nb" })).unwrap() + &encode_comment("keepalive");
    let read = EventStreamDecoder::new().push(written.as_bytes()).unwrap();
    assert_eq!(read, [StreamEvent { id: Some("3".into()), data: r#"{"text":"a\nb"}"#.into() }]);
    assert_eq!(encode_event(Some("a\nb"), &1), Err(EventStreamError::Id));
    let endless = vec![b'a'; MAX_EVENT_BYTES + 1];
    assert_eq!(EventStreamDecoder::new().push(&endless), Err(EventStreamError::TooLarge));
}

#[test]
fn the_request_table() {
    let required: Vec<_> =
        REQUESTS.iter().filter(|request| request.feature.is_none()).map(|request| request.id).collect();
    assert_eq!(required.len(), 10);
    assert_eq!(served_requests(&["promote"]).count(), 11);
    assert_eq!(RequestId::ALL.len(), REQUESTS.len());

    assert_eq!(match_request("PUT", "projects/p/stages/order").unwrap().request.id, RequestId::SetStageOrder);
    let matched = match_request("GET", "environments/e/needs/a%2Fb").unwrap();
    assert_eq!(
        matched.parameters.into_iter().collect::<Vec<_>>(),
        [("environment", "e".into()), ("need", "a/b".into())]
    );
    for path in [
        "environments//needs/x",
        "environments/e/needs/%zz",
        "environments/e/needs/%é",
        "nothing",
        ".well-known/telo-deploy",
    ] {
        assert!(match_request("GET", path).is_none(), "{path}");
    }

    let base = "https://h.example/deploy/v1";
    let need = |value| request_url(base, RequestId::GetNeed, &[("environment", "e"), ("need", value)], &[]);
    assert_eq!(need("../x").unwrap(), format!("{base}/environments/e/needs/..%2Fx"));
    assert_eq!(need(".."), Err(RequestUrlError::Parameter("need")));
    assert!(request_url(base, RequestId::GetNeed, &[("environment", "e")], &[]).is_err());
    assert!(request_url(base, RequestId::ListApps, &[("project", "p")], &[("nothing", "x")]).is_err());

    let missing = |id, body: Value, query: &[(&str, &str)], features: &[&str]| {
        let query: Vec<_> = query.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect();
        missing_features(id, Some(&body), &query, features)
    };
    let version = |of: &str| json!({ "version": { "type": of } });
    assert_eq!(missing(RequestId::CreateDeployment, version("archive"), &[], &[]), [Feature::Archives]);
    assert_eq!(missing(RequestId::CreateDeployment, version("oci"), &[], &[]), []);
    let stage = json!({ "protected": true, "placement": { "kind": "subscription" } });
    assert_eq!(
        missing(RequestId::CreateStage, stage, &[], &["stages.create"]),
        [Feature::StagesProtected, Feature::PlacementsSubscription]
    );
    assert_eq!(missing(RequestId::DeleteApp, json!({}), &[("purge", "true")], &["apps.create"]), [Feature::Purge]);
    assert_eq!(missing(RequestId::DeleteApp, json!({}), &[("purge", "false")], &["apps.create"]), []);
    assert_eq!(missing(RequestId::Scale, json!({ "scaleToZero": true }), &[], &["scale"]), [Feature::ScaleToZero]);
    assert_eq!(missing(RequestId::Scale, json!({ "replicas": 2 }), &[], &["scale"]), []);
    assert_eq!(missing(RequestId::SetNeed, json!({ "offering": "postgres" }), &[], &["needs"]), [Feature::NeedOfferings]);
    assert_eq!(missing(RequestId::SetNeed, json!({ "values": { "url": "x" } }), &[], &["needs"]), []);
}

#[test]
fn query_parameters_are_held_to_their_schemas() {
    let of = |id, query: &[(&str, &str)]| {
        let query: Vec<_> = query.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect();
        query_violations(id, &query).into_iter().map(|violation| violation.pointer).collect::<Vec<_>>()
    };
    assert!(of(RequestId::StreamLogs, &[("instance", "a"), ("instance", "b"), ("tail", "5"), ("follow", "false")])
        .is_empty());
    assert_eq!(of(RequestId::ListProjects, &[("limit", "0")]), ["/query/limit"]);
    assert_eq!(of(RequestId::ListProjects, &[("limit", "ten")]), ["/query/limit"]);
    assert_eq!(of(RequestId::ListProjects, &[("limit", "1"), ("limit", "2")]), ["/query/limit"]);
    assert_eq!(of(RequestId::ListProjects, &[("a/b", "1")]), ["/query/a~1b"]);
}

#[test]
fn a_schema_that_arrived_is_held_to_the_same_keywords() {
    let schema = SchemaNode::read(&json!({
        "type": "object",
        "title": "Settings",
        "properties": {
            "memoryMiB": { "type": "integer", "minimum": 64, "description": "Per instance." },
            "registry": { "type": "string", "pattern": "^[a-z0-9.-]+$", "x-telo-hint": "host" },
            "modes": { "type": "array", "items": { "enum": ["a", "b"] }, "uniqueItems": true }
        },
        "additionalProperties": false
    }))
    .unwrap();
    assert!(schema.violations(&json!({ "memoryMiB": 64, "registry": "ghcr.io", "modes": ["a"] })).is_empty());
    let found = schema.violations(&json!({ "memoryMiB": 1, "registry": "Ghcr", "modes": ["a", "a"], "other": 1 }));
    let mut found = pointers(&found);
    found.sort_unstable();
    assert_eq!(found, ["/memoryMiB", "/modes", "/other", "/registry"]);

    for (schema, pointer) in [
        (json!({ "properties": { "a": { "oneOf": [] } } }), "/properties/a/oneOf"),
        (json!({ "format": "email" }), "/format"),
        (json!({ "$ref": "#/definitions/a" }), "/$ref"),
        (json!({ "items": { "pattern": "\\s" } }), "/items/pattern"),
        (json!({ "type": "text" }), "/type"),
        (json!({ "const": {} }), "/const"),
        (json!({ "pattern": "a{1000}{1000}" }), "/pattern"),
        (json!([]), ""),
    ] {
        assert_eq!(SchemaNode::read(&schema).unwrap_err().pointer, pointer, "{schema}");
    }
    for pattern in ["\\w", "\\bx", "(?=x)", "(?<n>x)\\k<n>", "(x)\\1", ".", "[[a]]", "[a&&b]", "[]", "\\ud800", "{"] {
        assert!(SchemaNode::read(&json!({ "pattern": pattern })).is_err(), "{pattern}");
    }
}

#[test]
fn a_hostile_body_is_refused_for_so_many_reasons_at_most() {
    let members: serde_json::Map<_, _> = (0..10_000).map(|at| (format!("m{at}"), Value::Null)).collect();
    assert_eq!(violations("CreateDeployment", &Value::Object(members)).unwrap().len(), MAX_VIOLATIONS);
    let query: Vec<_> = (0..1000).map(|at| (format!("q{at}"), String::new())).collect();
    assert_eq!(query_violations(RequestId::ListProjects, &query).len(), MAX_VIOLATIONS);
}

#[test]
fn the_rest() {
    assert!(permits(Some("admin"), shapes::Role::Deployer));
    assert!(!permits(Some("viewer"), shapes::Role::Deployer));
    assert!(!permits(Some("owner"), shapes::Role::Viewer));
    assert!(!permits(None, shapes::Role::Viewer));

    assert_eq!(id_from(IdKind::Project, &[0; 16]), format!("prj_{}", "0".repeat(22)));
    assert!(is_id(&id_from(IdKind::Environment, &[255; 16])));
    assert!(!["prj_7Qk2", "project_00000000", "prj_0000-000"].into_iter().any(is_id));

    let problem = problem(ProblemCode::ArchiveMissing).with_detail("No.").with_extension("digest", "d");
    let problem = serde_json::to_value(problem).unwrap();
    assert_eq!(
        problem,
        json!({ "type": "about:blank", "title": "archive missing", "status": 409, "code": "archive_missing", "detail": "No.", "digest": "d" })
    );
    assert!(telorun_deploy_protocol::problem(ProblemCode::ArchiveMissing).with_status(400).is_none());
    assert_eq!([429, 502, 503, 504, 500, 409].into_iter().filter(|status| is_retryable(*status)).count(), 4);
}

#[test]
fn authorities_are_read_by_their_certificates() {
    use sha2::{Digest, Sha256};
    let vectors = vectors(include_str!("../../conformance/authorities.json"));
    for row in rows(&vectors["files"]) {
        let hex = |der: &Vec<u8>| Sha256::digest(der).iter().map(|byte| format!("{byte:02x}")).collect::<String>();
        let read = read_certificates(text(row, "pem")).map(|read| read.iter().map(hex).collect::<Vec<_>>());
        assert_eq!(json!(read), row["fingerprints"], "{}", text(row, "name"));
    }
    for row in rows(&vectors["urls"]) {
        assert_eq!(certificates_url(text(row, "address")).unwrap(), text(row, "url"));
    }
}
