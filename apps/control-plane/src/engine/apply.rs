//! A prepared version is put in place: held to what it declares, given its volumes and addresses, and sent
//! to its target. One transaction. No Node twin.

use std::collections::{BTreeMap, BTreeSet};

use telo_agent_protocol::{
    check_deployment, ApplicationPort, ClosurePlatform, ClosureReference, DeployedApplication,
    Deployment as DeployedVersion, EnvironmentVariable, HostValues, PortProtocol, PortSource, Resources, Runtime,
    Timeouts, Trigger, ValueSource, VariableSource, VolumeMount,
};
use telorun_deploy_protocol::shapes::{
    DeploymentError, DeploymentSpecPort, DeploymentSpecPortProtocol, DeploymentStatus, TargetCapabilityStatus,
};
use telorun_deploy_protocol::OutcomeCode;

use super::contract_check::{check_values, RecordedValues};
use super::seconds_since;
use super::steps::prepared_version;
use crate::bounds::{AGENT_CONNECTED, FIRST_PORT, LOWEST_OWN_PORT, TARGET_WAIT_SECONDS};
use crate::error::Failure;
use crate::host::Host;
use crate::model::addresses::{route_of, wanted_addresses, GivenAddress};
use crate::model::application::{Application, Inputs};
use crate::model::deployments::{outcome, parsed, set_status};
use crate::model::environments::environment_by_id;
use crate::model::placements::{facts_of, target_by_id};
use crate::model::publication::{access_of, publish_environment, sent_json, RecordedMount, SEED_VARIABLE};
use crate::model::rows::{ClosureRow, DeploymentRow, EnvironmentRow, TargetRow};
use crate::model::targets::AGENT_GENERATIONS;
use crate::model::values::{recorded_variable_field, RecordedNeedRow, RecordedVariableRow};
use crate::model::volumes::attach_volumes;
use crate::sealing::data_keys::DataKeys;
use crate::store::records::select;
use crate::store::Tx;
use crate::values;

pub enum Applied {
    Done,
    /// For an agent that may come back.
    Waiting,
    Refused(DeploymentError),
}

/// Why a target takes no deployment now; `Ok(false)` while its agent may still come back.
async fn target_takes(tx: &Tx<'_>, since: i64, target: &TargetRow) -> Result<Result<bool, DeploymentError>, Failure> {
    let sql = "SELECT generation, coalesce(last_seen_at, enrolled_at) AS seen_at FROM agents WHERE target_id = ?";
    let agent = tx.get(sql, values![&target.id]).await?;
    let (connected, why) = match agent {
        None => (false, "the target has no agent"),
        Some(mut agent) => {
            if !AGENT_GENERATIONS.contains(&agent.take::<i64>("generation")?) {
                let detail = "the target's agent is of a generation this control plane does not serve";
                return Ok(Err(outcome(OutcomeCode::AgentUnsupported, detail)));
            }
            (tx.now - agent.take::<i64>("seen_at")? < AGENT_CONNECTED, "the target's agent is not connected")
        }
    };
    Ok(match connected {
        true => Ok(true),
        false if seconds_since(tx.now, since) <= TARGET_WAIT_SECONDS => Ok(false),
        false => Err(outcome(OutcomeCode::TargetUnreachable, why)),
    })
}

