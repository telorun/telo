//! Targets and the enrollment of their agents. No Node twin.

use serde_json::{json, Map, Value};
use telo_agent_protocol::{CheckRequest, RouteAddress, CHECK_ID_PREFIX};
use telorun_deploy_protocol::shapes::{
    CreateTarget, Enrollment, EnrollmentCommand, Forward, ForwardPage, Role, SetDrain, TargetEnvironment,
    TargetEnvironmentPage, TargetPage, TargetSession, TargetSessionPage, TargetSessionStatus, TargetStatus, TargetTest,
    TargetUpdate, UpdateTarget,
};
use telorun_deploy_protocol::{IdKind, ProblemCode, TokenKind};

use crate::agents::install::install_commands;
use crate::bounds::ENROLLMENT_LIFE;
use crate::edge_intermediates::refuse_control_plane_host;
use crate::error::Failure;
use crate::identity::tokens::{ids_json, issue_secret};
use crate::instants::{instant, instant_or_null};
use crate::model::apps::app_view;
use crate::model::deployments::DEPLOYMENTS_TOPIC;
use crate::model::desired_items::{drop_item, put_item, target_topic, touch_target, Item, ItemKind};
use crate::model::drains::{self, is_destination, Drain};
use crate::model::environments::{environment_by_id, environment_views, environments_where};
use crate::model::forwards;
use crate::model::placements::{any_target_by_id, facts_of, target_by_id};
use crate::model::projects::project_view;
use crate::model::rows::{AppRow, EnvironmentRow, ProjectRow, TargetRow};
use crate::model::stages::stage_view;
use crate::model::targets::{
    ask_teardown, check_grants, check_limits, check_projects, check_settings, drivers, remove_deleted,
    set_base_domains, target_view, target_views, DRIVERS,
};
use crate::protocol::handlers::{Answer, Call};
use crate::protocol::message::Outgoing;
use crate::protocol::refusal::Refusal;
use crate::random::{new_id, new_own_id};
use crate::store::records::{by_id, insert, select};
use crate::store::Tx;
use crate::{in_read, values};

/// The target a request names; a deleted one is none.
async fn named(tx: &Tx<'_>, call: &Call<'_>) -> Result<TargetRow, Failure> {
    let row = target_by_id(tx, call.parameter("target")?).await?;
    row.ok_or_else(|| Refusal::new(ProblemCode::NotFound).into())
}

/// The target a request names, deleted or not: for the requests that still reach a deleted one.
async fn named_any(tx: &Tx<'_>, call: &Call<'_>) -> Result<TargetRow, Failure> {
    let row = any_target_by_id(tx, call.parameter("target")?).await?;
    row.ok_or_else(|| Refusal::new(ProblemCode::NotFound).into())
}

async fn answer(tx: &Tx<'_>, id: &str) -> Result<Option<Answer>, Failure> {
    let Some(row) = any_target_by_id(tx, id).await? else { return Ok(None) };
    Ok(Some(Answer::of(&target_view(tx, &row).await?)?.version(row.version)))
}

async fn existing(tx: &Tx<'_>, id: &str) -> Result<Answer, Failure> {
    answer(tx, id).await?.ok_or_else(|| Failure::internal("a target is gone while it is answered"))
}

async fn name_free(tx: &Tx<'_>, name: &str) -> Result<(), Failure> {
    if tx.exists("SELECT 1 AS taken FROM targets WHERE name = ?", values![name]).await? {
        return Err(Refusal::new(ProblemCode::SlugTaken).detail(format!("There is a target {name}.")).into());
    }
    Ok(())
}

/// No driver here connects to its target with credentials of the control plane's.
fn check_credentials(credentials: Option<&Map<String, Value>>) -> Result<(), Refusal> {
    match credentials {
        None => Ok(()),
        Some(_) => Err(Refusal::unprocessable("/body/credentials", "are not taken by a target whose agent enrolls")),
    }
}

