//! `oci://host/repo@reference` modules read from an OCI distribution registry.
//!
//! No Node file of this name: in Node this is the read half of
//! `transports/oci/oci-transport.ts`, an `OciTransport` that also publishes,
//! lists versions and rewrites refs. This kernel does none of those, and its
//! manifest loader takes plain `ManifestSource`s rather than transports, so the
//! read half lives among the other sources.
//!
//! Two operations, both verified: reading a manifest pulls only the manifest
//! layer and checks it against the import pin; fetching a payload layer pulls a
//! blob by the digest the pinned index names and checks the bytes against it. A
//! read records the OCI manifest digest it was served, which is what the manifest
//! cache files a tag's copy under.

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use telo_analyzer::sources::integrity::verify_integrity;
use telo_analyzer::sources::oci_ref::{is_oci_ref, parse_oci_ref, OCI_SCHEME};
use telo_analyzer::sources::source_failure::{ManifestSourceFailure, SourceFailureKind};
use serde_json::Value;
use telorun_oci_client::{OciDescriptor, OciFailure, RegistryRead};
use telo_analyzer::{LoadError, ManifestSource, ReadManifest, DEFAULT_MANIFEST_FILENAME};

use crate::bundle::files_integrity::PayloadFile;
use crate::bundle::module_artifact::LayerFetcher;
use crate::bundle::tar::read_tar_gz;
use crate::error::KernelError;
use crate::transports::oci::oci_mirrors::OciMirrors;
use crate::transports::oci::oci_pull_client::{OciPullClient, PullError};
use crate::transports::oci::telo_media_types::{TELO_LEGACY_LAYER_MEDIA_TYPE, TELO_MANIFEST_LAYER_MEDIA_TYPE};

/// Cheap to clone: the loader holds one handle and every module artifact
/// another, sharing one client (and one authorization cache) per repository.
#[derive(Clone, Default)]
pub struct OciSource {
    clients: Rc<RefCell<HashMap<String, Rc<OciPullClient>>>>,
    /// The OCI manifest digest each read was served, by canonical source
    /// (`oci://<host>/<repo>@<reference>`); overwritten by every read.
    served: Rc<RefCell<HashMap<String, String>>>,
    /// Where pulls are asked; the process's `TELO_OCI_MIRRORS` when absent.
    mirrors: Option<Rc<OciMirrors>>,
}

impl OciSource {
    /// A source pulling through `mirrors` rather than the process's.
    pub fn through(mirrors: OciMirrors) -> Self {
        Self { mirrors: Some(Rc::new(mirrors)), ..Self::default() }
    }

    fn client(&self, host: &str, repo: &str) -> Result<Rc<OciPullClient>, KernelError> {
        let key = format!("{host}/{repo}");
        if let Some(client) = self.clients.borrow().get(&key) {
            return Ok(Rc::clone(client));
        }
        let client = Rc::new(match &self.mirrors {
            Some(mirrors) => OciPullClient::new(host, repo, mirrors),
            None => OciPullClient::new(host, repo, &OciMirrors::of_process()?),
        });
        self.clients.borrow_mut().insert(key, Rc::clone(&client));
        Ok(client)
    }

    /// The digest of the OCI manifest `reference` resolves to at the registry now, `None`
    /// when it does not exist — what the `check` freshness pass compares a cached tag with.
    pub fn manifest_digest(&self, reference: &str) -> Result<Option<String>, String> {
        let parsed = parse_oci_ref(reference).map_err(|err| err.message)?;
        self.client(&parsed.host, &parsed.repo)
            .map_err(|err| err.message)?
            .manifest_digest(&parsed.reference)
            .map_err(|err| err.message())
    }

    /// The digest of the OCI manifest this source's last read of `reference` was
    /// served — what the tag it names reached — or `None` when it read none.
    pub fn served_digest(&self, reference: &str) -> Option<String> {
        let parsed = parse_oci_ref(reference).ok()?;
        let source = format!("{OCI_SCHEME}{}/{}@{}", parsed.host, parsed.repo, parsed.reference);
        self.served.borrow().get(&source).cloned()
    }

