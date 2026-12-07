//! **The session router on a machine** (`telo-router`, `apps/router/README.md`): the agent carries its static
//! executable, a driver runs it (`RouterHost`) outliving the agent, and this is its one client — the
//! `SessionRouter` the substrate hands its table to. Level-triggered like the edge: the router of the agent's own
//! build (by the SHA-256 of the bytes it carries) is made to run, by a handover of the listener where another
//! build runs, and a kill anywhere is the same step again. The edge's one wildcard route leads to the listener
//! `<state>/router/edge.sock`, which never changes. A router something else runs (a pod of a cluster's Deployment)
//! is only connected to, over TCP (`SessionRouting::remote`). No Node twin.

pub mod control;

use std::borrow::Cow;
use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::rc::{Rc, Weak};
use std::time::Duration;

use aws_lc_rs::digest::{digest, SHA256};
use telo_agent_protocol::SessionRouteState;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::Notify;
use tokio::task::spawn_local;
use tokio::time::{sleep, timeout, Instant};

use self::control::{Said, Table};
use super::caddy::proxy_files::{hex, proxy_user};
use super::instances::{Done, EngineError};
use crate::bounds::{
    ROUTER_ANSWERS_WITHIN, ROUTER_ANSWER_WITHIN, ROUTER_FIRST_PAUSE, ROUTER_LONGEST_PAUSE,
    ROUTER_REPLACED_PAUSE,
};
use crate::driver::Faults;
use crate::files::blocking;
use crate::platform::local;
use crate::machine::edge::RouterListener;
use crate::sessions::routes::{SessionRoute, SessionRouter};

mod embedded {
    include!(concat!(env!("OUT_DIR"), "/router.rs"));
}

/// What the router is called, as a person looks for it.
pub const ROUTER_NAME: &str = "telo-router";
/// Its user: the edge's, which alone connects to the listener.
pub use super::caddy::proxy_files::PROXY_USER as ROUTER_USER;
/// One answer of the router's: `applied` or `refused`, with a message for a person.
const ANSWER_BYTES: u64 = 64 * 1024;

/// The executable the agent carries, and its identity: the SHA-256 of its bytes.
#[derive(Clone)]
pub struct RouterProgram {
    pub bytes: Rc<Cow<'static, [u8]>>,
    pub sha256: String,
}

impl RouterProgram {
    pub fn new(bytes: Cow<'static, [u8]>) -> Self {
        let sha256 = hex(digest(&SHA256, &bytes).as_ref());
        Self { bytes: Rc::new(bytes), sha256 }
    }

    /// The one this executable carries; `None` for a build that carries none.
    pub fn embedded() -> Option<Self> {
        embedded::EMBEDDED.map(|bytes| Self::new(Cow::Borrowed(bytes)))
    }

    /// Bytes under a SHA-256 they are not: a test's second build of one program.
    pub fn named(bytes: Cow<'static, [u8]>, sha256: &str) -> Self {
        Self { bytes: Rc::new(bytes), sha256: sha256.to_owned() }
    }
}

/// Where everything of the router is: `<state>/router`, at the same path for the agent, the router and the edge.
#[derive(Debug, Clone)]
pub struct RouterFiles(pub PathBuf);

impl RouterFiles {
    pub fn new(state: &Path) -> Self {
        Self(state.join("router"))
    }

    /// The listener the edge's wildcard route leads to, handed from build to build.
    pub fn edge_socket(&self) -> PathBuf {
        self.0.join("edge.sock")
    }

    /// A build's own directory, its user's: its control and handover sockets.
    pub fn build(&self, sha256: &str) -> PathBuf {
        self.0.join(sha256)
    }

    pub fn control_socket(&self, sha256: &str) -> PathBuf {
        self.build(sha256).join("control.sock")
    }

    pub fn handover_socket(&self, sha256: &str) -> PathBuf {
        self.build(sha256).join("handover.sock")
    }

    /// Where a host that runs the router from a file keeps each build: `programs/<sha256>/telo-router`.
    pub fn program(&self, sha256: &str) -> PathBuf {
        self.0.join("programs").join(sha256).join(ROUTER_NAME)
    }

    /// An empty root a host that confines the router to one of its own roots it in.
    pub fn root(&self) -> PathBuf {
        self.0.join("root")
    }

