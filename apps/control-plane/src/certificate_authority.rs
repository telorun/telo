//! The two authorities of an installation, both kept in the store: its own, which the machine's proxy signs
//! with where no public authority vouches for a host, and the one its address is verified by where an
//! operator named one. No Node twin.

use std::fs;
use std::io::{self, Write};
use std::net::IpAddr;
use std::path::Path;

use aws_lc_rs::digest::{digest, SHA256};
use rcgen::{
    BasicConstraints, CertificateParams, DistinguishedName, DnType, IsCa, KeyPair, KeyUsagePurpose,
    PKCS_ECDSA_P256_SHA256,
};
use rustls::pki_types::CertificateDer;
use rustls::RootCertStore;
use serde_json::json;
use telorun_deploy_protocol::read_certificates;
use time::{Duration, OffsetDateTime};

use crate::bounds::{ADDRESS_CERTIFICATES, SECOND};
use crate::der::certificate_facts;
use crate::error::{Failure, StartRefusal};
use crate::identity::audit::{audit, Audited};
use crate::identity::caller::{system, Origin};
use crate::identity::tokens::TokenHost;
use crate::random::{hex, random_hex};
use crate::sealing::data_keys::{DataKeys, SealedField};
use crate::platform;
use crate::store::{private_directory, Store, Tx};
use crate::{in_read, in_write, values};

pub const CERTIFICATE_FILE: &str = "root.crt";
pub const KEY_FILE: &str = "root.key";

const VALID_DAYS: i64 = 10 * 365;
const BACKDATED_DAYS: i64 = 1;

fn key_field() -> SealedField {
    SealedField { of: "certificate_authority", id: "1".to_owned(), field: "key" }
}

/// Makes the installation's own authority where the store holds none. Of several that start at once, one
/// makes it and all read it.
pub async fn ensure_installation_authority(store: &Store, keys: &DataKeys) -> Result<(), StartRefusal> {
    let held = in_read!(store, tx => {
        tx.exists("SELECT 1 AS found FROM certificate_authority", values![]).await
    })?;
    if held {
        return Ok(());
    }
    let failed =
        |error: rcgen::Error| StartRefusal::other(format!("the certificate authority cannot be made: {error}"));
    let (certificate, key) = make().map_err(failed)?;
    in_write!(store, tx => {
        let sealed = keys.system(&tx).await?.seal(&key, &key_field())?;
        let sql = "INSERT INTO certificate_authority (id, certificate, sealed_key, created_at) VALUES (1, ?, ?, ?) \
                   ON CONFLICT (id) DO NOTHING";
        tx.run(sql, values![&certificate, &sealed, tx.now]).await?;
        Ok(())
    })?;
    Ok(())
}

/// The copy in `directory` the machine's proxy reads, written again where it is not what the store holds.
pub async fn copy_installation_authority(store: &Store, keys: &DataKeys, directory: &Path) -> Result<(), StartRefusal> {
    let (certificate, key) = in_read!(store, tx => installation_authority(&tx, keys).await)?;
    let copied = || -> io::Result<()> {
        private_directory(directory)?;
        for (name, content, mode) in [(KEY_FILE, &key, 0o600), (CERTIFICATE_FILE, &certificate, 0o644)] {
            let file = directory.join(name);
            match fs::read(&file) {
                Ok(held) if held == content.as_bytes() => {}
                Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
                _ => write(&file, content.as_bytes(), mode)?,
            }
        }
        Ok(())
    };
    copied().map_err(|error| {
        StartRefusal::other(format!("the certificate authority cannot be copied to {}: {error}", directory.display()))
    })
}

/// The installation's own authority, its certificate and its key (PEM).
pub(crate) async fn installation_authority(tx: &Tx<'_>, keys: &DataKeys) -> Result<(String, String), Failure> {
    let sql = "SELECT certificate, sealed_key FROM certificate_authority WHERE id = 1";
    let mut row = tx.get(sql, values![]).await?.ok_or_else(|| Failure::internal("the store holds no certificate authority"))?;
    let sealed: Vec<u8> = row.take("sealed_key")?;
    let key = keys.system(tx).await?.unseal(&sealed, &key_field())?;
    Ok((row.take::<String>("certificate")?, key))
}

/// Whether what new tokens name is the installation's own authority, whose key the store holds: not where public
/// authorities vouch for the address, nor where an operator named another (`ca set`).
pub(crate) async fn tokens_name_installation_authority(tx: &Tx<'_>, vouched: bool) -> Result<bool, Failure> {
    Ok(!vouched && !tx.exists("SELECT 1 AS found FROM address_certificates", values![]).await?)
}

