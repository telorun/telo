//! What a registry is asked and what its answers mean, with no I/O: the half of
//! `../../nodejs/src/oci-client.ts` its two drivers share. No Node twin of its own, since Node has
//! one driver.
//!
//! An [`Exchange`] is one request to a registry and all it takes: it names the next thing to do
//! ([`Step`]), and is told what came of it. It decides the redirects — which may lead to HTTPS, to
//! plain HTTP on a loopback host, or, from a mirror its operator named over plain HTTP, to plain HTTP
//! anywhere, so an HTTPS registry cannot hand a blob off over an unencrypted link — the challenge,
//! the token and whose credentials answer it.

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde_json::Value;

use crate::content_digest::blob_digest;
use crate::docker_credentials::DockerCredential;
use crate::oci_endpoint::{is_loopback_host, percent_encode, OciEndpoint};
use crate::oci_error::{classified, oci_error, OciError, OciFailure, RegistryRead};
use crate::registry_challenge::{parse_registry_challenge, RegistryChallenge};

/// Redirect hops followed before giving up, as ureq's own default.
pub(crate) const MAX_REDIRECTS: usize = 10;
/// A manifest, where its reader bounds it: what registries accept.
pub const MAX_MANIFEST_BYTES: u64 = 4 * 1024 * 1024;
/// A token service's answer, where its reader bounds it.
pub const MAX_TOKEN_BYTES: u64 = 1024 * 1024;
/// One page of tags.
pub const MAX_TAGS_PAGE_BYTES: u64 = 4 * 1024 * 1024;
/// The tags of one repository, and the pages they are read in.
pub const MAX_TAGS: usize = 100_000;
pub const MAX_TAGS_PAGES: usize = 1_000;

pub(crate) const MANIFEST_ACCEPT: &str = "application/vnd.oci.image.manifest.v1+json, \
    application/vnd.oci.image.index.v1+json, \
    application/vnd.docker.distribution.manifest.v2+json, \
    application/vnd.docker.distribution.manifest.list.v2+json";

#[derive(Debug, Clone)]
pub struct OciDescriptor {
    pub media_type: String,
    pub digest: String,
}

/// The part of an OCI manifest a host reads: its layer list.
#[derive(Debug, Clone)]
pub struct OciManifest {
    pub layers: Vec<OciDescriptor>,
}

/// A manifest as it was served.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OciRawManifest {
    pub bytes: Vec<u8>,
    /// What the registry says it is, else what it says of itself.
    pub media_type: Option<String>,
    /// Of the bytes.
    pub digest: String,
}

/// What a registry says of a manifest without serving it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OciManifestHead {
    pub digest: String,
    pub media_type: Option<String>,
    pub size: Option<u64>,
}

/// What a registry says of a blob it has.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OciBlobHead {
    pub size: Option<u64>,
}

