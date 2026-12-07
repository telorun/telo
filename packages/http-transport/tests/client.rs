//! The client, against servers of this process. No Node twin.

mod support;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use support::*;
use telorun_http_transport::http::{StatusCode, Version};
use telorun_http_transport::*;
use tokio::sync::mpsc;
use tokio::time::{sleep, timeout};

#[tokio::test]
async fn asks_over_one_kept_connection_and_follows_no_redirect() {
    let peers = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&peers);
    let server = started(ServerOptions::default(), move |request, peer| {
        seen.lock().unwrap().push(peer.address.unwrap());
        async move {
            let mut response = answer(format!("{} {}", request.headers()["host"].to_str().unwrap(), request.uri()));
            if request.uri().path() == "/moved" {
                *response.status_mut() = StatusCode::FOUND;
                response.headers_mut().insert("location", "/elsewhere".parse().unwrap());
            }
            response
        }
    })
    .await;
    let client = plain();
    let first = client.send(get(server.url("/a?b=c")), Deadlines::default()).await.unwrap();
    assert_eq!(text(first).await, format!("{} /a?b=c", server.address));
    let moved = client.send(get(server.url("/moved")), Deadlines::default()).await.unwrap();
    assert_eq!(moved.status(), StatusCode::FOUND);
    assert_eq!(text(moved).await, format!("{} /moved", server.address));
    let peers = peers.lock().unwrap();
    assert_eq!(peers.len(), 2);
    assert_eq!(peers[0], peers[1]);
}

#[tokio::test]
async fn speaks_http2_where_the_server_chooses_it_and_http1_where_the_caller_does() {
    let (url, connections) = secured().await;
    let client = trusting();
    let first = client.send(get(&url), Deadlines::default()).await.unwrap();
    assert_eq!(first.version(), Version::HTTP_2);
    let (one, two) =
        tokio::join!(client.send(get(&url), Deadlines::default()), client.send(get(&url), Deadlines::default()));
    for response in [first, one.unwrap(), two.unwrap()] {
        assert_eq!(text(response).await, "hello");
    }
    assert_eq!(connections.load(Ordering::Relaxed), 1);

    let tls = client_tls(Roots::pinned(AUTHORITY).unwrap()).http1_only();
    let response = HttpClient::tcp(Some(tls), EgressPolicy::open()).send(get(&url), Deadlines::default()).await;
    assert_eq!(response.unwrap().version(), Version::HTTP_11);
}

#[tokio::test]
async fn trusts_the_roots_it_was_given_alone() {
    let (url, _) = secured().await;
    let directory = tempfile::tempdir().unwrap();
    let file = directory.path().join("roots.pem");
    std::fs::write(&file, AUTHORITY).unwrap();
    let asked = |roots: Roots| {
        let (client, request) = (HttpClient::tcp(Some(client_tls(roots)), EgressPolicy::open()), get(&url));
        async move {
            let asked = client.send(request, Deadlines::default()).await;
            asked.map(|response| response.status()).map_err(|error| error.failure)
        }
    };
    assert_eq!(asked(Roots::public()).await, Err(TransportFailure::Tls));
    assert_eq!(asked(Roots::public().with_file(&file).unwrap()).await, Ok(StatusCode::OK));
    assert_eq!(asked(Roots::pinned(OTHER_AUTHORITY).unwrap()).await, Err(TransportFailure::Tls));
    assert_eq!(Roots::pinned(b"no certificate").unwrap_err().failure, TransportFailure::Tls);
    let refused = plain().send(get(&url), Deadlines::default()).await.unwrap_err();
    assert_eq!(refused.failure, TransportFailure::InvalidRequest);
}

#[cfg(unix)]
#[tokio::test]
async fn asks_over_a_unix_socket() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("socket");
    let listener = tokio::net::UnixListener::bind(&path).unwrap();
    tokio::spawn(serve(
        Listener::Unix(listener),
        ServerOptions::default(),
        |request, peer| async move { answer(format!("{} {:?}", request.uri(), peer.address)) },
        std::future::pending(),
    ));
    let response = HttpClient::unix(&path).send(get("http://engine/v1/info"), Deadlines::default()).await.unwrap();
    assert_eq!(text(response).await, "/v1/info None");
}

#[tokio::test]
async fn a_plain_client_asks_its_own_host_and_port_whatever_a_url_names() {
    let server = started(ServerOptions::default(), |request, _| async move {
        answer(format!("{} {}", request.headers()["host"].to_str().unwrap(), request.uri()))
    })
    .await;
    let plain = HttpClient::plain(server.address.ip().to_string(), server.address.port());
    let response = plain.send(get("https://telo.example.com/agent/v1/desired"), Deadlines::default()).await.unwrap();
    assert_eq!(text(response).await, "telo.example.com /agent/v1/desired");
}

