//! Accepting connections and answering the requests on them. No Node twin.

use std::any::Any;
use std::convert::Infallible;
use std::future::{poll_fn, Future};
use std::io;
use std::net::SocketAddr;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::pin::{pin, Pin};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Context, Poll};
use std::time::Duration;

use hyper::body::Incoming;
use hyper::service::service_fn;
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::{TokioExecutor, TokioIo, TokioTimer};
use hyper_util::server::conn::auto::Builder;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, OwnedSemaphorePermit, Semaphore};
use tokio::task::JoinSet;
use tokio::time::{sleep, timeout_at, Instant};

use crate::accepted_stream::AcceptedStream;
use crate::body::Body;
use crate::bounds::{
    HEADER_BYTES, HEADER_FIELDS, HTTP2_CONNECTION_WINDOW_BYTES, HTTP2_FRAME_BYTES, HTTP2_PING_INTERVAL,
    HTTP2_PING_TIMEOUT, HTTP2_SEND_BUFFER_BYTES, HTTP2_STREAMS, HTTP2_STREAM_WINDOW_BYTES, IDLE_TIMEOUT,
    SERVER_ACCEPT_RETRY, SERVER_BODY_BYTES, SERVER_CLOSE_GRACE, SERVER_CONNECTIONS, SERVER_HEAD_TIMEOUT,
    SERVER_IDLE_TIMEOUT, SERVER_SHUTDOWN_GRACE, SERVER_WRITE_STALL_TIMEOUT,
};
use crate::connector::Stream;
use crate::incoming_body::IncomingBody;
use crate::upgrade::{carried_out, Switch, Switching};

/// What connections are accepted from.
pub enum Listener {
    Tcp(TcpListener),
    #[cfg(unix)]
    Unix(tokio::net::UnixListener),
}

/// Who a request came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Peer {
    /// `None` over a Unix socket.
    pub address: Option<SocketAddr>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerOptions {
    /// Held at once; the next waits to be accepted.
    pub connections: usize,
    /// The bytes of a request's body; a handler narrows it with [`IncomingBody::limited`].
    pub body_bytes: u64,
    pub head_timeout: Duration,
    /// For a connection no request is in flight on.
    pub idle_timeout: Duration,
    /// For a request's body to bring anything.
    pub body_idle_timeout: Duration,
    /// For a client to take anything.
    pub write_stall_timeout: Duration,
    /// For the requests in flight, once the server is told to shut down.
    pub shutdown_grace: Duration,
}

impl Default for ServerOptions {
    fn default() -> Self {
        Self {
            connections: SERVER_CONNECTIONS,
            body_bytes: SERVER_BODY_BYTES,
            head_timeout: SERVER_HEAD_TIMEOUT,
            idle_timeout: SERVER_IDLE_TIMEOUT,
            body_idle_timeout: IDLE_TIMEOUT,
            write_stall_timeout: SERVER_WRITE_STALL_TIMEOUT,
            shutdown_grace: SERVER_SHUTDOWN_GRACE,
        }
    }
}

/// How a server came to its end.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Shutdown {
    /// Connections cut off with a request still in flight.
    pub cut_off: usize,
}

/// Answers every request with `handler`, over HTTP/1.1 and, for a client that opens with it, HTTP/2,
/// both in plain text, until `shutdown` resolves: then nothing more is accepted, each connection ends with the requests on it, and what is left after
/// the grace is cut off. A handler that panics answers its own request with an empty 500. Dropping
/// the future closes everything.
pub async fn serve<H, F>(
    listener: Listener,
    options: ServerOptions,
    handler: H,
    shutdown: impl Future<Output = ()>,
) -> Shutdown
where
    H: Fn(Request<IncomingBody>, Peer) -> F + Send + Sync + 'static,
    F: Future<Output = Response<Body>> + Send + 'static,
{
    let room = Arc::new(Semaphore::new(options.connections));
    let (stop, stopping) = watch::channel(false);
    let serving = Arc::new(Serving { builder: builder(&options), options, handler });
    let mut connections = JoinSet::new();
    let mut shutdown = pin!(shutdown);
    loop {
        let next = async {
            // The semaphore is never closed.
            let permit = Arc::clone(&room).acquire_owned().await.ok()?;
            accepted(&listener).await.map(|accepted| (permit, accepted))
        };
        let Some(next) = unless(shutdown.as_mut(), next).await else { break };
        // Those that ended; a panic was reported where it happened.
        while connections.try_join_next().is_some() {}
        if let Some((permit, (stream, address))) = next {
            connections.spawn(Arc::clone(&serving).connection(stream, Peer { address }, stopping.clone(), permit));
        }
    }
    drop(listener);
    stop.send_replace(true);
    let until = Instant::now() + serving.options.shutdown_grace;
    while let Ok(Some(_)) = timeout_at(until, connections.join_next()).await {}
    let cut_off = connections.len();
    connections.shutdown().await;
    Shutdown { cut_off }
}

