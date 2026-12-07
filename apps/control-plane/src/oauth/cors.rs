//! What a page of another origin may read (CORS): the documents read without a credential by anyone, the
//! credentialed routes by the admitted origins alone, and those refused a page of any other. No cookie is ever
//! allowed. No Node twin.

use telorun_deploy_protocol::{ProblemCode, CERTIFICATES_PATH};
use telorun_http_transport::http::header::{
    ACCESS_CONTROL_ALLOW_HEADERS, ACCESS_CONTROL_ALLOW_METHODS, ACCESS_CONTROL_ALLOW_ORIGIN,
    ACCESS_CONTROL_EXPOSE_HEADERS, ACCESS_CONTROL_MAX_AGE, VARY,
};

use super::{DEVICE_PATH, JWKS_PATH, METADATA_PATH, REVOKE_PATH, TOKEN_PATH};
use crate::error::Failure;
use crate::host::Host;
use crate::identity::origins::admitted;
use crate::in_read;
use crate::protocol::discovery::GENERATION_PATH;
use crate::protocol::message::Outgoing;
use crate::protocol::refusal::Refusal;

pub const DISCOVERY_PATH: &str = "/.well-known/telo-deploy";
const ALLOWED_HEADERS: &str = "Authorization, DPoP, Content-Type, If-Match, Idempotency-Key, Last-Event-ID";
const EXPOSED_HEADERS: &str = "DPoP-Nonce, WWW-Authenticate, ETag, Retry-After";
const PREFLIGHT_SECONDS: &str = "600";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Class {
    /// Read without a credential: any page may.
    Public,
    /// Takes a credential or answers one: only an admitted page may, and any other is refused.
    Credentialed,
    /// Shared with no page.
    Unshared,
}

pub fn class_of(host: &Host, path: &str) -> Class {
    let root = host.root.as_str();
    let below_well_known = |known: &str| path.strip_prefix(known) == Some(root);
    if below_well_known(DISCOVERY_PATH)
        || below_well_known(METADATA_PATH)
        || below_well_known(crate::runner::RESOURCE_METADATA_PATH)
        || path == CERTIFICATES_PATH
    {
        return Class::Public;
    }
    let Some(below) = path.strip_prefix(root) else { return Class::Unshared };
    if below == JWKS_PATH {
        return Class::Public;
    }
    let generation = below.strip_prefix(GENERATION_PATH).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'));
    if matches!(below, TOKEN_PATH | REVOKE_PATH | DEVICE_PATH) || generation || crate::server::is_runner(below) {
        return Class::Credentialed;
    }
    Class::Unshared
}

/// How an answer is shared with the page that asked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Sharing {
    Nothing,
    Anyone,
    Origin(String),
}

/// How a request from a page at `origin` is shared; a credentialed route refuses an origin it does not admit.
pub async fn judge(host: &Host, class: Class, origin: Option<&str>) -> Result<Sharing, Failure> {
    match (class, origin) {
        (Class::Public, _) => Ok(Sharing::Anyone),
        (Class::Credentialed, Some(origin)) => {
            let fits = in_read!(&host.store, tx => admitted(&tx, &host.origins, origin).await)?;
            if !fits {
                let refusal = Refusal::new(ProblemCode::OriginNotAllowed).detail(format!(
                    "{} is not an origin this control plane admits.",
                    origin.chars().take(256).collect::<String>()
                ));
                return Err(refusal.into());
            }
            Ok(Sharing::Origin(origin.to_owned()))
        }
        _ => Ok(Sharing::Nothing),
    }
}

/// The answer to a preflight.
pub fn preflight(sharing: &Sharing) -> Outgoing {
    let methods = match sharing {
        Sharing::Anyone => "GET, HEAD",
        _ => "GET, HEAD, POST, PUT, PATCH, DELETE",
    };
    shared(Outgoing::empty(204), sharing)
        .header(ACCESS_CONTROL_ALLOW_METHODS, methods)
        .header(ACCESS_CONTROL_ALLOW_HEADERS, ALLOWED_HEADERS)
        .header(ACCESS_CONTROL_MAX_AGE, PREFLIGHT_SECONDS)
}

pub fn shared(outgoing: Outgoing, sharing: &Sharing) -> Outgoing {
    match sharing {
        Sharing::Nothing => outgoing,
        Sharing::Anyone => outgoing.header(ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
        Sharing::Origin(origin) => outgoing
            .header(ACCESS_CONTROL_ALLOW_ORIGIN, origin.clone())
            .header(VARY, "Origin")
            .header(ACCESS_CONTROL_EXPOSE_HEADERS, EXPOSED_HEADERS),
    }
}
