//! The intermediates of the installation's authority that edges on other machines issue from for their target's
//! base domains, so every host a client that pins the authority is sent to chains to it. A machine's key never
//! leaves it: its agent sends a signing request, and this signs an intermediate for that key, constrained to the
//! target's base domains, again before it ends and whenever those change. No Node twin.

use aws_lc_rs::digest::{digest, SHA256};
use rcgen::{
    BasicConstraints, CertificateParams, CertificateSigningRequestParams, CidrSubnet, DistinguishedName, DnType,
    GeneralSubtree, IsCa, Issuer, KeyPair, KeyUsagePurpose, NameConstraints, SerialNumber,
};
use serde_json::{json, Value};
use telo_agent_protocol::{Observed, EDGE_INTERMEDIATE_FEATURE};
use time::OffsetDateTime;

use crate::bounds::{
    EDGE_INTERMEDIATE_BACKDATED, EDGE_INTERMEDIATE_LEASE, EDGE_INTERMEDIATE_LIFE, EDGE_INTERMEDIATE_RENEWED_WITHIN,
    SECOND,
};
use crate::certificate_authority::{
    der_of, fingerprint, installation_authority, tokens_name_installation_authority,
};
use crate::error::Failure;
use crate::host::Host;
use crate::identity::audit::{audit, Audited};
use crate::identity::caller::{system, Origin};
use crate::identity::tokens::TokenHost;
use crate::model::desired_items::touch_target;
use crate::model::placements::any_target_by_id;
use crate::model::rows::TargetRow;
use crate::random::{hex, random};
use crate::store::leases::{claim, guard, release};
use crate::protocol::refusal::Refusal;
use crate::store::{Store, Tx};
use crate::{in_read, in_write, values};

const LEASE: &str = "edge-intermediates";

/// An intermediate as it was signed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Signed {
    pub certificate: String,
    /// Milliseconds since the epoch.
    pub not_after: i64,
}

/// SHA-256 of the public key of a request, lowercase hex; why it is refused otherwise.
pub fn requested_key(request: &str) -> Result<String, String> {
    let read = CertificateSigningRequestParams::from_pem(request).map_err(|error| format!("it does not read: {error}"))?;
    Ok(hex(digest(&SHA256, rcgen::PublicKeyData::der_bytes(&read.public_key)).as_ref()))
}

fn instant(milliseconds: i64) -> Result<OffsetDateTime, String> {
    OffsetDateTime::from_unix_timestamp(milliseconds / SECOND).map_err(|error| error.to_string())
}

/// Whether `name` is `domain` or below it.
fn below(name: &str, domain: &str) -> bool {
    name == domain || name.strip_suffix(domain).is_some_and(|rest| rest.ends_with('.'))
}

/// The protected hosts that are one of `domains` or below one: what an intermediate for them must exclude.
fn excluded_hosts(domains: &[String], protected: &[String]) -> Vec<String> {
    protected.iter().filter(|host| domains.iter().any(|domain| below(host, domain))).cloned().collect()
}

/// Signs, with `authority` (certificate and key, PEM), an intermediate for the key of `request` that may sign for
/// `domains` and the names below them alone: never for an address, nor for a host of the control plane's own
/// (`protected`: its address's and its Studio's) where it is one of those names.
pub fn sign(
    authority: (&str, &str),
    request: &str,
    domains: &[String],
    protected: &[String],
    now: i64,
) -> Result<Signed, String> {
    if domains.is_empty() {
        return Err("there is no base domain to constrain it to".to_owned());
    }
    let read = CertificateSigningRequestParams::from_pem(request).map_err(|error| format!("the request does not read: {error}"))?;
    let key = KeyPair::from_pem(authority.1).map_err(|error| format!("the authority's key does not read: {error}"))?;
    let issuer =
        Issuer::from_ca_cert_pem(authority.0, key).map_err(|error| format!("the authority does not read: {error}"))?;
    let mut params = CertificateParams::default();
    let mut name = DistinguishedName::new();
    name.push(DnType::CommonName, "Telo Edge Intermediate");
    params.distinguished_name = name;
    params.is_ca = IsCa::Ca(BasicConstraints::Constrained(0));
    params.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign, KeyUsagePurpose::DigitalSignature];
    let mut excluded_subtrees = vec![
        GeneralSubtree::IpAddress(CidrSubnet::V4([0; 4], [0; 4])),
        GeneralSubtree::IpAddress(CidrSubnet::V6([0; 16], [0; 16])),
    ];
    excluded_subtrees.extend(excluded_hosts(domains, protected).into_iter().map(GeneralSubtree::DnsName));
    params.name_constraints = Some(NameConstraints {
        permitted_subtrees: domains.iter().map(|domain| GeneralSubtree::DnsName(domain.clone())).collect(),
        excluded_subtrees,
    });
    // Its own serial: one of its key's hash would be the same for every intermediate of that key.
    let serial = random::<16>().map_err(|failure| failure.to_string())?;
    params.serial_number = Some(SerialNumber::from_slice(&serial));
    params.use_authority_key_identifier_extension = true;
    params.not_before = instant(now - EDGE_INTERMEDIATE_BACKDATED)?;
    let not_after = now + EDGE_INTERMEDIATE_LIFE;
    params.not_after = instant(not_after)?;
    let request = CertificateSigningRequestParams { params, public_key: read.public_key };
    let certificate = request.signed_by(&issuer).map_err(|error| format!("it cannot be signed: {error}"))?;
    Ok(Signed { certificate: certificate.pem(), not_after })
}

