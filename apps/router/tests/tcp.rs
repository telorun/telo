//! A router on TCP addresses: control behind a token, and no listening before the first table.

mod support;

use std::future::pending;
use std::net::SocketAddr;
use std::time::Duration;

use support::upstream;
use telo_router::{run, Control, Ended, Listen, Options, Outcome, Token};
use telorun_http_transport::{Body, Response};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::sync::oneshot;
use tokio::time::{sleep, timeout};

const WAIT: Duration = Duration::from_secs(10);
const TOKEN: &str = "s3cret-token";

fn free() -> SocketAddr {
    std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap()
}

fn options(listen: SocketAddr, control: SocketAddr) -> Options {
    Options {
        listen: Listen::Tcp(listen),
        control: Control::Tcp { address: control, token: Token::new(TOKEN).unwrap() },
        #[cfg(unix)]
        handover: None,
        #[cfg(unix)]
        take_over: None,
        grace: Duration::from_secs(1),
        threads: 2,
        faults: telo_router::Faults::default(),
    }
}

fn started(options: Options) -> (tokio::task::JoinHandle<Result<Outcome, telo_router::RouterError>>, oneshot::Sender<()>) {
    let (stop, stopped) = oneshot::channel::<()>();
    let running = tokio::spawn(run(options, async move {
        if stopped.await.is_err() {
            pending::<()>().await;
        }
    }));
    (running, stop)
}

/// A control connection that sent `first` as its first line; what the router answers, line by line.
async fn connected(control: SocketAddr, first: &str) -> BufReader<TcpStream> {
    let stream = timeout(WAIT, async {
        loop {
            match TcpStream::connect(control).await {
                Ok(stream) => return stream,
                Err(_) => sleep(Duration::from_millis(10)).await,
            }
        }
    })
    .await
    .unwrap();
    let mut lines = BufReader::new(stream);
    lines.get_mut().write_all(format!("{first}\n").as_bytes()).await.unwrap();
    lines
}

async fn next(lines: &mut BufReader<TcpStream>) -> Option<String> {
    let mut line = String::new();
    let read = timeout(WAIT, lines.read_line(&mut line)).await.unwrap().unwrap_or(0);
    (read > 0).then(|| line.trim_end().to_owned())
}

async fn said(lines: &mut BufReader<TcpStream>, line: &str) -> String {
    lines.get_mut().write_all(format!("{line}\n").as_bytes()).await.unwrap();
    next(lines).await.unwrap()
}

async fn fetch(listen: SocketAddr) -> Result<String, String> {
    let mut stream = TcpStream::connect(listen).await.map_err(|error| format!("refused: {error}"))?;
    stream.write_all(b"GET / HTTP/1.1\r\nhost: s.example\r\nconnection: close\r\n\r\n").await.map_err(|e| e.to_string())?;
    let mut answer = String::new();
    stream.read_to_string(&mut answer).await.map_err(|error| format!("cut: {error}"))?;
    answer.split_once("\r\n\r\n").map(|(_, body)| body.to_owned()).ok_or(answer)
}

#[tokio::test]
async fn control_over_tcp_needs_the_token_and_listening_waits_for_the_first_table() {
    let address = upstream(|_, _| async { Response::new(Body::from("quick".to_owned())) }).await;
    let (listen, control) = (free(), free());
    let (running, stop) = started(options(listen, control));

    // A wrong token, and a first line that is no token at all: closed, with no hello and nothing read after it.
    let mut wrong = connected(control, "not-the-token").await;
    assert_eq!(next(&mut wrong).await, None);
    let mut missing = connected(control, r#"{"type":"table","revision":1,"routes":[]}"#).await;
    assert_eq!(next(&mut missing).await, None);
    assert!(fetch(listen).await.unwrap_err().starts_with("refused"), "nothing listens before a table");

    let mut client = connected(control, TOKEN).await;
    assert_eq!(next(&mut client).await.as_deref(), Some(r#"{"type":"hello","generation":1}"#));
    assert!(fetch(listen).await.unwrap_err().starts_with("refused"), "a hello is no table");
    // A refused connection does not close the one that holds the token.
    assert_eq!(next(&mut connected(control, "again").await).await, None);
    let table = format!(r#"{{"type":"table","revision":1,"routes":[{{"host":"s.example","upstream":"{address}"}}]}}"#);
    assert_eq!(said(&mut client, &table).await, r#"{"type":"applied","revision":1}"#);

    timeout(WAIT, async {
        while fetch(listen).await.is_err() {
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(fetch(listen).await.unwrap(), "quick");

    // The next client to send the token replaces this one.
    let mut next_client = connected(control, TOKEN).await;
    assert_eq!(next(&mut next_client).await.as_deref(), Some(r#"{"type":"hello","generation":1}"#));
    assert_eq!(next(&mut client).await, None);

    stop.send(()).unwrap();
    assert_eq!(running.await.unwrap().unwrap(), Outcome { ended: Ended::Stopped, cut_off: 0 });
}

#[tokio::test]
async fn a_router_told_to_stop_before_its_first_table_ends_having_listened_nowhere() {
    let (listen, control) = (free(), free());
    let (running, stop) = started(options(listen, control));
    let mut client = connected(control, TOKEN).await;
    assert_eq!(next(&mut client).await.as_deref(), Some(r#"{"type":"hello","generation":1}"#));
    stop.send(()).unwrap();
    assert_eq!(running.await.unwrap().unwrap(), Outcome { ended: Ended::Stopped, cut_off: 0 });
    assert!(TcpStream::connect(listen).await.is_err());
}

#[tokio::test]
async fn a_host_less_port_listens_on_every_address_family_the_machine_has() {
    let address = upstream(|_, _| async { Response::new(Body::from("quick".to_owned())) }).await;
    let (listen, control) = (free(), free());
    let mut at = options(listen, control);
    at.listen = Listen::parse(&format!(":{}", listen.port())).unwrap();
    at.control = Control::Port { port: control.port(), token: Token::new(TOKEN).unwrap() };
    assert_eq!(at.listen, Listen::Port(listen.port()));
    let (running, stop) = started(at);

    let mut client = connected(control, TOKEN).await;
    assert_eq!(next(&mut client).await.as_deref(), Some(r#"{"type":"hello","generation":1}"#));
    let table = format!(r#"{{"type":"table","revision":1,"routes":[{{"host":"s.example","upstream":"{address}"}}]}}"#);
    assert_eq!(said(&mut client, &table).await, r#"{"type":"applied","revision":1}"#);
    timeout(WAIT, async {
        while fetch(listen).await.is_err() {
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(fetch(listen).await.unwrap(), "quick");

    stop.send(()).unwrap();
    assert_eq!(running.await.unwrap().unwrap(), Outcome { ended: Ended::Stopped, cut_off: 0 });
}
