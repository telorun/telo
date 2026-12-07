//! A request as it arrived, and the answer it is given. No Node twin.

use std::pin::Pin;
use std::task::{Context, Poll};

use bytes::Bytes;
use http_body::{Body as HttpBody, Frame, SizeHint};
use serde::Serialize;
use telorun_deploy_protocol::PROBLEM_MEDIA_TYPE;
use telorun_http_transport::http::header::{
    HeaderName, HeaderValue, CACHE_CONTROL, CONTENT_TYPE, RETRY_AFTER, WWW_AUTHENTICATE,
};
use telorun_http_transport::http::{request, HeaderMap, StatusCode};
use telorun_http_transport::{Body, BodyError, IncomingBody, Response, TransportFailure};
use url::form_urlencoded;

use super::refusal::Refusal;
use crate::error::Failure;
use crate::identity::caller::Origin;

pub struct Incoming {
    pub head: request::Parts,
    pub body: IncomingBody,
    pub origin: Origin,
}

impl Incoming {
    pub fn header(&self, name: &str) -> Option<&str> {
        header(&self.head.headers, name)
    }

    /// The decoded query, in order.
    pub fn query(&self) -> Vec<(String, String)> {
        let query = self.head.uri.query().unwrap_or("");
        form_urlencoded::parse(query.as_bytes()).map(|(name, value)| (name.into_owned(), value.into_owned())).collect()
    }
}

pub fn header<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name)?.to_str().ok()
}

/// What a route asks a client without a credential for: the challenges of the route's own schemes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Challenge {
    /// A token, sent as it is.
    Bearer,
    /// A deploy token, or an access token bound to a DPoP proof: the deploy generation.
    BearerOrDpop,
    /// A user name and a password: an agent's id and secret, or a token under any other name.
    Basic,
    /// An account's access token bound to a DPoP proof alone: the runner protocol, where no deploy token holds a
    /// session.
    Dpop,
}

impl Challenge {
    pub fn header(self) -> &'static str {
        match self {
            Self::Bearer => "Bearer realm=\"telo-deploy\"",
            Self::BearerOrDpop => "Bearer realm=\"telo-deploy\", DPoP algs=\"ES256\"",
            Self::Basic => "Basic realm=\"telo-deploy\"",
            Self::Dpop => "DPoP algs=\"ES256\"",
        }
    }
}

/// What an answer is sent with.
pub struct Outgoing {
    pub status: u16,
    pub headers: Vec<(HeaderName, String)>,
    pub body: Body,
}

impl Outgoing {
    pub fn empty(status: u16) -> Self {
        Self { status, headers: Vec::new(), body: Body::empty() }
    }

    pub fn json(status: u16, value: &impl Serialize) -> Result<Self, Failure> {
        Ok(Self::empty(status).header(CONTENT_TYPE, "application/json").body(serde_json::to_vec(value)?))
    }

    /// A refusal; a 401 carries the challenge of the route it answers.
    pub fn refusal(refusal: &Refusal, challenge: Challenge) -> Self {
        let body = serde_json::to_vec(refusal.document()).unwrap_or_default();
        let mut answer = Self::empty(refusal.status_code()).header(CONTENT_TYPE, PROBLEM_MEDIA_TYPE).body(body);
        if answer.status == 401 {
            answer = answer.header(WWW_AUTHENTICATE, refusal.challenge_given().unwrap_or(challenge.header()));
        }
        for (name, value) in refusal.headers() {
            answer = answer.header(HeaderName::from_static(name), value.clone());
        }
        if let Some(seconds) = refusal.retry_after() {
            answer = answer.header(RETRY_AFTER, seconds.to_string());
        }
        answer
    }

    pub fn header(mut self, name: HeaderName, value: impl Into<String>) -> Self {
        self.headers.push((name, value.into()));
        self
    }

    pub fn body(mut self, body: impl Into<Body>) -> Self {
        self.body = body.into();
        self
    }

    /// As it is sent: nothing here is kept by anything between.
    pub fn into_response(self) -> Response<Body> {
        let mut response = Response::new(self.body);
        *response.status_mut() = StatusCode::from_u16(self.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        let headers = response.headers_mut();
        headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
        for (name, value) in self.headers {
            // Every value is a word, a number or a digest of this program's own.
            if let Ok(value) = HeaderValue::from_str(&value) {
                headers.insert(name, value);
            }
        }
        response
    }
}

/// A body that keeps something until it was sent, or given up.
pub fn held(body: Body, kept: impl Send + Unpin + 'static) -> Body {
    Body::streamed(Held { body, _kept: kept })
}

struct Held<K> {
    body: Body,
    _kept: K,
}

impl<K: Unpin> HttpBody for Held<K> {
    type Data = Bytes;
    type Error = BodyError;

    fn poll_frame(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, BodyError>>> {
        Pin::new(&mut self.body).poll_frame(cx)
    }

    fn is_end_stream(&self) -> bool {
        self.body.is_end_stream()
    }

    fn size_hint(&self) -> SizeHint {
        self.body.size_hint()
    }
}

/// How a body that could not be read is refused.
pub fn body_failure(failure: TransportFailure, limit: u64) -> Refusal {
    match failure {
        TransportFailure::BodyTooLarge { .. } => {
            Refusal::malformed("/body", &format!("The body is larger than {limit} bytes."))
        }
        _ => Refusal::malformed("/body", "The body was cut off."),
    }
}
