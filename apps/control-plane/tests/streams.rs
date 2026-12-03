//! Deployments and output, followed as they happen.

mod support;

use std::time::Duration;

use serde_json::{json, Value};
use support::{contract, postgres, text, Client, Options, Running, Stepped};
use telo_control_plane::bounds::{LOG_KEPT_BYTES, MINUTE};
use telo_deploy_agent_protocol::fake_agent::{FakeAgentOptions, Scripted};
use telo_deploy_agent_protocol::LogTail;
use telorun_deploy_protocol::EventStreamDecoder;
use telorun_http_transport::http::Method;
use telorun_http_transport::{Body, Deadlines, EgressPolicy, HttpClient, IncomingBody, Request};

/// A stream that is open.
struct Stream {
    body: IncomingBody,
    decoder: EventStreamDecoder,
    read: std::collections::VecDeque<(Option<String>, Value)>,
}

impl Stream {
    async fn open(client: &Client, path: &str, after: Option<&str>) -> Self {
        let mut request = client.request(Method::GET, path);
        if let Some(id) = after {
            request = request.header("last-event-id", id);
        }
        let http = HttpClient::tcp(None, EgressPolicy::open());
        let answer = http.send(request.body(Body::empty()).unwrap(), Deadlines::default()).await.unwrap();
        assert_eq!(answer.status(), 200);
        Self { body: answer.into_body(), decoder: EventStreamDecoder::new(), read: Default::default() }
    }

    /// The next event; `None` at the end.
    async fn next(&mut self) -> Option<(Option<String>, Value)> {
        while self.read.is_empty() {
            let chunk = tokio::time::timeout(Duration::from_secs(20), self.body.chunk()).await.expect("an event");
            for event in self.decoder.push(&chunk.unwrap()?).unwrap() {
                self.read.push_back((event.id, serde_json::from_str(&event.data).unwrap()));
            }
        }
        self.read.pop_front()
    }

    /// The text of the next line.
    async fn line(&mut self) -> String {
        loop {
            let (_, event) = self.next().await.expect("a line");
            if event["type"] == "line" {
                return text(&event, "text");
            }
        }
    }
}

async fn serving(running: &Running) -> Stepped {
    let mut of = Stepped::start(running, FakeAgentOptions::default()).await;
    of.agent.script().lock().unwrap().contract = contract(json!({}), json!({ "needs": [] }));
    of.deploy("one").await;
    of
}

/// Has the agent do what it is asked until `done`. The round it is in is finished, never dropped: a request
/// dropped once sent is still taken, while the agent forgets it was (a log batch is sent again under a sequence
/// already taken, its new lines lost), or is taken after the test has moved the clock.
async fn until<T>(of: &mut Stepped, done: impl std::future::Future<Output = T>) -> T {
    tokio::pin!(done);
    loop {
        let round = of.catch_up();
        tokio::pin!(round);
        tokio::select! {
            found = &mut done => {
                round.await;
                return found;
            }
            () = &mut round => {}
        }
    }
}

#[tokio::test]
async fn a_deployment_is_followed_to_its_end_from_wherever_it_was_left() {
    for database in [None, postgres().await] {
        let running = Running::start(Options::on(database)).await.unwrap_or_else(|refusal| panic!("{refusal}"));
        let mut of = serving(&running).await;
        of.agent.script().lock().unwrap().preparations = Scripted::Waits;
        let shop = support::archive("Shop", b"two");
        of.admin.put_archive(&of.of.project, &shop.digest, shop.bytes).await.ok();
        let body = json!({ "version": { "type": "archive", "digest": shop.digest }, "runtime": { "telo": "0.150.0" } });
        let made = of.operate("deployments", body).await;
        let path = format!("deployments/{}/events", text(&made, "id"));
        let mut first = Stream::open(&of.admin, &path, None).await;
        let (id, event) = first.next().await.unwrap();
        assert_eq!((id.as_deref(), &event["seq"]), (Some("1"), &json!(1)));
        drop(first);
        let mut again = Stream::open(&of.admin, &path, id.as_deref()).await;
        assert_eq!(again.next().await.unwrap().1["seq"], 2);
        of.agent.script().lock().unwrap().preparations = Scripted::Succeeds;
        let rest = async {
            let mut statuses = Vec::new();
            while let Some((_, event)) = again.next().await {
                statuses.push(text(&event, "status"));
            }
            statuses
        };
        let statuses = until(&mut of, rest).await;
        assert_eq!(statuses.last().unwrap(), "healthy", "{statuses:?}");
    }
}

#[tokio::test]
async fn a_stream_ends_with_the_credential_it_was_opened_with() {
    let running = Running::sqlite().await;
    let of = serving(&running).await;
    let expires_at = telo_control_plane::instants::instant(running.host.store.now() + 1500);
    let body = json!({ "name": "brief", "role": "viewer", "expiresAt": expires_at });
    let viewer = of.admin.with_token(&text(&of.admin.post("tokens", body).await.ok(), "token"));
    of.agent.script().lock().unwrap().preparations = Scripted::Waits;
    let made = of.operate("restart", json!({})).await;
    let mut events = Stream::open(&viewer, &format!("deployments/{}/events", text(&made, "id")), None).await;
    while events.next().await.is_some() {}
    assert_eq!(of.admin.get(&format!("deployments/{}", text(&made, "id"))).await.ok()["finishedAt"], Value::Null);
    assert_eq!(viewer.get("access").await.status, 401);
}

