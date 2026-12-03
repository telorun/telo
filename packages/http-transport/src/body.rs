//! A body on its way out: a client's request or a server's response. No Node twin.

use std::any::Any;
use std::fmt;
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Context, Poll};

use bytes::Bytes;
use http_body::{Body as HttpBody, Frame, SizeHint};
use tokio::sync::mpsc;
use tokio::time::Instant;

use crate::bounds::CHUNKS_IN_FLIGHT;

/// What fails a body from within; the connection carrying it is given up.
pub type BodyError = Box<dyn std::error::Error + Send + Sync>;

/// An outgoing body: nothing, bytes in hand, or a stream read as the peer takes it.
pub struct Body {
    content: Content,
    progress: Option<Arc<Progress>>,
    /// Dropped with the body.
    held: Option<Box<dyn Any + Send>>,
}

enum Content {
    Whole(Option<Bytes>),
    Channel { pieces: mpsc::Receiver<Piece>, left: Option<u64>, finished: bool },
    Streamed(Pin<Box<dyn HttpBody<Data = Bytes, Error = BodyError> + Send>>),
}

enum Piece {
    Data(Bytes),
    End,
    Failed(BodyError),
}

impl Body {
    pub fn empty() -> Self {
        Self::of(Content::Whole(None))
    }

    /// A stream of another's making, an [`IncomingBody`](crate::IncomingBody) among them.
    pub fn streamed<B>(body: B) -> Self
    where
        B: HttpBody<Data = Bytes> + Send + 'static,
        B::Error: Into<BodyError>,
    {
        Self::of(Content::Streamed(Box::pin(Streamed(Box::pin(body)))))
    }

    /// A body written as it is sent, of `size` bytes where that is known. At most
    /// [`CHUNKS_IN_FLIGHT`] pieces wait in it.
    pub fn channel(size: Option<u64>) -> (BodySender, Self) {
        let (sender, pieces) = mpsc::channel(CHUNKS_IN_FLIGHT);
        (BodySender(sender), Self::of(Content::Channel { pieces, left: size, finished: false }))
    }

    fn of(content: Content) -> Self {
        Self { content, progress: None, held: None }
    }

    pub(crate) fn is_empty(&self) -> bool {
        matches!(self.content, Content::Whole(None))
    }

    /// Note in `progress` every piece the connection takes.
    pub(crate) fn watched(mut self, progress: Arc<Progress>) -> Self {
        progress.note(self.is_end_stream());
        self.progress = Some(progress);
        self
    }

    pub(crate) fn holding(mut self, held: impl Any + Send) -> Self {
        self.held = Some(Box::new(held));
        self
    }
}

impl From<Bytes> for Body {
    fn from(bytes: Bytes) -> Self {
        Self::of(Content::Whole((!bytes.is_empty()).then_some(bytes)))
    }
}

impl From<Vec<u8>> for Body {
    fn from(bytes: Vec<u8>) -> Self {
        Bytes::from(bytes).into()
    }
}

impl From<String> for Body {
    fn from(text: String) -> Self {
        Bytes::from(text).into()
    }
}

impl fmt::Debug for Body {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self.content {
            Content::Whole(None) => "Body(empty)",
            Content::Whole(Some(_)) => "Body(whole)",
            Content::Channel { .. } | Content::Streamed(_) => "Body(streamed)",
        })
    }
}

impl HttpBody for Body {
    type Data = Bytes;
    type Error = BodyError;

