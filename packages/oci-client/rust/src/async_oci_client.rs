//! The client of `oci_client.rs` over tokio and `telorun-http-transport`, its requests cancelled by
//! dropping them. No Node twin of its own: `../../nodejs/src/oci-client.ts` is asynchronous already.
//!
//! The egress policy, TLS and the connections are the [`HttpClient`]'s, which judges the address it
//! connects to at every hop; [`egress_policy`] is `TELO_EGRESS` as it takes one.

use std::sync::Arc;
use std::time::Duration;

use telorun_egress_policy::is_public_address;
use telorun_http_transport::http::header::{ACCEPT, AUTHORIZATION, CONTENT_ENCODING};
use telorun_http_transport::{
    Body, Bytes, Deadlines, EgressPolicy, HttpClient, IncomingBody, Request, TransportError, TransportFailure,
};

use crate::docker_credentials::{docker_credentials, DockerCredential};
use crate::egress_guard::policy_active;
use crate::oci_endpoint::OciEndpoint;
use crate::oci_error::{oci_error, OciError};
use crate::registry_exchange::{
    Exchange, Method, OciBlobHead, OciManifest, OciManifestHead, OciRawManifest, OciRequest, Registry, ReplyHead,
    Step, MAX_MANIFEST_BYTES, MAX_TAGS_PAGE_BYTES, MAX_TOKEN_BYTES,
};
use crate::verified_blob::BlobVerifier;

/// One whole request, body included, where the caller states no other deadlines.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// Credentials for a registry host, or `None` for anonymous access. Asked on a blocking thread.
pub type SharedRegistryCredentials = Arc<dyn Fn(&str) -> Option<DockerCredential> + Send + Sync>;

/// `TELO_EGRESS`, read as each connection is made.
pub fn egress_policy() -> EgressPolicy {
    EgressPolicy::admitting(|address| !policy_active() || is_public_address(address))
}

/// One client per repository and endpoint; authorizations are kept per scope for its lifetime.
pub struct AsyncOciClient {
    http: HttpClient,
    registry: Registry,
    credentials: SharedRegistryCredentials,
    deadlines: Deadlines,
}

impl AsyncOciClient {
    /// The registry itself, signed in to from the process's Docker configuration.
    pub fn new(http: HttpClient, registry: &str, repository: &str) -> Self {
        Self {
            http,
            registry: Registry::new(registry, repository),
            credentials: Arc::new(docker_credentials),
            deadlines: Deadlines { overall: Some(REQUEST_TIMEOUT), ..Deadlines::default() },
        }
    }

    /// Ask `endpoint` instead of the registry itself.
    pub fn with_endpoint(mut self, endpoint: OciEndpoint) -> Self {
        self.registry.at(endpoint);
        self
    }

    /// Sign in with what `credentials` answers for a host.
    pub fn with_credentials(mut self, credentials: SharedRegistryCredentials) -> Self {
        self.credentials = credentials;
        self
    }

    /// How long each request may wait, a blob's body included.
    pub fn with_deadlines(mut self, deadlines: Deadlines) -> Self {
        self.deadlines = deadlines;
        self
    }

    async fn exchanged(&self, mut exchange: Exchange<'_>) -> Result<(ReplyHead, Reply), OciError> {
        let mut reply = Reply { body: None, encoded: false };
        loop {
            match exchange.step() {
                Step::Send(request) => {
                    let (head, answered) = self.sent(&request).await?;
                    exchange.head(head)?;
                    reply = answered;
                }
                Step::Credentials(host) => {
                    let credentials = Arc::clone(&self.credentials);
                    let looked_up = tokio::task::spawn_blocking(move || credentials(&host)).await;
                    exchange.credentials(looked_up.map_err(|err| {
                        oci_error(format!("looking up the credentials of {} failed: {err}", self.registry.location()))
                    })?)?;
                }
                Step::Token => {
                    let body = std::mem::take(&mut reply).whole(exchange.realm(), MAX_TOKEN_BYTES).await?;
                    exchange.token(&body)?;
                }
                Step::Done(head) => return Ok((head, reply)),
            }
        }
    }

    async fn sent(&self, request: &OciRequest) -> Result<(ReplyHead, Reply), OciError> {
        let mut sending = Request::builder().uri(request.target()).method(match request.method {
            Method::Get => "GET",
            Method::Head => "HEAD",
        });
        if let Some(accept) = request.accept {
            sending = sending.header(ACCEPT, accept);
        }
        if let Some(authorization) = &request.authorization {
            sending = sending.header(AUTHORIZATION, authorization);
        }
        let sending = sending.body(Body::empty()).map_err(|err| request.unreachable(&self.registry, err))?;
        let response = self.http.send(sending, self.deadlines).await.map_err(|err| match err.failure {
            TransportFailure::EgressDenied { .. } => request.refused(err),
            _ => request.unreachable(&self.registry, sentence(&err)),
        })?;
        let head = ReplyHead::new(response.status().as_u16(), response.status().to_string(), |name| {
            response.headers().get(name).and_then(|value| value.to_str().ok())
        });
        let encoded = response.headers().contains_key(CONTENT_ENCODING);
        Ok((head, Reply { body: Some(response.into_body()), encoded }))
    }

