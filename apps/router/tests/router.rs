//! A whole router on Unix sockets: its control stream, and one router taking over another's listener.

#![cfg(unix)]

mod support;

use std::future::pending;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use support::upstream;
use telo_router::bounds::CONTROL_MESSAGE_BYTES;
use telo_router::{run, Control, Ended, Faults, Listen, Options, Outcome, RouterError};
use telorun_http_transport::{Body, Response};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::unix::{OwnedReadHalf, OwnedWriteHalf};
use tokio::net::UnixStream;
use tokio::sync::{mpsc, oneshot, Notify};
use tokio::task::JoinHandle;
use tokio::time::{sleep, timeout};

const WAIT: Duration = Duration::from_secs(10);

fn options(edge: &Path, dir: &Path, take_over: Option<PathBuf>, faults: Faults) -> Options {
    std::fs::create_dir_all(dir).unwrap();
    Options {
        listen: Listen::Unix(edge.to_owned()),
        control: Control::Socket(dir.join("control.sock")),
        handover: Some(dir.join("handover.sock")),
        take_over,
        grace: Duration::from_secs(10),
        threads: 2,
        faults,
    }
}

fn started(options: Options) -> (JoinHandle<Result<Outcome, RouterError>>, oneshot::Sender<()>) {
    let (stop, stopped) = oneshot::channel::<()>();
    let running = tokio::spawn(run(options, async move {
        if stopped.await.is_err() {
            pending::<()>().await;
        }
    }));
    (running, stop)
}

/// A control connection, once the router said `hello`.
struct Controlling {
    lines: BufReader<OwnedReadHalf>,
    writer: OwnedWriteHalf,
}

