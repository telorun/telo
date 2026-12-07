//! The authorities a machine signs by itself, where no public one vouches for a host: the control plane's on its
//! own machine; on any other, one of the agent's making and, where the control plane's tokens pin an authority, an
//! intermediate of it for the target's base domains, of a key that never leaves the machine. The proxy has a copy
//! of each. No Node twin.

use std::io;
use std::path::{Path, PathBuf};

use aws_lc_rs::digest::{digest, SHA256};
use rcgen::{
    BasicConstraints, CertificateParams, DistinguishedName, DnType, IsCa, KeyPair, KeyUsagePurpose, PublicKeyData,
    PKCS_ECDSA_P256_SHA256,
};
use serde::{Deserialize, Serialize};
use telo_agent_protocol::EdgeIntermediate;
use telorun_deploy_protocol::read_certificates;
use time::{Duration, OffsetDateTime};

use super::certificate_facts::{certificate_facts, public_key_of};
use super::configuration::{Authority, Intermediate, LEAF_LIFETIME};
use super::proxy_files::{hex, ProxyFiles};
use crate::bounds::CERTIFICATE_BYTES;
use crate::files::{read_bounded, remove_file, write_private};

const CERTIFICATE_FILE: &str = "root.crt";
const KEY_FILE: &str = "root.key";
const INTERMEDIATE_KEY_FILE: &str = "intermediate.key";
const REQUEST_FILE: &str = "intermediate.csr";
/// What the control plane said of its authority last, where its tokens pin one.
const CHAINED_FILE: &str = "intermediate.json";
const VALID_DAYS: i64 = 10 * 365;
/// What an intermediate must have left to be issued from: a certificate's life, and as long again.
const LEAST_LEFT: std::time::Duration = LEAF_LIFETIME.saturating_mul(2);
const BACKDATED_DAYS: i64 = 1;

/// Whose it is.
#[derive(Debug, Clone)]
pub enum Kept {
    /// The control plane's, which makes it: none until it did.
    ByControlPlane(PathBuf),
    /// This agent's, made where there is none.
    ByAgent(PathBuf),
}

/// What the control plane's last answer said of the authority its tokens pin: the intermediate of it this
/// machine's edge issues from, `None` while it signs none.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Chained {
    pub intermediate: Option<EdgeIntermediate>,
}

/// The authorities as they are now, each where the proxy reads it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Held {
    pub authority: Option<Authority>,
    /// Where the control plane pins an authority: the domains of the intermediate of it this machine issues from,
    /// none while it holds none.
    pub chained: Option<Vec<String>>,
    pub intermediate: Option<Intermediate>,
    /// The signing request (PEM) of the intermediate's key, where the agent made the machine's authority.
    pub request: Option<String>,
    /// Why the intermediate the control plane signed is not issued from, where it is not.
    pub fault: Option<String>,
}

/// Where the agent keeps what the control plane said of its authority (`state` is the agent's state directory).
fn chained_file(state: &Path) -> PathBuf {
    state.join("ca").join(CHAINED_FILE)
}

/// Whether the control plane's last answer said its clients pin an authority of its own.
pub fn pins(state: &Path) -> bool {
    chained_file(state).is_file()
}

/// Keeps what the control plane said of its authority, or that it pins none; answers whether that changed.
pub fn keep_chained(state: &Path, said: Option<&Chained>) -> io::Result<bool> {
    let file = chained_file(state);
    let held = read_bounded(&file, CERTIFICATE_BYTES * 4)?;
    let held: Option<Chained> = held.and_then(|bytes| serde_json::from_slice(&bytes).ok());
    if held.as_ref() == said {
        return Ok(false);
    }
    match said {
        Some(said) => write_private(&file, &serde_json::to_vec(said).map_err(io::Error::other)?)?,
        None => remove_file(&file)?,
    }
    Ok(true)
}