    /// Makes `<state>/router` — the agent's, where the router's user (in the agent's group) makes the listener and
    /// removes nothing of anybody else's (sticky) — and the build's directory, the router's user's alone.
    pub fn prepare(&self, sha256: Option<&str>) -> std::io::Result<()> {
        let made = |path: &Path, mode: u32, (user, group): (u32, u32)| -> std::io::Result<()> {
            match std::fs::create_dir(path) {
                Err(error) if error.kind() != std::io::ErrorKind::AlreadyExists => return Err(error),
                _ => {}
            }
            crate::platform::chown(path, user, group)?;
            crate::platform::set_mode(path, mode)
        };
        let agent = (crate::platform::effective_user(), crate::platform::effective_group());
        made(&self.0, 0o1770, agent)?;
        if let Some(sha256) = sha256 {
            made(&self.build(sha256), 0o700, proxy_user())?;
        }
        Ok(())
    }
}

/// How a router is run: what it is started with, as its user, given `<state>/router` at the same path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RouterSpec {
    pub sha256: String,
    /// The arguments after the program's name.
    pub arguments: Vec<String>,
    pub user: u32,
    pub group: u32,
    pub directory: PathBuf,
    /// How long it has to end once asked: the grace, and room.
    pub stop_seconds: u64,
}

impl RouterSpec {
    /// The router of build `sha256`, taking the listener from the build `take_over` where one runs.
    pub fn new(files: &RouterFiles, sha256: &str, take_over: Option<&str>, grace: Duration) -> Self {
        let path = |path: PathBuf| path.display().to_string();
        let mut arguments = vec![
            "--listen".to_owned(),
            path(files.edge_socket()),
            "--control".to_owned(),
            path(files.control_socket(sha256)),
            "--handover".to_owned(),
            path(files.handover_socket(sha256)),
        ];
        if let Some(from) = take_over {
            arguments.extend(["--take-over".to_owned(), path(files.handover_socket(from))]);
        }
        arguments.extend(["--grace".to_owned(), grace.as_secs().to_string()]);
        let (user, group) = proxy_user();
        Self { sha256: sha256.to_owned(), arguments, user, group, directory: files.0.clone(), stop_seconds: grace.as_secs() + 5 }
    }

    /// The router of build `sha256` listening on a loopback `address` and controlled over its stdin and stdout:
    /// never replaced while it runs.
    pub fn loopback(files: &RouterFiles, sha256: &str, address: SocketAddr, grace: Duration) -> Self {
        let arguments = ["--listen".to_owned(), address.to_string(), "--control".to_owned(), "stdio".to_owned()];
        let mut arguments = arguments.to_vec();
        arguments.extend(["--grace".to_owned(), grace.as_secs().to_string()]);
        let (user, group) = (crate::platform::effective_user(), crate::platform::effective_group());
        Self { sha256: sha256.to_owned(), arguments, user, group, directory: files.0.clone(), stop_seconds: grace.as_secs() + 5 }
    }
}

/// The control stream of a router controlled over its stdin and stdout.
pub struct ControlStream {
    pub reader: Box<dyn AsyncRead + Unpin>,
    pub writer: Box<dyn AsyncWrite + Unpin>,
}

/// Where a router is controlled over TCP, and the token its client sends first.
#[derive(Clone, PartialEq, Eq)]
pub struct TcpControl {
    pub address: SocketAddr,
    pub token: String,
}

impl std::fmt::Debug for TcpControl {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TcpControl").field("address", &self.address).field("token", &"..").finish()
    }
}

/// A control connection to a router listening on TCP: the token is the first line sent, as the router's
/// `--control <ip:port>` asks, and the protocol (`hello` first) follows. The router closes a connection whose
/// token is wrong without a word, which shows as the stream ending before its `hello`.
pub async fn connect_tcp(address: SocketAddr, token: &str) -> std::io::Result<ControlStream> {
    if token.is_empty() || token.contains(['\n', '\r']) {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "a control token is not empty and holds no line break"));
    }
    let mut stream = tokio::net::TcpStream::connect(address).await?;
    stream.set_nodelay(true)?;
    stream.write_all(format!("{token}\n").as_bytes()).await?;
    let (reader, writer) = stream.into_split();
    Ok(ControlStream { reader: Box::new(reader), writer: Box::new(writer) })
}

/// A router as it is there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SeenRouter {
    pub id: String,
    pub sha256: String,
    pub running: bool,
    /// It has the name a person looks for.
    pub named: bool,
}

