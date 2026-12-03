# telorun-http-transport

HTTP for programs that share a small machine with what they serve: a client and a server loop over [hyper](https://hyper.rs), speaking HTTP/1.1 and HTTP/2, in which every buffer, queue and wait has a named bound (`bounds`). Rust only: there is no Node twin.

It carries messages and nothing else. It follows no redirect, decodes no content encoding, keeps no cookie, writes no error body, reads no environment and chooses no crypto provider. It is tokio's and runs on a current-thread runtime; it never asks for threads of its own. Name resolution alone uses the runtime's blocking pool.

## Client

```rust
let tls = ClientTls::new(provider, Roots::public())?;
let client = HttpClient::tcp(Some(tls), EgressPolicy::open());
let response = client.send(Request::get("https://example.com/").body(Body::empty())?, Deadlines::default()).await?;
let page = response.into_body().read_to_end(1024 * 1024).await?;
```

- **Connectors.** `HttpClient::tcp(tls, egress)` and, on Unix, `HttpClient::unix(path)`, which asks the socket whatever host a URL names. Without `tls`, `https` is refused. URLs are absolute, `http` or `https`, and hold no credentials.
- **TLS** 1.2 and 1.3, with the `CryptoProvider` passed in: the process default is neither installed nor read. The server chooses HTTP/2 where it speaks it; `ClientTls::http1_only()` offers HTTP/1.1 alone, which large transfers over long distances want, since no 64 KiB stream window paces them.
- **Roots.** `Roots::public()` are Mozilla's, `Roots::pinned(pem)` those of one PEM alone, and `with_file(path)` adds those of a PEM file, read there and then. A program that honours `SSL_CERT_FILE` reads the variable itself, once, as it starts: `Roots::public().with_file(path)`.
- **Egress policy.** `EgressPolicy::admitting(judge)` is asked as each connection is made. A name is resolved once, every address it has is judged, one refused address refuses the host, and the connection goes to one of the judged ones, so a name that answers differently a moment later leads nowhere else. A kept connection was judged when it was made. Unix sockets have no addresses to judge.
- **Deadlines** are each request's: `connect` (resolving, connecting, the handshakes), `idle` (the peer takes and sends nothing) and `overall` (the whole exchange, the body included; none by default). A reader that does not ask for more is not timed by `idle`.
- **Connections** are kept for 15 seconds, at most 4 idle to one host and 32 in all; HTTP/2 requests share one. A kept connection found closed is replaced, and the request sent again where nothing of it was sent or it is a `GET` or `HEAD` with no body. A client's connections belong to the runtime it is used on.
- **Cancelling** is dropping. Dropping `send`, or the response's body before its end, closes an HTTP/1.1 connection and resets an HTTP/2 stream.

## Bodies

An outgoing `Body` is empty, bytes in hand, another's stream (`Body::streamed`), or a channel (`Body::channel(size)`) whose `BodySender` waits while two pieces are in flight. A sender dropped before `finish()` fails the body: the connection is given up, so what was cut short never reads as whole. A body of a stated size may be neither longer nor shorter.

An `IncomingBody` is read in pieces of at most 64 KiB, only as it is asked for. `limited(bytes)` refuses a longer one as soon as its declared size or what arrived says so, and `read_to_end(bytes)` is the whole of it. A failed body answers its failure again at every later read.

## Server

`serve(listener, options, handler, shutdown)` answers HTTP/1.1, and HTTP/2 for a client that opens with it, in plain text over a TCP or Unix listener the caller bound: TLS is terminated in front of it.

- **The handler** is a function from a request and its `Peer` to a response. It is never told of the transport's failures but through the body it reads, and writes what it answers itself. One that panics ends its own request with an empty 500; reporting a panic is the process's hook.
- **Limits.** `ServerOptions` holds the connections at once (the next waits to be accepted), the bytes of a request's body (a handler narrows it with `limited`), and how long a head, a body, an idle connection and a client that takes nothing may last. A head over 32 KiB is refused with a 431.
- **Answering early.** A client still sending when it is answered is read for up to 2 seconds, unheard, so the answer reaches it instead of a reset.
- **Shutdown.** Once `shutdown` resolves nothing more is accepted, each connection ends with the requests on it, and what is left after the grace is cut off and counted. Dropping the future closes everything.

`Peer::address` is `None` over a Unix socket. What a forwarded-address header is worth there is the program's to decide.

## Failures

`TransportError` carries a `failure` told apart by what a caller can do about it — `InvalidRequest`, `EgressDenied`, `Unresolved`, `Unreachable`, `Tls`, `TimedOut(Connect | Idle | Overall)`, `Interrupted`, `BodyTooLarge`, `RequestBody` — and a message that names the host or the socket, and nothing of what was sent.
