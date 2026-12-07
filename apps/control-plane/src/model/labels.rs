//! The one namespace of hosts: a label is given once, to an environment, a session, a share or a target's edge, or
//! reserved by an operator, and never again. No Node twin.

use serde_json::json;

use crate::bounds::MAX_HOST_LABEL;
use crate::error::Failure;
use crate::identity::audit::{audit, Audited};
use crate::identity::caller::{system, Origin};
use crate::store::Tx;
use crate::values;

/// A new label from the draws `draw` makes: the first one `labels` did not hold.
pub async fn mint(tx: &Tx<'_>, mut draw: impl FnMut() -> Result<String, Failure>) -> Result<String, Failure> {
    loop {
        let label = draw()?;
        let sql = "INSERT INTO labels (label, created_at) VALUES (?, ?) ON CONFLICT (label) DO NOTHING";
        if tx.run(sql, values![&label, tx.now]).await? == 1 {
            return Ok(label);
        }
    }
}

/// Holds each label, given to no one: how many of them were new. One entry is audited when any was.
pub async fn reserve(tx: &Tx<'_>, labels: &[String]) -> Result<u64, Failure> {
    let mut new = 0;
    for label in labels {
        let sql = "INSERT INTO labels (label, created_at) VALUES (?, ?) ON CONFLICT (label) DO NOTHING";
        new += tx.run(sql, values![label, tx.now]).await?;
    }
    if new > 0 {
        let actor = system();
        let entry = Audited { actor: &actor, action: "label.reserved", target: None, project: None, metadata: json!({ "count": new }) };
        audit(tx, entry, &Origin::default()).await?;
    }
    Ok(new)
}

/// Why `text` is no label a host may be made of: lowercase letters, digits and hyphens, not at either end, not
/// two in a row (a double hyphen separates the parts of a host), at most one DNS label long.
pub fn why_not_a_label(text: &str) -> Option<&'static str> {
    let bytes = text.as_bytes();
    if bytes.is_empty() {
        return Some("it is empty");
    }
    if bytes.len() > MAX_HOST_LABEL {
        return Some("it is longer than 63 characters");
    }
    if !bytes.iter().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'-') {
        return Some("it holds a character other than a lowercase letter, a digit or a hyphen");
    }
    if bytes[0] == b'-' || bytes[bytes.len() - 1] == b'-' {
        return Some("it begins or ends with a hyphen");
    }
    text.contains("--").then_some("it holds two hyphens in a row")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_label_is_one_dns_label_without_a_double_hyphen() {
        for label in ["q7m2x9k4p1z8", "550e8400-e29b-41d4-a716-446655440000", "a", &"a".repeat(63)] {
            assert_eq!(why_not_a_label(label), None, "{label}");
        }
        for label in ["", "Bad_Id", "Upper", "-a", "a-", "a--b", "a b", "é", &"a".repeat(64)] {
            assert!(why_not_a_label(label).is_some(), "{label}");
        }
    }
}