/// **The port to whatever runs the router** on a machine: a container or a unit that starts again whenever it
/// ends but by exit 0, and with the machine where the host can, outliving the agent. Nothing here names either.
pub trait RouterHost {
    fn seen(&self) -> Done<'_, Vec<SeenRouter>>;

    /// Makes and starts the router of `program`'s build; `named` where nothing else has the name.
    fn start<'a>(&'a self, program: &'a RouterProgram, spec: &'a RouterSpec, named: bool) -> Done<'a, ()>;

    /// What it last said, for a person.
    fn said<'a>(&'a self, id: &'a str) -> Done<'a, String>;

    /// Asks it to end, ends it after its grace, and removes it.
    fn retire<'a>(&'a self, id: &'a str) -> Done<'a, ()>;

    /// Removes it at once.
    fn remove<'a>(&'a self, id: &'a str) -> Done<'a, ()>;

    /// Gives it the name, once nothing else has it.
    fn name<'a>(&'a self, id: &'a str) -> Done<'a, ()>;

    /// Removes every router and what was kept to run one.
    fn remove_everything(&self) -> Done<'_, ()>;

    /// Where the router this host runs listens on loopback, controlled over its stdin and stdout (the host
    /// driver); `None` where it listens on `edge.sock` and is controlled over its `control.sock`.
    fn loopback(&self) -> Option<SocketAddr> {
        None
    }

    /// Where the router this host runs is controlled over TCP, with its token; `None` otherwise. Takes
    /// precedence over `control`'s stream and the control socket when a connection is made, and such a router is
    /// run by whatever runs it (a cluster's Deployment): `SessionRouting` only connects to it.
    fn control_address(&self) -> Option<TcpControl> {
        None
    }

    /// The control stream of the running router of build `sha256`, once: one controlled over stdio has one.
    fn control<'a>(&'a self, sha256: &'a str) -> Done<'a, ControlStream> {
        let _ = sha256;
        Box::pin(std::future::ready(Err(EngineError::Refused("this host's routers are controlled over a socket".to_owned()))))
    }
}

/// The control connection to one router.
struct Link {
    lines: BufReader<Box<dyn AsyncRead + Unpin>>,
    writer: Box<dyn AsyncWrite + Unpin>,
}

impl Link {
    async fn next(&mut self) -> Result<Vec<u8>, String> {
        let mut line = Vec::new();
        let read = (&mut self.lines).take(ANSWER_BYTES).read_until(b'\n', &mut line).await;
        match read.map_err(|error| format!("reading the session router failed: {error}"))? {
            0 => Err("the session router closed its control connection".to_owned()),
            _ if line.last() != Some(&b'\n') => Err("the session router wrote a line longer than an answer".to_owned()),
            _ => Ok(line),
        }
    }

    async fn send(&mut self, line: &str) -> Result<(), String> {
        let failed = |error: std::io::Error| format!("writing to the session router failed: {error}");
        self.writer.write_all(line.as_bytes()).await.map_err(failed)?;
        self.writer.write_all(b"\n").await.map_err(failed)?;
        self.writer.flush().await.map_err(failed)
    }
}

/// What the router has applied, as far as this agent knows.
#[derive(Default)]
struct Known {
    /// The table the router answered `applied` for last on the connection there is.
    applied: Table,
    /// Hosts it refused, with why; not sent again while they lead where they did.
    refused: BTreeMap<String, (SocketAddr, String)>,
    /// Hosts left out of the table, which one line would not hold.
    left: BTreeSet<String>,
    /// Why nothing is applied, where that is so.
    problem: Option<String>,
}

/// The session router of a machine: its one client.
pub struct SessionRouting {
    host: Rc<dyn RouterHost>,
    program: RouterProgram,
    files: RouterFiles,
    faults: Faults,
    grace: Duration,
    wanted: RefCell<Vec<SessionRoute>>,
    known: RefCell<Known>,
    woken: Notify,
    changed: RefCell<Option<Rc<Notify>>>,
    revision: Cell<u64>,
    /// Until when the router before is left serving, after a successor never served.
    replace_failed_until: Cell<Option<Instant>>,
    retiring: Cell<bool>,
    task: RefCell<Option<tokio::task::JoinHandle<()>>>,
    me: Weak<SessionRouting>,
}

