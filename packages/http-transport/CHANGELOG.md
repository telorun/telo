# Changelog

## 0.2.0 - 2026-12-05
### Added
* New Rust crate telorun-http-transport (MIT): an HTTP/1.1 and HTTP/2 client and server loop over hyper in which every buffer, queue and wait has a named bound. The client connects over TCP, TLS with a crypto provider the caller passes (public roots, a PEM file beside them, or a pinned authority alone) and Unix sockets, judges every address of a host before it connects to one, keeps connections, follows no redirect and ends what it is doing when a request or its body is dropped. Bodies are streamed with backpressure and held to size limits and to connect, idle and overall deadlines; the plain-text server bounds its connections, heads, bodies and waits and shuts down gracefully.