/// Takes the request a report carries for a target on another machine: a key it has not asked for before gets an
/// intermediate at once, where one can be signed.
pub async fn take_request(tx: &Tx<'_>, host: &Host, target: &TargetRow, observed: &Observed) -> Result<(), Failure> {
    let asks = observed.agent.features.iter().any(|feature| feature == EDGE_INTERMEDIATE_FEATURE);
    let Some(request) = observed.facts.edge_intermediate_csr.as_ref().filter(|_| asks && target.local == 0) else {
        return Ok(());
    };
    let sql = "SELECT request, public_key_sha256 FROM edge_intermediates WHERE target_id = ?";
    let held = match tx.get(sql, values![&target.id]).await? {
        Some(mut row) => Some((row.take::<String>("request")?, row.take::<String>("public_key_sha256")?)),
        None => None,
    };
    // Every report carries it: the one held is not read again.
    if held.as_ref().is_some_and(|(text, _)| text == request) {
        return Ok(());
    }
    let key = match requested_key(request) {
        Ok(key) => key,
        Err(why) => {
            tracing::warn!(target = target.id, why, "an edge's intermediate was asked for by a request that is refused");
            return Ok(());
        }
    };
    match held {
        Some((_, held)) if held == key => {
            let sql = "UPDATE edge_intermediates SET request = ? WHERE target_id = ?";
            tx.run(sql, values![request, &target.id]).await?;
            return Ok(());
        }
        Some(_) => {
            let sql = "UPDATE edge_intermediates SET request = ?, public_key_sha256 = ?, certificate = NULL, \
                       issuer_sha256 = NULL, domains_json = NULL, excluded_json = NULL, not_after = NULL, \
                       requested_at = ? WHERE target_id = ?";
            tx.run(sql, values![request, &key, tx.now, &target.id]).await?;
        }
        None => {
            let sql = "INSERT INTO edge_intermediates (target_id, request, public_key_sha256, requested_at) \
                       VALUES (?, ?, ?, ?)";
            tx.run(sql, values![&target.id, request, &key, tx.now]).await?;
        }
    }
    tend_one(tx, host, &target.id).await
}

/// What the target's edge is to issue from, as the desired state's `edgeIntermediate`: `None` where nothing is
/// signed for it by the authority tokens name now.
pub async fn of_target(tx: &Tx<'_>, host: &Host, target: &str) -> Result<Option<Value>, Failure> {
    if !tokens_name_installation_authority(tx, host.tokens.vouched).await? {
        return Ok(None);
    }
    let sql = "SELECT certificate, issuer_sha256, domains_json FROM edge_intermediates \
               WHERE target_id = ? AND certificate IS NOT NULL";
    let Some(mut row) = tx.get(sql, values![target]).await? else { return Ok(None) };
    let (issuer, _) = installation_authority(tx, &host.keys).await?;
    if row.take::<String>("issuer_sha256")? != fingerprint(&der_of(&issuer)?) {
        return Ok(None);
    }
    let domains: Value = serde_json::from_str(&row.take::<String>("domains_json")?)?;
    Ok(Some(json!({ "certificate": row.take::<String>("certificate")?, "issuer": issuer, "domains": domains })))
}

fn domain_of(address: &str) -> Option<String> {
    match url::Url::parse(address).ok()?.host()? {
        url::Host::Domain(name) => Some(name.to_ascii_lowercase()),
        _ => None,
    }
}