    /// Pull only the manifest layer and return its verified `telo.yaml`.
    ///
    /// The OCI manifest is fetched by a usually-mutable reference and never
    /// hashed, so it only locates the blob; the pin then verifies that blob's
    /// `telo.yaml`, which is what makes addressing the rest from its index safe.
    /// A pre-layers single-blob artifact contains `telo.yaml` too and is read
    /// the same way.
    fn pull_manifest_layer(&self, reference: &str) -> Result<ReadManifest, LoadError> {
        let parsed = parse_oci_ref(reference).map_err(|err| LoadError::Failed(err.message))?;
        let client = self.client(&parsed.host, &parsed.repo).map_err(|err| LoadError::Failed(err.message))?;
        let location = format!("{OCI_SCHEME}{}/{}@{}", parsed.host, parsed.repo, parsed.reference);
        let failed = |err: PullError| oci_source_failure(err, reference, &location);
        let manifest = client.pull_raw_manifest(&parsed.reference).map_err(failed)?.value;
        let layers = manifest_layers(&manifest.bytes)
            .map_err(|detail| LoadError::Failed(format!("OCI manifest of {reference} {detail}")))?;
        let layer = layers
            .iter()
            .find(|l| l.media_type == TELO_MANIFEST_LAYER_MEDIA_TYPE)
            .or_else(|| layers.iter().find(|l| l.media_type == TELO_LEGACY_LAYER_MEDIA_TYPE))
            .or_else(|| layers.first())
            .ok_or_else(|| LoadError::Failed(format!("OCI artifact {reference} has no layers")))?;
        let pulled = client.pull_blob(&layer.digest).map_err(failed)?;
        let (blob, mirror) = (pulled.value, pulled.mirror);
        let entries = read_tar_gz(&blob).map_err(|err| {
            LoadError::Failed(format!("OCI artifact {reference} manifest layer is not a readable tar.gz: {err}"))
        })?;
        let content = match entries.into_iter().find(|e| e.name() == DEFAULT_MANIFEST_FILENAME) {
            None => {
                return Err(LoadError::Failed(format!(
                    "OCI artifact {reference} manifest layer does not contain {DEFAULT_MANIFEST_FILENAME}"
                )))
            }
            Some(PayloadFile::Link { .. }) => {
                return Err(LoadError::Failed(format!(
                    "OCI artifact {reference} manifest layer carries {DEFAULT_MANIFEST_FILENAME} as a symbolic link; it must be a regular file."
                )))
            }
            Some(PayloadFile::Regular { content, .. }) => content,
        };
        // Telo's inline hash is authoritative; the OCI digest only corroborates.
        if let Some(integrity) = &parsed.integrity {
            let served = match mirror {
                Some(mirror) => format!("{reference} (served by the mirror {mirror})"),
                None => reference.to_string(),
            };
            verify_integrity(&content, integrity, &served).map_err(|err| LoadError::Failed(err.message))?;
        }
        let text = String::from_utf8(content).map_err(|err| {
            LoadError::Failed(format!("OCI artifact {reference} carries a {DEFAULT_MANIFEST_FILENAME} that is not UTF-8: {err}"))
        })?;
        self.served.borrow_mut().insert(location.clone(), manifest.digest);
        Ok(ReadManifest { text, source: location })
    }
}

/// The layer list of an OCI manifest's bytes.
fn manifest_layers(bytes: &[u8]) -> Result<Vec<OciDescriptor>, String> {
    let json: Value = serde_json::from_slice(bytes).map_err(|err| format!("is not JSON: {err}"))?;
    let Some(layers) = json.get("layers") else { return Ok(Vec::new()) };
    let layers = layers.as_array().ok_or("has a `layers` that is not a list")?;
    layers
        .iter()
        .map(|layer| {
            let field = |name: &str| {
                layer
                    .get(name)
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .ok_or_else(|| format!("has a layer with no string `{name}`"))
            };
            Ok(OciDescriptor { media_type: field("mediaType")?, digest: field("digest")? })
        })
        .collect()
}