type Accepted = (Box<dyn Stream>, Option<SocketAddr>);

/// The next connection. A client gone before it was accepted is none; a process with no file
/// descriptor left is given time to close some.
async fn accepted(listener: &Listener) -> Option<Accepted> {
    let tcp = |(stream, address): (TcpStream, SocketAddr)| -> Accepted {
        // An option some streams do not take; the connection works without it.
        let _ = stream.set_nodelay(true);
        (Box::new(stream), Some(address))
    };
    let accepted: io::Result<Accepted> = match listener {
        Listener::Tcp(listener) => listener.accept().await.map(tcp),
        #[cfg(unix)]
        Listener::Unix(listener) => listener.accept().await.map(|(stream, _)| (Box::new(stream) as _, None)),
    };
    match accepted {
        Ok(accepted) => Some(accepted),
        Err(error) => {
            let gone = matches!(
                error.kind(),
                io::ErrorKind::ConnectionAborted | io::ErrorKind::ConnectionReset | io::ErrorKind::ConnectionRefused
            );
            if !gone {
                sleep(SERVER_ACCEPT_RETRY).await;
            }
            None
        }
    }
}

/// What `work` came to, or nothing once `stop` resolved.
async fn unless<T>(mut stop: Pin<&mut impl Future<Output = ()>>, work: impl Future<Output = T>) -> Option<T> {
    let mut work = pin!(work);
    poll_fn(|cx| {
        if stop.as_mut().poll(cx).is_ready() {
            return Poll::Ready(None);
        }
        work.as_mut().poll(cx).map(Some)
    })
    .await
}

fn builder(options: &ServerOptions) -> Builder<TokioExecutor> {
    let mut builder = Builder::new(TokioExecutor::new());
    builder
        .http1()
        .timer(TokioTimer::new())
        .header_read_timeout(options.head_timeout)
        .max_buf_size(HEADER_BYTES)
        .max_headers(HEADER_FIELDS);
    builder
        .http2()
        .timer(TokioTimer::new())
        .initial_stream_window_size(HTTP2_STREAM_WINDOW_BYTES)
        .initial_connection_window_size(HTTP2_CONNECTION_WINDOW_BYTES)
        .max_concurrent_streams(HTTP2_STREAMS)
        .max_frame_size(HTTP2_FRAME_BYTES)
        .max_header_list_size(HEADER_BYTES as u32)
        .max_send_buf_size(HTTP2_SEND_BUFFER_BYTES)
        .keep_alive_interval(HTTP2_PING_INTERVAL)
        .keep_alive_timeout(HTTP2_PING_TIMEOUT);
    builder
}

struct Serving<H> {
    builder: Builder<TokioExecutor>,
    options: ServerOptions,
    handler: H,
}

