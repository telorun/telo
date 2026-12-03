//! What the program connects out with: one TLS set-up, and which addresses an issuer may have. No Node
//! twin.

use std::net::{IpAddr, Ipv6Addr};
use std::path::Path;
use std::sync::Arc;

use rustls::crypto::{aws_lc_rs, CryptoProvider};
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::CertificateDer;
use rustls::{ClientConfig, RootCertStore};
use telorun_http_transport::{ClientTls, EgressPolicy, Roots};

use crate::error::StartRefusal;

pub fn provider() -> Arc<CryptoProvider> {
    Arc::new(aws_lc_rs::default_provider())
}

/// The public authorities, and those of `SSL_CERT_FILE`.
pub fn tls(certificates: Option<&Path>) -> Result<ClientTls, StartRefusal> {
    let failed = |error: telorun_http_transport::TransportError| StartRefusal::other(error.message);
    let roots = Roots::public();
    let roots = match certificates {
        Some(file) => roots.with_file(file).map_err(failed)?,
        None => roots,
    };
    ClientTls::new(provider(), roots).map_err(failed)
}

/// The same trust, as PostgreSQL's connections take it.
pub fn database_tls(certificates: Option<&Path>) -> Result<Arc<ClientConfig>, StartRefusal> {
    let mut roots = RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() };
    if let Some(file) = certificates {
        let refused = |why: &dyn std::fmt::Display| StartRefusal::other(format!("{}: {why}", file.display()));
        let pem = std::fs::read(file).map_err(|error| refused(&error))?;
        for certificate in CertificateDer::pem_slice_iter(&pem) {
            let certificate = certificate.map_err(|error| refused(&error))?;
            roots.add(certificate).map_err(|error| refused(&error))?;
        }
    }
    let config = ClientConfig::builder_with_provider(provider())
        .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
        .map_err(|error| StartRefusal::other(format!("the TLS provider is not usable: {error}")))?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(Arc::new(config))
}

/// An issuer, or the object store, may be in a private network; it is never this machine, nor what a
/// machine tells itself over a link-local address.
pub fn network_egress() -> EgressPolicy {
    EgressPolicy::admitting(is_network_address)
}

fn is_network_address(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(address) => {
            !(address.is_unspecified()
                || address.octets()[0] == 0
                || address.is_loopback()
                || address.is_link_local()
                || address.is_broadcast()
                || address.is_multicast())
        }
        IpAddr::V6(address) => {
            if let Some(mapped) = address.to_ipv4_mapped() {
                return is_network_address(mapped.into());
            }
            !(address == Ipv6Addr::UNSPECIFIED
                || address.is_loopback()
                || address.is_multicast()
                || (address.segments()[0] & 0xffc0) == 0xfe80)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_issuer_is_never_this_machine_nor_link_local() {
        for address in ["1.1.1.1", "10.1.2.3", "192.168.1.1", "2606:4700::1111", "fd00::1"] {
            assert!(is_network_address(address.parse().unwrap()), "{address}");
        }
        for address in [
            "0.0.0.0",
            "127.0.0.1",
            "169.254.169.254",
            "255.255.255.255",
            "::1",
            "::",
            "fe80::1",
            "::ffff:169.254.169.254",
        ] {
            assert!(!is_network_address(address.parse().unwrap()), "{address}");
        }
    }
}