/// A redirect's `Location`, absolute, relative to the URL that answered it.
pub fn resolve_location(base: &str, location: &str) -> String {
    if location.contains("://") {
        return location.to_string();
    }
    let (scheme, rest) = base.split_once("://").unwrap_or(("https", base));
    if let Some(network_path) = location.strip_prefix("//") {
        return format!("{scheme}://{network_path}");
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if location.starts_with('/') {
        return format!("{scheme}://{authority}{location}");
    }
    let path = rest[authority.len()..].split(['?', '#']).next().unwrap_or("");
    let directory = path.rfind('/').map_or("/", |slash| &path[..=slash]);
    format!("{scheme}://{authority}{directory}{location}")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Method {
    Get,
    Head,
}

/// One request, to one host.
#[derive(Debug, Clone)]
pub(crate) struct OciRequest {
    pub(crate) method: Method,
    /// What it is for, as failure text opens.
    what: &'static str,
    /// Without `query`, as failure text names it.
    pub(crate) url: String,
    pub(crate) query: Vec<(&'static str, String)>,
    pub(crate) accept: Option<&'static str>,
    pub(crate) authorization: Option<String>,
}

impl OciRequest {
    /// The egress policy admits no request to its host.
    pub(crate) fn refused(&self, why: impl std::fmt::Display) -> OciError {
        oci_error(format!("{} {} refused: {why}", self.what, self.url))
    }

    /// It reached no host, or what answered is not HTTP.
    pub(crate) fn unreachable(&self, registry: &Registry, why: impl std::fmt::Display) -> OciError {
        let hint = if registry.direct { " Check the oci:// ref host." } else { "" };
        classified(format!("{} {} failed: {why}.{hint}", self.what, self.url), OciFailure::Unreachable)
    }

    /// The URL with its query.
    #[cfg(feature = "tokio")]
    pub(crate) fn target(&self) -> String {
        let mut url = self.url.clone();
        for (key, value) in &self.query {
            url.push(if url.contains('?') { '&' } else { '?' });
            url.push_str(&format!("{key}={}", percent_encode(value)));
        }
        url
    }
}

/// The part of a reply's head an exchange reads.
#[derive(Debug, Clone, Default)]
pub(crate) struct ReplyHead {
    pub(crate) status: u16,
    /// The status with its reason, as failure text shows it.
    pub(crate) status_text: String,
    pub(crate) location: Option<String>,
    pub(crate) challenge: Option<String>,
    pub(crate) content_digest: Option<String>,
    pub(crate) content_type: Option<String>,
    pub(crate) content_length: Option<u64>,
    pub(crate) link: Option<String>,
}

impl ReplyHead {
    /// Read from the headers `header` answers by lowercase name.
    pub(crate) fn new<'a>(status: u16, status_text: String, header: impl Fn(&str) -> Option<&'a str>) -> Self {
        let text = |name: &str| header(name).map(str::to_string);
        Self {
            status,
            status_text,
            location: text("location"),
            challenge: text("www-authenticate"),
            content_digest: text("docker-content-digest"),
            content_type: text("content-type"),
            content_length: header("content-length").and_then(|length| length.trim().parse().ok()),
            link: text("link"),
        }
    }

    pub(crate) fn is_success(&self) -> bool {
        (200..300).contains(&self.status)
    }

    fn media_type(&self) -> Option<String> {
        let media_type = self.content_type.as_deref()?.split(';').next().unwrap_or("").trim();
        (!media_type.is_empty()).then(|| media_type.to_string())
    }
}

/// A repository at an endpoint, and the authorizations kept for it: one per scope, so a repository
/// pays one handshake rather than one per request.
pub(crate) struct Registry {
    registry: String,
    repository: String,
    endpoint: OciEndpoint,
    direct: bool,
    authorizations: Mutex<HashMap<String, String>>,
}

impl Registry {
    pub(crate) fn new(registry: &str, repository: &str) -> Self {
        Self {
            registry: registry.to_string(),
            repository: repository.to_string(),
            endpoint: OciEndpoint::direct(registry),
            direct: true,
            authorizations: Mutex::default(),
        }
    }

    pub(crate) fn at(&mut self, endpoint: OciEndpoint) {
        self.direct = endpoint == OciEndpoint::direct(&self.registry);
        self.endpoint = endpoint;
    }

    /// The registry as failure text names it, with the endpoint when it is not itself.
    pub(crate) fn location(&self) -> String {
        if self.direct {
            self.registry.clone()
        } else {
            format!("{} through {}", self.registry, self.endpoint.address())
        }
    }

    pub(crate) fn url(&self, path: &str) -> String {
        self.endpoint.url(&self.repository, path)
    }

    fn pull_scope(&self) -> String {
        format!("repository:{}:pull", self.endpoint.repository(&self.repository))
    }

    /// Whether a redirect may lead to plain HTTP on any host.
    fn plain_http_allowed(&self) -> bool {
        !self.direct && self.endpoint.origin.starts_with("http://")
    }

    fn authorizations(&self) -> MutexGuard<'_, HashMap<String, String>> {
        self.authorizations.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn manifest(&self, method: Method, reference: &str) -> Exchange<'_> {
        let url = self.url(&format!("manifests/{reference}"));
        Exchange::new(self, method, url, Some(MANIFEST_ACCEPT), RegistryRead::Manifest)
    }

    pub(crate) fn blob(&self, method: Method, digest: &str) -> Exchange<'_> {
        Exchange::new(self, method, self.url(&format!("blobs/{digest}")), None, RegistryRead::Blob)
    }

    fn manifest_failure(&self, verb: &str, reference: &str, head: &ReplyHead) -> OciError {
        classified(
            format!(
                "OCI {verb} manifest {}:{reference} on {} failed: {}",
                self.repository,
                self.location(),
                head.status_text
            ),
            OciFailure::Reply { status: head.status, read: RegistryRead::Manifest },
        )
    }

    /// Refuses the reply to a pulled manifest that serves none.
    pub(crate) fn manifest_served(&self, reference: &str, head: &ReplyHead) -> Result<(), OciError> {
        if head.is_success() {
            return Ok(());
        }
        Err(self.manifest_failure("pull", reference, head))
    }

    /// Whether the reference exists; any other refusal is an error.
    pub(crate) fn manifest_exists(&self, reference: &str, head: &ReplyHead) -> Result<bool, OciError> {
        match head {
            head if head.is_success() => Ok(true),
            ReplyHead { status: 404, .. } => Ok(false),
            head => Err(self.manifest_failure("head", reference, head)),
        }
    }

    /// The digest of the manifest, which a digest reference answered with another refuses.
    fn manifest_digest(&self, reference: &str, body: &[u8]) -> Result<String, OciError> {
        let received = blob_digest(body);
        self.manifest_held(reference, &received)?;
        Ok(received)
    }

    fn manifest_held(&self, reference: &str, received: &str) -> Result<(), OciError> {
        if reference.starts_with("sha256:") && received != reference {
            return Err(OciError::digest_mismatch(RegistryRead::Manifest, reference, received, &self.location()));
        }
        Ok(())
    }

    /// The manifest's layers.
    pub(crate) fn manifest_read(&self, reference: &str, body: &[u8]) -> Result<OciManifest, OciError> {
        self.manifest_digest(reference, body)?;
        let json: Value = serde_json::from_slice(body).map_err(|err| {
            oci_error(format!("OCI manifest {}:{reference} on {} is not JSON: {err}", self.repository, self.location()))
        })?;
        let layers = json
            .get("layers")
            .and_then(Value::as_array)
            .map(|layers| {
                layers
                    .iter()
                    .map(|layer| {
                        let field = |name: &str| {
                            layer.get(name).and_then(Value::as_str).map(str::to_string).ok_or_else(|| {
                                oci_error(format!(
                                    "OCI manifest {}:{reference} on {} has a layer with no string `{name}`",
                                    self.repository,
                                    self.location()
                                ))
                            })
                        };
                        Ok(OciDescriptor { media_type: field("mediaType")?, digest: field("digest")? })
                    })
                    .collect::<Result<Vec<_>, OciError>>()
            })
            .transpose()?
            .unwrap_or_default();
        Ok(OciManifest { layers })
    }

    pub(crate) fn manifest_raw(
        &self,
        reference: &str,
        head: &ReplyHead,
        bytes: Vec<u8>,
    ) -> Result<OciRawManifest, OciError> {
        let digest = self.manifest_digest(reference, &bytes)?;
        let of_itself = || {
            let json: Value = serde_json::from_slice(&bytes).ok()?;
            Some(json.get("mediaType")?.as_str()?.to_string())
        };
        let media_type = head.media_type().or_else(of_itself);
        Ok(OciRawManifest { bytes, media_type, digest })
    }

    /// What a HEAD answered, unless it names no digest.
    pub(crate) fn manifest_head(
        &self,
        reference: &str,
        head: &ReplyHead,
    ) -> Result<Option<OciManifestHead>, OciError> {
        let Some(digest) = head.content_digest.clone() else { return Ok(None) };
        self.manifest_held(reference, &digest)?;
        Ok(Some(OciManifestHead { digest, media_type: head.media_type(), size: head.content_length }))
    }

    fn blob_failure(&self, verb: &str, digest: &str, head: &ReplyHead) -> OciError {
        classified(
            format!(
                "OCI {verb} blob {digest} from {} on {} failed: {}",
                self.repository,
                self.location(),
                head.status_text
            ),
            OciFailure::Reply { status: head.status, read: RegistryRead::Blob },
        )
    }

    /// Refuses the reply to a pulled blob that serves none.
    pub(crate) fn blob_served(&self, digest: &str, head: &ReplyHead) -> Result<(), OciError> {
        if head.is_success() {
            return Ok(());
        }
        Err(self.blob_failure("pull", digest, head))
    }

    pub(crate) fn blob_head(&self, digest: &str, head: &ReplyHead) -> Result<Option<OciBlobHead>, OciError> {
        match head {
            head if head.is_success() => Ok(Some(OciBlobHead { size: head.content_length })),
            ReplyHead { status: 404, .. } => Ok(None),
            head => Err(self.blob_failure("head", digest, head)),
        }
    }

    pub(crate) fn tags(&self) -> TagPages<'_> {
        let url = self.url("tags/list?n=1000");
        TagPages { registry: self, next: Some(url), pages: 0, tags: None }
    }
}

