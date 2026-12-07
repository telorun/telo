//! Finding a deployment's version and runtime: what the network is asked, outside any transaction. No Node
//! twin.

use std::io::Read;

use aws_lc_rs::digest::{digest, SHA256};
use flate2::read::GzDecoder;
use telo_agent_protocol::{
    closure_key, ArchiveVersion as PreparedArchive, ClosureIdentity, ClosurePlatform, OciVersion as PreparedOci,
    PreparedVersion,
};
use telorun_deploy_protocol::shapes::{
    BinaryArtifact, DeploymentError, ImageArtifact, OciVersion, Runtime, RuntimeArtifact, SourceVersion,
    TargetPlatform, Version,
};
use telorun_deploy_protocol::OutcomeCode;
use telorun_release_signature::{ImageRole, ReleasePayload};

use super::steps::Claim;
use crate::bounds::{DEPLOY_CONTRACT, MODULE_MANIFEST_LAYER_BYTES, MODULE_MANIFEST_UNPACKED_BYTES, SOURCE_CONTRACT};
use crate::error::Failure;
use crate::host::Host;
use crate::in_read;
use crate::mirror::registry::{manifest, small_blob, Named};
use crate::mirror::releases::{release, ReleaseFailure};
use crate::mirror::unreleased::{self, is_unreleased, pinned_image};
use crate::mirror::MirrorFailure;
use crate::model::builds::{built, Build};
use crate::model::deployments::{outcome, parsed};
use crate::model::placements::{facts_of, target_by_id};
use crate::random::hex;

/// What a deployment runs, in whole.
pub struct Resolved {
    pub runtime: Runtime,
    pub version: Version,
    pub platform: ClosurePlatform,
    /// `None` for a source not built yet: its archive's closure is named once it is.
    pub closure_key: Option<String>,
    /// The digest of the runtime's artifact for the platform.
    pub runtime_digest: String,
}

const MODULE_MANIFEST: &str = "application/vnd.telo.module.manifest.v1+tar";
/// Where `telo.yaml` is in what was published before layers.
const MODULE_WHOLE: &str = "application/vnd.telo.module.v1+tar";

fn unobtainable(detail: impl Into<String>) -> DeploymentError {
    outcome(OutcomeCode::TeloReleaseUnavailable, detail)
}

pub async fn resolve(host: &Host, claim: &Claim) -> Result<Resolved, DeploymentError> {
    match resolved(host, claim).await {
        Ok(resolved) => resolved,
        Err(failure) => {
            tracing::error!(deployment = claim.row.id, error = %failure, "a deployment could not be resolved");
            let detail = "the control plane failed while it looked for the version and the runtime";
            Err(outcome(OutcomeCode::ApplyFailed, detail))
        }
    }
}

