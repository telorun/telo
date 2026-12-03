//! A body on its way in: a client's response or a server's request. No Node twin.

use std::fmt;
use std::future::{poll_fn, Future};
use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::Duration;

use bytes::{Bytes, BytesMut};
use http_body::{Body as HttpBody, Frame, SizeHint};
use hyper::body::Incoming;
use tokio::time::{sleep_until, Instant, Sleep};

use crate::bounds::CHUNK_BYTES;
use crate::transport_error::{Deadline, TransportError, TransportFailure};

/// A body read from its connection as it is asked for, in pieces of at most [`CHUNK_BYTES`]. Dropping
/// it unread gives up what is left: an HTTP/1.1 connection is closed, an HTTP/2 stream reset.
pub struct IncomingBody {
    body: Incoming,
    /// What was read and not handed over yet.
    rest: Bytes,
    idle: Duration,
    overall: Option<Instant>,
    timer: Option<Pin<Box<Sleep>>>,
    read: u64,
    limit: Option<u64>,
    /// Called once the body was read whole; what it holds is dropped with the body otherwise.
    ended: Option<Box<dyn FnOnce() + Send>>,
    over: bool,
    failure: Option<TransportError>,
}

impl IncomingBody {
    pub(crate) fn new(body: Incoming, idle: Duration, overall: Option<Instant>) -> Self {
        let over = body.is_end_stream();
        Self {
            body,
            rest: Bytes::new(),
            idle,
            overall,
            timer: None,
            read: 0,
            limit: None,
            ended: None,
            over,
            failure: None,
        }
    }

    /// Do `ended` once the body was read whole.
    pub(crate) fn then(mut self, ended: impl FnOnce() + Send + 'static) -> Self {
        if self.over {
            ended();
        } else {
            self.ended = Some(Box::new(ended));
        }
        self
    }

    /// Refuse a body longer than `limit` bytes, as soon as its declared size or what was read says so.
    /// The least of the limits given holds.
    pub fn limited(mut self, limit: u64) -> Self {
        self.limit = Some(self.limit.map_or(limit, |held| held.min(limit)));
        self
    }

    /// What is left to read, where the peer declared the body's size.
    pub fn size(&self) -> Option<u64> {
        self.size_hint().exact()
    }

    /// The next bytes, or `None` once the body is whole.
    pub async fn chunk(&mut self) -> Result<Option<Bytes>, TransportError> {
        loop {
            match poll_fn(|cx| self.poll_piece(cx)).await {
                None => return Ok(None),
                Some(Err(error)) => return Err(error),
                Some(Ok(frame)) => {
                    if let Ok(bytes) = frame.into_data() {
                        return Ok(Some(bytes));
                    }
                }
            }
        }
    }

    /// The whole body, of at most `limit` bytes.
    pub async fn read_to_end(self, limit: u64) -> Result<Bytes, TransportError> {
        let mut body = self.limited(limit);
        let mut whole = BytesMut::new();
        while let Some(chunk) = body.chunk().await? {
            whole.extend_from_slice(&chunk);
        }
        Ok(whole.freeze())
    }

    fn poll_piece(&mut self, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, TransportError>>> {
        loop {
            if !self.rest.is_empty() {
                let piece = self.rest.split_to(self.rest.len().min(CHUNK_BYTES));
                return Poll::Ready(Some(Ok(Frame::data(piece))));
            }
            if let Some(failure) = &self.failure {
                return Poll::Ready(Some(Err(failure.clone())));
            }
            if self.over {
                return Poll::Ready(None);
            }
            if let Some(limit) = self.limit {
                if self.body.size_hint().lower().saturating_add(self.read) > limit {
                    return self.fail(too_large(limit));
                }
            }
            if self.overall.is_some_and(|overall| overall <= Instant::now()) {
                return self.fail(TransportError::timed_out(Deadline::Overall, "The body took too long."));
            }
            let frame = match Pin::new(&mut self.body).poll_frame(cx) {
                Poll::Pending => return self.poll_deadlines(cx),
                Poll::Ready(frame) => frame,
            };
            self.timer = None;
            match frame {
                None => self.end(),
                Some(Err(error)) => return self.fail(TransportError::exchange("Reading the body", &error)),
                Some(Ok(frame)) => {
                    let bytes = match frame.into_data() {
                        Ok(bytes) => bytes,
                        Err(trailers) => return Poll::Ready(Some(Ok(trailers))),
                    };
                    self.read += bytes.len() as u64;
                    if let Some(limit) = self.limit.filter(|limit| self.read > *limit) {
                        return self.fail(too_large(limit));
                    }
                    self.rest = bytes;
                    if self.body.is_end_stream() {
                        self.end();
                    }
                }
            }
        }
    }

    /// Nothing has arrived: wait no longer than allowed. A reader that does not ask is not timed.
    fn poll_deadlines(&mut self, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, TransportError>>> {
        let (idle, overall) = (self.idle, self.overall);
        let timer = self.timer.get_or_insert_with(|| {
            let idle = Instant::now() + idle;
            Box::pin(sleep_until(overall.map_or(idle, |overall| overall.min(idle))))
        });
        if timer.as_mut().poll(cx).is_pending() {
            return Poll::Pending;
        }
        self.fail(match overall {
            Some(overall) if overall <= Instant::now() => {
                TransportError::timed_out(Deadline::Overall, "The body took too long.")
            }
            _ => TransportError::timed_out(Deadline::Idle, "The body stopped arriving."),
        })
    }

    fn end(&mut self) {
        self.over = true;
        if let Some(ended) = self.ended.take() {
            ended();
        }
    }

    /// Final: every later read answers it again, and the connection is not kept.
    fn fail(&mut self, failure: TransportError) -> Poll<Option<Result<Frame<Bytes>, TransportError>>> {
        self.timer = None;
        self.ended = None;
        self.failure = Some(failure.clone());
        Poll::Ready(Some(Err(failure)))
    }
}

fn too_large(limit: u64) -> TransportError {
    TransportError::new(
        TransportFailure::BodyTooLarge { limit },
        format!("The body is larger than {limit} bytes."),
    )
}

impl fmt::Debug for IncomingBody {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("IncomingBody").field("read", &self.read).finish_non_exhaustive()
    }
}

impl HttpBody for IncomingBody {
    type Data = Bytes;
    type Error = TransportError;

    fn poll_frame(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, TransportError>>> {
        self.get_mut().poll_piece(cx)
    }

    fn is_end_stream(&self) -> bool {
        self.over && self.rest.is_empty() && self.failure.is_none()
    }

    fn size_hint(&self) -> SizeHint {
        let rest = self.rest.len() as u64;
        match self.body.size_hint().exact() {
            Some(left) => SizeHint::with_exact(left + rest),
            None => SizeHint::new(),
        }
    }
}
