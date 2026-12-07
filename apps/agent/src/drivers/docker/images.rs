//! The runtime images of a machine, fetched by the agent through the control plane and loaded into the
//! engine: no registry, login or certificate of the engine's own has any part in it. No Node twin.

use std::collections::BTreeSet;
use std::io;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use bytes::Bytes;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use telo_agent_protocol::{agent_image_file, ImageArtifact, Runtime, RuntimeArtifact};
use telorun_http_transport::http::StatusCode;
use telorun_http_transport::{Body, BodySender, Deadlines, HttpClient};
use telorun_oci_client::{AsyncOciClient, OciEndpoint, OciError, OciFailure};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::Mutex;

use aws_lc_rs::digest::{Context, SHA256};
use bytes::BytesMut;
use telorun_http_transport::IncomingBody;

use super::engine::{encoded, filters, Engine};
use crate::bounds::{ENGINE_LOAD_IDLE, IMAGE_BYTES, IMAGE_CONFIG_BYTES, IMAGE_IDLE, IMAGE_LAYERS};
use crate::control_plane::CallError;
use crate::driver::{Session, Successor};
use crate::legacy::LEGACY_IMAGE_REPOSITORY;
use crate::files::{blocking, private_directory, read_bounded, remove_file, remove_tree, write_private};
use crate::machine::closures::MaterialError;
use crate::machine::instances::EngineError;
use crate::relay::{Onward, Serving};

pub struct Images {
    engine: Engine,
    machine: String,
    directory: PathBuf,
    architecture: String,
    /// One at a time.
    turn: Mutex<()>,
}

/// What was verified of a loaded image.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Loaded {
    diff_ids: Vec<String>,
}

#[derive(Deserialize)]
struct Index {
    manifests: Vec<IndexEntry>,
}

#[derive(Deserialize)]
struct IndexEntry {
    digest: String,
    platform: Option<IndexPlatform>,
}

#[derive(Deserialize)]
struct IndexPlatform {
    os: String,
    architecture: String,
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

#[derive(Deserialize)]
struct Config {
    rootfs: RootFs,
}

#[derive(Deserialize)]
struct RootFs {
    diff_ids: Vec<String>,
}

fn refused(why: impl std::fmt::Display) -> MaterialError {
    MaterialError::Refused(why.to_string())
}

fn unread(error: OciError) -> MaterialError {
    match error.failure {
        Some(OciFailure::DigestMismatch { .. }) => MaterialError::Refused(error.message),
        // Not served now, or not at all; the control plane fetches it as it is asked for.
        _ => MaterialError::Unavailable(error.message),
    }
}

fn from_engine(error: super::engine::CallError) -> MaterialError {
    match EngineError::from(error) {
        EngineError::Unavailable(why) => MaterialError::Unavailable(why),
        EngineError::Refused(why) => MaterialError::Refused(why),
    }
}

/// The image a runtime is run by here.
fn image_of(runtime: &Runtime) -> Option<&ImageArtifact> {
    runtime.artifacts.iter().find_map(|artifact| match artifact {
        RuntimeArtifact::Image(image) => Some(image),
        _ => None,
    })
}

fn hex_of(digest: &str) -> Option<&str> {
    let hex = digest.strip_prefix("sha256:")?;
    (hex.len() == 64 && hex.bytes().all(|byte| byte.is_ascii_hexdigit())).then_some(hex)
}

impl Images {
    pub fn new(engine: Engine, machine: &str, state: &Path, architecture: &str) -> Self {
        Self {
            engine,
            machine: machine.to_owned(),
            directory: state.join("images"),
            architecture: architecture.to_owned(),
            turn: Mutex::default(),
        }
    }

    fn repository(&self) -> String {
        format!("telo-agent/{}", self.machine)
    }

    /// The engine's architecture, as an image's configuration names it.
    pub fn architecture(&self) -> &str {
        &self.architecture
    }

    /// What an agent installed before named its images by.
    fn legacy_repository(&self) -> String {
        format!("{LEGACY_IMAGE_REPOSITORY}/{}", self.machine)
    }

    /// What an image is called in this engine: after its digest, and this agent.
    pub fn name(&self, runtime: &Runtime) -> Option<String> {
        self.name_of(&image_of(runtime)?.digest)
    }