impl SessionRouting {
    /// `grace` is how long a router that stops has for its connections: the edge's.
    pub fn new(host: Rc<dyn RouterHost>, program: RouterProgram, state: &Path, faults: Faults, grace: Duration) -> Rc<Self> {
        Rc::new_cyclic(|me| Self {
            host,
            program,
            files: RouterFiles::new(state),
            faults,
            grace,
            wanted: RefCell::default(),
            known: RefCell::new(Known { problem: Some("The session router is not started yet.".to_owned()), ..Known::default() }),
            woken: Notify::new(),
            changed: RefCell::default(),
            revision: Cell::new(0),
            replace_failed_until: Cell::new(None),
            retiring: Cell::new(false),
            task: RefCell::default(),
            me: Weak::clone(me),
        })
    }

    /// The client of a router something else runs, controlled over TCP (`RouterHost::control_address`): it keeps
    /// no file here and is never stopped by this client, so it has neither files nor a grace.
    pub fn remote(host: Rc<dyn RouterHost>, program: RouterProgram, faults: Faults) -> Rc<Self> {
        Self::new(host, program, Path::new(""), faults, Duration::ZERO)
    }

    pub fn files(&self) -> &RouterFiles {
        &self.files
    }

    /// Where the edge's wildcard route leads: the router's socket, or its loopback address.
    pub fn listener(&self) -> RouterListener {
        match self.host.loopback() {
            Some(address) => RouterListener::Loopback(address),
            None => RouterListener::Socket(self.files.edge_socket()),
        }
    }

    /// Begins the work: `changed` is told whenever how a host stands changes.
    pub fn start(&self, changed: Rc<Notify>) {
        *self.changed.borrow_mut() = Some(changed);
        if let Some(me) = self.me.upgrade() {
            *self.task.borrow_mut() = Some(spawn_local(me.run()));
        }
    }

    /// Ends the work as a kill of the agent would; the router goes on.
    pub fn stop(&self) {
        if let Some(task) = self.task.borrow_mut().take() {
            task.abort();
        }
    }

    pub fn reconcile(&self) {
        self.woken.notify_one();
    }

    fn told(&self) {
        if let Some(changed) = self.changed.borrow().as_ref() {
            changed.notify_one();
        }
    }

    fn lost(&self, why: String) {
        tracing::warn!(why, "the session router is not as it is wanted yet");
        let mut known = self.known.borrow_mut();
        // A router that ended may have begun again with no table: nothing is known to be applied.
        known.applied.clear();
        known.problem = Some(why);
        drop(known);
        self.told();
    }

    async fn run(self: Rc<Self>) {
        let mut pause = ROUTER_FIRST_PAUSE;
        loop {
            match self.connect().await {
                Ok(link) => {
                    pause = ROUTER_FIRST_PAUSE;
                    let why = self.serve(link).await;
                    self.lost(why);
                }
                Err(why) => self.lost(why),
            }
            sleep(pause).await;
            pause = (pause * 2).min(ROUTER_LONGEST_PAUSE);
        }
    }

