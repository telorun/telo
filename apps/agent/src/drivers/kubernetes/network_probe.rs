//! What the network check's pods run, from the agent's own image: one listens, the others connect to it and end
//! by whether they could. Hidden commands of the program (`probe listen`, `probe connect`). No Node twin.

use std::net::{Ipv6Addr, SocketAddr};

use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};

use crate::bounds::NETWORK_PROBE_CONNECT;
use crate::error::Refusal;

/// Accepts every connection on `port`, answers it a line and closes it, until it is killed.
pub async fn listen(port: u16) -> Result<(), Refusal> {
    let address = SocketAddr::from((Ipv6Addr::UNSPECIFIED, port));
    let listener = match TcpListener::bind(address).await {
        Ok(listener) => listener,
        // A node without IPv6.
        Err(_) => TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], port)))
            .await
            .map_err(|error| Refusal::other(format!("port {port} cannot be listened on: {error}")))?,
    };
    loop {
        let (mut connection, _) = listener
            .accept()
            .await
            .map_err(|error| Refusal::other(format!("a connection is not accepted: {error}")))?;
        tokio::spawn(async move {
            // What the peer does with it is its own.
            drop(connection.write_all(b"telo-agent\n").await);
        });
    }
}

/// Connects to `host:port`; refused where no connection is made within the bound. A refusal is tried again within
/// it (a Service a moment from being programmed refuses), while what a policy drops runs out the bound.
pub async fn connect(host: &str, port: u16) -> Result<(), Refusal> {
    let until = tokio::time::Instant::now() + NETWORK_PROBE_CONNECT;
    loop {
        let left = until.saturating_duration_since(tokio::time::Instant::now());
        let refused = match tokio::time::timeout(left, TcpStream::connect((host, port))).await {
            Ok(Ok(_)) => {
                println!("reached {host}:{port}");
                return Ok(());
            }
            Ok(Err(error)) => format!("{host}:{port} is not reached: {error}"),
            Err(_) => return Err(Refusal::other(format!("{host}:{port} is not reached within {NETWORK_PROBE_CONNECT:?}"))),
        };
        if tokio::time::Instant::now() + AGAIN >= until {
            return Err(Refusal::other(refused));
        }
        tokio::time::sleep(AGAIN).await;
    }
}

/// How soon a refused connection is tried again.
const AGAIN: std::time::Duration = std::time::Duration::from_millis(250);

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_listener_is_reached_and_a_closed_port_is_not() {
        let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = free.local_addr().unwrap().port();
        drop(free);
        assert!(connect("127.0.0.1", port).await.is_err());
        tokio::spawn(listen(port));
        let mut reached = Err(Refusal::other("never tried"));
        for _ in 0..50 {
            reached = connect("127.0.0.1", port).await;
            if reached.is_ok() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        reached.unwrap();
    }
}
