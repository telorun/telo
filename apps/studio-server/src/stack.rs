//! The stack in this process: the control plane on a thread of its own, the agent with the host driver on
//! another, each a current-thread runtime, talking over loopback HTTP as an agent and its control plane do. The
//! control plane makes the local target `local` (base domain `localhost`, 8 sessions) and keeps the bundled telo
//! release; the agent enrolls it with the host driver. Quitting stops the agent first — its instances within
//! their grace, its sessions' fronts with their storage kept — then the control plane, the whole quit against one
//! deadline of [`QUIT_WITHIN`] that this program passes to both libraries. No Node twin.

use std::future::Future;
use std::io::Read;
use std::net::{Ipv4Addr, SocketAddr, TcpListener};
use std::path::PathBuf;
use std::cell::Cell;
use std::rc::Rc;
use std::sync::{mpsc, Arc};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use telo_agent::agent::{Agent, Opening, Options, Ran};
use telo_agent::config::Config as AgentConfig;
use telo_agent::drivers::{HostSeams, HOST};
use telo_agent::enrollment::TokenSource;
use telo_agent::platform::containment::{Keeper, Owner, Settings as Containment};
use telo_agent::teardown::{self, Ended as TornDown};
use telo_control_plane::config::Config;
use telo_control_plane::host::Host;
use telo_control_plane::identity::sign_in_codes::create_sign_in_code;
use telo_control_plane::local_target::{create_local_hosting_sessions, enrollment_token_file, keep_enrollment_token};
use telo_control_plane::model::telo_releases::keep_envelope;
use telo_control_plane::start::{open, Replaced};
use telo_sessions::directory::addresses::{Listener as PublicListener, Scheme};
use telorun_http_transport::Listener;
use tokio::sync::{mpsc as channel, oneshot};
use tokio::task::LocalSet;

use crate::announcement::Announcement;
use crate::bundle::{release_version, Bundle};
use crate::refusal::Refusal;
use crate::root::Root;
use crate::VERSION;

/// The local target's name, base domain and sessions.
pub const LOCAL: &str = "local";
pub const BASE_DOMAIN: &str = "localhost";
pub const SESSIONS: i64 = 8;

/// What a quit takes at most, whatever asked for it: every instance and front is stopped within the smaller of
/// its own grace and the time left, and what lives at the end is killed through containment.
pub const QUIT_WITHIN: Duration = Duration::from_secs(10);

/// The stack of each thread: deep enough for every future of either library.
const THREAD_STACK_BYTES: usize = 8 * 1024 * 1024;

/// Where a start runs.
pub struct Settings {
    pub root: Root,
    /// The control plane's, bound on loopback by [`bind`].
    pub listener: TcpListener,
    pub edge_port: u16,
    /// Page origins admitted beside the control plane's own, normalized.
    pub allowed_origins: Vec<String>,
}

/// What the program runs with, and what a test replaces. Each library's replacements are made on its own thread,
/// since the agent's hold what never leaves one.
pub struct Seams {
    pub control_plane: Box<dyn FnOnce() -> Replaced + Send>,
    pub agent: Box<dyn FnOnce() -> telo_agent::driver::Replaced + Send>,
    /// What runs the keeper of the contained children: this executable, which dispatches `keep-children`.
    pub keeper: Keeper,
}

impl Seams {
    /// The program's: the machine's own name servers, and nothing replaced.
    pub fn program() -> Self {
        Self {
            control_plane: Box::new(|| Replaced { resolver: windows_resolver(), ..Replaced::default() }),
            agent: Box::new(telo_agent::driver::Replaced::default),
            keeper: Keeper::ThisExecutable,
        }
    }
}

/// Windows has no `/etc/resolv.conf`: its servers are read from the registry.
#[cfg(windows)]
fn windows_resolver() -> Option<telo_control_plane::dns::Resolver> {
    let servers = crate::name_servers::windows().unwrap_or_else(|why| {
        tracing::warn!(%why, "no DNS server could be read: domains cannot be proved");
        Vec::new()
    });
    Some(telo_control_plane::dns::Resolver::of(servers))
}

#[cfg(not(windows))]
fn windows_resolver() -> Option<telo_control_plane::dns::Resolver> {
    None
}