pub async fn list(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let (mut rest, mut values) = (String::new(), values![]);
    let after = call.page.after_text();
    if let Some(after) = after {
        rest.push_str("WHERE id > ? ");
        values.push(after.into());
    }
    rest.push_str("ORDER BY id LIMIT ?");
    values.push(call.page.asked().into());
    let mut rows: Vec<TargetRow> = select(tx, &rest, values).await?;
    let next_cursor = call.page.cut(&mut rows, |row| vec![row.id.as_str().into()]);
    let items = target_views(tx, &rows).await?;
    let drivers = match after {
        None => Some(drivers(tx).await?),
        Some(_) => None,
    };
    Answer::of(&TargetPage { items, next_cursor, drivers })
}

pub async fn create(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let body: CreateTarget = call.body()?;
    if body.driver.as_ref().is_some_and(|driver| !DRIVERS.iter().any(|known| known.name == driver)) {
        let names: Vec<&str> = DRIVERS.iter().map(|driver| driver.name).collect();
        return Err(Refusal::unprocessable("/body/driver", &format!("is none of {}", names.join(", "))).into());
    }
    check_credentials(body.credentials.as_ref())?;
    check_settings(None, &body.settings.unwrap_or_default())?;
    let allowed = body.allowed_project_ids.flatten();
    check_projects(tx, allowed.as_deref(), "/body/allowedProjectIds").await?;
    name_free(tx, &body.name).await?;
    let base_domains = body.base_domains.unwrap_or_default();
    refuse_control_plane_host(tx, &call.host.tokens, call.host.studio.url.as_deref(), false, base_named(&base_domains)).await?;
    let grants = body.grants.unwrap_or_default();
    let row = TargetRow {
        id: new_id(IdKind::Target)?,
        name: body.name,
        driver: body.driver,
        settings_json: "{}".to_owned(),
        settings_generation: 1,
        facts_json: None,
        grants_json: serde_json::to_string(&grants)?,
        update_mode: TargetUpdate::Automatic.as_str().to_owned(),
        status: TargetStatus::Unverified.as_str().to_owned(),
        checked_at: None,
        checks_json: None,
        test_requested_at: None,
        allowed_project_ids_json: ids_json(allowed.as_deref())?,
        default_base_domain: base_domains.first().cloned(),
        desired_revision: 1,
        desired_horizon: 0,
        complete_run: None,
        complete_since: None,
        resend_wanted: false,
        resend_run: None,
        resend_sequence: None,
        local: 0,
        deleted_at: None,
        teardown_purge: None,
        teardown_answered_at: None,
        drain_to_target_id: None,
        drain_started_at: None,
        drain_started_by_json: None,
        drain_attempt_at: None,
        sessions_max: 0,
        version: 1,
        created_at: tx.now,
        updated_at: tx.now,
    };
    insert(tx, &row, "").await?;
    set_base_domains(tx, &row.id, &base_domains).await?;
    crate::model::edge_hosts::ensure(tx, &row.id).await?;
    let metadata = json!({ "name": row.name, "baseDomains": base_domains, "grants": grants });
    call.audited(tx, "target.created", ("target", &row.id), metadata).await?;
    Ok(existing(tx, &row.id).await?.created(row.id))
}

pub async fn again(tx: &Tx<'_>, _: &Call<'_>, id: &str) -> Result<Option<Answer>, Failure> {
    answer(tx, id).await
}

pub async fn get(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    existing(tx, &named_any(tx, call).await?.id).await
}

