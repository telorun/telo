//! Variables and need values. No Node twin.

use std::collections::BTreeSet;

use serde_json::json;
use telorun_deploy_protocol::shapes::{
    NeedValues, NeedValuesPage, SetNeedValues, ValuesRevision, Variable, VariablePage, WriteVariables,
};
use telorun_deploy_protocol::{violations, ProblemCode};

use crate::bounds::{SAVED_VALUES_BYTES, VALUE_BYTES};
use crate::error::Failure;
use crate::instants::instant;
use crate::model::contract::declared_contract;
use crate::model::environments::environment_by_id;
use crate::model::rows::EnvironmentRow;
use crate::model::values::{
    configuration_changes, need_field, need_fingerprint, note_value_written, variable_field, variable_fingerprint,
    NeedRow, ValueKind, VariableRow,
};
use crate::protocol::handlers::{Answer, Call};
use crate::protocol::refusal::Refusal;
use crate::store::records::{insert, select, select_one};
use crate::store::Tx;
use crate::values;

fn pointer(names: &[&str]) -> String {
    names.iter().map(|name| format!("/{}", name.replace('~', "~0").replace('/', "~1"))).collect()
}

/// The size of a value, held to what one may be.
fn checked(value: &str, pointer: &str) -> Result<i64, Refusal> {
    if value.contains('\0') {
        return Err(Refusal::unprocessable(pointer, "holds a NUL, which no environment variable can"));
    }
    if value.len() > VALUE_BYTES {
        return Err(Refusal::unprocessable(pointer, &format!("is larger than {VALUE_BYTES} bytes")));
    }
    Ok(value.len() as i64)
}

async fn check_total(tx: &Tx<'_>, environment: &str) -> Result<(), Failure> {
    let sql = "SELECT CAST(coalesce((SELECT sum(bytes) FROM variables WHERE environment_id = ?), 0) \
               + coalesce((SELECT sum(bytes) FROM need_values WHERE environment_id = ?), 0) AS bigint) AS total";
    let total: i64 = match tx.get(sql, values![environment, environment]).await? {
        Some(mut row) => row.take("total")?,
        None => 0,
    };
    if total > SAVED_VALUES_BYTES {
        let message = format!("makes the values the environment saves larger than {SAVED_VALUES_BYTES} bytes");
        return Err(Refusal::unprocessable("/body", &message).into());
    }
    Ok(())
}

/// One more revision of the environment's values.
async fn bump_revision(tx: &Tx<'_>, environment: &EnvironmentRow) -> Result<i64, Failure> {
    let sql = "UPDATE environments SET values_revision = values_revision + 1 WHERE id = ?";
    tx.run(sql, values![&environment.id]).await?;
    Ok(environment.values_revision + 1)
}

fn refuse_names(code: ProblemCode, message: &str, names: Vec<&String>) -> Result<(), Refusal> {
    if names.is_empty() {
        return Ok(());
    }
    let refusal = Refusal::new(code).detail(format!("A name {message}."));
    Err(names
        .into_iter()
        .fold(refusal, |refusal, name| refusal.error(&pointer(&["body", "set", name]), code.as_str(), message)))
}

fn check_names(body: &WriteVariables, reserved: &BTreeSet<String>) -> Result<(), Refusal> {
    let set = || body.set.iter().flatten().map(|(name, _)| name);
    let invalid = |name: &String| {
        !name.starts_with(|letter: char| letter.is_ascii_alphabetic() || letter == '_')
            || !name.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
    };
    let invalid = set().filter(|name| invalid(name)).collect();
    refuse_names(ProblemCode::VariableNameInvalid, "is no environment variable's", invalid)?;
    let taken = set().filter(|name| name.starts_with("TELO_") || reserved.contains(*name)).collect();
    refuse_names(ProblemCode::VariableReserved, "is the host's to set", taken)?;
    let both = body.unset.iter().flatten().position(|name| set().any(|other| other == name));
    match both {
        Some(at) => Err(Refusal::unprocessable(&format!("/body/unset/{at}"), "is also set")),
        None => Ok(()),
    }
}

