//! A local channel between two programs of one machine: a Unix socket at a path; on Windows a loopback TCP port,
//! the path then a file holding the port and a secret, which the client sends as its first line. Whoever may
//! read the file may speak: it sits in the agent's own state directory, the access control list of which is the
//! agent's alone. No Node twin.

use std::io;
use std::path::Path;

#[cfg(unix)]
mod system {
    use super::*;
    use tokio::net::{UnixListener, UnixStream};

    pub type Stream = UnixStream;
    pub type Detached = std::os::unix::net::UnixStream;

    pub struct Listener(UnixListener);

    impl Listener {
        pub fn bind(path: &Path) -> io::Result<Self> {
            UnixListener::bind(path).map(Self)
        }

        pub async fn accept(&self) -> io::Result<Stream> {
            self.0.accept().await.map(|(stream, _)| stream)
        }
    }

    pub async fn connect(path: &Path) -> io::Result<Stream> {
        UnixStream::connect(path).await
    }
}

#[cfg(windows)]
mod system {
    use super::*;
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};
    use tokio::sync::Mutex;
    use tokio::task::JoinSet;
    use tokio::time::timeout;

    use crate::random::random_hex;

    pub type Stream = TcpStream;
    pub type Detached = std::net::TcpStream;

    /// The longest a connection takes to say who it is.
    const SECRET_WITHIN: Duration = Duration::from_secs(5);
    const SECRET_BYTES: usize = 64;
    /// The connections read at once for their secret: one that says nothing keeps no other waiting, and more
    /// wait in the system's backlog.
    const SAYING_AT_ONCE: usize = 16;

    pub struct Listener {
        listener: TcpListener,
        secret: String,
        /// Connections whose first line is being read, each on its own task.
        saying: Mutex<JoinSet<Option<TcpStream>>>,
    }

    impl Listener {
        /// Written to `path` once the port is bound, so a client that finds it finds a listener.
        pub fn bind(path: &Path) -> io::Result<Self> {
            let secret = random_hex::<16>().map_err(|refusal| io::Error::other(refusal.message))?;
            let std = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))?;
            std.set_nonblocking(true)?;
            let port = std.local_addr()?.port();
            crate::files::write_private(path, format!("{port} {secret}\n").as_bytes())?;
            Ok(Self { listener: TcpListener::from_std(std)?, secret, saying: Mutex::default() })
        }

        /// The first connection to say the secret within `SECRET_WITHIN`; one dropped while waiting keeps those
        /// being read for the next call.
        pub async fn accept(&self) -> io::Result<Stream> {
            let mut saying = self.saying.lock().await;
            loop {
                tokio::select! {
                    accepted = self.listener.accept(), if saying.len() < SAYING_AT_ONCE => {
                        let (mut stream, _) = accepted?;
                        let secret = self.secret.clone();
                        saying.spawn(async move {
                            matches!(timeout(SECRET_WITHIN, said(&secret, &mut stream)).await, Ok(Ok(true))).then_some(stream)
                        });
                    }
                    Some(read) = saying.join_next(), if !saying.is_empty() => {
                        if let Ok(Some(stream)) = read {
                            return Ok(stream);
                        }
                    }
                }
            }
        }
    }

    /// Reads the first line one byte at a time, so nothing of the client's request is read past it, and compares
    /// it with `secret` in constant time.
    async fn said(secret: &str, stream: &mut TcpStream) -> io::Result<bool> {
        let mut line = Vec::new();
        loop {
            let byte = stream.read_u8().await?;
            if byte == b'\n' {
                return Ok(aws_lc_rs::constant_time::verify_slices_are_equal(&line, secret.as_bytes()).is_ok());
            }
            line.push(byte);
            if line.len() > SECRET_BYTES {
                return Ok(false);
            }
        }
    }

    pub async fn connect(path: &Path) -> io::Result<Stream> {
        let text = std::fs::read_to_string(path)?;
        let (port, secret) = text
            .trim()
            .split_once(' ')
            .and_then(|(port, secret)| Some((port.parse::<u16>().ok()?, secret)))
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, format!("{} names no port", path.display())))?;
        let mut stream = TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port)).await?;
        stream.write_all(format!("{secret}\n").as_bytes()).await?;
        Ok(stream)
    }
}

/// The stream a connection is, and the same as a blocking handle that is passed on.
pub use system::{Detached, Stream};

/// Listens at a path.
pub struct Listener(system::Listener);

impl Listener {
    /// Binds `path`, which is not there before (on Windows, a file naming the port is made there).
    pub fn bind(path: &Path) -> io::Result<Self> {
        system::Listener::bind(path).map(Self)
    }

    /// The next connection that is allowed to speak.
    pub async fn accept(&self) -> io::Result<Stream> {
        self.0.accept().await
    }
}

/// Connects to a listener at `path`.
pub async fn connect(path: &Path) -> io::Result<Stream> {
    system::connect(path).await
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;

    #[tokio::test]
    async fn a_client_reaches_the_listener_at_the_path() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("handover.sock");
        let listener = Listener::bind(&path).unwrap();
        let server = tokio::spawn(async move {
            let mut stream = listener.accept().await.unwrap();
            let mut said = [0u8; 5];
            stream.read_exact(&mut said).await.unwrap();
            stream.write_all(&said).await.unwrap();
        });
        let mut client = connect(&path).await.unwrap();
        client.write_all(b"hello").await.unwrap();
        let mut back = [0u8; 5];
        client.read_exact(&mut back).await.unwrap();
        assert_eq!(&back, b"hello");
        server.await.unwrap();
    }

    /// A connection that never says its secret keeps none that does waiting behind it.
    #[cfg(windows)]
    #[tokio::test]
    async fn a_silent_connection_keeps_no_other_waiting() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("handover.sock");
        let listener = Listener::bind(&path).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        let port: u16 = text.split_whitespace().next().unwrap().parse().unwrap();
        let _silent = tokio::net::TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port)).await.unwrap();
        let mut wrong = tokio::net::TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port)).await.unwrap();
        wrong.write_all(b"not the secret\n").await.unwrap();
        let mut client = connect(&path).await.unwrap();
        client.write_all(b"x").await.unwrap();
        let mut accepted = tokio::time::timeout(std::time::Duration::from_secs(2), listener.accept()).await.unwrap().unwrap();
        let mut said = [0u8; 1];
        accepted.read_exact(&mut said).await.unwrap();
        assert_eq!(&said, b"x");
    }
}
