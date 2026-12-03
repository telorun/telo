//! Public addresses, custom domains and base domains. No Node twin.

use std::collections::BTreeMap;

use serde_json::json;
use telo_deploy_agent_protocol::{
    ObservedEnvironment, ObservedRoute, RouteAddress, RoutingState, TlsState as AgentTls,
};
use telorun_deploy_protocol::shapes::{
    Address, AddressDomain, AddressError, AddressPage, AddressRecord, AddressRecordStatus, AddressType, AddressWanted, BaseDomain,
    BaseDomainPage, CreateBaseDomain, CreateDomain, CreateDomainAssignUse, DnsRecord, DnsRecordType, DomainConnection,
    DomainPage, DomainUse, Routing, SetAddress, TlsState,
};
use telorun_deploy_protocol::{IdKind, OutcomeCode, ProblemCode};
use telorun_http_transport::http::header::CONTENT_TYPE;

use crate::error::Failure;
use crate::instants::{instant, instant_or_null};
use crate::model::addresses::{
    address_error, assignments, base_domain_of, wanted_addresses, AssignmentRow, GivenAddress, AS_ADDRESS, AS_EXTRA,
    NOT_CERTIFIED, NOT_ROUTABLE,
};
use crate::model::application::{Application, PublicNeed};
use crate::model::contract::newest_application;
use crate::model::deployments::parsed;
use crate::model::domains::{
    add_domain, address_in_use, assign, challenge_of, check_domain, domain_view, is_under, remove_domain,
};
use crate::model::environments::environment_by_id;
use crate::model::placements::facts_of;
use crate::model::publication::target_of;
use crate::model::rows::{BaseDomainRow, DeploymentRow, DomainRow, EnvironmentRow, TargetRow};
use crate::protocol::handlers::{Answer, Call};
use crate::protocol::message::Outgoing;
use crate::protocol::refusal::Refusal;
use crate::random::new_id;
use crate::store::records::{by_id, insert, select, select_one};
use crate::store::Tx;
use crate::{in_read, values};

fn not_found() -> Refusal {
    Refusal::new(ProblemCode::NotFound)
}

/// The public needs of what an environment runs, else of the newest version that was prepared for it.
async fn public_needs(
    tx: &Tx<'_>,
    environment: &EnvironmentRow,
) -> Result<(Vec<PublicNeed>, Vec<GivenAddress>), Failure> {
    let current: Option<DeploymentRow> = match &environment.current_deployment_id {
        Some(id) => by_id(tx, id).await?,
        None => None,
    };
    let given = parsed(current.as_ref().and_then(|row| row.addresses_json.as_deref()))?.unwrap_or_default();
    let application = match current.as_ref().map(Application::of).transpose()?.flatten() {
        Some(application) => Some(application),
        None => newest_application(tx, environment).await?,
    };
    let mut needs = application.map(|application| application.public_needs()).unwrap_or_default();
    needs.sort_by(|left, right| left.need.cmp(&right.need));
    Ok((needs, given))
}

/// What an agent last saw of the environment's routes.
async fn observed_routes(
    tx: &Tx<'_>,
    environment: &EnvironmentRow,
) -> Result<(Vec<ObservedRoute>, Option<i64>), Failure> {
    let sql = "SELECT observed_json, observed_at FROM environment_observations WHERE environment_id = ?";
    let Some(mut row) = tx.get(sql, values![&environment.id]).await? else { return Ok((Vec::new(), None)) };
    let observed: ObservedEnvironment = serde_json::from_str(&row.take::<String>("observed_json")?)?;
    Ok((observed.routes, Some(row.take("observed_at")?)))
}

struct Seen {
    routing: Routing,
    tls: TlsState,
    error: Option<AddressError>,
}

/// What is wrong with an address, of what its agent saw: the code is made of the two closed words, and the
/// agent's own sentence is only the detail. Whoever lists an environment's addresses sees where it runs,
/// so no detail is withheld.
fn route_error(routing: &Routing, tls: &TlsState, message: Option<&str>) -> Option<AddressError> {
    let unroutable = || address_error(OutcomeCode::RoutingUnavailable, NOT_ROUTABLE, message);
    match (routing, tls) {
        (Routing::Refused, _) => Some(unroutable()),
        (Routing::Pending, _) => message.map(|_| unroutable()),
        (Routing::Routed, TlsState::Failed) => {
            Some(address_error(OutcomeCode::PublicUrlUnreachable, NOT_CERTIFIED, message))
        }
        _ => None,
    }
}

