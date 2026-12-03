//! What a client trusts. No Node twin.

use std::path::Path;
use std::sync::Arc;

use rustls::crypto::CryptoProvider;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::CertificateDer;
use rustls::{ClientConfig, RootCertStore};

use crate::transport_error::{TransportError, TransportFailure};

/// The authorities a client accepts a server's certificate from.
#[derive(Debug, Clone)]
pub struct Roots(RootCertStore);

impl Roots {
    /// The public authorities, as Mozilla lists them.
    pub fn public() -> Self {
        Self(RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() })
    }

    /// Those of a PEM alone.
    pub fn pinned(pem: &[u8]) -> Result<Self, TransportError> {
        Self(RootCertStore::empty()).with_pem(pem, "the pinned certificate")
    }

    /// Those of the PEM `file` as well, which is read now: what a program hands over for the
    /// `SSL_CERT_FILE` of its environment.
    pub fn with_file(self, file: &Path) -> Result<Self, TransportError> {
        let pem = std::fs::read(file)
            .map_err(|err| unusable(format!("The certificates of {} cannot be read: {err}.", file.display())))?;
        self.with_pem(&pem, &file.display().to_string())
    }

    fn with_pem(mut self, pem: &[u8], source: &str) -> Result<Self, TransportError> {
        let mut held = 0;
        for certificate in CertificateDer::pem_slice_iter(pem) {
            let certificate = certificate.map_err(|err| unusable(format!("{source} is not PEM: {err}.")))?;
            self.0
                .add(certificate)
                .map_err(|err| unusable(format!("{source} holds a certificate that is not usable: {err}.")))?;
            held += 1;
        }
        match held {
            0 => Err(unusable(format!("{source} holds no PEM certificate."))),
            _ => Ok(self),
        }
    }
}

/// How a client speaks TLS, with the provider it was given: the process default is neither installed
/// nor read.
#[derive(Debug, Clone)]
pub struct ClientTls(pub(crate) Arc<ClientConfig>);

impl ClientTls {
    pub fn new(provider: Arc<CryptoProvider>, roots: Roots) -> Result<Self, TransportError> {
        let mut config = ClientConfig::builder_with_provider(provider)
            .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
            .map_err(|err| unusable(format!("The TLS provider is not usable: {err}.")))?
            .with_root_certificates(roots.0)
            .with_no_client_auth();
        config.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
        Ok(Self(Arc::new(config)))
    }

    /// HTTP/1.1 alone: each request has a connection of its own, and no HTTP/2 window paces it. What
    /// large transfers over long distances want.
    pub fn http1_only(self) -> Self {
        let mut config = ClientConfig::clone(&self.0);
        config.alpn_protocols = vec![b"http/1.1".to_vec()];
        Self(Arc::new(config))
    }
}

fn unusable(message: String) -> TransportError {
    TransportError::new(TransportFailure::Tls, message)
}