/// A repository's tags, read page by page.
pub(crate) struct TagPages<'a> {
    registry: &'a Registry,
    next: Option<String>,
    pages: usize,
    tags: Option<Vec<String>>,
}

impl<'a> TagPages<'a> {
    /// The next page to ask for.
    pub(crate) fn exchange(&self) -> Option<Exchange<'a>> {
        let url = self.next.clone()?;
        Some(Exchange::new(self.registry, Method::Get, url, None, RegistryRead::Tags))
    }

    /// Whether a page's body follows. A repository that does not exist has none.
    pub(crate) fn served(&mut self, head: &ReplyHead) -> Result<bool, OciError> {
        let registry = self.registry;
        if head.status == 404 {
            self.next = None;
            return Ok(false);
        }
        if !head.is_success() {
            return Err(classified(
                format!(
                    "OCI list tags for {} on {} failed: {}",
                    registry.repository,
                    registry.location(),
                    head.status_text
                ),
                OciFailure::Reply { status: head.status, read: RegistryRead::Tags },
            ));
        }
        Ok(true)
    }

    pub(crate) fn page(&mut self, head: &ReplyHead, body: &[u8]) -> Result<(), OciError> {
        let registry = self.registry;
        let of = || format!("{} on {}", registry.repository, registry.location());
        let json: Value = serde_json::from_slice(body)
            .map_err(|err| oci_error(format!("OCI list tags for {} answered a body that is not JSON: {err}", of())))?;
        let tags = self.tags.get_or_insert_with(Vec::new);
        for tag in json.get("tags").and_then(Value::as_array).into_iter().flatten() {
            let tag = tag
                .as_str()
                .ok_or_else(|| oci_error(format!("OCI list tags for {} answered a tag that is not text", of())))?;
            tags.push(tag.to_string());
        }
        self.pages += 1;
        let next = head.link.as_deref().and_then(|link| registry.endpoint.next_page(link));
        // A page that names itself is the last, whatever it says follows.
        self.next = next.filter(|next| self.next.as_ref() != Some(next));
        if tags.len() > MAX_TAGS || (self.next.is_some() && self.pages >= MAX_TAGS_PAGES) {
            return Err(oci_error(format!(
                "OCI list tags for {} answered more than {MAX_TAGS} tags or {MAX_TAGS_PAGES} pages",
                of()
            )));
        }
        Ok(())
    }

    /// `None` for a repository that does not exist.
    pub(crate) fn tags(self) -> Option<Vec<String>> {
        self.tags
    }
}