fn seen(routes: &[ObservedRoute], host: Option<&str>, port: Option<u16>) -> Seen {
    let found = routes.iter().find(|route| match &route.at {
        RouteAddress::Host(at) => Some(at.host.as_str()) == host,
        RouteAddress::Port(at) => Some(at.port) == port,
        RouteAddress::Other(_) => false,
    });
    let Some(route) = found else {
        return Seen { routing: Routing::Unknown, tls: TlsState::Unknown, error: None };
    };
    let routing = match route.routing {
            RoutingState::Routed => Routing::Routed,
            RoutingState::Pending => Routing::Pending,
            RoutingState::Refused => Routing::Refused,
            RoutingState::Unknown => Routing::Unknown,
    };
    let tls = match route.tls {
        AgentTls::Ready => TlsState::Ready,
        AgentTls::Issuing => TlsState::Issuing,
        AgentTls::Failed => TlsState::Failed,
        AgentTls::Unknown => TlsState::Unknown,
    };
    let error = route_error(&routing, &tls, route.message.as_deref());
    Seen { routing, tls, error }
}

async fn address_views(tx: &Tx<'_>, environment: &EnvironmentRow) -> Result<Vec<Address>, Failure> {
    let (needs, given) = public_needs(tx, environment).await?;
    let target = target_of(tx, environment).await?;
    let (routes, observed_at) = observed_routes(tx, environment).await?;
    let assigned = assignments(tx, &environment.id).await?;
    let failed: Option<AddressError> = parsed(environment.address_error_json.as_deref())?;
    let mut wanted: BTreeMap<String, (Option<GivenAddress>, Option<AddressError>)> = BTreeMap::new();
    for one in wanted_addresses(tx, environment, &target, &needs, false).await? {
        match one {
            Ok(address) => wanted.insert(address.need.clone(), (Some(address), None)),
            Err(none) => {
                let why = (!none.pending)
                    .then(|| address_error(OutcomeCode::RoutingUnavailable, NOT_ROUTABLE, Some(&none.detail)));
                wanted.insert(none.need, (None, why))
            }
        };
    }
    let mut views = Vec::with_capacity(needs.len());
    for need in &needs {
        views.push({
            let runs = given.iter().find(|address| address.need == need.need);
            let (wants, why) = wanted.remove(&need.need).unwrap_or_default();
            let at = runs.or(wants.as_ref());
            let found = seen(&routes, at.and_then(|at| at.host.as_deref()), at.and_then(|at| at.machine_port));
            let value = wants.as_ref().map(|wants| wants.value.clone());
            let value = value.or_else(|| runs.map(|runs| runs.value.clone())).unwrap_or_default();
            let changed = runs.is_some_and(|runs| runs.value != value);
            Address {
                need: need.need.clone(),
                r#type: if need.pattern { AddressType::TeloPublicHostPattern } else { AddressType::TeloPublicUrl },
                port: need.port.clone(),
                primary: need.primary,
                custom_domains: need.custom_domains,
                value: runs.map(|runs| runs.value.clone()),
                wanted: AddressWanted { value, error: failed.clone().filter(|_| changed).or(why) },
                domains: domains_of(need, &assigned, &routes),
                routing: found.routing,
                tls: found.tls,
                error: found.error,
                dns_record: record_of(tx, environment, need, &assigned, &target).await?,
                observed_at: instant_or_null(observed_at),
            }
        });
    }
    Ok(views)
}

fn domains_of(need: &PublicNeed, assigned: &[AssignmentRow], routes: &[ObservedRoute]) -> Vec<AddressDomain> {
    let of_need = assigned.iter().filter(|one| one.need == need.need);
    of_need
        .map(|one| {
            let found = seen(routes, Some(&one.host), None);
            AddressDomain {
                domain: one.host.clone(),
                r#use: if one.use_as == AS_EXTRA { DomainUse::Extra } else { DomainUse::Address },
                routing: found.routing,
                tls: found.tls,
                error: found.error,
            }
        })
        .collect()
}