/// A root of its own key, that may sign the proxy's intermediates and nothing is above.
fn make() -> Result<(String, String), rcgen::Error> {
    let key = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256)?;
    let mut params = CertificateParams::default();
    let mut name = DistinguishedName::new();
    name.push(DnType::CommonName, "Telo Control Plane CA");
    params.distinguished_name = name;
    params.is_ca = IsCa::Ca(BasicConstraints::Constrained(1));
    params.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
    let now = OffsetDateTime::now_utc();
    params.not_before = now - Duration::days(BACKDATED_DAYS);
    params.not_after = now + Duration::days(VALID_DAYS);
    let certificate = params.self_signed(&key)?;
    Ok((certificate.pem(), key.serialize_pem()))
}

/// A file in place whole, by a rename, with `mode`.
pub(crate) fn write(file: &Path, content: &[u8], mode: u32) -> io::Result<()> {
    let suffix = random_hex().map_err(|error| io::Error::other(error.to_string()))?;
    let temporary = file.with_extension(suffix);
    let mut made = platform::create_new(&temporary, mode)?;
    made.write_all(content)?;
    made.sync_all()?;
    fs::rename(&temporary, file)
}

/// SHA-256 of a certificate (DER), lowercase hex: what a token names.
pub(crate) fn fingerprint(der: &[u8]) -> String {
    hex(digest(&SHA256, der).as_ref())
}

pub(crate) fn der_of(pem: &str) -> Result<Vec<u8>, Failure> {
    let first = read_certificates(pem).and_then(|certificates| certificates.into_iter().next());
    first.ok_or_else(|| Failure::internal("a stored certificate does not read"))
}

/// The certificates (PEM) the address is verified by, the one new tokens name first; none where public
/// authorities vouch for it, which `vouched` says of its name alone.
async fn certificates(tx: &Tx<'_>, vouched: bool) -> Result<Vec<String>, Failure> {
    let mut named = tx.all("SELECT certificate FROM address_certificates ORDER BY ordinal", values![]).await?;
    if named.is_empty() && !vouched {
        named = tx.all("SELECT certificate FROM certificate_authority WHERE id = 1", values![]).await?;
    }
    named.iter_mut().map(|row| row.take("certificate")).collect()
}

/// What a token issued now carries as `ca`.
pub async fn token_ca(tx: &Tx<'_>, vouched: bool) -> Result<Option<String>, Failure> {
    let certificates = certificates(tx, vouched).await?;
    Ok(certificates.first().map(|pem| der_of(pem)).transpose()?.map(|der| fingerprint(&der)))
}

/// What a client and an agent verify the address by, as one PEM file; `None` where no token carries a `ca`.
pub async fn certificates_in_effect(tx: &Tx<'_>, vouched: bool) -> Result<Option<String>, Failure> {
    let certificates = certificates(tx, vouched).await?;
    Ok((!certificates.is_empty()).then(|| certificates.concat()))
}

/// The certificates of a file an operator names, each as PEM of its own; why it is refused otherwise.
fn authorities_of(file: &str, now: i64) -> Result<Vec<String>, String> {
    if file.contains("PRIVATE KEY-----") {
        return Err("the file holds a private key. Give the authority's certificates alone.".to_owned());
    }
    let ders = read_certificates(file).ok_or("the file holds no PEM certificate, or one that does not read.")?;
    if ders.len() > ADDRESS_CERTIFICATES {
        return Err(format!("the file holds {} certificates, and {ADDRESS_CERTIFICATES} are taken.", ders.len()));
    }
    let mut taken = Vec::with_capacity(ders.len());
    for (at, der) in ders.iter().enumerate() {
        let number = at + 1;
        let unread = || format!("certificate {number} of the file does not read.");
        let facts = certificate_facts(der).ok_or_else(unread)?;
        RootCertStore::empty().add(CertificateDer::from_slice(der)).map_err(|_| unread())?;
        if !facts.authority {
            return Err(format!("certificate {number} of the file is no authority's."));
        }
        if facts.not_after.saturating_mul(SECOND) <= now {
            return Err(format!("certificate {number} of the file has expired."));
        }
        let pem = pem_of(der);
        if taken.contains(&pem) {
            return Err(format!("certificate {number} of the file is in it twice."));
        }
        taken.push(pem);
    }
    Ok(taken)
}

fn pem_of(der: &[u8]) -> String {
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine;
    const LINE: usize = 64;
    let mut pem = String::from("-----BEGIN CERTIFICATE-----\n");
    let encoded = STANDARD.encode(der);
    for line in encoded.as_bytes().chunks(LINE) {
        pem.extend(line.iter().map(|byte| char::from(*byte)));
        pem.push('\n');
    }
    pem.push_str("-----END CERTIFICATE-----\n");
    pem
}