pub async fn update(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let target = named(tx, call).await?;
    call.expect_version(target.version)?;
    let body: UpdateTarget = call.body()?;
    check_credentials(body.credentials.as_ref())?;
    let before = target_view(tx, &target).await?;
    let mut next = target.clone();
    if let Some(allowed) = body.allowed_project_ids {
        check_projects(tx, allowed.as_deref(), "/body/allowedProjectIds").await?;
        next.allowed_project_ids_json = ids_json(allowed.as_deref())?;
    }
    if let Some(name) = body.name.filter(|name| *name != target.name) {
        name_free(tx, &name).await?;
        next.name = name;
    }
    if let Some(change) = body.settings {
        // A member left out keeps its value, null clears it.
        let mut settings = before.settings.clone();
        let facts = facts_of(&target)?;
        check_limits(facts.as_ref(), &change)?;
        settings.extend(change);
        settings.retain(|_, value| !value.is_null());
        check_settings(facts.as_ref(), &settings)?;
        next.settings_json = serde_json::to_string(&settings)?;
    }
    let local = target.local == 1;
    if let Some(named) = &body.base_domains {
        refuse_control_plane_host(tx, &call.host.tokens, call.host.studio.url.as_deref(), local, base_named(named)).await?;
    }
    if let Some(domain) = &body.default_base_domain {
        let named = [("/body/defaultBaseDomain".to_owned(), domain.as_str())];
        refuse_control_plane_host(tx, &call.host.tokens, call.host.studio.url.as_deref(), local, named).await?;
    }
    let base_domains = body.base_domains.unwrap_or_else(|| before.base_domains.clone());
    if base_domains != before.base_domains {
        if target.drain_to_target_id.is_some() {
            let message = "cannot change while the target is drained: its base domains go to the destination once nothing is left";
            return Err(Refusal::unprocessable("/body/baseDomains", message).into());
        }
        set_base_domains(tx, &target.id, &base_domains).await?;
    }
    if let Some(domain) = body.default_base_domain {
        if !base_domains.contains(&domain) {
            let message = "is none of the target's base domains";
            return Err(Refusal::unprocessable("/body/defaultBaseDomain", message).into());
        }
        next.default_base_domain = Some(domain);
    }
    next.default_base_domain = next.default_base_domain.filter(|domain| base_domains.contains(domain));
    next.default_base_domain = next.default_base_domain.or_else(|| base_domains.first().cloned());
    if let Some(grants) = body.grants {
        check_grants(facts_of(&target)?.as_ref(), grants.iter().map(|grant| grant.as_str()))?;
        next.grants_json = serde_json::to_string(&grants)?;
    }
    if let Some(update) = body.update {
        next.update_mode = update.as_str().to_owned();
    }
    if let Some(sessions) = &body.sessions {
        // Lowering it stops none of those running.
        next.sessions_max = sessions.max;
    }
    let desired = |row: &TargetRow| (row.settings_json.clone(), row.grants_json.clone(), row.update_mode.clone());
    let own =
        |row: &TargetRow| (row.name.clone(), row.allowed_project_ids_json.clone(), row.default_base_domain.clone());
    let desired_changed = desired(&next) != desired(&target);
    let sessions_changed = next.sessions_max != target.sessions_max;
    if desired_changed || own(&next) != own(&target) || base_domains != before.base_domains || sessions_changed {
        tx.run(
            "UPDATE targets SET name = ?, settings_json = ?, settings_generation = settings_generation + ?, \
             grants_json = ?, update_mode = ?, allowed_project_ids_json = ?, default_base_domain = ?, \
             sessions_max = ?, version = version + 1, updated_at = ? WHERE id = ?",
            values![
                &next.name,
                &next.settings_json,
                i64::from(desired_changed),
                &next.grants_json,
                &next.update_mode,
                &next.allowed_project_ids_json,
                &next.default_base_domain,
                next.sessions_max,
                tx.now,
                &target.id,
            ],
        )
        .await?;
        let members: Vec<&String> = call.body.as_object().into_iter().flat_map(Map::keys).collect();
        call.audited(tx, "target.updated", ("target", &target.id), json!({ "members": members })).await?;
        // A target a build before edge labels made gets one with its next change.
        crate::model::edge_hosts::ensure(tx, &target.id).await?;
        touch_target(tx, &target.id).await?;
    }
    existing(tx, &target.id).await
}

