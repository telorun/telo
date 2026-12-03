//! What the host says it is. No Node twin.

use telorun_deploy_protocol::shapes::{
    Authorization, AuthorizationType, Discovery, DiscoveryGeneration, DiscoveryProtocol, DiscoveryVersionType,
};
use telorun_deploy_protocol::GENERATION;

use super::features::advertised;

/// Below the address: the first generation, and the exchanges.
pub const GENERATION_PATH: &str = "/deploy/v1";
pub const SIGN_IN_PATH: &str = "/deploy/sign-in";
pub const ID_TOKEN_PATH: &str = "/deploy/id-token";

pub fn discovery(address: &str, version: &str) -> Discovery {
    let way = |r#type, path: Option<&str>| Authorization {
        r#type,
        url: path.map(|path| format!("{address}{path}")),
        issuer: None,
        client_id: None,
        resource: None,
        scopes: None,
    };
    Discovery {
        protocol: DiscoveryProtocol,
        address: address.to_owned(),
        generations: vec![DiscoveryGeneration {
            generation: GENERATION.into(),
            url: format!("{address}{GENERATION_PATH}"),
        }],
        name: "Telo Control Plane".to_owned(),
        version: version.to_owned(),
        features: advertised().into_iter().map(str::to_owned).collect(),
        version_types: vec![DiscoveryVersionType::Archive, DiscoveryVersionType::Oci],
        authorization: vec![
            way(AuthorizationType::Token, None),
            way(AuthorizationType::SignInCode, Some(SIGN_IN_PATH)),
            way(AuthorizationType::IdToken, Some(ID_TOKEN_PATH)),
        ],
    }
}
