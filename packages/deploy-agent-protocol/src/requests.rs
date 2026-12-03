//! The table both sides use, and what each reads. No Node twin.

use std::collections::BTreeMap;
use std::fmt;

use base64::engine::general_purpose::{GeneralPurpose, GeneralPurposeConfig, STANDARD};
use base64::engine::DecodePaddingMode;
use base64::{alphabet, Engine};
use telorun_deploy_protocol::{decode_segment, encode_segment, is_id, IdKind, ProblemCode};
use url::form_urlencoded;

use crate::bounds::{
    DEPLOYMENT_BYTES, DESIRED_ITEMS, DESIRED_ITEM_BYTES, ENROLL_BYTES, LOG_BATCHES_BYTES, OBSERVED_BYTES,
    OBSERVED_ITEMS, PREPARATION_DIAGNOSTICS_BYTES,
};
use crate::desired::{
    CheckRequest, Deployment, Desired, DesiredEnvironment, DesiredForward, DesiredKind, DesiredVolume, LogTail,
    Preparation,
};
use crate::enroll::{EnrollRequest, EnrollResponse};
use crate::log_batches::{LogBatch, LogBatchResponse};
use crate::observed::{Diagnostic, Observed, ObservedResponse, PreparationRefusal};
use crate::shape::{json_length, read, read_counted, Mode, ShapeError, MAX_SAFE_INTEGER};
use crate::transfers::ClosureStored;