    pub fn name_of(&self, digest: &str) -> Option<String> {
        Some(format!("{}:{}", self.repository(), hex_of(digest)?))
    }

    pub async fn load(&self, session: &Session, runtime: &Runtime) -> Result<String, MaterialError> {
        let unsupported = || MaterialError::Unsupported("its runtime is had in no form this target runs".to_owned());
        self.load_image(session, image_of(runtime).ok_or_else(unsupported)?).await
    }

    /// Has an image, whatever it is for.
    pub async fn load_image(&self, session: &Session, image: &ImageArtifact) -> Result<String, MaterialError> {
        let undigested = || MaterialError::Unsupported("an image is named by no digest".to_owned());
        let name = self.name_of(&image.digest).ok_or_else(undigested)?;
        let hex = hex_of(&image.digest).ok_or_else(undigested)?.to_owned();
        self.ensure(name, &hex, |directory| async move { self.fetch(session, image, &directory).await }).await
    }

    /// Has the agent image of a release for this machine's architecture, from the control plane's download
    /// route, held to the manifest digest the release's signature names.
    pub async fn load_release(&self, session: &Session, image: &Successor) -> Result<String, MaterialError> {
        let platform = image.platforms.iter().find(|(architecture, _)| *architecture == self.architecture);
        let Some((architecture, digest)) = platform else {
            return Err(MaterialError::Unsupported(format!("the release has no agent for linux/{}", self.architecture)));
        };
        let undigested = || MaterialError::Unsupported("an image is named by no digest".to_owned());
        let name = self.name_of(digest).ok_or_else(undigested)?;
        let hex = hex_of(digest).ok_or_else(undigested)?.to_owned();
        let file = agent_image_file(&image.version, architecture);
        let download = |directory: PathBuf| async move { self.download(session, &file, digest, &directory).await };
        self.ensure(name, &hex, download).await
    }

    /// Has an image this agent built of one layer, named after its configuration's digest.
    pub async fn hold_built(&self, config: Vec<u8>, layer: Vec<u8>, diff_id: String) -> Result<String, MaterialError> {
        let mut context = Context::new(&SHA256);
        context.update(&config);
        let digest = hex_digest(context);
        let name = self.name_of(&digest).ok_or_else(|| refused("an image is named by no digest"))?;
        let hex = digest.trim_start_matches("sha256:").to_owned();
        let fetch = |directory: PathBuf| async move {
            let size = layer.len() as u64;
            blocking(move || {
                private_directory(&directory)?;
                write_private(&directory.join("0"), &layer)
            })
            .await?;
            Ok(Fetched { config, layers: vec![size], diff_ids: vec![diff_id] })
        };
        self.ensure(name, &hex, fetch).await
    }

    /// Holds the image `name` in the engine, having fetched it into a directory of its own where it is not.
    async fn ensure<F, Fut>(&self, name: String, hex: &str, fetch: F) -> Result<String, MaterialError>
    where
        F: FnOnce(PathBuf) -> Fut,
        Fut: std::future::Future<Output = Result<Fetched, MaterialError>>,
    {
        let turn = self.turn.lock().await;
        let record = self.directory.join(format!("{hex}.json"));
        let held = read_bounded(&record, IMAGE_CONFIG_BYTES)?;
        if let Some(held) = held.and_then(|bytes| serde_json::from_slice::<Loaded>(&bytes).ok()) {
            if self.is(&name, &held.diff_ids).await? {
                return Ok(name);
            }
        }
        let directory = self.directory.join(&hex[..16]);
        let fetched = fetch(directory.clone()).await;
        let loaded = match fetched {
            Ok(fetched) => self.put(&name, &directory, &fetched).await.map(|()| fetched),
            Err(error) => Err(error),
        };
        // The engine has its own copy; of a failed one nothing is worth keeping.
        blocking(move || remove_tree(&directory)).await?;
        let Fetched { diff_ids, .. } = loaded?;
        if !self.is(&name, &diff_ids).await? {
            self.forget(&name).await?;
            return Err(refused("what the engine loaded is not what was fetched"));
        }
        let document = serde_json::to_vec(&Loaded { diff_ids }).map_err(refused)?;
        blocking(move || write_private(&record, &document)).await?;
        drop(turn);
        Ok(name)
    }

