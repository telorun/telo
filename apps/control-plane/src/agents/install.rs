//! What another machine installs its agent from: the `deploy-agent.sh` of this control plane's own release, and
//! that release's agent image as an archive `docker load` reads, both served from the mirror, so the machine
//! needs no registry. No Node twin.

use std::sync::Arc;

use bytes::Bytes;
use http_body::Body as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use telo_deploy_agent_protocol::{agent_url, AgentRequestId};
use telorun_deploy_protocol::ProblemCode;
use telorun_http_transport::http::header::{CONTENT_LENGTH, CONTENT_TYPE};
use telorun_http_transport::{Body, BodySender};
use telorun_release_signature::{check_release_file, ImageRole, ReleaseImage, ReleasePayload, ReleaseProduct};

use crate::bounds::{
    AGENT_IMAGE_BYTES, AGENT_IMAGE_CONFIG_BYTES, AGENT_IMAGE_LAYERS, OWN_RELEASE_EVERY, RELEASE_FILE_BYTES,
};
use crate::certificate_authority::token_ca;
use crate::error::Failure;
use crate::host::Host;
use crate::identity::tokens::TokenHost;
use crate::mirror::registry::{
    blob_body, has_blob, manifest, reader, small_blob, verified_tag, Named, Reader, TELO_REGISTRY,
};
use crate::mirror::releases::{accepted_keys, obtained, published_envelopes, verified, ReleaseFailure};
use crate::mirror::MirrorFailure;
use crate::protocol::dispatch::unauthorized;
use crate::protocol::message::{Incoming, Outgoing};
use crate::protocol::refusal::Refusal;
use crate::release_files::RELEASES_REPOSITORY;
use crate::store::{host_state, Tx};
use crate::{in_read, in_write, VERSION};

/// The release file a machine runs.
pub const AGENT_SCRIPT: &str = "deploy-agent.sh";
const OWN_RELEASE: &str = "own_release";
const BLOCK: u64 = 512;

/// The envelope of the release this build is, once it verified: what an enrollment's command is written from
/// with no network asked. Kept with its version, so one a backup or another build left is not used.
#[derive(Serialize, Deserialize)]
struct Kept {
    version: String,
    envelope: String,
}

fn releases() -> Named<'static> {
    Named { registry: TELO_REGISTRY, repository: RELEASES_REPOSITORY }
}

fn not_found(detail: impl Into<String>) -> Failure {
    Refusal::new(ProblemCode::NotFound).detail(detail).into()
}

/// The architecture a bundle of this machine is named by.
fn own_architecture() -> &'static str {
    match std::env::consts::ARCH {
        "x86_64" => "amd64",
        "aarch64" => "arm64",
        other => other,
    }
}

/// The command that brings this release in for a machine of `architecture`.
fn bundle_command(architecture: &str) -> String {
    format!("sudo telo-control-plane upgrade --bundle telo-control-plane-{VERSION}-linux-{architecture}.tar")
}

/// Keeps the envelope of the release this build is, in the caller's transaction.
pub async fn keep_own_release_in(tx: &Tx<'_>, envelope: &str) -> Result<(), Failure> {
    host_state::write(tx, OWN_RELEASE, &Kept { version: VERSION.to_owned(), envelope: envelope.to_owned() }).await
}

/// The release this build is, in the caller's transaction, as its signature vouches for it under the keys in
/// force: `None` where none of this version is kept, or the one kept no longer verifies.
pub async fn own_release_in(tx: &Tx<'_>) -> Result<Option<ReleasePayload>, Failure> {
    let kept: Option<Kept> = host_state::read(tx, OWN_RELEASE).await?;
    let Some(kept) = kept.filter(|kept| kept.version == VERSION) else { return Ok(None) };
    let accepted = accepted_keys(tx).await?;
    match verified(&kept.envelope, ReleaseProduct::ControlPlane, VERSION, None, accepted.as_deref()) {
        Ok((release, _)) => Ok(Some(release)),
        Err(ReleaseFailure::Failure(failure)) => Err(failure),
        Err(ReleaseFailure::Unavailable(why)) => {
            tracing::warn!(version = VERSION, reason = why, "the control plane's own release no longer verifies");
            Ok(None)
        }
    }
}

