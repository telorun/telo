//! The drivers this executable holds. Privacy keeps every other module from naming one: what they share is
//! the port (`driver.rs`) and, for those that run instances on a machine, `machine`. No Node twin.

mod docker;

use std::rc::Rc;

use crate::driver::{Opened, Registration, Replaced, Surroundings};
use crate::error::Refusal;
use crate::machine::caddy::host::ProxyHost;

const REGISTRATIONS: &[Registration] = &[docker::REGISTRATION];

/// Opens the first driver this machine has what it needs for.
pub async fn open(surroundings: Surroundings) -> Result<Opened, Refusal> {
    let mut refused = Vec::new();
    for registration in REGISTRATIONS {
        let Surroundings { state, machine, config, replaced } = &surroundings;
        let given = Surroundings {
            state: state.clone(),
            machine: machine.clone(),
            config: Rc::clone(config),
            replaced: replaced.clone(),
        };
        match (registration.open)(given).await {
            Ok(opened) => return Ok(opened),
            // Another driver does not help where one says why it is refused by a code of its own.
            Err(refusal) if refusal.code.is_some() => return Err(refusal),
            Err(refusal) => refused.push(format!("{}: {}", registration.name, refusal.message)),
        }
    }
    Err(Refusal::other(refused.join("; ")))
}

/// Finishes a purge from outside the agent's container `after`, which is removed, then the state directory at
/// `directory` on the machine, then the container this runs in: what `Replacement::remove_itself` starts.
pub async fn finish_teardown(after: &str, directory: &std::path::Path, replaced: &Replaced) -> Result<(), Refusal> {
    docker::finish_teardown(after, directory, replaced).await
}

/// What runs the proxy here, for whoever tries the edge by itself.
pub async fn open_proxy_host(surroundings: Surroundings) -> Result<Rc<dyn ProxyHost>, Refusal> {
    docker::open_proxy_host(surroundings).await
}
