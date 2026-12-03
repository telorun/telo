//! Every number this program bounds something by, beyond the protocol's. No Node twin.
//!
//! A bound protects from hostile input or keeps a stream small. None refuses work a person needs in order
//! to hit a memory number.

use std::time::Duration;

/// The runtime's blocking threads, which do files and the packet filter alone.
pub const BLOCKING_THREADS: usize = 4;
pub const THREAD_STACK_BYTES: usize = 256 * 1024;
pub const BLOCKING_KEEP_ALIVE: Duration = Duration::from_secs(10);

pub const CONFIG_BYTES: u64 = 64 * 1024;
pub const IDENTITY_BYTES: u64 = 256 * 1024;
pub const TOKEN_BYTES: u64 = 8 * 1024;
/// One document of the ledger: an environment with everything it has sealed, twice over.
pub const LEDGER_DOCUMENT_BYTES: u64 = 16 * 1024 * 1024;
/// What is remembered of things removed, so that nothing comes back by a late read; the oldest go.
pub const TOMBSTONES: usize = 10_000;

/// Everything is made true again this often, whatever is heard meanwhile.
pub const RECONCILE: Duration = Duration::from_secs(30);
/// A report is sent this long after a change, so that a burst of them is one, and this often without any.
pub const REPORT_SETTLE: Duration = Duration::from_millis(200);
pub const REPORT_INTERVAL: Duration = Duration::from_secs(30);
/// Between tries of a request that may be sent again, growing.
pub const FIRST_PAUSE: Duration = Duration::from_millis(500);
pub const LONGEST_PAUSE: Duration = Duration::from_secs(30);
/// Between readings of an enrollment token's file that holds none the control plane takes.
pub const TOKEN_PAUSE: Duration = Duration::from_secs(5);
/// Beyond how long the control plane holds a poll.
pub const POLL_IDLE: Duration = Duration::from_secs(60);
/// What a command handing a teardown over to the agent says, and what it is answered.
pub const HANDOVER_BYTES: u64 = 4 * 1024;
/// How long the agent waits for a command's question, and for the command to end once it was answered.
pub const HANDED_OVER_WITHIN: Duration = Duration::from_secs(30);
/// Tries of one transfer before it is given up.
pub const TRANSFER_TRIES: usize = 8;
/// An upload that is being verified answers nothing meanwhile.
pub const UPLOAD_IDLE: Duration = Duration::from_secs(10 * 60);

/// What an operator waits for at most before the program ends, and what is left to the next start.
pub const STOP_GRACE: Duration = Duration::from_secs(5);

/// How often an instance that is to become healthy is asked, and one that is.
pub const HEALTH_STARTING: Duration = Duration::from_millis(250);
pub const HEALTH_RUNNING: Duration = Duration::from_secs(10);
/// For one answer.
pub const HEALTH_TIMEOUT: Duration = Duration::from_secs(2);
/// Asked at once.
pub const HEALTH_CHECKS: usize = 8;
/// What both parts of being healthy hold for.
pub const HEALTHY_FOR: Duration = Duration::from_secs(10);
/// Where an instance answers for its health, where its application has not that port itself.
pub const HEALTH_PORT: u16 = 9180;

/// Before an instance that ended by itself is started again, growing, and after how long without an end
/// it begins again.
pub const FIRST_RESTART: Duration = Duration::from_secs(1);
pub const LONGEST_RESTART: Duration = Duration::from_secs(60);
pub const RESTARTS_FORGOTTEN: Duration = Duration::from_secs(10 * 60);
/// What is told of an instance's output where it ended before it was healthy, and how long it is read.
pub const LAST_LINES: u64 = 20;
pub const LAST_CHARACTERS: usize = 1000;
pub const LAST_WITHIN: Duration = Duration::from_secs(5);
/// How long what a version is made of is tried to be had.
pub const FETCH_WITHIN: Duration = Duration::from_secs(15 * 60);
/// How long routes are tried to be put in force before a rollout is given up.
pub const ROUTE_WITHIN: Duration = Duration::from_secs(30);
pub const ROUTE_PAUSE: Duration = Duration::from_millis(500);

