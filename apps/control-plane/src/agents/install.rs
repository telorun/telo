//! What an agent is installed from and moves itself to, on the routes outside every generation: the script
//! files of this control plane's own release (`docker.sh`, `install.sh`), and that release's agent image as an
//! archive `docker load` reads under `/agent/download/{file}`, all served from the mirror, so the machine needs
//! no registry. No Node twin.

use std::sync::Arc;

use aws_lc_rs::digest::{digest, SHA256};
use bytes::Bytes;
use http_body::Body as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use telo_agent_protocol::{frozen_url, is_release_file, read_agent_image_file, FrozenRequestId};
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
use crate::mirror::registry::{
    blob_body, has_blob, manifest, reader, small_blob, verified_tag, Named, Reader, TELO_REGISTRY,
};
use crate::mirror::releases::{accepted_keys, obtained, published_envelopes, verified, ReleaseFailure};
use crate::mirror::MirrorFailure;
use crate::protocol::dispatch::unauthorized;
use crate::protocol::message::{Incoming, Outgoing};
use crate::protocol::refusal::Refusal;
use crate::random::hex;
use crate::release_files::RELEASES_REPOSITORY;
use crate::store::{host_state, Tx};
use crate::{in_read, in_write, VERSION};

/// The release file a machine runs to have its agent as a plain container.
pub const DOCKER_SCRIPT: &str = "docker.sh";
/// The release file a machine runs to have its agent as a service of its own; a release lists it or not.
pub const INSTALL_SCRIPT: &str = "install.sh";
const OWN_RELEASE: &str = "own_release";
const BLOCK: u64 = 512;
/// The first entry of an agent's image archive: what its digest is checked against.
const OCI_MANIFEST: &str = "oci-manifest.json";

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

/// The Helm chart of the agent, as the release of this version publishes it.
const CHART: &str = "oci://ghcr.io/telorun/charts/telo-agent";

/// Where `install.sh` holds the address and the authority of the control plane that serves it.
const ADDRESS_WORD: &str = "@TELO_CONTROL_PLANE_ADDRESS@";
const CA_WORD: &str = "@TELO_CONTROL_PLANE_CA@";

/// `template` with the control plane's address and, where no public authority vouches for it, the SHA-256 of
/// its authority written in. The same address and authority give the same bytes.
fn rendered(template: &[u8], address: &str, ca: Option<&str>) -> Result<Vec<u8>, Failure> {
    let text = std::str::from_utf8(template).map_err(|_| Failure::internal("install.sh is not text"))?;
    // The address sits in single quotes of a shell script.
    let address = address.replace('\'', "%27");
    Ok(text.replace(ADDRESS_WORD, &address).replace(CA_WORD, ca.unwrap_or("")).into_bytes())
}

/// The bytes of the release file `name`, held to what the release signed.
async fn release_file(host: &Host, release: &ReleasePayload, name: &str) -> Result<Vec<u8>, Failure> {
    let listed = release.files.iter().find(|file| file.name == name);
    let listed = listed.ok_or_else(|| not_found(format!("Release {VERSION} of the control plane lists no {name}.")))?;
    let digest = format!("sha256:{}", listed.sha256);
    let bytes = small_blob(host, &releases(), &digest, RELEASE_FILE_BYTES)
        .await
        .map_err(|failure| unheld(ReleaseFailure::from(failure), own_architecture()))?;
    check_release_file(listed, &bytes).map_err(|error| Failure::internal(error.message))?;
    Ok(bytes)
}

/// `install.sh` as this control plane serves it.
async fn served_install(host: &Host, release: &ReleasePayload) -> Result<Vec<u8>, Failure> {
    let ca = in_read!(&host.store, tx => token_ca(&tx, host.tokens.vouched).await)?;
    rendered(&release_file(host, release, INSTALL_SCRIPT).await?, &host.address, ca.as_deref())
}

