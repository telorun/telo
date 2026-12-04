//! The runtime of `X+unreleased`: an image `TELO_CONTROL_PLANE_UNRELEASED_IMAGES` names, read through the mirror
//! and described as a signed release describes its runtime, from its index and its labels. Nothing of it is kept
//! as a release. Only a build with the feature `unreleased-runtime` reads one. No Node twin.

use telorun_deploy_protocol::shapes::{Runtime, RuntimeArtifact};
use telorun_release_signature::ReleasePayload;

use super::releases::ReleaseFailure;
use crate::host::Host;

/// What the identity of a build made while its version is pending ends with.
pub const UNRELEASED: &str = "+unreleased";
pub const VARIABLE: &str = "TELO_CONTROL_PLANE_UNRELEASED_IMAGES";
/// Why a deployment on `X+unreleased` is refused where nothing runs one.
pub const RUNS_NONE: &str = "This control plane runs no unreleased telo.";
const NONE_RUN: &str = "this control plane runs no unreleased telo";

pub const KERNEL_LABEL: &str = "run.telo.runtime.kernel";
pub const ABI_LABEL: &str = "run.telo.runtime.abi";
pub const LIBC_LABEL: &str = "run.telo.runtime.libc";
pub const CONTRACTS_LABEL: &str = "run.telo.deploy.contracts";

pub fn is_unreleased(telo: &str) -> bool {
    telo.ends_with(UNRELEASED)
}

/// Whether this control plane deploys on `X+unreleased` at all.
pub fn runs_unreleased(host: &Host) -> bool {
    cfg!(feature = "unreleased-runtime") && !host.unreleased_images.is_empty()
}

/// The image a deployment repeating its runtime was pinned to: its reference and digest.
pub fn pinned_image(runtime: Option<&Runtime>) -> Option<(&str, &str)> {
    runtime?
        .artifacts
        .iter()
        .find_map(|artifact| match artifact {
            RuntimeArtifact::Image(image) => {
                Some((image.reference.as_str(), image.digest.as_str()))
            }
            _ => None,
        })
}

/// `X+unreleased` on `kernel`, described from the one configured image of that kernel, or from the image a
/// repeated deployment was pinned to.
#[cfg_attr(not(feature = "unreleased-runtime"), allow(unused_variables))]
pub async fn release(
    host: &Host,
    version: &str,
    kernel: &str,
    pinned: Option<(&str, &str)>,
) -> Result<ReleasePayload, ReleaseFailure> {
    if !runs_unreleased(host) {
        return Err(ReleaseFailure::Unavailable(NONE_RUN.to_owned()));
    }
    #[cfg(feature = "unreleased-runtime")]
    return reading::release(host, version, kernel, pinned).await;
    #[cfg(not(feature = "unreleased-runtime"))]
    Err(ReleaseFailure::Unavailable(NONE_RUN.to_owned()))
}

#[cfg(feature = "unreleased-runtime")]
mod reading {
    use serde_json::Value;
    use telorun_release_signature::{
        ImageRole, ReleaseContracts, ReleaseImage, ReleaseImagePlatform, ReleasePayload,
        ReleaseProduct,
    };

    use super::*;
    use crate::bounds::{RUNTIME_IMAGE_CONFIG_BYTES, RUNTIME_IMAGE_PLATFORMS};
    use crate::mirror::registry::{manifest, small_blob, Manifest, Named};

    fn unavailable(why: impl Into<String>) -> ReleaseFailure {
        ReleaseFailure::Unavailable(why.into())
    }

    /// An image as its labels describe it.
    struct Described {
        repository: String,
        tag: String,
        digest: String,
        kernel: String,
        contracts: Vec<u64>,
        platforms: Vec<ReleaseImagePlatform>,
        created: String,
    }

    /// What a platform's labels say.
    struct Labelled {
        kernel: String,
        contracts: Vec<u64>,
        platform: ReleaseImagePlatform,
        created: String,
    }

