//! The control plane, as this agent asks it. No Node twin.

use std::cell::RefCell;
use std::path::PathBuf;
use std::time::{Duration, SystemTime};

use serde::Serialize;
use telo_agent_protocol::bounds::{ANSWER_BYTES, DESIRED_BYTES, DESIRED_HOLD, VOLUME_COPY_HOLD};
use telo_agent_protocol::{
    agent_authorization, agent_url, content_digest, frozen_url, parse_content_digest, read_build_stored,
    read_closure_stored, read_desired, read_enroll_response, BuildStored, ARCHIVE_DIGEST_HEADER, read_log_batch_response, read_observed_response, AgentRequestId, ClosureStored, Desired,
    EnrollRequest, EnrollResponse, FrozenRequestId, LogBatch, LogBatchResponse, Observed, ObservedResponse, ShapeError,
    Successor, SUCCESSOR_MEMBER,
    CLOSURE_DIGEST_HEADER, CLOSURE_MEDIA_TYPE, CONTENT_DIGEST_HEADER, FENCING_TOKEN_HEADER, VOLUME_COPY_MEDIA_TYPE,
};
use telorun_application_archive::APPLICATION_ARCHIVE_MEDIA_TYPE;
use telorun_deploy_protocol::{is_retryable, parse_problem, retry_after};
use telorun_http_transport::http::header::{AUTHORIZATION, CONTENT_TYPE, RANGE, RETRY_AFTER};
use telorun_http_transport::http::{self, HeaderMap, StatusCode};
use telorun_http_transport::{Body, Deadlines, HttpClient, IncomingBody, Request, Response, TransportError};
use url::Url;

use crate::bounds::{FIRST_PAUSE, IMAGE_IDLE, LONGEST_PAUSE, POLL_IDLE, UPLOAD_IDLE};
use crate::config::{LocalControlPlane, Upstream};
use crate::outbound::Trust;

/// Why a request came to nothing.
#[derive(Debug, Clone)]
pub enum CallError {
    /// The credential is not one, any more.
    Unauthorized,
    Refused {
        status: u16,
        code: String,
        detail: String,
        retry_after: Option<Duration>,
    },
    /// Nothing answered, or what did is no control plane.
    Unreachable(String),
    /// The control plane serves no generation this agent speaks, and names the release that does.
    Superseded(Successor),
}

impl std::fmt::Display for CallError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unauthorized => f.write_str("the control plane knows this agent no more"),
            Self::Refused { status, code, detail, .. } => write!(f, "{status} {code}: {detail}"),
            Self::Unreachable(why) => f.write_str(why),
            Self::Superseded(release) => {
                write!(f, "the control plane serves another generation of the agent protocol, of release {}", release.version)
            }
        }
    }
}

impl CallError {
    /// Whether it may be sent again, and after how long at least where the answer says.
    pub fn again(&self) -> Option<Option<Duration>> {
        match self {
            Self::Unauthorized => None,
            Self::Refused { status, retry_after, .. } => is_retryable(*status).then_some(*retry_after),
            Self::Unreachable(_) => Some(None),
            Self::Superseded(_) => None,
        }
    }

    pub fn code(&self) -> Option<&str> {
        match self {
            Self::Refused { code, .. } => Some(code),
            _ => None,
        }
    }
}

impl From<TransportError> for CallError {
    fn from(error: TransportError) -> Self {
        Self::Unreachable(error.message)
    }
}

impl From<ShapeError> for CallError {
    fn from(error: ShapeError) -> Self {
        Self::Unreachable(error.to_string())
    }
}

/// Pauses that grow, until something works.
#[derive(Debug, Default)]
pub struct Backoff(u32);

impl Backoff {
    pub fn next(&mut self, asked: Option<Duration>) -> Duration {
        let grown = FIRST_PAUSE.saturating_mul(1 << self.0.min(10)).min(LONGEST_PAUSE);
        self.0 += 1;
        asked.unwrap_or(grown).max(grown)
    }

    pub fn reset(&mut self) {
        self.0 = 0;
    }
}

