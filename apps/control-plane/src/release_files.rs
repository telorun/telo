//! The control plane's own release on its machine: fetched, verified by the installed build, laid down as
//! `releases/<version>/` below the install directory, and made current by one rename. The host command runs
//! these in a one-shot container of the installed image. No Node twin.

use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::os::unix::fs::{symlink, PermissionsExt};
use std::path::{Path, PathBuf};

use serde_json::Value;
use telorun_http_transport::HttpClient;
use telorun_oci_client::{AsyncOciClient, OciError};
use telorun_release_signature::{
    check_release_file, compare_semver, current_release_keys, decide_version, is_semver, serialize_envelope,
    verify_release, CurrentReleaseKeysOptions, EnvelopeInput, ReleasePayload, ReleaseProduct, ReleaseSignatureError,
    VerifyReleaseOptions, RELEASE_KEYS_PAYLOAD_TYPE, RELEASE_PAYLOAD_TYPE,
};

use crate::bounds::{BUNDLE_DOCUMENT_BYTES, ENVELOPE_BYTES, RELEASE_FILE_BYTES};
use crate::certificate_authority::write;
use crate::config::Config;
use crate::error::StartRefusal;
use crate::outbound::{network_egress, tls};
use crate::random::random_hex;
use crate::VERSION;

pub const RELEASES_REGISTRY: &str = "ghcr.io";
pub const RELEASES_REPOSITORY: &str = "telorun/releases/control-plane";
/// What a release is published as, its manifest's `artifactType`.
pub const RELEASE_ARTIFACT_TYPE: &str = "application/vnd.telo.release.v1+json";
/// The annotation naming a file's layer, as `oras` writes it.
pub const TITLE_ANNOTATION: &str = "org.opencontainers.image.title";
/// The files of a release laid down beside its two envelopes, with their modes: the Compose file, the host
/// command, and the notices of the upstream images the release pins.
pub const LAID_DOWN: [(&str, u32); 3] =
    [("compose.yaml", 0o644), ("telo-control-plane", 0o755), ("THIRD_PARTY_NOTICES", 0o644)];
pub const RELEASE_ENVELOPE: &str = "release.dsse.json";
pub const KEYS_ENVELOPE: &str = "release-keys.dsse.json";
const RELEASES: &str = "releases";
const CURRENT: &str = "current";
/// Releases kept laid down besides the current one: the newest.
const KEPT_RELEASES: usize = 2;

/// A release as it is published: its two envelopes and the files it lays down, not yet verified.
#[derive(Debug, Default)]
pub struct Published {
    pub release: Option<String>,
    pub keys: Option<String>,
    pub files: BTreeMap<String, Vec<u8>>,
}

/// What a fetch did: the version now in `releases/`, and the images it names.
#[derive(Debug, PartialEq, Eq)]
pub struct Fetched {
    pub version: String,
    /// `<repository>@<digest>`; empty where nothing newer was found.
    pub images: Vec<String>,
}

fn refused(error: ReleaseSignatureError) -> StartRefusal {
    StartRefusal::new(error.code.as_str(), error.message)
}

fn unwritable(path: &Path) -> impl Fn(io::Error) -> StartRefusal + '_ {
    move |error| StartRefusal::other(format!("{}: {error}", path.display()))
}

/// The keys envelope the installed release carries, which a release must be signed under or above.
fn accepted_keys(into: &Path) -> Result<Option<String>, StartRefusal> {
    let file = into.join(CURRENT).join(KEYS_ENVELOPE);
    match fs::read_to_string(&file) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(unwritable(&file)(error)),
    }
}

