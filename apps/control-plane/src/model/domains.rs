//! Custom domains: proven by a record, assigned to a need, and rolled out. No Node twin.

use telorun_deploy_protocol::shapes::{
    DnsChallenge, DnsChallengeType, DnsCheck, DnsCheckCode, Domain, DomainAssignment, DomainUse, Principal, Trigger,
};
use telorun_deploy_protocol::{IdKind, OutcomeCode, ProblemCode};

use super::addresses::{
    address_error, assignments, reserved_under_base_domain, wanted_addresses, AssignmentRow, GivenAddress, AS_ADDRESS,
    AS_EXTRA, NOT_ROUTABLE,
};
use super::application::{Application, PublicNeed};
use super::contract::newest_application;
use super::deployments::{parsed, record_deployment, NewDeployment, ValuesOf};
use super::environments::environment_by_id;
use super::publication::{publish_environment, target_of};
use super::rows::{BaseDomainRow, DeploymentRow, DomainRow, EnvironmentRow};
use super::values::erased_names;
use crate::bounds::{
    DOMAIN_CHECKS, DOMAIN_CHECK_LATER, DOMAIN_CHECK_NEW, DOMAIN_CHECK_SOON, DOMAIN_LEASE, DOMAIN_LIFE,
};
use crate::error::Failure;
use crate::host::Host;
use crate::identity::caller::system;
use crate::instants::{instant, instant_or_null};
use crate::protocol::refusal::Refusal;
use crate::random::{new_id, random_hex};
use crate::sealing::data_keys::DataKeys;
use crate::store::leases::{claim, guard, release, Lease};
use crate::store::records::{by_id, insert, select, select_one};
use crate::store::Tx;
use crate::{in_read, in_write, values};

const CHALLENGE: &str = "telo-verify=";

/// The name of the record that proves a domain.
fn challenge_name(domain: &str) -> String {
    format!("_telo.{}", domain.strip_prefix("*.").unwrap_or(domain))
}

