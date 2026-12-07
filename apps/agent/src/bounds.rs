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
/// How often a control-plane pod carries its local agent's enrollment token into the Secret that agent reads.
pub const ENROLLMENT_SECRET_EVERY: Duration = Duration::from_secs(5);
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
/// What a quit under a deadline leaves for ending what is still alive when its graces run out.
pub const QUIT_KILL_RESERVE: Duration = Duration::from_secs(1);
/// How long of that is spent waiting to see the ends written: a child's end is written once its output closed,
/// which what it started may hold open a little longer, and the owner's containment ends those with the program.
pub const QUIT_END_WAIT: Duration = Duration::from_millis(300);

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
/// Where a machine whose workloads share its loopback gives them ports: below every system's ephemeral range
/// (Linux 32768, macOS and Windows 49152), so no outgoing connection holds one.
pub const LOOPBACK_PORTS: std::ops::RangeInclusive<u16> = 20_000..=31_999;
/// Of one version on loopback, where instances are told apart by their ports alone.
pub const LOOPBACK_SLOTS: u8 = u8::MAX;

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
/// What one instance unit of a systemd machine may run at once (`TasksMax`).
pub const UNIT_TASKS: u64 = 512;
/// The journal an application's instances write to on a systemd machine, all of them together
/// (`SystemMaxUse`).
pub const JOURNAL_NAMESPACE_MIB: u64 = 100;
/// What the journald of one such journal takes beside the instances: the resident size of a journald
/// holding a full journal, measured at 41 MiB, rounded up.
pub const JOURNAL_NAMESPACE_MEMORY_MIB: u64 = 48;
/// A telo release's archive a systemd machine runs instances by.
pub const RUNTIME_ARCHIVE_BYTES: u64 = 1024 * 1024 * 1024;
/// A proxy's or an ACME client's archive a systemd machine runs them by.
pub const UPSTREAM_ARCHIVE_BYTES: u64 = 256 * 1024 * 1024;
/// How often a systemd machine looks for instances that ended.
pub const UNIT_ENDS_EVERY: Duration = Duration::from_millis(500);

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
/// What a cluster's proxy may use of the CPU.
pub const PROXY_CPU_MILLICORES: u64 = 500;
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

