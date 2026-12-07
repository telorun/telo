//! The engine, as this driver asks it: HTTP over its Unix socket. No Node twin.

use std::path::Path;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde_json::Value;
use telorun_http_transport::http::header::CONTENT_TYPE;
use telorun_http_transport::http::{Method, StatusCode};
use telorun_http_transport::{Body, Deadlines, HttpClient, IncomingBody, Request, Response};
use tokio::time::sleep;

use crate::bounds::{ENGINE_ANSWER_BYTES, ENGINE_EVENT_BYTES, ENGINE_IDLE};
use crate::machine::instances::EngineError;

/// The API this driver speaks, and the least an engine has to.
pub const API: &str = "1.45";

/// Between looks at whether a container that is being removed is gone.
const REMOVED_PAUSE: Duration = Duration::from_millis(100);
const REMOVED_TRIES: u32 = 100;

/// Why the engine did not do it.
#[derive(Debug, Clone)]
pub enum CallError {
    Unavailable(String),
    /// It answered that it will not: by which status, and why.
    Answered(StatusCode, String),
}

impl CallError {
    pub fn is(&self, status: StatusCode) -> bool {
        matches!(self, Self::Answered(of, _) if *of == status)
    }
}

impl From<CallError> for EngineError {
    fn from(error: CallError) -> Self {
        match error {
            CallError::Unavailable(why) => Self::Unavailable(why),
            CallError::Answered(status, why) if status.is_server_error() && why.contains("context deadline") => {
                Self::Unavailable(why)
            }
            CallError::Answered(_, why) => Self::Refused(why),
        }
    }
}

pub type Called<T> = Result<T, CallError>;

/// Something that is gone is as good as removed.
pub fn unless_gone(done: Called<()>) -> Called<()> {
    match done {
        Err(error) if error.is(StatusCode::NOT_FOUND) => Ok(()),
        done => done,
    }
}

#[derive(Clone)]
pub struct Engine(HttpClient);

impl Engine {
    pub fn at(socket: &Path) -> Self {
        Self(HttpClient::unix(socket))
    }

    async fn send(&self, request: Request<Body>, idle: Duration) -> Called<Response<IncomingBody>> {
        let deadlines = Deadlines { idle, ..Deadlines::default() };
        let answer = self.0.send(request, deadlines).await;
        let answer = answer.map_err(|error| CallError::Unavailable(error.message))?;
        let status = answer.status();
        if status.is_success() || status == StatusCode::NOT_MODIFIED {
            return Ok(answer);
        }
        let body = answer.into_body().read_to_end(ENGINE_ANSWER_BYTES).await.unwrap_or_default();
        let said: Value = serde_json::from_slice(&body).unwrap_or_default();
        let why = said["message"].as_str().map_or_else(|| format!("the engine answered {status}"), str::to_owned);
        Err(CallError::Answered(status, why))
    }

    fn request(method: Method, path: &str, versioned: bool, body: Option<&Value>) -> Called<Request<Body>> {
        let version = if versioned { format!("/v{API}") } else { String::new() };
        let mut request = Request::builder().method(method).uri(format!("http://engine{version}{path}"));
        let body = match body {
            Some(body) => {
                request = request.header(CONTENT_TYPE, "application/json");
                Body::from(body.to_string())
            }
            None => Body::empty(),
        };
        request.body(body).map_err(|error| CallError::Unavailable(error.to_string()))
    }

    async fn whole(answer: Response<IncomingBody>) -> Called<Vec<u8>> {
        let body = answer.into_body().read_to_end(ENGINE_ANSWER_BYTES).await;
        Ok(body.map_err(|error| CallError::Unavailable(error.message))?.to_vec())
    }

    pub async fn get<T: DeserializeOwned>(&self, path: &str) -> Called<T> {
        self.get_at(path, true).await
    }

    /// Of an engine whose API is not known yet.
    pub async fn get_unversioned<T: DeserializeOwned>(&self, path: &str) -> Called<T> {
        self.get_at(path, false).await
    }

