//! Every number this program bounds something by. No Node twin.

use std::time::Duration;

pub const SECOND: i64 = 1000;
pub const MINUTE: i64 = 60 * SECOND;
pub const HOUR: i64 = 60 * MINUTE;
pub const DAY: i64 = 24 * HOUR;

/// The port listened on where the public address names none of this machine's.
pub const PORT: u16 = 8080;

/// The longest name a control plane may be given for people to see.
pub const NAME_CHARACTERS: usize = 100;
/// Blocking threads (files, name resolution), their stacks, and how long an idle one is kept.
pub const BLOCKING_THREADS: usize = 4;
pub const THREAD_STACK_BYTES: usize = 256 * 1024;
pub const BLOCKING_KEEP_ALIVE: Duration = Duration::from_secs(10);
/// What a stop waits for the requests in flight.
pub const STOP_GRACE: Duration = Duration::from_secs(60);

/// A JSON body, and what those of every request in flight may hold together.
pub const JSON_BODY_BYTES: u64 = 4 * 1024 * 1024;
pub const JSON_BODIES_BYTES: usize = 16 * 1024 * 1024;
/// The body of an exchange, which is read before anybody is known, and those of every one in flight:
/// apart from the others', so whoever has no credential is in nobody's way who has one.
pub const EXCHANGE_BODY_BYTES: u64 = 64 * 1024;
pub const EXCHANGE_BODIES_BYTES: usize = 4 * 1024 * 1024;
/// Transfers at once, and what one that finds no room is told to wait.
pub const UPLOADS: usize = 8;
pub const DOWNLOADS: usize = 32;
pub const BUSY_RETRY_SECONDS: u64 = 5;
/// The largest piece of a file read at once.
pub const FILE_CHUNK_BYTES: usize = 64 * 1024;

pub const USER_AGENT_CHARACTERS: usize = 512;
pub const DETAIL_CHARACTERS: usize = 1000;
pub const REFUSAL_ERRORS: usize = 100;

/// A value, and every one an environment saves.
pub const VALUE_BYTES: usize = 32 * 1024;
pub const SAVED_VALUES_BYTES: i64 = 256 * 1024;

/// SQLite's page cache of each connection, the statements each keeps prepared, and the wait for
/// another process's write.
pub const SQLITE_CACHE_KIB: i64 = 1024;
pub const SQLITE_STATEMENTS: usize = 32;
pub const SQLITE_BUSY: Duration = Duration::from_secs(5);
pub const SQLITE_THREAD_STACK_BYTES: usize = 512 * 1024;
/// Pages a backup copies between two of the writer's turns.
pub const BACKUP_PAGES: i32 = 64;

/// PostgreSQL connections of a replica, the one that listens included.
pub const POSTGRES_CONNECTIONS: usize = 4;
pub const POSTGRES_IDLE: Duration = Duration::from_secs(60);
pub const POSTGRES_CONNECT: Duration = Duration::from_secs(10);
/// Transactions that wait for a connection, and for how long.
pub const STORE_WAITERS: usize = 256;
pub const STORE_WAIT: Duration = Duration::from_secs(15);
pub const WRITE_ATTEMPTS: u32 = 20;
pub const WRITE_RETRY_MS: u64 = 200;
pub const LISTEN_RETRY: Duration = Duration::from_secs(5);
/// Hints a waiter may be behind by before it is woken whatever they are.
pub const WAKE_QUEUE: usize = 64;
/// How often a process sharing a SQLite store looks for what another one wrote, and how long a hint is kept for
/// it.
pub const STORE_HINTS_EVERY: Duration = Duration::from_millis(250);
pub const STORE_HINTS_KEPT: i64 = MINUTE;
/// Rows copied at once when a store moves.
pub const MOVE_ROWS: i64 = 200;

/// Markers of removed desired items kept per target for an agent that has not acknowledged them; past it the
/// oldest go, and a cursor below them is answered with a listing.
pub const REMOVALS_KEPT: i64 = 10_000;

