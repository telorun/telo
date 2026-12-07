//! Handing an HTTP/1.1 connection over to another protocol (`Upgrade`), on either side. No Node twin.

use std::fmt;
use std::future::Future;
use std::io;
use std::pin::Pin;
use std::sync::{Arc, Mutex, PoisonError};
use std::task::{Context, Poll};

use hyper::header::HeaderMap;
use hyper::upgrade::OnUpgrade;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};

use crate::body::Body;
use crate::incoming_body::IncomingBody;
use crate::transport_error::{TransportError, TransportFailure};

/// A connection switched to another protocol: bytes both ways, nothing of HTTP left on it. A server's
/// still gives up a peer that takes nothing (`ServerOptions::write_stall_timeout`); nothing else times it.
pub struct Upgraded(TokioIo<hyper::upgrade::Upgraded>);

impl Upgraded {
    /// The connection a `101 Switching Protocols` answer to [`HttpClient::send`](crate::HttpClient::send)
    /// handed over. Any other answer is refused.
    pub async fn of(mut response: Response<IncomingBody>) -> Result<Self, TransportError> {
        if response.status() != StatusCode::SWITCHING_PROTOCOLS {
            return Err(TransportError::new(
                TransportFailure::InvalidRequest,
                format!("The answer is {}, not 101 Switching Protocols.", response.status()),
            ));
        }
        let upgraded = hyper::upgrade::on(&mut response).await;
        upgraded.map(|upgraded| Self(TokioIo::new(upgraded))).map_err(|error| {
            TransportError::exchange("Switching protocols", &error)
        })
    }
}

impl fmt::Debug for Upgraded {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Upgraded")
    }
}

impl AsyncRead for Upgraded {
    fn poll_read(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().0).poll_read(cx, buf)
    }
}

impl AsyncWrite for Upgraded {
    fn poll_write(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.get_mut().0).poll_write(cx, buf)
    }

    fn poll_write_vectored(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bufs: &[io::IoSlice<'_>],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.get_mut().0).poll_write_vectored(cx, bufs)
    }

    fn is_write_vectored(&self) -> bool {
        self.0.is_write_vectored()
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().0).poll_flush(cx)
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.get_mut().0).poll_shutdown(cx)
    }
}

/// What a request to a server asks: to switch its connection to the protocol its `Upgrade` header names.
pub struct Upgrade(OnUpgrade);

type Then = Box<dyn FnOnce(Upgraded) -> Pin<Box<dyn Future<Output = ()> + Send>> + Send>;

/// A granted switch, from the handler's answer to the connection it is carried out on.
pub(crate) struct Switch {
    pub(crate) upgrade: OnUpgrade,
    pub(crate) then: Then,
}

/// A response's note of its switch; the server takes it before the response is sent.
#[derive(Clone)]
pub(crate) struct Switching(Arc<Mutex<Option<Switch>>>);

impl Switching {
    pub(crate) fn take(&self) -> Option<Switch> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).take()
    }
}

impl Upgrade {
    /// The switch `request` asks for over HTTP/1.1 (`Connection: upgrade` and an `Upgrade` header),
    /// taken from it. `None` for any other request, a `CONNECT` and HTTP/2 among them.
    pub fn requested(request: &mut Request<IncomingBody>) -> Option<Self> {
        if request.method() == Method::CONNECT {
            return None;
        }
        request.extensions_mut().remove::<OnUpgrade>().map(Self)
    }

    /// Answers `101 Switching Protocols` with `headers`, which name the protocol switched to. Once the
    /// answer is sent, `then` has the connection, on the server's connection task: it counts among the
    /// server's connections until it ends, and a shutdown cuts it off after the grace like a request.
    pub fn accept<F, T>(self, headers: HeaderMap, then: F) -> Response<Body>
    where
        F: FnOnce(Upgraded) -> T + Send + 'static,
        T: Future<Output = ()> + Send + 'static,
    {
        let then: Then = Box::new(move |upgraded| Box::pin(then(upgraded)));
        let mut response = Response::new(Body::empty());
        *response.status_mut() = StatusCode::SWITCHING_PROTOCOLS;
        *response.headers_mut() = headers;
        response.extensions_mut().insert(Switching(Arc::new(Mutex::new(Some(Switch { upgrade: self.0, then })))));
        response
    }
}

impl fmt::Debug for Upgrade {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Upgrade")
    }
}

/// The connection `upgrade` hands over, given to `then`. One that never comes was not sent.
pub(crate) async fn carried_out(switch: Switch) {
    if let Ok(upgraded) = switch.upgrade.await {
        (switch.then)(Upgraded(TokioIo::new(upgraded))).await;
    }
}