#[tokio::test]
async fn connects_to_no_address_its_policy_refuses() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let refusing = HttpClient::tcp(None, EgressPolicy::admitting(|address| !address.is_loopback()));
    for host in ["127.0.0.1", "localhost"] {
        let refused = refusing.send(get(format!("http://{host}:{port}/")), Deadlines::default()).await.unwrap_err();
        assert!(matches!(refused.failure, TransportFailure::EgressDenied { address } if address.is_loopback()));
    }
    assert!(timeout(Duration::from_millis(100), listener.accept()).await.is_err(), "nothing connected");

    let server = started(ServerOptions::default(), |_, _| async { answer(Body::empty()) }).await;
    let admitting = HttpClient::tcp(None, EgressPolicy::admitting(|address| address.is_loopback()));
    admitting.send(get(server.url("/")), Deadlines::default()).await.unwrap();
}

#[tokio::test]
async fn reaches_a_name_beneath_localhost_on_loopback_without_a_resolver() {
    let server = started(ServerOptions::default(), |request, _| async move {
        answer(request.headers()["host"].to_str().unwrap().to_owned())
    })
    .await;
    let judged = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&judged);
    let client = HttpClient::tcp(
        None,
        EgressPolicy::admitting(move |address| {
            seen.lock().unwrap().push(address.to_string());
            true
        }),
    );
    let host = format!("App.localhost.:{}", server.address.port());
    let response = client.send(get(format!("http://{host}/")), Deadlines::default()).await.unwrap();
    assert_eq!(text(response).await, host);
    assert_eq!(*judged.lock().unwrap(), ["127.0.0.1", "::1"]);
}

