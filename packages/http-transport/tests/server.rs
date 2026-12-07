//! The server, against clients of this process. No Node twin.

mod support;

use std::time::Duration;

use hyper_util::rt::{TokioExecutor, TokioIo};
use support::*;
use telorun_http_transport::http::{StatusCode, Version};
use telorun_http_transport::*;
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio::time::{sleep, timeout};

fn millis(millis: u64) -> Duration {
    Duration::from_millis(millis)
}

/// An HTTP/2 connection opened with prior knowledge, and its driver.
async fn http2(
    server: &Running,
) -> (hyper::client::conn::http2::SendRequest<Body>, tokio::task::JoinHandle<hyper::Result<()>>) {
    let stream = TcpStream::connect(server.address).await.unwrap();
    let (sender, connection) =
        hyper::client::conn::http2::handshake(TokioExecutor::new(), TokioIo::new(stream)).await.unwrap();
    (sender, tokio::spawn(connection))
}

#[tokio::test]
async fn answers_http2_opened_in_plain_text() {
    let server = started(ServerOptions::default(), |request, _| async move {
        assert_eq!(request.version(), Version::HTTP_2);
        answer(Body::streamed(request.into_body()))
    })
    .await;
    let (mut sender, _driver) = http2(&server).await;
    let request = Request::post(server.url("/")).body(Body::from("echoed".to_owned())).unwrap();
    let mut body = sender.send_request(request).await.unwrap().into_body();
    let mut read = Vec::new();
    while let Some(frame) = std::future::poll_fn(|cx| {
        hyper::body::Body::poll_frame(std::pin::Pin::new(&mut body), cx)
    })
    .await
    {
        read.extend_from_slice(&frame.unwrap().into_data().unwrap());
    }
    assert_eq!(read, b"echoed");
}

#[tokio::test]
async fn refuses_a_head_and_a_body_that_are_too_large() {
    let options = ServerOptions { body_bytes: 10, ..ServerOptions::default() };
    let server = started(options, |request, _| async move {
        let path = request.uri().path().to_owned();
        let body = request.into_body();
        // A route may narrow the server's limit.
        let body = if path == "/narrow" { body.limited(5) } else { body };
        match body.read_to_end(1 << 20).await {
            Ok(body) => answer(body),
            Err(error) => answer(format!("{:?}", error.failure)),
        }
    })
    .await;
    let post = |path: &str, body: Body| Request::post(server.url(path)).body(body).unwrap();
    let asked = |request| async { text(plain().send(request, Deadlines::default()).await.unwrap()).await };
    assert_eq!(asked(post("/", "0123456789".to_owned().into())).await, "0123456789");
    assert_eq!(asked(post("/", "0123456789A".to_owned().into())).await, "BodyTooLarge { limit: 10 }");
    assert_eq!(asked(post("/narrow", "012345".to_owned().into())).await, "BodyTooLarge { limit: 5 }");
    let (mut sender, body) = Body::channel(None);
    tokio::spawn(async move { while sender.send("01234").await {} });
    assert_eq!(asked(post("/", body)).await, "BodyTooLarge { limit: 10 }");

    let mut large = get(server.url("/"));
    large.headers_mut().insert("x-large", "x".repeat(bounds::HEADER_BYTES).parse().unwrap());
    let refused = plain().send(large, Deadlines::default()).await.unwrap();
    assert_eq!(refused.status(), StatusCode::REQUEST_HEADER_FIELDS_TOO_LARGE);
}

#[tokio::test]
async fn a_shutdown_lets_requests_end_within_its_grace_and_cuts_off_the_rest() {
    let options = ServerOptions { shutdown_grace: millis(500), ..ServerOptions::default() };
    let (begun, mut begins) = mpsc::channel(2);
    let server = started(options, move |request, _| {
        let begun = begun.clone();
        async move {
            begun.send(()).await.unwrap();
            let wait = if request.uri().path() == "/slow" { 60_000 } else { 100 };
            sleep(millis(wait)).await;
            answer("done".to_owned())
        }
    })
    .await;
    let quick = tokio::spawn(async move {
        let client = plain();
        let response = client.send(get(server.url("/quick")), Deadlines::default()).await.unwrap();
        (text(response).await, server)
    });
    begins.recv().await.unwrap();
    let (done, server) = quick.await.unwrap();
    assert_eq!(done, "done");

    let asked = |path: &str| {
        let request = get(server.url(path));
        tokio::spawn(async move {
            let response = plain().send(request, Deadlines::default()).await?;
            response.into_body().read_to_end(100).await
        })
    };
    let (quick, slow) = (asked("/quick"), asked("/slow"));
    begins.recv().await.unwrap();
    begins.recv().await.unwrap();
    let address = server.address;
    assert_eq!(server.stopped().await, Shutdown { cut_off: 1 });
    assert_eq!(quick.await.unwrap().unwrap(), "done");
    assert_eq!(slow.await.unwrap().unwrap_err().failure, TransportFailure::Interrupted);
    assert!(TcpStream::connect(address).await.is_err());
}

#[tokio::test]
async fn holds_no_more_connections_than_it_was_given() {
    let options = ServerOptions { connections: 1, ..ServerOptions::default() };
    let server = started(options, |_, _| async { answer("served".to_owned()) }).await;
    let first = TcpStream::connect(server.address).await.unwrap();
    let waiting = plain();
    let mut second = Box::pin(waiting.send(get(server.url("/")), Deadlines::default()));
    assert!(timeout(millis(200), second.as_mut()).await.is_err());
    drop(first);
    assert_eq!(text(second.await.unwrap()).await, "served");
}

