//! The share routes of the runner protocol: get or create by name, list and delete an account's shares. A share is
//! made only while one can be served, on the target whose relays serve shares; connecting it is the relay's. No
//! Node twin.

use serde_json::{json, Value};
use telo_sessions::directory::Refusal as SessionRefusal;
use telorun_http_transport::http::Method;

use super::sessions::{living, owner};
use super::{body, refused};
use crate::bounds::SHARES_PER_OWNER;
use crate::error::Failure;
use crate::host::Host;
use crate::identity::caller::Caller;
use crate::instants::instant;
use crate::model::placements::any_target_by_id;
use crate::model::shares::{
    count_of_owner, create, delete, owned, share_of_name, share_target, shares_of, why_not_served,
};
use crate::protocol::message::{Incoming, Outgoing};
use crate::{in_read, in_write};

/// The most characters of a share's `name` and `application`.
const TEXT_CHARACTERS: usize = 512;

pub async fn route(
    host: &Host,
    incoming: Incoming,
    caller: Caller,
    method: &Method,
    segments: &[&str],
) -> Result<Outgoing, Failure> {
    match (method, segments) {
        (&Method::POST, []) => create_share(host, incoming, &caller).await,
        (&Method::GET, []) => list(host, &caller).await,
        (&Method::DELETE, [id]) => delete_share(host, &caller, id).await,
        _ => Err(refused(404, "not_found", "The runner protocol has no such route.")),
    }
}

/// `{ name, application }`, each a string of 1 to 512 characters, and nothing else.
fn read_create(body: &Value) -> Result<(String, String), Failure> {
    let Some(members) = body.as_object() else {
        return Err(SessionRefusal::validation_failed(vec![("/body".into(), "is not an object".into())]).into());
    };
    let mut errors = Vec::new();
    let mut text = |name: &str| match members.get(name) {
        None => {
            errors.push((format!("/body/{name}"), "is required".to_owned()));
            None
        }
        Some(Value::String(text)) if (1..=TEXT_CHARACTERS).contains(&text.chars().count()) => Some(text.clone()),
        Some(_) => {
            errors.push((format!("/body/{name}"), format!("is a string of 1 to {TEXT_CHARACTERS} characters")));
            None
        }
    };
    let (name, application) = (text("name"), text("application"));
    for unknown in members.keys().filter(|key| !matches!(key.as_str(), "name" | "application")) {
        errors.push((format!("/body/{}", pointer_token(unknown)), "is not a member of this request".to_owned()));
    }
    match (name, application) {
        (Some(name), Some(application)) if errors.is_empty() => Ok((name, application)),
        _ => Err(SessionRefusal::validation_failed(errors).into()),
    }
}

fn pointer_token(name: &str) -> String {
    name.replace('~', "~0").replace('/', "~1")
}

fn unsupported(why: String) -> Failure {
    refused(404, "feature_unsupported", why)
}

async fn create_share(host: &Host, incoming: Incoming, caller: &Caller) -> Result<Outgoing, Failure> {
    let (name, application) = read_create(&body(incoming).await?)?;
    let (row, created) = in_write!(&host.store, tx => {
        living(&tx, caller).await?;
        let target = share_target(&tx).await?.map_err(unsupported)?;
        if let Some(row) = share_of_name(&tx, owner(caller), &name).await? {
            let held = any_target_by_id(&tx, &row.target_id).await?.ok_or_else(|| Failure::internal("a share's target"))?;
            if let Some(why) = why_not_served(&tx, &held).await? {
                let message = format!(
                    "{}, the target this share is served by, serves shares no more: {why}. Delete it with `telo shares \
                     delete {}` and share again for new addresses.",
                    held.name, row.id
                );
                return Err(refused(409, "share_target_unavailable", message));
            }
            return Ok((row, false));
        }
        if u64::try_from(count_of_owner(&tx, owner(caller)).await?).unwrap_or(0) >= SHARES_PER_OWNER {
            let message = format!(
                "You keep {SHARES_PER_OWNER} shares, the most this control plane allows. Delete one with `telo shares \
                 delete <id>`."
            );
            return Err(refused(429, "too_many_shares", message));
        }
        Ok((create(&tx, owner(caller), &name, &application, &target).await?, true))
    })?;
    let listener = in_read!(&host.store, tx => crate::model::addresses::listener_of_target(&tx, &row.target_id).await)?;
    Outgoing::json(if created { 201 } else { 200 }, &row.document(&listener))
}

async fn list(host: &Host, caller: &Caller) -> Result<Outgoing, Failure> {
    let shares = in_read!(&host.store, tx => {
        share_target(&tx).await?.map_err(unsupported)?;
        let rows = shares_of(&tx, owner(caller)).await?;
        let listed: Vec<Value> = rows
            .iter()
            .map(|row| {
                json!({
                    "id": row.id, "name": row.name, "application": row.application,
                    "connected": row.connected(tx.now), "lastActiveAt": instant(row.last_active_at(tx.now)),
                })
            })
            .collect();
        Ok(listed)
    })?;
    Outgoing::json(200, &json!({ "shares": shares }))
}

async fn delete_share(host: &Host, caller: &Caller, id: &str) -> Result<Outgoing, Failure> {
    in_write!(&host.store, tx => {
        living(&tx, caller).await?;
        let Some(row) = owned(&tx, owner(caller), id).await? else {
            return Err(refused(404, "not_found", "There is no such share of yours. `telo shares list` lists them."));
        };
        delete(&tx, &row).await
    })?;
    Ok(Outgoing::empty(204))
}