/// Makes `file`'s certificates the ones the address is verified by, the first what new tokens name.
pub async fn set_address_certificates(store: &Store, file: &str) -> Result<(), StartRefusal> {
    let taken = authorities_of(file, store.now()).map_err(StartRefusal::other)?;
    let replaced: Result<(), Failure> = in_write!(store, tx => {
        tx.run("DELETE FROM address_certificates", values![]).await?;
        let by = serde_json::to_string(&system())?;
        for (at, certificate) in taken.iter().enumerate() {
            let sql = "INSERT INTO address_certificates (ordinal, certificate, set_at, set_by_json) VALUES (?, ?, ?, ?)";
            tx.run(sql, values![at as i64, certificate, tx.now, &by]).await?;
        }
        let names: Vec<String> = taken.iter().map(|pem| Ok(fingerprint(&der_of(pem)?))).collect::<Result<_, Failure>>()?;
        changed(&tx, "ca.set", json!({ "fingerprints": names })).await
    });
    Ok(replaced?)
}

/// Goes back to the installation's own authority; refused while a target of another machine holds the control
/// plane's host or its Studio's as a base domain, which no intermediate of it may sign for.
pub async fn unset_address_certificates(
    store: &Store,
    tokens: &TokenHost,
    studio: Option<&str>,
) -> Result<(), StartRefusal> {
    let held = in_read!(store, tx => crate::edge_intermediates::control_plane_host_held(&tx, tokens, studio).await)?;
    if let (Some(host), false) = (held, tokens.vouched) {
        return Err(StartRefusal::other(crate::edge_intermediates::host_held_message(&host)));
    }
    let unset: Result<(), Failure> = in_write!(store, tx => {
        match tx.run("DELETE FROM address_certificates", values![]).await? {
            0 => Ok(()),
            _ => changed(&tx, "ca.unset", json!({})).await,
        }
    });
    Ok(unset?)
}

async fn changed(tx: &Tx<'_>, action: &'static str, metadata: serde_json::Value) -> Result<(), Failure> {
    let actor = system();
    audit(tx, Audited { actor: &actor, action, target: None, project: None, metadata }, &Origin::default()).await?;
    // Every agent is told.
    crate::model::desired_items::touch_every_target(tx).await
}

/// Whether a public authority can vouch for a host: a name of the public DNS, and no address. `host` is
/// spelled as a URL spells it.
pub fn is_publicly_certifiable(host: &str) -> bool {
    // Special-use names no public DNS delegates (RFC 6761, RFC 6762, RFC 8375), and ones private networks use.
    const PRIVATE: [&str; 11] = [
        "localhost",
        "local",
        "internal",
        "lan",
        "home",
        "corp",
        "intranet",
        "home.arpa",
        "test",
        "example",
        "invalid",
    ];
    if host.starts_with('[') || host.parse::<IpAddr>().is_ok() || !host.contains('.') {
        return false;
    }
    !PRIVATE.iter().any(|suffix| host == *suffix || host.strip_suffix(suffix).is_some_and(|rest| rest.ends_with('.')))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_names_of_the_public_dns_are_publicly_certifiable() {
        for host in ["telo.example.com", "a.b.io"] {
            assert!(is_publicly_certifiable(host), "{host}");
        }
        for host in
            ["localhost", "10.0.0.1", "[::1]", "server", "nas.local", "x.home.arpa", "db.internal", "telo.apps.test"]
        {
            assert!(!is_publicly_certifiable(host), "{host}");
        }
    }

    #[test]
    fn a_file_that_is_no_authority_s_is_refused() {
        let (authority, key) = make().unwrap();
        let now = crate::instants::now();
        let pair = KeyPair::generate().unwrap();
        let of = |is_ca, year| {
            let mut params = CertificateParams::default();
            params.is_ca = is_ca;
            params.not_after = rcgen::date_time_ymd(year, 1, 1);
            params.self_signed(&pair).unwrap().pem()
        };
        let ca = || IsCa::Ca(BasicConstraints::Unconstrained);
        assert_eq!(authorities_of(&authority, now).unwrap(), [pem_of(&der_of(&authority).unwrap())]);
        for (file, why) in [
            (format!("{authority}{key}"), "private key"),
            ("nothing".to_owned(), "no PEM certificate"),
            (of(IsCa::NoCa, 2090), "no authority's"),
            (of(ca(), 2020), "expired"),
            (format!("{authority}{authority}"), "twice"),
            ((0..9).map(|year| of(ca(), 2090 + year)).collect(), "9 certificates"),
        ] {
            let refused = authorities_of(&file, now).unwrap_err();
            // codeql[rust/cleartext-logging] a refusal names a certificate's position or a count, never the file's bytes
            assert!(refused.contains(why), "{refused}");
        }
    }
}
