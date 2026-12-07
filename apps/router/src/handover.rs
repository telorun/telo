//! Handing the listening socket to a successor, make before break. Unix only: a router elsewhere is never
//! replaced while it runs.
//!
//! The successor connects to the predecessor's handover socket and is sent the listening socket itself
//! (SCM_RIGHTS, beside one byte) and then the table, as one line. Both now accept from the one queue the
//! socket has, so no connection is refused. Once it serves, the successor says `accepting`; only then does
//! the predecessor stop accepting and drain. A successor that ends before saying so changes nothing.

use std::io::{self, IoSlice, IoSliceMut};
use std::mem::MaybeUninit;
use std::os::fd::{AsFd, OwnedFd};
use std::path::Path;
use std::sync::Arc;

use rustix::io::{fcntl_setfd, FdFlags};
use rustix::net::{
    recvmsg, sendmsg, RecvAncillaryBuffer, RecvAncillaryMessage, RecvFlags, ReturnFlags, SendAncillaryBuffer,
    SendAncillaryMessage, SendFlags,
};
use serde_json::{json, Value};
use tokio::io::{AsyncWriteExt, BufReader, Interest};
use tokio::net::{UnixListener, UnixStream};

use crate::bounds::HANDOVER_MESSAGE_BYTES;
use crate::control::handed_routes;
use crate::control_stream::{next_line, Line};
use crate::faults::Faults;
use crate::listen::{Bound, Listen};
use crate::log::log;
use crate::routes::{Route, Routes};

const ACCEPTING: &[u8] = b"accepting";

/// What a successor was handed.
pub(crate) struct Taken {
    pub(crate) bound: Bound,
    pub(crate) revision: Option<u64>,
    pub(crate) routes: Vec<Route>,
    pub(crate) predecessor: Predecessor,
}

/// The router taken over, told `accepting` once this one serves.
pub(crate) struct Predecessor(UnixStream);

impl Predecessor {
    pub(crate) async fn acknowledge(mut self) -> io::Result<()> {
        self.0.write_all(ACCEPTING).await?;
        self.0.write_all(b"\n").await?;
        self.0.flush().await
    }
}

/// Takes the listening socket `listen` names from the router whose handover socket is `from`; `None` where
/// nothing answers there (no socket, or one nobody listens on), so there is nobody to take it from.
pub(crate) async fn take_over(from: &Path, listen: &Listen) -> Result<Option<Taken>, String> {
    let failed = |doing: &str, error: io::Error| format!("{doing} {} failed: {error}", from.display());
    let mut predecessor = match UnixStream::connect(from).await {
        Ok(predecessor) => predecessor,
        Err(error) if matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused) => {
            return Ok(None);
        }
        Err(error) => return Err(failed("Connecting to", error)),
    };
    let socket = predecessor
        .async_io(Interest::READABLE, || received(&predecessor))
        .await
        .map_err(|error| failed("Taking the listener from", error))?;
    let bound = match listen {
        Listen::Tcp(_) | Listen::Port(_) => Bound::Tcp(std::net::TcpListener::from(socket)),
        Listen::Unix(_) => Bound::Unix(std::os::unix::net::UnixListener::from(socket)),
    };
    if !bound.is(listen).map_err(|error| failed("Reading the listener from", error))? {
        return Err(format!("The router at {} listens elsewhere than {listen}.", from.display()));
    }
    bound.nonblocking().map_err(|error| failed("Taking the listener from", error))?;
    let mut line = Vec::new();
    let read = next_line(&mut BufReader::new(&mut predecessor), &mut line, HANDOVER_MESSAGE_BYTES).await;
    match read.map_err(|error| failed("Reading the table from", error))? {
        Line::Whole => {}
        Line::TooLong | Line::End => return Err(format!("The router at {} sent no table.", from.display())),
    }
    let (revision, routes) =
        handed_routes(&line).map_err(|why| format!("The table from {} is refused: {why}", from.display()))?;
    Ok(Some(Taken { bound, revision, routes, predecessor: Predecessor(predecessor) }))
}

/// The one descriptor sent beside the first byte.
fn received(stream: &UnixStream) -> io::Result<OwnedFd> {
    let mut mark = [0; 1];
    let mut space = [MaybeUninit::uninit(); rustix::cmsg_space!(ScmRights(1))];
    let mut control = RecvAncillaryBuffer::new(&mut space);
    let got = recvmsg(stream, &mut [IoSliceMut::new(&mut mark)], &mut control, RecvFlags::empty())?;
    if got.bytes == 0 {
        return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "it closed the connection"));
    }
    let mut sockets: Vec<OwnedFd> = Vec::new();
    for message in control.drain() {
        if let RecvAncillaryMessage::ScmRights(fds) = message {
            sockets.extend(fds);
        }
    }
    if got.flags.contains(ReturnFlags::CTRUNC) || sockets.len() != 1 {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "it sent no single socket"));
    }
    let socket = sockets.remove(0);
    fcntl_setfd(&socket, FdFlags::CLOEXEC)?;
    Ok(socket)
}

/// Serves the handover socket until a successor took over: `Ok` then, or the fault point reached.
pub(crate) async fn hand_over(
    listener: UnixListener,
    source: Bound,
    routes: Arc<Routes>,
    faults: Faults,
) -> Result<(), &'static str> {
    loop {
        let mut successor = match listener.accept().await {
            Ok((successor, _)) => successor,
            Err(error) => {
                log(&format!("accepting a successor failed: {error}"));
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                continue;
            }
        };
        if let Err(error) = offer(&mut successor, &source, &routes).await {
            log(&format!("handing the listener to a successor failed: {error}; this router goes on serving"));
            continue;
        }
        if faults.dies("handover.sent") {
            return Err("handover.sent");
        }
        let mut line = Vec::new();
        let said = next_line(&mut BufReader::new(&mut successor), &mut line, ACCEPTING.len()).await;
        match said {
            Ok(Line::Whole) if line == ACCEPTING => {
                if faults.dies("handover.acknowledged") {
                    return Err("handover.acknowledged");
                }
                return Ok(());
            }
            Ok(_) => log("a successor ended before it served; this router goes on serving"),
            Err(error) => log(&format!("a successor failed before it served: {error}; this router goes on serving")),
        }
    }
}

async fn offer(successor: &mut UnixStream, source: &Bound, routes: &Routes) -> io::Result<()> {
    let sent = successor.async_io(Interest::WRITABLE, || {
        let sockets = [source.as_fd()];
        let mut space = [MaybeUninit::uninit(); rustix::cmsg_space!(ScmRights(1))];
        let mut control = SendAncillaryBuffer::new(&mut space);
        control.push(SendAncillaryMessage::ScmRights(&sockets));
        Ok(sendmsg(&*successor, &[IoSlice::new(b"L")], &mut control, SendFlags::empty())?)
    });
    if sent.await? != 1 {
        return Err(io::Error::new(io::ErrorKind::WriteZero, "the listener was not sent"));
    }
    let (revision, routes) = routes.snapshot();
    let routes: Vec<Value> = routes
        .iter()
        .map(|route| json!({ "host": route.host, "upstream": route.upstream.to_string() }))
        .collect();
    let mut message = json!({ "revision": revision, "routes": routes }).to_string();
    message.push('\n');
    successor.write_all(message.as_bytes()).await?;
    successor.flush().await
}