    /// The router of this agent's build, running and connected to; the one before where a successor never served.
    async fn connect(&self) -> Result<Link, String> {
        let engine = |error: EngineError| error.why().to_owned();
        let sha256 = self.program.sha256.clone();
        if self.host.control_address().is_some() {
            // Run by whatever runs it: connected to, never started, retired or removed.
            return self.hello(&sha256, ROUTER_ANSWERS_WITHIN).await;
        }
        let seen = self.host.seen().await.map_err(engine)?;
        let ours = seen.iter().find(|router| router.sha256 == sha256).cloned();
        let others: Vec<SeenRouter> = seen.iter().filter(|router| router.sha256 != sha256).cloned().collect();
        let before = others.iter().find(|router| router.running).cloned();
        if let Some(address) = self.host.loopback() {
            // Never replaced while it runs: one of another build, or one that ended, is removed first.
            for other in seen.iter().filter(|router| router.sha256 != sha256 || !router.running) {
                self.host.remove(&other.id).await.map_err(engine)?;
            }
            if !ours.as_ref().is_some_and(|ours| ours.running) {
                let spec = RouterSpec::loopback(&self.files, &sha256, address, self.grace);
                self.faults.reached("router.starting").await;
                self.host.start(&self.program, &spec, true).await.map_err(engine)?;
                self.faults.reached("router.started").await;
            }
            return match self.hello(&sha256, ROUTER_ANSWERS_WITHIN).await {
                Ok(link) => Ok(link),
                Err(why) => {
                    let seen = self.host.seen().await.map_err(engine)?;
                    let mut said = String::new();
                    if let Some(ours) = seen.into_iter().find(|router| router.sha256 == sha256) {
                        said = self.host.said(&ours.id).await.unwrap_or_default();
                        self.host.remove(&ours.id).await.map_err(engine)?;
                    }
                    Err(format!("The session router does not answer ({why}): {said}"))
                }
            };
        }
        if ours.is_none() {
            if let (Some(before), Some(until)) = (&before, self.replace_failed_until.get()) {
                if Instant::now() < until {
                    return self.hello(&before.sha256, ROUTER_ANSWERS_WITHIN).await;
                }
            }
            let files = self.files.clone();
            let build = sha256.clone();
            blocking(move || files.prepare(Some(&build))).await.map_err(|error| format!("the session router's files cannot be written: {error}"))?;
            let spec = RouterSpec::new(&self.files, &sha256, before.as_ref().map(|before| before.sha256.as_str()), self.grace);
            self.faults.reached("router.starting").await;
            self.host.start(&self.program, &spec, seen.iter().all(|router| !router.named)).await.map_err(engine)?;
            self.faults.reached("router.started").await;
        }
        match self.hello(&sha256, ROUTER_ANSWERS_WITHIN).await {
            Ok(link) => {
                self.retire(others);
                Ok(link)
            }
            Err(why) => {
                let seen = self.host.seen().await.map_err(engine)?;
                let Some(ours) = seen.into_iter().find(|router| router.sha256 == sha256) else { return Err(why) };
                let said = self.host.said(&ours.id).await.unwrap_or_default();
                // One that never served is made anew; where another build serves, that one is left serving a while.
                if before.is_some() {
                    self.replace_failed_until.set(Some(Instant::now() + ROUTER_REPLACED_PAUSE));
                }
                self.host.remove(&ours.id).await.map_err(engine)?;
                Err(format!("The session router of this agent's build does not answer ({why}): {said}"))
            }
        }
    }

    /// Those of other builds go once this one serves, each after its grace; then this one takes the name.
    fn retire(&self, others: Vec<SeenRouter>) {
        if self.retiring.replace(true) {
            return;
        }
        let Some(me) = self.me.upgrade() else { return };
        spawn_local(async move {
            let done: Result<(), EngineError> = async {
                for other in &others {
                    me.faults.reached("router.retiring").await;
                    me.host.retire(&other.id).await?;
                }
                let seen = me.host.seen().await?;
                if let Some(ours) = seen.iter().find(|router| router.sha256 == me.program.sha256 && !router.named) {
                    if seen.iter().all(|router| !router.named) {
                        me.host.name(&ours.id).await?;
                    }
                }
                Ok(())
            }
            .await;
            if let Err(error) = done {
                tracing::warn!(why = error.why(), "a session router of another build is there still");
            }
            me.retiring.set(false);
        });
    }

    /// Connects to a build's control socket and reads its hello, trying again until `within`.
    async fn hello(&self, sha256: &str, within: Duration) -> Result<Link, String> {
        let path = self.files.control_socket(sha256);
        let until = Instant::now() + within;
        let mut pause = ROUTER_FIRST_PAUSE;
        loop {
            let tried = async {
                let mut link = match (self.host.control_address(), self.host.loopback()) {
                    (Some(TcpControl { address, token }), _) => {
                        let stream = connect_tcp(address, &token).await.map_err(|error| format!("{address}: {error}"))?;
                        Link { lines: BufReader::new(stream.reader), writer: stream.writer }
                    }
                    (None, Some(_)) => {
                        let stream = self.host.control(sha256).await.map_err(|error| error.why().to_owned())?;
                        Link { lines: BufReader::new(stream.reader), writer: stream.writer }
                    }
                    (None, None) => {
                        let stream = local::connect(&path).await.map_err(|error| format!("{}: {error}", path.display()))?;
                        let (reader, writer) = tokio::io::split(stream);
                        Link { lines: BufReader::new(Box::new(reader)), writer: Box::new(writer) }
                    }
                };
                let line = timeout(ROUTER_ANSWER_WITHIN, link.next()).await.map_err(|_| "the session router said no hello".to_owned())??;
                match control::read(&line)? {
                    Said::Hello { generation: control::GENERATION } => Ok(link),
                    Said::Hello { generation } => Err(format!("the session router speaks generation {generation}, this agent {}", control::GENERATION)),
                    other => Err(format!("the session router began with {other:?}")),
                }
            };
            match tried.await {
                Ok(link) => return Ok(link),
                Err(why) if Instant::now() >= until => return Err(why),
                Err(_) => {}
            }
            sleep(pause).await;
            pause = (pause * 2).min(ROUTER_LONGEST_PAUSE);
        }
    }

