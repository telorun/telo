//! Volumes: listed, chosen, moved and deleted. No Node twin.

use serde_json::json;
use telorun_deploy_protocol::shapes::{MoveVolume, SetVolume, Volume, VolumePage};
use telorun_deploy_protocol::{violations, ProblemCode};

use crate::bounds::GIB_MIB;
use crate::error::Failure;
use crate::model::contract::newest_application;
use crate::model::placements::{facts_of, storage_of};
use crate::model::publication::{publish_volume, target_of};
use crate::model::rows::{EnvironmentRow, VolumeRow};
use crate::model::volumes::{delete_volume, new_volume, offering_of, volume_views};
use crate::protocol::handlers::{Answer, Call};
use crate::protocol::refusal::Refusal;
use crate::store::records::{by_id, insert, select, select_one};
use crate::store::Tx;
use crate::values;

async fn named(tx: &Tx<'_>, call: &Call<'_>) -> Result<VolumeRow, Failure> {
    let rest = "WHERE id = ? AND environment_id = ? AND state <> 'deleting'";
    let row: Option<VolumeRow> =
        select_one(tx, rest, values![call.parameter("volume")?, &call.scope.environment()?.id]).await?;
    row.ok_or_else(|| Refusal::new(ProblemCode::NotFound).into())
}

async fn view(tx: &Tx<'_>, id: &str) -> Result<Volume, Failure> {
    let gone = || Failure::internal("a volume is gone while it is answered");
    let row: VolumeRow = by_id(tx, id).await?.ok_or_else(gone)?;
    volume_views(tx, std::slice::from_ref(&row)).await?.pop().ok_or_else(gone)
}

fn attached(need: &str) -> Refusal {
    let refusal = Refusal::new(ProblemCode::VolumeAttached).detail("A volume is attached to the need.");
    refusal.with("need", need)
}

/// By need, the detached last; a page's key is both.
async fn page(tx: &Tx<'_>, call: &Call<'_>, mut rows: Vec<VolumeRow>) -> Result<Answer, Failure> {
    let key = |row: &VolumeRow| (row.need.is_none(), row.need.clone().unwrap_or_default(), row.id.clone());
    let text = |row: &VolumeRow| {
        let (detached, need, id) = key(row);
        format!("{}{need}\u{1}{id}", u8::from(detached))
    };
    rows.sort_by_key(key);
    if let Some(after) = call.page.after_text() {
        rows.retain(|row| text(row).as_str() > after);
    }
    let next_cursor = call.page.cut(&mut rows, |row| vec![text(row).into()]);
    Answer::of(&VolumePage { items: volume_views(tx, &rows).await?, next_cursor })
}

pub async fn list(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let of = values![&call.scope.environment()?.id];
    let rows = select(tx, "WHERE environment_id = ?", of).await?;
    page(tx, call, rows).await
}

pub async fn list_of_project(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let project = &call.scope.project()?.id;
    let rows = match call.query("app") {
        Some(app) => select(tx, "WHERE project_id = ? AND app_id = ?", values![project, app]).await?,
        None => select(tx, "WHERE project_id = ?", values![project]).await?,
    };
    page(tx, call, rows).await
}

/// What the newest prepared version asks of a directory; `None` where it names none such.
async fn asked(
    tx: &Tx<'_>,
    environment: &EnvironmentRow,
    need: &str,
) -> Result<Option<Option<crate::model::application::Directory>>, Failure> {
    let Some(application) = newest_application(tx, environment).await? else { return Ok(None) };
    Ok(Some(application.directories().into_iter().find(|directory| directory.need == need)))
}