pub async fn list_variables(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let environment = call.scope.environment()?;
    let mut rest = "WHERE environment_id = ?".to_owned();
    let mut values = values![&environment.id];
    for (given, condition) in [(call.query("name"), " AND name = ?"), (call.page.after_text(), " AND name > ?")] {
        if let Some(given) = given {
            rest.push_str(condition);
            values.push(given.into());
        }
    }
    rest.push_str(" ORDER BY name LIMIT ?");
    values.push(call.page.asked().into());
    let mut rows: Vec<VariableRow> = select(tx, &rest, values).await?;
    let next_cursor = call.page.cut(&mut rows, |row| vec![row.name.as_str().into()]);
    let key = call.host.keys.open(tx, &environment.data_key_id).await?;
    let mut items = Vec::with_capacity(rows.len());
    for row in rows {
        let value = match row.secret {
            true => None,
            false => Some(key.unseal(&row.sealed_value, &variable_field(&environment.id, &row.name))?),
        };
        items.push(Variable {
            name: row.name,
            secret: row.secret,
            value,
            updated_at: instant(row.updated_at),
            updated_by: serde_json::from_str(&row.updated_by_json)?,
        });
    }
    let revision = environment.values_revision;
    Ok(Answer::of(&VariablePage { items, next_cursor, revision })?.version(revision))
}

pub async fn write_variables(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let environment = call.scope.environment()?;
    call.expect_version(environment.values_revision)?;
    let body: WriteVariables = call.body()?;
    let contract = declared_contract(tx, environment).await?;
    check_names(&body, &contract.reserved)?;
    let key = call.host.keys.open(tx, &environment.data_key_id).await?;
    let mut written = 0;
    for name in body.unset.iter().flatten() {
        let named = values![&environment.id, name];
        written += tx.run("DELETE FROM variables WHERE environment_id = ? AND name = ?", named).await?;
        note_value_written(tx, &environment.id, ValueKind::Variable, name).await?;
    }
    for (name, choice) in body.set.iter().flatten() {
        note_value_written(tx, &environment.id, ValueKind::Variable, name).await?;
        let bytes = checked(&choice.value, &pointer(&["body", "set", name, "value"]))?;
        let named = values![&environment.id, name];
        let before: Option<VariableRow> = select_one(tx, "WHERE environment_id = ? AND name = ?", named).await?;
        let kept = before.map_or_else(|| contract.secrets.contains(name), |row| row.secret);
        let secret = choice.secret.unwrap_or(kept);
        let row = VariableRow {
            environment_id: environment.id.clone(),
            name: name.clone(),
            secret,
            sealed_value: key.seal(&choice.value, &variable_field(&environment.id, name))?,
            fingerprint: variable_fingerprint(&key, name, secret, &choice.value),
            bytes: bytes + name.len() as i64,
            updated_at: tx.now,
            updated_by_json: serde_json::to_string(&call.caller.principal)?,
        };
        written += insert(
            tx,
            &row,
            "ON CONFLICT (environment_id, name) DO UPDATE SET secret = excluded.secret, \
             sealed_value = excluded.sealed_value, fingerprint = excluded.fingerprint, bytes = excluded.bytes, \
             updated_at = excluded.updated_at, updated_by_json = excluded.updated_by_json",
        )
        .await?;
    }
    check_total(tx, &environment.id).await?;
    for name in body.erase_recorded.iter().flatten() {
        let sql = "UPDATE deployment_variables SET sealed_value = NULL, fingerprint = NULL WHERE name = ? AND \
                   sealed_value IS NOT NULL AND deployment_id IN (SELECT id FROM deployments WHERE environment_id = ?)";
        written += tx.run(sql, values![name, &environment.id]).await?;
    }
    let mut revision = environment.values_revision;
    if written > 0 {
        revision = bump_revision(tx, environment).await?;
        let set: Vec<&String> = body.set.iter().flatten().map(|(name, _)| name).collect();
        let metadata = json!({
            "revision": revision,
            "set": set,
            "unset": body.unset.unwrap_or_default(),
            "eraseRecorded": body.erase_recorded.unwrap_or_default(),
        });
        call.audited(tx, "variables.written", ("environment", &environment.id), metadata).await?;
    }
    let row = environment_by_id(tx, &environment.id).await?;
    let configuration_changed = configuration_changes(tx, &[row]).await?.remove(&environment.id);
    Ok(Answer::of(&ValuesRevision { revision, configuration_changed })?.version(revision))
}

