//! Reads one repository from the places `TELO_OCI_MIRRORS` gives its registry. Mirrors
//! `../../../../nodejs/src/transports/oci/oci-pull-client.ts`.
//!
//! A mirror is signed in to from the Docker configuration under its own host. The registry
//! itself is pulled anonymously, which Node's transport does not do: a module a registry
//! serves only with credentials cannot be imported by this kernel.

use telorun_oci_client::{OciClient, OciEndpoint, OciError, OciFailure, OciRawManifest};

use crate::transports::oci::oci_mirrors::OciMirrors;

/// One place a pull is asked.
pub struct PullPlace<C> {
    pub client: C,
    /// How failure text names it.
    pub address: String,
    pub mirror: bool,
}

/// What a pull answered, and the mirror that answered it.
#[derive(Debug)]
pub struct Pulled<T> {
    pub value: T,
    pub mirror: Option<String>,
}

/// A pull that failed: the failure of the last place asked, and — where it went through
/// mirrors — what was asked, in order, and the mirror that failed.
#[derive(Debug)]
pub struct PullError {
    pub error: OciError,
    pub asked_of: Vec<String>,
    pub mirror: Option<String>,
}

impl PullError {
    pub fn message(&self) -> String {
        if self.asked_of.len() > 1 {
            format!("{} (asked of {})", self.error.message, self.asked_of.join(", then "))
        } else {
            self.error.message.clone()
        }
    }
}

/// A reply saying the place holds none of what was asked — the only one after which the
/// next place is.
fn is_absent_reply(error: &OciError) -> bool {
    matches!(error.failure, Some(OciFailure::Reply { status: 404 | 410, .. }))
}

/// Ask each place in order until one answers with anything but an absence.
///
/// Panics when given no place: `OciMirrors::endpoints_of` always answers one.
pub fn pull_in_order<T, C>(
    places: &[PullPlace<C>],
    mut attempt: impl FnMut(&C) -> Result<T, OciError>,
    is_absent: impl Fn(&T) -> bool,
) -> Result<Pulled<T>, PullError> {
    let (last, before) = places.split_last().expect("a pull has a place to ask");
    let mut asked: Vec<String> = Vec::new();
    for place in before {
        asked.push(place.address.clone());
        match attempt(&place.client) {
            Ok(value) if is_absent(&value) => {}
            Err(error) if is_absent_reply(&error) => {}
            answer => return ended(places, place, asked, answer),
        }
    }
    asked.push(last.address.clone());
    ended(places, last, asked, attempt(&last.client))
}

fn ended<T, C>(
    places: &[PullPlace<C>],
    place: &PullPlace<C>,
    asked: Vec<String>,
    answer: Result<T, OciError>,
) -> Result<Pulled<T>, PullError> {
    let mirror = place.mirror.then(|| place.address.clone());
    match answer {
        Ok(value) => Ok(Pulled { value, mirror }),
        Err(error) => {
            let asked_of = if places.iter().any(|place| place.mirror) { asked } else { Vec::new() };
            Err(PullError { error, asked_of, mirror })
        }
    }
}

pub struct OciPullClient {
    places: Vec<PullPlace<OciClient>>,
}

impl OciPullClient {
    pub fn new(registry: &str, repository: &str, mirrors: &OciMirrors) -> Self {
        let place = |endpoint: OciEndpoint| {
            let (address, mirror) = (endpoint.address(), endpoint.namespace.is_some());
            let client = OciClient::new(registry, repository).with_endpoint(endpoint);
            let client = if mirror { client } else { client.with_credentials(Box::new(|_| None)) };
            PullPlace { client, address, mirror }
        };
        Self { places: mirrors.endpoints_of(registry).into_iter().map(place).collect() }
    }

    /// The manifest `reference` names as it was served, with the digest of its bytes —
    /// what a tag reached, read in the one request that served it.
    pub fn pull_raw_manifest(&self, reference: &str) -> Result<Pulled<OciRawManifest>, PullError> {
        pull_in_order(&self.places, |client| client.pull_raw_manifest(reference), |_| false).map_err(anonymous_refusal)
    }

    pub fn pull_blob(&self, digest: &str) -> Result<Pulled<Vec<u8>>, PullError> {
        pull_in_order(&self.places, |client| client.pull_blob(digest), |_| false).map_err(anonymous_refusal)
    }

    /// `None` when no place has the reference.
    pub fn manifest_digest(&self, reference: &str) -> Result<Option<String>, PullError> {
        pull_in_order(&self.places, |client| client.manifest_digest(reference), Option::is_none)
            .map(|pulled| pulled.value)
            .map_err(anonymous_refusal)
    }
}

/// A 401 of the registry itself, with why this kernel cannot answer it.
fn anonymous_refusal(mut failure: PullError) -> PullError {
    if failure.mirror.is_none() && matches!(failure.error.failure, Some(OciFailure::Reply { status: 401, .. })) {
        failure.error.message.push_str(
            " This kernel pulls anonymously; a module a registry serves only with credentials cannot be imported here.",
        );
    }
    failure
}