    /// The OCI manifest `reference` names, of at most [`MAX_MANIFEST_BYTES`]. A digest reference
    /// answered with another manifest is refused.
    pub async fn pull_manifest(&self, reference: &str) -> Result<OciManifest, OciError> {
        let (_, body) = self.manifest_body(reference).await?;
        self.registry.manifest_read(reference, &body)
    }

    /// The manifest `reference` names as it was served, of whatever type, under the same rules.
    pub async fn pull_raw_manifest(&self, reference: &str) -> Result<OciRawManifest, OciError> {
        let (head, body) = self.manifest_body(reference).await?;
        self.registry.manifest_raw(reference, &head, body)
    }

    async fn manifest_body(&self, reference: &str) -> Result<(ReplyHead, Vec<u8>), OciError> {
        let (head, reply) = self.exchanged(self.registry.manifest(Method::Get, reference)).await?;
        self.registry.manifest_served(reference, &head)?;
        let url = self.registry.url(&format!("manifests/{reference}"));
        Ok((head, reply.whole(&url, MAX_MANIFEST_BYTES).await?))
    }

    /// What the registry says of the manifest `reference` names, with no manifest served where it
    /// states the digest; `None` when the reference does not exist.
    pub async fn head_manifest(&self, reference: &str) -> Result<Option<OciManifestHead>, OciError> {
        let (head, _) = self.exchanged(self.registry.manifest(Method::Head, reference)).await?;
        if !self.registry.manifest_exists(reference, &head)? {
            return Ok(None);
        }
        if let Some(head) = self.registry.manifest_head(reference, &head)? {
            return Ok(Some(head));
        }
        let pulled = self.pull_raw_manifest(reference).await?;
        let size = Some(pulled.bytes.len() as u64);
        Ok(Some(OciManifestHead { digest: pulled.digest, media_type: pulled.media_type, size }))
    }

    /// What the registry says of a blob; `None` when it has none.
    pub async fn head_blob(&self, digest: &str) -> Result<Option<OciBlobHead>, OciError> {
        let (head, _) = self.exchanged(self.registry.blob(Method::Head, digest)).await?;
        self.registry.blob_head(digest, &head)
    }

    /// One blob, streamed and held to its digest as it arrives.
    pub async fn open_blob(&self, digest: &str) -> Result<AsyncOciBlob, OciError> {
        let (head, reply) = self.exchanged(self.registry.blob(Method::Get, digest)).await?;
        self.registry.blob_served(digest, &head)?;
        Ok(AsyncOciBlob {
            size: head.content_length.filter(|_| !reply.encoded),
            body: reply.body,
            verifier: BlobVerifier::new(digest, self.registry.location()),
            url: self.registry.url(&format!("blobs/{digest}")),
        })
    }

    /// The repository's tags, every page of them; empty when it does not exist.
    pub async fn list_tags(&self) -> Result<Vec<String>, OciError> {
        Ok(self.find_tags().await?.unwrap_or_default())
    }

    /// [`list_tags`](Self::list_tags), with `None` for a repository that does not exist.
    pub async fn find_tags(&self) -> Result<Option<Vec<String>>, OciError> {
        let mut pages = self.registry.tags();
        while let Some(exchange) = pages.exchange() {
            let (head, reply) = self.exchanged(exchange).await?;
            if pages.served(&head)? {
                let body = reply.whole(&self.registry.url("tags/list"), MAX_TAGS_PAGE_BYTES).await?;
                pages.page(&head, &body)?;
            }
        }
        Ok(pages.tags())
    }
}

#[derive(Default)]
struct Reply {
    body: Option<IncomingBody>,
    encoded: bool,
}

impl Reply {
    async fn whole(self, url: &str, limit: u64) -> Result<Vec<u8>, OciError> {
        let Some(body) = self.body else { return Ok(Vec::new()) };
        match body.read_to_end(limit).await {
            Ok(bytes) => Ok(bytes.to_vec()),
            Err(TransportError { failure: TransportFailure::BodyTooLarge { limit }, .. }) => {
                Err(oci_error(format!("the response from {url} is larger than {limit} bytes")))
            }
            Err(err) => Err(unread(url, &err)),
        }
    }
}

/// One blob as a registry serves it, in pieces of at most 64 KiB, failing instead of ending when they
/// are not what the digest names. Nothing is buffered, so a reader holds bytes before they are verified
/// and may act on them only once [`chunk`](Self::chunk) answers `None`. Dropping it stops the pull.
pub struct AsyncOciBlob {
    body: Option<IncomingBody>,
    verifier: BlobVerifier,
    size: Option<u64>,
    url: String,
}

impl AsyncOciBlob {
    /// The `Content-Length` the registry stated, where it stated one of the blob itself.
    pub fn size(&self) -> Option<u64> {
        self.size
    }

    pub async fn chunk(&mut self) -> Result<Option<Bytes>, OciError> {
        let chunk = match &mut self.body {
            Some(body) => body.chunk().await.map_err(|err| unread(&self.url, &err))?,
            None => None,
        };
        match &chunk {
            Some(bytes) => self.verifier.update(bytes),
            None => self.verifier.finish()?,
        }
        Ok(chunk)
    }
}

fn unread(url: &str, error: &TransportError) -> OciError {
    oci_error(format!("reading the response from {url} failed: {}", sentence(error)))
}

/// A transport's failure inside a sentence of ours.
fn sentence(error: &TransportError) -> &str {
    error.message.strip_suffix('.').unwrap_or(&error.message)
}