/// The addresses instances are given.
pub const NETWORK_POOL: &str = "10.214.0.0/16";
/// What one environment has of them.
pub const SUBNET_BITS: u8 = 27;

/// One answer of the packet filter, how long it is waited for, and how often it is read anew where it changed
/// meanwhile.
pub const FILTER_ANSWER_BYTES: usize = 64 * 1024;
pub const FILTER_WITHIN: Duration = Duration::from_secs(5);
pub const FILTER_TRIES: usize = 8;
/// Between two looks at it because somebody else changed it.
pub const FILTER_PAUSE: Duration = Duration::from_millis(100);

/// One request to the engine, and one that moves much.
pub const ENGINE_IDLE: Duration = Duration::from_secs(60);
pub const ENGINE_LOAD_IDLE: Duration = Duration::from_secs(10 * 60);
/// A stream of events or output, which may say nothing for long.
pub const ENGINE_STREAM_IDLE: Duration = Duration::from_secs(24 * 60 * 60);
/// One answer of the engine, read whole.
pub const ENGINE_ANSWER_BYTES: u64 = 8 * 1024 * 1024;
/// One event of the engine.
pub const ENGINE_EVENT_BYTES: usize = 256 * 1024;

/// One image: its configuration, its layers, and their bytes.
pub const IMAGE_CONFIG_BYTES: u64 = 4 * 1024 * 1024;
pub const IMAGE_LAYERS: usize = 256;
pub const IMAGE_BYTES: u64 = 8 * 1024 * 1024 * 1024;
/// One blob of it, stalled.
pub const IMAGE_IDLE: Duration = Duration::from_secs(60);

/// What an instance writes of output is kept, in files of this many.
pub const OUTPUT_FILE_MIB: u64 = 20;
pub const OUTPUT_FILES: u64 = 5;
/// Processes and threads of an instance.
pub const INSTANCE_PROCESSES: u64 = 4096;

/// A preparation's, where the target's settings name none.
pub const PREPARATION_WITHIN: Duration = Duration::from_secs(15 * 60);
pub const PREPARATION_MEMORY_MIB: u64 = 1536;
pub const PREPARATION_CPU_MILLICORES: u64 = 2000;
pub const PREPARATION_PROCESSES: u64 = 512;
/// What one document of the deploy contract holds, and what of its progress is kept.
pub const PREPARATION_DOCUMENT_BYTES: usize = 8 * 1024 * 1024;
pub const PREPARATION_PROGRESS_BYTES: usize = 16 * 1024;
/// `closure.json` of a tree.
pub const CLOSURE_DOCUMENT_BYTES: u64 = 4 * 1024 * 1024;
/// What a preparation may fetch, and how much of it at once.
pub const RELAYED_BYTES: u64 = 16 * 1024 * 1024 * 1024;
pub const RELAYED_REQUESTS: usize = 64;
/// Directories below one another in a tree that is packed.
pub const TREE_DEPTH: usize = 128;
/// What a volume copy's sender holds of a file at once: the changed blocks one range entry carries.
pub const VOLUME_COPY_RANGE_BYTES: u64 = 1024 * 1024;
/// What a walk of a volume holds of the entries it read, across every directory it is in: a directory with more
/// is sorted on disk.
pub const VOLUME_COPY_WALK_BYTES: u64 = 1024 * 1024;
/// Sorted runs of a walk or of a copy's path log merged at once.
pub const VOLUME_COPY_MERGE_RUNS: usize = 16;

