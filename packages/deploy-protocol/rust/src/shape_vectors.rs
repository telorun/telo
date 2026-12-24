//! Every body of the vectors as its generated shape. The rest of them are in `tests/`.

use serde_json::{json, Value};

use crate::generated::shapes::{round_trip, Deployment, RuntimeArtifact, Version};
use crate::{read_shape, Content, EventStreamDecoder, RequestId};

fn vectors(text: &str) -> Vec<Value> {
    let vectors: Vec<Value> = serde_json::from_str(text).unwrap();
    assert!(!vectors.is_empty());
    vectors
}

/// `written` holds nothing `read` did not, and nothing of it otherwise than it was.
fn assert_within(written: &Value, read: &Value, place: &str) {
    match (written, read) {
        (Value::Object(written), Value::Object(read)) => {
            for (name, value) in written {
                let read = read.get(name).unwrap_or_else(|| panic!("{place}/{name} was not read"));
                assert_within(value, read, &format!("{place}/{name}"));
            }
        }
        (Value::Array(written), Value::Array(read)) => {
            assert_eq!(written.len(), read.len(), "{place}");
            for (at, (written, read)) in written.iter().zip(read).enumerate() {
                assert_within(written, read, &format!("{place}/{at}"));
            }
        }
        _ => assert_eq!(written, read, "{place}"),
    }
}

#[test]
fn every_body_is_read_as_its_shape_and_written_as_it_was() {
    for vector in vectors(include_str!("../../conformance/requests.json")) {
        let name = vector["name"].as_str().unwrap();
        let definition = vector["request"].as_str().unwrap().parse::<RequestId>().unwrap().definition();
        if let (Content::Json(shape), Some(body)) = (definition.request, vector.get("body")) {
            let written =
                round_trip(shape, body.clone()).expect(shape).unwrap_or_else(|found| panic!("{name}: {found:?}"));
            assert_eq!(&written, body, "{name}");
        }
        let status = vector["response"]["status"].as_u64().unwrap();
        let (_, content) = definition.responses.iter().find(|(known, _)| u64::from(*known) == status).expect(name);
        let answered = match content {
            Content::Json(shape) => vec![(shape, vector["response"]["body"].clone())],
            Content::Stream(shape) => {
                let text = vector["response"]["text"].as_str().unwrap();
                let events = EventStreamDecoder::new().push(text.as_bytes()).unwrap();
                events.iter().map(|event| (shape, serde_json::from_str(&event.data).unwrap())).collect()
            }
            _ => vec![],
        };
        for (shape, body) in answered {
            let written =
                round_trip(shape, body.clone()).expect(shape).unwrap_or_else(|found| panic!("{name}: {found:?}"));
            assert_within(&written, &body, name);
        }
    }
}

#[test]
fn a_word_and_a_kind_of_tomorrow_are_carried() {
    let vectors = vectors(include_str!("../../conformance/requests.json"));
    let vector = vectors.iter().find(|vector| vector["name"] == "get-deployment").unwrap();
    let mut body = vector["response"]["body"].clone();
    body["status"] = "teleporting".into();
    body["version"] = json!({ "type": "git", "commit": "4f2c9a1" });
    let deployment: Deployment = read_shape(body.clone()).unwrap();
    assert_eq!(deployment.status.as_str(), "teleporting");
    assert!(matches!(&deployment.version, Version::Other(kind) if kind["commit"] == "4f2c9a1"));
    let written = serde_json::to_value(&deployment).unwrap();
    assert_eq!((&written["status"], &written["version"]), (&body["status"], &body["version"]));

    // One of a kind it knows is read as that kind, or not at all.
    let image = json!({ "type": "image", "reference": "docker.io/telorun/node:0.150.0-slim" });
    assert!(serde_json::from_value::<RuntimeArtifact>(image).is_err());
}

#[test]
fn a_whole_number_is_an_integer_however_it_is_written() {
    let value: Value = serde_json::from_str(r#"{ "replicas": 2.0 }"#).unwrap();
    assert_eq!(read_shape::<crate::shapes::Scale>(value).unwrap().replicas, Some(2));
}