/// The control plane's listener, on `127.0.0.1:<port>` alone; `port_in_use` where another program holds it.
pub fn bind(port: u16) -> Result<TcpListener, Refusal> {
    TcpListener::bind((Ipv4Addr::LOCALHOST, port)).map_err(|error| match error.kind() {
        std::io::ErrorKind::AddrInUse => Refusal::new(
            "port_in_use",
            format!(
                "127.0.0.1:{port} is held by another program. Quit it, or start with --port <n>; tokens and saved \
                 control planes name this address, so keep the port you choose."
            ),
        ),
        _ => Refusal::other(format!("127.0.0.1:{port} cannot be listened on: {error}")),
    })
}

/// Whether the edge's port is free on loopback, where the edge listens once the agent starts it; `port_in_use`
/// where another program holds it.
pub fn edge_free(port: u16) -> Result<(), Refusal> {
    match TcpListener::bind((Ipv4Addr::LOCALHOST, port)) {
        Ok(_) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => Err(Refusal::new(
            "port_in_use",
            format!(
                "127.0.0.1:{port} is held by another program. Quit it, or start with --edge-port <n>; apps' addresses \
                 name this port, so keep the port you choose."
            ),
        )),
        Err(error) => Err(Refusal::other(format!("127.0.0.1:{port} cannot be listened on: {error}"))),
    }
}

/// The stack while it runs.
pub struct Running {
    /// The control plane's, in this process.
    pub host: Arc<Host>,
    pub announcement: Announcement,
    parts: Vec<Part>,
    ended: channel::UnboundedReceiver<&'static str>,
}

/// A thread of the stack, stopped in the order the parts are listed.
struct Part {
    name: &'static str,
    stop: Option<oneshot::Sender<Instant>>,
    thread: Option<JoinHandle<Result<(), Refusal>>>,
}

impl Part {
    /// Asks it to stop by `deadline` and waits until it did.
    fn stop(&mut self, deadline: Instant) -> Result<(), Refusal> {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(deadline);
        }
        match self.thread.take().map(JoinHandle::join) {
            None | Some(Ok(Ok(()))) => Ok(()),
            Some(Ok(Err(refusal))) => Err(refusal),
            Some(Err(_)) => Err(Refusal::other(format!("the {} panicked; its log says where", self.name))),
        }
    }
}

/// Says that a part ended, however it ended.
struct Ending(channel::UnboundedSender<&'static str>, &'static str);

impl Drop for Ending {
    fn drop(&mut self) {
        let _ = self.0.send(self.1);
    }
}

impl Running {
    /// Resolves once a part ended by itself, naming it: neither ends but on a failure.
    pub async fn ended(&mut self) -> &'static str {
        self.ended.recv().await.unwrap_or("stack")
    }

    /// Until `asked` resolves (`None`), or a part ended by itself (`Some`, naming it).
    pub async fn until(&mut self, asked: impl Future<Output = ()>) -> Option<&'static str> {
        tokio::select! {
            () = asked => None,
            part = self.ended() => Some(part),
        }
    }

    /// Stops the agent, then the control plane, and waits until both did: all by `deadline`.
    pub fn quit(mut self, deadline: Instant) -> Result<(), Refusal> {
        self.stop(deadline)
    }

    fn stop(&mut self, deadline: Instant) -> Result<(), Refusal> {
        let mut first = Ok(());
        for part in &mut self.parts {
            if let Err(refusal) = part.stop(deadline) {
                tracing::error!(part = part.name, why = %refusal, "a part of the stack failed");
                if first.is_ok() {
                    first = Err(refusal);
                }
            }
        }
        first
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        // What failed is logged as it is found.
        let _ = self.stop(Instant::now() + QUIT_WITHIN);
    }
}

fn runtime(blocking_threads: usize) -> Result<tokio::runtime::Runtime, Refusal> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .max_blocking_threads(blocking_threads)
        .build()
        .map_err(|error| Refusal::other(format!("the runtime cannot be started: {error}")))
}

fn spawn(
    name: &'static str,
    ended: &channel::UnboundedSender<&'static str>,
    work: impl FnOnce() -> Result<(), Refusal> + Send + 'static,
) -> Result<JoinHandle<Result<(), Refusal>>, Refusal> {
    let ending = Ending(ended.clone(), name);
    std::thread::Builder::new()
        .name(name.to_owned())
        .stack_size(THREAD_STACK_BYTES)
        .spawn(move || {
            let _ending = ending;
            work()
        })
        .map_err(|error| Refusal::other(format!("the {name} cannot be started: {error}")))
}