/// The authorities as they are now, with their certificates and keys where the proxy reads them.
pub fn current(kept: &Kept, files: &ProxyFiles) -> io::Result<Held> {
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
    let mut held = Held::default();
    let (Some(certificate), Some(key)) = (read(CERTIFICATE_FILE)?, read(KEY_FILE)?) else { return Ok(held) };
    let unread = || io::Error::other(format!("{} holds no certificate", directory.join(CERTIFICATE_FILE).display()));
    let der = read_certificates(&certificate).and_then(|all| all.into_iter().next()).ok_or_else(unread)?;
    let fingerprint = hex(digest(&SHA256, &der).as_ref());
    files.place(&files.authority().join(format!("{fingerprint}.key")), key.as_bytes())?;
    files.place(&files.authority().join(format!("{fingerprint}.crt")), certificate.as_bytes())?;
    held.authority = Some(Authority { fingerprint, certificate });
    if let Kept::ByAgent(directory) = kept {
        held.request = read(REQUEST_FILE)?;
        let chained = read_bounded(&directory.join(CHAINED_FILE), CERTIFICATE_BYTES * 4)?;
        if let Some(bytes) = chained {
            let unread = || io::Error::other(format!("{} does not read", directory.join(CHAINED_FILE).display()));
            let chained: Chained = serde_json::from_slice(&bytes).map_err(|_| unread())?;
            let key = read(INTERMEDIATE_KEY_FILE)?.ok_or_else(|| io::Error::other("the intermediate's key is gone"))?;
            match chained.intermediate.map(|given| intermediate(&given, &key, files)).transpose() {
                Ok(intermediate) => held.intermediate = intermediate,
                Err(error) => held.fault = Some(format!("The intermediate the control plane signed: {error}.")),
            }
            held.chained = Some(held.intermediate.as_ref().map(|of| of.domains.clone()).unwrap_or_default());
        }
    }
    Ok(held)
}

/// The intermediate the control plane signed, placed where the proxy reads it; refused where it is not of this
/// machine's key.
fn intermediate(given: &EdgeIntermediate, key: &str, files: &ProxyFiles) -> io::Result<Intermediate> {
    let unread = || io::Error::other("the intermediate the control plane signed holds no certificate");
    let der = read_certificates(&given.certificate).and_then(|all| all.into_iter().next()).ok_or_else(unread)?;
    let own = PublicKeyData::subject_public_key_info(&KeyPair::from_pem(key).map_err(io::Error::other)?);
    if public_key_of(&der) != Some(own.as_slice()) {
        return Err(io::Error::other("the intermediate the control plane signed is not of this machine's key"));
    }
    // A certificate it issues never outlives it.
    let ends = certificate_facts(&der).ok_or_else(unread)?.not_after;
    let least = OffsetDateTime::now_utc().unix_timestamp() + i64::try_from(LEAST_LEFT.as_secs()).unwrap_or(i64::MAX);
    if ends < least {
        return Err(io::Error::other("the intermediate the control plane signed ends before a certificate it issued would"));
    }
    read_certificates(&given.issuer).filter(|all| !all.is_empty()).ok_or_else(unread)?;
    let fingerprint = hex(digest(&SHA256, &der).as_ref());
    files.place(&files.authority().join(format!("{fingerprint}.key")), key.as_bytes())?;
    files.place(&files.authority().join(format!("{fingerprint}.crt")), given.certificate.as_bytes())?;
    files.place(&files.authority().join(format!("{fingerprint}.issuer.crt")), given.issuer.as_bytes())?;
    Ok(Intermediate { fingerprint, issuer: given.issuer.clone(), domains: given.domains.clone() })
}

/// Makes a root of its own key, that may sign the proxy's intermediates and nothing is above, and the key of
/// the intermediate the control plane may sign, with its request.
fn ensure(directory: &Path) -> io::Result<()> {
    if !directory.join(CERTIFICATE_FILE).exists() {
        let (certificate, key) = make().map_err(io::Error::other)?;
        // The certificate last: without it there is no authority, and both are made anew.
        write_private(&directory.join(KEY_FILE), key.as_bytes())?;
        write_private(&directory.join(CERTIFICATE_FILE), certificate.as_bytes())?;
    }
    if !directory.join(REQUEST_FILE).exists() {
        let key = match read_bounded(&directory.join(INTERMEDIATE_KEY_FILE), CERTIFICATE_BYTES)? {
            Some(bytes) => KeyPair::from_pem(&String::from_utf8(bytes).map_err(io::Error::other)?),
            None => KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256),
        }
        .map_err(io::Error::other)?;
        let request = request(&key).map_err(io::Error::other)?;
        // The request last, of the key that is kept.
        write_private(&directory.join(INTERMEDIATE_KEY_FILE), key.serialize_pem().as_bytes())?;
        write_private(&directory.join(REQUEST_FILE), request.as_bytes())?;
    }
    Ok(())
}

fn request(key: &KeyPair) -> Result<String, rcgen::Error> {
    let mut params = CertificateParams::default();
    let mut name = DistinguishedName::new();
    name.push(DnType::CommonName, "Telo Edge Intermediate");
    params.distinguished_name = name;
    params.serialize_request(key)?.pem()
}