/// Unwrapped data keys kept in memory.
pub const DATA_KEYS: usize = 256;

pub const RESTORABLE: i64 = 30 * DAY;
pub const ARCHIVE_KEPT: i64 = DAY;
pub const IDEMPOTENCY_KEPT: i64 = DAY;
pub const TOKEN_UNUSED: i64 = 90 * DAY;
/// How precisely a token's last use is kept.
pub const TOKEN_USE_PRECISION: i64 = HOUR;
pub const SIGN_IN_CODE_LIFE: i64 = 15 * MINUTE;
pub const ENROLLMENT_LIFE: i64 = 15 * MINUTE;
/// What the local agent's enrollment token has left at least; a new one is made below it.
pub const LOCAL_ENROLLMENT_LEFT: i64 = 5 * MINUTE;
/// How often the local agent's enrollment token is looked at.
pub const LOCAL_ENROLLMENT_EVERY: Duration = Duration::from_secs(60);
pub const WORKLOAD_TOKEN_LIFE: i64 = HOUR;

/// An access token's life, as `expires_in` says it.
pub const ACCESS_TOKEN_LIFE: i64 = 300 * SECOND;
/// A refresh token ends this long after its last use, and this long after its sign-in.
pub const REFRESH_IDLE: i64 = 14 * DAY;
pub const REFRESH_ABSOLUTE: i64 = 90 * DAY;
/// How precisely a refresh token's last use is kept.
pub const REFRESH_USE_PRECISION: i64 = HOUR;
pub const INVITE_LIFE: i64 = 15 * MINUTE;
/// An authorization in progress, an IdP's round trip and a user code's verification included.
pub const AUTHORIZATION_LIFE: i64 = 15 * MINUTE;
pub const AUTHORIZATION_CODE_LIFE: i64 = MINUTE;
/// Authorizations in progress, of every kind, the store holds at once; past it a new one is `overloaded`.
pub const AUTHORIZATIONS: i64 = 10_000;
pub const DEVICE_CODE_LIFE: i64 = 15 * MINUTE;
/// Seconds a device waits between two polls; one that polls sooner is told `slow_down`.
pub const DEVICE_INTERVAL_SECONDS: i64 = 5;
/// The signing key in use is replaced once it is this old.
pub const SIGNING_KEY_LIFE: i64 = 30 * DAY;
/// A DPoP proof's `iat` may be this far from the host's clock.
pub const DPOP_PROOF_SKEW: i64 = 60 * SECOND;
/// A DPoP nonce holds for its window and the next.
pub const DPOP_NONCE_WINDOW: i64 = 5 * MINUTE;
/// Hashes of passwords made at once; another is `overloaded`.
pub const PASSWORD_HASHES: usize = 2;
pub const PASSWORD_ITERATIONS: u32 = 600_000;
pub const PASSWORD_CHARACTERS_LEAST: usize = 12;
pub const PASSWORD_BYTES: usize = 1024;
/// Failed sign-ins or user codes of one account let through before each waits: one second, doubled each time,
/// up to the most.
pub const FAILURES_FREE: i64 = 3;
pub const FAILURE_WAIT_MOST: i64 = 15 * MINUTE;
/// A form posted to the sign-in page or an OAuth endpoint.
pub const FORM_BYTES: u64 = 16 * 1024;
pub const EMAIL_BYTES: usize = 254;
/// Page origins an operator may list.
pub const ORIGINS: i64 = 32;
/// Page origins a host that embeds the control plane may name (`Config::allowed_origins`).
pub const ALLOWED_ORIGINS: usize = 20;
/// Origins admitted with no list: the control plane's own, its Studio's and the three of Studio desktop.
pub const BUILT_IN_ORIGINS: usize = 5;
// A session item carries every origin admitted, so no combination of them may pass what the wire bounds.
const _: () = assert!(
    ORIGINS as usize + ALLOWED_ORIGINS + BUILT_IN_ORIGINS <= telo_agent_protocol::bounds::SESSION_ORIGINS
);
/// An identity provider's answers.
pub const IDENTITY_PROVIDER_TIMEOUT: Duration = Duration::from_secs(10);
pub const IDENTITY_PROVIDER_ANSWER_BYTES: u64 = 256 * 1024;

