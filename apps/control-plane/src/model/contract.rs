//! What the environment's newest prepared version declares of its inputs and needs. No Node twin.

use std::collections::BTreeSet;

use super::application::Application;
use super::rows::{DeploymentRow, EnvironmentRow};
use crate::error::Failure;
use crate::store::records::select_one;
use crate::store::Tx;
use crate::values;

#[derive(Debug, Default)]
pub struct DeclaredContract {
    /// Variables the application's contract declares secret.
    pub secrets: BTreeSet<String>,
    /// Variables its needs and ports are read from: the host's to set.
    pub reserved: BTreeSet<String>,
    /// Needs the host supplies by itself, by path.
    pub host_supplied: BTreeSet<String>,
}

/// What the newest version of the environment that was prepared declares; `None` before one was.
pub async fn newest_application(tx: &Tx<'_>, environment: &EnvironmentRow) -> Result<Option<Application>, Failure> {
    let newest = "WHERE environment_id = ? AND inputs_json IS NOT NULL ORDER BY sequence DESC LIMIT 1";
    match select_one::<DeploymentRow>(tx, newest, values![&environment.id]).await? {
        Some(row) => Application::of(&row),
        None => Ok(None),
    }
}

/// Empty before a version was prepared: what it declares is then judged when it is deployed.
pub async fn declared_contract(tx: &Tx<'_>, environment: &EnvironmentRow) -> Result<DeclaredContract, Failure> {
    let application = newest_application(tx, environment).await?.unwrap_or_default();
    Ok(contract_of(&application))
}

pub fn contract_of(application: &Application) -> DeclaredContract {
    let bound = |name: &String| (!name.is_empty()).then(|| name.clone());
    let inputs = &application.inputs;
    let mut contract = DeclaredContract {
        secrets: inputs.secrets.iter().filter_map(|entry| bound(&entry.env)).collect(),
        reserved: inputs.ports.iter().filter_map(|entry| bound(&entry.env)).collect(),
        host_supplied: BTreeSet::new(),
    };
    for need in &application.report.needs {
        contract.reserved.extend(need.fields.values().filter_map(|field| bound(&field.env)));
        if need.host_need().is_some() {
            contract.host_supplied.insert(need.path.clone());
        }
    }
    contract
}