/// The release this build is: the one kept, or its artifact through the mirror, verified and then kept.
pub async fn own_release(host: &Host) -> Result<ReleasePayload, ReleaseFailure> {
    if let Some(release) = in_read!(&host.store, tx => own_release_in(&tx).await)? {
        return Ok(release);
    }
    let accepted = in_read!(&host.store, tx => accepted_keys(&tx).await)?;
    let published = published_envelopes(host, &releases(), VERSION).await?;
    let envelope = published
        .release
        .ok_or_else(|| ReleaseFailure::Unavailable("what is published as it is no release".to_owned()))?;
    let (keys, accepted) = (published.keys.as_deref(), accepted.as_deref());
    let release = obtained(&host.store, &envelope, ReleaseProduct::ControlPlane, VERSION, keys, accepted).await?;
    in_write!(&host.store, tx => {
        keep_own_release_in(&tx, &envelope).await?;
        verified_tag(&tx, &releases(), VERSION, &published.digest).await
    })?;
    Ok(release)
}

/// At start and then every [`OWN_RELEASE_EVERY`], until it is dropped: the release an enrollment writes its
/// command from, asked for where none of this version is kept.
pub async fn keep_own_release(host: Arc<Host>) {
    loop {
        match own_release(&host).await {
            Ok(_) => {}
            Err(ReleaseFailure::Unavailable(why)) => tracing::warn!(
                version = VERSION,
                reason = why,
                "the control plane holds no release of its own version, so no machine installs its agent from it"
            ),
            Err(ReleaseFailure::Failure(failure)) => {
                tracing::error!(error = %failure, "the control plane's own release could not be read");
            }
        }
        tokio::time::sleep(OWN_RELEASE_EVERY).await;
    }
}

/// The line `telo deploy targets enroll` prints for a machine: the script of this release, fetched from this
/// address and held to its signed hash. `-k` where a private authority vouches for the address, since the hash
/// is what the script is held to. `None` while no release of this version is kept.
pub async fn install_command(tx: &Tx<'_>, tokens: &TokenHost) -> Result<Option<String>, Failure> {
    let Some(release) = own_release_in(tx).await? else { return Ok(None) };
    let Some(script) = release.files.iter().find(|file| file.name == AGENT_SCRIPT) else { return Ok(None) };
    let insecure = if token_ca(tx, tokens.vouched).await?.is_some() { "k" } else { "" };
    let url = agent_url(&tokens.address, AgentRequestId::InstallScript, &[], &[])
        .map_err(|error| Failure::internal(error.to_string()))?;
    Ok(Some(format!(
        "curl -fsSL{insecure} {url} -o {AGENT_SCRIPT} && echo '{}  {AGENT_SCRIPT}' | sha256sum -c - && sudo sh {AGENT_SCRIPT}",
        script.sha256
    )))
}

/// Why this release is not here, as whoever asked is told it.
fn unheld(failure: ReleaseFailure, architecture: &str) -> Failure {
    match failure {
        ReleaseFailure::Failure(failure) => failure,
        ReleaseFailure::Unavailable(why) => not_found(format!(
            "The control plane holds no release of its own version, {VERSION}: {why}. On its machine, bring it in: {}",
            bundle_command(architecture)
        )),
    }
}

/// `GET /agent/v1/deploy-agent.sh`, with no credential: the script of this release, as it is signed.
pub async fn script(host: &Host) -> Result<Outgoing, Failure> {
    let release = own_release(host).await.map_err(|failure| unheld(failure, own_architecture()))?;
    let listed = release.files.iter().find(|file| file.name == AGENT_SCRIPT);
    let listed =
        listed.ok_or_else(|| not_found(format!("Release {VERSION} of the control plane lists no {AGENT_SCRIPT}.")))?;
    let digest = format!("sha256:{}", listed.sha256);
    let bytes = small_blob(host, &releases(), &digest, RELEASE_FILE_BYTES)
        .await
        .map_err(|failure| unheld(ReleaseFailure::from(failure), own_architecture()))?;
    check_release_file(listed, &bytes).map_err(|error| Failure::internal(error.message))?;
    Ok(Outgoing::empty(200)
        .header(CONTENT_TYPE, "text/x-shellscript; charset=utf-8")
        .header(CONTENT_LENGTH, bytes.len().to_string())
        .body(bytes))
}