pub async fn apply(tx: &Tx<'_>, host: &Host, row: &DeploymentRow, closure: &ClosureRow) -> Result<Applied, Failure> {
    let environment = environment_by_id(tx, &row.environment_id).await?;
    let Some(target) = target_by_id(tx, &row.target_id).await? else {
        return Ok(Applied::Refused(outcome(OutcomeCode::TargetUnreachable, "the target is gone")));
    };
    match target_takes(tx, row.status_at.max(host.started_at), &target).await? {
        Ok(true) => {}
        Ok(false) => return Ok(Applied::Waiting),
        Err(error) => return Ok(Applied::Refused(error)),
    }
    // Known from here on, whatever becomes of the deployment: what it declares can be answered to.
    tx.run(
        "UPDATE deployments SET application_json = ?, inputs_json = ?, needs_json = ?, closure_digest = ? WHERE id = ?",
        values![&closure.application_json, &closure.inputs_json, &closure.needs_json, &closure.digest, &row.id],
    )
    .await?;
    let inputs = serde_json::from_str(&closure.inputs_json)?;
    let report = serde_json::from_str(&closure.needs_json)?;
    let application = Application::read(inputs, report).map_err(Failure::internal)?;
    if let Some(error) = check_values(&application, &recorded(tx, &host.keys, &environment, row).await?) {
        return Ok(Applied::Refused(error));
    }
    if let Some(error) = capacity(&environment, row, &target)? {
        return Ok(Applied::Refused(error));
    }
    if application.is_desktop() {
        let desktop = crate::model::sessions::desktop_capability(facts_of(&target)?.as_ref());
        if desktop.status != TargetCapabilityStatus::Available {
            let detail = format!("{}: {}", target.name, desktop.message);
            return Ok(Applied::Refused(outcome(OutcomeCode::DesktopHostUnavailable, detail)));
        }
    }
    let needs = application.public_needs();
    let mut addresses = Vec::with_capacity(needs.len());
    for wanted in wanted_addresses(tx, &environment, &target, &needs, true).await? {
        let refused = |need: &str, why: &str| outcome(OutcomeCode::RoutingUnavailable, format!("{need}: {why}"));
        let address = match wanted {
            Ok(address) => address,
            Err(none) => return Ok(Applied::Refused(refused(&none.need, &none.detail))),
        };
        if let Err(why) = route_of(&target, &address)? {
            return Ok(Applied::Refused(refused(&address.need, &why)));
        }
        addresses.push(address);
    }
    let mounts = match attach_volumes(tx, &environment, &target, &application.directories()).await? {
        Ok(mounts) => mounts,
        Err(error) => return Ok(Applied::Refused(error)),
    };
    host.faults.reached("engine.applying")?;
    let ports = ports_of(&application.inputs);
    let deployed = deployed(tx, row, closure, &application, &addresses, &mounts, &ports).await?;
    let declared = DeploymentRow {
        application_json: Some(closure.application_json.clone()),
        inputs_json: Some(closure.inputs_json.clone()),
        needs_json: Some(closure.needs_json.clone()),
        ..row.clone()
    };
    // Held to what its agent reads before anything is published: the version before serves meanwhile.
    if let Err(refused) = check_deployment(&sent_json(tx, &host.keys, &environment, &declared, &deployed).await?) {
        let code = if refused.bound { OutcomeCode::CapacityExceeded } else { OutcomeCode::ApplyFailed };
        let pointer = if refused.pointer.is_empty() { "/" } else { &refused.pointer };
        let detail =
            format!("the deployment as its target is sent it, its values sealed: {pointer} {}", refused.message);
        return Ok(Applied::Refused(outcome(code, detail)));
    }
    let spec_ports: Vec<DeploymentSpecPort> = ports.iter().map(|(port, env)| spec_port(port, env)).collect();
    tx.run(
        "UPDATE deployments SET ports_json = ?, mounts_json = ?, addresses_json = ?, deployed_json = ?, replicas = ? \
         WHERE id = ?",
        values![
            serde_json::to_string(&spec_ports)?,
            serde_json::to_string(&mounts)?,
            serde_json::to_string(&addresses)?,
            serde_json::to_string(&deployed)?,
            environment.replicas,
            &row.id,
        ],
    )
    .await?;
    set_status(tx, row, DeploymentStatus::Applying, "The version is being put in place.").await?;
    publish_environment(tx, &host.keys, &environment.id).await?;
    Ok(Applied::Done)
}