/// Starts the stack and returns once the control plane serves and the agent of this computer runs, enrolled.
pub fn start(settings: Settings, bundle: Bundle, seams: Seams) -> Result<Running, Refusal> {
    let Settings { root, listener, edge_port, allowed_origins } = settings;
    let bound = listener.local_addr().map_err(|error| Refusal::other(error.to_string()))?;
    if !bound.ip().is_loopback() {
        return Err(Refusal::other(format!("{bound} is not loopback: telo-studio-server listens on loopback alone")));
    }
    let address = format!("http://127.0.0.1:{}", bound.port());
    let mut config = control_plane_config(&root, &address)?;
    config.allowed_origins = allowed_origins;
    let token_file = enrollment_token_file(&config.state_dir);
    let Bundle { telo, release, caddy, router } = bundle;
    let (ended, ended_rx) = channel::unbounded_channel();

    let (ready, readied) = mpsc::channel();
    let (stop, stopped) = oneshot::channel();
    let replaced = seams.control_plane;
    let thread = spawn("control plane", &ended, move || control_plane(config, listener, release, replaced, ready, stopped))?;
    let mut control_plane_part = Part { name: "control plane", stop: Some(stop), thread: Some(thread) };
    let (host, sign_in) = match readied.recv() {
        Ok(Ok(opened)) => opened,
        Ok(Err(refusal)) => {
            control_plane_part.stop(Instant::now() + QUIT_WITHIN)?;
            return Err(refusal);
        }
        Err(_) => return Err(control_plane_part.stop(Instant::now() + QUIT_WITHIN).err().unwrap_or_else(|| Refusal::other("the control plane ended"))),
    };

    let (ready, readied) = mpsc::channel();
    let (stop, stopped) = oneshot::channel();
    let agent = AgentParts {
        state: root.agent(),
        token_file,
        edge_port,
        seams: (telo, caddy, router),
        keeper: seams.keeper,
        replaced: seams.agent,
    };
    let thread = match spawn("agent", &ended, move || run_agent(agent, ready, stopped)) {
        Ok(thread) => thread,
        Err(refusal) => {
            control_plane_part.stop(Instant::now() + QUIT_WITHIN)?;
            return Err(refusal);
        }
    };
    let agent_part = Part { name: "agent", stop: Some(stop), thread: Some(thread) };
    let mut running = Running {
        host,
        announcement: Announcement {
            address,
            edge: edge_listener(edge_port).origin(BASE_DOMAIN),
            sign_in,
            version: VERSION.to_owned(),
        },
        parts: vec![agent_part, control_plane_part],
        ended: ended_rx,
    };
    match readied.recv() {
        Ok(Ok(())) => Ok(running),
        Ok(Err(refusal)) => {
            running.stop(Instant::now() + QUIT_WITHIN)?;
            Err(refusal)
        }
        Err(_) => Err(running.stop(Instant::now() + QUIT_WITHIN).err().unwrap_or_else(|| Refusal::other("the agent ended"))),
    }
}

/// The control plane's configuration: its address and state in the root, and nothing else of the environment but
/// `SSL_CERT_FILE`.
fn control_plane_config(root: &Root, address: &str) -> Result<Config, Refusal> {
    let state = root.control_plane();
    let certificates = std::env::var("SSL_CERT_FILE").ok();
    Config::from_env(|name| match name {
        "TELO_CONTROL_PLANE_PUBLIC_URL" => Some(address.to_owned()),
        "TELO_CONTROL_PLANE_STATE_DIR" => Some(state.display().to_string()),
        "SSL_CERT_FILE" => certificates.clone(),
        _ => None,
    })
    .map_err(|error| Refusal::other(error.0))
}

type Readied<T> = mpsc::Sender<Result<T, Refusal>>;

fn failed(failure: impl std::fmt::Display) -> Refusal {
    Refusal::other(failure.to_string())
}