/// One answer of a cluster's API server, read whole (a page of a list included), and one request to it.
pub const CLUSTER_ANSWER_BYTES: u64 = 16 * 1024 * 1024;
pub const CLUSTER_IDLE: Duration = Duration::from_secs(60);
/// Objects in one page of a list.
pub const CLUSTER_LIST_PAGE: u64 = 500;
/// A watch the API server ends after this long, and how long one that says nothing is waited for: bookmarks come
/// every minute.
pub const CLUSTER_WATCH_SECONDS: u64 = 300;
pub const CLUSTER_WATCH_IDLE: Duration = Duration::from_secs(330);
/// One event of a watch: an object, a Secret of the ledger at its largest included.
pub const CLUSTER_EVENT_BYTES: usize = 4 * 1024 * 1024;
/// The longest pause a 429 of the API server is waited before it is asked once more.
pub const CLUSTER_RETRY_AFTER_MOST: Duration = Duration::from_secs(10);
/// How long the service account's token, which is rotated, is used before it is read again.
pub const CLUSTER_TOKEN_REREAD: Duration = Duration::from_secs(60);
/// What a ledger document holds inline in its pointer Secret, and what one content Secret holds: under the
/// API server's 1 MiB of a Secret.
pub const SECRET_PART_BYTES: usize = 512 * 1024;
/// How long a routing layer may take to claim a route before it is told refused.
pub const ROUTE_PROGRAMMED_WITHIN: Duration = Duration::from_secs(120);
/// How long the network check's pods have to show whether a policy holds, and one connection of theirs.
pub const NETWORK_CHECK_WITHIN: Duration = Duration::from_secs(180);
pub const NETWORK_PROBE_CONNECT: Duration = Duration::from_secs(5);
pub const NETWORK_CHECK_PAUSE: Duration = Duration::from_secs(2);
/// The Lease that makes one agent the cluster's: how long a holder that renews nothing more is taken to hold it,
/// how long its holder may go without renewing before it stops all work and exits — shorter, so it has stopped
/// before another can take it — and how often it is renewed, or tried for while another holds it.
pub const CLUSTER_LEASE_DURATION: Duration = Duration::from_secs(15);
pub const CLUSTER_LEASE_RENEW_DEADLINE: Duration = Duration::from_secs(10);
pub const CLUSTER_LEASE_RETRY: Duration = Duration::from_secs(2);
/// The closure store: one page of the digests it lists, and how long a part of an upload nobody finished is kept
/// before the store removes it as it starts.
pub const CLOSURE_STORE_LIST_PAGE: usize = 1000;
pub const CLOSURE_STORE_PART_STALE: Duration = Duration::from_secs(24 * 60 * 60);
/// What the store and a preparation's own steps (`stage`, `pack`, `closure`) may take.
pub const CLOSURE_STORE_MEMORY_MIB: u64 = 256;
pub const CLOSURE_STORE_CPU_MILLICORES: u64 = 1000;
pub const CLUSTER_STEP_MEMORY_MIB: u64 = 256;
pub const CLUSTER_STEP_CPU_MILLICORES: u64 = 1000;
/// How often a preparation's pod is looked at, and how long past its own deadline it is waited for.
pub const PREPARATION_POLL: Duration = Duration::from_secs(1);
pub const PREPARATION_GRACE: Duration = Duration::from_secs(60);
/// How long a preparation's first step waits for the agent to know its pod, and between its looks.
pub const PREPARATION_ADMITTED_WITHIN: Duration = Duration::from_secs(120);
pub const PREPARATION_ADMITTED_PAUSE: Duration = Duration::from_millis(250);
/// The head of what a preparation's `pack` uploads: its framing line and what it says of the rest.
pub const PREPARATION_RESULT_HEAD_BYTES: usize = 4 * 1024;
/// How long after a failed network check of a cluster it is run again by itself: nothing is scheduled meanwhile.
pub const NETWORK_CHECK_AGAIN: Duration = Duration::from_secs(5 * 60);
/// How often whoever follows a cluster's output looks for pods that came, went or started again.
pub const POD_OUTPUT_LOOK: Duration = Duration::from_secs(1);
/// Watches one connection to the API server carries, under the 250 streams Go's HTTP/2 server allows by default:
/// past it another connection is opened, so a cluster of a thousand environments holds a few dozen.
pub const CLUSTER_WATCHES_PER_CONNECTION: usize = 200;
/// How soon after the agent applied its RoleBinding in one of its namespaces a refusal there applies it again.
pub const CLUSTER_BINDING_REPAIR_PAUSE: Duration = Duration::from_secs(5);
/// The random bytes of a preparation's token.
pub const PREPARATION_TOKEN_BYTES: usize = 32;
/// How often a cluster agent that waits for its Lease asks its control plane again until it answered.
pub const CLUSTER_READY_ASK_AGAIN: Duration = Duration::from_secs(10);
/// Between a cluster agent's looks at what its readiness is made of.
pub const CLUSTER_READY_LOOK: Duration = Duration::from_secs(2);
/// What a record a cluster's copy Job puts at the agent's relay may be; how long the Job puts again one the agent
/// did not answer — the agent may be starting again meanwhile — and the pause between tries.
pub const COPY_RECORD_BYTES: u64 = 64 * 1024;
pub const COPY_RECORD_WITHIN: Duration = Duration::from_secs(120);
pub const COPY_RECORD_PAUSE: Duration = Duration::from_millis(500);
/// How long a copy Job of an earlier step may take to be gone, its pod with it.
pub const COPY_JOB_GONE_WITHIN: Duration = Duration::from_secs(5 * 60);
/// How often a session container's start in a cluster looks at its pod.
pub const SESSION_CONTAINER_START_LOOK: Duration = Duration::from_millis(250);

