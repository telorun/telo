//! Reads of observed state. A PARTIAL twin of `../../nodejs/src/validate-observed-state.ts`: the
//! recognition of one (`observedStateRead`) and those a resource makes in a field evaluated as it is
//! created (`startupObservedStateReads`), which order it after what it reads. The index of what each
//! resource reports, the role that reports from `init()` and every finding on them are owed to
//! slices 47 and 48.

use serde_json::Value;
use telo_templating::builtins::cel_expressions_of;
use telo_templating::cel::analyze::INDEX_SEGMENT;
use telo_templating::tagged_sentinel_parts;
use telorun_sdk_core::manifest_path::concrete_path_of;

use crate::cel_access_chains::access_chains;
use crate::eval_mode::CelEvalMode;
use crate::eval_paths::{cel_eval_mode_at, CelEvalSites};
use crate::scope_members::{own_tagged_values, DeclarationScopes};

/// The member a resource's observed state is read under.
pub const OBSERVED_STATE_KEY: &str = "status";

/// A CEL access into a resource's observed state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ObservedStateRead {
    /// The import alias, when the read crosses a module boundary (`resources.<Alias>.<name>.status`).
    pub alias: Option<String>,
    pub name: String,
}

/// The observed-state read a member-access chain makes: `resources.<name>.status…` or
/// `resources.<Alias>.<name>.status…`. An index selects a family member: the read is of the family.
pub fn observed_state_read(written: &[String]) -> Option<ObservedStateRead> {
    let chain: Vec<&str> = written.iter().map(String::as_str).filter(|segment| *segment != INDEX_SEGMENT).collect();
    match chain.as_slice() {
        ["resources", name, OBSERVED_STATE_KEY, ..] => Some(ObservedStateRead { alias: None, name: name.to_string() }),
        ["resources", alias, name, OBSERVED_STATE_KEY, ..] => Some(ObservedStateRead { alias: Some(alias.to_string()), name: name.to_string() }),
        _ => None,
    }
}

/// The observed-state reads the expressions a tagged value holds make.
pub fn tagged_observed_state_reads(tagged: &Value) -> Vec<ObservedStateRead> {
    let Some((engine, source)) = tagged_sentinel_parts(tagged).filter(|(_, source)| source.contains(OBSERVED_STATE_KEY)) else { return Vec::new() };
    let chains = cel_expressions_of(engine, source).into_iter().flat_map(|expression| access_chains(&expression));
    chains.filter_map(|chain| observed_state_read(&chain)).collect()
}

/// Every observed-state read an expression of `manifest` makes in a field that resolves at startup, as
/// `sites` place them, in written order: what it reads must be created first.
pub fn startup_observed_state_reads(manifest: &Value, scopes: &dyn DeclarationScopes, sites: &CelEvalSites) -> Vec<ObservedStateRead> {
    if sites.compile.is_empty() {
        return Vec::new();
    }
    let compiled = |path: &str| cel_eval_mode_at(sites, path) == Some(CelEvalMode::Compile);
    own_tagged_values(manifest, scopes, &|_| true)
        .into_iter()
        .map(|(keys, value)| (keys, tagged_observed_state_reads(value)))
        .filter(|(keys, reads)| !reads.is_empty() && compiled(&concrete_path_of(keys)))
        .flat_map(|(_, reads)| reads)
        .collect()
}
