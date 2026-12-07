//! The programs of others a systemd machine runs, unmodified: each a release archive pinned by its SHA-256
//! (`upstream-archives.json`), which the control plane serves under `/agent/download/` beside its own
//! release. No Node twin.

use serde::Deserialize;

const PINNED: &str = include_str!("../upstream-archives.json");

#[derive(Debug, Clone, Deserialize)]
pub struct UpstreamArchive {
    /// The role its image is pinned under, in `upstream-releases.json`.
    pub role: String,
    pub tag: String,
    pub source: String,
    pub files: Vec<ArchiveFile>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ArchiveFile {
    pub arch: String,
    pub name: String,
    pub sha256: String,
}

#[derive(Deserialize)]
struct Pinned {
    archives: Vec<UpstreamArchive>,
}

pub fn upstream_archives() -> Result<Vec<UpstreamArchive>, serde_json::Error> {
    serde_json::from_str::<Pinned>(PINNED).map(|pinned| pinned.archives)
}

/// The archive of `role` for `architecture` (`amd64`, `arm64`).
pub fn archive_of(role: &str, architecture: &str) -> Result<ArchiveFile, String> {
    let archives = upstream_archives().map_err(|error| error.to_string())?;
    let pinned = archives.into_iter().find(|archive| archive.role == role);
    let pinned = pinned.ok_or_else(|| format!("{role} is pinned nowhere"))?;
    let file = pinned.files.into_iter().find(|file| file.arch == architecture);
    file.ok_or_else(|| format!("{role} is pinned for no linux/{architecture} archive"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::machine::caddy::host::{CLIENT_ROLE, PROXY_ROLE};

    #[test]
    fn every_role_is_pinned_by_a_hash_for_every_platform_an_agent_runs_on() {
        let pinned = upstream_archives().unwrap();
        let roles: Vec<_> = pinned.iter().map(|of| of.role.as_str()).collect();
        assert_eq!(roles, [PROXY_ROLE, CLIENT_ROLE]);
        for of in pinned {
            let arches: Vec<_> = of.files.iter().map(|file| file.arch.as_str()).collect();
            assert_eq!(arches, ["amd64", "arm64"], "{}", of.role);
            for file in &of.files {
                assert!(file.sha256.len() == 64 && file.sha256.bytes().all(|byte| byte.is_ascii_hexdigit()), "{}", file.name);
                assert!(file.name.contains(&format!("linux_{}", file.arch)), "{}", file.name);
            }
        }
        assert!(archive_of(PROXY_ROLE, "amd64").unwrap().name.starts_with("caddy_"));
        assert!(archive_of(CLIENT_ROLE, "riscv64").is_err());
    }
}
