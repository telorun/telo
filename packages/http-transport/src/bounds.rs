//! Every number this crate bounds something by. No Node twin.

use std::time::Duration;

/// The largest piece of a body handed over at once.
pub const CHUNK_BYTES: usize = 64 * 1024;
/// Pieces a streamed body holds between whoever makes it and the connection.
pub const CHUNKS_IN_FLIGHT: usize = 2;

/// A message head, its request or status line included.
pub const HEADER_BYTES: usize = 32 * 1024;
/// Header fields of an HTTP/1.1 head.
pub const HEADER_FIELDS: usize = 100;
/// What a connection buffers of HTTP/1.1 in each direction.
pub const HTTP1_BUFFER_BYTES: usize = 64 * 1024;

/// What a peer may send on one HTTP/2 stream before it is read.
pub const HTTP2_STREAM_WINDOW_BYTES: u32 = 64 * 1024;
/// What a peer may send on one HTTP/2 connection before it is read.
pub const HTTP2_CONNECTION_WINDOW_BYTES: u32 = 256 * 1024;
pub const HTTP2_FRAME_BYTES: u32 = 16 * 1024;
/// What one HTTP/2 stream holds of an outgoing body.
pub const HTTP2_SEND_BUFFER_BYTES: usize = 64 * 1024;
/// Requests at once on one HTTP/2 connection a server accepted.
pub const HTTP2_STREAMS: u32 = 100;
/// How often a quiet HTTP/2 connection with requests in flight is pinged, and how long a ping may go
/// unanswered.
pub const HTTP2_PING_INTERVAL: Duration = Duration::from_secs(20);
pub const HTTP2_PING_TIMEOUT: Duration = Duration::from_secs(20);

/// Resolving, connecting, and the TLS and HTTP/2 handshakes.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
/// Waiting on a peer that sends and takes nothing.
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(60);
/// Addresses of one host a connection is tried to.
pub const CONNECT_ADDRESSES: usize = 8;

/// Idle connections a client keeps to one host, and in all.
pub const IDLE_CONNECTIONS_PER_HOST: usize = 4;
pub const IDLE_CONNECTIONS: usize = 32;
/// How long an idle connection is kept: shorter than servers keep theirs, so few are found closed.
pub const IDLE_CONNECTION_LIFETIME: Duration = Duration::from_secs(15);

/// Connections a server holds at once; the next waits to be accepted.
pub const SERVER_CONNECTIONS: usize = 1024;
/// A whole head, the wait for a kept-alive connection's next one included.
pub const SERVER_HEAD_TIMEOUT: Duration = Duration::from_secs(30);
/// A connection no request is in flight on.
pub const SERVER_IDLE_TIMEOUT: Duration = Duration::from_secs(120);
/// A request's body a server reads.
pub const SERVER_BODY_BYTES: u64 = 4 * 1024 * 1024;
/// Waiting on a client that takes none of what is written to it.
pub const SERVER_WRITE_STALL_TIMEOUT: Duration = Duration::from_secs(60);
/// What a client that is still sending is read for, unheard, once its answer was sent: closing at once
/// would reset the connection, and the answer with it.
pub const SERVER_LINGER: Duration = Duration::from_secs(2);
/// What a shutdown waits for the requests in flight.
pub const SERVER_SHUTDOWN_GRACE: Duration = Duration::from_secs(30);
/// A connection asked to close, before it is closed.
pub const SERVER_CLOSE_GRACE: Duration = Duration::from_secs(5);
/// The wait after a refused `accept` (the process is out of file descriptors).
pub const SERVER_ACCEPT_RETRY: Duration = Duration::from_millis(100);