impl<H, F> Serving<H>
where
    H: Fn(Request<IncomingBody>, Peer) -> F + Send + Sync + 'static,
    F: Future<Output = Response<Body>> + Send + 'static,
{
    async fn connection(
        self: Arc<Self>,
        stream: Box<dyn Stream>,
        peer: Peer,
        mut stopping: watch::Receiver<bool>,
        permit: OwnedSemaphorePermit,
    ) {
        let stream = AcceptedStream::new(stream, self.options.write_stall_timeout);
        // The sender outlives every connection.
        let mut stop = pin!(async move {
            let _ = stopping.wait_for(|stopping| *stopping).await;
        });
        let activity = Arc::new(Activity::new());
        let switched: Arc<Mutex<Option<Switch>>> = Arc::default();
        let service = {
            let (serving, activity, switched) = (Arc::clone(&self), Arc::clone(&activity), Arc::clone(&switched));
            service_fn(move |request: Request<Incoming>| {
                let answering = Arc::clone(&serving).answer(request, peer, activity.begun(), Arc::clone(&switched));
                async move { Ok::<_, Infallible>(answering.await) }
            })
        };
        let mut connection = pin!(self.builder.serve_connection_with_upgrades(TokioIo::new(stream), service));
        let (mut closing, mut stopped) = (false, false);
        let mut timer = pin!(sleep(self.options.idle_timeout));
        poll_fn(|cx| {
            // How a connection ended is told to the requests on it.
            if connection.as_mut().poll(cx).is_ready() {
                return Poll::Ready(());
            }
            stopped = stopped || stop.as_mut().poll(cx).is_ready();
            // One accepted as the server stopped is answered its first request: closed before it, the client's
            // request would be cut with nothing to say so. A client that sends none is ended by the head timeout.
            if !closing && stopped && activity.served() {
                closing = true;
                connection.as_mut().graceful_shutdown();
                // Told to stop, the requests in flight have the server's grace, which is not kept here.
                timer.as_mut().set(sleep(Duration::MAX));
                cx.waker().wake_by_ref();
                return Poll::Pending;
            }
            while let Poll::Ready(()) = timer.as_mut().poll(cx) {
                match activity.idle_since() {
                    Some(since) if since + self.options.idle_timeout <= Instant::now() => {
                        if closing {
                            return Poll::Ready(());
                        }
                        closing = true;
                        connection.as_mut().graceful_shutdown();
                        timer.as_mut().reset(Instant::now() + SERVER_CLOSE_GRACE);
                        cx.waker().wake_by_ref();
                    }
                    Some(since) => timer.as_mut().reset(since + self.options.idle_timeout),
                    None => timer.as_mut().reset(Instant::now() + self.options.idle_timeout),
                }
            }
            Poll::Pending
        })
        .await;
        // A connection switched to another protocol is still this one, and holds its permit.
        let switch = switched.lock().unwrap_or_else(PoisonError::into_inner).take();
        if let Some(switch) = switch {
            carried_out(switch).await;
        }
        drop(permit);
    }

    async fn answer(
        self: Arc<Self>,
        request: Request<Incoming>,
        peer: Peer,
        begun: Begun,
        switched: Arc<Mutex<Option<Switch>>>,
    ) -> Response<Body> {
        let request = request.map(|body| {
            IncomingBody::new(body, self.options.body_idle_timeout, None).limited(self.options.body_bytes)
        });
        let answered = match caught(|| (self.handler)(request, peer)) {
            Ok(answering) => Caught(Box::pin(answering)).await,
            Err(panic) => Err(panic),
        };
        let mut response = answered.unwrap_or_else(|_| {
            // The panic itself was reported by the process's hook.
            let mut response = Response::new(Body::empty());
            *response.status_mut() = StatusCode::INTERNAL_SERVER_ERROR;
            response
        });
        if let Some(switch) = response.extensions_mut().remove::<Switching>().and_then(|switching| switching.take()) {
            *switched.lock().unwrap_or_else(PoisonError::into_inner) = Some(switch);
        }
        response.map(|body| body.holding(begun))
    }
}

type Panic = Box<dyn Any + Send>;

fn caught<T>(work: impl FnOnce() -> T) -> Result<T, Panic> {
    catch_unwind(AssertUnwindSafe(work))
}

/// A future whose panic is its result.
struct Caught<F>(Pin<Box<F>>);

impl<F: Future> Future for Caught<F> {
    type Output = Result<F::Output, Panic>;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        match caught(|| self.0.as_mut().poll(cx)) {
            Ok(polled) => polled.map(Ok),
            Err(panic) => Poll::Ready(Err(panic)),
        }
    }
}

/// The requests in flight on a connection, and when there were last any.
/// The requests in flight, since when there have been none, and whether any began.
struct Activity(Mutex<(usize, Instant, bool)>);

impl Activity {
    fn new() -> Self {
        Self(Mutex::new((0, Instant::now(), false)))
    }

    fn state(&self) -> MutexGuard<'_, (usize, Instant, bool)> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn begun(self: &Arc<Self>) -> Begun {
        let mut state = self.state();
        state.0 += 1;
        state.2 = true;
        Begun(Arc::clone(self))
    }

    fn idle_since(&self) -> Option<Instant> {
        let (in_flight, since, _) = *self.state();
        (in_flight == 0).then_some(since)
    }

    fn served(&self) -> bool {
        self.state().2
    }
}

/// A request in flight, until its response's body is sent or given up.
struct Begun(Arc<Activity>);

impl Drop for Begun {
    fn drop(&mut self) {
        let mut state = self.0.state();
        state.0 -= 1;
        state.1 = Instant::now();
    }
}