/// The hosts of the control plane's own, where they are names: its address's and its Studio's (`studio`, the
/// Studio URL where Studio is served apart). No intermediate signs for them, and no other target's base domain
/// is one.
pub fn protected_hosts(tokens: &TokenHost, studio: Option<&str>) -> Vec<String> {
    let mut hosts: Vec<String> = std::iter::once(tokens.address.as_str()).chain(studio).filter_map(domain_of).collect();
    hosts.dedup();
    hosts
}

/// Refuses a base domain that is a host of the control plane's own (its address's or its Studio's) for a target
/// other than the control plane's own, while tokens name the installation's authority; `named` is each domain with
/// the pointer it was named at.
pub async fn refuse_control_plane_host<'a>(
    tx: &Tx<'_>,
    tokens: &TokenHost,
    studio: Option<&str>,
    local: bool,
    named: impl IntoIterator<Item = (String, &'a str)>,
) -> Result<(), Failure> {
    if local {
        return Ok(());
    }
    let own = protected_hosts(tokens, studio);
    let Some((pointer, domain)) = named.into_iter().find(|(_, domain)| own.iter().any(|host| host == domain)) else {
        return Ok(());
    };
    if !tokens_name_installation_authority(tx, tokens.vouched).await? {
        return Ok(());
    }
    let message = format!(
        "is the control plane's own host ({domain}), which only the target of the machine it runs on may hold while \
         its authority signs the certificates of other machines"
    );
    Err(Refusal::unprocessable(&pointer, &message).into())
}

/// The host of the control plane's own (its address's or its Studio's) that a target other than the control
/// plane's own holds as a base domain.
pub async fn control_plane_host_held(tx: &Tx<'_>, tokens: &TokenHost, studio: Option<&str>) -> Result<Option<String>, Failure> {
    let sql = "SELECT 1 AS found FROM base_domains b JOIN targets t ON t.id = b.target_id WHERE b.domain = ? AND t.local = 0";
    for own in protected_hosts(tokens, studio) {
        if tx.exists(sql, values![&own]).await? {
            return Ok(Some(own));
        }
    }
    Ok(None)
}

/// Keeps `label` out of every name minted under a base domain. Where it was already held, by what: an
/// environment, a session, a share or a target's edge holds the host, which is then no longer the control plane's alone.
async fn reserve(store: &Store, label: &str) -> Result<Option<&'static str>, Failure> {
    in_write!(store, tx => {
        let sql = "INSERT INTO labels (label, created_at) VALUES (?, ?) ON CONFLICT (label) DO NOTHING";
        if tx.run(sql, values![label, tx.now]).await? == 1 {
            return Ok(None);
        }
        let holders = [
            ("an environment", "SELECT 1 AS found FROM environments WHERE label = ?"),
            ("a session", "SELECT 1 AS found FROM sessions WHERE id = ?"),
            ("a share", "SELECT 1 AS found FROM shares WHERE id = ?"),
            ("a target's edge", "SELECT 1 AS found FROM edge_labels WHERE label = ?"),
        ];
        for (holder, sql) in holders {
            if tx.exists(sql, values![label]).await? {
                return Ok(Some(holder));
            }
        }
        Ok(None)
    })
}

/// Keeps the first label of the control plane's own host out of every name minted under a base domain: no
/// environment, session or name assigned under a base domain is the control plane's host. What holds it already
/// is the answer.
pub async fn reserve_control_plane_label(store: &Store, tokens: &TokenHost) -> Result<Option<(String, &'static str)>, Failure> {
    reserve_first_label(store, &tokens.address).await
}

/// Keeps the first label of the host of `url` (the control plane's own, or its Studio's) out of every name minted
/// under a base domain; the label and what holds it already, where something does.
pub async fn reserve_first_label(store: &Store, url: &str) -> Result<Option<(String, &'static str)>, Failure> {
    let Some(label) = domain_of(url).and_then(|host| host.split('.').next().map(str::to_owned)) else { return Ok(None) };
    Ok(reserve(store, &label).await?.map(|holder| (label, holder)))
}

/// Why a base domain of another target cannot stay the control plane's own `host`.
pub fn host_held_message(host: &str) -> String {
    format!(
        "a target of another machine holds {host}, a host of the control plane's own, as a base domain: give it another \
         before the installation's own authority signs again"
    )
}

/// The control plane's own host, or its Studio's, that a target of another machine holds as a base domain while
/// tokens name the installation's authority.
pub async fn held_while_signing(store: &Store, tokens: &TokenHost, studio: Option<&str>) -> Result<Option<String>, Failure> {
    in_read!(store, tx => {
        if !tokens_name_installation_authority(&tx, tokens.vouched).await? {
            return Ok(None);
        }
        control_plane_host_held(&tx, tokens, studio).await
    })
}