    /// Whether an image of that name is in the engine, with exactly those layers.
    async fn is(&self, name: &str, diff_ids: &[String]) -> Result<bool, MaterialError> {
        let found: Result<Value, _> = self.engine.get(&format!("/images/{name}/json")).await;
        match found {
            Ok(image) => {
                let layers = image["RootFS"]["Layers"].as_array();
                Ok(layers.is_some_and(|layers| {
                    layers.iter().map(Value::as_str).eq(diff_ids.iter().map(|id| Some(id.as_str())))
                }))
            }
            Err(error) if error.is(StatusCode::NOT_FOUND) => Ok(false),
            Err(error) => Err(from_engine(error)),
        }
    }

    async fn fetch(&self, session: &Session, image: &ImageArtifact, into: &Path) -> Result<Fetched, MaterialError> {
        let (registry, repository) = image
            .reference
            .split_once('/')
            .ok_or_else(|| MaterialError::Unsupported("an image names no registry".to_owned()))?;
        // `<repository>:<tag>`; what is asked for is the digest.
        let repository = match repository.rsplit_once(':') {
            Some((repository, tag)) if !tag.contains('/') => repository,
            _ => repository,
        };
        blocking({
            let into = into.to_owned();
            move || {
                remove_tree(&into)?;
                private_directory(&into)
            }
        })
        .await?;
        // The one place that adds the agent's credential does so here, too: the registry client signs in to
        // nothing, and no answer of a registry's has any part in who is told it.
        let socket = into.join("sock");
        let _serving = Serving::at(&socket, Onward::to(&session.control_plane))?;
        let endpoint =
            OciEndpoint { origin: "http://agent".to_owned(), prefix: None, namespace: Some(registry.to_owned()) };
        let client = AsyncOciClient::new(HttpClient::unix(socket), registry, repository)
            .with_endpoint(endpoint)
            .with_credentials(Arc::new(|_: &str| None))
            .with_deadlines(Deadlines { idle: IMAGE_IDLE, ..Deadlines::default() });
        let manifest = self.manifest(&client, &image.digest).await?;
        if manifest.layers.len() > IMAGE_LAYERS {
            return Err(refused("the image has too many layers"));
        }
        let bytes = manifest.layers.iter().try_fold(manifest.config.size, |sum, layer| sum.checked_add(layer.size));
        if bytes.is_none_or(|bytes| bytes > IMAGE_BYTES) || manifest.config.size > IMAGE_CONFIG_BYTES {
            return Err(refused("the image is too large"));
        }
        let config = into.join("config");
        fetch_blob(&client, &manifest.config, &config).await?;
        let config = read_bounded(&config, IMAGE_CONFIG_BYTES)?.unwrap_or_default();
        let Config { rootfs: RootFs { diff_ids } } =
            serde_json::from_slice(&config).map_err(|_| refused("the image's configuration does not read"))?;
        if diff_ids.len() != manifest.layers.len() {
            return Err(refused("the image's configuration is of other layers"));
        }
        for (at, layer) in manifest.layers.iter().enumerate() {
            fetch_blob(&client, layer, &into.join(at.to_string())).await?;
        }
        Ok(Fetched { config, layers: manifest.layers.iter().map(|layer| layer.size).collect(), diff_ids })
    }

