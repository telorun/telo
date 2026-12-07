//! Where a supervisor role listens: an `ip:port`, or a host-less `:port` on every address family the machine has.

use std::io;
use std::net::SocketAddr;
use std::str::FromStr;

use tokio::net::TcpListener;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ListenAddress {
    At(SocketAddr),
    /// `:port`: IPv6 unspecified (dual-stack where the kernel allows), IPv4 only where it refuses IPv6 sockets.
    Port(u16),
}

impl FromStr for ListenAddress {
    type Err = String;

    fn from_str(text: &str) -> Result<Self, String> {
        if let Some(port) = text.strip_prefix(':') {
            return port.parse().map(Self::Port).map_err(|error| format!("{port:?} is not a port: {error}"));
        }
        text.parse().map(Self::At).map_err(|error| error.to_string())
    }
}

impl ListenAddress {
    pub async fn bind(self) -> io::Result<TcpListener> {
        match self {
            Self::At(address) => TcpListener::bind(address).await,
            Self::Port(port) => match dual_stack(port) {
                Err(error) if !matches!(error.kind(), io::ErrorKind::AddrInUse | io::ErrorKind::PermissionDenied) => {
                    TcpListener::bind(("0.0.0.0", port)).await
                }
                bound => bound,
            },
        }
    }
}

/// `[::]` with `IPV6_V6ONLY` cleared, since a kernel (or Windows) may default it on and then take no IPv4.
fn dual_stack(port: u16) -> io::Result<TcpListener> {
    use socket2::{Domain, Protocol, Socket, Type};
    let socket = Socket::new(Domain::IPV6, Type::STREAM, Some(Protocol::TCP))?;
    socket.set_only_v6(false)?;
    #[cfg(unix)]
    socket.set_reuse_address(true)?;
    socket.bind(&SocketAddr::from((std::net::Ipv6Addr::UNSPECIFIED, port)).into())?;
    socket.listen(1024)?;
    socket.set_nonblocking(true)?;
    TcpListener::from_std(socket.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_host_less_port_is_every_address_family() {
        assert_eq!(":7070".parse(), Ok(ListenAddress::Port(7070)));
        assert_eq!("127.0.0.1:7070".parse(), Ok(ListenAddress::At("127.0.0.1:7070".parse().unwrap())));
        assert!(":".parse::<ListenAddress>().is_err());
        assert!("7070".parse::<ListenAddress>().is_err());
    }

    #[tokio::test]
    async fn a_host_less_port_binds_and_answers_on_loopback() {
        let listener = ListenAddress::Port(0).bind().await.unwrap();
        let port = listener.local_addr().unwrap().port();
        assert!(tokio::net::TcpStream::connect(("127.0.0.1", port)).await.is_ok());
    }
}