/// Signs the target's intermediate where it has none, it ends soon, or what it would be constrained to changed;
/// withdraws it where none can be signed. The target's agent is told either.
async fn tend_one(tx: &Tx<'_>, host: &Host, target_id: &str) -> Result<(), Failure> {
    let sql = "SELECT request, certificate, issuer_sha256, domains_json, excluded_json, not_after FROM edge_intermediates \
               WHERE target_id = ?";
    let Some(mut row) = tx.get(sql, values![target_id]).await? else { return Ok(()) };
    let request: String = row.take("request")?;
    let held: Option<String> = row.take("certificate")?;
    let (held_issuer, held_domains): (Option<String>, Option<String>) = (row.take("issuer_sha256")?, row.take("domains_json")?);
    let held_excluded: Option<String> = row.take("excluded_json")?;
    let not_after: Option<i64> = row.take("not_after")?;
    let target = any_target_by_id(tx, target_id).await?;
    let signs = tokens_name_installation_authority(tx, host.tokens.vouched).await?
        && target.as_ref().is_some_and(|target| target.local == 0 && target.deleted_at.is_none());
    let mut domains = Vec::new();
    for mut row in tx.all("SELECT domain FROM base_domains WHERE target_id = ? ORDER BY domain", values![target_id]).await? {
        domains.push(row.take::<String>("domain")?);
    }
    if !signs || domains.is_empty() {
        if held.is_some() {
            let sql = "UPDATE edge_intermediates SET certificate = NULL, issuer_sha256 = NULL, domains_json = NULL, \
                       excluded_json = NULL, not_after = NULL WHERE target_id = ?";
            tx.run(sql, values![target_id]).await?;
            changed(tx, target_id, "edge_intermediate.withdrawn", json!({})).await?;
        }
        return Ok(());
    }
    let root = tx.get("SELECT certificate FROM certificate_authority WHERE id = 1", values![]).await?;
    let root: String = root.ok_or_else(|| Failure::internal("the store holds no certificate authority"))?.take("certificate")?;
    let issuer = fingerprint(&der_of(&root)?);
    let domains_json = serde_json::to_string(&domains)?;
    let protected = protected_hosts(&host.tokens, host.studio.url.as_deref());
    let excluded_json = serde_json::to_string(&excluded_hosts(&domains, &protected))?;
    let current = held.is_some()
        && held_issuer.as_deref() == Some(issuer.as_str())
        && held_domains.as_deref() == Some(domains_json.as_str())
        && held_excluded.as_deref() == Some(excluded_json.as_str())
        && not_after.is_some_and(|ends| ends - tx.now > EDGE_INTERMEDIATE_RENEWED_WITHIN);
    if current {
        return Ok(());
    }
    let authority = installation_authority(tx, &host.keys).await?;
    let signed = match sign((&authority.0, &authority.1), &request, &domains, &protected, tx.now) {
        Ok(signed) => signed,
        Err(why) => {
            tracing::error!(target = target_id, why, "an edge's intermediate cannot be signed");
            return Ok(());
        }
    };
    let sql = "UPDATE edge_intermediates SET certificate = ?, issuer_sha256 = ?, domains_json = ?, excluded_json = ?, \
               not_after = ? WHERE target_id = ?";
    tx.run(sql, values![&signed.certificate, &issuer, &domains_json, &excluded_json, signed.not_after, target_id]).await?;
    let metadata = json!({ "authority": issuer, "domains": domains, "notAfter": signed.not_after });
    changed(tx, target_id, "edge_intermediate.signed", metadata).await
}

async fn changed(tx: &Tx<'_>, target_id: &str, action: &'static str, metadata: Value) -> Result<(), Failure> {
    let actor = system();
    let entry = Audited { actor: &actor, action, target: Some(("target", target_id)), project: None, metadata };
    audit(tx, entry, &Origin::default()).await?;
    touch_target(tx, target_id).await?;
    Ok(())
}

