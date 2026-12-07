//! Making a connection. No Node twin.

use std::net::{IpAddr, SocketAddr};
#[cfg(unix)]
use std::path::PathBuf;
use std::sync::Arc;

use rustls::pki_types::ServerName;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio::time::{timeout, Duration, Instant};
use tokio_rustls::TlsConnector;

use crate::bounds::CONNECT_ADDRESSES;
use crate::egress_policy::EgressPolicy;
use crate::localhost_names::localhost_addresses;
use crate::tls::ClientTls;
use crate::transport_error::{Deadline, TransportError, TransportFailure};

pub(crate) trait Stream: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Stream for T {}

/// Where a connection leads: what the idle ones are told apart by.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct Destination {
    pub(crate) https: bool,
    pub(crate) host: String,
    pub(crate) port: u16,
}

pub(crate) enum Connector {
    Tcp { tls: Option<ClientTls>, egress: EgressPolicy },
    /// Plain HTTP over TCP to one host and port, whatever a URL names.
    Plain { host: String, port: u16 },
    #[cfg(unix)]
    Unix(PathBuf),
}

/// A connection, and whether the peer chose HTTP/2 on it.
pub(crate) struct Connected {
    pub(crate) stream: Box<dyn Stream>,
    pub(crate) http2: bool,
}

impl Connector {
    pub(crate) async fn connect(&self, to: &Destination, within: Duration) -> Result<Connected, TransportError> {
        let until = Instant::now() + within;
        match self {
            Self::Tcp { tls, egress } => {
                let stream = open(to, egress, until).await?;
                if !to.https {
                    return Ok(Connected { stream: Box::new(stream), http2: false });
                }
                let Some(tls) = tls else {
                    return Err(TransportError::new(
                        TransportFailure::InvalidRequest,
                        format!("https://{} cannot be asked: this client was given no TLS.", to.host),
                    ));
                };
                secured(to, tls, stream).await
            }
            Self::Plain { host, port } => {
                let to = Destination { https: false, host: host.clone(), port: *port };
                let stream = open(&to, &EgressPolicy::open(), until).await?;
                Ok(Connected { stream: Box::new(stream), http2: false })
            }
            #[cfg(unix)]
            Self::Unix(path) => {
                let stream = tokio::net::UnixStream::connect(path).await.map_err(|err| {
                    TransportError::new(
                        TransportFailure::Unreachable,
                        format!("Connecting to {} failed: {err}.", path.display()),
                    )
                })?;
                Ok(Connected { stream: Box::new(stream), http2: false })
            }
        }
    }
}

async fn open(to: &Destination, egress: &EgressPolicy, until: Instant) -> Result<TcpStream, TransportError> {
    let host = &to.host;
    let addresses: Vec<SocketAddr> = match (host.parse::<IpAddr>(), localhost_addresses(host)) {
        (Ok(address), _) => vec![SocketAddr::new(address, to.port)],
        (Err(_), Some(loopback)) => loopback.into_iter().map(|address| SocketAddr::new(address, to.port)).collect(),
        (Err(_), None) => tokio::net::lookup_host((host.as_str(), to.port))
            .await
            .map_err(|err| {
                TransportError::new(TransportFailure::Unresolved, format!("Resolving {host} failed: {err}."))
            })?
            .collect(),
    };
    if let Some(address) = egress.refused(addresses.iter().map(SocketAddr::ip)) {
        return Err(TransportError::new(
            TransportFailure::EgressDenied { address },
            format!("{host} resolves to {address}, which the egress policy does not admit."),
        ));
    }
    let mut left = addresses.len().min(CONNECT_ADDRESSES) as u32;
    let mut failure = None;
    for address in addresses.into_iter().take(CONNECT_ADDRESSES) {
        // Each address has its share of what is left, so one that answers nothing leaves the rest theirs.
        let share = until.saturating_duration_since(Instant::now()) / left;
        left -= 1;
        failure = Some(match timeout(share, TcpStream::connect(address)).await {
            Ok(Ok(stream)) => {
                // An option some streams do not take; the connection works without it.
                let _ = stream.set_nodelay(true);
                return Ok(stream);
            }
            Ok(Err(err)) => TransportError::new(
                TransportFailure::Unreachable,
                format!("Connecting to {host} ({address}) failed: {err}."),
            ),
            Err(_) => TransportError::timed_out(
                Deadline::Connect,
                format!("Connecting to {host} ({address}) took too long."),
            ),
        });
    }
    Err(failure.unwrap_or_else(|| {
        TransportError::new(TransportFailure::Unresolved, format!("{host} has no address."))
    }))
}

async fn secured(to: &Destination, tls: &ClientTls, stream: TcpStream) -> Result<Connected, TransportError> {
    let host = &to.host;
    let failed = |err: String| {
        TransportError::new(TransportFailure::Tls, format!("The TLS handshake with {host} failed: {err}."))
    };
    let name = ServerName::try_from(host.clone()).map_err(|err| failed(err.to_string()))?;
    let stream = TlsConnector::from(Arc::clone(&tls.0))
        .connect(name, stream)
        .await
        .map_err(|err| failed(err.to_string()))?;
    let http2 = stream.get_ref().1.alpn_protocol() == Some(b"h2");
    Ok(Connected { stream: Box::new(stream), http2 })
}