    async fn get_at<T: DeserializeOwned>(&self, path: &str, versioned: bool) -> Called<T> {
        let answer = self.send(Self::request(Method::GET, path, versioned, None)?, ENGINE_IDLE).await?;
        let body = Self::whole(answer).await?;
        serde_json::from_slice(&body)
            .map_err(|error| CallError::Unavailable(format!("the engine's answer does not read: {error}")))
    }

    pub async fn post(&self, path: &str, body: Option<&Value>) -> Called<Vec<u8>> {
        self.post_within(path, body, ENGINE_IDLE).await
    }

    pub async fn post_within(&self, path: &str, body: Option<&Value>, idle: Duration) -> Called<Vec<u8>> {
        Self::whole(self.send(Self::request(Method::POST, path, true, body)?, idle).await?).await
    }

    pub async fn delete(&self, path: &str) -> Called<()> {
        let answer = self.send(Self::request(Method::DELETE, path, true, None)?, ENGINE_IDLE).await?;
        Self::whole(answer).await.map(drop)
    }

    /// Removes a container, and answers once it is gone: somebody else may be removing it already.
    pub async fn remove_container(&self, name: &str) -> Called<()> {
        for _ in 0..REMOVED_TRIES {
            match self.delete(&format!("/containers/{name}?force=1&v=1")).await {
                Ok(()) => return Ok(()),
                Err(error) if error.is(StatusCode::NOT_FOUND) => return Ok(()),
                Err(error) if error.is(StatusCode::CONFLICT) => sleep(REMOVED_PAUSE).await,
                Err(error) => return Err(error),
            }
        }
        Err(CallError::Unavailable("a container is not removed yet".to_owned()))
    }

    /// A body that is streamed to it.
    pub async fn load(&self, path: &str, body: Body, idle: Duration) -> Called<Vec<u8>> {
        let request = Request::builder().method(Method::POST).uri(format!("http://engine/v{API}{path}"));
        let request = request.header(CONTENT_TYPE, "application/x-tar").body(body);
        let request = request.map_err(|error| CallError::Unavailable(error.to_string()))?;
        Self::whole(self.send(request, idle).await?).await
    }

    /// An answer that goes on for as long as there is something to say.
    pub async fn stream(&self, path: &str, idle: Duration) -> Called<IncomingBody> {
        Ok(self.send(Self::request(Method::GET, path, true, None)?, idle).await?.into_body())
    }

    /// The same of a `POST` with nothing to send: an image's pull, as it goes.
    pub async fn post_stream(&self, path: &str, idle: Duration) -> Called<IncomingBody> {
        Ok(self.send(Self::request(Method::POST, path, true, None)?, idle).await?.into_body())
    }
}

/// Lines of a body, each within a bound.
pub struct Lines {
    body: IncomingBody,
    held: Vec<u8>,
}

impl Lines {
    pub fn of(body: IncomingBody) -> Self {
        Self { body, held: Vec::new() }
    }

    /// The next line; `None` once there is none, or one is longer than any of ours.
    pub async fn next(&mut self) -> Option<Vec<u8>> {
        loop {
            if let Some(end) = self.held.iter().position(|byte| *byte == b'\n') {
                let rest = self.held.split_off(end + 1);
                return Some(std::mem::replace(&mut self.held, rest));
            }
            if self.held.len() > ENGINE_EVENT_BYTES {
                return None;
            }
            match self.body.chunk().await {
                Ok(Some(chunk)) => self.held.extend_from_slice(&chunk),
                _ => return None,
            }
        }
    }
}

/// A value of a query, percent-encoded.
pub fn encoded(text: &str) -> String {
    url::form_urlencoded::byte_serialize(text.as_bytes()).collect()
}

/// A `filters` parameter.
pub fn filters(filters: &Value) -> String {
    encoded(&filters.to_string())
}