/// What a CNAME's record says it is for, where the domain is not a zone's apex.
const CNAME_NOTE: &str = "Leads to wherever the app runs.";
/// What a CNAME's record says before a check told whether the domain is a zone's apex.
const CNAME_UNTOLD_NOTE: &str = "Leads to wherever the app runs; where the domain is a zone's apex, which can hold no \
                                 CNAME, the records below instead.";
/// What an address record says where the environment has no base domain.
const ADDRESS_NOTE: &str = "Leads to where the app runs.";
/// What an address record says where a CNAME would lead, but the domain may be a zone's apex.
const APEX_NOTE: &str =
    "Leads to where the app runs now: a zone's apex can hold no CNAME, so change it when the app is moved.";

/// What an address record says at a zone's apex: where the app runs now, and the alias that follows it instead.
fn apex_note(own: &str) -> String {
    format!(
        "{APEX_NOTE} Where your DNS provider offers ALIAS, ANAME or CNAME flattening at the apex, an alias to {own} \
         instead follows the app."
    )
}

/// The one record set a custom domain's address needs, each with its note: a CNAME to the environment's own host
/// where it has a base domain and the domain is no zone's apex, so that it follows the environment wherever it
/// runs; A / AAAA to where the target's machine says it is at an apex, which can hold no CNAME, or where there is
/// no base domain. Before a check told whether it is an apex: both, each note saying which applies.
fn record_set(own: Option<&str>, apex: Option<bool>, addresses: &[String]) -> Vec<(DnsRecordType, String, String)> {
    let mut set = Vec::new();
    if let (Some(own), false) = (own, apex == Some(true)) {
        let note = if apex.is_some() { CNAME_NOTE } else { CNAME_UNTOLD_NOTE };
        set.push((DnsRecordType::CNAME, own.to_owned(), note.to_owned()));
    }
    // Behind a proxy of the operator's the domain is routed there, which only they know.
    if own.is_none() || apex != Some(false) {
        let note = match (own, apex) {
            (None, _) => ADDRESS_NOTE.to_owned(),
            (Some(own), Some(true)) => apex_note(own),
            (Some(_), _) => APEX_NOTE.to_owned(),
        };
        set.extend(addresses.iter().map(|address| (record_type(address), address.clone(), note.clone())));
    }
    set
}

/// The record a custom domain's address needs: the first of its record set.
async fn record_of(
    tx: &Tx<'_>,
    environment: &EnvironmentRow,
    need: &PublicNeed,
    assigned: &[AssignmentRow],
    target: &TargetRow,
) -> Result<Option<AddressRecord>, Failure> {
    let Some(one) = assigned.iter().find(|one| one.need == need.need && one.use_as == AS_ADDRESS) else {
        return Ok(None);
    };
    let apex = domain_apex(tx, &one.host).await?;
    let own = own_host(tx, environment, target).await?;
    let set = record_set(own.as_deref(), apex, &machine_addresses(target)?);
    Ok(set.into_iter().next().map(|(r#type, value, note)| AddressRecord {
        r#type,
        name: one.host.clone(),
        value,
        status: AddressRecordStatus::Unknown,
        note: Some(note),
        checked_at: None,
    }))
}

/// The host of an environment's own that a CNAME points at: its label under its base domain.
async fn own_host(tx: &Tx<'_>, environment: &EnvironmentRow, target: &TargetRow) -> Result<Option<String>, Failure> {
    let base = base_domain_of(tx, environment, target).await?;
    Ok(base.map(|base| format!("{}.{base}", environment.label)))
}

/// What the last check of a custom domain found it: a zone's apex or not; `None` before one could tell.
async fn domain_apex(tx: &Tx<'_>, domain: &str) -> Result<Option<bool>, Failure> {
    let row = tx.get("SELECT apex FROM domains WHERE domain = ?", values![domain]).await?;
    Ok(row.map(|mut row| row.take::<Option<i64>>("apex")).transpose()?.flatten().map(|apex| apex == 1))
}

/// Where a target's machine says it is reached; none behind a proxy of the operator's, which only they know.
fn machine_addresses(target: &TargetRow) -> Result<Vec<String>, Failure> {
    Ok(facts_of(target)?.and_then(|facts| facts.routing_addresses).unwrap_or_default())
}

