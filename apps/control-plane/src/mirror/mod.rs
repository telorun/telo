//! What others publish, held here: registries' manifests and blobs, and the files modules are built from.
//! What was fetched once is served when where it came from cannot be asked. No Node twin.
//!
//! Nothing here is trusted: whoever reads it holds it to a digest, a pin or a signature of its own.

pub mod bundles;
pub mod cache;
pub mod registry;
pub mod releases;
pub mod sources;
pub mod unreleased;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use telorun_http_transport::HttpClient;
use telorun_oci_client::{OciError, OciFailure};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio::time::timeout;

use crate::blobs::BlobError;
use crate::bounds::{MIRROR_FETCHES, MIRROR_UNREACHABLE, MIRROR_UNREACHABLE_HOSTS, MIRROR_WAIT};
use crate::error::Failure;
use crate::model::archives::blob_failure;
use crate::protocol::refusal::Refusal;

pub struct Mirror {
    /// Registries, as the operator's network reaches them.
    registries: HttpClient,
    /// Public addresses over TLS, and nothing else.
    sources: HttpClient,
    fetches: Arc<Semaphore>,
    /// Hosts that could not be reached a moment ago, so that what is cached is served without waiting for
    /// each of them again. A hint of this replica's.
    unreachable: Mutex<HashMap<String, Instant>>,
    /// Sources over plain HTTP too, for a test.
    pub(crate) plain_sources: bool,
    /// Registries a test stands in for: each one's name, and the origin asked in its place.
    stand_ins: Vec<(String, String)>,
    /// Where a package of npm's default registry is asked in its place, ending in `/`.
    package_upstream: Option<url::Url>,
}

/// Why something is not to be had.
#[derive(Debug)]
pub enum MirrorFailure {
    /// Where it would be said there is none.
    Missing(String),
    /// Where it would be cannot be asked, and nothing is held of it.
    Unreachable(String),
    /// Too much is being fetched.
    Busy,
    Failure(Failure),
}

impl MirrorFailure {
    /// As a sentence for whoever asked.
    pub fn detail(&self) -> String {
        match self {
            Self::Missing(why) | Self::Unreachable(why) => why.clone(),
            Self::Busy => "too much is being fetched just now".to_owned(),
            Self::Failure(_) => "the control plane failed".to_owned(),
        }
    }
}

impl From<Failure> for MirrorFailure {
    fn from(failure: Failure) -> Self {
        Self::Failure(failure)
    }
}

impl From<BlobError> for MirrorFailure {
    fn from(error: BlobError) -> Self {
        Self::Failure(blob_failure(error))
    }
}

impl From<MirrorFailure> for Failure {
    fn from(failure: MirrorFailure) -> Self {
        use telorun_deploy_protocol::ProblemCode;
        match failure {
            MirrorFailure::Missing(why) => Refusal::new(ProblemCode::NotFound).detail(why).into(),
            MirrorFailure::Unreachable(why) => Refusal::new(ProblemCode::InternalError).status(502).detail(why).into(),
            MirrorFailure::Busy => Refusal::busy().into(),
            MirrorFailure::Failure(failure) => failure,
        }
    }
}

impl Mirror {
    pub fn new(
        registries: HttpClient,
        sources: HttpClient,
        plain_sources: bool,
        stand_ins: Vec<(String, String)>,
        package_upstream: Option<url::Url>,
    ) -> Self {
        Self {
            registries,
            sources,
            fetches: Arc::new(Semaphore::new(MIRROR_FETCHES)),
            unreachable: Mutex::default(),
            plain_sources,
            stand_ins,
            package_upstream,
        }
    }

    /// The origin a test asks in a registry's place.
    fn stand_in(&self, registry: &str) -> Option<&str> {
        self.stand_ins.iter().find(|(name, _)| name == registry).map(|(_, origin)| origin.as_str())
    }

    /// Room for one more fetch, waited for a while: a preparation asks for many things at once.
    async fn turn(&self) -> Result<OwnedSemaphorePermit, MirrorFailure> {
        match timeout(MIRROR_WAIT, Arc::clone(&self.fetches).acquire_owned()).await {
            Ok(Ok(permit)) => Ok(permit),
            _ => Err(MirrorFailure::Busy),
        }
    }

    fn hosts(&self) -> std::sync::MutexGuard<'_, HashMap<String, Instant>> {
        self.unreachable.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn was_unreachable(&self, host: &str) -> bool {
        self.hosts().get(host).is_some_and(|at| at.elapsed() < MIRROR_UNREACHABLE)
    }

    fn note(&self, host: &str, reached: bool) {
        let mut hosts = self.hosts();
        if reached {
            hosts.remove(host);
        } else {
            if hosts.len() >= MIRROR_UNREACHABLE_HOSTS {
                hosts.clear();
            }
            hosts.insert(host.to_owned(), Instant::now());
        }
    }

    /// Why a registry did not answer with what it was asked for.
    fn failed(&self, host: &str, error: &OciError) -> MirrorFailure {
        let why = error.message.clone();
        match &error.failure {
            Some(OciFailure::Reply { status: 401 | 403 | 404 | 410, .. }) => {
                self.note(host, true);
                MirrorFailure::Missing(why)
            }
            Some(OciFailure::Reply { .. }) => {
                self.note(host, true);
                MirrorFailure::Unreachable(why)
            }
            Some(OciFailure::DigestMismatch { .. }) => MirrorFailure::Unreachable(why),
            Some(OciFailure::Unreachable) | None => {
                self.note(host, false);
                MirrorFailure::Unreachable(why)
            }
        }
    }
}

/// What a connection waits for before something held is served in its place.
pub const CONNECT: Duration = Duration::from_secs(10);