/// What an exchange needs done next.
pub(crate) enum Step {
    /// Send it, and tell the [`head`](Exchange::head) it was answered with. A body that was not asked
    /// for is dropped.
    Send(OciRequest),
    /// Look up the credentials of this host, and tell [`credentials`](Exchange::credentials).
    Credentials(String),
    /// Read the last reply's body, and tell [`token`](Exchange::token).
    Token,
    /// The last reply is the answer.
    Done(ReplyHead),
}

enum State {
    Asking(Asking),
    Credentials(Challenge),
    Token { realm: String, head: ReplyHead },
    Done(ReplyHead),
}

struct Asking {
    purpose: Purpose,
    request: OciRequest,
    /// The URL asked before any redirect.
    from: String,
    hops: usize,
}

#[derive(Clone)]
enum Purpose {
    /// What is wanted, with the authorization kept for the scope, if any.
    First,
    /// The token answering a challenge.
    Token { realm: String },
    /// What is wanted, with the authorization just obtained.
    Again,
}

enum Challenge {
    Basic,
    Bearer { realm: String, params: HashMap<String, String> },
}

pub(crate) struct Exchange<'a> {
    registry: &'a Registry,
    method: Method,
    url: String,
    accept: Option<&'static str>,
    read: RegistryRead,
    scope: String,
    state: State,
}