async fn recorded(
    tx: &Tx<'_>,
    keys: &DataKeys,
    environment: &EnvironmentRow,
    row: &DeploymentRow,
) -> Result<RecordedValues, Failure> {
    let key = keys.open(tx, &environment.data_key_id).await?;
    let mut variables = BTreeMap::new();
    for variable in select::<RecordedVariableRow>(tx, "WHERE deployment_id = ?", values![&row.id]).await? {
        let field = recorded_variable_field(&row.id, &variable.name);
        let value = variable.sealed_value.as_ref().map(|sealed| key.unseal(sealed, &field)).transpose()?;
        variables.insert(variable.name, value);
    }
    let mut needs = BTreeMap::new();
    for need in select::<RecordedNeedRow>(tx, "WHERE deployment_id = ?", values![&row.id]).await? {
        needs.insert(need.need, serde_json::from_str(&need.fields_json)?);
    }
    Ok(RecordedValues { variables, needs })
}

fn capacity(
    environment: &EnvironmentRow,
    row: &DeploymentRow,
    target: &TargetRow,
) -> Result<Option<DeploymentError>, Failure> {
    let Some(facts) = facts_of(target)? else { return Ok(None) };
    let (wanted, most) = (row.memory_mib.saturating_mul(environment.replicas), facts.capacity.memory_mib);
    let detail =
        format!("{} instances of {} MiB, where {most} MiB are there in all", environment.replicas, row.memory_mib);
    Ok((wanted > most).then(|| outcome(OutcomeCode::CapacityExceeded, detail)))
}

/// The number each declared port is given inside an instance: its default where that can be had.
fn ports_of(inputs: &Inputs) -> Vec<(ApplicationPort, String)> {
    let stated = |default: &Option<serde_json::Value>| {
        let number = default.as_ref()?.as_u64()?;
        u16::try_from(number).ok().filter(|number| *number >= LOWEST_OWN_PORT)
    };
    let mut taken = BTreeSet::new();
    let mut numbers: Vec<Option<u16>> =
        inputs.ports.iter().map(|port| stated(&port.default).filter(|number| taken.insert(*number))).collect();
    let mut next = FIRST_PORT;
    for number in &mut numbers {
        while number.is_none() {
            if taken.insert(next) {
                *number = Some(next);
            }
            next += 1;
        }
    }
    let given = inputs.ports.iter().zip(numbers).filter_map(|(port, number)| {
        let protocol = if port.is_tcp() { PortProtocol::Tcp } else { PortProtocol::Udp };
        Some((ApplicationPort { name: port.name.clone(), port: number?, protocol }, port.env.clone()))
    });
    given.collect()
}

pub(crate) fn spec_port(port: &ApplicationPort, env: &str) -> DeploymentSpecPort {
    DeploymentSpecPort {
        name: port.name.clone(),
        env: env.to_owned(),
        port: port.port.into(),
        protocol: match port.protocol {
            PortProtocol::Udp => DeploymentSpecPortProtocol::Udp,
            PortProtocol::Tcp => DeploymentSpecPortProtocol::Tcp,
        },
    }
}

fn count(number: i64) -> u64 {
    u64::try_from(number).unwrap_or(0)
}