/// Below a control plane's address.
pub const AGENT_PATH: &str = "/agent/v1";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AgentRequestId {
    Enroll,
    Desired,
    Observed,
    LogBatches,
    GetArchive,
    GetClosure,
    PutClosure,
    InstallScript,
    AgentImage,
    PutVolumeCopyChunk,
    GetVolumeCopyChunk,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentCredential {
    /// The whole enrollment token, as `Bearer`.
    EnrollmentToken,
    /// `Basic`, the agent id and its secret.
    Agent,
    /// What a machine installs its agent with: the enrollment token as `Bearer`, or the agent's `Basic`.
    EnrollmentTokenOrAgent,
    /// None.
    Anonymous,
}

#[derive(Debug)]
pub struct AgentRequest {
    pub id: AgentRequestId,
    pub method: &'static str,
    /// Below [`AGENT_PATH`]; `{name}` is one segment.
    pub path: &'static str,
    pub credential: AgentCredential,
    /// Whether it takes the `prepare` grant, beyond being the target's agent.
    pub prepares: bool,
    /// Bytes of its JSON body; `None` where it has none.
    pub body_bytes: Option<usize>,
    pub answers: &'static [u16],
    pub refusals: &'static [ProblemCode],
}

const COMMON: [ProblemCode; 5] = [
    ProblemCode::ValidationFailed,
    ProblemCode::Unauthorized,
    ProblemCode::RateLimited,
    ProblemCode::Overloaded,
    ProblemCode::InternalError,
];
const NAMED: [ProblemCode; 6] = [
    ProblemCode::ValidationFailed,
    ProblemCode::Unauthorized,
    ProblemCode::NotFound,
    ProblemCode::RateLimited,
    ProblemCode::Overloaded,
    ProblemCode::InternalError,
];

pub static AGENT_REQUESTS: [AgentRequest; 11] = [
    AgentRequest {
        id: AgentRequestId::Enroll,
        method: "POST",
        path: "/enroll",
        credential: AgentCredential::EnrollmentToken,
        prepares: false,
        body_bytes: Some(ENROLL_BYTES),
        answers: &[201],
        refusals: &COMMON,
    },
    AgentRequest {
        id: AgentRequestId::Desired,
        method: "GET",
        path: "/desired",
        credential: AgentCredential::Agent,
        prepares: false,
        body_bytes: None,
        answers: &[200, 204],
        refusals: &COMMON,
    },
    AgentRequest {
        id: AgentRequestId::Observed,
        method: "POST",
        path: "/observed",
        credential: AgentCredential::Agent,
        prepares: false,
        body_bytes: Some(OBSERVED_BYTES),
        answers: &[200],
        refusals: &[
            ProblemCode::ValidationFailed,
            ProblemCode::Unauthorized,
            ProblemCode::VersionMismatch,
            ProblemCode::RateLimited,
            ProblemCode::Overloaded,
            ProblemCode::InternalError,
        ],
    },
    AgentRequest {
        id: AgentRequestId::LogBatches,
        method: "POST",
        path: "/log-batches",
        credential: AgentCredential::Agent,
        prepares: false,
        body_bytes: Some(LOG_BATCHES_BYTES),
        answers: &[200],
        refusals: &[
            ProblemCode::ValidationFailed,
            ProblemCode::Unauthorized,
            ProblemCode::NotFound,
            ProblemCode::VersionMismatch,
            ProblemCode::RateLimited,
            ProblemCode::Overloaded,
            ProblemCode::InternalError,
        ],
    },
    AgentRequest {
        id: AgentRequestId::GetArchive,
        method: "GET",
        path: "/archives/{digest}",
        credential: AgentCredential::Agent,
        prepares: false,
        body_bytes: None,
        answers: &[200, 206],
        refusals: &NAMED,
    },
    AgentRequest {
        id: AgentRequestId::GetClosure,
        method: "GET",
        path: "/closures/{key}",
        credential: AgentCredential::Agent,
        prepares: false,
        body_bytes: None,
        answers: &[200, 206],
        refusals: &NAMED,
    },
    AgentRequest {
        id: AgentRequestId::PutClosure,
        method: "PUT",
        path: "/closures/{key}",
        credential: AgentCredential::Agent,
        prepares: true,
        body_bytes: None,
        answers: &[200, 201],
        refusals: &[
            ProblemCode::ValidationFailed,
            ProblemCode::Unauthorized,
            ProblemCode::InsufficientRole,
            ProblemCode::NotFound,
            ProblemCode::VersionMismatch,
            ProblemCode::ArchiveDigestMismatch,
            ProblemCode::ArchiveTooLarge,
            ProblemCode::StorageFull,
            ProblemCode::RateLimited,
            ProblemCode::Overloaded,
            ProblemCode::InternalError,
        ],
    },
    AgentRequest {
        id: AgentRequestId::InstallScript,
        method: "GET",
        path: "/deploy-agent.sh",
        credential: AgentCredential::Anonymous,
        prepares: false,
        body_bytes: None,
        answers: &[200],
        refusals: &[
            ProblemCode::NotFound,
            ProblemCode::RateLimited,
            ProblemCode::Overloaded,
            ProblemCode::InternalError,
        ],
    },
    AgentRequest {
        id: AgentRequestId::AgentImage,
        method: "GET",
        path: "/images/deploy-agent",
        credential: AgentCredential::EnrollmentTokenOrAgent,
        prepares: false,
        body_bytes: None,
        answers: &[200],
        refusals: &NAMED,
    },
    AgentRequest {
        id: AgentRequestId::PutVolumeCopyChunk,
        method: "PUT",
        path: "/volume-copies/{copy}/chunks/{n}",
        credential: AgentCredential::Agent,
        prepares: false,
        body_bytes: None,
        answers: &[200, 201],
        refusals: &[
            ProblemCode::ValidationFailed,
            ProblemCode::Unauthorized,
            ProblemCode::NotFound,
            ProblemCode::VersionMismatch,
            ProblemCode::ArchiveDigestMismatch,
            ProblemCode::ArchiveTooLarge,
            ProblemCode::StorageFull,
            ProblemCode::RateLimited,
            ProblemCode::Overloaded,
            ProblemCode::InternalError,
        ],
    },
    AgentRequest {
        id: AgentRequestId::GetVolumeCopyChunk,
        method: "GET",
        path: "/volume-copies/{copy}/chunks/{n}",
        credential: AgentCredential::Agent,
        prepares: false,
        body_bytes: None,
        answers: &[200, 204],
        refusals: &[
            ProblemCode::ValidationFailed,
            ProblemCode::Unauthorized,
            ProblemCode::NotFound,
            ProblemCode::VersionMismatch,
            ProblemCode::RateLimited,
            ProblemCode::Overloaded,
            ProblemCode::InternalError,
        ],
    },
];

impl AgentRequestId {
    pub fn definition(self) -> &'static AgentRequest {
        // The table is in the order of the ids.
        &AGENT_REQUESTS[self as usize]
    }
}

/// A path parameter a request takes and was not given.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MissingParameter(pub &'static str);

impl fmt::Display for MissingParameter {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "the request takes {{{}}}", self.0)
    }
}

impl std::error::Error for MissingParameter {}