    /// What is to be in force: the wanted hosts but those refused, by whole sessions as one line holds them.
    fn wanted_table(&self) -> Table {
        let wanted = self.wanted.borrow();
        let mut known = self.known.borrow_mut();
        let present: BTreeMap<&str, SocketAddr> = wanted.iter().map(|route| (route.host.as_str(), route.upstream)).collect();
        known.refused.retain(|host, (upstream, _)| present.get(host.as_str()) == Some(upstream));
        let mut sessions: BTreeMap<&str, Vec<(String, SocketAddr)>> = BTreeMap::new();
        for route in wanted.iter().filter(|route| !known.refused.contains_key(&route.host)) {
            sessions.entry(&route.session_id).or_default().push((route.host.clone(), route.upstream));
        }
        let (table, left) = control::within_bound(sessions.values().map(Vec::as_slice));
        known.left = left.into_iter().collect();
        table
    }

    /// Keeps the router's table the wanted one: whole on connecting, then each change, one message at a time.
    async fn serve(&self, mut link: Link) -> String {
        let mut sent: Option<Table> = None;
        loop {
            let wanted = self.wanted_table();
            let revision = self.revision.get() + 1;
            let line = match &sent {
                None => control::table(revision, &wanted),
                Some(from) => match control::change(revision, from, &wanted) {
                    Some(line) if control::fits(&line) => line,
                    Some(_) => control::table(revision, &wanted),
                    None => {
                        tokio::select! {
                            () = self.woken.notified() => continue,
                            read = link.next() => return match read {
                                Ok(line) => format!("the session router said what was not asked: {}", String::from_utf8_lossy(&line)),
                                Err(why) => why,
                            },
                        }
                    }
                },
            };
            self.revision.set(revision);
            if let Err(why) = link.send(&line).await {
                return why;
            }
            self.faults.reached("router.sent").await;
            let answer = match timeout(ROUTER_ANSWER_WITHIN, link.next()).await {
                Ok(Ok(answer)) => answer,
                Ok(Err(why)) => return why,
                Err(_) => return "the session router did not answer".to_owned(),
            };
            match control::read(&answer) {
                Ok(Said::Applied { revision: applied }) if applied == revision => {
                    let mut known = self.known.borrow_mut();
                    known.applied = wanted.clone();
                    known.problem = None;
                    drop(known);
                    sent = Some(wanted);
                    self.told();
                }
                Ok(Said::Refused { revision: Some(refused), message, pointer, .. }) if refused == revision => {
                    let Some(host) = control::refused_host(&line, &pointer) else {
                        return format!("the session router refused this agent's table: {message}");
                    };
                    tracing::error!(host, why = message, "the session router refused a session host");
                    if let Some(upstream) = wanted.get(&host) {
                        self.known.borrow_mut().refused.insert(host, (*upstream, message));
                    }
                    self.told();
                }
                Ok(other) => return format!("the session router answered revision {revision} with {other:?}"),
                Err(why) => return why,
            }
        }
    }

    /// Whether a router answered the table: what a test waits for.
    pub fn connected(&self) -> bool {
        self.known.borrow().problem.is_none()
    }
}

impl SessionRouter for SessionRouting {
    fn apply(&self, table: &[SessionRoute]) {
        *self.wanted.borrow_mut() = table.to_vec();
        self.woken.notify_one();
    }

    fn status(&self, host: &str) -> (SessionRouteState, Option<String>) {
        let known = self.known.borrow();
        if let Some((_, why)) = known.refused.get(host) {
            return (SessionRouteState::Unprogrammed, Some(format!("The session router refused it: {why}")));
        }
        if known.left.contains(host) {
            return (
                SessionRouteState::Pending,
                Some("The session router's table holds no more hosts; lower this target's sessions.max.".to_owned()),
            );
        }
        let wanted = self.wanted.borrow();
        let upstream = wanted.iter().find(|route| route.host == host).map(|route| route.upstream);
        if upstream.is_some() && known.applied.get(host).copied() == upstream {
            return (SessionRouteState::Programmed, None);
        }
        let why = known.problem.clone().unwrap_or_else(|| "The session router has not applied it yet.".to_owned());
        (SessionRouteState::Pending, Some(why))
    }
}
