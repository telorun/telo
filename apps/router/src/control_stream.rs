//! Carrying the control protocol: lines over a stream, one client at a time.

use std::fmt;
use std::io;
use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, Semaphore};

use crate::bounds::{CONTROL_MESSAGE_BYTES, TOKEN_BYTES, TOKEN_PENDING, TOKEN_WITHIN};
use crate::control::{hello, too_long, Conversation};
use crate::log::log;
use crate::routes::Routes;

/// Says `hello`, then answers every line until the client goes away. What it applied stays.
pub async fn converse<R, W>(reader: R, mut writer: W, routes: Arc<Routes>) -> io::Result<()>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let mut reader = BufReader::new(reader);
    let mut conversation = Conversation::new(&routes);
    said(&mut writer, &hello()).await?;
    let mut line = Vec::new();
    loop {
        let answer = match next_line(&mut reader, &mut line, CONTROL_MESSAGE_BYTES).await? {
            Line::End => return Ok(()),
            Line::TooLong => too_long(),
            Line::Whole => conversation.answer(&line),
        };
        said(&mut writer, &answer).await?;
    }
}

async fn said<W: AsyncWrite + Unpin>(writer: &mut W, line: &str) -> io::Result<()> {
    writer.write_all(line.as_bytes()).await?;
    writer.write_all(b"\n").await?;
    writer.flush().await
}

pub(crate) enum Line {
    /// In the buffer, its newline left out.
    Whole,
    /// Longer than allowed, and skipped up to its newline.
    TooLong,
    End,
}

/// The next line of at most `limit` bytes. A last line with no newline is a line.
pub(crate) async fn next_line<R: AsyncBufRead + Unpin>(
    reader: &mut R,
    line: &mut Vec<u8>,
    limit: usize,
) -> io::Result<Line> {
    line.clear();
    let mut skipping = false;
    loop {
        let buffered = reader.fill_buf().await?;
        if buffered.is_empty() {
            return Ok(match (skipping, line.is_empty()) {
                (true, _) => Line::TooLong,
                (false, true) => Line::End,
                (false, false) => Line::Whole,
            });
        }
        let (piece, ended) = match buffered.iter().position(|byte| *byte == b'\n') {
            Some(at) => (&buffered[..at], Some(at + 1)),
            None => (buffered, None),
        };
        if !skipping && line.len() + piece.len() > limit {
            skipping = true;
            line.clear();
        }
        if !skipping {
            line.extend_from_slice(piece);
        }
        let taken = ended.unwrap_or(buffered.len());
        reader.consume(taken);
        if ended.is_some() {
            return Ok(if skipping { Line::TooLong } else { Line::Whole });
        }
    }
}

/// The control stream on the process's stdin and stdout, for the one parent that started it.
pub(crate) async fn over_stdio(routes: Arc<Routes>) {
    match converse(tokio::io::stdin(), tokio::io::stdout(), routes).await {
        Ok(()) => log("the control stream on stdin ended; the table applied last stays in force"),
        Err(error) => log(&format!("the control stream on stdin failed: {error}; the table applied last stays in force")),
    }
}

/// The one control connection: ends when replaced, or when the router stops.
struct Current(Option<tokio::task::JoinHandle<()>>);

impl Drop for Current {
    fn drop(&mut self) {
        if let Some(task) = self.0.take() {
            task.abort();
        }
    }
}

/// The secret a TCP control client sends as its first line.
#[derive(Clone, PartialEq, Eq)]
pub struct Token(Box<[u8]>);

impl Token {
    /// A token of 1 to `TOKEN_BYTES` bytes with no line break.
    pub fn new(text: &str) -> Result<Self, String> {
        let bytes = text.as_bytes();
        if bytes.is_empty() || bytes.len() > TOKEN_BYTES || bytes.iter().any(|byte| matches!(byte, b'\n' | b'\r')) {
            return Err(format!("the control token is empty, longer than {TOKEN_BYTES} bytes or holds a line break"));
        }
        Ok(Self(bytes.into()))
    }