async fn resolved(host: &Host, claim: &Claim) -> Result<Result<Resolved, DeploymentError>, Failure> {
    let row = &claim.row;
    let target = in_read!(&host.store, tx => target_by_id(&tx, &claim.target_id).await)?;
    let platform = target.map(|target| facts_of(&target)).transpose()?.flatten().and_then(|facts| facts.platform);
    let Some(platform) = platform else {
        let detail = "the target's agent has not said what its instances run on";
        return Ok(Err(outcome(OutcomeCode::AgentUnsupported, detail)));
    };
    // Fixed where it is repeated; the release it was resolved from is the same one, and an unreleased runtime the
    // image it was pinned to.
    let fixed = parsed::<Runtime>(row.runtime_json.as_deref())?;
    let obtained = match is_unreleased(&row.telo) {
        true => {
            unreleased::release(host, &row.telo, &row.kernel, pinned_image(fixed.as_ref())).await
        }
        false => release(host, &row.telo).await,
    };
    let payload = match obtained {
        Ok(payload) => payload,
        Err(ReleaseFailure::Unavailable(why)) => return Ok(Err(unobtainable(format!("telo {}: {why}", row.telo)))),
        Err(ReleaseFailure::Failure(failure)) => return Err(failure),
    };
    let speaks = payload.contracts.as_ref().map(|contracts| contracts.deploy.as_slice()).unwrap_or_default();
    if !speaks.iter().any(|generation| i64::try_from(*generation) == Ok(DEPLOY_CONTRACT)) {
        let detail = format!("telo {} answers no deploy contract this control plane asks by", row.telo);
        return Ok(Err(unobtainable(detail)));
    }
    let Some((platform, runtime_digest)) = closure_platform(&payload, &platform) else {
        let detail = format!("telo {} has no runtime for {}/{}", row.telo, platform.os, platform.arch);
        return Ok(Err(outcome(OutcomeCode::AgentUnsupported, detail)));
    };
    let runtime = match fixed {
        Some(runtime) => runtime,
        None => runtime_of(&payload, &row.kernel),
    };
    let version: Version = serde_json::from_str(&row.version_json)?;
    let (version, prepared) = match version {
        Version::Archive(version) => {
            let prepared = PreparedVersion::Archive(PreparedArchive { digest: version.digest.clone() });
            (Version::Archive(version), Some(prepared))
        }
        Version::Source(source) => {
            // Judged before anything is built or prepared.
            if !speaks.contains(&SOURCE_CONTRACT) {
                let detail = format!(
                    "telo {} answers no deploy contract that builds a source (generation {SOURCE_CONTRACT})",
                    row.telo
                );
                return Ok(Err(outcome(OutcomeCode::TeloVersionUnsupported, detail)));
            }
            let archive = match source.archive.clone() {
                Some(archive) => Some(archive),
                None => {
                    let build =
                        Build { project: &row.project_id, source: &source.digest, telo: &row.telo, kernel: &row.kernel };
                    in_read!(&host.store, tx => built(&tx, &build).await)?
                }
            };
            let prepared = archive.clone().map(|digest| PreparedVersion::Archive(PreparedArchive { digest }));
            (Version::Source(SourceVersion { archive, ..source }), prepared)
        }
        Version::Oci(version) => match pinned(host, version).await? {
            Ok(version) => {
                let prepared = PreparedVersion::Oci(PreparedOci {
                    r#ref: format!("oci://{}", version.r#ref),
                    digest: version.digest.clone().unwrap_or_default(),
                    pin: version.integrity.clone().unwrap_or_default(),
                });
                (Version::Oci(version), Some(prepared))
            }
            Err(error) => return Ok(Err(error)),
        },
        Version::Other(_) => return Err(Failure::internal("a deployment's version is of a type nobody asked for")),
    };
    let closure_key = prepared.map(|prepared| {
        closure_key(&ClosureIdentity {
            version: &prepared,
            runtime: &runtime_digest,
            platform: &platform,
            contract: u64::try_from(DEPLOY_CONTRACT).unwrap_or(1),
        })
    });
    Ok(Ok(Resolved { runtime, version, platform, closure_key, runtime_digest }))
}

/// What a closure for a target is prepared for, and the digest of the runtime it is prepared by.
fn closure_platform(release: &ReleasePayload, target: &TargetPlatform) -> Option<(ClosurePlatform, String)> {
    let images = release.images.iter().filter(|image| image.role == ImageRole::Runtime);
    let mut platforms = images.flat_map(|image| &image.platforms);
    let found = platforms.find(|platform| platform.os == target.os && platform.arch == target.arch)?;
    let platform = ClosurePlatform {
        os: found.os.clone(),
        arch: found.arch.clone(),
        libc: found.libc.clone(),
        abi: found.abi.clone()?,
    };
    Some((platform, found.digest.clone()))
}

/// Every form the runtime is had in, as the signed release lists them.
pub(crate) fn runtime_of(release: &ReleasePayload, kernel: &str) -> Runtime {
    let images = release.images.iter().filter(|image| image.role == ImageRole::Runtime).map(|image| {
        RuntimeArtifact::Image(ImageArtifact {
            reference: format!("{}:{}", image.repository, image.tag),
            digest: image.digest.clone(),
        })
    });
    let binaries = release.files.iter().filter(|file| file.role == "cli");
    let binaries = binaries.filter_map(|file| {
        Some(RuntimeArtifact::Binary(BinaryArtifact {
            file: file.name.clone(),
            os: file.os.clone()?,
            arch: file.arch.clone()?,
            libc: file.libc.clone().flatten(),
            sha256: file.sha256.clone(),
        }))
    });
    Runtime { telo: release.version.clone(), kernel: kernel.to_owned(), artifacts: images.chain(binaries).collect() }
}

