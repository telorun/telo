//! Certificates of the operator's own: two files they replace as they like, or obtained here by DNS-01. Each
//! is read again and again, verified, and copied to where the proxy reads it by what it holds, so that another
//! certificate is another file. One that does not hold leaves the one before it in force. No Node twin.

use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use aws_lc_rs::digest::{digest, SHA256};
use rustls::client::verify_server_name;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName};
use rustls::server::ParsedCertificate;
use rustls::sign::CertifiedKey;

use super::certificate_facts::certificate_facts;
use super::configuration::Provided;
use super::proxy_files::{hex, ProxyFiles};
use crate::bounds::{CERTIFICATE_BYTES, CERTIFICATE_RECORD_BYTES};
use crate::config::Certificate;
use crate::files::{read_bounded, write_private};
use crate::instants::now;
use crate::outbound::provider;

/// What an entry of the configuration is told by: what is written in it.
pub fn entry_id(entry: &Certificate) -> String {
    let files = entry.files.as_ref().map(|of| (of.certificate.display().to_string(), of.key.display().to_string()));
    let dns = entry.dns.as_ref().map(|of| (of.provider.as_str(), &of.environment));
    let written = serde_json::json!([entry.hosts, files, dns]).to_string();
    hex(&digest(&SHA256, written.as_bytes()).as_ref()[..16])
}

/// Where the ACME client leaves what it obtained for an entry.
pub fn obtained(files: &ProxyFiles, id: &str) -> (PathBuf, PathBuf) {
    let directory = files.acme_client().join("certificates");
    (directory.join(format!("{id}.crt")), directory.join(format!("{id}.key")))
}

/// What is in force, and what of the configuration is not and why.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Held {
    pub provided: Vec<Provided>,
    pub faults: Vec<String>,
}

/// Reads every entry's certificate as it is now.
pub fn read(entries: &[Certificate], files: &ProxyFiles) -> io::Result<Held> {
    let mut held = Held::default();
    let record = files.record();
    let known = read_bounded(&record, CERTIFICATE_RECORD_BYTES)?;
    let known: BTreeMap<String, String> =
        known.and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
    let mut current = BTreeMap::new();
    for entry in entries {
        let id = entry_id(entry);
        let (certificate, key) = match &entry.files {
            Some(of) => (of.certificate.clone(), of.key.clone()),
            None => obtained(files, &id),
        };
        let read = combined(&certificate, &key, &entry.hosts);
        let file = match read {
            Ok(Some(content)) => {
                let file = format!("{}.pem", hex(digest(&SHA256, &content).as_ref()));
                files.place(&files.certificates().join(&file), &content)?;
                Some(file)
            }
            // Not obtained yet, or an operator's that is not there.
            Ok(None) => {
                if entry.files.is_some() {
                    held.faults.push(format!("{} is not there.", certificate.display()));
                }
                None
            }
            Err(why) => {
                held.faults.push(format!("The certificate for {}: {why}.", entry.hosts.join(", ")));
                None
            }
        };
        let before = || known.get(&id).filter(|file| files.certificates().join(file).exists()).cloned();
        if let Some(file) = file.or_else(before) {
            current.insert(id, file.clone());
            held.provided.push(Provided { hosts: entry.hosts.clone(), file });
        }
    }
    if current != known {
        let document = serde_json::to_vec(&current).map_err(io::Error::other)?;
        write_private(&record, &document)?;
    }
    Ok(held)
}

/// The names of the files that are in force.
pub fn in_force(held: &Held, acme_authority: Option<&str>) -> BTreeSet<String> {
    let files = held.provided.iter().map(|of| of.file.clone());
    files.chain(acme_authority.map(str::to_owned)).collect()
}

/// A certificate with those it is signed by and its key, as one file; `None` where it is not there.
fn combined(certificate: &Path, key: &Path, hosts: &[String]) -> Result<Option<Vec<u8>>, String> {
    let read = |path: &Path| -> Result<Option<Vec<u8>>, String> {
        read_bounded(path, CERTIFICATE_BYTES).map_err(|error| format!("{} cannot be read: {error}", path.display()))
    };
    let (Some(certificate), Some(key)) = (read(certificate)?, read(key)?) else { return Ok(None) };
    judge(&certificate, &key, hosts)?;
    let mut content = certificate;
    content.push(b'\n');
    content.extend_from_slice(&key);
    Ok(Some(content))
}

/// Whether the first certificate of `certificate` (PEM) is for `host` (`*.` a host of one label more), whatever
/// else holds of it.
pub fn covers(certificate: &[u8], host: &str) -> bool {
    let Some(Ok(leaf)) = CertificateDer::pem_slice_iter(certificate).next() else { return false };
    let Ok(parsed) = ParsedCertificate::try_from(&leaf) else { return false };
    let Ok(name) = ServerName::try_from(host.replacen('*', "telo", 1)) else { return false };
    verify_server_name(&parsed, &name).is_ok()
}