/// Verifies `published` as release `version` of the control plane and writes `releases/<version>/` whole. A
/// directory that is there already was written whole before, and is left as it is.
pub fn lay_down(into: &Path, version: &str, published: Published) -> Result<Fetched, StartRefusal> {
    decide_version(Some(VERSION), version).map_err(refused)?;
    let release = published.release.ok_or_else(|| {
        StartRefusal::new("release_signature_invalid", format!("what is published as {version} holds no release"))
    })?;
    let accepted = accepted_keys(into)?;
    let keys = current_release_keys(CurrentReleaseKeysOptions {
        attached: published.keys.as_deref().map(EnvelopeInput::Text),
        accepted: accepted.as_deref().map(EnvelopeInput::Text),
        ..CurrentReleaseKeysOptions::default()
    })
    .map_err(refused)?;
    let verified = verify_release(VerifyReleaseOptions {
        keys: &keys,
        release: EnvelopeInput::Text(&release),
        product: ReleaseProduct::ControlPlane,
        version,
    })
    .map_err(refused)?
    .release;
    let mut files = Vec::new();
    for (name, mode) in LAID_DOWN {
        let listed = verified.files.iter().find(|file| file.name == name);
        let listed = listed.ok_or_else(|| {
            StartRefusal::new("release_signature_invalid", format!("release {version} lists no {name}"))
        })?;
        let bytes = published
            .files
            .get(name)
            .ok_or_else(|| StartRefusal::other(format!("{name} of release {version} is not where it is published")))?;
        check_release_file(listed, bytes).map_err(refused)?;
        files.push((name, bytes.as_slice(), mode));
    }
    // The highest keys set known is the one the next release is held to.
    let held_keys = keys.learned.as_ref().map(serialize_envelope).or(published.keys).or(accepted);
    let releases = into.join(RELEASES);
    let directory = releases.join(version);
    if !directory.exists() {
        fs::create_dir_all(&releases).map_err(unwritable(&releases))?;
        let temporary = releases.join(format!(".{version}-{}", random_hex()?));
        let made = || -> io::Result<()> {
            fs::create_dir(&temporary)?;
            fs::set_permissions(&temporary, fs::Permissions::from_mode(0o755))?;
            write(&temporary.join(RELEASE_ENVELOPE), release.as_bytes(), 0o644)?;
            if let Some(keys) = &held_keys {
                write(&temporary.join(KEYS_ENVELOPE), keys.as_bytes(), 0o644)?;
            }
            for (name, bytes, mode) in &files {
                write(&temporary.join(name), bytes, *mode)?;
            }
            fs::rename(&temporary, &directory)
        };
        if let Err(error) = made() {
            let _ = fs::remove_dir_all(&temporary);
            return Err(unwritable(&directory)(error));
        }
    }
    Ok(Fetched { version: version.to_owned(), images: images(&verified) })
}

fn images(release: &ReleasePayload) -> Vec<String> {
    release.images.iter().map(|image| format!("{}@{}", image.repository, image.digest)).collect()
}

/// Points `current` at `releases/<version>` by a rename, and keeps of the others the newest, so that the release
/// before an upgrade stays to be put back. Answers the release current was before.
pub fn activate(into: &Path, version: &str) -> Result<Option<String>, StartRefusal> {
    if !is_semver(version) {
        return Err(StartRefusal::other(format!("{version} is no version")));
    }
    let releases = into.join(RELEASES);
    let directory = releases.join(version);
    for (name, _) in LAID_DOWN {
        if !directory.join(name).is_file() {
            return Err(StartRefusal::other(format!(
                "release {version} is not laid down in {}; fetch it first",
                releases.display()
            )));
        }
    }
    let current = into.join(CURRENT);
    let before = fs::read_link(&current).ok().and_then(|target| Some(target.file_name()?.to_str()?.to_owned()));
    let temporary = into.join(format!(".{CURRENT}-{}", random_hex()?));
    symlink(Path::new(RELEASES).join(version), &temporary).map_err(unwritable(&temporary))?;
    if let Err(error) = fs::rename(&temporary, &current) {
        let _ = fs::remove_file(&temporary);
        return Err(unwritable(&current)(error));
    }
    let mut laid = Vec::new();
    for entry in fs::read_dir(&releases).map_err(unwritable(&releases))? {
        let entry = entry.map_err(unwritable(&releases))?;
        laid.push(entry.file_name().to_string_lossy().into_owned());
    }
    // Newest first; a directory that is no version is what a fetch left unfinished.
    laid.sort_by(|a, b| compare_semver(b, a).unwrap_or_else(|| is_semver(b).cmp(&is_semver(a))));
    let kept: Vec<&String> = laid.iter().filter(|name| is_semver(name)).take(KEPT_RELEASES).collect();
    for name in &laid {
        if name != version && !kept.contains(&name) {
            let path = releases.join(name);
            fs::remove_dir_all(&path).map_err(unwritable(&path))?;
        }
    }
    Ok(before)
}

