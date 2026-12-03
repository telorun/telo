//! The default placement. No Node twin.

use serde_json::json;
use telorun_deploy_protocol::shapes::{DefaultPlacement, SetDefaultPlacement};
use telorun_deploy_protocol::ProblemCode;

use crate::error::Failure;
use crate::instants::instant;
use crate::model::placements::{chosen_target, limits_of, placement_of, storage_of, takes, target_by_id};
use crate::protocol::handlers::{Answer, Call};
use crate::protocol::refusal::Refusal;
use crate::store::Tx;
use crate::values;

async fn current(tx: &Tx<'_>) -> Result<Option<DefaultPlacement>, Failure> {
    let sql = "SELECT target_id, set_at, set_by_json FROM default_placement WHERE id = 1";
    let Some(mut row) = tx.get(sql, values![]).await? else { return Ok(None) };
    let target = target_by_id(tx, &row.take::<String>("target_id")?).await?;
    let target = target.ok_or_else(|| Failure::internal("the default placement's target is not there"))?;
    Ok(Some(DefaultPlacement {
        placement: placement_of(&target),
        limits: limits_of(&target)?,
        storage: storage_of(&target)?,
        usable: takes(&target, None)?,
        set_at: instant(row.take("set_at")?),
        set_by: serde_json::from_str(&row.take::<String>("set_by_json")?)?,
    }))
}

pub async fn get(tx: &Tx<'_>, _: &Call<'_>) -> Result<Answer, Failure> {
    let none = || Refusal::new(ProblemCode::NotFound).detail("There is no default placement.");
    Answer::of(&current(tx).await?.ok_or_else(none)?)
}

pub async fn set(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let SetDefaultPlacement { placement } = call.body()?;
    let target = chosen_target(tx, &placement, None).await?;
    tx.run(
        "INSERT INTO default_placement (id, target_id, set_at, set_by_json) VALUES (1, ?, ?, ?) ON CONFLICT (id) DO \
         UPDATE SET target_id = excluded.target_id, set_at = excluded.set_at, set_by_json = excluded.set_by_json",
        values![&target.id, tx.now, serde_json::to_string(&call.caller.principal)?],
    )
    .await?;
    call.audited(tx, "default_placement.set", ("target", &target.id), json!({})).await?;
    Answer::of(&current(tx).await?)
}

pub async fn clear(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let sql = "DELETE FROM default_placement WHERE id = 1 RETURNING target_id";
    if let Some(mut row) = tx.get(sql, values![]).await? {
        let target: String = row.take("target_id")?;
        call.audited(tx, "default_placement.cleared", ("target", &target), json!({})).await?;
    }
    Ok(Answer::none())
}
