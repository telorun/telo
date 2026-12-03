//! `Idempotency-Key`: what it was used for, recorded with the effect. No Node twin.

use aws_lc_rs::digest::{digest, SHA256};
use serde_json::Value;
use telorun_deploy_protocol::{encode_base64url, is_idempotency_key, IdempotencyKey, ProblemCode, RequestDefinition};

use super::refusal::Refusal;
use crate::bounds::IDEMPOTENCY_KEPT;
use crate::error::Failure;
use crate::store::Tx;
use crate::values;

/// The key a request carries, as its definition has it; `None` for none.
pub fn key_of<'a>(definition: &RequestDefinition, header: Option<&'a str>) -> Result<Option<&'a str>, Refusal> {
    match (definition.idempotency_key, header) {
        (IdempotencyKey::None, _) | (IdempotencyKey::Honoured, None) => Ok(None),
        (_, Some(key)) if is_idempotency_key(key) => Ok(Some(key)),
        _ => Err(Refusal::new(ProblemCode::IdempotencyKeyRequired)
            .detail("Send an Idempotency-Key of 1 to 255 printable ASCII characters.")),
    }
}

/// Equal for bodies that are equal as JSON, whatever the order of members.
pub fn body_fingerprint(body: &Value) -> String {
    let mut text = String::new();
    canonical(body, &mut text);
    encode_base64url(digest(&SHA256, text.as_bytes()).as_ref())
}

fn canonical(value: &Value, text: &mut String) {
    match value {
        Value::Object(members) => {
            let mut names: Vec<&String> = members.keys().collect();
            names.sort();
            text.push('{');
            for name in names {
                text.push_str(&Value::from(name.as_str()).to_string());
                text.push(':');
                canonical(&members[name.as_str()], text);
                text.push(',');
            }
            text.push('}');
        }
        Value::Array(items) => {
            text.push('[');
            for item in items {
                canonical(item, text);
                text.push(',');
            }
            text.push(']');
        }
        // `1.0` and `1` are one number in JSON.
        Value::Number(number) => match number.as_f64().filter(|number| number.fract() == 0.0 && number.abs() < 1e15) {
            Some(whole) => text.push_str(&format!("{whole:.0}")),
            None => text.push_str(&number.to_string()),
        },
        scalar => text.push_str(&scalar.to_string()),
    }
}

pub struct KeyUse<'a> {
    pub principal: &'a str,
    /// The method and the path.
    pub request: &'a str,
    pub key: &'a str,
    pub fingerprint: &'a str,
}

/// The status and the resource the key was used for; `None` when it was not.
pub async fn used_for(tx: &Tx<'_>, of: &KeyUse<'_>) -> Result<Option<(u16, String)>, Failure> {
    let sql = "SELECT fingerprint, status, resource_id FROM idempotency_keys \
               WHERE principal_id = ? AND request = ? AND idempotency_key = ? AND created_at > ?";
    let row = tx.get(sql, values![of.principal, of.request, of.key, tx.now - IDEMPOTENCY_KEPT]).await?;
    let Some(mut row) = row else { return Ok(None) };
    if row.take::<String>("fingerprint")? != of.fingerprint {
        let refusal = Refusal::new(ProblemCode::IdempotencyKeyReused);
        return Err(refusal.detail("The Idempotency-Key was used for another body.").into());
    }
    Ok(Some((u16::try_from(row.take::<i64>("status")?).unwrap_or(200), row.take("resource_id")?)))
}

/// Records the key in the transaction of its effect.
pub async fn record_key(tx: &Tx<'_>, of: &KeyUse<'_>, status: u16, resource: &str) -> Result<(), Failure> {
    let sql = "INSERT INTO idempotency_keys \
               (principal_id, request, idempotency_key, fingerprint, status, resource_id, created_at) \
               VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (principal_id, request, idempotency_key) DO UPDATE SET \
               fingerprint = excluded.fingerprint, status = excluded.status, resource_id = excluded.resource_id, \
               created_at = excluded.created_at";
    let values = values![of.principal, of.request, of.key, of.fingerprint, i64::from(status), resource, tx.now];
    tx.run(sql, values).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn bodies_equal_as_json_have_one_fingerprint() {
        let of = |body: Value| body_fingerprint(&body);
        assert_eq!(
            of(json!({ "a": 1, "b": [{ "c": 2, "d": 3 }] })),
            of(json!({ "b": [{ "d": 3, "c": 2.0 }], "a": 1.0 }))
        );
        assert_ne!(of(json!({ "a": "1" })), of(json!({ "a": 1 })));
        assert_ne!(of(json!(["a", "b"])), of(json!(["b", "a"])));
    }
}
