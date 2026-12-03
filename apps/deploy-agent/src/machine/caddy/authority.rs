//! The authority a machine signs by itself, where no public one vouches for a host: the control plane's on
//! its own machine, and one of the agent's making on any other. The proxy has a copy of its root. No Node
//! twin.

use std::io;
use std::path::{Path, PathBuf};

use aws_lc_rs::digest::{digest, SHA256};
use rcgen::{
    BasicConstraints, CertificateParams, DistinguishedName, DnType, IsCa, KeyPair, KeyUsagePurpose,
    PKCS_ECDSA_P256_SHA256,
};
use telorun_deploy_protocol::read_certificates;
use time::{Duration, OffsetDateTime};

use super::configuration::Authority;
use super::proxy_files::{hex, ProxyFiles};
use crate::bounds::CERTIFICATE_BYTES;
use crate::files::{read_bounded, write_private};

const CERTIFICATE_FILE: &str = "root.crt";
const KEY_FILE: &str = "root.key";
const VALID_DAYS: i64 = 10 * 365;
const BACKDATED_DAYS: i64 = 1;

/// Whose it is.
#[derive(Debug, Clone)]
pub enum Kept {
    /// The control plane's, which makes it: none until it did.
    ByControlPlane(PathBuf),
    /// This agent's, made where there is none.
    ByAgent(PathBuf),
}

/// The authority as it is now, with its root where the proxy reads it.
pub fn current(kept: &Kept, files: &ProxyFiles) -> io::Result<Option<Authority>> {
    let directory = match kept {
        Kept::ByControlPlane(directory) => directory,
        Kept::ByAgent(directory) => {
            ensure(directory)?;
            directory
        }
    };
    let read = |name: &str| -> io::Result<Option<String>> {
        let bytes = read_bounded(&directory.join(name), CERTIFICATE_BYTES)?;
        bytes.map(|bytes| String::from_utf8(bytes).map_err(io::Error::other)).transpose()
    };
    let (Some(certificate), Some(key)) = (read(CERTIFICATE_FILE)?, read(KEY_FILE)?) else { return Ok(None) };
    let unread = || io::Error::other(format!("{} holds no certificate", directory.join(CERTIFICATE_FILE).display()));
    let der = read_certificates(&certificate).and_then(|all| all.into_iter().next()).ok_or_else(unread)?;
    let fingerprint = hex(digest(&SHA256, &der).as_ref());
    files.place(&files.authority().join(format!("{fingerprint}.key")), key.as_bytes())?;
    files.place(&files.authority().join(format!("{fingerprint}.crt")), certificate.as_bytes())?;
    Ok(Some(Authority { fingerprint, certificate }))
}

/// Makes a root of its own key, that may sign the proxy's intermediates and nothing is above.
fn ensure(directory: &Path) -> io::Result<()> {
    if directory.join(CERTIFICATE_FILE).exists() {
        return Ok(());
    }
    let (certificate, key) = make().map_err(io::Error::other)?;
    // The certificate last: without it there is no authority, and both are made anew.
    write_private(&directory.join(KEY_FILE), key.as_bytes())?;
    write_private(&directory.join(CERTIFICATE_FILE), certificate.as_bytes())
}

fn make() -> Result<(String, String), rcgen::Error> {
    let key = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256)?;
    let mut params = CertificateParams::default();
    let mut name = DistinguishedName::new();
    name.push(DnType::CommonName, "Telo Deploy Agent CA");
    params.distinguished_name = name;
    params.is_ca = IsCa::Ca(BasicConstraints::Constrained(1));
    params.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
    let now = OffsetDateTime::now_utc();
    params.not_before = now - Duration::days(BACKDATED_DAYS);
    params.not_after = now + Duration::days(VALID_DAYS);
    let certificate = params.self_signed(&key)?;
    Ok((certificate.pem(), key.serialize_pem()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_machine_has_one_authority_and_the_control_planes_is_not_made_for_it() {
        let state = tempfile::tempdir().unwrap();
        let files = ProxyFiles::new(state.path());
        files.prepare().unwrap();
        let own = Kept::ByAgent(state.path().join("ca"));
        let made = current(&own, &files).unwrap().unwrap();
        assert_eq!(current(&own, &files).unwrap().unwrap(), made);
        assert!(files.authority().join(format!("{}.key", made.fingerprint)).exists());
        let theirs = Kept::ByControlPlane(state.path().join("theirs"));
        assert_eq!(current(&theirs, &files).unwrap(), None);
        assert!(!state.path().join("theirs").exists());
    }
}