pub fn challenge_of(row: &DomainRow) -> DnsChallenge {
    DnsChallenge { r#type: DnsChallengeType, name: challenge_name(&row.domain), value: row.challenge_value.clone() }
}

pub async fn domain_view(tx: &Tx<'_>, row: &DomainRow) -> Result<Domain, Failure> {
    let assigned = assignments(tx, &row.environment_id).await?.into_iter().find(|one| one.host == row.domain);
    let intended = match (&row.assign_need, &row.assign_use) {
        (Some(need), Some(r#use)) if row.verified_at.is_none() && !need.is_empty() => {
            Some((need.clone(), r#use.clone()))
        }
        _ => None,
    };
    let assignment = assigned.map(|one| (one.need, one.use_as)).or(intended);
    Ok(Domain {
        id: row.id.clone(),
        environment_id: row.environment_id.clone(),
        domain: row.domain.clone(),
        verified: row.verified_at.is_some(),
        verified_at: instant_or_null(row.verified_at),
        challenge: Some(challenge_of(row)),
        assignment: assignment.map(|(need, r#use)| DomainAssignment { need, r#use: DomainUse::from(r#use.as_str()) }),
        last_check: match (row.last_check_at, &row.last_check_code) {
            (Some(at), Some(code)) => Some(DnsCheck { at: instant(at), code: DnsCheckCode::from(code.as_str()) }),
            _ => None,
        },
        record_missing_since: instant_or_null(row.record_missing_since),
        detached_at: instant_or_null(row.detached_at),
        expires_at: instant_or_null(row.expires_at),
        created_at: instant(row.created_at),
    })
}

/// Whether `lower` is `upper` or below it.
pub fn is_under(upper: &str, lower: &str) -> bool {
    lower == upper || lower.strip_suffix(upper).is_some_and(|rest| rest.ends_with('.'))
}

pub fn address_in_use(message: &str) -> Refusal {
    Refusal::new(ProblemCode::AddressInUse).detail(message)
}

fn unassignable(pointer: &str, code: &str, message: &str) -> Refusal {
    Refusal::new(ProblemCode::DomainNotAssignable)
        .detail("A domain cannot be that need's.")
        .error(pointer, code, message)
}

/// The host of the control plane's own address.
fn own_host(host: &Host) -> String {
    url::Url::parse(&host.address).ok().and_then(|url| url.host_str().map(str::to_owned)).unwrap_or_default()
}

/// Adds a domain to an environment, unverified.
pub async fn add_domain(
    tx: &Tx<'_>,
    host: &Host,
    environment: &EnvironmentRow,
    domain: &str,
    assign: Option<(Option<String>, &'static str)>,
) -> Result<DomainRow, Failure> {
    let plain = domain.strip_prefix("*.").unwrap_or(domain);
    if plain.parse::<std::net::IpAddr>().is_ok()
        || plain.rsplit('.').next().is_some_and(|last| last.bytes().all(|byte| byte.is_ascii_digit()))
    {
        return Err(Refusal::unprocessable("/body/domain", "is an address, and no domain").into());
    }
    if plain == own_host(host) {
        return Err(address_in_use("The domain is the control plane's own.").into());
    }
    let taken = "SELECT 1 AS found FROM domains WHERE domain = ?";
    if tx.exists(taken, values![domain]).await? {
        return Err(address_in_use("The domain is added already.").into());
    }
    for base in select::<BaseDomainRow>(tx, "", values![]).await? {
        if is_under(&base.domain, plain) {
            return Err(address_in_use("The domain is under a base domain.").into());
        }
    }
    let application = newest_application(tx, environment).await?;
    let needs = application.as_ref().map(Application::public_needs);
    let mut assigned = (None, None);
    if let Some((need, r#use)) = assign {
        if let Some(needs) = &needs {
            let need = need_named(needs, need.as_deref());
            let need =
                need.ok_or_else(|| Refusal::unprocessable("/body/assign/need", "is no public need of the app"))?;
            fits(need, domain, r#use, "/body/assign/need")?;
            assigned = (Some(need.need.clone()), Some(r#use.to_owned()));
        } else {
            // Told once a version is prepared: the main address, where none is named.
            assigned = (Some(need.unwrap_or_default()), Some(r#use.to_owned()));
        }
    }
    let row = DomainRow {
        id: new_id(IdKind::Domain)?,
        environment_id: environment.id.clone(),
        domain: domain.to_owned(),
        challenge_value: format!("{CHALLENGE}{}{}", random_hex()?, random_hex()?),
        assign_need: assigned.0,
        assign_use: assigned.1,
        verified_at: None,
        last_check_at: None,
        last_check_code: None,
        next_check_at: Some(tx.now + DOMAIN_CHECK_SOON),
        record_missing_since: None,
        detached_at: None,
        expires_at: Some(tx.now + DOMAIN_LIFE),
        apex: None,
        created_at: tx.now,
    };
    insert(tx, &row, "").await?;
    Ok(row)
}

fn need_named<'a>(needs: &'a [PublicNeed], name: Option<&str>) -> Option<&'a PublicNeed> {
    match name.filter(|name| !name.is_empty()) {
        Some(name) => needs.iter().find(|need| need.need == name),
        None => needs.iter().find(|need| need.primary),
    }
}

/// Holds a domain to what a need takes.
fn fits(need: &PublicNeed, domain: &str, r#use: &str, pointer: &str) -> Result<(), Refusal> {
    if r#use == AS_EXTRA && !need.custom_domains {
        let message = "The need declares no customDomains.";
        return Err(unassignable(pointer, "custom_domains_not_declared", message));
    }
    if r#use == AS_ADDRESS && need.pattern != domain.starts_with("*.") {
        let message = if need.pattern { "The need takes a *. domain." } else { "The need takes an exact domain." };
        return Err(unassignable(pointer, "domain_type_mismatch", message));
    }
    Ok(())
}

/// Holds a host a need is to be given to what it may be: a verified domain of the environment, or a free
/// name under a base domain of its target.
async fn assignable(
    tx: &Tx<'_>,
    host: &Host,
    environment: &EnvironmentRow,
    need: &PublicNeed,
    domain: &str,
    r#use: &str,
    pointer: &str,
) -> Result<(), Failure> {
    let held = "WHERE host = ?";
    let held: Option<AssignmentRow> = select_one(tx, held, values![domain]).await?;
    let custom = "WHERE environment_id = ? AND domain = ?";
    let custom: Option<DomainRow> = select_one(tx, custom, values![&environment.id, domain]).await?;
    if let Some(custom) = custom {
        if custom.verified_at.is_none() {
            return Err(unassignable(pointer, "domain_unverified", "The domain is not verified.").into());
        }
        fits(need, domain, r#use, pointer)?;
        if held.is_some_and(|held| held.need != need.need) {
            return Err(unassignable(pointer, "assigned_to_other_need", "The domain is another need's.").into());
        }
        return Ok(());
    }
    let base = "WHERE target_id = ?";
    let bases: Vec<BaseDomainRow> = select(tx, base, values![&environment.target_id]).await?;
    let label = bases.iter().find_map(|base| domain.strip_suffix(&base.domain)?.strip_suffix('.'));
    let Some(label) = label.filter(|label| !label.contains('.') && !label.contains('*')) else {
        return Err(unassignable(pointer, "domain_not_found", "The environment has no such domain.").into());
    };
    fits(need, domain, r#use, pointer)?;
    if domain == own_host(host) || reserved_under_base_domain(tx, label, &environment.id).await? {
        return Err(address_in_use("The name is another's.").into());
    }
    match held {
        Some(held) if held.environment_id != environment.id => {
            Err(address_in_use("The name is another environment's.").into())
        }
        Some(held) if held.need != need.need => {
            Err(unassignable(pointer, "assigned_to_other_need", "The name is another need's.").into())
        }
        _ => Ok(()),
    }
}

/// Makes a need's domains exactly these, and carries what that changes.
pub async fn assign(
    tx: &Tx<'_>,
    host: &Host,
    environment: &EnvironmentRow,
    need: &PublicNeed,
    address: Option<&str>,
    extra: &[String],
    by: &Principal,
) -> Result<(), Failure> {
    if let Some(domain) = address {
        assignable(tx, host, environment, need, domain, AS_ADDRESS, "/body/domain").await?;
    }
    for (at, domain) in extra.iter().enumerate() {
        let pointer = format!("/body/extraDomains/{at}");
        if address == Some(domain.as_str()) || extra[..at].contains(domain) {
            return Err(Refusal::unprocessable(&pointer, "is named twice").into());
        }
        assignable(tx, host, environment, need, domain, AS_EXTRA, &pointer).await?;
    }
    let named = values![&environment.id, &need.need];
    tx.run("DELETE FROM address_assignments WHERE environment_id = ? AND need = ?", named).await?;
    let wanted = address.map(|domain| (domain, AS_ADDRESS)).into_iter();
    for (domain, use_as) in wanted.chain(extra.iter().map(|domain| (domain.as_str(), AS_EXTRA))) {
        let row = AssignmentRow {
            environment_id: environment.id.clone(),
            need: need.need.clone(),
            host: domain.to_owned(),
            use_as: use_as.to_owned(),
            created_at: tx.now,
        };
        insert(tx, &row, "").await?;
    }
    carry(tx, &host.keys, environment, by).await
}

/// Carries changed assignments: extra domains in place, a changed address as a rollout.
pub async fn carry(tx: &Tx<'_>, keys: &DataKeys, environment: &EnvironmentRow, by: &Principal) -> Result<(), Failure> {
    publish_environment(tx, keys, &environment.id).await?;
    let by = serde_json::to_string(by)?;
    let sql = "UPDATE environments SET address_change_by_json = ?, address_error_json = NULL WHERE id = ?";
    tx.run(sql, values![by, &environment.id]).await?;
    roll_out_addresses(tx, keys, &environment.id).await
}

/// Rolls out addresses that changed, once nothing else is on its way: what is on its way and not applied
/// takes them itself.
pub async fn roll_out_addresses(tx: &Tx<'_>, keys: &DataKeys, id: &str) -> Result<(), Failure> {
    let Some(environment) = by_id::<EnvironmentRow>(tx, id).await? else { return Ok(()) };
    let Some(by) = environment.address_change_by_json.clone() else { return Ok(()) };
    let unfinished = "SELECT 1 AS found FROM deployments WHERE environment_id = ? AND finished_at IS NULL";
    if environment.suspended || tx.exists(unfinished, values![id]).await? {
        return Ok(());
    }
    let done = "UPDATE environments SET address_change_by_json = NULL WHERE id = ?";
    tx.run(done, values![id]).await?;
    let Some(current) = &environment.current_deployment_id else { return Ok(()) };
    let Some(current) = by_id::<DeploymentRow>(tx, current).await? else { return Ok(()) };
    let Some(application) = Application::of(&current)? else { return Ok(()) };
    let target = target_of(tx, &environment).await?;
    let given: Vec<GivenAddress> = parsed(current.addresses_json.as_deref())?.unwrap_or_default();
    let wanted = wanted_addresses(tx, &environment, &target, &application.public_needs(), false).await?;
    let same = wanted.iter().all(|wanted| {
        let Ok(wanted) = wanted else { return true };
        given.iter().any(|given| given.need == wanted.need && given.value == wanted.value)
    });
    if same {
        return Ok(());
    }
    let erased = erased_names(tx, &current.id).await?;
    if !erased.is_empty() {
        let detail = format!("A value recorded there was erased: {}. Redeploy to carry it.", erased.join(", "));
        let told = address_error(OutcomeCode::RoutingUnavailable, NOT_ROUTABLE, Some(&detail));
        let sql = "UPDATE environments SET address_error_json = ? WHERE id = ?";
        tx.run(sql, values![serde_json::to_string(&told)?, id]).await?;
        return Ok(());
    }
    let by: Principal = serde_json::from_str(&by)?;
    let deployment = NewDeployment::repeating(&current, Trigger::Addresses, ValuesOf::Deployment(&current), &by)?;
    record_deployment(tx, keys, &environment, deployment).await?;
    Ok(())
}

/// What a check of a domain's record found.
async fn checked(host: &Host, row: &DomainRow) -> (DnsCheckCode, Option<String>) {
    match host.resolver.txt(&challenge_name(&row.domain)).await {
        Ok(found) if found.contains(&row.challenge_value) => (DnsCheckCode::Verified, None),
        Ok(found) if found.iter().any(|text| text.starts_with(CHALLENGE)) => (DnsCheckCode::RecordMismatch, None),
        Ok(_) => (DnsCheckCode::RecordMissing, None),
        Err(why) => (DnsCheckCode::DnsUnavailable, Some(why)),
    }
}

/// Checks a domain now and writes what was found: one that is proven is assigned what it is for.
pub async fn check_domain(host: &Host, id: &str, lease: Option<&Lease>) -> Result<(), Failure> {
    let row: Option<DomainRow> = in_read!(&host.store, tx => by_id(&tx, id).await)?;
    let Some(row) = row.filter(|row| row.verified_at.is_none()) else { return Ok(()) };
    // Both questions at once: a check takes one lookup's patience at most.
    let ((code, why), apex) = tokio::join!(checked(host, &row), host.resolver.is_apex(&row.domain));
    if let Some(why) = why {
        tracing::warn!(domain = row.domain, reason = why, "a domain could not be checked");
    }
    let apex = match apex {
        Ok(apex) => Some(i64::from(apex)),
        Err(why) => {
            tracing::warn!(domain = row.domain, reason = why, "whether a domain is a zone's apex could not be told");
            None
        }
    };
    in_write!(&host.store, tx => {
        if let Some(lease) = lease {
            guard(&tx, lease).await?;
        }
        let row: Option<DomainRow> = by_id(&tx, id).await?;
        let Some(row) = row.filter(|row| row.verified_at.is_none()) else { return Ok(()) };
        let verified = code == DnsCheckCode::Verified;
        let new = tx.now - row.created_at < DOMAIN_CHECK_NEW;
        let next = (!verified).then(|| tx.now + if new { DOMAIN_CHECK_SOON } else { DOMAIN_CHECK_LATER });
        tx.run(
            "UPDATE domains SET last_check_at = ?, last_check_code = ?, verified_at = ?, expires_at = ?, \
             next_check_at = ?, apex = coalesce(?, apex) WHERE id = ?",
            values![
                tx.now,
                code.as_str(),
                verified.then_some(tx.now),
                if verified { None } else { row.expires_at },
                next,
                apex,
                id,
            ],
        )
        .await?;
        if verified {
            assign_verified(&tx, host, &row).await?;
        }
        Ok(())
    })
}

/// Gives a domain just proven to what it was added for. One that cannot be that need's stays the
/// environment's, assigned to nothing.
async fn assign_verified(tx: &Tx<'_>, host: &Host, row: &DomainRow) -> Result<(), Failure> {
    let (Some(need), Some(r#use)) = (&row.assign_need, &row.assign_use) else { return Ok(()) };
    let environment = environment_by_id(tx, &row.environment_id).await?;
    let Some(application) = newest_application(tx, &environment).await? else { return Ok(()) };
    let needs = application.public_needs();
    let Some(need) = need_named(&needs, Some(need)) else { return Ok(()) };
    if fits(need, &row.domain, r#use, "").is_err() {
        return Ok(());
    }
    let held = assignments(tx, &environment.id).await?;
    let mut address: Option<String> =
        held.iter().find(|one| one.need == need.need && one.use_as == AS_ADDRESS).map(|one| one.host.clone());
    let mut extra: Vec<String> =
        held.iter().filter(|one| one.need == need.need && one.use_as == AS_EXTRA).map(|one| one.host.clone()).collect();
    if r#use == AS_ADDRESS {
        address = Some(row.domain.clone());
    } else {
        extra.push(row.domain.clone());
    }
    assign(tx, host, &environment, need, address.as_deref(), &extra, &system()).await
}

/// Removes a domain; a need it was the address of gets its default address back.
pub async fn remove_domain(
    tx: &Tx<'_>,
    keys: &DataKeys,
    environment: &EnvironmentRow,
    row: &DomainRow,
    by: &Principal,
) -> Result<(), Failure> {
    tx.run("DELETE FROM domains WHERE id = ?", values![&row.id]).await?;
    let named = values![&environment.id, &row.domain];
    if tx.run("DELETE FROM address_assignments WHERE environment_id = ? AND host = ?", named).await? > 0 {
        carry(tx, keys, environment, by).await?;
    }
    Ok(())
}

const LEASE: &str = "domains";

/// Checks the domains that are due, and removes the ones nobody proved; by one replica at a time.
pub async fn tend(host: &Host, holder: &str) -> Result<(), Failure> {
    let store = &host.store;
    let due = in_read!(store, tx => {
        tx.exists("SELECT 1 AS found FROM domains WHERE next_check_at <= ? LIMIT 1", values![tx.now]).await
    })?;
    if !due {
        return Ok(());
    }
    let Some(lease) = claim(store, LEASE, holder, DOMAIN_LEASE).await? else { return Ok(()) };
    let rows: Vec<DomainRow> = in_read!(store, tx => {
        select(&tx, "WHERE next_check_at <= ? ORDER BY next_check_at LIMIT ?", values![tx.now, DOMAIN_CHECKS]).await
    })?;
    for row in rows {
        if row.expires_at.is_some_and(|at| at <= store.now()) {
            in_write!(store, tx => {
                guard(&tx, &lease).await?;
                tx.run("DELETE FROM domains WHERE id = ? AND verified_at IS NULL", values![&row.id]).await
            })?;
            continue;
        }
        check_domain(host, &row.id, Some(&lease)).await?;
    }
    release(store, &lease).await
}