/// What the target's agent is sent, but for the values, which are sealed as it is sent.
async fn deployed(
    tx: &Tx<'_>,
    row: &DeploymentRow,
    closure: &ClosureRow,
    application: &Application,
    addresses: &[GivenAddress],
    mounts: &[RecordedMount],
    ports: &[(ApplicationPort, String)],
) -> Result<DeployedVersion, Failure> {
    let runtime: Runtime = row
        .runtime_json
        .as_deref()
        .map(serde_json::from_str)
        .transpose()?
        .ok_or_else(|| Failure::internal("a resolved deployment has no runtime"))?;
    let platform: ClosurePlatform = serde_json::from_str(&closure.platform_json)?;
    let mut environment: BTreeMap<String, EnvironmentVariable> = BTreeMap::new();
    let mut add = |name: &str, source, need: Option<&str>| {
        if !name.is_empty() {
            let need = need.map(str::to_owned);
            environment.insert(name.to_owned(), EnvironmentVariable { name: name.to_owned(), source, need });
        }
    };
    for variable in select::<RecordedVariableRow>(tx, "WHERE deployment_id = ?", values![&row.id]).await? {
        if variable.sealed_value.is_some() {
            add(&variable.name, VariableSource::Sealed, None);
        }
    }
    for need in select::<RecordedNeedRow>(tx, "WHERE deployment_id = ?", values![&row.id]).await? {
        let declared = application.report.needs.iter().find(|declared| declared.path == need.need);
        let fields: Vec<String> = serde_json::from_str(&need.fields_json)?;
        for field in
            declared.into_iter().flat_map(|declared| fields.iter().filter_map(|field| declared.fields.get(field)))
        {
            add(&field.env, VariableSource::Sealed, Some(&need.need));
        }
    }
    for (port, env) in ports {
        add(env, VariableSource::Port(PortSource { port: port.name.clone() }), None);
    }
    for address in addresses {
        let value = VariableSource::Value(ValueSource { value: address.value.clone() });
        add(&address.env, value, Some(&address.need));
    }
    add(SEED_VARIABLE, VariableSource::Sealed, None);
    let described: serde_json::Value = serde_json::from_str(&closure.application_json)?;
    let text = |member: &str| described[member].as_str().map(str::to_owned);
    Ok(DeployedVersion {
        id: row.id.clone(),
        trigger: Trigger::of(&row.trigger_name),
        application: DeployedApplication { name: text("name").unwrap_or_default(), version: text("version") },
        closure: ClosureReference {
            key: closure.closure_key.clone(),
            digest: closure.digest.clone(),
            bytes: count(closure.bytes),
            // Told as it is sent.
            missing: false,
        },
        version: prepared_version(&serde_json::from_str(&row.version_json)?)
            .ok_or_else(|| Failure::internal("a resolved deployment's version names no digest"))?,
        provenance: parsed(row.provenance_json.as_deref())?,
        origin: parsed(row.origin_json.as_deref())?,
        platform,
        runtime,
        entry: closure.entry.clone(),
        ports: ports.iter().map(|(port, _)| port.clone()).collect(),
        main_port: application.main_port(),
        environment: environment.into_values().collect(),
        inputs: None,
        host_values: HostValues { public_url_template: None, public_url_secondary_template: None },
        mounts: mounts
            .iter()
            .map(|mount| VolumeMount {
                volume_id: mount.volume_id.clone(),
                at: mount.at.clone(),
                access: access_of(&mount.access),
            })
            .collect(),
        resources: Resources { cpu_millicores: count(row.cpu_millicores), memory_mib: count(row.memory_mib) },
        timeouts: Timeouts {
            start_seconds: count(row.start_seconds),
            drain_seconds: count(row.drain_seconds),
            stop_seconds: count(row.stop_seconds).max(1),
        },
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_port_is_given_its_default_where_it_can_be_had() {
        let port = |name: &str, default: serde_json::Value| {
            json!({ "name": name, "env": name, "default": default, "protocol": "http", "transport": "tcp", "exposure": "network" })
        };
        let inputs = json!({ "ports": [port("a", json!(3000)), port("b", json!(80)), port("c", json!(3000)), port("d", json!(8080)), { "name": "e", "env": "e", "protocol": "dns", "transport": "udp", "exposure": "network" }] });
        let inputs: Inputs = serde_json::from_value(inputs).unwrap();
        let given: Vec<_> = ports_of(&inputs).into_iter().map(|(port, _)| (port.name, port.port)).collect();
        let of = |name: &str, port| (name.to_owned(), port);
        assert_eq!(given, [of("a", 3000), of("b", 8081), of("c", 8082), of("d", 8080), of("e", 8083)]);
        let udp = ports_of(&inputs).into_iter().find(|(port, _)| port.name == "e").unwrap().0;
        assert_eq!(udp.protocol, PortProtocol::Udp, "a udp transport is never counted as tcp, whatever it speaks");
    }
}
