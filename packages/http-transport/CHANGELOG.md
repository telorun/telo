# Changelog

## 0.4.0 - 2026-12-29
### Fixed
* Localhost names are matched by the rule `telorun-egress-policy` holds, so every Telo client reads the same names as loopback.

## 0.3.0 - 2026-12-13
### Added
* `HttpClient::plain(host, port)`: plain HTTP/1.1 over TCP to one host and port, whatever a URL names.
* The client connects to `localhost` and every name beneath it (`app.localhost`) at 127.0.0.1, then ::1, without a resolver call (RFC 6761); every other name resolves as before.
* The server and the client switch an HTTP/1.1 connection to another protocol: Upgrade::requested takes what a request asks with Connection: upgrade and an Upgrade header, upgrade.accept answers 101 Switching Protocols and hands the connection to the handler as a byte stream on the connection's own task (counted among the connections held and cut off by a shutdown after its grace), and Upgraded::of is the connection a 101 answer to the client hands over, which is never kept.
### Fixed
* A server told to stop answers the first request of a connection it accepted as it stopped, instead of closing it unanswered; the session router's handover no longer cuts a client's request with a broken pipe.

## 0.2.0 - 2026-12-05
### Added
* New Rust crate telorun-http-transport (MIT): an HTTP/1.1 and HTTP/2 client and server loop over hyper in which every buffer, queue and wait has a named bound. The client connects over TCP, TLS with a crypto provider the caller passes (public roots, a PEM file beside them, or a pinned authority alone) and Unix sockets, judges every address of a host before it connects to one, keeps connections, follows no redirect and ends what it is doing when a request or its body is dropped. Bodies are streamed with backpressure and held to size limits and to connect, idle and overall deadlines; the plain-text server bounds its connections, heads, bodies and waits and shuts down gracefully.