pub async fn delete(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let target = named_any(tx, call).await?;
    if target.deleted_at.is_some() {
        return Answer::of(&target_view(tx, &target).await?);
    }
    if target.local == 1 {
        let refusal = Refusal::new(ProblemCode::TargetHostsControlPlane);
        let detail = "It is the machine this control plane runs on, which `sudo telo-control-plane uninstall` removes.";
        return Err(refusal.detail(detail).into());
    }
    let of = || values![&target.id];
    let bound = environments_where(tx, "WHERE target_id = ? ORDER BY id", of()).await?;
    let staged = tx.exists("SELECT 1 AS found FROM stages WHERE target_id = ? LIMIT 1", of()).await?;
    let volumes = tx.exists("SELECT 1 AS found FROM volumes WHERE target_id = ? LIMIT 1", of()).await?;
    if !bound.is_empty() || staged || volumes {
        let ids: Vec<String> = bound.into_iter().map(|row| row.id).collect();
        let refusal = Refusal::new(ProblemCode::EnvironmentExists);
        let refusal = refusal.detail("Environments or volumes are on the target, or a stage names it.");
        return Err(refusal.with("environmentIds", ids).into());
    }
    if is_destination(tx, &target.id).await? {
        let refusal = Refusal::new(ProblemCode::EnvironmentExists);
        let refusal = refusal.detail("A drain of another target moves its environments to it.");
        return Err(refusal.with("environmentIds", Vec::<String>::new()).into());
    }
    give_base_domains(tx, &target.id).await?;
    // Its sessions go with it: their storage is there, so none is moved.
    crate::model::sessions::stop_all_on_target(tx, &target.id).await?;
    call.audited(tx, "target.deleted", ("target", &target.id), json!({ "name": target.name })).await?;
    if !tx.exists("SELECT 1 AS found FROM agents WHERE target_id = ?", of()).await? {
        // Nobody is on its machine to clean it.
        let mut view = target_view(tx, &target).await?;
        view.deleted_at = Some(instant(tx.now));
        tx.run("DELETE FROM targets WHERE id = ?", of()).await?;
        tx.wake(target_topic(&target.id));
        return Answer::of(&view);
    }
    // It takes nothing more: its machine is asked to remove everything, and the target goes when it says so.
    let sql = "UPDATE targets SET deleted_at = ?, version = version + 1, updated_at = ? WHERE id = ?";
    tx.run(sql, values![tx.now, tx.now, &target.id]).await?;
    tx.run("DELETE FROM enrollments WHERE target_id = ? AND used_at IS NULL", of()).await?;
    ask_teardown(tx, &target.id, Some(true)).await?;
    // The preparations it was given go to another agent.
    tx.wake(DEPLOYMENTS_TOPIC);
    let deleted = any_target_by_id(tx, &target.id).await?.ok_or_else(|| Failure::internal("a target is gone"))?;
    Answer::of(&target_view(tx, &deleted).await?)
}

pub async fn drain(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let target = named(tx, call).await?;
    let body: SetDrain = call.body()?;
    drains::drain(tx, &target, &body, &call.caller.principal, call.origin).await?;
    let drained = target_by_id(tx, &target.id).await?.ok_or_else(|| Failure::internal("a target is gone"))?;
    let to = drained.drain_to_target_id.clone();
    // Its base domains are the destination's once nothing is left on it.
    if let Some(destination) = to.as_deref() {
        let destination = target_by_id(tx, destination).await?.ok_or_else(|| Failure::internal("a target is gone"))?;
        let held = target_view(tx, &target).await?.base_domains;
        let named = held.iter().map(|domain| ("/body/toTargetId".to_owned(), domain.as_str()));
        refuse_control_plane_host(tx, &call.host.tokens, call.host.studio.url.as_deref(), destination.local == 1, named).await?;
    }
    call.audited(tx, "target.drained", ("target", &target.id), json!({ "toTargetId": to })).await?;
    existing(tx, &target.id).await
}

pub async fn undrain(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let target = named(tx, call).await?;
    if target.drain_to_target_id.is_some() {
        drains::undrain(tx, &call.host.keys, &target).await?;
        call.audited(tx, "target.undrained", ("target", &target.id), json!({})).await?;
    }
    existing(tx, &target.id).await
}

