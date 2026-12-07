//! A running router: its workers, its control stream and, on Unix, its handover.

use std::future::{pending, Future};
use std::io;
use std::net::SocketAddr;
#[cfg(unix)]
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use telorun_http_transport::{serve, ServerOptions, Shutdown};
use tokio::sync::{oneshot, watch};
use tokio::task::JoinHandle;

use crate::bounds::CONNECTIONS;
use crate::control_stream::{self, Token};
use crate::faults::Faults;
#[cfg(unix)]
use crate::handover;
use crate::listen::{Bound, Listen};
use crate::log::log;
use crate::proxy::Proxy;
use crate::routes::Routes;

/// Where the control stream is served.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Control {
    /// The process's stdin and stdout, for the parent that started it.
    Stdio,
    /// A TCP address; a client sends `token` as its first line, and a new authenticated connection closes the one
    /// before.
    Tcp { address: SocketAddr, token: Token },
    /// As `Tcp`, on a port of every address family the machine has (`Listen::Port`).
    Port { port: u16, token: Token },
    /// A Unix socket of the router's user alone; a new connection closes the one before.
    #[cfg(unix)]
    Socket(PathBuf),
}

#[derive(Debug, Clone)]
pub struct Options {
    pub listen: Listen,
    pub control: Control,
    /// Where a successor asks for the listener.
    #[cfg(unix)]
    pub handover: Option<PathBuf>,
    /// The handover socket of the running router whose listener this one takes.
    #[cfg(unix)]
    pub take_over: Option<PathBuf>,
    /// How long connections may last once the router stops accepting.
    pub grace: Duration,
    /// Worker threads, each with a runtime of its own.
    pub threads: usize,
    pub faults: Faults,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ended {
    /// Told to stop.
    Stopped,
    /// A successor serves the listener now.
    TakenOver,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Outcome {
    pub ended: Ended,
    /// Connections still open when the grace was over.
    pub cut_off: usize,
}

#[derive(Debug, thiserror::Error)]
pub enum RouterError {
    #[error("{0}")]
    Start(String),
    /// A test's fault point, where the router dropped everything as a kill would.
    #[error("the router died at {0}")]
    Died(&'static str),
}

fn start(doing: &str, error: io::Error) -> RouterError {
    RouterError::Start(format!("{doing} failed: {error}."))
}

/// Serves until `stop` resolves or a successor takes over; then accepts nothing more, lets connections
/// end within the grace and cuts off the rest.
pub async fn run(options: Options, stop: impl Future<Output = ()>) -> Result<Outcome, RouterError> {
    let routes = Arc::new(Routes::default());
    let listen = &options.listen;

    #[cfg(unix)]
    let taken = match &options.take_over {
        Some(from) => {
            let taken = handover::take_over(from, listen).await.map_err(RouterError::Start)?;
            if taken.is_none() {
                // A successor restarted after its predecessor ended: it listens itself, as a first router does.
                log(&format!("nothing answers at {}; listening at {listen} itself", from.display()));
            }
            taken
        }
        None => None,
    };
    let mut control = None;
    tokio::pin!(stop);
    #[cfg(unix)]
    let (bound, acknowledgement) = match taken {
        Some(taken) => {
            if options.faults.dies("handover.received") {
                return Err(RouterError::Died("handover.received"));
            }
            let handover::Taken { bound, revision, routes: handed, predecessor } = taken;
            routes.replace(revision, handed);
            (bound, Some(predecessor))
        }
        None if options.take_over.is_some() => {
            (Bound::bind(listen).map_err(|error| start(&format!("Listening at {listen}"), error))?, None)
        }
        None => match listen_after_first_table(&options, &routes, &mut control, &mut stop).await? {
            Some(bound) => (bound, None),
            None => return Ok(Outcome { ended: Ended::Stopped, cut_off: 0 }),
        },
    };
    #[cfg(not(unix))]
    let bound = match listen_after_first_table(&options, &routes, &mut control, &mut stop).await? {
        Some(bound) => bound,
        None => return Ok(Outcome { ended: Ended::Stopped, cut_off: 0 }),
    };

    let control = match control {
        Some(control) => control,
        None => spawn_control(&options, &routes)?,
    };

    #[cfg(unix)]
    let handing = match &options.handover {
        Some(path) => {
            let listener = unix_listener(path).map_err(|error| start(&format!("Listening at {}", path.display()), error))?;
            let source = bound.try_clone().map_err(|error| start("Holding the listener", error))?;
            let faults = options.faults.clone();
            Some(Task(tokio::spawn(handover::hand_over(listener, source, Arc::clone(&routes), faults))))
        }
        None => None,
    };

    let workers = Workers::start(&bound, &routes, options.threads.max(1), options.grace).await?;
    drop(bound);

    #[cfg(unix)]
    if let Some(predecessor) = acknowledgement {
        if options.faults.dies("handover.serving") {
            workers.kill().await;
            return Err(RouterError::Died("handover.serving"));
        }
        match predecessor.acknowledge().await {
            Ok(()) => log(&format!("took over the listener at {listen}")),
            Err(error) => log(&format!("telling the router before that this one serves failed: {error}")),
        }
    }
    log(&format!("serving at {listen}"));

    #[cfg(unix)]
    let handed_over = async {
        match handing {
            Some(mut task) => match (&mut task.0).await {
                Ok(handed) => handed,
                Err(error) => {
                    log(&format!("the handover failed: {error}"));
                    pending().await
                }
            },
            None => pending().await,
        }
    };
    #[cfg(not(unix))]
    let handed_over = pending::<Result<(), &'static str>>();

    let ended = tokio::select! {
        () = &mut stop => Ended::Stopped,
        handed = handed_over => match handed {
            Ok(()) => Ended::TakenOver,
            Err(point) => {
                workers.kill().await;
                return Err(RouterError::Died(point));
            }
        },
    };
    drop(control);
    unbind_own_sockets(&options);
    log(&format!("accepting no more; connections have {} s to end", options.grace.as_secs_f64()));
    let cut_off = workers.stop().await;
    log(&format!("stopped, {cut_off} connections cut off"));
    Ok(Outcome { ended, cut_off })
}

/// A router started without `--take-over` serves nothing until the agent's first table: it serves the table
/// it holds, never none. `None` where it was told to stop first.
async fn listen_after_first_table(
    options: &Options,
    routes: &Arc<Routes>,
    control: &mut Option<Task<()>>,
    stop: &mut (impl Future<Output = ()> + Unpin),
) -> Result<Option<Bound>, RouterError> {
    *control = Some(spawn_control(options, routes)?);
    log(&format!("listening at {} once the first table is applied", options.listen));
    tokio::select! {
        () = routes.held() => {}
        () = stop => {
            *control = None;
            unbind_own_sockets(options);
            return Ok(None);
        }
    }
    let listen = &options.listen;
    Bound::bind(listen).map(Some).map_err(|error| start(&format!("Listening at {listen}"), error))
}

fn spawn_control(options: &Options, routes: &Arc<Routes>) -> Result<Task<()>, RouterError> {
    Ok(Task(match &options.control {
        Control::Stdio => tokio::spawn(control_stream::over_stdio(Arc::clone(routes))),
        Control::Tcp { .. } | Control::Port { .. } => {
            let (bound, token, at) = match &options.control {
                Control::Port { port, token } => (crate::listen::bind_port(*port), token, format!(":{port}")),
                Control::Tcp { address, token } => (std::net::TcpListener::bind(address), token, address.to_string()),
                _ => unreachable!("matched above"),
            };
            // Bound at once: whoever starts the router may connect as soon as it is up.
            let listener = bound
                .and_then(|listener| listener.set_nonblocking(true).map(|()| listener))
                .and_then(tokio::net::TcpListener::from_std)
                .map_err(|error| start(&format!("Listening at {at}"), error))?;
            tokio::spawn(control_stream::over_tcp(listener, token.clone(), Arc::clone(routes)))
        }
        #[cfg(unix)]
        Control::Socket(path) => {
            let listener = unix_listener(path).map_err(|error| start(&format!("Listening at {}", path.display()), error))?;
            tokio::spawn(control_stream::over_socket(listener, Arc::clone(routes)))
        }
    }))
}

/// Removes the control and handover sockets this router made.
fn unbind_own_sockets(options: &Options) {
    #[cfg(unix)]
    for path in [socket_path(&options.control), options.handover.as_ref()].into_iter().flatten() {
        crate::listen::unbind_unix(path);
    }
    #[cfg(not(unix))]
    let _ = options;
}

#[cfg(unix)]
fn socket_path(control: &Control) -> Option<&PathBuf> {
    match control {
        Control::Socket(path) => Some(path),
        Control::Stdio | Control::Tcp { .. } | Control::Port { .. } => None,
    }
}

#[cfg(unix)]
fn unix_listener(path: &std::path::Path) -> io::Result<tokio::net::UnixListener> {
    let listener = crate::listen::bind_unix(path)?;
    listener.set_nonblocking(true)?;
    tokio::net::UnixListener::from_std(listener)
}

/// A task that ends with its holder.
struct Task<T>(JoinHandle<T>);

impl<T> Drop for Task<T> {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// One thread per worker, each with a current-thread runtime of its own, all accepting from one socket.
struct Workers {
    stop: watch::Sender<bool>,
    kill: watch::Sender<bool>,
    ended: Vec<oneshot::Receiver<Option<Shutdown>>>,
}

impl Workers {
    async fn start(bound: &Bound, routes: &Arc<Routes>, threads: usize, grace: Duration) -> Result<Self, RouterError> {
        let options = ServerOptions {
            connections: (CONNECTIONS / threads).max(1),
            // The upstream judges a body's size; the router holds none of it.
            body_bytes: u64::MAX,
            shutdown_grace: grace,
            ..ServerOptions::default()
        };
        let (stop, _) = watch::channel(false);
        let (kill, _) = watch::channel(false);
        let mut workers = Self { stop, kill, ended: Vec::with_capacity(threads) };
        let mut starts = Vec::with_capacity(threads);
        for at in 0..threads {
            let socket = bound.try_clone().map_err(|error| start("Sharing the listener", error))?;
            let (started, start_answer) = oneshot::channel();
            let (ended, end_answer) = oneshot::channel();
            let worker = Worker {
                socket,
                routes: Arc::clone(routes),
                options: options.clone(),
                stopping: workers.stop.subscribe(),
                killed: workers.kill.subscribe(),
            };
            let spawned = std::thread::Builder::new()
                .name(format!("telo-router-{at}"))
                .spawn(move || worker.run(started, ended));
            if let Err(error) = spawned {
                workers.kill().await;
                return Err(start("Starting a worker", error));
            }
            workers.ended.push(end_answer);
            starts.push(start_answer);
        }
        for started in starts {
            let failure = match started.await {
                Ok(Ok(())) => continue,
                Ok(Err(why)) => why,
                Err(_) => "a worker ended as it started".to_owned(),
            };
            workers.kill().await;
            return Err(RouterError::Start(failure));
        }
        Ok(workers)
    }

    /// Every worker accepts no more and drains; the connections cut off, summed.
    async fn stop(mut self) -> usize {
        self.stop.send_replace(true);
        let mut cut_off = 0;
        for ended in std::mem::take(&mut self.ended) {
            match ended.await {
                Ok(Some(shutdown)) => cut_off += shutdown.cut_off,
                Ok(None) | Err(_) => log("a worker ended before it drained"),
            }
        }
        cut_off
    }

    /// Every worker drops what it holds at once, as a kill would.
    async fn kill(mut self) {
        self.kill.send_replace(true);
        for ended in std::mem::take(&mut self.ended) {
            // Whatever it says, it has ended.
            let _ = ended.await;
        }
    }
}

struct Worker {
    socket: Bound,
    routes: Arc<Routes>,
    options: ServerOptions,
    stopping: watch::Receiver<bool>,
    killed: watch::Receiver<bool>,
}

impl Worker {
    fn run(self, started: oneshot::Sender<Result<(), String>>, ended: oneshot::Sender<Option<Shutdown>>) {
        let Self { socket, routes, options, mut stopping, mut killed } = self;
        let runtime = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
            Ok(runtime) => runtime,
            Err(error) => {
                // The router waits for this answer, and is gone only if it has already failed.
                let _ = started.send(Err(format!("Starting a worker's runtime failed: {error}.")));
                return;
            }
        };
        let shutdown = runtime.block_on(async move {
            let listener = match socket.into_listener() {
                Ok(listener) => listener,
                Err(error) => {
                    let _ = started.send(Err(format!("Listening on a worker's runtime failed: {error}.")));
                    return None;
                }
            };
            let _ = started.send(Ok(()));
            let proxy = Proxy::new(routes);
            let handler = move |request, _| proxy.clone().answer(request);
            let stopped = async move {
                // Every sender gone is a router gone: stop as told.
                let _ = stopping.wait_for(|stopping| *stopping).await;
            };
            tokio::select! {
                shutdown = serve(listener, options, handler, stopped) => Some(shutdown),
                _ = killed.wait_for(|killed| *killed) => None,
            }
        });
        // Whatever is left on it — connections a kill dropped among them — ends with it.
        drop(runtime);
        let _ = ended.send(shutdown);
    }
}