fn parameter_of(segment: &'static str) -> Option<&'static str> {
    segment.strip_prefix('{')?.strip_suffix('}')
}

/// A request's URL at a control plane.
pub fn agent_url(
    address: &str,
    request: AgentRequestId,
    parameters: &[(&str, &str)],
    query: &[(&str, &str)],
) -> Result<String, MissingParameter> {
    let mut url = format!("{}{AGENT_PATH}", address.strip_suffix('/').unwrap_or(address));
    for segment in request.definition().path.split('/').skip(1) {
        url.push('/');
        match parameter_of(segment) {
            None => url.push_str(segment),
            Some(name) => {
                let given = parameters.iter().find(|(known, _)| *known == name);
                url.push_str(&encode_segment(given.ok_or(MissingParameter(name))?.1));
            }
        }
    }
    if !query.is_empty() {
        url.push('?');
        url.push_str(&form_urlencoded::Serializer::new(String::new()).extend_pairs(query).finish());
    }
    Ok(url)
}

/// The request a method and a path below [`AGENT_PATH`] name, with its parameters, decoded.
pub fn match_agent_request(
    method: &str,
    path: &str,
) -> Option<(&'static AgentRequest, BTreeMap<&'static str, String>)> {
    AGENT_REQUESTS.iter().filter(|request| request.method == method).find_map(|request| {
        let mut given = path.split('/');
        let mut parameters = BTreeMap::new();
        for segment in request.path.split('/') {
            let value = given.next()?;
            match parameter_of(segment) {
                None if segment == value => {}
                Some(name) if !value.is_empty() => {
                    parameters.insert(name, decode_segment(value)?);
                }
                _ => return None,
            }
        }
        given.next().is_none().then_some((request, parameters))
    })
}

// What a control plane reads is closed; what an agent reads is open.

pub fn read_enroll_request(body: &[u8]) -> Result<EnrollRequest, ShapeError> {
    read(body, Mode::Closed, "the enrollment")
}

pub fn read_observed(body: &[u8]) -> Result<Observed, ShapeError> {
    const WHAT: &str = "the observed state";
    let observed: Observed = read_counted(body, Mode::Closed, WHAT, OBSERVED_ITEMS)?;
    if observed.complete_since.is_some_and(|since| since > observed.sequence) {
        return Err(ShapeError::at(WHAT, "/completeSince", "must be at most the report's sequence"));
    }
    for (at, preparation) in observed.preparations.iter().enumerate() {
        if diagnostics_bytes(&preparation.diagnostics, &preparation.refusals) > PREPARATION_DIAGNOSTICS_BYTES {
            let message =
                format!("and refusals must hold at most {PREPARATION_DIAGNOSTICS_BYTES} bytes of JSON together");
            return Err(ShapeError::past_bound(WHAT, format!("/preparations/{at}/diagnostics"), message));
        }
    }
    Ok(observed)
}

/// Bytes of a preparation's diagnostics and refusals as JSON, which `PREPARATION_DIAGNOSTICS_BYTES` bounds.
pub fn diagnostics_bytes(diagnostics: &[Diagnostic], refusals: &[PreparationRefusal]) -> usize {
    json_length(&diagnostics) + json_length(&refusals)
}

/// Keeps the refusals, then the diagnostics (errors first), that fit `PREPARATION_DIAGNOSTICS_BYTES` together.
pub fn fit_diagnostics(diagnostics: &mut Vec<Diagnostic>, refusals: &mut Vec<PreparationRefusal>) {
    // `[]` twice, and a comma between two entries of a list.
    let mut left = PREPARATION_DIAGNOSTICS_BYTES.saturating_sub(4);
    let mut keep = |length: usize| match left.checked_sub(length + 1) {
        Some(rest) => {
            left = rest;
            true
        }
        None => {
            left = 0;
            false
        }
    };
    let kept = refusals.iter().take_while(|refusal| keep(json_length(refusal))).count();
    refusals.truncate(kept);
    let kept = diagnostics.iter().take_while(|diagnostic| keep(json_length(diagnostic))).count();
    diagnostics.truncate(kept);
}

pub fn read_log_batch(body: &[u8]) -> Result<LogBatch, ShapeError> {
    read(body, Mode::Closed, "the log batch")
}

pub fn read_enroll_response(body: &[u8]) -> Result<EnrollResponse, ShapeError> {
    read(body, Mode::Open, "the answer to enroll")
}

pub fn read_desired(body: &[u8]) -> Result<Desired, ShapeError> {
    read_counted(body, Mode::Open, "the desired state", DESIRED_ITEMS)
}

/// Holds a deployment, as a control plane is about to send it, to `DEPLOYMENT_BYTES` and to what its agent
/// reads; the agent itself reads one by its item's bound alone.
pub fn check_deployment(deployment: &[u8]) -> Result<(), ShapeError> {
    const WHAT: &str = "the deployment";
    if deployment.len() > DEPLOYMENT_BYTES {
        return Err(ShapeError::past_bound(WHAT, "", format!("must hold at most {DEPLOYMENT_BYTES} bytes of JSON")));
    }
    read::<Deployment>(deployment, Mode::Open, WHAT).map(drop)
}

/// Holds one item of the desired state, as a control plane is about to keep it, to what its agent reads and to
/// `DESIRED_ITEM_BYTES`, counted at the longest generation it could be sent with.
pub fn check_desired_item(kind: DesiredKind, item: &[u8]) -> Result<(), ShapeError> {
    const WHAT: &str = "the desired item";
    let generation = match kind {
        DesiredKind::Environment => match read::<DesiredEnvironment>(item, Mode::Open, WHAT)? {
            DesiredEnvironment::Present(present) => present.generation,
            DesiredEnvironment::Absent(absent) => absent.generation,
        },
        DesiredKind::Volume => match read::<DesiredVolume>(item, Mode::Open, WHAT)? {
            DesiredVolume::Present(present) => present.generation,
            DesiredVolume::Absent(absent) => absent.generation,
        },
        DesiredKind::Preparation => match read::<Preparation>(item, Mode::Open, WHAT)? {
            Preparation::Present(present) => present.generation,
            Preparation::Absent(absent) => absent.generation,
        },
        DesiredKind::LogTail => match read::<LogTail>(item, Mode::Open, WHAT)? {
            LogTail::Present(present) => present.generation,
            LogTail::Absent(absent) => absent.generation,
        },
        DesiredKind::Check => read::<CheckRequest>(item, Mode::Open, WHAT)?.generation,
        DesiredKind::Forward => match read::<DesiredForward>(item, Mode::Open, WHAT)? {
            DesiredForward::Present(present) => present.generation,
            DesiredForward::Absent(absent) => absent.generation,
        },
    };
    let digits = |number: u64| number.to_string().len();
    let longest = (item.len() - digits(generation)) + digits(MAX_SAFE_INTEGER as u64);
    if longest > DESIRED_ITEM_BYTES {
        let message = format!("must hold at most {DESIRED_ITEM_BYTES} bytes of JSON at the longest generation");
        return Err(ShapeError::past_bound(WHAT, "", message));
    }
    Ok(())
}

pub fn read_observed_response(body: &[u8]) -> Result<ObservedResponse, ShapeError> {
    read(body, Mode::Open, "the answer to observed")
}

pub fn read_log_batch_response(body: &[u8]) -> Result<LogBatchResponse, ShapeError> {
    read(body, Mode::Open, "the answer to log-batches")
}

pub fn read_closure_stored(body: &[u8]) -> Result<ClosureStored, ShapeError> {
    read(body, Mode::Open, "the answer to a stored closure")
}

/// `Authorization` of every request of an enrolled agent, the registry read API and the source mirror
/// included.
pub fn agent_authorization(agent_id: &str, secret: &str) -> String {
    format!("Basic {}", STANDARD.encode(format!("{agent_id}:{secret}")))
}

/// Padded or not: another's client may leave it out.
const BASIC: GeneralPurpose = GeneralPurpose::new(
    &alphabet::STANDARD,
    GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent),
);

/// The agent id and secret of an `Authorization`, or `None` for none or another scheme.
pub fn parse_agent_authorization(header: Option<&str>) -> Option<(String, String)> {
    let (scheme, encoded) = header?.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("basic") {
        return None;
    }
    let text = String::from_utf8(BASIC.decode(encoded).ok()?).ok()?;
    let (agent_id, secret) = text.split_once(':')?;
    let prefix = agent_id.split('_').next().unwrap_or("");
    (prefix == IdKind::Agent.prefix() && is_id(agent_id)).then(|| (agent_id.to_owned(), secret.to_owned()))
}