/// A certificate the proxy would refuse, or would show for hosts it is not for, is told here.
fn judge(certificate: &[u8], key: &[u8], hosts: &[String]) -> Result<(), String> {
    let chain: Vec<_> = CertificateDer::pem_slice_iter(certificate)
        .collect::<Result<_, _>>()
        .map_err(|_| "its file is not PEM".to_owned())?;
    let leaf = chain.first().ok_or("its file holds no PEM certificate")?.clone();
    let key = PrivateKeyDer::from_pem_slice(key).map_err(|_| "the key's file holds no PEM private key".to_owned())?;
    let facts = certificate_facts(&leaf).ok_or("it does not read")?;
    if facts.not_after.saturating_mul(1000) <= now() {
        return Err("it has expired".to_owned());
    }
    let key =
        provider().key_provider.load_private_key(key).map_err(|_| "its key is of no kind that is taken".to_owned())?;
    let pair = CertifiedKey::new(chain.clone(), Arc::clone(&key));
    pair.keys_match().map_err(|_| "its key is another's".to_owned())?;
    let parsed = ParsedCertificate::try_from(&leaf).map_err(|_| "it does not read".to_owned())?;
    for host in hosts {
        let name = host.replacen('*', "telo", 1);
        let name = ServerName::try_from(name).map_err(|_| format!("{host} is no host"))?;
        verify_server_name(&parsed, &name).map_err(|_| format!("it is not for {host}"))?;
    }
    Ok(())
}

#[cfg(test)]
pub mod tests {
    use rcgen::{CertificateParams, KeyPair};

    use super::*;
    use crate::config::CertificateFiles;

    pub fn certificate(hosts: &[&str], year: i32) -> (String, String) {
        let key = KeyPair::generate().unwrap();
        let mut params =
            CertificateParams::new(hosts.iter().map(|host| (*host).to_owned()).collect::<Vec<_>>()).unwrap();
        params.not_after = rcgen::date_time_ymd(year, 1, 1);
        (params.self_signed(&key).unwrap().pem(), key.serialize_pem())
    }

    #[test]
    fn a_wildcard_is_covered_by_a_certificate_for_it_alone() {
        let (wildcard, _) = certificate(&["*.apps.example.com"], 2099);
        assert!(covers(wildcard.as_bytes(), "*.apps.example.com"));
        let (other, _) = certificate(&["shop.apps.example.com"], 2099);
        assert!(!covers(other.as_bytes(), "*.apps.example.com"));
        assert!(!covers(b"not a certificate", "*.apps.example.com"));
    }

    #[test]
    fn a_replaced_certificate_is_taken_and_one_that_does_not_hold_leaves_the_one_before_it() {
        let state = tempfile::tempdir().unwrap();
        let files = ProxyFiles::new(state.path());
        files.prepare().unwrap();
        let paths = CertificateFiles { certificate: state.path().join("c.pem"), key: state.path().join("k.pem") };
        let entry = Certificate { hosts: vec!["*.corp.example.com".into()], files: Some(paths.clone()), dns: None };
        let put = |(certificate, key): (String, String)| {
            std::fs::write(&paths.certificate, certificate).unwrap();
            std::fs::write(&paths.key, key).unwrap();
        };
        let entries = [entry];
        let none = read(&entries, &files).unwrap();
        assert!(none.provided.is_empty() && none.faults.len() == 1);

        put(certificate(&["*.corp.example.com"], 2090));
        let first = read(&entries, &files).unwrap();
        assert_eq!((first.provided.len(), first.faults.len()), (1, 0));
        put(certificate(&["*.corp.example.com"], 2091));
        let second = read(&entries, &files).unwrap();
        assert_ne!(first, second);

        let good = certificate(&["*.corp.example.com"], 2092);
        let refused = [
            (certificate(&["*.other.example.com"], 2090), "it is not for *.corp.example.com"),
            (certificate(&["*.corp.example.com"], 2020), "it has expired"),
            ((good.0.clone(), certificate(&["a.example.com"], 2090).1), "its key is another's"),
            (("nothing".to_owned(), good.1.clone()), "no PEM certificate"),
        ];
        for (pair, why) in refused {
            put(pair);
            let held = read(&entries, &files).unwrap();
            assert_eq!(held.provided, second.provided);
            assert!(held.faults[0].contains(why), "{:?}", held.faults);
        }
        std::fs::remove_file(&paths.certificate).unwrap();
        assert_eq!(read(&entries, &files).unwrap().provided, second.provided);

        files.retain_certificates(&in_force(&second, None)).unwrap();
        assert_eq!(std::fs::read_dir(files.certificates()).unwrap().count(), 1);
        // Another entry never takes what an earlier one had.
        let other = [Certificate { hosts: vec!["b.example.com".into()], ..entries[0].clone() }];
        assert!(read(&other, &files).unwrap().provided.is_empty());
    }
}