    /// Compares without stopping at the first difference.
    fn matches(&self, given: &[u8]) -> bool {
        let mut differs = self.0.len() ^ given.len();
        for at in 0..self.0.len().max(given.len()) {
            differs |= usize::from(self.0.get(at).copied().unwrap_or(0) ^ given.get(at).copied().unwrap_or(0));
        }
        std::hint::black_box(differs) == 0
    }
}

impl fmt::Debug for Token {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Token(..)")
    }
}

/// The first line of `stream`, read byte by byte so nothing after it is taken, and judged against `token`.
async fn authenticated(mut stream: TcpStream, token: &Token) -> io::Result<Option<TcpStream>> {
    let mut line = Vec::with_capacity(TOKEN_BYTES);
    loop {
        let byte = stream.read_u8().await?;
        if byte == b'\n' {
            break;
        }
        if line.len() == TOKEN_BYTES {
            return Ok(None);
        }
        line.push(byte);
    }
    Ok(token.matches(&line).then_some(stream))
}

/// The control stream on a TCP address: a client sends the token as its first line, anything else is closed
/// unread. Only an authenticated connection replaces the one before.
pub(crate) async fn over_tcp(listener: TcpListener, token: Token, routes: Arc<Routes>) {
    let token = Arc::new(token);
    let pending = Arc::new(Semaphore::new(TOKEN_PENDING));
    let (ready, mut arrivals) = mpsc::channel::<TcpStream>(TOKEN_PENDING);
    let mut current = Current(None);
    loop {
        tokio::select! {
            accepted = listener.accept() => match accepted {
                Ok((stream, _)) => {
                    let Ok(permit) = Arc::clone(&pending).try_acquire_owned() else {
                        log("a control connection is closed: too many wait to send their token");
                        continue;
                    };
                    let (token, ready) = (Arc::clone(&token), ready.clone());
                    tokio::spawn(async move {
                        let _permit = permit;
                        match tokio::time::timeout(TOKEN_WITHIN, authenticated(stream, &token)).await {
                            Ok(Ok(Some(stream))) => {
                                // Room for every pending connection, so this never waits.
                                let _ = ready.send(stream).await;
                            }
                            Ok(Ok(None)) => log("a control connection is closed: it sent no valid token"),
                            Ok(Err(error)) => log(&format!("a control connection is closed before its token: {error}")),
                            Err(_) => log("a control connection is closed: no token within its time"),
                        }
                    });
                }
                Err(error) => {
                    log(&format!("accepting a control connection failed: {error}"));
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            },
            Some(stream) = arrivals.recv() => {
                if current.0.is_some() {
                    log("a new control connection replaces the one before");
                }
                if let Err(error) = stream.set_nodelay(true) {
                    log(&format!("a control connection could not be set to send at once: {error}"));
                }
                let routes = Arc::clone(&routes);
                current = Current(Some(tokio::spawn(async move {
                    let (reader, writer) = stream.into_split();
                    if let Err(error) = converse(reader, writer, routes).await {
                        log(&format!("a control connection failed: {error}"));
                    }
                })));
            }
        }
    }
}

/// The control stream on a Unix socket: a new connection closes the one before.
#[cfg(unix)]
pub(crate) async fn over_socket(listener: tokio::net::UnixListener, routes: Arc<Routes>) {
    let mut current = Current(None);
    loop {
        let stream = match listener.accept().await {
            Ok((stream, _)) => stream,
            Err(error) => {
                log(&format!("accepting a control connection failed: {error}"));
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                continue;
            }
        };
        if current.0.is_some() {
            log("a new control connection replaces the one before");
        }
        let routes = Arc::clone(&routes);
        current = Current(Some(tokio::spawn(async move {
            let (reader, writer) = stream.into_split();
            if let Err(error) = converse(reader, writer, routes).await {
                log(&format!("a control connection failed: {error}"));
            }
        })));
    }
}