/// How it is reached: at the upstream of this machine's own control plane where the configuration names one,
/// otherwise at its address.
pub fn connector(local: Option<&LocalControlPlane>, trust: &Trust) -> Result<HttpClient, CallError> {
    match local.map(|local| &local.upstream) {
        #[cfg(unix)]
        Some(Upstream::Socket(socket)) => Ok(HttpClient::unix(socket.clone())),
        #[cfg(not(unix))]
        Some(Upstream::Socket(socket)) => Err(CallError::Unreachable(format!(
            "{}: a control plane on this machine is reached over a Unix socket, which this platform has none of",
            socket.display()
        ))),
        Some(Upstream::Http { host, port }) => Ok(HttpClient::plain(host.clone(), *port)),
        None => Ok(trust.client()?),
    }
}

/// Enrolls with a token, once.
pub async fn enroll(
    http: &HttpClient,
    address: &str,
    token: &str,
    request: &EnrollRequest,
) -> Result<EnrollResponse, CallError> {
    let url = url_of(address, AgentRequestId::Enroll, &[], &[])?;
    let sent = http::Request::post(url).header(AUTHORIZATION, format!("Bearer {token}"));
    let answer = http.send(json(sent, request)?, Deadlines::default()).await?;
    let (_, body) = whole(answer, ANSWER_BYTES as u64).await?;
    Ok(read_enroll_response(&body)?)
}

/// What became of a chunk of a volume copy that was sent.
#[derive(Debug, PartialEq, Eq)]
pub enum ChunkPut {
    Stored,
    /// Not the number that comes next: the highest the control plane stored.
    Highest(u64),
}

/// What asking for a chunk of a volume copy brought.
pub enum ChunkGot {
    /// Its bytes, and the SHA-256 they are to be.
    Chunk(IncomingBody, [u8; 32]),
    /// Not stored yet.
    NotYet,
    /// Not stored, and never will be: the number to ask for instead.
    Next(u64),
}

/// The control plane of one enrollment.
pub struct ControlPlane {
    address: String,
    authorization: String,
    http: RefCell<HttpClient>,
}

/// What a transfer brings: its bytes from an offset on.
pub struct Transfer {
    pub body: IncomingBody,
    /// Whether what was had already is being continued; otherwise it begins anew.
    pub resumed: bool,
}

impl ControlPlane {
    pub fn new(address: &str, agent_id: &str, secret: &str, http: HttpClient) -> Self {
        Self {
            address: address.to_owned(),
            authorization: agent_authorization(agent_id, secret),
            http: RefCell::new(http),
        }
    }

    /// Asked with a token of the agent's as `Bearer`, at a relay of the agent's that adds the agent's own
    /// credential: a cluster's copy Job.
    pub fn bearer(address: &str, token: &str, http: HttpClient) -> Self {
        Self { address: address.to_owned(), authorization: format!("Bearer {token}"), http: RefCell::new(http) }
    }

    pub fn address(&self) -> &str {
        &self.address
    }

    /// Asked through `http` from now on.
    pub fn replace(&self, http: HttpClient) {
        *self.http.borrow_mut() = http;
    }

    pub fn client(&self) -> HttpClient {
        self.http.borrow().clone()
    }

    /// `Authorization` of every request of this agent.
    pub fn authorization(&self) -> String {
        self.authorization.clone()
    }

    /// The origin its registry and its sources are served at.
    pub fn origin(&self) -> String {
        Url::parse(&self.address).map_or_else(|_| self.address.clone(), |url| url.origin().ascii_serialization())
    }

    fn request(
        &self,
        method: &str,
        id: AgentRequestId,
        parameters: &[(&str, &str)],
        query: &[(&str, &str)],
    ) -> Result<http::request::Builder, CallError> {
        let url = url_of(&self.address, id, parameters, query)?;
        Ok(http::Request::builder().method(method).uri(url).header(AUTHORIZATION, self.authorization()))
    }

    async fn send(&self, request: Request<Body>, deadlines: Deadlines) -> Result<Response<IncomingBody>, CallError> {
        let http = self.client();
        Ok(http.send(request, deadlines).await?)
    }