fn record_type(address: &str) -> DnsRecordType {
    match address.parse() {
        Ok(std::net::IpAddr::V4(_)) => DnsRecordType::A,
        Ok(std::net::IpAddr::V6(_)) => DnsRecordType::AAAA,
        Err(_) => DnsRecordType::CNAME,
    }
}

pub async fn list(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let mut items = address_views(tx, call.scope.environment()?).await?;
    if let Some(after) = call.page.after_text() {
        items.retain(|address| address.need.as_str() > after);
    }
    let next_cursor = call.page.cut(&mut items, |address| vec![address.need.as_str().into()]);
    Answer::of(&AddressPage { items, next_cursor })
}

pub async fn set(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let environment = call.scope.environment()?;
    let name = call.parameter("need")?;
    let (needs, _) = public_needs(tx, environment).await?;
    let need = needs.iter().find(|need| need.need == name).ok_or_else(not_found)?;
    call.expect_version(environment.values_revision)?;
    let body: SetAddress = call.body()?;
    let by = &call.caller.principal;
    let sql = "UPDATE environments SET values_revision = values_revision + 1 WHERE id = ?";
    tx.run(sql, values![&environment.id]).await?;
    assign(tx, call.host, environment, need, body.domain.as_deref(), &body.extra_domains, by).await?;
    let metadata = json!({ "need": name, "domain": body.domain, "extraDomains": body.extra_domains });
    call.audited(tx, "address.set", ("environment", &environment.id), metadata).await?;
    let environment = environment_by_id(tx, &environment.id).await?;
    let view = address_views(tx, &environment).await?.into_iter().find(|address| address.need == name);
    Answer::of(&view.ok_or_else(|| Failure::internal("an address is gone while it is answered"))?)
}

async fn domain_named(tx: &Tx<'_>, call: &Call<'_>) -> Result<DomainRow, Failure> {
    let rest = "WHERE id = ? AND environment_id = ?";
    let named = values![call.parameter("domain")?, &call.scope.environment()?.id];
    let row: Option<DomainRow> = select_one(tx, rest, named).await?;
    row.ok_or_else(|| not_found().into())
}

pub async fn list_domains(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let mut rest = "WHERE environment_id = ?".to_owned();
    let mut values = values![&call.scope.environment()?.id];
    if let Some(after) = call.page.after_text() {
        rest.push_str(" AND domain > ?");
        values.push(after.into());
    }
    rest.push_str(" ORDER BY domain LIMIT ?");
    values.push(call.page.asked().into());
    let mut rows: Vec<DomainRow> = select(tx, &rest, values).await?;
    let next_cursor = call.page.cut(&mut rows, |row| vec![row.domain.as_str().into()]);
    let mut items = Vec::with_capacity(rows.len());
    for row in &rows {
        items.push(domain_view(tx, row).await?);
    }
    Answer::of(&DomainPage { items, next_cursor })
}

pub async fn create_domain(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let environment = call.scope.environment()?;
    let body: CreateDomain = call.body()?;
    let asked = body.assign.map(|assign| {
        let r#use = match assign.r#use {
            CreateDomainAssignUse::Address => AS_ADDRESS,
            CreateDomainAssignUse::Extra => AS_EXTRA,
        };
        (assign.need, r#use)
    });
    let row = add_domain(tx, call.host, environment, &body.domain, asked).await?;
    let metadata = json!({ "domain": row.domain, "need": row.assign_need, "use": row.assign_use });
    call.audited(tx, "domain.created", ("domain", &row.id), metadata).await?;
    Ok(Answer::of(&domain_view(tx, &row).await?)?.created(row.id))
}

pub async fn domain_again(tx: &Tx<'_>, _: &Call<'_>, id: &str) -> Result<Option<Answer>, Failure> {
    match by_id::<DomainRow>(tx, id).await? {
        Some(row) => Ok(Some(Answer::of(&domain_view(tx, &row).await?)?)),
        None => Ok(None),
    }
}

pub async fn get_domain(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    Answer::of(&domain_view(tx, &domain_named(tx, call).await?).await?)
}

pub async fn delete_domain(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let row = domain_named(tx, call).await?;
    remove_domain(tx, &call.host.keys, call.scope.environment()?, &row, &call.caller.principal).await?;
    call.audited(tx, "domain.deleted", ("domain", &row.id), json!({ "domain": row.domain })).await?;
    Ok(Answer::none())
}