/// Removes what the install laid down in `into`, and with `state` everything the control plane kept: the
/// directories themselves stay, since they are what the container was given.
pub fn remove(into: &Path, state: Option<&Path>) -> Result<(), StartRefusal> {
    for directory in [Some(into), state].into_iter().flatten() {
        let entries = match fs::read_dir(directory) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(unwritable(directory)(error)),
        };
        for entry in entries {
            let path = entry.map_err(unwritable(directory))?.path();
            let removed = match fs::symlink_metadata(&path) {
                Ok(found) if found.is_dir() => fs::remove_dir_all(&path),
                _ => fs::remove_file(&path),
            };
            removed.map_err(unwritable(&path))?;
        }
    }
    Ok(())
}

/// The newest final version among `tags` above the running one.
pub fn newest_final(tags: &[String]) -> Option<String> {
    let finals = tags.iter().filter(|tag| is_semver(tag) && !tag.contains('-') && !tag.contains('+'));
    let above = finals.filter(|tag| compare_semver(tag, VERSION) == Some(Ordering::Greater));
    above.max_by(|a, b| compare_semver(a, b).unwrap_or(Ordering::Equal)).cloned()
}

/// What `--bundle` and `--version` ask for.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct FetchArguments {
    pub bundle: Option<PathBuf>,
    pub version: Option<String>,
    pub into: PathBuf,
}

/// `release fetch`: prints `version <Y>`, then an `image` line per image of a release laid down.
pub async fn fetch(config: &Config, asked: FetchArguments) -> Result<(), StartRefusal> {
    let fetched = match &asked.bundle {
        Some(bundle) => {
            let (version, published) = from_bundle(bundle)?;
            if asked.version.as_ref().is_some_and(|wanted| *wanted != version) {
                return Err(StartRefusal::other(format!("{} holds release {version}", bundle.display())));
            }
            lay_down(&asked.into, &version, published)?
        }
        None => {
            let http = HttpClient::tcp(Some(tls(config.certificates.as_deref())?), network_egress());
            let client = AsyncOciClient::new(http, RELEASES_REGISTRY, RELEASES_REPOSITORY);
            let version = match &asked.version {
                Some(version) => Some(version.clone()),
                None => newest_final(&client.list_tags().await.map_err(not_obtained)?),
            };
            match version {
                None => Fetched { version: VERSION.to_owned(), images: Vec::new() },
                Some(version) => {
                    let published = from_registry(&client, &version).await?;
                    lay_down(&asked.into, &version, published)?
                }
            }
        }
    };
    println!("version {}", fetched.version);
    for image in fetched.images {
        println!("image {image}");
    }
    Ok(())
}

fn not_obtained(error: OciError) -> StartRefusal {
    StartRefusal::other(format!(
        "the release cannot be obtained from {RELEASES_REGISTRY}/{RELEASES_REPOSITORY}: {}",
        error.message
    ))
}

/// The layers of a release artifact: each envelope, by what it says it is, and each file laid down, by its title.
fn sort_layers(manifest: &Value) -> Vec<(Layer, String)> {
    let mut wanted = Vec::new();
    for (at, layer) in manifest["layers"].as_array().into_iter().flatten().enumerate() {
        let Some(digest) = layer["digest"].as_str() else { continue };
        let title = layer["annotations"][TITLE_ANNOTATION].as_str();
        let kind = match title {
            Some(title) if LAID_DOWN.iter().any(|(name, _)| *name == title) => Layer::File(title.to_owned()),
            _ if at < 2 => Layer::Envelope,
            _ => continue,
        };
        wanted.push((kind, digest.to_owned()));
    }
    wanted
}

#[derive(Debug, PartialEq, Eq)]
enum Layer {
    Envelope,
    File(String),
}

