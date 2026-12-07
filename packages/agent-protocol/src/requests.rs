//! The table both sides use, and what each reads. No Node twin.

use std::collections::BTreeMap;
use std::fmt;

use base64::engine::general_purpose::{GeneralPurpose, GeneralPurposeConfig, STANDARD};
use base64::engine::DecodePaddingMode;
use base64::{alphabet, Engine};
use telorun_deploy_protocol::{decode_segment, encode_segment, is_id, IdKind, ProblemCode};
use serde::{Deserialize, Serialize};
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
use crate::transfers::{BuildStored, ClosureStored};

/// Below a control plane's address: the one generation of this contract, which a control plane serves alone.
pub const AGENT_PATH: &str = "/agent/v1";

/// Below a control plane's address, outside every generation: what an agent of any generation, and a machine
/// with none, can always read. These paths never change meaning.
pub const FROZEN_PATH: &str = "/agent";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AgentRequestId {
    Enroll,
    Desired,
    Observed,
    LogBatches,
    GetArchive,
    GetClosure,
    PutClosure,
    PutBuild,
    PutVolumeCopyChunk,
    GetVolumeCopyChunk,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentCredential {
    /// The whole enrollment token, as `Bearer`.
    EnrollmentToken,
    /// `Basic`, the agent id and its secret.
    Agent,
    /// What a machine fetches its agent with: the enrollment token as `Bearer`, or the agent's `Basic`.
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

pub static AGENT_REQUESTS: [AgentRequest; 10] = [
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
        id: AgentRequestId::PutBuild,
        method: "PUT",
        path: "/builds/{key}",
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

/// The requests that sit outside every generation (§9).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FrozenRequestId {
    /// The install of an agent as a service of the machine, `/install.sh`: reserved here, served from the
    /// control plane's own release once it lists the file.
    InstallScript,
    /// The agent as a plain Docker container, `/docker.sh`.
    DockerScript,
    /// A file of the control plane's own release an agent is made of or moves itself to, `/download/{file}`.
    Download,
}

#[derive(Debug)]
pub struct FrozenRequest {
    pub id: FrozenRequestId,
    pub method: &'static str,
    /// Below [`FROZEN_PATH`]; `{name}` is one segment.
    pub path: &'static str,
    pub credential: AgentCredential,
    pub answers: &'static [u16],
    pub refusals: &'static [ProblemCode],
}

pub static FROZEN_REQUESTS: [FrozenRequest; 3] = [
    FrozenRequest {
        id: FrozenRequestId::InstallScript,
        method: "GET",
        path: "/install.sh",
        credential: AgentCredential::Anonymous,
        answers: &[200],
        refusals: &[ProblemCode::NotFound, ProblemCode::RateLimited, ProblemCode::Overloaded, ProblemCode::InternalError],
    },
    FrozenRequest {
        id: FrozenRequestId::DockerScript,
        method: "GET",
        path: "/docker.sh",
        credential: AgentCredential::Anonymous,
        answers: &[200],
        refusals: &[ProblemCode::NotFound, ProblemCode::RateLimited, ProblemCode::Overloaded, ProblemCode::InternalError],
    },
    FrozenRequest {
        id: FrozenRequestId::Download,
        method: "GET",
        path: "/download/{file}",
        credential: AgentCredential::EnrollmentTokenOrAgent,
        answers: &[200],
        refusals: &NAMED,
    },
];

impl FrozenRequestId {
    pub fn definition(self) -> &'static FrozenRequest {
        // The table is in the order of the ids.
        &FROZEN_REQUESTS[self as usize]
    }
}

/// The file of the agent's own image a release of version `version` is moved to on `architecture`
/// (`amd64`, `arm64`): what `/download/{file}` answers for it.
pub fn agent_image_file(version: &str, architecture: &str) -> String {
    format!("telo-agent-{version}-linux-{architecture}.tar")
}

/// The version and architecture of a file [`agent_image_file`] named.
pub fn read_agent_image_file(file: &str) -> Option<(&str, &str)> {
    let rest = file.strip_prefix("telo-agent-")?.strip_suffix(".tar")?;
    let (version, architecture) = rest.split_once("-linux-")?;
    let plain = |text: &str| {
        !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'+'))
    };
    (plain(version) && plain(architecture) && !architecture.contains('-')).then_some((version, architecture))
}

/// The checksums file of a release, among those `/download/{file}` answers with no credential.
pub const RELEASE_CHECKSUMS_FILE: &str = "checksums.txt";

/// Whether `file` names a program of release `version` that `/download/{file}` answers with no credential, since
/// the signed release lists its hash and `checksums.txt` holds the rest: the agent's executable for that version
/// (`telo-agent-<version>-linux-<arch>`), `checksums.txt`, and the proxy's and certificate client's archives as
/// their projects name them (`caddy_<version>_linux_<arch>.tar.gz`, `lego_v<version>_linux_<arch>.tar.gz`).
/// `<arch>` is `amd64` or `arm64`; a name holds letters, digits, `.`, `_` and `-` alone.
pub fn is_release_file(file: &str, version: &str) -> bool {
    let plain = file.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'));
    let architecture = |rest: &str| matches!(rest, "amd64" | "arm64");
    let archive = |prefix: &str| {
        file.strip_prefix(prefix)
            .and_then(|rest| rest.strip_suffix(".tar.gz"))
            .and_then(|rest| rest.rsplit_once("_linux_"))
            .is_some_and(|(version, arch)| !version.is_empty() && architecture(arch))
    };
    plain
        && (file == RELEASE_CHECKSUMS_FILE
            || file.strip_prefix(&format!("telo-agent-{version}-linux-")).is_some_and(architecture)
            || archive("caddy_")
            || archive("lego_v"))
}

/// What a control plane says at an agent path of a generation it does not serve, in the problem's `release`
/// member: the release a machine moves to, as `AgentRelease` names one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Successor {
    pub version: String,
    pub reference: String,
}

/// Its member name.
pub const SUCCESSOR_MEMBER: &str = "release";

impl Successor {
    /// What an answer's extension holds, or `None` where it is no release the agent can move to.
    pub fn read(extension: &serde_json::Value) -> Option<Self> {
        let found: Self = serde_json::from_value(extension.clone()).ok()?;
        let fits = |text: &str, most: usize| (1..=most).contains(&text.chars().count());
        (fits(&found.version, 128) && fits(&found.reference, 512)).then_some(found)
    }
}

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

/// A frozen request's URL at a control plane.
pub fn frozen_url(
    address: &str,
    request: FrozenRequestId,
    parameters: &[(&str, &str)],
) -> Result<String, MissingParameter> {
    let mut url = format!("{}{FROZEN_PATH}", address.strip_suffix('/').unwrap_or(address));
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
    Ok(url)
}

/// The frozen request a method and a path below [`FROZEN_PATH`] name, with its parameters, decoded.
pub fn match_frozen_request(
    method: &str,
    path: &str,
) -> Option<(&'static FrozenRequest, BTreeMap<&'static str, String>)> {
    FROZEN_REQUESTS.iter().filter(|request| request.method == method).find_map(|request| {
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
        DesiredKind::Session => read::<crate::sessions::DesiredSession>(item, Mode::Open, WHAT)?.generation(),
        DesiredKind::Share => read::<crate::shares::DesiredShare>(item, Mode::Open, WHAT)?.generation(),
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

pub fn read_build_stored(body: &[u8]) -> Result<BuildStored, ShapeError> {
    read(body, Mode::Open, "the answer to a stored build")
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
