//! Pages of a collection, by the key the last one ended at. No Node twin.

use aws_lc_rs::digest::{digest, SHA256};
use serde_json::{json, Value};
use telorun_deploy_protocol::{decode_base64url, encode_base64url};

use super::refusal::Refusal;

const DEFAULT_LIMIT: i64 = 50;
const OF_BYTES: usize = 9;

/// The page a query asks for: a cursor is of its own list and filters alone.
pub struct Page {
    pub limit: i64,
    of: String,
    after: Option<Vec<Value>>,
}

impl Page {
    pub fn read(list: &str, query: &[(String, String)]) -> Result<Self, Refusal> {
        let mut filters: Vec<_> = query.iter().filter(|(name, _)| name != "cursor" && name != "limit").collect();
        filters.sort();
        let text = json!([list, filters]).to_string();
        let of = encode_base64url(&digest(&SHA256, text.as_bytes()).as_ref()[..OF_BYTES]);
        let given = |name: &str| query.iter().find(|(known, _)| known == name).map(|(_, value)| value.as_str());
        let after = match given("cursor") {
            None => None,
            Some(cursor) => Some(
                decoded(cursor, &of)
                    .ok_or_else(|| Refusal::malformed("/query/cursor", "is not a cursor of this list"))?,
            ),
        };
        Ok(Self { limit: given("limit").and_then(|text| text.parse().ok()).unwrap_or(DEFAULT_LIMIT), of, after })
    }

    /// One more than the page holds, so that there being another is known.
    pub fn asked(&self) -> i64 {
        self.limit + 1
    }

    pub fn after_text(&self) -> Option<&str> {
        self.after.as_ref()?.first()?.as_str()
    }

    pub fn after_number(&self) -> Option<i64> {
        self.after.as_ref()?.first()?.as_i64()
    }

    /// A key of an instant and an id.
    pub fn after_pair(&self) -> Option<(i64, &str)> {
        let after = self.after.as_ref()?;
        Some((after.first()?.as_i64()?, after.get(1)?.as_str()?))
    }

    /// A key of two texts.
    pub fn after_texts(&self) -> Option<(&str, &str)> {
        let after = self.after.as_ref()?;
        Some((after.first()?.as_str()?, after.get(1)?.as_str()?))
    }

    /// Cuts rows to the page, and answers the cursor of the next one, if there is one.
    pub fn cut<R>(&self, rows: &mut Vec<R>, key: impl Fn(&R) -> Vec<Value>) -> Option<String> {
        let limit = usize::try_from(self.limit).unwrap_or(1);
        if rows.len() <= limit {
            return None;
        }
        rows.truncate(limit);
        let mut cursor = vec![Value::from(self.of.as_str())];
        cursor.extend(rows.last().map(key)?);
        Some(encode_base64url(Value::from(cursor).to_string().as_bytes()))
    }
}

fn decoded(cursor: &str, of: &str) -> Option<Vec<Value>> {
    let Value::Array(mut parts) = serde_json::from_slice(&decode_base64url(cursor)?).ok()? else { return None };
    let known = parts.len() >= 2 && parts[0] == of && parts[1..].iter().all(|part| part.is_string() || part.is_i64());
    known.then(|| parts.split_off(1))
}