/// A domain just added, checked before it is answered: the network is asked once its row is committed, so a
/// repeat of the request answers the domain whatever became of the check.
pub async fn check_created_domain(call: &Call<'_>, written: Option<Answer>) -> Result<Outgoing, Failure> {
    let written = written.ok_or_else(|| Failure::internal("createDomain answers what it wrote"))?;
    let id = written.created.as_deref().ok_or_else(|| Failure::internal("createDomain names no domain it wrote"))?;
    check_domain(call.host, id, None).await?;
    let row: Option<DomainRow> = in_read!(&call.host.store, tx => by_id(&tx, id).await)?;
    let status = written.status.unwrap_or(201);
    let Some(row) = row else {
        // Removed meanwhile: what was written is what there is to say.
        let body = written.body.ok_or_else(|| Failure::internal("createDomain wrote no answer"))?;
        return Ok(Outgoing::empty(status).header(CONTENT_TYPE, "application/json").body(body));
    };
    let view = in_read!(&call.host.store, tx => domain_view(&tx, &row).await)?;
    Outgoing::json(status, &view)
}

/// Checks a domain now: the network is asked, so no transaction is held meanwhile.
pub async fn verify_domain(call: &Call<'_>, _: Option<Answer>) -> Result<Outgoing, Failure> {
    let store = &call.host.store;
    let row = in_read!(store, tx => domain_named(&tx, call).await)?;
    check_domain(call.host, &row.id, None).await?;
    let view = in_read!(store, tx => {
        let row = domain_named(&tx, call).await?;
        domain_view(&tx, &row).await
    })?;
    Outgoing::json(200, &view)
}

pub async fn connect_domain(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let row = domain_named(tx, call).await?;
    let challenge = challenge_of(&row);
    let mut records = vec![DnsRecord {
        r#type: DnsRecordType::TXT,
        name: challenge.name,
        value: challenge.value,
        note: Some("Proves that the domain is yours.".to_owned()),
    }];
    let environment = call.scope.environment()?;
    let target = target_of(tx, environment).await?;
    let own = own_host(tx, environment, &target).await?;
    let set = record_set(own.as_deref(), row.apex.map(|apex| apex == 1), &machine_addresses(&target)?);
    records.extend(set.into_iter().map(|(r#type, value, note)| DnsRecord {
        r#type,
        name: row.domain.clone(),
        value,
        note: Some(note),
    }));
    Answer::of(&DomainConnection { records, connect: None })
}

fn base_domain_view(row: &BaseDomainRow) -> BaseDomain {
    BaseDomain {
        id: row.id.clone(),
        domain: row.domain.clone(),
        // An administrator of the host says it is theirs, and no proof is asked.
        verified: true,
        verified_at: Some(instant(row.verified_at.unwrap_or(row.created_at))),
        challenge: None,
        last_check: None,
        target_ids: row.target_id.iter().cloned().collect(),
        created_at: instant(row.created_at),
    }
}

async fn base_domain_named(tx: &Tx<'_>, call: &Call<'_>) -> Result<BaseDomainRow, Failure> {
    let row: Option<BaseDomainRow> = by_id(tx, call.parameter("baseDomain")?).await?;
    row.ok_or_else(|| not_found().into())
}

pub async fn list_base_domains(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let (mut rest, mut values) = (String::new(), values![]);
    if let Some((created_at, id)) = call.page.after_pair() {
        rest.push_str("WHERE created_at > ? OR (created_at = ? AND id > ?) ");
        values.extend(values![created_at, created_at, id]);
    }
    rest.push_str("ORDER BY created_at, id LIMIT ?");
    values.push(call.page.asked().into());
    let mut rows: Vec<BaseDomainRow> = select(tx, &rest, values).await?;
    let next_cursor = call.page.cut(&mut rows, |row| vec![row.created_at.into(), row.id.as_str().into()]);
    Answer::of(&BaseDomainPage { items: rows.iter().map(base_domain_view).collect(), next_cursor })
}