/// The environments bound to a target, and while it is drained those its drain moved away.
pub async fn environments(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let target = named(tx, call).await?;
    let drain = Drain::of(&target)?;
    let mut rest = "WHERE (target_id = ?".to_owned();
    let mut values = values![&target.id];
    if let Some(drain) = &drain {
        rest.push_str(" OR (moved_from_target_id = ? AND moved_at >= ?)");
        values.extend(values![&target.id, drain.started_at]);
    }
    rest.push_str(if call.asks("deleted") { ") AND deleted_at IS NOT NULL" } else { ") AND deleted_at IS NULL" });
    if let Some(after) = call.page.after_text() {
        rest.push_str(" AND id > ?");
        values.push(after.into());
    }
    rest.push_str(" ORDER BY id LIMIT ?");
    values.push(call.page.asked().into());
    let mut rows: Vec<EnvironmentRow> = select(tx, &rest, values).await?;
    let next_cursor = call.page.cut(&mut rows, |row| vec![row.id.as_str().into()]);
    let views = environment_views(tx, &rows).await?;
    let mut items = Vec::with_capacity(rows.len());
    for (row, environment) in rows.iter().zip(views) {
        let gone = || Failure::internal("what an environment belongs to is not there");
        let project: ProjectRow = by_id(tx, &row.project_id).await?.ok_or_else(gone)?;
        let app: AppRow = by_id(tx, &row.app_id).await?.ok_or_else(gone)?;
        let stage = stage_view(tx, &row.stage_id).await?.ok_or_else(gone)?;
        let r#move = match &drain {
            Some(drain) => Some(drains::move_of(tx, drain, row).await?),
            None => None,
        };
        items.push(TargetEnvironment {
            environment,
            project: project_view(&project, Role::Admin),
            app: app_view(&app),
            stage,
            r#move,
        });
    }
    Answer::of(&TargetEnvironmentPage { items, next_cursor })
}

/// The sessions placed on a target, oldest first, each with its owner.
pub async fn sessions(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let target = named_any(tx, call).await?;
    let mut rows = crate::model::sessions::sessions_of_target(tx, &target.id).await?;
    // Keyed by when it was made, as text that sorts as the number does, then by id.
    let key = |row: &crate::model::sessions::SessionRow| (format!("{:020}", row.created_at), row.id.clone());
    if let Some((created, id)) = call.page.after_texts() {
        let after = (created.to_owned(), id.to_owned());
        rows.retain(|row| key(row) > after);
    }
    rows.truncate(usize::try_from(call.page.asked()).unwrap_or(usize::MAX));
    let next_cursor = call.page.cut(&mut rows, |row| {
        let (created, id) = key(row);
        vec![created.into(), id.into()]
    });
    let mut items = Vec::with_capacity(rows.len());
    for row in rows {
        let account = crate::identity::accounts::account_by_id(tx, &row.owner_id).await?;
        let owner = account.map(|account| account.principal()).unwrap_or_else(crate::identity::caller::system);
        items.push(TargetSession {
            id: row.id,
            workspace: row.workspace,
            owner,
            status: TargetSessionStatus::from(row.status.as_str()),
            created_at: instant(row.created_at),
            last_active_at: instant(row.last_active_at),
        });
    }
    Answer::of(&TargetSessionPage { items, next_cursor })
}