#[derive(Deserialize)]
struct Manifest {
    config: Descriptor,
    layers: Vec<Descriptor>,
}

#[derive(Deserialize)]
struct Descriptor {
    digest: String,
    size: u64,
}

fn is_architecture(text: &str) -> bool {
    (1..=16).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
}

/// `GET /agent/v1/images/deploy-agent?platform=linux/<architecture>`, by the enrollment token or the agent's
/// credential: the agent image of this release for that platform, as the archive `docker load` reads, tagged
/// as the release names it.
pub async fn image(host: &Arc<Host>, incoming: Incoming) -> Result<Outgoing, Failure> {
    let authorization = incoming.header("authorization").map(str::to_owned);
    let query = incoming.query();
    drop(incoming);
    match reader(host, authorization.as_deref()).await? {
        Reader::Agent | Reader::Enrolling => {}
        Reader::Deployer => return Err(unauthorized().into()),
    }
    let platform = query.iter().find(|(name, _)| name == "platform").map(|(_, value)| value.as_str());
    let architecture =
        platform.and_then(|platform| platform.strip_prefix("linux/")).filter(|arch| is_architecture(arch));
    let architecture = architecture.ok_or_else(|| {
        Refusal::malformed("/query/platform", "The platform is linux/<architecture>, such as linux/amd64.")
    })?;
    let release = own_release(host).await.map_err(|failure| unheld(failure, architecture))?;
    let missing =
        || not_found(format!("Release {VERSION} of the control plane has no deploy agent for linux/{architecture}."));
    let image = release.images.iter().find(|image| image.role == ImageRole::DeployAgent).ok_or_else(missing)?;
    let platform = image.platforms.iter().find(|platform| platform.os == "linux" && platform.arch == architecture);
    let platform = platform.ok_or_else(missing)?;
    let (registry, repository) = image.repository.split_once('/').ok_or_else(missing)?;
    let named = Named { registry, repository };
    let not_had = |failure: MirrorFailure| match failure {
        MirrorFailure::Missing(why) | MirrorFailure::Unreachable(why) => not_found(format!(
            "The control plane holds no deploy agent for linux/{architecture}, and cannot fetch it: {why}. On its \
             machine, bring it in: {}",
            bundle_command(architecture)
        )),
        other => other.into(),
    };
    let document = manifest(host, &named, &platform.digest).await.map_err(not_had)?;
    let unread = |why: &str| Failure::internal(format!("the deploy agent's image {}: {why}", platform.digest));
    let manifest: Manifest =
        serde_json::from_slice(&document.bytes).map_err(|_| unread("its manifest does not read"))?;
    let bytes = manifest.layers.iter().try_fold(manifest.config.size, |sum, layer| sum.checked_add(layer.size));
    if manifest.layers.len() > AGENT_IMAGE_LAYERS
        || bytes.is_none_or(|bytes| bytes > AGENT_IMAGE_BYTES)
        || manifest.config.size > AGENT_IMAGE_CONFIG_BYTES as u64
    {
        return Err(unread("it is larger than an agent's image is let be"));
    }
    let config = small_blob(host, &named, &manifest.config.digest, AGENT_IMAGE_CONFIG_BYTES).await.map_err(not_had)?;
    if config.len() as u64 != manifest.config.size {
        return Err(unread("its configuration is not the size its manifest says"));
    }
    // Every layer is here, or its registry has it, before a byte is sent.
    for layer in &manifest.layers {
        has_blob(host, &named, &layer.digest).await.map_err(not_had)?;
    }
    let download = Arc::clone(&host.limits.downloads).try_acquire_owned().map_err(|_| Refusal::busy())?;
    let archive = Archive::of(image, config, &manifest.layers);
    let length = archive.length();
    let (sender, body) = Body::channel(Some(length));
    let (host, registry, repository) = (Arc::clone(host), registry.to_owned(), repository.to_owned());
    tokio::spawn(async move {
        let _download = download;
        archive.send(&host, Named { registry: &registry, repository: &repository }, sender).await;
    });
    Ok(Outgoing::empty(200)
        .header(CONTENT_TYPE, "application/x-tar")
        .header(CONTENT_LENGTH, length.to_string())
        .body(body))
}