/// What the proxy may use of memory, where the configuration names nothing else.
pub const PROXY_MEMORY_MIB: u64 = 256;
pub const PROXY_PROCESSES: u64 = 512;
pub const PROXY_FILES: u64 = 65_536;
pub const PROXY_LOG_FILE_MIB: u64 = 10;
pub const PROXY_LOG_FILES: u64 = 3;
/// Until a proxy that was started answers over its socket, and between the tries.
pub const PROXY_ANSWERS_WITHIN: Duration = Duration::from_secs(30);
pub const PROXY_PAUSE: Duration = Duration::from_millis(100);
/// One configuration put in force: certificates it names are read, listeners opened.
pub const PROXY_LOAD_IDLE: Duration = Duration::from_secs(60);
/// What is read of an answer of it.
pub const PROXY_ANSWER_BYTES: u64 = 1024 * 1024;
/// A replacement that did not answer is tried again after this long.
pub const PROXY_REPLACED_PAUSE: Duration = Duration::from_secs(10 * 60);
/// How long what a proxy holds goes on once it stops listening, at a load and when another proxy replaces it.
pub const PROXY_GRACE: Duration = Duration::from_secs(60);
/// How long a WebSocket outlives a change of the routes.
pub const STREAM_CLOSE_DELAY: Duration = Duration::from_secs(24 * 60 * 60);
/// How long a request waits for an instance that ended, and for the control plane.
pub const ROUTE_HOLD: Duration = Duration::from_secs(30);
pub const CONTROL_PLANE_HOLD: Duration = Duration::from_secs(120);
/// How long a load that would change something waits for requests another environment holds, from when the
/// change came, and between looks at whether they still are held.
pub const LOAD_WAIT: Duration = Duration::from_secs(30);
pub const LOAD_WAIT_PAUSE: Duration = Duration::from_millis(100);
/// The headers of one request.
pub const REQUEST_HEADER_BYTES: u64 = 64 * 1024;

/// Between looks at a certificate that is not ready, growing, and at one that is.
pub const CERTIFICATE_PAUSE: Duration = Duration::from_secs(2);
pub const CERTIFICATE_LONGEST_PAUSE: Duration = Duration::from_secs(30);
pub const CERTIFICATE_READY_PAUSE: Duration = Duration::from_secs(10 * 60);
/// After how many of them one that the machine makes itself has failed.
pub const CERTIFICATE_TRIES: u32 = 3;
/// One handshake.
pub const HANDSHAKE_WITHIN: Duration = Duration::from_secs(5);
/// What is read of the proxy's record of certificates: its end.
pub const TLS_LOG_BYTES: u64 = 256 * 1024;
/// One certificate, with those it is signed by, or a key.
pub const CERTIFICATE_BYTES: u64 = 1024 * 1024;
/// What is kept of certificates that were read, by the entry they are of.
pub const CERTIFICATE_RECORD_BYTES: u64 = 1024 * 1024;

/// The ACME client: one run of it, how often it looks whether something is to be renewed, and after how
/// long it tries again what failed.
pub const ACME_CLIENT_WITHIN: Duration = Duration::from_secs(30 * 60);
pub const ACME_CLIENT_EVERY: Duration = Duration::from_secs(24 * 60 * 60);
pub const ACME_CLIENT_AGAIN: Duration = Duration::from_secs(60 * 60);
pub const ACME_CLIENT_MEMORY_MIB: u64 = 256;
pub const ACME_CLIENT_CPU_MILLICORES: u64 = 1000;
pub const ACME_CLIENT_PROCESSES: u64 = 64;
pub const ACME_CLIENT_SAID_BYTES: usize = 16 * 1024;

/// How long the next release of the agent has to reach the control plane, and after how long one that
/// failed is tried again.
pub const UPDATE_WITHIN: Duration = Duration::from_secs(120);
pub const UPDATE_AGAIN: Duration = Duration::from_secs(60 * 60);
/// An envelope of a release, and a release's manifest.
pub const ENVELOPE_BYTES: u64 = 1024 * 1024;

/// Lines between a reader of output and the tail they are for.
pub const OUTPUT_LINES: usize = 64;
/// Tails at once.
pub const TAILS: usize = 64;
/// What of one line is read: a longer one is cut.
pub const OUTPUT_LINE_BYTES: usize = 64 * 1024;

/// How long a forward's edge is asked whether it is reached, and its routes waited for, before the forward is
/// told refused; and how long one answer of the edge may take.
pub const FORWARD_PROBE_SECONDS: Duration = Duration::from_secs(30);
pub const FORWARD_PROBE_ANSWER: Duration = Duration::from_secs(5);
/// Bytes of the edge's answer of the address a request came from.
pub const FORWARD_PROBE_BYTES: u64 = 256;
