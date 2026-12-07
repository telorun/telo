//! The certificates of a control plane that no public authority vouches for, fetched with nothing verified
//! and no credential, and held to the fingerprint of the token that names it. No Node twin.

use std::sync::Arc;
use std::time::Duration;

use aws_lc_rs::digest::{digest, SHA256};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{verify_tls12_signature, verify_tls13_signature, CryptoProvider};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, Error, SignatureScheme};
use telorun_application_archive::to_hex;
use telorun_deploy_protocol::{certificates_url, read_certificates, MAX_CERTIFICATES_BYTES};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_rustls::TlsConnector;
use url::{Host, Url};

use crate::outbound::provider;

const WITHIN: Duration = Duration::from_secs(30);
const HEAD_BYTES: usize = 32 * 1024;

/// Accepts whatever certificate a server shows: what is fetched is held to a fingerprint instead.
#[derive(Debug)]
struct Anything(Arc<CryptoProvider>);

impl ServerCertVerifier for Anything {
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
        signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        verify_tls12_signature(message, certificate, signature, &self.0.signature_verification_algorithms)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        verify_tls13_signature(message, certificate, signature, &self.0.signature_verification_algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

/// The one certificate, as PEM, of the host at `address` whose SHA-256 is `fingerprint`. Whatever else
/// answers is a host that cannot be verified, and is sent nothing.
pub async fn pinned_certificate(address: &str, fingerprint: &str) -> Result<String, String> {
    let unverified = |why: &str| format!("{address} cannot be verified by the token that names it: {why}");
    let url = certificates_url(address).map_err(|error| unverified(&format!("{error:?}")))?;
    let body = match timeout(WITHIN, fetch(&url)).await {
        Ok(fetched) => fetched.map_err(|why| unverified(&why))?,
        Err(_) => return Err(unverified("its certificates took too long to fetch")),
    };
    let pem = String::from_utf8(body).map_err(|_| unverified("its certificates are not PEM"))?;
    let certificates = read_certificates(&pem).ok_or_else(|| unverified("its certificates are not PEM"))?;
    let named = certificates.into_iter().find(|der| to_hex(digest(&SHA256, der).as_ref()) == fingerprint);
    let named = named.ok_or_else(|| unverified("it has no certificate of the token's fingerprint"))?;
    Ok(pem_of(&named))
}

fn pem_of(der: &[u8]) -> String {
    let encoded = base64(der);
    let mut pem = String::from("-----BEGIN CERTIFICATE-----\n");
    for line in encoded.as_bytes().chunks(64) {
        pem.extend(line.iter().map(|byte| char::from(*byte)));
        pem.push('\n');
    }
    pem.push_str("-----END CERTIFICATE-----\n");
    pem
}

fn base64(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut text = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for group in bytes.chunks(3) {
        let at = |index: usize| u32::from(group.get(index).copied().unwrap_or(0));
        let joined = at(0) << 16 | at(1) << 8 | at(2);
        for place in 0..4 {
            let digit = (joined >> (18 - 6 * place)) & 63;
            text.push(if place <= group.len() { char::from(DIGITS[digit as usize]) } else { '=' });
        }
    }
    text
}

async fn fetch(url: &str) -> Result<Vec<u8>, String> {
    let url = Url::parse(url).map_err(|error| error.to_string())?;
    let (Some(host), Some(port)) = (url.host(), url.port_or_known_default()) else {
        return Err("it has no host".to_owned());
    };
    let host = match host {
        Host::Domain(name) => name.to_owned(),
        Host::Ipv4(address) => address.to_string(),
        Host::Ipv6(address) => address.to_string(),
    };
    let stream = TcpStream::connect((host.as_str(), port)).await.map_err(|error| error.to_string())?;
    if url.scheme() == "http" {
        return get(stream, &url).await;
    }
    let provider = provider();
    let config = ClientConfig::builder_with_provider(Arc::clone(&provider))
        .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
        .map_err(|error| error.to_string())?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(Anything(provider)))
        .with_no_client_auth();
    let name = ServerName::try_from(host).map_err(|error| error.to_string())?;
    let connected = TlsConnector::from(Arc::new(config)).connect(name, stream).await;
    get(connected.map_err(|error| error.to_string())?, &url).await
}

/// One `GET` of HTTP/1.0, whose answer ends with the connection.
async fn get(mut stream: impl AsyncRead + AsyncWrite + Unpin, url: &Url) -> Result<Vec<u8>, String> {
    let authority = url.authority();
    let request = format!("GET {} HTTP/1.0\r\nHost: {authority}\r\nAccept: */*\r\n\r\n", url.path());
    stream.write_all(request.as_bytes()).await.map_err(|error| error.to_string())?;
    let mut answer = Vec::new();
    let most = HEAD_BYTES + MAX_CERTIFICATES_BYTES + 1;
    // A peer that closes without saying so in TLS ended its answer all the same: the fingerprint tells.
    if let Err(error) = stream.take(most as u64).read_to_end(&mut answer).await {
        if answer.is_empty() {
            return Err(error.to_string());
        }
    }
    let head = answer.windows(4).position(|window| window == b"\r\n\r\n").ok_or("it answered no HTTP")?;
    let status = answer[..head].split(|byte| *byte == b' ').nth(1).unwrap_or_default();
    if status != b"200" {
        return Err("it has no certificates to verify it by".to_owned());
    }
    let body = answer.split_off(head + 4);
    if body.len() > MAX_CERTIFICATES_BYTES {
        return Err("its certificates are too large".to_owned());
    }
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn one_certificate_of_the_fingerprint_is_taken_and_nothing_else() {
        let (first, second) = (vec![7; 100], vec![9; 99]);
        let pem = format!("# an authority\n{}{}", pem_of(&first), pem_of(&second));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://localhost:{}", listener.local_addr().unwrap().port());
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let mut request = [0; 1024];
                let read = stream.read(&mut request).await.unwrap();
                let text = String::from_utf8_lossy(&request[..read]).to_ascii_lowercase();
                assert!(text.starts_with("get /.well-known/telo-ca.pem") && !text.contains("authorization"));
                let answer = format!("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{pem}");
                stream.write_all(answer.as_bytes()).await.unwrap();
            }
        });
        let fingerprint = to_hex(digest(&SHA256, &second).as_ref());
        let pinned = pinned_certificate(&address, &fingerprint).await.unwrap();
        assert_eq!(read_certificates(&pinned).unwrap(), [second]);
        let other = pinned_certificate(&address, &"0".repeat(64)).await.unwrap_err();
        assert!(other.contains("no certificate of the token's fingerprint"), "{other}");
    }
}