fn place(published: &mut Published, layer: Layer, bytes: Vec<u8>) {
    match layer {
        Layer::File(name) => {
            published.files.insert(name, bytes);
        }
        Layer::Envelope => {
            let text = String::from_utf8(bytes).unwrap_or_default();
            let said: Value = serde_json::from_str(&text).unwrap_or_default();
            match said["payloadType"].as_str() {
                Some(RELEASE_PAYLOAD_TYPE) => published.release = Some(text),
                Some(RELEASE_KEYS_PAYLOAD_TYPE) => published.keys = Some(text),
                _ => {}
            }
        }
    }
}

fn bound_of(layer: &Layer) -> usize {
    match layer {
        Layer::Envelope => ENVELOPE_BYTES,
        Layer::File(_) => RELEASE_FILE_BYTES,
    }
}

async fn from_registry(client: &AsyncOciClient, version: &str) -> Result<Published, StartRefusal> {
    let raw = client.pull_raw_manifest(version).await.map_err(not_obtained)?;
    let manifest: Value = serde_json::from_slice(&raw.bytes).unwrap_or_default();
    let mut published = Published::default();
    for (layer, digest) in sort_layers(&manifest) {
        let bound = bound_of(&layer);
        let mut blob = client.open_blob(&digest).await.map_err(not_obtained)?;
        let mut bytes = Vec::new();
        while let Some(chunk) = blob.chunk().await.map_err(not_obtained)? {
            bytes.extend_from_slice(&chunk);
            if bytes.len() > bound {
                return Err(StartRefusal::other(format!("a layer of release {version} is larger than {bound} bytes")));
            }
        }
        place(&mut published, layer, bytes);
    }
    Ok(published)
}

/// A plain tar of an OCI image layout, read by seeking: what the bundle holds is far larger than what is read.
struct Bundle {
    file: File,
    entries: HashMap<String, (u64, u64)>,
}

const BLOCK: u64 = 512;

fn octal(field: &[u8]) -> Option<u64> {
    let text = std::str::from_utf8(field).ok()?;
    let text = text.trim_matches(|c: char| c == '\0' || c == ' ');
    if text.is_empty() {
        return Some(0);
    }
    u64::from_str_radix(text, 8).ok()
}

fn text_of(field: &[u8]) -> String {
    let end = field.iter().position(|byte| *byte == 0).unwrap_or(field.len());
    String::from_utf8_lossy(&field[..end]).into_owned()
}

impl Bundle {
    fn open(path: &Path) -> io::Result<Self> {
        let mut file = File::open(path)?;
        let mut entries = HashMap::new();
        let mut header = [0u8; BLOCK as usize];
        let mut at = 0u64;
        loop {
            file.seek(SeekFrom::Start(at))?;
            if file.read_exact(&mut header).is_err() || header.iter().all(|byte| *byte == 0) {
                break;
            }
            let size = octal(&header[124..136]).ok_or_else(|| io::Error::other("a tar header does not read"))?;
            let mut name = text_of(&header[0..100]);
            if &header[257..262] == b"ustar" {
                let prefix = text_of(&header[345..500]);
                if !prefix.is_empty() {
                    name = format!("{prefix}/{name}");
                }
            }
            let start = at + BLOCK;
            if matches!(header[156], b'0' | 0) {
                entries.insert(name.trim_start_matches("./").to_owned(), (start, size));
            }
            at = start + size.div_ceil(BLOCK) * BLOCK;
        }
        Ok(Self { file, entries })
    }

    fn read(&mut self, name: &str, bound: usize) -> io::Result<Vec<u8>> {
        let (start, size) = *self.entries.get(name).ok_or_else(|| io::Error::other(format!("it holds no {name}")))?;
        if size > bound as u64 {
            return Err(io::Error::other(format!("{name} is larger than {bound} bytes")));
        }
        self.file.seek(SeekFrom::Start(start))?;
        let mut bytes = vec![0; size as usize];
        self.file.read_exact(&mut bytes)?;
        Ok(bytes)
    }