impl<'a> Exchange<'a> {
    fn new(
        registry: &'a Registry,
        method: Method,
        url: String,
        accept: Option<&'static str>,
        read: RegistryRead,
    ) -> Self {
        let scope = registry.pull_scope();
        let kept = registry.authorizations().get(&scope).cloned();
        let mut exchange =
            Self { registry, method, url, accept, read, scope, state: State::Done(ReplyHead::default()) };
        exchange.ask(Purpose::First, kept);
        exchange
    }

    pub(crate) fn step(&self) -> Step {
        match &self.state {
            State::Asking(asking) => Step::Send(asking.request.clone()),
            State::Credentials(_) => Step::Credentials(self.registry.endpoint.authority().to_string()),
            State::Token { .. } => Step::Token,
            State::Done(head) => Step::Done(head.clone()),
        }
    }

    fn ask(&mut self, purpose: Purpose, authorization: Option<String>) {
        let request = OciRequest {
            method: self.method,
            what: "OCI registry request to",
            url: self.url.clone(),
            query: Vec::new(),
            accept: self.accept,
            authorization,
        };
        self.state = State::Asking(Asking { purpose, from: self.url.clone(), request, hops: 0 });
    }

    /// The head the request of [`Step::Send`] was answered with. Where it redirects, the next hop is
    /// asked without the query and the authorization: a redirect target is a full URL, and a registry's
    /// blob redirect points at storage that must not receive the registry's authorization.
    pub(crate) fn head(&mut self, head: ReplyHead) -> Result<(), OciError> {
        let State::Asking(asking) = &mut self.state else { return Ok(()) };
        if let (301 | 302 | 303 | 307 | 308, Some(location)) = (head.status, &head.location) {
            let next = resolve_location(&asking.request.url, location);
            return asking.redirected(self.registry, next);
        }
        match asking.purpose.clone() {
            Purpose::First if head.status == 401 => self.challenged(head.challenge),
            Purpose::First | Purpose::Again => {
                self.state = State::Done(head);
                Ok(())
            }
            Purpose::Token { realm } => {
                self.state = State::Token { realm, head };
                Ok(())
            }
        }
    }

    fn challenged(&mut self, challenge: Option<String>) -> Result<(), OciError> {
        let Some(challenge) = challenge else {
            return Err(self.unauthorized("the response carries no WWW-Authenticate challenge"));
        };
        self.state = State::Credentials(match parse_registry_challenge(&challenge) {
            RegistryChallenge::Basic => Challenge::Basic,
            RegistryChallenge::Bearer(params) => match params.get("realm").cloned() {
                Some(realm) => Challenge::Bearer { realm, params },
                None => return Err(self.unauthorized(&format!("the challenge `{challenge}` names no token realm"))),
            },
        });
        Ok(())
    }

    /// A 401 no authorization could be obtained for is reported with why, since "401" alone names
    /// neither the token service nor what it said.
    fn unauthorized(&self, cause: &str) -> OciError {
        classified(
            format!(
                "OCI registry request to {} answered 401 Unauthorized, and no authorization was obtained: {cause}.",
                self.url
            ),
            OciFailure::Reply { status: 401, read: self.read },
        )
    }