/// Certificates an operator may name for the address: an old authority and a new one, and some to spare.
pub const ADDRESS_CERTIFICATES: usize = 8;

/// The labels `labels reserve` writes in one transaction, validated before it opens.
pub const RESERVED_LABELS_PER_WRITE: usize = 1000;

/// An agent reports every 30 seconds; one not heard from for longer is disconnected.
pub const AGENT_CONNECTED: i64 = 90 * SECOND;
/// A deleted target whose agent never said it removed everything is removed this long after its deletion.
pub const DELETED_TARGET_KEPT: i64 = 180 * DAY;
/// How long `uninstall` waits for the other machines to say they removed everything, at most.
pub const TEARDOWN_WAIT: i64 = 10 * MINUTE;
/// A machine that has not answered and has been silent this long is not waited for.
pub const TEARDOWN_SILENCE: i64 = 60 * SECOND;
/// Environments one drain moves at once.
pub const DRAIN_MOVES: i64 = 4;
/// A volume's copy rounds are short enough to cut over once one takes at most this.
pub const VOLUME_COPY_CONVERGED_SECONDS: i64 = 10;
/// The rounds after which a copy cuts over however long the last took.
pub const VOLUME_COPY_ROUNDS: i64 = 8;
/// How often a move tells how much of a volume arrived.
pub const VOLUME_COPY_PROGRESS_EVERY: i64 = 10 * SECOND;
/// The base domains of one target.
pub const BASE_DOMAINS: usize = 16;

pub const ISSUER_CLOCK_SKEW: i64 = 60 * SECOND;
pub const ISSUER_KEYS_AGE: i64 = 10 * MINUTE;
pub const ISSUER_UNKNOWN_KEY_REFETCH: i64 = 30 * SECOND;
pub const ISSUER_FAILED_RETRY: i64 = 5 * SECOND;
pub const ISSUER_TIMEOUT: Duration = Duration::from_secs(5);
pub const ISSUER_ANSWER_BYTES: u64 = 1024 * 1024;
pub const ISSUERS: usize = 64;
pub const ISSUER_KEYS: usize = 64;

pub const MAINTENANCE_LEASE: i64 = 5 * MINUTE;
pub const MAINTENANCE_EVERY: Duration = Duration::from_secs(10 * 60);
pub const MAINTENANCE_BATCH: i64 = 100;
/// What an upload that was cut off leaves behind, by age.
pub const CUT_OFF: Duration = Duration::from_secs(24 * 60 * 60);

pub const S3_ATTEMPTS: u32 = 4;
pub const S3_IDLE: Duration = Duration::from_secs(120);
pub const S3_ANSWER_BYTES: u64 = 64 * 1024;

/// How often deployments are looked at whatever is hinted, and after a round that failed.
pub const ENGINE_EVERY: Duration = Duration::from_secs(5);
pub const ENGINE_FAILED_PAUSE: Duration = Duration::from_secs(2);
/// Deployments worked on at once by a replica.
pub const ENGINE_TASKS: usize = 4;
/// How long a replica's claim of a deployment's network work holds, and how often it is kept.
pub const RESOLVE_LEASE: i64 = MINUTE;
pub const RESOLVE_RENEW: Duration = Duration::from_secs(20);
/// What a deployment waits, in seconds: for its target's agent and for one that prepares to come back; for
/// an agent that is gone; and for one that reports no end, putting in place or rolling out.
pub const TARGET_WAIT_SECONDS: i64 = 60;
pub const PREPARER_WAIT_SECONDS: i64 = 90;
pub const TARGET_GONE_SECONDS: i64 = 300;
pub const APPLYING_SECONDS: i64 = 60 * 60;
pub const ROLLOUT_SPARE_SECONDS: i64 = 600;
pub const PREPARATION_SECONDS: i64 = 60 * 60;
/// The deploy contract generation telo releases are asked by.
pub const DEPLOY_CONTRACT: i64 = 1;
/// The generation a source version is built by.
pub const SOURCE_CONTRACT: u64 = 2;