    /// The desired state, held until it is another than `after`; `None` while it is not.
    pub async fn desired(&self, after: Option<&str>) -> Result<Option<Desired>, CallError> {
        let query: Vec<_> = after.iter().map(|after| ("after", *after)).collect();
        let request = built(self.request("GET", AgentRequestId::Desired, &[], &query)?, Body::empty())?;
        let deadlines = Deadlines { idle: DESIRED_HOLD + POLL_IDLE, ..Deadlines::default() };
        let (status, body) = whole(self.send(request, deadlines).await?, DESIRED_BYTES as u64).await?;
        if status == StatusCode::NO_CONTENT {
            return Ok(None);
        }
        Ok(Some(read_desired(&body)?))
    }

    pub async fn observed(&self, observed: &Observed) -> Result<ObservedResponse, CallError> {
        let request = json(self.request("POST", AgentRequestId::Observed, &[], &[])?, observed)?;
        let (_, body) = whole(self.send(request, Deadlines::default()).await?, ANSWER_BYTES as u64).await?;
        Ok(read_observed_response(&body)?)
    }

    pub async fn log_batch(&self, batch: &LogBatch) -> Result<LogBatchResponse, CallError> {
        let request = json(self.request("POST", AgentRequestId::LogBatches, &[], &[])?, batch)?;
        let (_, body) = whole(self.send(request, Deadlines::default()).await?, ANSWER_BYTES as u64).await?;
        Ok(read_log_batch_response(&body)?)
    }

    pub async fn archive(&self, digest: &str, offset: u64) -> Result<Transfer, CallError> {
        self.transfer(AgentRequestId::GetArchive, ("digest", digest), offset).await
    }

    pub async fn closure(&self, key: &str, offset: u64) -> Result<Transfer, CallError> {
        self.transfer(AgentRequestId::GetClosure, ("key", key), offset).await
    }

    async fn transfer(&self, id: AgentRequestId, named: (&str, &str), offset: u64) -> Result<Transfer, CallError> {
        let mut request = self.request("GET", id, &[named], &[])?;
        if offset > 0 {
            request = request.header(RANGE, format!("bytes={offset}-"));
        }
        let answer = self.send(built(request, Body::empty())?, Deadlines::default()).await?;
        match answer.status() {
            StatusCode::OK => Ok(Transfer { body: answer.into_body(), resumed: false }),
            StatusCode::PARTIAL_CONTENT => Ok(Transfer { body: answer.into_body(), resumed: true }),
            _ => Err(whole(answer, ANSWER_BYTES as u64).await.err().unwrap_or_else(unexpected)),
        }
    }

    /// A file of the control plane's own release, from the route outside every generation.
    pub async fn download(&self, file: &str) -> Result<IncomingBody, CallError> {
        let url = frozen_url(&self.address, FrozenRequestId::Download, &[("file", file)])
            .map_err(|error| CallError::Unreachable(error.to_string()))?;
        let request = http::Request::builder().method("GET").uri(url).header(AUTHORIZATION, self.authorization());
        let deadlines = Deadlines { idle: IMAGE_IDLE, ..Deadlines::default() };
        let answer = self.send(built(request, Body::empty())?, deadlines).await?;
        match answer.status() {
            StatusCode::OK => Ok(answer.into_body()),
            _ => Err(whole(answer, ANSWER_BYTES as u64).await.err().unwrap_or_else(unexpected)),
        }
    }

    /// A preparation's closure under its fencing token; without one, a closure the control plane marks missing.
    pub async fn store_closure(
        &self,
        key: &str,
        fencing_token: Option<u64>,
        digest: &str,
        body: Body,
    ) -> Result<ClosureStored, CallError> {
        let mut request = self
            .request("PUT", AgentRequestId::PutClosure, &[("key", key)], &[])?
            .header(CONTENT_TYPE, CLOSURE_MEDIA_TYPE)
            .header(CLOSURE_DIGEST_HEADER, digest);
        if let Some(token) = fencing_token {
            request = request.header(FENCING_TOKEN_HEADER, token);
        }
        let deadlines = Deadlines { idle: UPLOAD_IDLE, ..Deadlines::default() };
        let (_, body) = whole(self.send(built(request, body)?, deadlines).await?, ANSWER_BYTES as u64).await?;
        Ok(read_closure_stored(&body)?)
    }

