//! Where the router listens, and binding there.

use std::fmt;
use std::io;
use std::net::SocketAddr;
#[cfg(unix)]
use std::path::{Path, PathBuf};

use telorun_http_transport::Listener;

/// A TCP address and port, or (on Unix) a socket's path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Listen {
    Tcp(SocketAddr),
    /// A port on every address family the machine has: `[::]` (dual-stack where the kernel allows), else `0.0.0.0`.
    Port(u16),
    #[cfg(unix)]
    Unix(PathBuf),
}

impl Listen {
    /// `ip:port`, `:port`, else a Unix socket's path.
    pub fn parse(text: &str) -> Result<Self, String> {
        if let Ok(address) = text.parse::<SocketAddr>() {
            return Ok(Self::Tcp(address));
        }
        if let Some(port) = port_only(text) {
            return Ok(Self::Port(port));
        }
        #[cfg(unix)]
        if !text.is_empty() {
            return Ok(Self::Unix(PathBuf::from(text)));
        }
        Err(format!("{text:?} is neither an address and port nor a socket's path."))
    }
}

/// The port of a host-less `:port`.
pub fn port_only(text: &str) -> Option<u16> {
    text.strip_prefix(':').filter(|port| !port.is_empty() && port.bytes().all(|byte| byte.is_ascii_digit())).and_then(|port| port.parse().ok())
}

/// Binds `port` on every address family: IPv6 unspecified (dual-stack where the kernel allows), IPv4 only where the
/// kernel refuses IPv6 sockets.
pub fn bind_port(port: u16) -> io::Result<std::net::TcpListener> {
    match dual_stack(port) {
        Err(error) if !matches!(error.kind(), io::ErrorKind::AddrInUse | io::ErrorKind::PermissionDenied) => {
            std::net::TcpListener::bind((std::net::Ipv4Addr::UNSPECIFIED, port))
        }
        bound => bound,
    }
}

/// `[::]` with `IPV6_V6ONLY` cleared, since a kernel (or Windows) may default it on and then take no IPv4.
fn dual_stack(port: u16) -> io::Result<std::net::TcpListener> {
    use socket2::{Domain, Protocol, Socket, Type};
    let socket = Socket::new(Domain::IPV6, Type::STREAM, Some(Protocol::TCP))?;
    socket.set_only_v6(false)?;
    #[cfg(unix)]
    socket.set_reuse_address(true)?;
    socket.bind(&SocketAddr::from((std::net::Ipv6Addr::UNSPECIFIED, port)).into())?;
    socket.listen(1024)?;
    Ok(socket.into())
}

impl fmt::Display for Listen {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Tcp(address) => write!(f, "{address}"),
            Self::Port(port) => write!(f, ":{port}"),
            #[cfg(unix)]
            Self::Unix(path) => write!(f, "{}", path.display()),
        }
    }
}

/// A listening socket, shared by every worker and, during a handover, by two routers.
#[derive(Debug)]
pub(crate) enum Bound {
    Tcp(std::net::TcpListener),
    #[cfg(unix)]
    Unix(std::os::unix::net::UnixListener),
}

impl Bound {
    pub(crate) fn bind(listen: &Listen) -> io::Result<Self> {
        let bound = match listen {
            Listen::Tcp(address) => Self::Tcp(std::net::TcpListener::bind(address)?),
            Listen::Port(port) => Self::Tcp(bind_port(*port)?),
            #[cfg(unix)]
            Listen::Unix(path) => Self::Unix(bind_unix(path)?),
        };
        bound.nonblocking()?;
        Ok(bound)
    }

    /// Readiness is awaited, never blocked on; the flag belongs to the socket, so every copy has it.
    pub(crate) fn nonblocking(&self) -> io::Result<()> {
        match self {
            Self::Tcp(listener) => listener.set_nonblocking(true),
            #[cfg(unix)]
            Self::Unix(listener) => listener.set_nonblocking(true),
        }
    }

    /// Another handle to the same socket: its queue is one, whoever accepts from it.
    pub(crate) fn try_clone(&self) -> io::Result<Self> {
        Ok(match self {
            Self::Tcp(listener) => Self::Tcp(listener.try_clone()?),
            #[cfg(unix)]
            Self::Unix(listener) => Self::Unix(listener.try_clone()?),
        })
    }

    /// The server's listener, on the runtime this is called on.
    pub(crate) fn into_listener(self) -> io::Result<Listener> {
        Ok(match self {
            Self::Tcp(listener) => Listener::Tcp(tokio::net::TcpListener::from_std(listener)?),
            #[cfg(unix)]
            Self::Unix(listener) => Listener::Unix(tokio::net::UnixListener::from_std(listener)?),
        })
    }

    /// Whether this is the socket `listen` names.
    #[cfg(unix)]
    pub(crate) fn is(&self, listen: &Listen) -> io::Result<bool> {
        Ok(match (self, listen) {
            (Self::Tcp(listener), Listen::Tcp(address)) => listener.local_addr()? == *address,
            (Self::Tcp(listener), Listen::Port(port)) => listener.local_addr()?.port() == *port,
            (Self::Unix(listener), Listen::Unix(path)) => listener.local_addr()?.as_pathname() == Some(path.as_path()),
            _ => false,
        })
    }
}

#[cfg(unix)]
impl std::os::fd::AsFd for Bound {
    fn as_fd(&self) -> std::os::fd::BorrowedFd<'_> {
        match self {
            Self::Tcp(listener) => listener.as_fd(),
            Self::Unix(listener) => listener.as_fd(),
        }
    }
}

/// A Unix socket of the router's user alone (0600). A socket left at `path` by a router that ended is
/// replaced; one a router still listens on is refused, and so is anything at `path` that is not a socket.
#[cfg(unix)]
pub(crate) fn bind_unix(path: &Path) -> io::Result<std::os::unix::net::UnixListener> {
    use std::os::unix::fs::{FileTypeExt, PermissionsExt};
    use std::os::unix::net::{UnixListener, UnixStream};

    match std::fs::symlink_metadata(path) {
        Ok(found) if !found.file_type().is_socket() => {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                format!("{} is there and is not a socket", path.display()),
            ));
        }
        Ok(_) => match UnixStream::connect(path) {
            Ok(_) => {
                return Err(io::Error::new(
                    io::ErrorKind::AddrInUse,
                    format!("{} is listened on by another program", path.display()),
                ));
            }
            Err(error) if error.kind() == io::ErrorKind::ConnectionRefused => std::fs::remove_file(path)?,
            Err(error) => return Err(error),
        },
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    let listener = UnixListener::bind(path)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    Ok(listener)
}

/// Removes the socket this router bound at `path`, as it ends.
#[cfg(unix)]
pub(crate) fn unbind_unix(path: &Path) {
    if let Err(error) = std::fs::remove_file(path) {
        if error.kind() != io::ErrorKind::NotFound {
            crate::log::log(&format!("removing {} failed: {error}", path.display()));
        }
    }
}