/// The control plane's thread: opened, given the local target and the bundled release, then served until stopped.
fn control_plane(
    config: Config,
    listener: TcpListener,
    release: String,
    replaced: Box<dyn FnOnce() -> Replaced + Send>,
    ready: Readied<(Arc<Host>, String)>,
    stopped: oneshot::Receiver<Instant>,
) -> Result<(), Refusal> {
    use telo_control_plane::bounds::BLOCKING_THREADS;
    let runtime = runtime(BLOCKING_THREADS)?;
    runtime.block_on(async move {
        let opened = async {
            let control_plane = open(config, replaced()).await?;
            let host = Arc::clone(&control_plane.host);
            // Where the agent's enrollment token is kept: a program serving its socket makes it, which this does not.
            let run = host.state_dir.join("run");
            if !run.is_dir() {
                telo_control_plane::platform::private_directory(&run)
                    .map_err(|error| Refusal::other(format!("{} cannot be made: {error}", run.display())))?;
            }
            let version = release_version(&release)?;
            keep_envelope(&host.store, &version, &release).await.map_err(failed)?;
            create_local_hosting_sessions(&host.store, LOCAL, Some(BASE_DOMAIN), SESSIONS).await.map_err(failed)?;
            // The agent need not wait for the first round of keeping it.
            keep_enrollment_token(&host.store, &host.tokens, &host.state_dir).await.map_err(failed)?;
            let code = create_sign_in_code(&host.store, &host.tokens).await.map_err(failed)?;
            listener.set_nonblocking(true).map_err(failed)?;
            let listener = tokio::net::TcpListener::from_std(listener).map_err(failed)?;
            Ok::<_, Refusal>((control_plane, host, code.code, Listener::Tcp(listener)))
        };
        let (control_plane, host, code, listener) = match opened.await {
            Ok(opened) => opened,
            Err(refusal) => {
                let _ = ready.send(Err(refusal.clone()));
                return Err(refusal);
            }
        };
        let _ = ready.send(Ok((host, code)));
        control_plane.serve_by(vec![listener], async move { stopped.await.unwrap_or_else(|_| Instant::now() + QUIT_WITHIN) }).await.map_err(Refusal::from)
    })
}

/// What the agent's thread is started with.
struct AgentParts {
    state: PathBuf,
    token_file: PathBuf,
    edge_port: u16,
    seams: (telo_agent::drivers::HostRuntime, PathBuf, telo_agent::drivers::HostProgram),
    keeper: Keeper,
    replaced: Box<dyn FnOnce() -> telo_agent::driver::Replaced + Send>,
}

/// The agent's thread: this computer's agent, enrolled as the local target's, run until stopped.
fn run_agent(parts: AgentParts, ready: Readied<()>, stopped: oneshot::Receiver<Instant>) -> Result<(), Refusal> {
    use telo_agent::bounds::{BLOCKING_THREADS, STOP_GRACE};
    let runtime = runtime(BLOCKING_THREADS)?;
    let quit_at = Rc::new(Cell::new(None::<Instant>));
    let recorded = Rc::clone(&quit_at);
    let done = runtime.block_on(LocalSet::new().run_until(async move {
        let opened = open_agent(parts).await;
        let (options, seams) = match opened {
            Ok(opened) => opened,
            Err(refusal) => {
                let _ = ready.send(Err(refusal.clone()));
                return Err(refusal);
            }
        };
        let stopped = async move {
            let deadline = stopped.await.unwrap_or_else(|_| Instant::now() + QUIT_WITHIN);
            recorded.set(Some(deadline));
            Some(deadline)
        };
        let ran = match Agent::open(options.clone(), None).await {
            Ok(Opening::Agent(agent)) => {
                let _ = ready.send(Ok(()));
                agent.run_by(stopped).await.map_err(Refusal::from)
            }
            Ok(Opening::TearingDown(lock)) => Ok(Ran::TearingDown { lock: Some(lock), client: None }),
            Ok(Opening::HandedOver) => Err(Refusal::other("this computer's agent takes no other release's place")),
            Err(refusal) => Err(Refusal::from(refusal)),
        };
        let ran = ran.inspect_err(|refusal| drop(ready.send(Err(refusal.clone()))))?;
        let Ran::TearingDown { lock, client } = ran else { return Ok(()) };
        let Options { state, config, certificates, replaced, .. } = options;
        let ended = teardown::finish(&state, config, certificates, replaced, lock, client, Some(&seams)).await?;
        let why = match ended {
            TornDown::Leaves | TornDown::Stays => {
                "this computer's agent finished a teardown the control plane asked for; nothing of it runs any more"
            }
        };
        let refusal = Refusal::other(why);
        let _ = ready.send(Err(refusal.clone()));
        Err(refusal)
    }));
    // Work on files that is under way is the next start's to finish.
    let left = quit_at.get().map_or(STOP_GRACE, |by| by.saturating_duration_since(Instant::now()));
    runtime.shutdown_timeout(STOP_GRACE.min(left));
    done
}

/// Where the edge answers: plain HTTP on loopback, which every address of the local target is written with.
fn edge_listener(port: u16) -> PublicListener {
    PublicListener { scheme: Scheme::Http, port }
}