    /// The image as the control plane's download route lays it out: the platform's manifest first, which the
    /// release's signature names by `digest`, then the configuration and each layer, every one held to the
    /// digest and size that manifest names while it arrives.
    async fn download(
        &self,
        session: &Session,
        file: &str,
        digest: &str,
        into: &Path,
    ) -> Result<Fetched, MaterialError> {
        blocking({
            let into = into.to_owned();
            move || {
                remove_tree(&into)?;
                private_directory(&into)
            }
        })
        .await?;
        let body = session.control_plane.download(file).await.map_err(from_call)?;
        unpack(TarReader::new(body), digest, into).await
    }
}

/// What the download route sent, unpacked into `into` and held to the manifest digest the release's signature
/// names, then to what that manifest names.
async fn unpack<P: Pieces>(mut tar: TarReader<P>, digest: &str, into: &Path) -> Result<Fetched, MaterialError> {
    let mut named = tar.entry(OCI_MANIFEST).await?;
    if named.size > IMAGE_CONFIG_BYTES {
        return Err(refused("the image's manifest is too large"));
    }
    let (bytes, found) = tar.collect(&mut named).await?;
    if found != digest {
        return Err(refused(format!("the image's manifest is {found}, and the release signed {digest}")));
    }
    let manifest: Manifest =
        serde_json::from_slice(&bytes).map_err(|_| refused("the image's manifest does not read"))?;
    if manifest.layers.len() > IMAGE_LAYERS {
        return Err(refused("the image has too many layers"));
    }
    let total = manifest.layers.iter().try_fold(manifest.config.size, |sum, layer| sum.checked_add(layer.size));
    if total.is_none_or(|bytes| bytes > IMAGE_BYTES) || manifest.config.size > IMAGE_CONFIG_BYTES {
        return Err(refused("the image is too large"));
    }
    let config = into.join("config");
    let mut named = tar.entry("config.json").await?;
    tar.store(&mut named, &manifest.config, &config).await?;
    let config = read_bounded(&config, IMAGE_CONFIG_BYTES)?.unwrap_or_default();
    let Config { rootfs: RootFs { diff_ids } } =
        serde_json::from_slice(&config).map_err(|_| refused("the image's configuration does not read"))?;
    if diff_ids.len() != manifest.layers.len() {
        return Err(refused("the image's configuration is of other layers"));
    }
    for (at, layer) in manifest.layers.iter().enumerate() {
        let mut named = tar.entry(&format!("{at}.tar")).await?;
        tar.store(&mut named, layer, &into.join(at.to_string())).await?;
    }
    Ok(Fetched { config, layers: manifest.layers.iter().map(|layer| layer.size).collect(), diff_ids })
}

impl Images {
    /// The manifest of this platform.
    async fn manifest(&self, client: &AsyncOciClient, digest: &str) -> Result<Manifest, MaterialError> {
        let raw = client.pull_raw_manifest(digest).await.map_err(unread)?;
        let Ok(index) = serde_json::from_slice::<Index>(&raw.bytes) else {
            return serde_json::from_slice(&raw.bytes).map_err(|_| refused("the image's manifest does not read"));
        };
        let of_this = |entry: &&IndexEntry| {
            entry.platform.as_ref().is_some_and(|of| of.os == "linux" && of.architecture == self.architecture)
        };
        let Some(entry) = index.manifests.iter().find(of_this) else {
            return Err(MaterialError::Unsupported(format!("the image is not for linux/{}", self.architecture)));
        };
        let raw = client.pull_raw_manifest(&entry.digest).await.map_err(unread)?;
        serde_json::from_slice(&raw.bytes).map_err(|_| refused("the image's manifest does not read"))
    }

    /// Hands the engine an image as an archive, streamed from what was fetched.
    async fn put(&self, name: &str, directory: &Path, fetched: &Fetched) -> Result<(), MaterialError> {
        let layers: Vec<_> = (0..fetched.layers.len()).map(|at| format!("{at}.tar")).collect();
        let manifest = json!([{ "Config": "config.json", "RepoTags": [name], "Layers": layers }]).to_string();
        let entries = fetched.layers.iter().copied().chain([fetched.config.len() as u64, manifest.len() as u64]);
        let size: u64 = entries.map(|size| 512 + size.next_multiple_of(512)).sum::<u64>() + 1024;
        let (mut sender, body) = Body::channel(Some(size));
        let (directory, layers) = (directory.to_owned(), fetched.layers.clone());
        let config = fetched.config.clone();
        let sending = async move {
            let sent = async {
                send_entry(&mut sender, "config.json", &config).await?;
                for (at, size) in layers.iter().enumerate() {
                    send_file(&mut sender, &format!("{at}.tar"), *size, &directory.join(at.to_string())).await?;
                }
                send_entry(&mut sender, "manifest.json", manifest.as_bytes()).await?;
                sender.send(Bytes::from_static(&[0; 1024])).await;
                Ok::<(), io::Error>(())
            };
            match sent.await {
                Ok(()) => sender.finish().await,
                Err(error) => sender.fail(error).await,
            }
        };
        let loading = self.engine.load("/images/load?quiet=1", body, ENGINE_LOAD_IDLE);
        let ((), answer) = tokio::join!(sending, loading);
        let answer = answer.map_err(from_engine)?;
        // It answers a line for each thing it did, a failure among them.
        for line in answer.split(|byte| *byte == b'\n') {
            let said: Value = serde_json::from_slice(line).unwrap_or_default();
            if let Some(why) = said["error"].as_str() {
                return Err(MaterialError::Unavailable(format!("the engine did not load the image: {why}")));
            }
        }
        Ok(())
    }