fn unreachable(failure: MirrorFailure) -> Result<DeploymentError, Failure> {
    match failure {
        MirrorFailure::Failure(failure) => Err(failure),
        failure => Ok(outcome(OutcomeCode::ImportUnreachable, failure.detail())),
    }
}

/// A published application by the digest of its manifest and the pin of its `telo.yaml`.
async fn pinned(host: &Host, version: OciVersion) -> Result<Result<OciVersion, DeploymentError>, Failure> {
    if version.digest.is_some() && version.integrity.is_some() && version.digest.as_ref() == Some(&version.version) {
        return Ok(Ok(version));
    }
    let Some((registry, repository)) = version.r#ref.split_once('/') else {
        return Ok(Err(outcome(OutcomeCode::ImportUnreachable, "the version names no registry")));
    };
    let named = Named { registry, repository };
    let reference = version.digest.as_deref().unwrap_or(&version.version);
    let manifest = match manifest(host, &named, reference).await {
        Ok(manifest) => manifest,
        Err(failure) => return Ok(Err(unreachable(failure)?)),
    };
    let layers = manifest.layers();
    let layer = [MODULE_MANIFEST, MODULE_WHOLE]
        .iter()
        .find_map(|wanted| layers.iter().find(|(media_type, _)| media_type == wanted));
    let Some((_, layer)) = layer else {
        let detail = format!("{}@{} is no Telo application", version.r#ref, version.version);
        return Ok(Err(outcome(OutcomeCode::PreparationFailed, detail)));
    };
    let bytes = match small_blob(host, &named, layer, MODULE_MANIFEST_LAYER_BYTES).await {
        Ok(bytes) => bytes,
        Err(failure) => return Ok(Err(unreachable(failure)?)),
    };
    let Some(text) = telo_yaml(&bytes) else {
        let detail = format!("{}@{} holds no telo.yaml", version.r#ref, version.version);
        return Ok(Err(outcome(OutcomeCode::PreparationFailed, detail)));
    };
    let pin = format!("sha256-{}", hex(digest(&SHA256, &text).as_ref()));
    if version.integrity.as_ref().is_some_and(|integrity| *integrity != pin) {
        let detail =
            format!("the telo.yaml of {}@{} is {pin}, and not the one asked for", version.r#ref, version.version);
        return Ok(Err(outcome(OutcomeCode::PreparationFailed, detail)));
    }
    Ok(Ok(OciVersion { digest: Some(manifest.digest), integrity: Some(pin), ..version }))
}

/// The `telo.yaml` of a module's layer: a tar, gzipped or not.
fn telo_yaml(layer: &[u8]) -> Option<Vec<u8>> {
    let mut tar = Vec::new();
    if layer.starts_with(&[0x1f, 0x8b]) {
        let most = MODULE_MANIFEST_UNPACKED_BYTES as u64;
        GzDecoder::new(layer).take(most + 1).read_to_end(&mut tar).ok()?;
        if tar.len() as u64 > most {
            return None;
        }
    } else {
        tar.extend_from_slice(layer);
    }
    let mut rest = tar.as_slice();
    loop {
        let (header, after) = rest.split_at_checked(512)?;
        let name = text(&header[..100])?;
        if name.is_empty() {
            return None;
        }
        let size = usize::from_str_radix(text(&header[124..136])?.trim(), 8).ok()?;
        let content = after.get(..size)?;
        let kind = header[156];
        if matches!(kind, b'0' | 0) && name.strip_prefix("./").unwrap_or(name) == "telo.yaml" {
            return Some(content.to_vec());
        }
        rest = after.get(size.div_ceil(512).checked_mul(512)?..)?;
    }
}

fn text(field: &[u8]) -> Option<&str> {
    let end = field.iter().position(|byte| *byte == 0).unwrap_or(field.len());
    std::str::from_utf8(&field[..end]).ok()
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use telorun_release_signature::validate_release_payload;

    use super::*;

    fn release(generation: u8, files: serde_json::Value) -> ReleasePayload {
        let payload = serde_json::json!({
            "release": generation,
            "product": "telo",
            "version": "0.150.0",
            "publishedAt": "2026-12-01T00:00:00Z",
            "images": [],
            "files": files,
            "contracts": { "deploy": [1] },
        });
        validate_release_payload(&payload).unwrap()
    }

    fn file(name: &str, os: &str, arch: &str, libc: Option<Option<&str>>) -> serde_json::Value {
        let mut file = serde_json::json!({ "name": name, "role": "cli", "os": os, "arch": arch, "bytes": 1, "sha256": "ab".repeat(32) });
        if let Some(libc) = libc {
            file["libc"] = libc.into();
        }
        file
    }

    fn binaries(release: &ReleasePayload) -> Vec<(String, String, String, Option<String>)> {
        runtime_of(release, "node")
            .artifacts
            .into_iter()
            .filter_map(|artifact| match artifact {
                RuntimeArtifact::Binary(binary) => Some((binary.file, binary.os, binary.arch, binary.libc)),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn a_generation_one_and_a_generation_two_release_resolve_to_the_same_artifacts() {
        let v1 = release(
            1,
            serde_json::json!([
                file("telo-0.150.0-linux-x64.tar.gz", "linux", "x64", None),
                file("telo-0.150.0-linux-arm64-musl.tar.gz", "linux", "arm64", None),
                file("telo-0.150.0-darwin-arm64.tar.gz", "darwin", "arm64", None),
                file("telo-0.150.0-windows-amd64.zip", "windows", "amd64", None),
            ]),
        );
        let v2 = release(
            2,
            serde_json::json!([
                file("telo-0.150.0-linux-x64.tar.gz", "linux", "amd64", Some(Some("gnu"))),
                file("telo-0.150.0-linux-arm64-musl.tar.gz", "linux", "arm64", Some(Some("musl"))),
                file("telo-0.150.0-darwin-arm64.tar.gz", "darwin", "arm64", Some(None)),
                file("telo-0.150.0-windows-amd64.zip", "windows", "amd64", Some(None)),
            ]),
        );
        let row = |file: &str, os: &str, arch: &str, libc: Option<&str>| {
            (file.to_owned(), os.to_owned(), arch.to_owned(), libc.map(str::to_owned))
        };
        let expected = vec![
            row("telo-0.150.0-linux-x64.tar.gz", "linux", "amd64", Some("gnu")),
            row("telo-0.150.0-linux-arm64-musl.tar.gz", "linux", "arm64", Some("musl")),
            row("telo-0.150.0-darwin-arm64.tar.gz", "darwin", "arm64", None),
            row("telo-0.150.0-windows-amd64.zip", "windows", "amd64", None),
        ];
        assert_eq!(binaries(&v1), expected);
        assert_eq!(runtime_of(&v1, "node").artifacts, runtime_of(&v2, "node").artifacts);
    }

    fn entry(name: &str, content: &[u8]) -> Vec<u8> {
        let mut header = vec![0; 512];
        header[..name.len()].copy_from_slice(name.as_bytes());
        header[124..135].copy_from_slice(format!("{:011o}", content.len()).as_bytes());
        header[156] = b'0';
        header.extend_from_slice(content);
        header.resize(512 + content.len().div_ceil(512) * 512, 0);
        header
    }

    #[test]
    fn a_manifest_is_found_in_its_layer() {
        let tar =
            [entry("LICENSE", &[7; 600]), entry("telo.yaml", b"kind: Telo.Application\n"), vec![0; 1024]].concat();
        assert_eq!(telo_yaml(&tar).unwrap(), b"kind: Telo.Application\n");
        let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gzip.write_all(&tar).unwrap();
        assert_eq!(telo_yaml(&gzip.finish().unwrap()).unwrap(), b"kind: Telo.Application\n");
        for layer in [&b""[..], &[0; 1024], &tar[..700], &[0x1f, 0x8b, 0]] {
            assert_eq!(telo_yaml(layer), None);
        }
    }
}