/// An image as `docker save` lays it out: its configuration, each layer as it is published, and
/// `manifest.json` naming them and the tag.
struct Archive {
    config: Vec<u8>,
    layers: Vec<(String, u64)>,
    manifest: Vec<u8>,
}

impl Archive {
    fn of(image: &ReleaseImage, config: Vec<u8>, layers: &[Descriptor]) -> Self {
        let names: Vec<String> = (0..layers.len()).map(|at| format!("{at}.tar")).collect();
        let tag = format!("{}:{}", image.repository, image.tag);
        let manifest = json!([{ "Config": "config.json", "RepoTags": [tag], "Layers": names }]);
        let manifest = Value::to_string(&manifest).into_bytes();
        Self { config, layers: layers.iter().map(|layer| (layer.digest.clone(), layer.size)).collect(), manifest }
    }

    fn length(&self) -> u64 {
        let sizes =
            self.layers.iter().map(|(_, size)| *size).chain([self.config.len() as u64, self.manifest.len() as u64]);
        sizes.map(|size| BLOCK + size.next_multiple_of(BLOCK)).sum::<u64>() + 2 * BLOCK
    }

    async fn send(self, host: &Arc<Host>, named: Named<'_>, mut sender: BodySender) {
        let sent = async {
            entry(&mut sender, "config.json", &self.config).await;
            for (at, (digest, size)) in self.layers.iter().enumerate() {
                if !sender.send(header(&format!("{at}.tar"), *size)).await {
                    return Ok(());
                }
                let body = blob_body(host, &named, digest).await.map_err(|failure| failure.detail())?;
                if !relay(&mut sender, body, *size).await? {
                    return Ok(());
                }
                pad(&mut sender, *size).await;
            }
            entry(&mut sender, "manifest.json", &self.manifest).await;
            sender.send(Bytes::from_static(&[0; 2 * BLOCK as usize])).await;
            Ok::<(), String>(())
        };
        match sent.await {
            Ok(()) => sender.finish().await,
            Err(why) => {
                tracing::warn!(reason = why, "the deploy agent's image was cut off");
                sender.fail(why).await;
            }
        }
    }
}

/// Hands a layer on, which must be exactly the size its manifest says; `false` once nobody reads.
async fn relay(sender: &mut BodySender, mut body: Body, size: u64) -> Result<bool, String> {
    let mut sent = 0_u64;
    while let Some(frame) = std::future::poll_fn(|cx| std::pin::Pin::new(&mut body).poll_frame(cx)).await {
        let frame = frame.map_err(|error| error.to_string())?;
        if let Ok(chunk) = frame.into_data() {
            sent += chunk.len() as u64;
            if sent > size {
                return Err("a layer is larger than its manifest says".to_owned());
            }
            if !sender.send(chunk).await {
                return Ok(false);
            }
        }
    }
    if sent == size {
        Ok(true)
    } else {
        Err("a layer is smaller than its manifest says".to_owned())
    }
}

/// A regular file's header.
fn header(name: &str, size: u64) -> Bytes {
    let mut header = vec![0; BLOCK as usize];
    let mut put = |at: usize, text: &str| header[at..at + text.len()].copy_from_slice(text.as_bytes());
    put(0, name);
    put(100, "0000644");
    put(108, "0000000");
    put(116, "0000000");
    put(124, &format!("{size:011o}"));
    put(136, "00000000000");
    put(148, "        ");
    put(156, "0");
    put(257, "ustar\u{0}00");
    let sum: u32 = header.iter().map(|byte| u32::from(*byte)).sum();
    header[148..156].copy_from_slice(format!("{sum:06o}\0 ").as_bytes());
    Bytes::from(header)
}

async fn pad(sender: &mut BodySender, size: u64) {
    let padding = usize::try_from(size.next_multiple_of(BLOCK) - size).unwrap_or(0);
    if padding > 0 {
        sender.send(Bytes::from(vec![0; padding])).await;
    }
}

async fn entry(sender: &mut BodySender, name: &str, content: &[u8]) {
    sender.send(header(name, content.len() as u64)).await;
    sender.send(Bytes::copy_from_slice(content)).await;
    pad(sender, content.len() as u64).await;
}
