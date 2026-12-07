//! Every number this contract bounds something by. Rust only, as the whole crate is.

use std::time::Duration;

/// Bytes of each JSON body an agent sends. A report holds the worst of the agent's own part and of any one
/// item, whole, as `tests/bounds.rs` measures.
pub const ENROLL_BYTES: usize = 1024 * 1024;
pub const OBSERVED_BYTES: usize = 13 * 1024 * 1024;
pub const LOG_BATCHES_BYTES: usize = 2 * 1024 * 1024;
/// Items of one report, of every list together.
pub const OBSERVED_ITEMS: usize = 1000;
/// Bytes of a preparation's diagnostics and refusals together, as JSON: an agent keeps the first that fit,
/// errors first.
pub const PREPARATION_DIAGNOSTICS_BYTES: usize = 1024 * 1024;

/// Bytes of one answer of the desired state: the head at its worst and one item at its bound, as
/// `tests/bounds.rs` measures.
pub const DESIRED_BYTES: usize = 6 * 1024 * 1024;
/// Items and removals of one answer of the desired state, together.
pub const DESIRED_ITEMS: usize = 1000;
/// Bytes of one item of the desired state as it is sent, its generation included.
pub const DESIRED_ITEM_BYTES: usize = 5 * 1024 * 1024;
/// Bytes of one deployment as JSON; a control plane fails one that is larger.
pub const DEPLOYMENT_BYTES: usize = 3 * 1024 * 1024;
/// Bytes of any other answer an agent reads whole.
pub const ANSWER_BYTES: usize = 1024 * 1024;

/// How long an agent's long poll is held at most.
pub const DESIRED_HOLD: Duration = Duration::from_secs(25);

/// A closure, over which its preparation failed.
pub const CLOSURE_BYTES: u64 = 2 * 1024 * 1024 * 1024;
pub const CLOSURE_UNPACKED_BYTES: u64 = 4 * 1024 * 1024 * 1024;
pub const CLOSURE_FILES: u64 = 200_000;

/// A chunk of a volume copy, compressed and unpacked: it is cut at whichever comes first.
pub const VOLUME_COPY_CHUNK_BYTES: u64 = 64 * 1024 * 1024;
pub const VOLUME_COPY_CHUNK_UNPACKED_BYTES: u64 = 1024 * 1024 * 1024;
/// What a file's changes are sent in, each at an offset that is a multiple of it.
pub const VOLUME_COPY_BLOCK_BYTES: u64 = 64 * 1024;
/// Chunks of one copy stored and not yet asked past by its receiver.
pub const VOLUME_COPY_WINDOW: u64 = 4;
/// Of a machine's disk, in percent, a receiver keeps free and a move leaves free.
pub const VOLUME_COPY_DISK_SPARE_PERCENT: u64 = 10;
/// How long a chunk not stored yet is waited for before the answer is that it is not.
pub const VOLUME_COPY_HOLD: Duration = Duration::from_secs(25);
/// Bytes of one entry's extended header, its path and its link's target included.
pub const VOLUME_COPY_HEADER_BYTES: usize = 64 * 1024;

/// Of one line's text or record, as JSON.
pub const LOG_LINE_BYTES: usize = 16 * 1024;
pub const LOG_BATCH_ENTRIES: usize = 500;
pub const LOG_BATCH_BYTES: usize = 1024 * 1024;
/// Held back per tail while the control plane cannot be reached, and by all of them; past either the
/// oldest go, and a gap says so.
pub const LOG_TAIL_BYTES: usize = 4 * 1024 * 1024;
pub const LOG_TAILS_BYTES: usize = 8 * 1024 * 1024;
/// How long entries may wait for a fuller batch.
pub const LOG_FLUSH: Duration = Duration::from_millis(250);

/// Items of each kind a target holds, and its agent's ledger: what bounds an answer or a report is
/// `DESIRED_ITEMS` and `OBSERVED_ITEMS`.
pub const ENVIRONMENTS: usize = 10_000;
pub const VOLUMES: usize = 50_000;
pub const PREPARATIONS: usize = 1000;
pub const LOG_TAILS: usize = 1000;
/// Of one log tail.
pub const TAILED_INSTANCES: usize = 256;
pub const CHECKS: usize = 16;
pub const CHECK_RESULTS: usize = 256;
pub const FEATURES: usize = 256;
pub const GRANTS: usize = 16;
pub const ARTIFACTS: usize = 64;

/// Of one environment.
pub const PORTS: usize = 64;
pub const VARIABLES: usize = 2048;
pub const MOUNTS: usize = 256;
pub const ROUTES: usize = 512;
pub const RETAINED: usize = 64;
pub const INSTANCES: usize = 2000;
pub const REPLICAS: i64 = 1000;
pub const HOLD_SECONDS: i64 = 600;
pub const TIMEOUT_SECONDS: i64 = 86_400;
/// One value in the clear, and one sealed one.
pub const VALUE_CHARACTERS: usize = 32_768;
pub const SEALED_VALUE_CHARACTERS: usize = 1_048_576;
/// The base64url of everything an environment has sealed.
pub const CIPHERTEXT_CHARACTERS: usize = 1_500_000;

/// What an agent reports of itself.
pub const SETTINGS_BYTES: usize = 65_536;
pub const SETTINGS_SCHEMA_BYTES: usize = 262_144;
pub const DETAILS_BYTES: usize = 65_536;
pub const REQUIREMENTS: usize = 64;
pub const ROUTING_ADDRESSES: usize = 16;
pub const STORAGE_OFFERINGS: usize = 64;
pub const CAPABILITIES: usize = 32;
pub const HOSTS: usize = 256;
/// The hosts the control plane itself is answered at: its own, and its Studio's.
pub const CONTROL_PLANE_HOSTS: usize = 2;

/// The certificates a control plane is verified by, as PEM.
pub const CERTIFICATES_BYTES: usize = 65_536;
/// A certificate signing request, as PEM.
pub const SIGNING_REQUEST_CHARACTERS: usize = 8192;

/// What a preparation answers.
pub const INPUTS_BYTES: usize = 1_048_576;
pub const NEEDS_BYTES: usize = 1_048_576;
pub const DIAGNOSTICS: usize = 200;
pub const DIAGNOSTIC_CHARACTERS: usize = 8192;
/// A sentence, or a detail of one.
pub const MESSAGE_CHARACTERS: usize = 1000;

/// A shorter secret would take ordinary words out of a log with it.
pub const REDACTED_CHARACTERS: usize = 8;

/// Editor sessions (feature `sessions`): the applications of one, the events of one in a report, and what a
/// target holds of them.
pub const SESSIONS: usize = 10_000;
pub const SESSION_APPS: usize = 8;
pub const SESSION_EVENTS: usize = 256;
/// One front event: an open request is at most 8 KiB of URL.
pub const FRONT_EVENT_BYTES: usize = 16_384;
pub const SESSION_KEYS: usize = 8;
pub const SESSION_KEY_BYTES: usize = 4096;
pub const SESSION_ORIGINS: usize = 64;
/// The origin's host, each app's ports and the agent's.
pub const SESSION_ROUTES: usize = 1024;
/// Why a session's agent is not given to its front, in bytes: the runner protocol's bound on a reason.
pub const SESSION_AGENT_REASON_BYTES: usize = 1024;

/// Shares (feature `shares`): the hosts of one, its tunnel's and one per port it shares, and the longest upstream,
/// `[<IPv6>]:<port>`.
pub const SHARE_HOSTS: usize = 64;
pub const SHARE_UPSTREAM_CHARACTERS: usize = 47;