    async fn forget(&self, name: &str) -> Result<(), MaterialError> {
        match self.engine.delete(&format!("/images/{}", encoded(name))).await {
            Ok(()) => Ok(()),
            // Gone, or in use by somebody.
            Err(error) if error.is(StatusCode::NOT_FOUND) || error.is(StatusCode::CONFLICT) => Ok(()),
            Err(error) => Err(from_engine(error)),
        }
    }

    /// Removes this agent's names of every image but those of `keep`, and the images nobody else names. The
    /// names an agent installed before gave them go with the rest: nothing keeps them.
    pub async fn retain(&self, keep: &BTreeSet<String>) -> Result<(), EngineError> {
        let (current, legacy) = (self.repository(), self.legacy_repository());
        let of_ours = filters(&json!({ "reference": [current, legacy] }));
        let images: Vec<Value> = self.engine.get(&format!("/images/json?filters={of_ours}")).await?;
        let prefixes = [format!("{current}:"), format!("{legacy}:")];
        for name in images.iter().filter_map(|image| image["RepoTags"].as_array()).flatten().filter_map(Value::as_str) {
            let Some(prefix) = prefixes.iter().find(|prefix| name.starts_with(prefix.as_str())) else { continue };
            if keep.contains(name) {
                continue;
            }
            self.forget(name).await.map_err(|error| EngineError::Unavailable(error.why().to_owned()))?;
            let record = self.directory.join(format!("{}.json", &name[prefix.len()..]));
            let removed = blocking(move || remove_file(&record)).await;
            removed.map_err(|error| EngineError::Unavailable(error.to_string()))?;
        }
        Ok(())
    }
}

struct Fetched {
    config: Vec<u8>,
    layers: Vec<u64>,
    diff_ids: Vec<String>,
}

/// One blob, held to its digest as it arrives and to the size it was said to have.
async fn fetch_blob(client: &AsyncOciClient, of: &Descriptor, into: &Path) -> Result<(), MaterialError> {
    let mut blob = client.open_blob(&of.digest).await.map_err(unread)?;
    let path = into.to_owned();
    let file =
        blocking(move || std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(path))
            .await?;
    let mut file = tokio::fs::File::from_std(file);
    let mut had = 0;
    while let Some(chunk) = blob.chunk().await.map_err(unread)? {
        had += chunk.len() as u64;
        if had > of.size {
            return Err(refused("a blob of the image is larger than it is said to be"));
        }
        file.write_all(&chunk).await?;
    }
    file.flush().await?;
    if had != of.size {
        return Err(refused("a blob of the image is smaller than it is said to be"));
    }
    Ok(())
}

/// A regular file's header.
fn header(name: &str, size: u64) -> Bytes {
    let mut header = vec![0; 512];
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
    let padding = usize::try_from(size.next_multiple_of(512) - size).unwrap_or(0);
    if padding > 0 {
        sender.send(Bytes::from(vec![0; padding])).await;
    }
}

async fn send_entry(sender: &mut BodySender, name: &str, content: &[u8]) -> io::Result<()> {
    let size = content.len() as u64;
    sender.send(header(name, size)).await;
    sender.send(Bytes::copy_from_slice(content)).await;
    pad(sender, size).await;
    Ok(())
}

async fn send_file(sender: &mut BodySender, name: &str, size: u64, path: &Path) -> io::Result<()> {
    const CHUNK: usize = 64 * 1024;
    sender.send(header(name, size)).await;
    let mut file = tokio::fs::File::open(path).await?;
    loop {
        let mut chunk = vec![0; CHUNK];
        let read = file.read(&mut chunk).await?;
        if read == 0 {
            break;
        }
        chunk.truncate(read);
        if !sender.send(Bytes::from(chunk)).await {
            return Ok(());
        }
    }
    pad(sender, size).await;
    Ok(())
}

/// The first entry of what the download route sends: the platform's manifest.
const OCI_MANIFEST: &str = "oci-manifest.json";

fn from_call(error: CallError) -> MaterialError {
    match error {
        CallError::Refused { status, detail, .. } if status < 500 && status != 429 => {
            MaterialError::Refused(format!("the control plane refused the image: {detail}"))
        }
        other => MaterialError::Unavailable(other.to_string()),
    }
}

/// The entry a [`TarReader`] is at: how much of it is left, and the padding after it.
struct Entry {
    size: u64,
    left: u64,
}

/// A ustar archive of regular files, read as it arrives: names of at most 100 bytes, nothing else of a header
/// read but the size and the kind.
struct TarReader<P> {
    body: P,
    held: BytesMut,
}

/// Where the bytes of an archive come from.
trait Pieces {
    async fn piece(&mut self) -> Result<Option<Bytes>, MaterialError>;
}

impl Pieces for IncomingBody {
    async fn piece(&mut self) -> Result<Option<Bytes>, MaterialError> {
        self.chunk().await.map_err(|error| MaterialError::Unavailable(error.message))
    }
}

impl<P: Pieces> TarReader<P> {
    fn new(body: P) -> Self {
        Self { body, held: BytesMut::new() }
    }

