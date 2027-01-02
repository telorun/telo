use std::collections::BTreeMap;
use std::fmt;

use serde_json::Value;
use url::Url;

use crate::generated::codes::{Feature, ProblemCode};
use crate::generated::request_table::{RequestId, MEMBER_FEATURES, REQUESTS};
use crate::generated::shapes::{Id, Role};

/// What a message's body is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Content {
    None,
    /// JSON, by a definition of the schema.
    Json(&'static str),
    /// Bytes of a media type.
    Bytes(&'static str),
    /// Events, each by a definition of the schema.
    Stream(&'static str),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    Project,
    /// With the role `admin`: one whose credential is limited to no project or stage.
    Host,
    /// Whoever `Access.canCreateProjects` is true for; an `admin` limited to nothing where a host does
    /// not send it.
    ProjectCreation,
    /// The role in the project, or any member where the account in the path is their own.
    ProjectOrSelf,
    /// No credential.
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IfMatch {
    Required,
    Optional,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IdempotencyKey {
    Required,
    Honoured,
    None,
}

/// One row of the request table, shared by a client and a server.
#[derive(Debug)]
pub struct RequestDefinition {
    pub id: RequestId,
    pub area: &'static str,
    pub method: &'static str,
    /// Relative to a generation's `url`, with `{name}` segments; `discover`'s alone is absolute.
    pub path: &'static str,
    /// The feature that advertises it; `None` for a required request.
    pub feature: Option<Feature>,
    /// The least role; `None` for any credential.
    pub role: Option<Role>,
    pub scope: Scope,
    /// In a protected stage it takes an `admin`, or a `deployer` whose stage limit names the stage.
    pub protected_stage: bool,
    pub query: &'static [&'static str],
    pub if_match: IfMatch,
    pub idempotency_key: IdempotencyKey,
    pub etag: bool,
    pub request: Content,
    /// By status.
    pub responses: &'static [(u16, Content)],
    /// The codes it refuses with beyond the ones every request may.
    pub refusals: &'static [ProblemCode],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RequestPart {
    Body,
    Query,
}

/// A member, query parameter or variant a feature advertises.
#[derive(Debug)]
pub struct MemberFeature {
    pub requests: &'static [RequestId],
    pub part: RequestPart,
    pub member: &'static str,
    /// Only where a member of it holds this text.
    pub when: Option<(&'static str, &'static str)>,
    pub feature: Feature,
}

impl RequestId {
    pub fn definition(self) -> &'static RequestDefinition {
        // The table is generated in the order of the ids.
        &REQUESTS[self as usize]
    }
}

/// The requests a host that advertises `features` serves.
pub fn served_requests<'a>(features: &'a [&str]) -> impl Iterator<Item = &'static RequestDefinition> + 'a {
    REQUESTS.iter().filter(|request| request.feature.is_none_or(|feature| features.contains(&feature.as_str())))
}

/// The features a request takes and `features` lacks: its own, and those of the members, parameters
/// and variants it carries. A client sends nothing while any is missing. `query` holds decoded pairs.
pub fn missing_features(
    id: RequestId,
    body: Option<&Value>,
    query: &[(String, String)],
    features: &[&str],
) -> Vec<Feature> {
    let mut needed = Vec::from_iter(id.definition().feature);
    for entry in MEMBER_FEATURES.iter().filter(|entry| entry.requests.contains(&id)) {
        let carried = match entry.part {
            RequestPart::Body => body.and_then(|body| body.get(entry.member)).is_some_and(|value| {
                entry.when.is_none_or(|(member, expected)| value.get(member).is_some_and(|given| given == expected))
            }),
            RequestPart::Query => query.iter().any(|(name, value)| name == entry.member && value != "false"),
        };
        if carried && !needed.contains(&entry.feature) {
            needed.push(entry.feature);
        }
    }
    needed.retain(|feature| !features.contains(&feature.as_str()));
    needed
}

/// A URL a request cannot be given.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RequestUrlError {
    /// `discover` is addressed by `discovery_url`.
    Discover,
    /// A path parameter is missing, empty or a dot segment, which would be resolved away before the
    /// request is sent.
    Parameter(&'static str),
    Query(String),
    /// The base is not a URL.
    Base,
}

impl fmt::Display for RequestUrlError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Discover => f.write_str("discover is addressed by discovery_url"),
            Self::Parameter(name) => write!(f, "the path parameter {name} is missing, empty or a dot segment"),
            Self::Query(name) => write!(f, "the request takes no query parameter {name}"),
            Self::Base => f.write_str("the base is not a URL"),
        }
    }
}

impl std::error::Error for RequestUrlError {}