#[tokio::test]
async fn a_panic_ends_its_own_request() {
    let server = started(ServerOptions::default(), |request, peer| {
        if request.uri().path() == "/at-once" {
            panic!("before anything was awaited");
        }
        async move {
            tokio::task::yield_now().await;
            match request.uri().path() {
                "/later" => panic!("while answering"),
                _ => answer(peer.address.unwrap().to_string()),
            }
        }
    })
    .await;
    let client = plain();
    let ask = |path: &str| client.send(get(server.url(path)), Deadlines::default());
    let before = text(ask("/").await.unwrap()).await;
    for path in ["/at-once", "/later"] {
        assert_eq!(ask(path).await.unwrap().status(), StatusCode::INTERNAL_SERVER_ERROR, "{path}");
    }
    assert_eq!(text(ask("/").await.unwrap()).await, before, "the connection is the same");
}

#[tokio::test]
async fn gives_up_a_client_that_sends_nothing_whole_or_takes_nothing() {
    let options = ServerOptions {
        head_timeout: millis(200),
        idle_timeout: millis(200),
        body_idle_timeout: millis(200),
        write_stall_timeout: millis(200),
        ..ServerOptions::default()
    };
    let (failed, mut failures) = mpsc::channel(1);
    let server = started(options, move |request, _| {
        let failed = failed.clone();
        async move {
            if request.uri().path() == "/upload" {
                let error = request.into_body().read_to_end(100).await.unwrap_err();
                failed.send(error.failure).await.unwrap();
                return answer(Body::empty());
            }
            let (mut sender, body) = Body::channel(None);
            tokio::spawn(async move {
                while sender.send(vec![7; 64 * 1024]).await {}
                failed.send(TransportFailure::Interrupted).await.unwrap();
            });
            answer(body)
        }
    })
    .await;
    for sent in ["", "GET / HTTP/1.1\r\nhost: a\r\n"] {
        let mut stream = TcpStream::connect(server.address).await.unwrap();
        write(&mut stream, sent).await;
        assert!(closed(&mut stream).await, "{sent:?}");
    }
    let (_sender, driver) = http2(&server).await;
    assert!(timeout(Duration::from_secs(5), driver).await.is_ok(), "an HTTP/2 connection with no request");

    let mut stream = TcpStream::connect(server.address).await.unwrap();
    write(&mut stream, "POST /upload HTTP/1.1\r\nhost: a\r\ncontent-length: 10\r\n\r\nsome").await;
    assert_eq!(failures.recv().await, Some(TransportFailure::TimedOut(Deadline::Idle)));

    let mut stream = TcpStream::connect(server.address).await.unwrap();
    write(&mut stream, "GET /download HTTP/1.1\r\nhost: a\r\n\r\n").await;
    let gave_up = timeout(Duration::from_secs(5), failures.recv()).await;
    assert_eq!(gave_up.unwrap(), Some(TransportFailure::Interrupted));
}

/// A server answering an `Upgrade: echo` with a switch to a protocol that sends back what it reads.
async fn echoing(options: ServerOptions) -> Running {
    started(options, |mut request, _| async move {
        let Some(upgrade) = Upgrade::requested(&mut request) else {
            return answer("not asked".to_owned());
        };
        let mut headers = http::HeaderMap::new();
        headers.insert(http::header::CONNECTION, "upgrade".parse().unwrap());
        headers.insert(http::header::UPGRADE, "echo".parse().unwrap());
        upgrade.accept(headers, |mut upgraded| async move {
            let (mut reading, mut writing) = tokio::io::split(&mut upgraded);
            let _ = tokio::io::copy(&mut reading, &mut writing).await;
        })
    })
    .await
}

async fn switched(client: &HttpClient, server: &Running) -> Upgraded {
    let mut request = get(server.url("/"));
    request.headers_mut().insert(http::header::CONNECTION, "upgrade".parse().unwrap());
    request.headers_mut().insert(http::header::UPGRADE, "echo".parse().unwrap());
    let response = client.send(request, Deadlines::default()).await.unwrap();
    assert_eq!(response.status(), StatusCode::SWITCHING_PROTOCOLS);
    assert_eq!(response.headers()[http::header::UPGRADE], "echo");
    Upgraded::of(response).await.unwrap()
}

#[tokio::test]
async fn switches_a_connection_to_the_protocol_its_request_asks_for() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let server = echoing(ServerOptions::default()).await;
    let client = plain();
    assert_eq!(text(client.send(get(server.url("/")), Deadlines::default()).await.unwrap()).await, "not asked");
    let mut upgraded = switched(&client, &server).await;
    for piece in ["first", "second"] {
        upgraded.write_all(piece.as_bytes()).await.unwrap();
        let mut read = vec![0; piece.len()];
        upgraded.read_exact(&mut read).await.unwrap();
        assert_eq!(read, piece.as_bytes());
    }
    let refused = Upgraded::of(client.send(get(server.url("/")), Deadlines::default()).await.unwrap()).await;
    assert_eq!(refused.unwrap_err().failure, TransportFailure::InvalidRequest);
}

#[tokio::test]
async fn a_switched_connection_is_held_until_a_shutdown_cuts_it_off() {
    use tokio::io::AsyncReadExt;
    let options = ServerOptions { connections: 1, shutdown_grace: millis(300), ..ServerOptions::default() };
    let server = echoing(options).await;
    let mut upgraded = switched(&plain(), &server).await;
    let waiting = plain();
    let mut next = Box::pin(waiting.send(get(server.url("/")), Deadlines::default()));
    assert!(timeout(millis(200), next.as_mut()).await.is_err(), "it holds the one connection");
    drop(next);
    assert_eq!(server.stopped().await, Shutdown { cut_off: 1 });
    assert_eq!(upgraded.read(&mut [0; 8]).await.unwrap_or(0), 0);
}