fn need_view(row: &NeedRow) -> Result<NeedValues, Failure> {
    Ok(NeedValues {
        need: row.need.clone(),
        fields: serde_json::from_str(&row.fields_json)?,
        updated_at: instant(row.updated_at),
        updated_by: serde_json::from_str(&row.updated_by_json)?,
    })
}

async fn need_row(tx: &Tx<'_>, environment: &str, need: &str) -> Result<Option<NeedRow>, Failure> {
    select_one(tx, "WHERE environment_id = ? AND need = ?", values![environment, need]).await
}

pub async fn list_needs(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let mut rest = "WHERE environment_id = ?".to_owned();
    let mut values = values![&call.scope.environment()?.id];
    if let Some(after) = call.page.after_text() {
        rest.push_str(" AND need > ?");
        values.push(after.into());
    }
    rest.push_str(" ORDER BY need LIMIT ?");
    values.push(call.page.asked().into());
    let mut rows: Vec<NeedRow> = select(tx, &rest, values).await?;
    let next_cursor = call.page.cut(&mut rows, |row| vec![row.need.as_str().into()]);
    let items = rows.iter().map(need_view).collect::<Result<_, _>>()?;
    Answer::of(&NeedValuesPage { items, next_cursor })
}

pub async fn get_need(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let row = need_row(tx, &call.scope.environment()?.id, call.parameter("need")?).await?;
    let row = row.ok_or_else(|| Refusal::new(ProblemCode::NotFound))?;
    Answer::of(&need_view(&row)?)
}

pub async fn set_need(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let environment = call.scope.environment()?;
    let need = call.parameter("need")?;
    if violations("NeedPath", &need.into()).is_none_or(|found| !found.is_empty()) {
        return Err(Refusal::malformed("/path/need", "is not the path of a need").into());
    }
    call.expect_version(environment.values_revision)?;
    let SetNeedValues { values } = call.body()?;
    if declared_contract(tx, environment).await?.host_supplied.contains(need) {
        return Err(Refusal::unprocessable("/path/need", "is a need the host supplies itself").into());
    }
    let mut bytes = need.len() as i64;
    for (field, value) in &values {
        bytes += field.len() as i64 + checked(value, &pointer(&["body", "values", field]))?;
    }
    let key = call.host.keys.open(tx, &environment.data_key_id).await?;
    let fields: Vec<&String> = values.keys().collect();
    let row = NeedRow {
        environment_id: environment.id.clone(),
        need: need.to_owned(),
        fields_json: serde_json::to_string(&fields)?,
        sealed_values: key.seal(&serde_json::to_string(&values)?, &need_field(&environment.id, need))?,
        fingerprint: need_fingerprint(&key, need, &values),
        bytes,
        updated_at: tx.now,
        updated_by_json: serde_json::to_string(&call.caller.principal)?,
    };
    insert(
        tx,
        &row,
        "ON CONFLICT (environment_id, need) DO UPDATE SET fields_json = excluded.fields_json, \
         sealed_values = excluded.sealed_values, fingerprint = excluded.fingerprint, bytes = excluded.bytes, \
         updated_at = excluded.updated_at, updated_by_json = excluded.updated_by_json",
    )
    .await?;
    check_total(tx, &environment.id).await?;
    note_value_written(tx, &environment.id, ValueKind::Need, need).await?;
    let revision = bump_revision(tx, environment).await?;
    let metadata = json!({ "need": need, "fields": fields, "revision": revision });
    call.audited(tx, "need.set", ("environment", &environment.id), metadata).await?;
    Answer::of(&need_view(&row)?)
}

pub async fn unset_need(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let environment = call.scope.environment()?;
    let need = call.parameter("need")?;
    let named = values![&environment.id, need];
    note_value_written(tx, &environment.id, ValueKind::Need, need).await?;
    if tx.run("DELETE FROM need_values WHERE environment_id = ? AND need = ?", named).await? > 0 {
        let revision = bump_revision(tx, environment).await?;
        let metadata = json!({ "need": need, "revision": revision });
        call.audited(tx, "need.unset", ("environment", &environment.id), metadata).await?;
    }
    Ok(Answer::none())
}
