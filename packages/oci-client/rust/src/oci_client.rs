//! An OCI distribution (registry v2) client for one repository at one endpoint. Twins
//! `../../nodejs/src/oci-client.ts`.
//!
//! **The read half**, blocking: what is asked and what the answers mean is `registry_exchange.rs`,
//! which `async_oci_client.rs` drives as well. Every request follows `TELO_EGRESS`
//! (`egress_guard.rs`), judged as it connects — to the registry, the token realm, and each redirect hop.

use std::io::Read;
use std::time::Duration;

use ureq::http::Response;
use ureq::{Agent, Body};

use crate::content_digest::blob_digest;
use crate::docker_credentials::{docker_credentials, RegistryCredentials};
use crate::egress_guard::{EgressAgent, EgressRefusal};
use crate::oci_endpoint::OciEndpoint;
use crate::oci_error::{oci_error, OciError};
use crate::registry_exchange::{
    Exchange, Method, OciBlobHead, OciManifest, OciManifestHead, OciRawManifest, Registry, ReplyHead, Step,
    MAX_MANIFEST_BYTES, MAX_TAGS_PAGE_BYTES,
};
use crate::verified_blob::OciBlob;

/// Establishing a connection, TLS included.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
/// One whole request, body included. Generous, because a layer may be a large
/// native binary; bounded, because a caller is synchronous and a registry
/// that accepts a connection and stops answering would otherwise hang the run.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// One client per repository and endpoint; authorizations are kept per scope for its
/// lifetime, so a repository pays one handshake rather than one per request.
pub struct OciClient {
    registry: Registry,
    credentials: RegistryCredentials,
    agent: EgressAgent,
}

impl OciClient {
    /// The registry itself, signed in to from the process's Docker configuration.
    pub fn new(registry: &str, repository: &str) -> Self {
        let agent = EgressAgent::new(
            Agent::config_builder()
                // A 401 is half of the handshake, not a failure to raise.
                .http_status_as_error(false)
                // Followed by the exchange, which decides where a hop may lead.
                .max_redirects(0)
                .timeout_connect(Some(CONNECT_TIMEOUT))
                .timeout_global(Some(REQUEST_TIMEOUT))
                .build(),
        );
        Self { registry: Registry::new(registry, repository), credentials: Box::new(docker_credentials), agent }
    }

    /// Ask `endpoint` instead of the registry itself.
    pub fn with_endpoint(mut self, endpoint: OciEndpoint) -> Self {
        self.registry.at(endpoint);
        self
    }

    /// Sign in with what `credentials` answers for a host.
    pub fn with_credentials(mut self, credentials: RegistryCredentials) -> Self {
        self.credentials = credentials;
        self
    }

    fn exchanged(&self, mut exchange: Exchange<'_>) -> Result<(ReplyHead, Option<Response<Body>>), OciError> {
        let mut reply = None;
        loop {
            match exchange.step() {
                Step::Send(request) => {
                    let mut sending = match request.method {
                        Method::Get => self.agent.get(&request.url),
                        Method::Head => self.agent.head(&request.url),
                    };
                    for (key, value) in &request.query {
                        sending = sending.query(*key, value);
                    }
                    if let Some(accept) = request.accept {
                        sending = sending.header("accept", accept);
                    }
                    if let Some(authorization) = &request.authorization {
                        sending = sending.header("authorization", authorization);
                    }
                    let response = sending.call().map_err(|err| match EgressRefusal::of(&err) {
                        Some(refusal) => request.refused(refusal),
                        None => request.unreachable(&self.registry, err),
                    })?;
                    let head = ReplyHead::new(response.status().as_u16(), response.status().to_string(), |name| {
                        response.headers().get(name).and_then(|value| value.to_str().ok())
                    });
                    exchange.head(head)?;
                    reply = Some(response);
                }
                Step::Credentials(host) => exchange.credentials((self.credentials)(&host))?,
                Step::Token => {
                    let body = match reply.take() {
                        Some(response) => read_body(response, exchange.realm(), None)?,
                        None => Vec::new(),
                    };
                    exchange.token(&body)?;
                }
                Step::Done(head) => return Ok((head, reply)),
            }
        }
    }

    /// The OCI manifest `reference` names. A digest reference answered with another
    /// manifest is refused.
    pub fn pull_manifest(&self, reference: &str) -> Result<OciManifest, OciError> {
        let (_, body) = self.manifest_body(reference, None)?;
        self.registry.manifest_read(reference, &body)
    }

    /// The manifest `reference` names as it was served, of whatever type. A digest reference answered
    /// with another manifest is refused, as is one over [`MAX_MANIFEST_BYTES`].
    pub fn pull_raw_manifest(&self, reference: &str) -> Result<OciRawManifest, OciError> {
        let (head, body) = self.manifest_body(reference, Some(MAX_MANIFEST_BYTES))?;
        self.registry.manifest_raw(reference, &head, body)
    }

    fn manifest_body(&self, reference: &str, limit: Option<u64>) -> Result<(ReplyHead, Vec<u8>), OciError> {
        let (head, reply) = self.exchanged(self.registry.manifest(Method::Get, reference))?;
        self.registry.manifest_served(reference, &head)?;
        let url = self.registry.url(&format!("manifests/{reference}"));
        Ok((head, self.whole(reply, &url, limit)?))
    }

    fn whole(&self, reply: Option<Response<Body>>, url: &str, limit: Option<u64>) -> Result<Vec<u8>, OciError> {
        reply.map_or_else(|| Ok(Vec::new()), |response| read_body(response, url, limit))
    }