pub async fn forwards(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let target = named(tx, call).await?;
    let after = call.page.after_texts();
    let mut rows = forwards::routes_of_target(tx, &target.id, after, call.page.asked()).await?;
    let next_cursor = call
        .page
        .cut(&mut rows, |(_, route)| vec![route.environment_id.as_str().into(), route.address.as_str().into()]);
    let facts = facts_of(&target)?;
    let listener = crate::model::addresses::public_listener(facts.as_ref());
    let machine = facts.and_then(|facts| facts.routing_addresses?.into_iter().next());
    let mut items = Vec::with_capacity(rows.len());
    for (forward, route) in rows {
        let environment = environment_by_id(tx, &forward.environment_id).await?;
        let gone = || Failure::internal("what an environment belongs to is not there");
        let project: ProjectRow = by_id(tx, &environment.project_id).await?.ok_or_else(gone)?;
        let app: AppRow = by_id(tx, &environment.app_id).await?.ok_or_else(gone)?;
        let stage = stage_view(tx, &environment.stage_id).await?.ok_or_else(gone)?;
        let (address, record) = match forwards::route_address(&route)? {
            RouteAddress::Host(at) => (listener.origin(&at.host), Some(record_of(tx, &environment, &at.host).await?)),
            RouteAddress::Port(at) => {
                let host = crate::model::addresses::url_host(machine.as_deref().unwrap_or_default());
                (listener.origin_at(&host, at.port), None)
            }
            RouteAddress::Other(_) => continue,
        };
        items.push(Forward {
            environment_id: forward.environment_id.clone(),
            project: project_view(&project, Role::Admin),
            app: app_view(&app),
            stage,
            address,
            record,
            resolves_here: route.resolves_here.map(|here| here == 1),
            checked_at: instant_or_null(route.checked_at),
            error: forwards::refusal(&forward),
        });
    }
    Answer::of(&ForwardPage { items, next_cursor })
}

/// The DNS record that leads a forwarded host to its target: the base domain's family for a name under it and
/// for a custom domain whose record is a CNAME, else the name itself.
async fn record_of(tx: &Tx<'_>, environment: &EnvironmentRow, host: &str) -> Result<String, Failure> {
    let name = host.strip_prefix("*.").unwrap_or(host);
    let Some(base) = &environment.base_domain else { return Ok(name.to_owned()) };
    if name == base || name.ends_with(&format!(".{base}")) {
        return Ok(format!("*.{base}"));
    }
    let sql = "SELECT apex FROM domains WHERE environment_id = ? AND domain = ?";
    let apex: Option<i64> = match tx.get(sql, values![&environment.id, name]).await? {
        Some(mut row) => row.take("apex")?,
        None => None,
    };
    Ok(if apex == Some(0) { format!("*.{base}") } else { name.to_owned() })
}

/// Gives each base domain of a target going to the target that runs environments under it.
async fn give_base_domains(tx: &Tx<'_>, target: &str) -> Result<(), Failure> {
    let sql = "SELECT b.id AS id, (SELECT e.target_id FROM environments e WHERE e.base_domain = b.domain \
               AND e.target_id <> ? ORDER BY e.id LIMIT 1) AS runs_on FROM base_domains b WHERE b.target_id = ? \
               ORDER BY b.target_ordinal";
    for mut row in tx.all(sql, values![target, target]).await? {
        let (id, runs_on): (String, Option<String>) = (row.take("id")?, row.take("runs_on")?);
        let Some(runs_on) = runs_on else { continue };
        let last = "SELECT max(target_ordinal) AS last FROM base_domains WHERE target_id = ?";
        let after = match tx.get(last, values![&runs_on]).await? {
            Some(mut row) => row.take::<Option<i64>>("last")?.map_or(0, |last| last + 1),
            None => 0,
        };
        let sql = "UPDATE base_domains SET target_id = ?, target_ordinal = ?, drained_from_target_id = ? WHERE id = ?";
        tx.run(sql, values![&runs_on, after, target, &id]).await?;
    }
    Ok(())
}