#[tokio::test]
async fn output_is_followed_and_picked_up_where_it_was_left() {
    for database in [None, postgres().await] {
        let running = Running::start(Options::on(database)).await.unwrap_or_else(|refusal| panic!("{refusal}"));
        let mut of = serving(&running).await;
        let (environment, admin) = (of.of.environment.clone(), of.admin.clone());
        let path = format!("environments/{environment}/logs");
        let mut logs = Stream::open(&admin, &path, None).await;
        assert_eq!(until(&mut of, logs.line()).await, "started");
        of.agent.print(&environment, "one").unwrap();
        assert_eq!(until(&mut of, logs.line()).await, "one");
        let last = logs.decoder.last_event_id().unwrap().to_owned();
        drop(logs);
        // The agent reads the tail again from there, and what was read is not sent twice.
        of.agent.script().lock().unwrap().output = Vec::new();
        let mut again = Stream::open(&admin, &path, Some(&last)).await;
        until(&mut of, async {
            loop {
                let (_, event) = again.next().await.unwrap();
                if event["type"] == "live" {
                    break;
                }
                assert_ne!(event["type"], "line", "{event}");
            }
        })
        .await;
        assert!(of
            .desired()
            .log_tails
            .iter()
            .any(|tail| matches!(tail, LogTail::Present(item) if item.since.is_some() && item.tail.is_none())));
        of.agent.print(&environment, "two").unwrap();
        assert_eq!(until(&mut of, again.line()).await, "two");
        // Where it runs goes quiet for good.
        running.forward(5 * MINUTE);
        loop {
            let (_, event) = again.next().await.unwrap();
            if event["type"] == "end" {
                assert_eq!(event["code"], "target_unreachable");
                break;
            }
        }
        assert!(again.next().await.is_none());
        let mut gone = Stream::open(&admin, &path, None).await;
        assert_eq!(gone.next().await.unwrap().1["code"], "target_unreachable");
    }
}

#[tokio::test]
async fn what_a_reader_is_too_slow_for_is_a_gap_and_a_tail_nobody_reads_is_stopped() {
    let running = Running::sqlite().await;
    let mut of = serving(&running).await;
    let path = format!("environments/{}/logs", of.of.environment);
    let mut logs = Stream::open(&of.admin, &path, None).await;
    let (mut tail, mut sequence) = (String::new(), 0);
    for _ in 0..200 {
        let _ = tokio::time::timeout(Duration::from_millis(60), of.agent.poll()).await;
        if let Some(LogTail::Present(item)) = of.desired().log_tails.first() {
            tail = item.id.clone();
            break;
        }
    }
    let line = |text: String| {
        json!({
            "type": "line", "time": "2026-12-01T00:00:00Z", "instance": "a1", "deploymentId": null, "run": 0,
            "stream": "stdout", "truncated": false, "content": { "kind": "text", "text": text },
        })
    };
    let send = |sequence: u64, entries: Vec<Value>| {
        let body = json!({ "tailId": tail, "sequence": sequence, "entries": entries }).to_string();
        let request = Request::post(format!("{}/agent/v1/log-batches", running.address))
            .header("authorization", of.agent.authorization())
            .header("content-type", "application/json")
            .body(body.into())
            .unwrap();
        let client = of.admin.clone();
        async move { client.send(request).await }
    };
    assert_eq!(send(1, vec![line("early".into())]).await.refused(), (412, "version_mismatch"));
    let many = || (0..10).map(|_| line("x".repeat(16 * 1024))).collect::<Vec<_>>();
    // Faster than they are read: only so much is kept.
    let sent = 2 * LOG_KEPT_BYTES / (10 * 16 * 1024) + 80;
    for _ in 0..sent {
        let answer = send(sequence, many()).await.ok();
        assert_eq!((&answer["next"], &answer["stop"]), (&json!(sequence + 1), &json!(false)));
        sequence += 1;
    }
    // Sent again, it is taken once.
    assert_eq!(send(0, many()).await.ok()["next"], json!(sequence));
    let (mut lines, mut dropped) = (0, 0);
    while lines + dropped < 10 * sent {
        let (_, event) = logs.next().await.unwrap();
        match event["type"].as_str().unwrap() {
            "line" => lines += 1,
            "gap" => dropped += event["dropped"].as_i64().unwrap(),
            other => panic!("{other}"),
        }
    }
    assert!(dropped > 0 && lines > 0, "{lines} {dropped}");
    drop(logs);
    let mut stopped = false;
    for _ in 0..200 {
        let answer = send(sequence, vec![line("late".into())]).await.ok();
        stopped = answer["stop"] == json!(true);
        if stopped {
            break;
        }
        sequence += 1;
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(stopped);
    let answer = of.admin.get(&format!("environments/{}", of.of.environment)).await.ok();
    of.admin.post(&format!("environments/{}/suspend", text(&answer, "id")), json!({})).await.ok();
    assert_eq!(of.admin.get(&path).await.status, 204);
}