/// Every target's intermediate, by one replica at a time: signed again before it ends, and whenever the target's
/// base domains or the authority tokens name changed.
pub async fn tend(host: &Host, holder: &str) -> Result<(), Failure> {
    let store = &host.store;
    let any = in_read!(store, tx => tx.exists("SELECT 1 AS found FROM edge_intermediates", values![]).await)?;
    if !any {
        return Ok(());
    }
    let Some(lease) = claim(store, LEASE, holder, EDGE_INTERMEDIATE_LEASE).await? else { return Ok(()) };
    let targets: Vec<String> = in_read!(store, tx => {
        let rows = tx.all("SELECT target_id FROM edge_intermediates ORDER BY target_id", values![]).await?;
        rows.into_iter().map(|mut row| row.take::<String>("target_id")).collect::<Result<Vec<_>, Failure>>()
    })?;
    for target in targets {
        in_write!(store, tx => {
            guard(&tx, &lease).await?;
            tend_one(&tx, host, &target).await
        })?;
    }
    release(store, &lease).await
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use rcgen::{CertificateParams, KeyPair};
    use rustls::client::danger::ServerCertVerifier;
    use rustls::client::WebPkiServerVerifier;
    use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
    use rustls::RootCertStore;

    use super::*;

    fn authority() -> (String, String) {
        let key = KeyPair::generate().unwrap();
        let mut params = CertificateParams::default();
        params.distinguished_name.push(DnType::CommonName, "Telo Control Plane CA");
        params.is_ca = IsCa::Ca(BasicConstraints::Constrained(1));
        params.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
        (params.self_signed(&key).unwrap().pem(), key.serialize_pem())
    }

    /// Whether a leaf for `names`, signed by the intermediate's key, is verified for `name` under the root alone.
    fn verified(root: &str, intermediate: &str, key: &KeyPair, names: &[&str], name: &str) -> bool {
        let issuer = Issuer::from_ca_cert_pem(intermediate, key).unwrap();
        let mut params = CertificateParams::new(names.iter().map(|name| (*name).to_owned()).collect::<Vec<_>>()).unwrap();
        params.use_authority_key_identifier_extension = true;
        let leaf_key = KeyPair::generate().unwrap();
        let leaf = params.signed_by(&leaf_key, &issuer).unwrap();
        let mut roots = RootCertStore::empty();
        roots.add(CertificateDer::from(der_of(root).unwrap())).unwrap();
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let verifier = WebPkiServerVerifier::builder_with_provider(Arc::new(roots), provider).build().unwrap();
        let chain = [CertificateDer::from(der_of(intermediate).unwrap())];
        let server = ServerName::try_from(name.to_owned()).unwrap();
        verifier.verify_server_cert(leaf.der(), &chain, &server, &[], UnixTime::now()).is_ok()
    }

    #[test]
    fn an_intermediate_signs_for_the_base_domains_alone_and_never_for_the_control_plane() {
        let (root, root_key) = authority();
        let key = KeyPair::generate().unwrap();
        let request = CertificateParams::default().serialize_request(&key).unwrap().pem().unwrap();
        let now = crate::instants::now();
        // Below the base domain, beside it, and deeper below it.
        for (base, control_plane) in
            [("deploy.internal", "cp.deploy.internal"), ("apps.telo.acme.com", "telo.acme.com"), ("acme.com", "telo.ops.acme.com")]
        {
            let signed = sign((&root, &root_key), &request, &[base.to_owned()], &[control_plane.to_owned()], now).unwrap();
            assert_eq!(signed.not_after, now + EDGE_INTERMEDIATE_LIFE);
            let leaf = |name: &str| verified(&root, &signed.certificate, &key, &[name], name);
            for host in [format!("m7p2w4.{base}"), format!("8080-m7p2w4.{base}"), format!("shop.{base}")] {
                assert!(leaf(&host), "{host} under {base}");
            }
            assert!(!leaf(control_plane), "{control_plane} under {base}");
            assert!(!leaf("shop.other.internal"));
            assert!(!leaf("10.0.0.5"));
        }
        // Its Studio's host is excluded beside the control plane's, where a base domain holds it.
        let protected = ["telo.acme.com".to_owned(), "studio.apps.lab.internal".to_owned()];
        let signed = sign((&root, &root_key), &request, &["apps.lab.internal".to_owned()], &protected, now).unwrap();
        let leaf = |name: &str| verified(&root, &signed.certificate, &key, &[name], name);
        assert!(leaf("m7p2w4.apps.lab.internal"));
        assert!(!leaf("studio.apps.lab.internal"));
        let signed = sign((&root, &root_key), &request, &["lab.internal".to_owned()], &[], now).unwrap();
        assert!(!verified(&root, &signed.certificate, &key, &["m7p2w4.lab.internal", "shop.other.internal"], "m7p2w4.lab.internal"));
        assert_eq!(requested_key(&request).unwrap(), hex(digest(&SHA256, &key.public_key_raw()).as_ref()));
        assert!(sign((&root, &root_key), &request, &[], &[], now).is_err());
        assert!(requested_key(&signed.certificate).is_err());
    }
}