    fn blob(&mut self, digest: &str, bound: usize) -> io::Result<Vec<u8>> {
        let hex = digest.strip_prefix("sha256:").ok_or_else(|| io::Error::other(format!("{digest} is no sha256")))?;
        let bytes = self.read(&format!("blobs/sha256/{hex}"), bound)?;
        let found = crate::random::hex(aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, &bytes).as_ref());
        if found != hex {
            return Err(io::Error::other(format!("the blob {digest} does not hold what its digest says")));
        }
        Ok(bytes)
    }
}

/// The control plane's release a bundle holds: the manifest of the layout's index whose `artifactType` is a
/// release's, and the version its signed payload says.
pub fn from_bundle(path: &Path) -> Result<(String, Published), StartRefusal> {
    let failed = |error: io::Error| StartRefusal::other(format!("{} is no bundle: {error}", path.display()));
    let mut bundle = Bundle::open(path).map_err(failed)?;
    let index: Value = serde_json::from_slice(&bundle.read("index.json", BUNDLE_DOCUMENT_BYTES).map_err(failed)?)
        .map_err(|_| failed(io::Error::other("its index.json does not read")))?;
    for listed in index["manifests"].as_array().into_iter().flatten() {
        let Some(digest) = listed["digest"].as_str() else { continue };
        let manifest = bundle.blob(digest, BUNDLE_DOCUMENT_BYTES).map_err(failed)?;
        let manifest: Value = serde_json::from_slice(&manifest).unwrap_or_default();
        if manifest["artifactType"] != RELEASE_ARTIFACT_TYPE {
            continue;
        }
        let mut published = Published::default();
        for (layer, digest) in sort_layers(&manifest) {
            let bytes = bundle.blob(&digest, bound_of(&layer)).map_err(failed)?;
            place(&mut published, layer, bytes);
        }
        let said = published.release.as_deref().and_then(|text| {
            let envelope: Value = serde_json::from_str(text).ok()?;
            let payload =
                telorun_release_signature::decode_base64_url(envelope["payload"].as_str()?, "the payload").ok()?;
            serde_json::from_slice::<Value>(&payload).ok()
        });
        let Some(said) = said else { continue };
        if said["product"] != ReleaseProduct::ControlPlane.as_str() {
            continue;
        }
        let version = said["version"].as_str().unwrap_or_default().to_owned();
        return Ok((version, published));
    }
    Err(failed(io::Error::other("it holds no release of the control plane")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_final_above_the_running_version_is_newer() {
        let above = |minor: u64| format!("{}.{minor}.0", VERSION.split('.').next().unwrap());
        let next = above(99);
        let tags =
            vec![VERSION.to_owned(), "0.0.1".to_owned(), format!("{next}-rc.1"), next.clone(), "latest".to_owned()];
        assert_eq!(newest_final(&tags), Some(next));
        assert_eq!(newest_final(&[VERSION.to_owned(), "nonsense".to_owned()]), None);
    }

    #[test]
    fn a_release_s_layers_are_its_two_envelopes_and_the_files_it_lays_down() {
        let manifest = serde_json::json!({ "layers": [
            { "digest": "sha256:a" },
            { "digest": "sha256:b" },
            { "digest": "sha256:c", "annotations": { TITLE_ANNOTATION: "control-plane.sh" } },
            { "digest": "sha256:d", "annotations": { TITLE_ANNOTATION: "compose.yaml" } },
            { "digest": "sha256:e", "annotations": { TITLE_ANNOTATION: "telo-control-plane" } },
            { "digest": "sha256:f" },
            { "digest": "sha256:g", "annotations": { TITLE_ANNOTATION: "THIRD_PARTY_NOTICES" } },
        ]});
        let sorted = sort_layers(&manifest);
        let sorted: Vec<(&Layer, &str)> = sorted.iter().map(|(layer, digest)| (layer, digest.as_str())).collect();
        let (compose, wrapper) = (Layer::File("compose.yaml".into()), Layer::File("telo-control-plane".into()));
        let notices = Layer::File("THIRD_PARTY_NOTICES".into());
        assert_eq!(
            sorted,
            [
                (&Layer::Envelope, "sha256:a"),
                (&Layer::Envelope, "sha256:b"),
                (&compose, "sha256:d"),
                (&wrapper, "sha256:e"),
                (&notices, "sha256:g")
            ]
        );
    }
}
