//! What a `!ref` names, as the `!ref` engine's verdict says. A PARTIAL twin of
//! `../../nodejs/src/ref-sentinel-target.ts`: the reading of a parsed sentinel; its refusal and
//! the local-name reduction are read by nothing here.

use serde_json::Value;
use telo_templating::{ref_sentinel_verdict, ParsedRef, RefVerdict};

/// The alias, name and indexes a `!ref` sentinel names, or `None` for anything that is not one
/// and for one whose text the grammar refuses.
pub fn ref_sentinel_target(value: &Value) -> Option<ParsedRef> {
    match ref_sentinel_verdict(value)? {
        RefVerdict::Parsed(parsed) => Some(parsed),
        RefVerdict::Refusal { .. } => None,
    }
}
