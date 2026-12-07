//! The front protocol's vectors, one directory per generation an agent may
//! speak (`vectors/front/<generation>/`). A front speaks one generation, so this
//! front's generation is run here: the agent's messages against its codec, and
//! every exchange against the built executable. The generation before is kept
//! for the agent, which still speaks it to fronts an earlier release built.

use std::path::{Path, PathBuf};

use serde_json::Value;
use telo_sessions::front::protocol::{parse_agent_message, GENERATION};
use telo_sessions::front::test_support::TestIssuer;

/// This front's generation's vectors; the one before must be kept beside them.
fn this_generation() -> PathBuf {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("vectors/front");
    let before = root.join((GENERATION - 1).to_string());
    assert!(GENERATION == 1 || before.join("exchanges.json").is_file(), "vectors/front/{} is kept", GENERATION - 1);
    let dir = root.join(GENERATION.to_string());
    assert!(dir.is_dir(), "vectors/front/{GENERATION} exists");
    dir
}

fn read(dir: &Path, name: &str) -> Value {
    serde_json::from_str(&std::fs::read_to_string(dir.join(name)).unwrap()).unwrap()
}

/// `"$keys"` anywhere stands for the issuer's keys.
fn fill(value: &Value, keys: &Value) -> Value {
    match value {
        Value::String(text) if text == "$keys" => keys.clone(),
        Value::Array(items) => Value::Array(items.iter().map(|item| fill(item, keys)).collect()),
        Value::Object(map) => Value::Object(map.iter().map(|(k, v)| (k.clone(), fill(v, keys))).collect()),
        other => other.clone(),
    }
}

#[test]
fn agent_messages() {
    let keys = Value::Array(TestIssuer::new("https://telo.apps.example.com").jwks());
    let dir = this_generation();
    let set = read(&dir, "messages.json");
    assert_eq!(set["generation"].as_u64(), Some(GENERATION));
    for case in set["agent"]["valid"].as_array().unwrap() {
        let text = fill(&case["message"], &keys).to_string();
        if let Err(refusal) = parse_agent_message(&text) {
            panic!("{}: refused: {}", case["name"], refusal.reason());
        }
    }
    for case in set["agent"]["invalid"].as_array().unwrap() {
        match parse_agent_message(case["text"].as_str().unwrap()) {
            Ok(message) => panic!("{}: accepted as {message:?}", case["name"]),
            Err(refusal) => assert_eq!(u64::from(refusal.close_code()), case["close"].as_u64().unwrap(), "{}: {}", case["name"], refusal.reason()),
        }
    }
}

#[cfg(unix)]
mod exchanges {
    use super::*;
    use std::collections::HashMap;
    use std::io::{BufRead, BufReader};
    use std::time::Duration;
    use telo_sessions::front::test_support::FakeAgent;
    use std::net::SocketAddr;
    use std::process::{Child, Command, Stdio};

    const TOKEN: &str = "vector-token";

    struct Front {
        child: Child,
        control: SocketAddr,
        _workspace: tempfile::TempDir,
    }

    impl Drop for Front {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }

    fn start() -> Front {
        let workspace = tempfile::tempdir().unwrap();
        let created = time::OffsetDateTime::now_utc().format(&time::format_description::well_known::Rfc3339).unwrap();
        let mut child = Command::new(env!("CARGO_BIN_EXE_supervisor"))
            .args(["front", "--workspace", workspace.path().to_str().unwrap()])
            .env("TELO_FRONT_LISTEN", "127.0.0.1:0")
            .env("TELO_FRONT_CONTROL_LISTEN", "127.0.0.1:0")
            .env("TELO_FRONT_TOKEN", TOKEN)
            .env("TELO_FRONT_CREATED_AT", created)
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut lines = BufReader::new(child.stderr.take().unwrap()).lines();
        let control = loop {
            let line = lines.next().expect("the front logs its listeners").unwrap();
            if let Some(address) = line.strip_prefix("supervisor info: control listening on ") {
                break address.parse().unwrap();
            }
        };
        std::thread::spawn(move || lines.for_each(drop));
        Front { child, control, _workspace: workspace }
    }

    fn without(message: &Value, ignore: &Value) -> Value {
        let mut message = message.clone();
        for field in ignore.as_array().into_iter().flatten() {
            let field = field.as_str().unwrap();
            assert!(message.get(field).is_some(), "an ignored field '{field}' is present in {message}");
            message.as_object_mut().unwrap().remove(field);
        }
        message
    }

    async fn play(name: &str, steps: &[Value], keys: &Value) {
        let front = start();
        let mut connections: HashMap<String, FakeAgent> = HashMap::new();
        for step in steps {
            let on = step["on"].as_str().unwrap_or("main").to_string();
            if let Some(connect) = step["connect"].as_str() {
                let token = match step["token"].as_str().unwrap() {
                    "valid" => Some(TOKEN),
                    "wrong" => Some("not-the-token"),
                    _ => None,
                };
                connections.insert(connect.to_string(), FakeAgent::open(front.control, token).await);
            } else if let Some(message) = step.get("send") {
                connections.get_mut(&on).unwrap().send(fill(message, keys)).await;
            } else if let Some(text) = step["sendText"].as_str() {
                connections.get_mut(&on).unwrap().send_text(text).await;
            } else if let Some(expected) = step.get("expect") {
                let received = connections.get_mut(&on).unwrap().receive().await;
                assert_eq!(without(&received, &step["ignore"]), *expected, "{name}");
            } else if let Some(code) = step["expectClose"].as_u64() {
                let closed = connections.get_mut(&on).unwrap().closed().await;
                assert_eq!(closed.map(u64::from), Some(code), "{name}");
            } else if let Some(closing) = step["close"].as_str() {
                connections.remove(closing);
            } else {
                panic!("{name}: unknown step {step}");
            }
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    #[tokio::test]
    async fn every_exchange_of_this_generation() {
        let keys = Value::Array(TestIssuer::new("https://telo.apps.example.com").jwks());
        let dir = this_generation();
        for exchange in read(&dir, "exchanges.json")["exchanges"].as_array().unwrap() {
            let name = format!("{}: {}", dir.display(), exchange["name"]);
            play(&name, exchange["steps"].as_array().unwrap(), &keys).await;
        }
    }
}