/// How long requests wait while a `single-writer` directory changes hands.
pub const HOLD_SECONDS: u64 = 30;
/// Ports of a machine given to public needs where its target has no domain.
pub const ADDRESS_PORTS: std::ops::RangeInclusive<u16> = 20_000..=29_999;
/// The least an application's port may be for its own number to be used, and the first given out.
pub const LOWEST_OWN_PORT: u16 = 1024;
pub const FIRST_PORT: u16 = 8080;
/// A label of a host name.
pub const MAX_HOST_LABEL: usize = 63;
/// The longest name the DNS holds, as text: an `edgeHost` past it is left out.
pub const MAX_HOST: usize = 253;
pub const GIB_MIB: i64 = 1024;

/// The mirrors: fetches at once, what a request waits for one of them, and for a host to answer.
pub const MIRROR_FETCHES: usize = 4;
pub const MIRROR_WAIT: Duration = Duration::from_secs(60);
pub const MIRROR_IDLE: Duration = Duration::from_secs(60);
pub const MIRROR_FETCH: Duration = Duration::from_secs(60);
/// How long a host that could not be reached is not asked again while something is held of it, and how many
/// such hosts are remembered.
pub const MIRROR_UNREACHABLE: Duration = Duration::from_secs(30);
pub const MIRROR_UNREACHABLE_HOSTS: usize = 256;
/// What the mirrors hold where nothing says otherwise.
pub const MIRROR_BYTES: u64 = 20 * 1024 * 1024 * 1024;
pub const MIRROR_BLOB_BYTES: u64 = 4 * 1024 * 1024 * 1024;
pub const MIRROR_ENTRY_NAME_BYTES: usize = 2048;
pub const MIRROR_USE_PRECISION: i64 = HOUR;
/// How long a part of a telo release is kept unused.
pub const MIRROR_RELEASE_UNUSED: i64 = 180 * DAY;
pub const MANIFEST_BYTES: usize = 4 * 1024 * 1024;
pub const TAGS_BYTES: usize = 4 * 1024 * 1024;
pub const ENVELOPE_BYTES: usize = 1024 * 1024;
/// A file of the control plane's own release the install lays down: a script, or the Compose file.
pub const RELEASE_FILE_BYTES: usize = 1024 * 1024;
/// The agent's image a machine installs from the control plane, as `docker load` reads it.
pub const AGENT_IMAGE_LAYERS: usize = 64;
pub const AGENT_IMAGE_CONFIG_BYTES: usize = 1024 * 1024;
pub const AGENT_IMAGE_BYTES: u64 = 1024 * 1024 * 1024;
/// An unreleased runtime image (`unreleased-runtime`): the platforms read of its index, and a configuration read
/// for its labels.
pub const RUNTIME_IMAGE_PLATFORMS: usize = 16;
pub const RUNTIME_IMAGE_CONFIG_BYTES: usize = 1024 * 1024;
/// How often the control plane asks for its own release while it holds none.
pub const OWN_RELEASE_EVERY: Duration = Duration::from_secs(5 * 60);
/// An `index.json` or a manifest of a bundle.
pub const BUNDLE_DOCUMENT_BYTES: usize = 4 * 1024 * 1024;
/// Blobs of a bundle brought into the mirror, many times what a release's images and files are made of, and
/// the piece it is read in.
pub const BUNDLE_BLOBS: usize = 20_000;
pub const BUNDLE_CHUNK_BYTES: usize = 64 * 1024;
pub const MODULE_MANIFEST_LAYER_BYTES: usize = 4 * 1024 * 1024;
pub const MODULE_MANIFEST_UNPACKED_BYTES: usize = 32 * 1024 * 1024;
pub const SOURCE_BYTES: u64 = 2 * 1024 * 1024 * 1024;
pub const SOURCE_FETCH: Duration = Duration::from_secs(15 * 60);
pub const SOURCE_REDIRECTS: usize = 5;