    fn poll_frame(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, BodyError>>> {
        let this = self.get_mut();
        let polled = match &mut this.content {
            Content::Whole(bytes) => Poll::Ready(bytes.take().map(|bytes| Ok(Frame::data(bytes)))),
            Content::Channel { finished: true, .. } => Poll::Ready(None),
            Content::Channel { pieces, left, finished } => match pieces.poll_recv(cx) {
                Poll::Pending => Poll::Pending,
                Poll::Ready(piece) => {
                    let next = piece_taken(piece, left);
                    *finished = !matches!(next, Some(Ok(_)));
                    Poll::Ready(next)
                }
            },
            Content::Streamed(body) => body.as_mut().poll_frame(cx),
        };
        if let (Some(progress), Poll::Ready(frame)) = (&this.progress, &polled) {
            progress.note(frame.is_none() || this.is_end_stream());
        }
        polled
    }

    fn is_end_stream(&self) -> bool {
        match &self.content {
            Content::Whole(bytes) => bytes.is_none(),
            Content::Channel { left, finished, .. } => *finished || *left == Some(0),
            Content::Streamed(body) => body.is_end_stream(),
        }
    }

    fn size_hint(&self) -> SizeHint {
        match &self.content {
            Content::Whole(bytes) => SizeHint::with_exact(bytes.as_ref().map_or(0, |bytes| bytes.len() as u64)),
            Content::Channel { left: Some(left), .. } => SizeHint::with_exact(*left),
            Content::Channel { left: None, .. } => SizeHint::new(),
            Content::Streamed(body) => body.size_hint(),
        }
    }
}

fn piece_taken(piece: Option<Piece>, left: &mut Option<u64>) -> Option<Result<Frame<Bytes>, BodyError>> {
    match piece {
        Some(Piece::Data(bytes)) => {
            if let Some(left) = left {
                match left.checked_sub(bytes.len() as u64) {
                    Some(rest) => *left = rest,
                    None => return Some(Err("the body is longer than its size".into())),
                }
            }
            Some(Ok(Frame::data(bytes)))
        }
        Some(Piece::End) => match left {
            Some(1..) => Some(Err("the body is shorter than its size".into())),
            _ => None,
        },
        Some(Piece::Failed(error)) => Some(Err(error)),
        None => Some(Err("the body was given up before its end".into())),
    }
}

/// Writes a [`Body::channel`]. One dropped before [`finish`](Self::finish) fails the body instead of
/// ending it, so what was cut short never reads as whole.
#[derive(Debug)]
pub struct BodySender(mpsc::Sender<Piece>);

impl BodySender {
    /// Waits until there is room. `false` once nobody reads the body any more.
    pub async fn send(&mut self, piece: impl Into<Bytes>) -> bool {
        let piece = piece.into();
        piece.is_empty() || self.0.send(Piece::Data(piece)).await.is_ok()
    }

    /// The body is whole.
    pub async fn finish(self) {
        // One whose size was known is read no further than that.
        let _ = self.0.send(Piece::End).await;
    }

    /// The body failed.
    pub async fn fail(self, error: impl Into<BodyError>) {
        // Nobody left to tell is nobody left to mislead.
        let _ = self.0.send(Piece::Failed(error.into())).await;
    }
}

impl fmt::Debug for Piece {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Data(_) => "Data",
            Self::End => "End",
            Self::Failed(_) => "Failed",
        })
    }
}

/// A body of any error, as one of [`BodyError`].
struct Streamed<B>(Pin<Box<B>>);

impl<B> HttpBody for Streamed<B>
where
    B: HttpBody<Data = Bytes>,
    B::Error: Into<BodyError>,
{
    type Data = Bytes;
    type Error = BodyError;

    fn poll_frame(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, BodyError>>> {
        self.get_mut().0.as_mut().poll_frame(cx).map_err(Into::into)
    }

    fn is_end_stream(&self) -> bool {
        self.0.is_end_stream()
    }

    fn size_hint(&self) -> SizeHint {
        self.0.size_hint()
    }
}

/// When a body last moved, and whether it was read to its end.
#[derive(Debug)]
pub(crate) struct Progress(Mutex<(Instant, bool)>);

impl Progress {
    pub(crate) fn new() -> Self {
        Self(Mutex::new((Instant::now(), false)))
    }

    fn state(&self) -> MutexGuard<'_, (Instant, bool)> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn note(&self, ended: bool) {
        *self.state() = (Instant::now(), ended);
    }

    pub(crate) fn last(&self) -> Instant {
        self.state().0
    }

    pub(crate) fn ended(&self) -> bool {
        self.state().1
    }
}