    pub async fn release(
        host: &Host,
        version: &str,
        kernel: &str,
        pinned: Option<(&str, &str)>,
    ) -> Result<ReleasePayload, ReleaseFailure> {
        let images = match pinned {
            Some((reference, digest)) => vec![described(host, reference, digest).await?],
            None => {
                let mut images = Vec::new();
                for reference in &host.unreleased_images {
                    let tag = reference.rsplit_once(':').map_or("", |(_, tag)| tag);
                    images.push(described(host, reference, tag).await?);
                }
                images
            }
        };
        let mut of_kernel = images.into_iter().filter(|image| image.kernel == kernel);
        let image = of_kernel
            .next()
            .ok_or_else(|| unavailable(format!("{VARIABLE} names no image of kernel {kernel}")))?;
        if let Some(other) = of_kernel.next() {
            let detail = format!(
                "{VARIABLE} names two images of kernel {kernel}, {}:{} and {}:{}, and at most one is run",
                image.repository, image.tag, other.repository, other.tag
            );
            return Err(unavailable(detail));
        }
        Ok(ReleasePayload {
            product: ReleaseProduct::Telo,
            version: version.to_owned(),
            published_at: image.created,
            images: vec![ReleaseImage {
                role: ImageRole::Runtime,
                repository: image.repository,
                tag: image.tag,
                digest: image.digest,
                platforms: image.platforms,
            }],
            files: Vec::new(),
            contracts: Some(ReleaseContracts {
                deploy: image.contracts,
            }),
            agent_generations: None,
        })
    }

    /// `reference` (`<registry>/<repository>:<tag>`) read at `at`, its tag or a digest.
    async fn described(
        host: &Host,
        reference: &str,
        at: &str,
    ) -> Result<Described, ReleaseFailure> {
        let refused = || unavailable(format!("{reference} is no <registry>/<repository>:<tag>"));
        let (registry, rest) = reference.split_once('/').ok_or_else(refused)?;
        let (repository, tag) = rest.rsplit_once(':').ok_or_else(refused)?;
        let named = Named {
            registry,
            repository,
        };
        let top = manifest(host, &named, at).await?;
        let document: Value = serde_json::from_slice(&top.bytes)
            .map_err(|_| unavailable(format!("the manifest of {reference} does not read")))?;
        let mut labelled = Vec::new();
        match document["manifests"].as_array() {
            Some(entries) => {
                for entry in entries {
                    let platform = &entry["platform"];
                    let (Some(os), Some(arch)) =
                        (platform["os"].as_str(), platform["architecture"].as_str())
                    else {
                        continue;
                    };
                    // An attestation rides in an index as platform unknown/unknown.
                    if os == "unknown" {
                        continue;
                    }
                    if labelled.len() == RUNTIME_IMAGE_PLATFORMS {
                        return Err(unavailable(format!(
                            "{reference} lists more than {RUNTIME_IMAGE_PLATFORMS} platforms"
                        )));
                    }
                    let digest = entry["digest"].as_str().ok_or_else(|| {
                        unavailable(format!("{reference} lists a platform of no digest"))
                    })?;
                    let of_platform = manifest(host, &named, digest).await?;
                    let config = config_of(host, &named, reference, &of_platform).await?;
                    labelled.push(labels(reference, os, arch, digest, &config)?);
                }
            }
            None => {
                let config = config_of(host, &named, reference, &top).await?;
                let (Some(os), Some(arch)) =
                    (config["os"].as_str(), config["architecture"].as_str())
                else {
                    return Err(unavailable(format!(
                        "the configuration of {reference} names no platform"
                    )));
                };
                labelled.push(labels(reference, os, arch, &top.digest, &config)?);
            }
        }
        let first = labelled
            .first()
            .ok_or_else(|| unavailable(format!("{reference} lists no platform")))?;
        let (kernel, contracts, created) = (
            first.kernel.clone(),
            first.contracts.clone(),
            first.created.clone(),
        );
        if labelled
            .iter()
            .any(|each| each.kernel != kernel || each.contracts != contracts)
        {
            let detail = format!(
                "the platforms of {reference} disagree on {KERNEL_LABEL} or {CONTRACTS_LABEL}"
            );
            return Err(unavailable(detail));
        }
        Ok(Described {
            repository: format!("{registry}/{repository}"),
            tag: tag.to_owned(),
            digest: top.digest,
            kernel,
            contracts,
            platforms: labelled.into_iter().map(|each| each.platform).collect(),
            created,
        })
    }