pub async fn set(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let environment = call.scope.environment()?;
    let need = call.parameter("need")?;
    if violations("NeedPath", &need.into()).is_none_or(|found| !found.is_empty()) {
        return Err(Refusal::malformed("/path/need", "is not the path of a need").into());
    }
    call.expect_version(environment.values_revision)?;
    let body: SetVolume = call.body()?;
    let target = target_of(tx, environment).await?;
    let facts = facts_of(&target)?;
    let declared = asked(tx, environment, need).await?.flatten();
    let rest = "WHERE environment_id = ? AND need = ? AND state <> 'deleting'";
    let held: Option<VolumeRow> = select_one(tx, rest, values![&environment.id, need]).await?;
    let access = match (&held, &declared) {
        (Some(volume), _) => volume.access.clone(),
        (None, Some(directory)) => directory.access.clone(),
        (None, None) => "single-writer".to_owned(),
    };
    let size = body.size_gib.map(|gib| gib.saturating_mul(GIB_MIB));
    if let (Some(gib), Some(range)) = (body.size_gib, storage_of(&target)?.size_gib) {
        if gib < range.min || gib > range.max {
            let message = format!("is not between {} and {}, which its placement takes", range.min, range.max);
            return Err(Refusal::unprocessable("/body/sizeGib", &message).into());
        }
    }
    let named = body.offering.as_deref().or(held.as_ref().and_then(|volume| volume.offering.as_deref()));
    let offering = offering_of(facts.as_ref(), &access, named)
        .map_err(|why| Refusal::unprocessable("/body/offering", &format!("cannot be taken: {why}")))?;
    let id = match held {
        Some(volume) => {
            if volume.offering.as_ref().is_some_and(|held| *held != offering.id) {
                return Err(Refusal::unprocessable("/body/offering", "never changes once chosen").into());
            }
            if let Some(size) = size {
                if size < volume.size_mib {
                    return Err(Refusal::unprocessable("/body/sizeGib", "only ever grows").into());
                }
                if size > volume.size_mib && volume.used && !offering.expandable {
                    return Err(Refusal::unprocessable("/body/sizeGib", "cannot grow there").into());
                }
                let sql = "UPDATE volumes SET size_mib = ?, offering = ?, updated_at = ? WHERE id = ?";
                tx.run(sql, values![size, &offering.id, tx.now, &volume.id]).await?;
            }
            volume.id
        }
        None => {
            let size = size.or(declared.as_ref().map(|directory| directory.size_mib)).unwrap_or(GIB_MIB);
            let row = new_volume(environment, need, &access, size, Some(offering.id.clone()), tx.now)?;
            insert(tx, &row, "").await?;
            row.id
        }
    };
    let sql = "UPDATE environments SET values_revision = values_revision + 1 WHERE id = ?";
    tx.run(sql, values![&environment.id]).await?;
    let metadata = json!({ "need": need, "sizeGib": body.size_gib, "offering": body.offering });
    call.audited(tx, "volume.set", ("volume", &id), metadata).await?;
    Answer::of(&view(tx, &id).await?)
}

pub async fn delete(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let row = named(tx, call).await?;
    // An attached volume no machine holds since a restore may be deleted: the need then starts empty.
    if let (Some(need), None) = (&row.need, row.unheld_at) {
        return Err(attached(need).into());
    }
    let mut view = view(tx, &row.id).await?;
    delete_volume(tx, &row).await?;
    view.state = telorun_deploy_protocol::shapes::VolumeState::Deleting;
    let metadata =
        json!({ "environmentId": row.environment_id, "need": row.need.as_ref().or(row.detached_from.as_ref()) });
    call.audited(tx, "volume.deleted", ("volume", &row.id), metadata).await?;
    Answer::of(&view)
}

pub async fn r#move(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let environment = call.scope.environment()?;
    let row = named(tx, call).await?;
    let MoveVolume { need } = call.body()?;
    if row.need.as_ref() == Some(&need) {
        return Answer::of(&view(tx, &row.id).await?);
    }
    let rest = "WHERE environment_id = ? AND need = ? AND state <> 'deleting'";
    let held: Option<VolumeRow> = select_one(tx, rest, values![&environment.id, &need]).await?;
    if held.is_some() {
        return Err(attached(&need).into());
    }
    match asked(tx, environment, &need).await? {
        Some(Some(directory)) if directory.access != row.access => {
            let message = format!("asks for {}, and the volume is {}", directory.access, row.access);
            return Err(Refusal::unprocessable("/body/need", &message).into());
        }
        Some(None) => {
            return Err(Refusal::unprocessable("/body/need", "is no durable directory of the app").into());
        }
        _ => {}
    }
    tx.run(
        "UPDATE volumes SET need = ?, detached_at = NULL, detached_from = NULL, deletes_at = NULL, updated_at = ? \
         WHERE id = ?",
        values![&need, tx.now, &row.id],
    )
    .await?;
    let moved = VolumeRow { need: Some(need.clone()), ..row.clone() };
    if row.generation > 0 {
        publish_volume(tx, &moved, true).await?;
    }
    let metadata = json!({ "from": row.need.or(row.detached_from), "to": need });
    call.audited(tx, "volume.moved", ("volume", &row.id), metadata).await?;
    Answer::of(&view(tx, &row.id).await?)
}