/// What agents' reports hold in flight, apart from everybody else's bodies.
pub const AGENT_BODIES_BYTES: usize = 16 * 1024 * 1024;
/// How precisely an agent's presence is kept while it only polls.
pub const AGENT_SEEN_PRECISION: i64 = 10 * SECOND;
/// `closure.json` of an upload.
pub const CLOSURE_DOCUMENT_BYTES: usize = 4 * 1024 * 1024;

/// Deployments and readers of logs followed at once by a replica.
pub const FOLLOWERS: usize = 256;
pub const LOG_FOLLOWERS: usize = 64;
/// Output kept for a reader that does not keep up, and the piece it is kept in.
pub const LOG_KEPT_BYTES: i64 = 1024 * 1024;
pub const LOG_PIECE_BYTES: usize = 64 * 1024;
/// How long a tail outlives the reader that keeps it.
pub const LOG_TAIL_LIFE: i64 = 2 * MINUTE;
/// The wait for output whatever is hinted, and for an agent's first word of it.
pub const LOG_EVERY: Duration = Duration::from_secs(2);
pub const LOG_FIRST_WAIT: i64 = 60 * SECOND;
pub const LOG_CURSOR_INSTANCES: usize = 64;
pub const EVENTS_AT_ONCE: i64 = 100;

/// A domain's checks: at first, while it is new, and afterwards; and how long an unverified one is kept.
pub const DOMAIN_CHECK_SOON: i64 = 30 * SECOND;
pub const DOMAIN_CHECK_NEW: i64 = HOUR;
pub const DOMAIN_CHECK_LATER: i64 = 10 * MINUTE;
pub const DOMAINS_EVERY: Duration = Duration::from_secs(15);
pub const DOMAIN_LIFE: i64 = 7 * DAY;
pub const DOMAIN_LEASE: i64 = MINUTE;
pub const DOMAIN_CHECKS: i64 = 20;
/// How often a forwarded name is asked where it leads, how long it leads elsewhere beyond the longest time to
/// live it was answered with before its forward lets go of it, and how many are asked in one round.
pub const FORWARD_CHECK_EVERY: i64 = 30 * SECOND;
pub const FORWARD_SETTLE: i64 = 30 * SECOND;
pub const FORWARD_CHECKS: i64 = 100;
pub const FORWARD_LEASE: i64 = MINUTE;
/// An edge's intermediate: how long one lives, within how long of its end another is signed, how far before now it
/// begins, and the lease of whoever looks.
pub const EDGE_INTERMEDIATE_LIFE: i64 = 7 * DAY;
pub const EDGE_INTERMEDIATE_RENEWED_WITHIN: i64 = 5 * DAY;
pub const EDGE_INTERMEDIATE_BACKDATED: i64 = HOUR;
pub const EDGE_INTERMEDIATE_LEASE: i64 = MINUTE;
pub const DNS_TIMEOUT: Duration = Duration::from_secs(5);
pub const DNS_SERVERS: usize = 3;
pub const DNS_ANSWER_BYTES: usize = 64 * 1024;

/// Versions kept of an environment beyond what is never collected, and what all of those may hold.
pub const KEPT_VERSIONS: usize = 20;
pub const KEPT_VERSIONS_BYTES: i64 = 20 * 1024 * 1024 * 1024;

pub const BACKUP_EVERY: i64 = DAY;
pub const BACKUPS_KEPT: i64 = 7;
pub const BACKUP_LEASE: i64 = HOUR;
/// Rows fetched at once while PostgreSQL is backed up.
pub const BACKUP_ROWS: i64 = 200;