    /// At least `wanted` bytes held, or why not.
    async fn fill(&mut self, wanted: usize) -> Result<(), MaterialError> {
        while self.held.len() < wanted {
            match self.body.piece().await? {
                Some(chunk) => self.held.extend_from_slice(&chunk),
                None => return Err(MaterialError::Unavailable("the image ended before it was whole".to_owned())),
            }
        }
        Ok(())
    }

    /// The next entry, which must be `name`.
    async fn entry(&mut self, name: &str) -> Result<Entry, MaterialError> {
        self.fill(512).await?;
        let header = self.held.split_to(512);
        let text = |range: std::ops::Range<usize>| {
            let field = &header[range];
            let end = field.iter().position(|byte| *byte == 0).unwrap_or(field.len());
            String::from_utf8_lossy(&field[..end]).trim().to_owned()
        };
        let said = text(0..100);
        if said != name {
            return Err(refused(format!("the image holds {said:?} where {name} comes")));
        }
        if !matches!(header[156], b'0' | 0) {
            return Err(refused(format!("{name} of the image is no regular file")));
        }
        let size = u64::from_str_radix(&text(124..136), 8).map_err(|_| refused("an entry of the image has no size"))?;
        Ok(Entry { size, left: size })
    }

    /// The next piece of an entry, `None` once it is whole and its padding gone.
    async fn piece(&mut self, entry: &mut Entry) -> Result<Option<BytesMut>, MaterialError> {
        if entry.left == 0 {
            return Ok(None);
        }
        if self.held.is_empty() {
            self.fill(1).await?;
        }
        let take = self.held.len().min(usize::try_from(entry.left).unwrap_or(usize::MAX));
        entry.left -= take as u64;
        let piece = self.held.split_to(take);
        if entry.left == 0 {
            let padding = usize::try_from(entry.size.next_multiple_of(512) - entry.size).unwrap_or(0);
            self.fill(padding).await?;
            drop(self.held.split_to(padding));
        }
        Ok(Some(piece))
    }

    /// What an entry holds and the SHA-256 of it, `sha256:<hex>`.
    async fn collect(&mut self, entry: &mut Entry) -> Result<(Vec<u8>, String), MaterialError> {
        let (mut bytes, mut context) = (Vec::new(), Context::new(&SHA256));
        while let Some(piece) = self.piece(entry).await? {
            context.update(&piece);
            bytes.extend_from_slice(&piece);
        }
        Ok((bytes, hex_digest(context)))
    }