impl Controlling {
    async fn open(path: &Path) -> Self {
        let stream = timeout(WAIT, async {
            loop {
                match UnixStream::connect(path).await {
                    Ok(stream) => return stream,
                    Err(_) => sleep(Duration::from_millis(10)).await,
                }
            }
        })
        .await
        .unwrap();
        let (reader, writer) = stream.into_split();
        let mut controlling = Self { lines: BufReader::new(reader), writer };
        assert_eq!(controlling.next().await.as_deref(), Some(r#"{"type":"hello","generation":1}"#));
        controlling
    }

    async fn next(&mut self) -> Option<String> {
        let mut line = String::new();
        let read = timeout(WAIT, self.lines.read_line(&mut line)).await.unwrap().unwrap();
        (read > 0).then(|| line.trim_end().to_owned())
    }

    async fn said(&mut self, line: &[u8]) -> String {
        self.writer.write_all(line).await.unwrap();
        self.writer.write_all(b"\n").await.unwrap();
        self.next().await.unwrap()
    }
}

fn table(revision: u64, upstream: std::net::SocketAddr) -> String {
    format!(r#"{{"type":"table","revision":{revision},"routes":[{{"host":"s.example","upstream":"{upstream}"}}]}}"#)
}

/// One request on a connection of its own: the answer's body, or why there is none.
async fn fetch(edge: &Path, target: &str) -> Result<String, String> {
    let mut stream = UnixStream::connect(edge).await.map_err(|error| format!("refused: {error}"))?;
    let request = format!("GET {target} HTTP/1.1\r\nhost: s.example\r\nconnection: close\r\n\r\n");
    stream.write_all(request.as_bytes()).await.map_err(|error| format!("cut: {error}"))?;
    let mut answer = String::new();
    stream.read_to_string(&mut answer).await.map_err(|error| format!("cut: {error}"))?;
    match answer.split_once("\r\n\r\n") {
        Some((head, body)) if head.starts_with("HTTP/1.1 200") => Ok(body.to_owned()),
        _ => Err(format!("answered {answer:?}")),
    }
}

/// An upstream answering `quick`, and `slow` once released.
async fn slow_and_quick() -> (std::net::SocketAddr, mpsc::Receiver<()>, Arc<Notify>) {
    let (begun, begins) = mpsc::channel(1);
    let release = Arc::new(Notify::new());
    let released = Arc::clone(&release);
    let address = upstream(move |request, _| {
        let (begun, released) = (begun.clone(), Arc::clone(&released));
        async move {
            if request.uri().path() == "/slow" {
                begun.send(()).await.unwrap();
                released.notified().await;
                return Response::new(Body::from("slow".to_owned()));
            }
            Response::new(Body::from("quick".to_owned()))
        }
    })
    .await;
    (address, begins, release)
}

/// Clients each making one connection after another until told to stop: answers and failures counted.
struct Hammering {
    answered: Arc<AtomicUsize>,
    /// How many failed, and the first few.
    failures: Arc<std::sync::Mutex<(usize, Vec<String>)>>,
    stop: Arc<AtomicBool>,
    clients: Vec<JoinHandle<()>>,
}

impl Hammering {
    fn start(edge: &Path) -> Self {
        let answered: Arc<AtomicUsize> = Arc::default();
        let failures: Arc<std::sync::Mutex<(usize, Vec<String>)>> = Arc::default();
        let stop = Arc::new(AtomicBool::new(false));
        let clients = (0..4)
            .map(|_| {
                let (edge, answered, failures, stop) =
                    (edge.to_owned(), Arc::clone(&answered), Arc::clone(&failures), Arc::clone(&stop));
                tokio::spawn(async move {
                    while !stop.load(Ordering::Relaxed) {
                        match fetch(&edge, "/quick").await {
                            Ok(_) => answered.fetch_add(1, Ordering::Relaxed),
                            Err(why) => {
                                {
                                    let mut failures = failures.lock().unwrap();
                                    failures.0 += 1;
                                    if failures.1.len() < 8 {
                                        failures.1.push(why);
                                    }
                                }
                                // A refusal comes at once; the test's own waits still get their turn.
                                tokio::task::yield_now().await;
                                0
                            }
                        };
                    }
                })
            })
            .collect();
        Self { answered, failures, stop, clients }
    }

    fn answered(&self) -> usize {
        self.answered.load(Ordering::Relaxed)
    }

    /// Until `more` further answers came.
    async fn answering(&self, more: usize) {
        let until = self.answered() + more;
        timeout(WAIT, async {
            while self.answered() < until {
                sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
    }

    async fn stopped(self) -> (usize, Vec<String>) {
        self.stop.store(true, Ordering::Relaxed);
        for client in self.clients {
            client.await.unwrap();
        }
        let failures = self.failures.lock().unwrap().clone();
        failures
    }
}

#[tokio::test]
async fn serves_one_control_connection_at_a_time_and_keeps_its_table_between_them() {
    let dir = tempfile::tempdir().unwrap();
    let edge = dir.path().join("edge.sock");
    let (address, _, _) = slow_and_quick().await;
    let (running, stop) = started(options(&edge, &dir.path().join("a"), None, Faults::default()));
    let control = dir.path().join("a/control.sock");
    let mut first = Controlling::open(&control).await;
    assert_eq!(first.said(table(1, address).as_bytes()).await, r#"{"type":"applied","revision":1}"#);

    let mut second = Controlling::open(&control).await;
    assert_eq!(first.next().await, None, "the connection before is closed");
    let change = r#"{"type":"change","revision":2,"set":[],"remove":["s.example"]}"#;
    let refused = second.said(change.as_bytes()).await;
    assert!(refused.starts_with(r#"{"type":"refused","revision":2,"code":"table_required""#), "{refused}");
    drop(second);
    assert_eq!(fetch(&edge, "/quick").await.unwrap(), "quick", "the table stays with no client");

    let mut third = Controlling::open(&control).await;
    let mut long = vec![b' '; CONTROL_MESSAGE_BYTES + 1];
    long[0] = b'{';
    let refused = third.said(&long).await;
    assert!(refused.starts_with(r#"{"type":"refused","revision":null,"code":"invalid""#), "{refused}");
    assert_eq!(third.said(table(3, address).as_bytes()).await, r#"{"type":"applied","revision":3}"#);

    stop.send(()).unwrap();
    assert_eq!(running.await.unwrap().unwrap(), Outcome { ended: Ended::Stopped, cut_off: 0 });
    assert!(!control.exists(), "its control socket is removed");
}

#[tokio::test]
async fn a_successor_takes_the_listener_refusing_no_connection_while_the_one_before_drains() {
    let dir = tempfile::tempdir().unwrap();
    let edge = dir.path().join("edge.sock");
    let (address, mut begins, release) = slow_and_quick().await;
    let (before, _) = started(options(&edge, &dir.path().join("a"), None, Faults::default()));
    let mut control = Controlling::open(&dir.path().join("a/control.sock")).await;
    assert_eq!(control.said(table(1, address).as_bytes()).await, r#"{"type":"applied","revision":1}"#);

    let hammering = Hammering::start(&edge);
    hammering.answering(20).await;
    let slow = tokio::spawn({
        let edge = edge.clone();
        async move { fetch(&edge, "/slow").await }
    });
    timeout(WAIT, begins.recv()).await.unwrap().unwrap();

    let handover = dir.path().join("a/handover.sock");
    let (after, stop) = started(options(&edge, &dir.path().join("b"), Some(handover.clone()), Faults::default()));
    assert_eq!(control.next().await, None, "the router before stopped serving its control stream");
    assert!(!before.is_finished(), "a request in flight holds it");
    hammering.answering(20).await;

    release.notify_one();
    assert_eq!(slow.await.unwrap().unwrap(), "slow");
    let ended = timeout(WAIT, before).await.unwrap().unwrap().unwrap();
    assert_eq!(ended, Outcome { ended: Ended::TakenOver, cut_off: 0 });
    assert!(!handover.exists());
    // Only the successor, and the table it was handed, can answer these.
    hammering.answering(50).await;
    let failures = hammering.stopped().await;
    assert_eq!(failures.0, 0, "{failures:?}");

    stop.send(()).unwrap();
    assert_eq!(after.await.unwrap().unwrap(), Outcome { ended: Ended::Stopped, cut_off: 0 });
}

#[tokio::test]
async fn a_successor_that_dies_before_it_serves_leaves_the_one_before_serving() {
    let dir = tempfile::tempdir().unwrap();
    let edge = dir.path().join("edge.sock");
    let (address, _, _) = slow_and_quick().await;
    let (before, stop) = started(options(&edge, &dir.path().join("a"), None, Faults::default()));
    let mut control = Controlling::open(&dir.path().join("a/control.sock")).await;
    assert_eq!(control.said(table(1, address).as_bytes()).await, r#"{"type":"applied","revision":1}"#);

    let hammering = Hammering::start(&edge);
    hammering.answering(20).await;
    let faults = Faults::at(|reached| reached == "handover.received");
    let take_over = Some(dir.path().join("a/handover.sock"));
    let (after, _) = started(options(&edge, &dir.path().join("b"), take_over, faults));
    match timeout(WAIT, after).await.unwrap().unwrap() {
        Err(RouterError::Died(died)) => assert_eq!(died, "handover.received"),
        other => panic!("{other:?}"),
    }
    hammering.answering(20).await;
    assert!(!before.is_finished());
    let failures = hammering.stopped().await;
    assert_eq!(failures.0, 0, "{failures:?}");

    stop.send(()).unwrap();
    assert_eq!(before.await.unwrap().unwrap(), Outcome { ended: Ended::Stopped, cut_off: 0 });
}

#[tokio::test]
async fn a_successor_restarted_after_the_one_before_ended_listens_itself_but_never_beside_another_listener() {
    let dir = tempfile::tempdir().unwrap();
    let edge = dir.path().join("edge.sock");
    let (address, _, _) = slow_and_quick().await;
    // What a killed router left: its listener's socket, and a handover socket nobody listens on.
    drop(std::os::unix::net::UnixListener::bind(&edge).unwrap());
    let dead = dir.path().join("a/handover.sock");
    std::fs::create_dir_all(dir.path().join("a")).unwrap();
    drop(std::os::unix::net::UnixListener::bind(&dead).unwrap());
    let (after, stop) = started(options(&edge, &dir.path().join("b"), Some(dead), Faults::default()));
    let mut control = Controlling::open(&dir.path().join("b/control.sock")).await;
    assert_eq!(control.said(table(1, address).as_bytes()).await, r#"{"type":"applied","revision":1}"#);
    assert_eq!(fetch(&edge, "/quick").await.unwrap(), "quick");
    // With no handover socket at all, and another program listening where it would: it ends, saying why.
    let foreign = dir.path().join("foreign.sock");
    let _held = std::os::unix::net::UnixListener::bind(&foreign).unwrap();
    let absent = dir.path().join("c/handover.sock");
    let (refused, _) = started(options(&foreign, &dir.path().join("d"), Some(absent), Faults::default()));
    match timeout(WAIT, refused).await.unwrap().unwrap() {
        Err(RouterError::Start(why)) => assert!(why.contains("listened on by another program"), "{why}"),
        other => panic!("{other:?}"),
    }
    stop.send(()).unwrap();
    assert_eq!(after.await.unwrap().unwrap(), Outcome { ended: Ended::Stopped, cut_off: 0 });
}