    async fn config_of(
        host: &Host,
        named: &Named<'_>,
        reference: &str,
        manifest: &Manifest,
    ) -> Result<Value, ReleaseFailure> {
        let document: Value = serde_json::from_slice(&manifest.bytes)
            .map_err(|_| unavailable(format!("the manifest of {reference} does not read")))?;
        let digest = document["config"]["digest"].as_str().ok_or_else(|| {
            unavailable(format!("a manifest of {reference} names no configuration"))
        })?;
        let bytes = small_blob(host, named, digest, RUNTIME_IMAGE_CONFIG_BYTES).await?;
        serde_json::from_slice(&bytes)
            .map_err(|_| unavailable(format!("the configuration of {reference} does not read")))
    }

    fn labels(
        reference: &str,
        os: &str,
        arch: &str,
        digest: &str,
        config: &Value,
    ) -> Result<Labelled, ReleaseFailure> {
        let label = |name: &str| {
            let value = config["config"]["Labels"][name]
                .as_str()
                .filter(|value| !value.is_empty());
            value.map(str::to_owned).ok_or_else(|| {
                unavailable(format!("{reference} ({os}/{arch}) has no label {name}"))
            })
        };
        let contracts = label(CONTRACTS_LABEL)?;
        let contracts: Option<Vec<u64>> = contracts
            .split(',')
            .map(|one| one.trim().parse().ok())
            .collect();
        let contracts = contracts
            .filter(|contracts| !contracts.is_empty())
            .ok_or_else(|| {
                unavailable(format!(
                    "{reference} ({os}/{arch}): {CONTRACTS_LABEL} is no list of generations"
                ))
            })?;
        Ok(Labelled {
            kernel: label(KERNEL_LABEL)?,
            contracts,
            platform: ReleaseImagePlatform {
                os: os.to_owned(),
                arch: arch.to_owned(),
                libc: Some(label(LIBC_LABEL)?),
                abi: Some(label(ABI_LABEL)?),
                digest: digest.to_owned(),
            },
            created: config["created"].as_str().unwrap_or_default().to_owned(),
        })
    }

    #[cfg(test)]
    mod tests {
        use serde_json::json;

        use super::*;

        const IMAGE: &str = "registry/telo/node:dev";

        fn config(labels: Value) -> Value {
            json!({ "created": "2026-12-04T10:00:00Z", "config": { "Labels": labels } })
        }

        fn good() -> Value {
            json!({
                KERNEL_LABEL: "node", ABI_LABEL: "node-137", LIBC_LABEL: "gnu", CONTRACTS_LABEL: "1, 2",
            })
        }

        fn refusal(config: &Value) -> String {
            match labels(IMAGE, "linux", "amd64", "sha256:aa", config) {
                Err(ReleaseFailure::Unavailable(why)) => why,
                _ => panic!("the labels were read"),
            }
        }

        #[test]
        fn a_missing_label_is_named() {
            let mut labels = good();
            labels.as_object_mut().unwrap().remove(ABI_LABEL);
            assert_eq!(
                refusal(&config(labels)),
                "registry/telo/node:dev (linux/amd64) has no label run.telo.runtime.abi"
            );
        }

        #[test]
        fn an_empty_label_is_named() {
            let mut labels = good();
            labels[LIBC_LABEL] = json!("");
            assert_eq!(
                refusal(&config(labels)),
                "registry/telo/node:dev (linux/amd64) has no label run.telo.runtime.libc"
            );
        }

        #[test]
        fn contracts_that_are_no_list_of_numbers_are_refused() {
            let mut labels = good();
            labels[CONTRACTS_LABEL] = json!("1,x");
            assert_eq!(
                refusal(&config(labels)),
                "registry/telo/node:dev (linux/amd64): run.telo.deploy.contracts is no list of generations"
            );
        }

        #[test]
        fn a_good_configuration_gives_its_kernel_contracts_and_platform() {
            let read = labels(IMAGE, "linux", "amd64", "sha256:aa", &config(good()))
                .ok()
                .unwrap();
            assert_eq!((read.kernel.as_str(), read.contracts), ("node", vec![1, 2]));
            assert_eq!(
                (
                    read.platform.os.as_str(),
                    read.platform.arch.as_str(),
                    read.platform.libc.as_deref(),
                    read.platform.abi.as_deref()
                ),
                ("linux", "amd64", Some("gnu"), Some("node-137"))
            );
        }
    }
}