/// Editor sessions. The session agent's file; the events a session's stream replays; a run's environment as JSON,
/// which eight apps' runs and the agent's must leave inside one desired item.
pub const SESSION_AGENT_FILE_BYTES: usize = 64 * 1024;
pub const SESSION_EVENTS_KEPT: i64 = 1000;
pub const RUN_ENV_BYTES: usize = 256 * 1024;
/// A runner protocol body: a session's app set, a run.
pub const RUNNER_BODY_BYTES: u64 = 512 * 1024;
/// How often a session's event stream says it is still read, which keeps the session from idling.
pub const SESSION_TOUCH_EVERY: i64 = 60 * SECOND;
/// A deleted session's record is kept until its agent removed it, or this long.
pub const STOPPED_SESSION_KEPT: i64 = 24 * 60 * 60 * SECOND;
/// What a resume refused for a full target asks to wait.
pub const SESSION_RETRY_SECONDS: u64 = 60;
/// Sessions tended per round.
pub const SESSIONS_TENDED: i64 = 500;
/// A session agent's telo that could not be had is asked for again after this, doubling to the most.
pub const AGENT_RUNTIME_FIRST: i64 = 15 * SECOND;
pub const AGENT_RUNTIME_MOST: i64 = 300 * SECOND;
/// The longest sentence of why a session's agent is unavailable: the runner protocol's.
pub const AGENT_REASON_BYTES: usize = 1024;

/// Shares (`telo run --share`). One account keeps at most so many (`too_many_shares`); one not connected is deleted
/// this long after its last activity; a relay holds at most so many tunnels, and each tunnel so many visitor
/// streams at once; a share's connection and a relay's own lease last so long and are renewed so often; a share has
/// at most so many hosts, its tunnel's among them.
pub const SHARES_PER_OWNER: u64 = 10;
pub const SHARE_RETENTION_SECONDS: i64 = 604_800;
pub const TUNNELS_PER_RELAY: i64 = 200;
pub const VISITOR_STREAMS_PER_TUNNEL: u64 = 100;
pub const SHARE_LEASE: i64 = 15 * SECOND;
pub const SHARE_LEASE_RENEWED_EVERY: Duration = Duration::from_secs(5);
pub const SHARE_HOSTS: usize = telo_agent_protocol::bounds::SHARE_HOSTS;
/// A relay whose lease lapsed this long ago, with no share assigned to it, is forgotten.
pub const SHARE_RELAY_KEPT: i64 = HOUR;
/// Shares looked at per round of the shares' tend.
pub const SHARES_TENDED: i64 = 500;

/// The share relay's tunnels (`telo-share-2`, `packages/share-tunnel/specs/tunnel-protocol.md`): the largest text
/// and binary message, judged from the frame header before the payload is read; no `hello` this long after the
/// upgrade closes `4408`, nor anything received this long; the relay pings this often; a superseded tunnel is
/// closed `4409` this long after its GOAWAY at the latest, and a closing one dropped this long after its close.
pub const TUNNEL_TEXT_MESSAGE_BYTES: usize = 64 * 1024;
pub const TUNNEL_BINARY_MESSAGE_BYTES: usize = 1024 * 1024;
pub const TUNNEL_HELLO_WITHIN: Duration = Duration::from_secs(10);
pub const TUNNEL_SILENCE: Duration = Duration::from_secs(45);
pub const TUNNEL_PING_EVERY: Duration = Duration::from_secs(20);
pub const TUNNEL_GOAWAY_GRACE: Duration = Duration::from_secs(10);
pub const TUNNEL_CLOSE_GRACE: Duration = Duration::from_secs(2);
/// A visitor request whose answer has not begun this long after it was sent is answered `504`.
pub const VISITOR_ANSWER_WITHIN: Duration = Duration::from_secs(60);
/// How long a relay waits for `serve` to bring the store to its schema before it gives up.
pub const RELAY_SCHEMA_WAIT: Duration = Duration::from_secs(300);
/// How often a waiting relay looks at the store's schema again.
pub const RELAY_SCHEMA_LOOK: Duration = Duration::from_secs(1);