/// The lines `telo deploy targets enroll` prints for a machine, one for each way to run the agent: a script of
/// this release, fetched from this address and held to the hash of the bytes this control plane serves (`-k`
/// where a private authority vouches for the address, since the hash is what the script is held to), and the
/// chart's install. A script this release lists none of has no line; none at all while no release of this
/// version is kept.
pub async fn install_commands(host: &Host) -> Result<Vec<(&'static str, String)>, Failure> {
    let tokens = &host.tokens;
    let (release, ca) = in_read!(&host.store, tx => {
        let release = own_release_in(&tx).await?;
        let ca = token_ca(&tx, tokens.vouched).await?;
        Ok((release, ca))
    })?;
    let Some(release) = release else { return Ok(Vec::new()) };
    let insecure = if ca.is_some() { "k" } else { "" };
    let mut commands = Vec::new();
    for (driver, request, name) in [
        ("docker", FrozenRequestId::DockerScript, DOCKER_SCRIPT),
        ("systemd", FrozenRequestId::InstallScript, INSTALL_SCRIPT),
    ] {
        let Some(script) = release.files.iter().find(|file| file.name == name) else { continue };
        let sha256 = if name == INSTALL_SCRIPT {
            hex(digest(&SHA256, &served_install(host, &release).await?).as_ref())
        } else {
            script.sha256.clone()
        };
        let url = frozen_url(&tokens.address, request, &[]).map_err(|error| Failure::internal(error.to_string()))?;
        commands.push((
            driver,
            format!("curl -fsSL{insecure} {url} -o {name} && echo '{sha256}  {name}' | sha256sum -c - && sudo sh {name}"),
        ));
    }
    commands.push((
        "kubernetes",
        format!(
            "kubectl create namespace telo-agent && kubectl -n telo-agent create secret generic telo-agent-enrollment \
             --from-file=token=/dev/stdin && helm install telo-agent {CHART} --version {VERSION} \
             --namespace telo-agent --set enrollment.existingSecret=telo-agent-enrollment"
        ),
    ));
    Ok(commands)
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

/// `GET /agent/docker.sh` and `/agent/install.sh`, with no credential: the file of this release named `name`,
/// as it is signed, `install.sh` with this control plane's address and authority written in.
pub async fn script(host: &Host, name: &str) -> Result<Outgoing, Failure> {
    let release = own_release(host).await.map_err(|failure| unheld(failure, own_architecture()))?;
    let bytes = if name == INSTALL_SCRIPT {
        served_install(host, &release).await?
    } else {
        release_file(host, &release, name).await?
    };
    Ok(Outgoing::empty(200)
        .header(CONTENT_TYPE, "text/x-shellscript; charset=utf-8")
        .header(CONTENT_LENGTH, bytes.len().to_string())
        .body(bytes))
}

/// `GET /agent/download/<file>` of a program: the file of this release by that name, with no credential, since
/// `checksums.txt` and the hash the install script holds are what a reader holds it to.
async fn release_download(host: &Arc<Host>, file: &str) -> Result<Outgoing, Failure> {
    let release = own_release(host).await.map_err(|failure| unheld(failure, own_architecture()))?;
    let listed = release.files.iter().find(|listed| listed.name == file);
    let listed = listed.ok_or_else(|| not_found(format!("Release {VERSION} of the control plane lists no {file}.")))?;
    let digest = format!("sha256:{}", listed.sha256);
    has_blob(host, &releases(), &digest).await.map_err(|failure| unheld(ReleaseFailure::from(failure), own_architecture()))?;
    let download = Arc::clone(&host.limits.downloads).try_acquire_owned().map_err(|_| Refusal::busy())?;
    let body = blob_body(host, &releases(), &digest)
        .await
        .map_err(|failure| unheld(ReleaseFailure::from(failure), own_architecture()))?;
    let (sender, relayed) = Body::channel(Some(listed.bytes));
    let size = listed.bytes;
    tokio::spawn(async move {
        let _download = download;
        let mut sender = sender;
        match relay(&mut sender, body, size).await {
            Ok(_) => sender.finish().await,
            Err(why) => {
                tracing::warn!(reason = why, "a program of the release was cut off");
                sender.fail(why).await;
            }
        }
    });
    Ok(Outgoing::empty(200)
        .header(CONTENT_TYPE, "application/octet-stream")
        .header(CONTENT_LENGTH, size.to_string())
        .body(relayed))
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

/// `GET /agent/download/telo-agent-<version>-linux-<architecture>.tar`, by the enrollment token or the agent's
/// credential: the agent image of this release for that platform, as the archive `docker load` reads, tagged
/// as the release names it, and holding the platform's manifest as the release signed its digest
/// (`oci-manifest.json`), so a reader holds every blob to what the signature names.
pub async fn download(host: &Arc<Host>, incoming: Incoming, file: &str) -> Result<Outgoing, Failure> {
    if is_release_file(file, VERSION) {
        drop(incoming);
        return release_download(host, file).await;
    }
    let authorization = incoming.header("authorization").map(str::to_owned);
    drop(incoming);
    match reader(host, authorization.as_deref()).await? {
        Reader::Agent | Reader::Enrolling => {}
        Reader::Deployer => return Err(unauthorized().into()),
    }
    let named = read_agent_image_file(file).filter(|(_, architecture)| is_architecture(architecture));
    let Some((version, architecture)) = named else {
        return Err(not_found(format!("This control plane serves no file {file}.")));
    };
    if version != VERSION {
        return Err(not_found(format!("This control plane serves release {VERSION}, and no file of release {version}.")));
    }
    let release = own_release(host).await.map_err(|failure| unheld(failure, architecture))?;
    let missing =
        || not_found(format!("Release {VERSION} of the control plane has no agent for linux/{architecture}."));
    let image = release.images.iter().find(|image| image.role == ImageRole::DeployAgent).ok_or_else(missing)?;
    let platform = image.platforms.iter().find(|platform| platform.os == "linux" && platform.arch == architecture);
    let platform = platform.ok_or_else(missing)?;
    let (registry, repository) = image.repository.split_once('/').ok_or_else(missing)?;
    let named = Named { registry, repository };
    let not_had = |failure: MirrorFailure| match failure {
        MirrorFailure::Missing(why) | MirrorFailure::Unreachable(why) => not_found(format!(
            "The control plane holds no agent for linux/{architecture}, and cannot fetch it: {why}. On its \
             machine, bring it in: {}",
            bundle_command(architecture)
        )),
        other => other.into(),
    };
    let document = manifest(host, &named, &platform.digest).await.map_err(not_had)?;
    let unread = |why: &str| Failure::internal(format!("the agent's image {}: {why}", platform.digest));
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
    let archive = Archive::of(image, document.bytes.to_vec(), config, &manifest.layers);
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
    /// The platform's manifest, whose SHA-256 is what the release signed.
    oci_manifest: Vec<u8>,
    config: Vec<u8>,
    layers: Vec<(String, u64)>,
    manifest: Vec<u8>,
}

impl Archive {
    fn of(image: &ReleaseImage, oci_manifest: Vec<u8>, config: Vec<u8>, layers: &[Descriptor]) -> Self {
        let names: Vec<String> = (0..layers.len()).map(|at| format!("{at}.tar")).collect();
        let tag = format!("{}:{}", image.repository, image.tag);
        let manifest = json!([{ "Config": "config.json", "RepoTags": [tag], "Layers": names }]);
        let manifest = Value::to_string(&manifest).into_bytes();
        let layers = layers.iter().map(|layer| (layer.digest.clone(), layer.size)).collect();
        Self { oci_manifest, config, layers, manifest }
    }

    fn length(&self) -> u64 {
        let sizes =
            self.layers.iter().map(|(_, size)| *size).chain([self.oci_manifest.len() as u64, self.config.len() as u64, self.manifest.len() as u64]);
        sizes.map(|size| BLOCK + size.next_multiple_of(BLOCK)).sum::<u64>() + 2 * BLOCK
    }

    async fn send(self, host: &Arc<Host>, named: Named<'_>, mut sender: BodySender) {
        let sent = async {
            entry(&mut sender, OCI_MANIFEST, &self.oci_manifest).await;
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
                tracing::warn!(reason = why, "the agent's image was cut off");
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

#[cfg(test)]
mod tests {
    use super::rendered;

    #[test]
    fn install_sh_has_the_address_and_authority_written_in() {
        let template = b"A='@TELO_CONTROL_PLANE_ADDRESS@'\nC='@TELO_CONTROL_PLANE_CA@'\n";
        let ca = "ab".repeat(32);
        let private = rendered(template, "https://telo.internal", Some(&ca)).unwrap();
        assert_eq!(String::from_utf8(private).unwrap(), format!("A='https://telo.internal'\nC='{ca}'\n"));
        let public = rendered(template, "https://telo.example.com/x'y", None).unwrap();
        assert_eq!(String::from_utf8(public).unwrap(), "A='https://telo.example.com/x%27y'\nC=''\n");
    }
}