fn make() -> Result<(String, String), rcgen::Error> {
    let key = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256)?;
    let mut params = CertificateParams::default();
    let mut name = DistinguishedName::new();
    name.push(DnType::CommonName, "Telo Agent CA");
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
    use rcgen::Issuer;

    use super::*;

    #[test]
    fn a_machine_has_one_authority_and_the_control_planes_is_not_made_for_it() {
        let state = tempfile::tempdir().unwrap();
        let files = ProxyFiles::new(state.path());
        files.prepare().unwrap();
        let own = Kept::ByAgent(state.path().join("ca"));
        let made = current(&own, &files).unwrap();
        assert_eq!(current(&own, &files).unwrap(), made);
        let fingerprint = &made.authority.as_ref().unwrap().fingerprint;
        assert!(files.authority().join(format!("{fingerprint}.key")).exists());
        let theirs = Kept::ByControlPlane(state.path().join("theirs"));
        assert_eq!(current(&theirs, &files).unwrap(), Held::default());
        assert!(!state.path().join("theirs").exists());
    }

    /// An intermediate of `key`, signed by an authority of the test's.
    fn signed(key: &KeyPair, domains: &[&str]) -> EdgeIntermediate {
        signed_until(key, domains, OffsetDateTime::now_utc() + Duration::days(7))
    }

    fn signed_until(key: &KeyPair, domains: &[&str], not_after: OffsetDateTime) -> EdgeIntermediate {
        let authority = KeyPair::generate().unwrap();
        let mut params = CertificateParams::default();
        params.is_ca = IsCa::Ca(BasicConstraints::Constrained(1));
        let root = params.self_signed(&authority).unwrap();
        let issuer = Issuer::new(params, authority);
        let mut params = CertificateParams::default();
        params.is_ca = IsCa::Ca(BasicConstraints::Constrained(0));
        params.not_after = not_after;
        EdgeIntermediate {
            certificate: params.signed_by(key, &issuer).unwrap().pem(),
            issuer: root.pem(),
            domains: domains.iter().map(|domain| (*domain).to_owned()).collect(),
        }
    }

    #[test]
    fn an_intermediate_is_issued_from_once_the_control_plane_signed_one_for_the_machine_s_key() {
        let state = tempfile::tempdir().unwrap();
        let files = ProxyFiles::new(state.path());
        files.prepare().unwrap();
        let own = Kept::ByAgent(state.path().join("ca"));
        // One key and one request for as long as the machine is, a teardown without purge included.
        let request = current(&own, &files).unwrap().request.unwrap();
        assert_eq!(current(&own, &files).unwrap().request.as_deref(), Some(request.as_str()));
        assert!(request.starts_with("-----BEGIN CERTIFICATE REQUEST-----"));
        assert_eq!(current(&own, &files).unwrap().chained, None);

        // Pinned, and none signed yet: the edge holds none and says so.
        assert!(keep_chained(state.path(), Some(&Chained { intermediate: None })).unwrap());
        assert!(!keep_chained(state.path(), Some(&Chained { intermediate: None })).unwrap());
        let held = current(&own, &files).unwrap();
        assert_eq!((held.chained, held.intermediate), (Some(Vec::new()), None));

        let key = std::fs::read_to_string(state.path().join("ca").join(INTERMEDIATE_KEY_FILE)).unwrap();
        let given = signed(&KeyPair::from_pem(&key).unwrap(), &["lab.internal"]);
        assert!(keep_chained(state.path(), Some(&Chained { intermediate: Some(given.clone()) })).unwrap());
        let held = current(&own, &files).unwrap();
        let intermediate = held.intermediate.unwrap();
        assert_eq!((held.chained.unwrap(), &intermediate.issuer), (vec!["lab.internal".to_owned()], &given.issuer));
        for suffix in ["key", "crt", "issuer.crt"] {
            assert!(files.authority().join(format!("{}.{suffix}", intermediate.fingerprint)).exists(), "{suffix}");
        }

        // One of another key is refused, and nothing is issued from it; the machine's own root stays.
        let foreign = signed(&KeyPair::generate().unwrap(), &["lab.internal"]);
        keep_chained(state.path(), Some(&Chained { intermediate: Some(foreign) })).unwrap();
        let held = current(&own, &files).unwrap();
        assert_eq!((held.intermediate, held.chained, held.authority.is_some()), (None, Some(Vec::new()), true));
        assert!(held.fault.unwrap().contains("not of this machine's key"));

        // One that ends before a certificate issued from it would is not issued from.
        let ending = signed_until(&KeyPair::from_pem(&key).unwrap(), &["lab.internal"], OffsetDateTime::now_utc() + Duration::hours(1));
        keep_chained(state.path(), Some(&Chained { intermediate: Some(ending) })).unwrap();
        let held = current(&own, &files).unwrap();
        assert_eq!((held.intermediate, held.chained), (None, Some(Vec::new())));
        assert!(held.fault.unwrap().contains("ends before"));

        // Pinned no more: the file goes.
        assert!(keep_chained(state.path(), None).unwrap());
        assert!(!chained_file(state.path()).exists());
    }
}
