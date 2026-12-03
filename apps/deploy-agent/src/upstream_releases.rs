//! The programs of others this release runs, unmodified: each an image pinned by its digest
//! (`upstream-releases.json`, which a release signs under the same roles). No Node twin.

use serde::Deserialize;
use telo_deploy_agent_protocol::ImageArtifact;

const PINNED: &str = include_str!("../upstream-releases.json");

#[derive(Debug, Clone, Deserialize)]
pub struct UpstreamRelease {
    pub role: String,
    pub repository: String,
    pub tag: String,
    /// Of its index.
    pub digest: String,
    pub platforms: Vec<UpstreamPlatform>,
    /// SPDX.
    pub license: String,
    pub source: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpstreamPlatform {
    pub os: String,
    pub arch: String,
    pub digest: String,
}

#[derive(Deserialize)]
struct Pinned {
    images: Vec<UpstreamRelease>,
}

pub fn upstream_releases() -> Result<Vec<UpstreamRelease>, serde_json::Error> {
    serde_json::from_str::<Pinned>(PINNED).map(|pinned| pinned.images)
}

impl UpstreamRelease {
    pub fn image(&self) -> ImageArtifact {
        ImageArtifact { reference: format!("{}:{}", self.repository, self.tag), digest: self.digest.clone() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_role_is_pinned_for_every_platform_an_agent_runs_on() {
        let pinned = upstream_releases().unwrap();
        let roles: Vec<_> = pinned.iter().map(|of| of.role.as_str()).collect();
        assert_eq!(roles, ["deploy-proxy", "acme-client"]);
        for of in pinned {
            let arches: Vec<_> = of.platforms.iter().map(|platform| platform.arch.as_str()).collect();
            assert_eq!(arches, ["amd64", "arm64"], "{}", of.role);
            for digest in of.platforms.iter().map(|of| &of.digest).chain([&of.digest]) {
                assert!(digest.len() == 71 && digest.starts_with("sha256:"), "{digest}");
            }
        }
    }
}