    /// The application archive a source preparation built, under its fencing token.
    pub async fn store_build(
        &self,
        key: &str,
        fencing_token: u64,
        digest: &str,
        body: Body,
    ) -> Result<BuildStored, CallError> {
        let request = self
            .request("PUT", AgentRequestId::PutBuild, &[("key", key)], &[])?
            .header(CONTENT_TYPE, APPLICATION_ARCHIVE_MEDIA_TYPE)
            .header(ARCHIVE_DIGEST_HEADER, digest)
            .header(FENCING_TOKEN_HEADER, fencing_token);
        let deadlines = Deadlines { idle: UPLOAD_IDLE, ..Deadlines::default() };
        let (_, body) = whole(self.send(built(request, body)?, deadlines).await?, ANSWER_BYTES as u64).await?;
        Ok(read_build_stored(&body)?)
    }

    /// Sends chunk `n` of a volume copy, whose bytes have the SHA-256 `digest`.
    pub async fn put_chunk(&self, copy: &str, n: u64, digest: &[u8; 32], body: Body) -> Result<ChunkPut, CallError> {
        let number = n.to_string();
        let request = self
            .request("PUT", AgentRequestId::PutVolumeCopyChunk, &[("copy", copy), ("n", &number)], &[])?
            .header(CONTENT_TYPE, VOLUME_COPY_MEDIA_TYPE)
            .header(CONTENT_DIGEST_HEADER, content_digest(digest));
        let deadlines = Deadlines { idle: UPLOAD_IDLE, ..Deadlines::default() };
        match whole_or_current(self.send(built(request, body)?, deadlines).await?).await? {
            Ok(_) => Ok(ChunkPut::Stored),
            Err(highest) => Ok(ChunkPut::Highest(highest)),
        }
    }

    /// Chunk `n` of a volume copy, held until it is stored or the control plane lets go.
    pub async fn get_chunk(&self, copy: &str, n: u64) -> Result<ChunkGot, CallError> {
        let number = n.to_string();
        let request =
            self.request("GET", AgentRequestId::GetVolumeCopyChunk, &[("copy", copy), ("n", &number)], &[])?;
        let deadlines = Deadlines { idle: VOLUME_COPY_HOLD + POLL_IDLE, ..Deadlines::default() };
        let answer = self.send(built(request, Body::empty())?, deadlines).await?;
        match answer.status() {
            StatusCode::OK => {
                let digest = parse_content_digest(text(answer.headers(), &CONTENT_DIGEST))
                    .ok_or_else(|| CallError::Unreachable("a chunk came with no SHA-256 of it".to_owned()))?;
                Ok(ChunkGot::Chunk(answer.into_body(), digest))
            }
            StatusCode::NO_CONTENT => Ok(ChunkGot::NotYet),
            _ => match whole_or_current(answer).await? {
                Ok(_) => Err(unexpected()),
                Err(next) => Ok(ChunkGot::Next(next)),
            },
        }
    }
}

const CONTENT_DIGEST: http::HeaderName = http::HeaderName::from_static(CONTENT_DIGEST_HEADER);

/// An answer as [`whole`] reads it, but a 412 that names where its copy is: that number.
async fn whole_or_current(answer: Response<IncomingBody>) -> Result<Result<StatusCode, u64>, CallError> {
    if answer.status() != StatusCode::PRECONDITION_FAILED {
        return whole(answer, ANSWER_BYTES as u64).await.map(|(status, _)| Ok(status));
    }
    let (head, body) = answer.into_parts();
    let body = body.read_to_end(ANSWER_BYTES as u64).await?;
    let problem = parse_problem(412, text(&head.headers, &CONTENT_TYPE), &body);
    let current = problem.as_ref().and_then(|problem| problem.extensions.get("currentVersion")?.as_u64());
    match (problem, current) {
        (_, Some(current)) => Ok(Err(current)),
        (Some(document), None) => Err(CallError::Refused {
            status: 412,
            code: document.problem.code.clone(),
            detail: said(document.problem),
            retry_after: None,
        }),
        (None, None) => Err(unexpected()),
    }
}