    /// An entry written to `path`, held to the size and the digest of `of` as it arrives.
    async fn store(&mut self, entry: &mut Entry, of: &Descriptor, path: &Path) -> Result<(), MaterialError> {
        if entry.size != of.size {
            return Err(refused("a blob of the image is not the size it is said to be"));
        }
        let path = path.to_owned();
        let file = blocking(move || {
            std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(path)
        })
        .await?;
        let mut file = tokio::fs::File::from_std(file);
        let mut context = Context::new(&SHA256);
        while let Some(piece) = self.piece(entry).await? {
            context.update(&piece);
            file.write_all(&piece).await?;
        }
        file.flush().await?;
        let found = hex_digest(context);
        if found != of.digest {
            return Err(refused(format!("a blob of the image is {found}, and its manifest names {}", of.digest)));
        }
        Ok(())
    }
}

fn hex_digest(context: Context) -> String {
    let digest = context.finish();
    let hex: String = digest.as_ref().iter().map(|byte| format!("{byte:02x}")).collect();
    format!("sha256:{hex}")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An archive's bytes handed over a few at a time.
    struct Chunked(std::collections::VecDeque<Bytes>);

    impl Pieces for Chunked {
        async fn piece(&mut self) -> Result<Option<Bytes>, MaterialError> {
            Ok(self.0.pop_front())
        }
    }

    fn digest_of(bytes: &[u8]) -> String {
        let mut context = Context::new(&SHA256);
        context.update(bytes);
        hex_digest(context)
    }

    fn archive(entries: &[(&str, &[u8])]) -> Chunked {
        let mut bytes = Vec::new();
        for (name, content) in entries {
            bytes.extend_from_slice(&header(name, content.len() as u64));
            bytes.extend_from_slice(content);
            bytes.resize(bytes.len().next_multiple_of(512), 0);
        }
        bytes.extend_from_slice(&[0; 1024]);
        Chunked(bytes.chunks(333).map(Bytes::copy_from_slice).collect())
    }

    /// What the download route sends for a one-layer image, and the digest its release signs.
    fn image(layer: &[u8]) -> (Vec<(&'static str, Vec<u8>)>, String) {
        let config = json!({ "rootfs": { "type": "layers", "diff_ids": [digest_of(b"unpacked")] } }).to_string();
        let manifest = json!({
            "config": { "digest": digest_of(config.as_bytes()), "size": config.len() },
            "layers": [{ "digest": digest_of(layer), "size": layer.len() }],
        })
        .to_string();
        let signed = digest_of(manifest.as_bytes());
        let entries = vec![
            (OCI_MANIFEST, manifest.into_bytes()),
            ("config.json", config.into_bytes()),
            ("0.tar", layer.to_vec()),
            ("manifest.json", b"[]".to_vec()),
        ];
        (entries, signed)
    }

    async fn unpacked(entries: &[(&str, Vec<u8>)], signed: &str) -> (Result<Fetched, MaterialError>, tempfile::TempDir) {
        let directory = tempfile::tempdir().unwrap();
        let entries: Vec<(&str, &[u8])> = entries.iter().map(|(name, bytes)| (*name, bytes.as_slice())).collect();
        (unpack(TarReader::new(archive(&entries)), signed, directory.path()).await, directory)
    }

    #[tokio::test]
    async fn an_image_is_taken_only_as_the_release_signed_it() {
        let layer = vec![7_u8; 1300];
        let (entries, signed) = image(&layer);
        let (fetched, directory) = unpacked(&entries, &signed).await;
        let fetched = fetched.unwrap_or_else(|why| panic!("{}", why.why()));
        assert_eq!((fetched.layers, fetched.diff_ids), (vec![1300], vec![digest_of(b"unpacked")]));
        assert_eq!(std::fs::read(directory.path().join("0")).unwrap(), layer);

        // Another manifest than the one signed, whoever made it.
        let (other, _) = image(b"another layer");
        let (refused, _) = unpacked(&other, &signed).await;
        assert!(matches!(refused, Err(MaterialError::Refused(why)) if why.contains("the release signed")));

        // A layer that is not the one the signed manifest names.
        let mut altered = entries.clone();
        altered[2].1[0] = 8;
        let (refused, _) = unpacked(&altered, &signed).await;
        assert!(matches!(refused, Err(MaterialError::Refused(why)) if why.contains("its manifest names")));

        // An archive that ends before its layers do is no image.
        let (cut, _) = unpacked(&entries[..2], &signed).await;
        assert!(matches!(cut, Err(MaterialError::Refused(why)) if why.contains("where 0.tar comes")));
    }
}
