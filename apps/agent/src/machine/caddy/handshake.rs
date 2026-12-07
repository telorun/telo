//! Whether a host's certificate is ready: the proxy is asked for it as a client would. No Node twin.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{verify_tls12_signature, verify_tls13_signature, CryptoProvider};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, Error, SignatureScheme};
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_rustls::TlsConnector;

use super::certificate_facts::{certificate_facts, CertificateFacts};
use super::configuration::Site;
use crate::bounds::HANDSHAKE_WITHIN;
use crate::outbound::provider;

/// Whoever signed it: that there is one for the name is what is asked, and clients judge it themselves.
#[derive(Debug)]
struct Anybody(Arc<CryptoProvider>);

impl ServerCertVerifier for Anybody {
    fn verify_server_cert(
        &self,
        _: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signed: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        verify_tls12_signature(message, certificate, signed, &self.0.signature_verification_algorithms)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signed: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        verify_tls13_signature(message, certificate, signed, &self.0.signature_verification_algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

pub struct Handshakes(TlsConnector);

impl Handshakes {
    pub fn new() -> Result<Self, Error> {
        let provider = provider();
        let config = ClientConfig::builder_with_provider(Arc::clone(&provider))
            .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])?
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(Anybody(provider)))
            .with_no_client_auth();
        Ok(Self(TlsConnector::from(Arc::new(config))))
    }

    /// The certificate a client is shown that asks for a site; why it is shown none.
    pub async fn shown(&self, site: &Site, bind: Option<IpAddr>) -> Result<CertificateFacts, String> {
        let address = SocketAddr::new(bind.unwrap_or(Ipv4Addr::LOCALHOST.into()), site.port);
        let name = ServerName::try_from(site.server_name()).map_err(|_| "its name is none of TLS".to_owned())?;
        let shake = async {
            let stream = TcpStream::connect(address).await.map_err(|error| error.to_string())?;
            let stream = self.0.connect(name, stream).await.map_err(|error| error.to_string())?;
            let certificates = stream.get_ref().1.peer_certificates();
            let leaf = certificates.and_then(<[_]>::first);
            leaf.and_then(|leaf| certificate_facts(leaf)).ok_or_else(|| "its certificate does not read".to_owned())
        };
        timeout(HANDSHAKE_WITHIN, shake).await.map_err(|_| "nothing answered in time".to_owned())?
    }
}
