//! What the program connects out with. No Node twin.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use rustls::crypto::{aws_lc_rs, CryptoProvider};
use telorun_http_transport::{ClientTls, EgressPolicy, HttpClient, Roots, TransportError};

pub fn provider() -> Arc<CryptoProvider> {
    Arc::new(aws_lc_rs::default_provider())
}

/// Whom a control plane is verified by.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Trust {
    /// The public authorities, and those of `SSL_CERT_FILE`.
    Public(Option<PathBuf>),
    /// These certificates (PEM) and nothing else.
    Pinned(String),
}

impl Trust {
    pub fn client(&self) -> Result<HttpClient, TransportError> {
        let roots = match self {
            Self::Public(None) => Roots::public(),
            Self::Public(Some(file)) => Roots::public().with_file(Path::new(file))?,
            Self::Pinned(pem) => Roots::pinned(pem.as_bytes())?,
        };
        Ok(HttpClient::tcp(Some(ClientTls::new(provider(), roots)?), EgressPolicy::open()))
    }
}