    /// The credentials of the host asked, which answer a basic challenge, and authenticate to the
    /// token service of a bearer one when there are any.
    pub(crate) fn credentials(&mut self, credential: Option<DockerCredential>) -> Result<(), OciError> {
        let State::Credentials(challenge) = &self.state else { return Ok(()) };
        let basic = credential.map(|credential| credential.basic_authorization());
        match challenge {
            Challenge::Basic => match basic {
                Some(authorization) => self.authorized(authorization),
                None => {
                    let host = self.registry.endpoint.authority();
                    return Err(self.unauthorized(&format!("no credentials are configured for {host}")));
                }
            },
            Challenge::Bearer { realm, params } => {
                let mut query = Vec::new();
                if let Some(service) = params.get("service") {
                    query.push(("service", service.clone()));
                }
                let scope = params.get("scope").filter(|scope| !scope.is_empty()).unwrap_or(&self.scope);
                query.push(("scope", scope.clone()));
                let request = OciRequest {
                    method: Method::Get,
                    what: "OCI registry auth at",
                    url: realm.clone(),
                    query,
                    accept: None,
                    authorization: basic,
                };
                let purpose = Purpose::Token { realm: realm.clone() };
                self.state = State::Asking(Asking { purpose, from: realm.clone(), request, hops: 0 });
            }
        }
        Ok(())
    }

    /// The token service's whole answer.
    pub(crate) fn token(&mut self, body: &[u8]) -> Result<(), OciError> {
        let State::Token { realm, head } = &self.state else { return Ok(()) };
        if !head.is_success() {
            let excerpt: String = String::from_utf8_lossy(body).chars().take(200).collect();
            let said = if excerpt.trim().is_empty() { String::new() } else { format!(": {}", excerpt.trim()) };
            return Err(self.unauthorized(&format!("the token service at {realm} answered {}{said}", head.status_text)));
        }
        let json: Value = serde_json::from_slice(body).map_err(|err| {
            oci_error(format!("OCI registry auth at {realm} returned a body that is not JSON: {err}"))
        })?;
        let Some(token) = json.get("token").or_else(|| json.get("access_token")).and_then(Value::as_str) else {
            return Err(self.unauthorized(&format!(
                "the token service at {realm} answered with no `token` or `access_token`"
            )));
        };
        self.authorized(format!("Bearer {token}"));
        Ok(())
    }

    fn authorized(&mut self, authorization: String) {
        self.registry.authorizations().insert(self.scope.clone(), authorization.clone());
        self.ask(Purpose::Again, Some(authorization));
    }

    /// The token service asked, for a failure to read what it answered.
    pub(crate) fn realm(&self) -> &str {
        match &self.state {
            State::Token { realm, .. } => realm,
            _ => &self.url,
        }
    }
}

impl Asking {
    fn redirected(&mut self, registry: &Registry, next: String) -> Result<(), OciError> {
        let (what, from) = (self.request.what, &self.from);
        let (scheme, rest) = next.split_once("://").unwrap_or(("", next.as_str()));
        let host = rest.split(['/', '?', '#']).next().unwrap_or("");
        let host = host.rsplit_once('@').map_or(host, |(_, host)| host);
        let plain_http =
            scheme.eq_ignore_ascii_case("http") && (registry.plain_http_allowed() || is_loopback_host(host));
        if !scheme.eq_ignore_ascii_case("https") && !plain_http {
            return Err(oci_error(format!(
                "{what} {from} was redirected to {next}, which is not HTTPS. A registry hop may use plain \
                 HTTP only on a loopback host, so it is not followed."
            )));
        }
        if self.hops == MAX_REDIRECTS {
            return Err(classified(
                format!("{what} {from} failed: more than {MAX_REDIRECTS} redirects, the last to {next}"),
                OciFailure::Unreachable,
            ));
        }
        self.hops += 1;
        self.request.url = next;
        self.request.query.clear();
        self.request.authorization = None;
        Ok(())
    }
}
