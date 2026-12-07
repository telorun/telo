//! Every number the router bounds something by.

use std::time::Duration;

/// The generation of the control protocol, said in `hello`.
pub const CONTROL_GENERATION: u64 = 1;

/// One control message, its newline excluded. A longer line is refused as `invalid` and skipped.
pub const CONTROL_MESSAGE_BYTES: usize = 16 * 1024 * 1024;
/// The most one route takes in a `table` or a `change` (`set`), encoded as the vectors encode it, its
/// separating comma included: a 253-byte host and the longest upstream (`[v6]:port`, 53 bytes), 332 in all.
pub const ROUTE_BYTES: usize = 340;
/// The most one host takes in a `change`'s `remove`, quotes and comma included.
pub const REMOVED_HOST_BYTES: usize = 256;
/// What a message holds besides its routes and hosts.
pub const ENVELOPE_BYTES: usize = 128;

/// The longest host a route names.
pub const HOST_BYTES: usize = 253;

/// Connections held at once across every worker; each worker holds its share.
pub const CONNECTIONS: usize = 4096;
/// Making a connection to an upstream: an address on the machine answers at once or not at all.
pub const UPSTREAM_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// An upstream that sends and takes nothing, its answer's head and a streamed body (a debug stream)
/// alike. A switched connection (a WebSocket) is not timed.
pub const UPSTREAM_IDLE_TIMEOUT: Duration = Duration::from_secs(60 * 60);

/// What a router given no `--grace` waits for its connections once it stops accepting.
pub const DEFAULT_GRACE: Duration = Duration::from_secs(30);

/// The handover's message after the listener: the table as a control `table` message would carry it.
pub const HANDOVER_MESSAGE_BYTES: usize = CONTROL_MESSAGE_BYTES;

/// The longest control token a router is given, and the longest first line it reads for one.
pub const TOKEN_BYTES: usize = 256;
/// How long a TCP control connection has to send its token.
pub const TOKEN_WITHIN: Duration = Duration::from_secs(10);
/// TCP control connections that have not yet sent their token, at most; more are closed unread.
pub const TOKEN_PENDING: usize = 32;