/// A session front's control connection: how long it has to say hello once connected to, and the pauses between
/// tries of one that does not answer, growing.
pub const FRONT_CONNECT_WITHIN: Duration = Duration::from_secs(10);
pub const FRONT_FIRST_PAUSE: Duration = Duration::from_millis(250);
pub const FRONT_LONGEST_PAUSE: Duration = Duration::from_secs(30);
/// A session front's events held for the control plane at most: the front keeps as many to replay.
pub const SESSION_EVENTS_HELD: usize = 4096;
/// Where a session's front listens inside the network of its own a machine's driver gives it — the session
/// origin and the agent's control connection — and the ports its apps' kernels' debug streams are put on: above
/// Linux's ephemeral range, so no connection of the session's takes one.
pub const FRONT_PORT: u16 = 61_001;
pub const FRONT_CONTROL_PORT: u16 = 61_002;
pub const INSPECT_PORTS: std::ops::RangeInclusive<u16> = 61_010..=61_099;
/// What a session is given where the machine's `sessions.resources` says nothing.
pub const SESSION_MEMORY_MIB: u64 = 2048;
pub const SESSION_CPU_MILLICORES: u64 = 1000;
/// How long a session's front has to end its runs once asked to stop: its own 10 s grace and 2 s wait, and room.
pub const SESSION_STOP_SECONDS: u64 = 15;
/// Where a slot apart from a session's front (an app's, the session agent's) listens for its front: the first of
/// these none of its runs' ports is.
pub const SLOT_PORTS: std::ops::RangeInclusive<u16> = 61_100..=61_199;
/// What a session's front takes of the session's resources where its runs are in slots apart from it, at most a
/// quarter of them: the rest is shared by the slots alike.
pub const SESSION_FRONT_MEMORY_MIB: u64 = 128;
pub const SESSION_FRONT_CPU_MILLICORES: u64 = 250;
/// The addresses of a session's range (`Subnet::slot`) beside its front's (0): its slots', then its session
/// containers', as many as one session may run (`sessions.containers.max`, held to it by `config-schema.json`).
pub const SESSION_SLOT_ADDRESSES: std::ops::RangeInclusive<u8> = 1..=9;
pub const SESSION_CONTAINER_ADDRESSES: std::ops::RangeInclusive<u8> = 10..=27;
pub const SESSION_CONTAINERS_MAX: u64 = 18;
/// A session's container engine: the connections its socket holds at once (the next waits to be accepted), and
/// the bytes of a request's body (a create's). A request's head is the transport's own bound.
pub const SESSION_ENGINE_CONNECTIONS: usize = 16;
pub const SESSION_ENGINE_BODY_BYTES: u64 = 1024 * 1024;
/// In a cluster: how long a session's front pod has to be given an address once made, and how long a session's
/// pods have to be gone once deleted, before the step that waits for it is tried again.
pub const SESSION_POD_PLACED_WITHIN: Duration = Duration::from_secs(120);
pub const SESSION_PODS_GONE_WITHIN: Duration = Duration::from_secs(SESSION_STOP_SECONDS + 15);

/// The session router (`telo-router`): one line of its control stream at most (its README's bound), how long one
/// started has to answer on its control socket, how long a message waits for its answer, the pauses between
/// tries of one that does not answer, growing to a second, and how long after a successor that never served the
/// router before is left alone. The grace is the edge's, `PROXY_GRACE`.
pub const ROUTER_MESSAGE_BYTES: usize = 16 * 1024 * 1024;
/// How long the edge holds a session request while the router's listener accepts nothing, as while it starts again.
pub const ROUTER_HOLD: Duration = Duration::from_secs(10);
pub const ROUTER_ANSWERS_WITHIN: Duration = Duration::from_secs(15);
pub const ROUTER_ANSWER_WITHIN: Duration = Duration::from_secs(10);
pub const ROUTER_FIRST_PAUSE: Duration = Duration::from_millis(100);
pub const ROUTER_LONGEST_PAUSE: Duration = Duration::from_secs(1);
pub const ROUTER_REPLACED_PAUSE: Duration = Duration::from_secs(10 * 60);
/// How long systemd waits before it starts a router unit that ended again; it never gives up.
pub const ROUTER_RESTART_SECONDS: u64 = 1;
/// What each of a cluster's router pods may use: its table of one line at most, and every session's bytes.
pub const ROUTER_MEMORY_MIB: u64 = 256;
pub const ROUTER_CPU_MILLICORES: u64 = 500;
