//! What this control plane advertises. No Node twin.

use telorun_deploy_protocol::Feature;

/// A feature is listed once every request and member of it is served.
pub const ADVERTISED: &[Feature] = &[
    Feature::Sessions,
    Feature::ProjectsCreate,
    Feature::StagesCreate,
    Feature::StagesOrder,
    Feature::StagesProtected,
    Feature::AppsCreate,
    Feature::Archives,
    Feature::TeloVersions,
    Feature::Variables,
    Feature::VariablesErase,
    Feature::Needs,
    Feature::Events,
    Feature::Logs,
    Feature::Cancel,
    Feature::Promote,
    Feature::Rollback,
    Feature::Redeploy,
    Feature::Restart,
    Feature::Suspend,
    Feature::Scale,
    Feature::Resources,
    Feature::Restore,
    Feature::Purge,
    Feature::Volumes,
    Feature::VolumesMove,
    Feature::Addresses,
    Feature::Domains,
    Feature::BaseDomains,
    Feature::Targets,
    Feature::TargetsDrain,
    Feature::Tokens,
    Feature::Trusts,
    Feature::DefaultPlacement,
    Feature::DeploymentState,
    Feature::Audit,
];

pub fn advertised() -> Vec<&'static str> {
    ADVERTISED.iter().map(|feature| feature.as_str()).collect()
}