pub async fn test(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let target = named(tx, call).await?;
    // `checkedAt` passes `requestedAt` when it is over, so the next one is asked for after it.
    let running = target.test_requested_at.filter(|at| target.checked_at.is_none_or(|checked| checked <= *at));
    let requested_at = match running {
        Some(at) => at,
        None => {
            let at = tx.now.max(target.checked_at.unwrap_or(0));
            tx.run("UPDATE targets SET test_requested_at = ? WHERE id = ?", values![at, &target.id]).await?;
            call.audited(tx, "target.tested", ("target", &target.id), json!({})).await?;
            let check = CheckRequest { id: new_own_id(CHECK_ID_PREFIX)?, generation: 1, requested_at: instant(at) };
            let item = Item { target: &target.id, kind: ItemKind::Check, id: &check.id };
            // One asked for before is absorbed by this one.
            let earlier = "SELECT id FROM desired_items WHERE target_id = ? AND kind = 'check' AND listed = 1";
            for mut row in tx.all(earlier, values![&target.id]).await? {
                drop_item(tx, &target.id, ItemKind::Check, &row.take::<String>("id")?).await?;
            }
            put_item(tx, &item, true, &check, 0).await?;
            at
        }
    };
    Answer::of(&TargetTest { requested_at: instant(requested_at) })
}

pub async fn enroll(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let target = named(tx, call).await?;
    tx.run("DELETE FROM enrollments WHERE target_id = ? AND used_at IS NULL", values![&target.id]).await?;
    let secret = issue_secret(tx, TokenKind::Enrollment, &call.host.tokens).await?;
    let expires_at = tx.now + ENROLLMENT_LIFE;
    tx.run(
        "INSERT INTO enrollments (id, target_id, secret_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
        values![new_own_id("enr")?, &target.id, &secret.hash, tx.now, expires_at],
    )
    .await?;
    call.audited(tx, "enrollment.created", ("target", &target.id), json!({})).await?;
    Answer::of(&Enrollment { token: secret.token, expires_at: instant(expires_at), commands: Vec::new() })
}

/// An enrollment takes no `Idempotency-Key`: its token is shown once.
pub async fn enroll_again(_: &Tx<'_>, _: &Call<'_>, _: &str) -> Result<Option<Answer>, Failure> {
    Err(Failure::internal("createEnrollment takes no Idempotency-Key"))
}

/// The enrollment just written, with the lines that install an agent: the script an agent installs from is
/// rendered for this control plane, so its hash is asked of the release's blob once no transaction is held.
/// None while the control plane holds no release of its own version to install an agent from.
pub async fn check_enrolled(call: &Call<'_>, written: Option<Answer>) -> Result<Outgoing, Failure> {
    let written = written.ok_or_else(|| Failure::internal("createEnrollment answers what it wrote"))?;
    let body = written.body.ok_or_else(|| Failure::internal("createEnrollment wrote no answer"))?;
    let mut enrollment: Value = serde_json::from_slice(&body)?;
    let driver = in_read!(&call.host.store, tx => named(&tx, call).await.map(|target| target.driver))?;
    let commands: Vec<EnrollmentCommand> = install_commands(call.host)
        .await?
        .into_iter()
        .filter(|(name, _)| driver.as_ref().is_none_or(|driver| driver == name))
        .map(|(driver, command)| EnrollmentCommand { driver: driver.to_owned(), command })
        .collect();
    enrollment["commands"] = serde_json::to_value(commands)?;
    let status = written.status.unwrap_or_else(|| call.definition.responses.first().map_or(200, |(status, _)| *status));
    Outgoing::json(status, &enrollment)
}

pub async fn revoke(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let target = named_any(tx, call).await?;
    if target.deleted_at.is_some() {
        call.audited(tx, "agent.revoked", ("target", &target.id), json!({})).await?;
        remove_deleted(tx, &target, "its agent was revoked").await?;
        return Ok(Answer::none());
    }
    tx.run("DELETE FROM agents WHERE target_id = ?", values![&target.id]).await?;
    tx.run("DELETE FROM enrollments WHERE target_id = ? AND used_at IS NULL", values![&target.id]).await?;
    call.audited(tx, "agent.revoked", ("target", &target.id), json!({})).await?;
    touch_target(tx, &target.id).await?;
    Ok(Answer::none())
}

/// Each base domain named in a body, with its pointer.
fn base_named(domains: &[String]) -> impl Iterator<Item = (String, &str)> {
    domains.iter().enumerate().map(|(at, domain)| (format!("/body/baseDomains/{at}"), domain.as_str()))
}