pub async fn create_base_domain(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let CreateBaseDomain { domain } = call.body()?;
    let in_use = |detail: &str| Refusal::new(ProblemCode::BaseDomainInUse).detail(detail);
    for known in select::<BaseDomainRow>(tx, "", values![]).await? {
        if known.domain == domain {
            return Err(in_use("The base domain is there already.").into());
        }
        if is_under(&known.domain, &domain) || is_under(&domain, &known.domain) {
            return Err(in_use("The base domain overlaps another.").into());
        }
    }
    for mut custom in tx.all("SELECT domain FROM domains", values![]).await? {
        let custom: String = custom.take("domain")?;
        if is_under(&domain, custom.strip_prefix("*.").unwrap_or(&custom)) {
            return Err(address_in_use("A custom domain of an environment is under it.").into());
        }
    }
    let row = BaseDomainRow {
        id: new_id(IdKind::BaseDomain)?,
        domain,
        target_id: None,
        target_ordinal: 0,
        verified_at: Some(tx.now),
        drained_from_target_id: None,
        created_at: tx.now,
    };
    insert(tx, &row, "").await?;
    call.audited(tx, "base-domain.created", ("base-domain", &row.id), json!({ "domain": row.domain })).await?;
    Ok(Answer::of(&base_domain_view(&row))?.created(row.id))
}

pub async fn base_domain_again(tx: &Tx<'_>, _: &Call<'_>, id: &str) -> Result<Option<Answer>, Failure> {
    by_id::<BaseDomainRow>(tx, id).await?.map(|row| Answer::of(&base_domain_view(&row))).transpose()
}

pub async fn get_base_domain(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    Answer::of(&base_domain_view(&base_domain_named(tx, call).await?))
}

/// It is verified already: no proof is asked.
pub async fn verify_base_domain(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    get_base_domain(tx, call).await
}

pub async fn delete_base_domain(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let row = base_domain_named(tx, call).await?;
    let in_use = |detail: &str| Refusal::new(ProblemCode::BaseDomainInUse).detail(detail);
    if row.target_id.is_some() {
        return Err(in_use("A target serves the base domain.").into());
    }
    // What runs keeps the addresses it was given, whatever its target serves now.
    let sql = "SELECT d.addresses_json AS addresses FROM environments e JOIN deployments d \
               ON d.id = e.current_deployment_id WHERE d.addresses_json IS NOT NULL AND e.deleted_at IS NULL";
    for mut running in tx.all(sql, values![]).await? {
        let addresses: Vec<GivenAddress> = serde_json::from_str(&running.take::<String>("addresses")?)?;
        let under = |address: &GivenAddress| {
            address.host.as_deref().is_some_and(|host| is_under(&row.domain, host.strip_prefix("*.").unwrap_or(host)))
        };
        if addresses.iter().any(under) {
            return Err(in_use("An environment has an address under the base domain.").into());
        }
    }
    for mut assigned in tx.all("SELECT host FROM address_assignments", values![]).await? {
        let host: String = assigned.take("host")?;
        if is_under(&row.domain, host.strip_prefix("*.").unwrap_or(&host)) {
            return Err(in_use("An environment has an address under the base domain.").into());
        }
    }
    tx.run("DELETE FROM base_domains WHERE id = ?", values![&row.id]).await?;
    call.audited(tx, "base-domain.deleted", ("base-domain", &row.id), json!({ "domain": row.domain })).await?;
    Ok(Answer::none())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_s_error_is_made_of_what_its_agent_saw() {
        let code = |routing, tls, message: Option<&str>| route_error(&routing, &tls, message).map(|error| error.code);
        let said = Some("why");
        let unroutable = Some("routing_unavailable".to_owned());
        assert_eq!(code(Routing::Refused, TlsState::Unknown, None), unroutable);
        assert_eq!(code(Routing::Pending, TlsState::Issuing, said), unroutable);
        assert_eq!(code(Routing::Pending, TlsState::Issuing, None), None);
        assert_eq!(code(Routing::Routed, TlsState::Failed, said), Some("public_url_unreachable".to_owned()));
        for tls in [TlsState::Ready, TlsState::Issuing, TlsState::Unknown] {
            assert_eq!(code(Routing::Routed, tls, said), None);
        }
        assert_eq!(code(Routing::Unknown, TlsState::Failed, said), None);
        let long = "x".repeat(1500);
        let error = route_error(&Routing::Refused, &TlsState::Unknown, Some(&long)).unwrap();
        assert_eq!((error.message.as_str(), error.detail.map(|detail| detail.len())), (NOT_ROUTABLE, Some(1000)));
    }
}