#[tokio::test]
async fn every_wait_has_its_deadline() {
    let timed_out = |error: TransportError| match error.failure {
        TransportFailure::TimedOut(deadline) => deadline,
        failure => panic!("{failure:?}: {error}"),
    };
    // Accepts, and says nothing: the TLS handshake never ends.
    let silent = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("https://localhost:{}/", silent.local_addr().unwrap().port());
    let connecting = trusting().send(get(url), deadlines(50)).await;
    assert_eq!(timed_out(connecting.unwrap_err()), Deadline::Connect);

    let address = scripted(|stream| async move {
        sleep(Duration::from_secs(60)).await;
        drop(stream);
    })
    .await;
    let unanswered = plain().send(get(format!("http://{address}/")), deadlines(50)).await;
    assert_eq!(timed_out(unanswered.unwrap_err()), Deadline::Idle);

    let address = scripted(|mut stream| async move {
        write(&mut stream, "HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\nsome").await;
        sleep(Duration::from_secs(60)).await;
    })
    .await;
    let response = plain().send(get(format!("http://{address}/")), deadlines(50)).await.unwrap();
    let mut body = response.into_body();
    assert_eq!(body.chunk().await.unwrap().as_deref(), Some(&b"some"[..]));
    assert_eq!(timed_out(body.chunk().await.unwrap_err()), Deadline::Idle);
    assert_eq!(timed_out(body.chunk().await.unwrap_err()), Deadline::Idle, "a failed body never reads as ended");

    let address = scripted(|mut stream| async move {
        write(&mut stream, "HTTP/1.1 200 OK\r\ncontent-length: 1000\r\n\r\n").await;
        for _ in 0..1000 {
            write(&mut stream, "x").await;
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await;
    let overall = Deadlines { overall: Some(Duration::from_millis(200)), ..Deadlines::default() };
    let response = plain().send(get(format!("http://{address}/")), overall).await.unwrap();
    assert_eq!(timed_out(response.into_body().read_to_end(1000).await.unwrap_err()), Deadline::Overall);
}

#[tokio::test]
async fn an_upload_still_being_taken_is_not_idle() {
    let server = started(ServerOptions::default(), |request, _| async move {
        let body = request.into_body().read_to_end(1 << 20).await.unwrap();
        answer(body.len().to_string())
    })
    .await;
    let (mut sender, body) = Body::channel(None);
    tokio::spawn(async move {
        for _ in 0..10 {
            sleep(Duration::from_millis(40)).await;
            assert!(sender.send("0123456789").await);
        }
        sender.finish().await;
    });
    let request = Request::post(server.url("/")).body(body).unwrap();
    assert_eq!(text(plain().send(request, deadlines(200)).await.unwrap()).await, "100");
}

#[tokio::test]
async fn a_body_is_held_to_its_readers_limit() {
    let server = started(ServerOptions::default(), |request, _| async move {
        if request.uri().path() == "/declared" {
            return answer("x".repeat(11));
        }
        let (mut sender, body) = Body::channel(None);
        tokio::spawn(async move {
            for _ in 0..11 {
                sender.send("x").await;
            }
            sender.finish().await;
        });
        answer(body)
    })
    .await;
    for path in ["/declared", "/streamed"] {
        let response = plain().send(get(server.url(path)), Deadlines::default()).await.unwrap();
        let refused = response.into_body().read_to_end(10).await.unwrap_err();
        assert_eq!(refused.failure, TransportFailure::BodyTooLarge { limit: 10 }, "{path}");
        let response = plain().send(get(server.url(path)), Deadlines::default()).await.unwrap();
        assert_eq!(response.into_body().read_to_end(11).await.unwrap().len(), 11, "{path}");
    }
}

#[tokio::test]
async fn a_body_cut_short_never_reads_as_whole() {
    let address = scripted(|mut stream| async move {
        write(&mut stream, "HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n4\r\nsome\r\n").await;
    })
    .await;
    let response = plain().send(get(format!("http://{address}/")), Deadlines::default()).await.unwrap();
    let cut = response.into_body().read_to_end(1000).await.unwrap_err();
    assert_eq!(cut.failure, TransportFailure::Interrupted);

    let server = started(ServerOptions::default(), |request, _| async move {
        match request.into_body().read_to_end(1000).await {
            Ok(_) => answer("whole".to_owned()),
            Err(_) => answer("cut".to_owned()),
        }
    })
    .await;
    for size in [None, Some(8)] {
        let (mut sender, body) = Body::channel(size);
        tokio::spawn(async move {
            sender.send("some").await;
        });
        let request = Request::post(server.url("/")).body(body).unwrap();
        let failed = plain().send(request, Deadlines::default()).await.unwrap_err();
        assert_eq!(failed.failure, TransportFailure::RequestBody, "{size:?}: {failed}");
    }
}

#[tokio::test]
async fn dropping_a_request_or_its_answer_ends_the_connection() {
    let (ended, mut endings) = mpsc::channel(2);
    let address = scripted(move |mut stream| {
        let ended = ended.clone();
        async move {
            write(&mut stream, "HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\nsome").await;
            ended.send(closed(&mut stream).await).await.unwrap();
        }
    })
    .await;
    let response = plain().send(get(format!("http://{address}/")), Deadlines::default()).await.unwrap();
    drop(response);
    assert_eq!(endings.recv().await, Some(true));

    let (ended, mut endings) = mpsc::channel(2);
    let address = scripted(move |mut stream| {
        let ended = ended.clone();
        async move {
            ended.send(false).await.unwrap();
            ended.send(closed(&mut stream).await).await.unwrap();
        }
    })
    .await;
    let client = plain();
    tokio::select! {
        _ = client.send(get(format!("http://{address}/")), Deadlines::default()) => panic!("answered"),
        asked = endings.recv() => assert_eq!(asked, Some(false)),
    }
    assert_eq!(endings.recv().await, Some(true));
}

#[tokio::test]
async fn a_kept_connection_found_closed_is_replaced() {
    let connections = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&connections);
    let address = scripted(move |mut stream| {
        counted.fetch_add(1, Ordering::Relaxed);
        async move {
            write(&mut stream, "HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok").await;
            // Kept open until the next request arrives, which is never answered.
            read_head(&mut stream).await;
        }
    })
    .await;
    let client = plain();
    for _ in 0..3 {
        let response = client.send(get(format!("http://{address}/")), Deadlines::default()).await.unwrap();
        assert_eq!(text(response).await, "ok");
    }
    assert_eq!(connections.load(Ordering::Relaxed), 3);
}

#[tokio::test]
async fn a_body_nobody_reads_stops_whoever_writes_it() {
    const PIECE: usize = 64 * 1024;
    let written = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&written);
    let server = started(ServerOptions::default(), move |_, _| {
        let counted = Arc::clone(&counted);
        async move {
            let (mut sender, body) = Body::channel(None);
            tokio::spawn(async move {
                while sender.send(vec![7; PIECE]).await {
                    counted.fetch_add(PIECE, Ordering::Relaxed);
                }
            });
            answer(body)
        }
    })
    .await;
    let response = plain().send(get(server.url("/")), Deadlines::default()).await.unwrap();
    let mut settled = usize::MAX;
    let settling = async {
        while settled != written.load(Ordering::Relaxed) {
            settled = written.load(Ordering::Relaxed);
            sleep(Duration::from_millis(300)).await;
        }
    };
    timeout(Duration::from_secs(20), settling).await.expect("the writer stops");
    // What two sockets hold, which is the system's.
    assert!(settled < 32 << 20, "{settled} bytes were written to a reader that read none");
    drop(response);
}
