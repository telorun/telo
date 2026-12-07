//! The control protocol, read as `vectors/control.json` pins it.

use std::collections::BTreeMap;

use serde_json::Value;
use telo_router::control::{hello, Conversation};
use telo_router::Routes;

fn table(routes: &Routes) -> BTreeMap<String, String> {
    routes.snapshot().1.into_iter().map(|route| (route.host, route.upstream.to_string())).collect()
}

#[test]
fn answers_the_vectors() {
    let vectors: Value = serde_json::from_str(include_str!("../vectors/control.json")).unwrap();
    let said: Value = serde_json::from_str(&hello()).unwrap();
    assert_eq!(said, vectors["hello"]);
    for conversation in vectors["conversations"].as_array().unwrap() {
        let name = conversation["name"].as_str().unwrap();
        let routes = Routes::default();
        let mut talking = Conversation::new(&routes);
        for (at, step) in conversation["steps"].as_array().unwrap().iter().enumerate() {
            let place = format!("{name}, step {at}");
            if step["reconnect"] == Value::Bool(true) {
                talking = Conversation::new(&routes);
            } else {
                let line = match step.get("sendText") {
                    Some(text) => text.as_str().unwrap().to_owned(),
                    None => step["send"].to_string(),
                };
                let mut answer: Value = serde_json::from_str(&talking.answer(line.as_bytes())).unwrap();
                if answer["type"] == "refused" {
                    let message = answer.as_object_mut().unwrap().remove("message");
                    assert!(message.and_then(|message| message.as_str().map(str::to_owned)).is_some_and(|m| !m.is_empty()), "{place}");
                }
                assert_eq!(answer, step["answer"], "{place}");
            }
            if let Some(expected) = step.get("routes") {
                let expected: BTreeMap<String, String> = serde_json::from_value(expected.clone()).unwrap();
                assert_eq!(table(&routes), expected, "{place}");
            }
        }
    }
}