fn url_of(
    address: &str,
    id: AgentRequestId,
    parameters: &[(&str, &str)],
    query: &[(&str, &str)],
) -> Result<String, CallError> {
    agent_url(address, id, parameters, query).map_err(|error| CallError::Unreachable(error.to_string()))
}

fn built(request: http::request::Builder, body: Body) -> Result<Request<Body>, CallError> {
    request.body(body).map_err(|error| CallError::Unreachable(error.to_string()))
}

fn json(request: http::request::Builder, body: &impl Serialize) -> Result<Request<Body>, CallError> {
    let body = serde_json::to_vec(body).map_err(|error| CallError::Unreachable(error.to_string()))?;
    built(request.header(CONTENT_TYPE, "application/json"), Body::from(body))
}

fn unexpected() -> CallError {
    CallError::Unreachable("what answered is no control plane".to_owned())
}

fn text<'h>(headers: &'h HeaderMap, name: &http::HeaderName) -> Option<&'h str> {
    headers.get(name).and_then(|value| value.to_str().ok())
}

/// An answer's status and body, or why it is none.
async fn whole(answer: Response<IncomingBody>, most: u64) -> Result<(StatusCode, Vec<u8>), CallError> {
    let (head, body) = answer.into_parts();
    let status = head.status;
    let wait = retry_after(text(&head.headers, &RETRY_AFTER), SystemTime::now());
    let body = body.read_to_end(most).await?;
    if status.is_success() {
        return Ok((status, body.to_vec()));
    }
    if status == StatusCode::UNAUTHORIZED {
        return Err(CallError::Unauthorized);
    }
    let problem = parse_problem(status.as_u16(), text(&head.headers, &CONTENT_TYPE), &body);
    let (code, detail) = match problem {
        Some(document) => {
            if status == StatusCode::NOT_FOUND && document.problem.code == "feature_unsupported" {
                if let Some(release) = document.extensions.get(SUCCESSOR_MEMBER).and_then(Successor::read) {
                    return Err(CallError::Superseded(release));
                }
            }
            let problem = document.problem;
            (problem.code.clone(), said(problem))
        }
        None if is_retryable(status.as_u16()) => {
            ("unavailable".to_owned(), "what answered is no control plane".to_owned())
        }
        None => return Err(CallError::Unreachable(format!("what answered ({status}) is no control plane"))),
    };
    Err(CallError::Refused { status: status.as_u16(), code, detail, retry_after: wait })
}

/// What a problem says, with what it says of each member it refuses: the reason is there alone.
fn said(problem: telorun_deploy_protocol::shapes::Problem) -> String {
    let mut said = problem.detail.unwrap_or(problem.title);
    for error in problem.errors.unwrap_or_default() {
        said.push_str(&format!(" {} {}.", error.pointer, error.message.trim_end_matches('.')));
    }
    said
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refusal_says_what_it_refuses_of_each_member() {
        let body = br#"{"type":"about:blank","title":"Validation failed","status":422,"code":"validation_failed","detail":"The request is refused for what it says.","errors":[{"pointer":"/body","code":"invalid","message":"is not the closure that was asked for: its closure.json is of another telo"}]}"#;
        let document = parse_problem(422, Some("application/problem+json"), body).unwrap();
        assert_eq!(
            said(document.problem),
            "The request is refused for what it says. /body is not the closure that was asked for: its closure.json is of another telo."
        );
    }

    #[test]
    fn pauses_grow_to_their_bound_and_are_never_shorter_than_asked() {
        let mut backoff = Backoff::default();
        let pauses: Vec<_> = (0..12).map(|_| backoff.next(None)).collect();
        assert_eq!((pauses[0], pauses[1], pauses[11]), (FIRST_PAUSE, FIRST_PAUSE * 2, LONGEST_PAUSE));
        assert_eq!(backoff.next(Some(Duration::from_secs(90))), Duration::from_secs(90));
        backoff.reset();
        assert_eq!(backoff.next(None), FIRST_PAUSE);
    }
}