/// A read's failure as the closed source-failure set, at the transport's boundary: the
/// registry answering 404 for the manifest a reference names is `not-found`, any other
/// non-2xx reply `refused`, a request that reached no host `unreachable`. Anything else — an
/// egress refusal, altered bytes, a malformed artifact — is no source failure and keeps its
/// own words.
fn oci_source_failure(failed: PullError, reference: &str, location: &str) -> LoadError {
    let (kind, status) = match &failed.error.failure {
        Some(OciFailure::Reply { status: 404, read: RegistryRead::Manifest }) => (SourceFailureKind::NotFound, None),
        Some(OciFailure::Reply { status, .. }) => (SourceFailureKind::Refused, Some(*status)),
        Some(OciFailure::Unreachable) => (SourceFailureKind::Unreachable, None),
        Some(OciFailure::DigestMismatch { read, expected, received }) => {
            let host = served_by(&failed);
            return LoadError::Failed(match read {
                RegistryRead::Manifest => format!(
                    "OCI manifest digest mismatch reading {reference}: requested {expected}, received {received}. \
                     {host} returned a different manifest than the digest names."
                ),
                // A tag list has no digest to be held to.
                RegistryRead::Blob | RegistryRead::Tags => format!(
                    "Blob digest mismatch reading the manifest layer of {reference}: requested {expected}, \
                     received {received}. {host} returned different bytes than were addressed."
                ),
            });
        }
        None => return LoadError::Failed(failed.message()),
    };
    LoadError::Source(ManifestSourceFailure {
        status,
        asked_of: failed.asked_of,
        ..ManifestSourceFailure::new(kind, location)
    })
}

fn served_by(failed: &PullError) -> String {
    match &failed.mirror {
        Some(mirror) => format!("The mirror {mirror}"),
        None => "The registry".to_string(),
    }
}

impl ManifestSource for OciSource {
    fn supports(&self, path_or_url: &str) -> bool {
        is_oci_ref(path_or_url)
    }

    fn read(&self, path_or_url: &str) -> Result<ReadManifest, LoadError> {
        self.pull_manifest_layer(path_or_url)
    }

    /// A module read out of an artifact names its partials and nested libraries inside the
    /// artifact, which this kernel does not read.
    fn resolve_relative(&self, base: &str, relative: &str) -> Result<String, LoadError> {
        Err(LoadError::Unsupported(format!(
            "'{relative}' is a path inside the oci:// artifact {base}; this kernel does not read a file shipped inside another artifact"
        )))
    }
}

impl LayerFetcher for OciSource {
    /// Pull one payload layer by the `blob` digest the pinned index supplies —
    /// never through the OCI layer list — and verify the transfer against it.
    /// Content verification is the artifact's, which holds the `integrity`.
    fn fetch_layer(&self, pinned_ref: &str, digest: &str) -> Result<Vec<PayloadFile>, KernelError> {
        let failed = |message: String| KernelError::new("ERR_MODULE_LAYER_FETCH_FAILED", message);
        let parsed = parse_oci_ref(pinned_ref).map_err(|err| failed(err.message))?;
        let tar = match self.client(&parsed.host, &parsed.repo)?.pull_blob(digest) {
            Ok(pulled) => pulled.value,
            Err(err) => {
                return Err(match &err.error.failure {
                    Some(OciFailure::DigestMismatch { expected, received, .. }) => KernelError::new(
                        "ERR_MODULE_LAYER_INTEGRITY",
                        format!(
                            "Blob digest mismatch fetching a layer of {pinned_ref}: requested {expected}, received {received}. \
                             {} returned different bytes than were addressed.",
                            served_by(&err)
                        ),
                    ),
                    _ => failed(err.message()),
                })
            }
        };
        read_tar_gz(&tar).map_err(|err| {
            failed(format!("the layer {digest} of {pinned_ref} is not a readable tar.gz: {err}"))
        })
    }
}