fn parameter_of(segment: &'static str) -> Option<&'static str> {
    segment.strip_prefix('{')?.strip_suffix('}')
}

/// The URL of a request: `base` is a generation's `url`, a parameter one encoded path segment, a query
/// parameter given as often as it is repeated.
pub fn request_url(
    base: &str,
    id: RequestId,
    parameters: &[(&str, &str)],
    query: &[(&str, &str)],
) -> Result<String, RequestUrlError> {
    if id == RequestId::Discover {
        return Err(RequestUrlError::Discover);
    }
    let definition = id.definition();
    let mut text = base.trim_end_matches('/').to_owned();
    for segment in definition.path.split('/') {
        text.push('/');
        match parameter_of(segment) {
            None => text.push_str(segment),
            Some(name) => {
                let given = parameters.iter().find(|(known, _)| *known == name).map(|(_, value)| *value);
                match given {
                    Some(value) if !matches!(value, "" | "." | "..") => text.push_str(&encode_segment(value)),
                    _ => return Err(RequestUrlError::Parameter(name)),
                }
            }
        }
    }
    let mut url = Url::parse(&text).map_err(|_| RequestUrlError::Base)?;
    for (name, value) in query {
        if !definition.query.contains(name) {
            return Err(RequestUrlError::Query((*name).to_owned()));
        }
        url.query_pairs_mut().append_pair(name, value);
    }
    Ok(url.into())
}

#[derive(Debug, Clone)]
pub struct MatchedRequest {
    pub request: &'static RequestDefinition,
    /// Decoded.
    pub parameters: BTreeMap<&'static str, String>,
}

/// The request of a method and a path relative to a generation's `url`, its parameters decoded; a
/// literal segment wins over a parameter. `None` when there is none.
pub fn match_request(method: &str, path: &str) -> Option<MatchedRequest> {
    let given: Vec<&str> = path.strip_prefix('/').unwrap_or(path).split('/').collect();
    let mut best: Option<(usize, MatchedRequest)> = None;
    for request in &REQUESTS {
        if request.method != method || request.id == RequestId::Discover {
            continue;
        }
        let Some((literals, parameters)) = matched(request.path, &given) else { continue };
        if best.as_ref().is_none_or(|(most, _)| literals > *most) {
            best = Some((literals, MatchedRequest { request, parameters }));
        }
    }
    best.map(|(_, matched)| matched)
}

fn matched(path: &'static str, given: &[&str]) -> Option<(usize, BTreeMap<&'static str, String>)> {
    let mut parameters = BTreeMap::new();
    let mut literals = 0;
    let mut given = given.iter();
    for segment in path.split('/') {
        let value = *given.next()?;
        match parameter_of(segment) {
            None if segment == value => literals += 1,
            None => return None,
            Some(_) if value.is_empty() => return None,
            Some(name) => {
                parameters.insert(name, decode_segment(value)?);
            }
        }
    }
    given.next().is_none().then_some((literals, parameters))
}

/// One path segment, everything but JavaScript's `encodeURIComponent` set percent-encoded.
pub fn encode_segment(text: &str) -> String {
    let mut encoded = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            encoded.push(char::from(byte));
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

/// The text of one path segment; `None` for a malformed escape or bytes that are not UTF-8.
pub fn decode_segment(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while let Some(&byte) = bytes.get(at) {
        if byte == b'%' {
            let digits = text.get(at + 1..at + 3)?;
            if !digits.bytes().all(|digit| digit.is_ascii_hexdigit()) {
                return None;
            }
            decoded.push(u8::from_str_radix(digits, 16).ok()?);
            at += 3;
        } else {
            decoded.push(byte);
            at += 1;
        }
    }
    String::from_utf8(decoded).ok()
}

/// Whether the feature is one this generation defines. A host may advertise others.
pub fn is_known_feature(feature: &str) -> bool {
    feature.parse::<Feature>().is_ok()
}

/// Whether `role` permits what asks for `minimum`. A role not known permits nothing.
pub fn permits(role: Option<&str>, minimum: Role) -> bool {
    // The roles are generated from the least to the most.
    role.and_then(|role| role.parse::<Role>().ok()).is_some_and(|role| role >= minimum)
}

/// One thing that gives a caller a role: the role of the credential itself, or a membership.
#[derive(Debug, Clone, Copy)]
pub struct RoleSource<'a> {
    pub role: Option<&'a str>,
    /// The only projects it gives a role in; `None` for no such limit. An empty list is a limit. A
    /// membership names its one project.
    pub projects: Option<&'a [Id]>,
    /// The only stages in which it is more than a viewer; `None` for no such limit. An empty list is a
    /// limit.
    pub stages: Option<&'a [Id]>,
}

/// Where a role is judged.
#[derive(Debug, Clone, Copy)]
pub enum RolePlace<'a> {
    /// A project as a whole. `stage_ids`: its stages, or at least those of them a source's `stages`
    /// names.
    Project {
        project_id: &'a str,
        stage_ids: &'a [Id],
    },
    Stage {
        project_id: &'a str,
        id: &'a str,
        protected: bool,
    },
}

/// The role the sources give in a place, their limits applied here: the highest that one source alone
/// gives there, so two limited ones never add up. `None` when none gives one, and then the project does
/// not exist for the caller; a role not known gives nothing.
pub fn effective_role(sources: &[RoleSource], place: RolePlace) -> Option<Role> {
    sources.iter().filter_map(|source| role_from(source, place)).max()
}

fn role_from(source: &RoleSource, place: RolePlace) -> Option<Role> {
    let role = source.role?.parse::<Role>().ok()?;
    let (RolePlace::Project { project_id, .. } | RolePlace::Stage { project_id, .. }) = place;
    if source.projects.is_some_and(|projects| !projects.iter().any(|named| named == project_id)) {
        return None;
    }
    if role == Role::Viewer {
        return Some(Role::Viewer);
    }
    Some(match (source.stages, place) {
        (None, RolePlace::Stage { protected: true, .. }) if role == Role::Deployer => Role::Viewer,
        (None, _) => role,
        (Some(stages), RolePlace::Project { stage_ids, .. }) => {
            if stages.iter().any(|named| stage_ids.contains(named)) {
                Role::Deployer
            } else {
                Role::Viewer
            }
        }
        (Some(stages), RolePlace::Stage { id, .. }) if stages.iter().any(|named| named == id) => role,
        (Some(_), RolePlace::Stage { .. }) => Role::Viewer,
    })
}
