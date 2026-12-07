//! A network per environment, with the range the machine gave it. No Node twin.

use serde_json::{json, Value};
use telorun_http_transport::http::StatusCode;

use super::engine::{unless_gone, CallError, Called};
use super::{Docker, CONTROL_PLANE_ROLE, ENVIRONMENT_LABEL, MACHINE_LABEL, ROLE_LABEL};
use crate::machine::instances::Names;
use crate::machine::subnets::Subnet;

/// Of an environment's network.
pub const NETWORK_ROLE: &str = "network";

pub enum Whose {
    /// Not this agent's environments' or sessions': a preparation's is there until it was removed.
    Others,
    ControlPlane,
}

/// The ranges of a network.
fn ranges(network: &Value) -> Vec<Subnet> {
    let configured = network["IPAM"]["Config"].as_array().into_iter().flatten();
    configured.filter_map(|config| config["Subnet"].as_str()?.parse().ok()).collect()
}

impl Docker {
    pub fn network_name(&self, environment_id: &str) -> String {
        format!("telo-{}-{environment_id}", self.machine)
    }

    pub async fn network_of(&self, names: &Names, subnet: Subnet) -> Called<()> {
        let name = self.network_name(&names.environment_id);
        let found: Called<Value> = self.engine.get(&format!("/networks/{name}")).await;
        match found {
            Ok(network) if ranges(&network) == [subnet] => return Ok(()),
            Ok(_) => unless_gone(self.engine.delete(&format!("/networks/{name}")).await)?,
            Err(error) if error.is(StatusCode::NOT_FOUND) => {}
            Err(error) => return Err(error),
        }
        self.make_network(&name, subnet, false, (ENVIRONMENT_LABEL, &names.environment_id), NETWORK_ROLE).await
    }

    /// One whose `internal` is set leads nowhere, the machine included. `of` is the label naming whose it is.
    pub async fn make_network(&self, name: &str, subnet: Subnet, internal: bool, of: (&str, &str), role: &str) -> Called<()> {
        let mut options = json!({});
        let mut range = json!({ "Subnet": subnet.to_string(), "Gateway": subnet.gateway().to_string() });
        if internal {
            // The machine has no address on it either, so nothing that listens there is reached by it.
            options["com.docker.network.bridge.inhibit_ipv4"] = "true".into();
        } else {
            // Nobody who is connected to it is given where the environment is asked.
            range["AuxiliaryAddresses"] = json!({ "service": subnet.service().to_string() });
        }
        let (of_label, of) = of;
        let body = json!({
            "Name": name,
            "Driver": "bridge",
            "Internal": internal,
            "EnableIPv6": false,
            "IPAM": { "Config": [range] },
            "Options": options,
            "Labels": { MACHINE_LABEL: self.machine, ROLE_LABEL: role, of_label: of },
        });
        match self.engine.post("/networks/create", Some(&body)).await {
            Ok(_) => Ok(()),
            Err(error) if error.is(StatusCode::CONFLICT) => Ok(()),
            // Somebody took the range meanwhile: another is found the next time.
            Err(CallError::Answered(_, why)) if why.contains("overlaps") => Err(CallError::Unavailable(why)),
            Err(error) => Err(error),
        }
    }

    pub async fn subnets(&self, whose: Whose) -> Called<Vec<Subnet>> {
        let networks: Vec<Value> = self.engine.get("/networks").await?;
        let wanted = |network: &&Value| {
            let labels = &network["Labels"];
            match whose {
                Whose::Others => {
                    let role = labels[ROLE_LABEL].as_str();
                    labels[MACHINE_LABEL].as_str() != Some(&self.machine)
                        || !matches!(role, Some(NETWORK_ROLE | super::sessions::SESSION_NETWORK_ROLE))
                }
                Whose::ControlPlane => labels[ROLE_LABEL].as_str() == Some(CONTROL_PLANE_ROLE),
            }
        };
        Ok(networks.iter().filter(wanted).flat_map(ranges).collect())
    }
}