/// The agent's options, and the seams the host driver is opened with.
async fn open_agent(parts: AgentParts) -> Result<(Options, HostSeams), Refusal> {
    use telo_agent::bounds::STOP_GRACE;
    let AgentParts { state, token_file, edge_port, seams: (telo, caddy, router), keeper, replaced } = parts;
    let report = Arc::new(|said: &str| tracing::error!(said, "the stack's children"));
    let owner = Owner::new(Containment { stop_grace: STOP_GRACE, keeper, report })
        .map_err(|error| Refusal::other(format!("the children of this process cannot be contained: {error}")))?;
    let seams = HostSeams { telo, caddy, router: Some(router), owner };
    let listen = SocketAddr::from((Ipv4Addr::LOCALHOST, edge_port));
    let public = edge_listener(edge_port);
    let config = AgentConfig::load(Some(&format!(
        "proxy: {{ behind: {{ listen: \"{listen}\", publicListener: {{ scheme: {}, port: {} }} }} }}",
        public.scheme.as_str(),
        public.port
    )))?;
    let options = Options {
        state,
        tokens: TokenSource::File(token_file),
        driver: Some(HOST.to_owned()),
        config: Rc::new(config),
        certificates: std::env::var_os("SSL_CERT_FILE").filter(|file| !file.is_empty()).map(PathBuf::from),
        replaced: replaced(),
        host: Some(seams.clone()),
    };
    Ok((options, seams))
}

/// What asks the program to stop: [`stop_asked`], and with `input` given its end too ([`input_closed`]).
pub fn quit_asked(input: Option<impl Read + Send + 'static>) -> Result<impl Future<Output = ()>, Refusal> {
    let signalled = stop_asked()?;
    let closed = input.map(input_closed).transpose()?;
    Ok(async move {
        match closed {
            Some(closed) => tokio::select! {
                () = signalled => {}
                () = closed => {}
            },
            None => signalled.await,
        }
    })
}

/// Resolves once `input` reaches its end or fails to read (logged): a thread of its own reads it, blocking, and
/// discards every byte.
pub fn input_closed(mut input: impl Read + Send + 'static) -> Result<impl Future<Output = ()>, Refusal> {
    let (closed, done) = oneshot::channel();
    std::thread::Builder::new()
        .name("standard input".to_owned())
        .spawn(move || {
            let mut discarded = [0u8; 4096];
            loop {
                match input.read(&mut discarded) {
                    Ok(0) => {
                        tracing::info!("standard input ended: quitting");
                        break;
                    }
                    Ok(_) => {}
                    Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
                    Err(error) => {
                        tracing::error!(%error, "standard input cannot be read: quitting");
                        break;
                    }
                }
            }
            let _ = closed.send(());
        })
        .map_err(|error| Refusal::other(format!("standard input cannot be watched: {error}")))?;
    // A watcher that panicked dropped its sender, and quits too.
    Ok(async move { drop(done.await) })
}

/// What asks the program to stop: Ctrl-C, SIGTERM on Unix, and closing the console or the session on Windows.
pub fn stop_asked() -> Result<impl Future<Output = ()>, Refusal> {
    let failed = |error: std::io::Error| Refusal::other(format!("signals cannot be listened to: {error}"));
    #[cfg(unix)]
    let mut terminate =
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).map_err(failed)?;
    #[cfg(windows)]
    let (mut close, mut shutdown, mut logoff, mut brk) = (
        tokio::signal::windows::ctrl_close().map_err(failed)?,
        tokio::signal::windows::ctrl_shutdown().map_err(failed)?,
        tokio::signal::windows::ctrl_logoff().map_err(failed)?,
        tokio::signal::windows::ctrl_break().map_err(failed)?,
    );
    Ok(async move {
        #[cfg(unix)]
        let other = terminate.recv();
        #[cfg(windows)]
        let other = async {
            tokio::select! {
                _ = close.recv() => {}
                _ = shutdown.recv() => {}
                _ = logoff.recv() => {}
                _ = brk.recv() => {}
            }
        };
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = other => {}
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn resolves(future: impl Future<Output = ()>) -> bool {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(async { tokio::time::timeout(std::time::Duration::from_secs(10), future).await.is_ok() })
    }

    #[test]
    fn standard_input_that_fails_to_read_closes() {
        struct Failing;
        impl Read for Failing {
            fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
                Err(std::io::Error::other("gone"))
            }
        }
        assert!(resolves(input_closed(Failing).unwrap()));
    }
}