    /// What the registry says of the manifest `reference` names, with no manifest served where it
    /// states the digest; `None` when the reference does not exist.
    pub fn head_manifest(&self, reference: &str) -> Result<Option<OciManifestHead>, OciError> {
        let (head, _) = self.exchanged(self.registry.manifest(Method::Head, reference))?;
        if !self.registry.manifest_exists(reference, &head)? {
            return Ok(None);
        }
        if let Some(head) = self.registry.manifest_head(reference, &head)? {
            return Ok(Some(head));
        }
        let pulled = self.pull_raw_manifest(reference)?;
        let size = Some(pulled.bytes.len() as u64);
        Ok(Some(OciManifestHead { digest: pulled.digest, media_type: pulled.media_type, size }))
    }

    /// The digest of the OCI manifest `reference` names now: the registry's
    /// `Docker-Content-Digest`, else the hash of the manifest body. `None` when the
    /// reference does not exist. Read with a GET; [`head_manifest`](Self::head_manifest) asks with a HEAD.
    pub fn manifest_digest(&self, reference: &str) -> Result<Option<String>, OciError> {
        let (head, reply) = self.exchanged(self.registry.manifest(Method::Get, reference))?;
        if !self.registry.manifest_exists(reference, &head)? {
            return Ok(None);
        }
        let body = self.whole(reply, &self.registry.url(&format!("manifests/{reference}")), None)?;
        Ok(Some(head.content_digest.unwrap_or_else(|| blob_digest(&body))))
    }

    /// What the registry says of a blob; `None` when it has none.
    pub fn head_blob(&self, digest: &str) -> Result<Option<OciBlobHead>, OciError> {
        let (head, _) = self.exchanged(self.registry.blob(Method::Head, digest))?;
        self.registry.blob_head(digest, &head)
    }

    /// One blob, streamed and held to its digest as it arrives.
    pub fn open_blob(&self, digest: &str) -> Result<OciBlob, OciError> {
        let (head, reply) = self.exchanged(self.registry.blob(Method::Get, digest))?;
        self.registry.blob_served(digest, &head)?;
        let response = reply.ok_or_else(|| oci_error(format!("OCI pull blob {digest} was answered with no body")))?;
        Ok(OciBlob::new(response.into_body(), digest, self.registry.location()))
    }

    /// One blob whole, verified against its digest.
    pub fn pull_blob(&self, digest: &str) -> Result<Vec<u8>, OciError> {
        let mut blob = self.open_blob(digest)?;
        let mut bytes = Vec::new();
        match blob.read_to_end(&mut bytes) {
            Ok(_) => Ok(bytes),
            Err(err) => Err(OciError::of_read(err, |err| {
                format!("reading the response from {} failed: {err}", self.registry.url(&format!("blobs/{digest}")))
            })),
        }
    }

    /// The repository's tags, every page of them; empty when it does not exist.
    pub fn list_tags(&self) -> Result<Vec<String>, OciError> {
        Ok(self.find_tags()?.unwrap_or_default())
    }

    /// [`list_tags`](Self::list_tags), with `None` for a repository that does not exist.
    pub fn find_tags(&self) -> Result<Option<Vec<String>>, OciError> {
        let mut pages = self.registry.tags();
        while let Some(exchange) = pages.exchange() {
            let (head, reply) = self.exchanged(exchange)?;
            if pages.served(&head)? {
                let body = self.whole(reply, &self.registry.url("tags/list"), Some(MAX_TAGS_PAGE_BYTES))?;
                pages.page(&head, &body)?;
            }
        }
        Ok(pages.tags())
    }
}

/// A whole body, of at most `limit` bytes where one is given.
fn read_body(mut response: Response<Body>, url: &str, limit: Option<u64>) -> Result<Vec<u8>, OciError> {
    let mut bytes = Vec::new();
    let reader = response.body_mut().as_reader();
    reader
        .take(limit.map_or(u64::MAX, |limit| limit + 1))
        .read_to_end(&mut bytes)
        .map_err(|err| oci_error(format!("reading the response from {url} failed: {err}")))?;
    match limit {
        Some(limit) if bytes.len() as u64 > limit => {
            Err(oci_error(format!("the response from {url} is larger than {limit} bytes")))
        }
        _ => Ok(bytes),
    }
}

#[cfg(test)]
mod tests {
    use std::io::{ErrorKind, Write};
    use std::net::TcpListener;
    use std::thread;

    use telorun_egress_policy::DestinationList;

    use super::*;

    /// In here because `TELO_EGRESS` admits no loopback registry for a public caller to be redirected from.
    #[test]
    fn a_blob_redirected_to_a_refused_address_is_refused_with_no_connection_to_it() {
        let storage = TcpListener::bind("127.0.0.1:0").unwrap();
        storage.set_nonblocking(true).unwrap();
        let location = format!("http://{}/blob", storage.local_addr().unwrap());
        let registry = TcpListener::bind("127.0.0.1:0").unwrap();
        let host = registry.local_addr().unwrap().to_string();
        let answering = thread::spawn(move || {
            let (mut stream, _) = registry.accept().unwrap();
            // The request is read whole, or closing the connection resets it.
            let _ = stream.read(&mut [0; 4096]).unwrap();
            write!(stream, "HTTP/1.1 307 Moved\r\nlocation: {location}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n")
                .unwrap();
        });

        let mut client = OciClient::new(&host, "acme/tool").with_credentials(Box::new(|_| None));
        let config = Agent::config_builder().http_status_as_error(false).max_redirects(0).build();
        client.agent = EgressAgent::judging(config, DestinationList::new([&host]).unwrap(), || true);
        let refused = client.pull_blob(&blob_digest(b"")).unwrap_err();
        answering.join().unwrap();

        assert_eq!(refused.failure, None);
        assert!(refused.message.contains("Connection to 127.0.0.1 refused"), "{refused}");
        assert_eq!(storage.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
    }
}
