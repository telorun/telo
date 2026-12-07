use std::collections::HashSet;

use serde_json::{Map, Value};

use crate::errors::{invalid, ReleaseSignatureError};
use crate::keys::key_id_of;
use crate::semver::is_semver;

pub const RELEASE_PAYLOAD_TYPE: &str = "application/vnd.telo.release.v1+json";
pub const RELEASE_KEYS_PAYLOAD_TYPE: &str = "application/vnd.telo.release-keys.v1+json";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReleaseProduct {
    Telo,
    ControlPlane,
}

impl ReleaseProduct {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Telo => "telo",
            Self::ControlPlane => "control-plane",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageRole {
    Runtime,
    ControlPlane,
    DeployAgent,
    /// An upstream image, unmodified, as [`AcmeClient`](Self::AcmeClient) is; the others are Telo's own.
    DeployProxy,
    AcmeClient,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseImagePlatform {
    pub os: String,
    pub arch: String,
    /// `None` where the platform has none.
    pub libc: Option<String>,
    pub abi: Option<String>,
    /// The platform manifest's digest, `sha256:<hex>`.
    pub digest: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseImage {
    pub role: ImageRole,
    pub repository: String,
    pub tag: String,
    /// The index digest, `sha256:<hex>`.
    pub digest: String,
    pub platforms: Vec<ReleaseImagePlatform>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseFile {
    pub name: String,
    pub role: String,
    /// OCI / GOOS vocabulary.
    pub os: Option<String>,
    pub arch: Option<String>,
    /// `Some` exactly with `os`; the inner `None` is a file that runs on any C library
    /// (static, macOS, Windows), `Some(Some("gnu" | "musl"))` one that needs it.
    pub libc: Option<Option<String>>,
    pub bytes: u64,
    /// Lowercase hex.
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseContracts {
    pub deploy: Vec<u64>,
}

/// The payload of `release.dsse.json`, a generation 1 payload normalised into this model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleasePayload {
    pub product: ReleaseProduct,
    pub version: String,
    /// RFC 3339.
    pub published_at: String,
    pub images: Vec<ReleaseImage>,
    pub files: Vec<ReleaseFile>,
    /// Product `telo`: the deploy contract generations its CLI speaks.
    pub contracts: Option<ReleaseContracts>,
    /// Product `control-plane`: the agent generations it serves.
    pub agent_generations: Option<Vec<u64>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseKey {
    pub keyid: String,
    /// Unpadded base64url of the raw 32-byte key.
    pub public_key: String,
}

/// A key of the keys payload: **open** without `releases`, **closed** with it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListedReleaseKey {
    pub keyid: String,
    pub public_key: String,
    /// The payload digests (`sha256:<hex>`) of exactly the releases a key that stopped signing vouches for.
    pub releases: Option<Vec<String>>,
}

/// The payload of `release-keys.dsse.json`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseKeysPayload {
    /// Only grows.
    pub version: u64,
    pub keys: Vec<ListedReleaseKey>,
}

type Checked<T> = Result<T, ReleaseSignatureError>;
type Object = Map<String, Value>;

pub(crate) fn quoted(text: &str) -> String {
    Value::from(text).to_string()
}

fn object<'a>(value: Option<&'a Value>, place: &str) -> Checked<&'a Object> {
    value.and_then(Value::as_object).ok_or_else(|| invalid(format!("{place} must be an object.")))
}

fn string<'a>(value: Option<&'a Value>, place: &str) -> Checked<&'a str> {
    value
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .ok_or_else(|| invalid(format!("{place} must be a non-empty string.")))
}

fn owned(value: Option<&Value>, place: &str) -> Checked<String> {
    string(value, place).map(str::to_owned)
}

fn optional_string(value: Option<&Value>, place: &str) -> Checked<Option<String>> {
    value.map(|_| owned(value, place)).transpose()
}

fn list<'a>(value: Option<&'a Value>, place: &str) -> Checked<&'a [Value]> {
    value
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .ok_or_else(|| invalid(format!("{place} must be a list.")))
}

/// Each item of a list, read with its place.
fn each<T>(
    value: Option<&Value>,
    place: &str,
    read: impl Fn(&Value, &str) -> Checked<T>,
) -> Checked<Vec<T>> {
    list(value, place)?.iter().enumerate().map(|(i, item)| read(item, &format!("{place}[{i}]"))).collect()
}

/// A JSON number JavaScript holds as an exact non-negative integer.
pub(crate) fn safe_integer(value: Option<&Value>) -> Option<u64> {
    const MAX: u64 = (1 << 53) - 1;
    let value = value?;
    let whole = value.as_u64().or_else(|| {
        let number = value.as_f64()?;
        (number.fract() == 0.0 && (0.0..=MAX as f64).contains(&number)).then_some(number as u64)
    })?;
    (whole <= MAX).then_some(whole)
}

fn lowercase_hex(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn digest(value: Option<&Value>, place: &str) -> Checked<String> {
    let text = string(value, place)?;
    if !text.strip_prefix("sha256:").is_some_and(lowercase_hex) {
        return Err(invalid(format!("{place} must be sha256:<64 lowercase hex>.")));
    }
    Ok(text.to_owned())
}

fn generations(value: Option<&Value>, place: &str) -> Checked<Vec<u64>> {
    let items: Option<Vec<u64>> = list(value, place)?
        .iter()
        .map(|item| safe_integer(Some(item)).filter(|generation| *generation >= 1))
        .collect();
    items
        .filter(|items| !items.is_empty())
        .ok_or_else(|| invalid(format!("{place} must be a non-empty list of positive integers.")))
}

pub fn validate_release_payload(value: &Value) -> Checked<ReleasePayload> {
    let payload = object(Some(value), "The release payload")?;
    let generation = match safe_integer(payload.get("release")) {
        Some(generation @ (1 | 2)) => generation,
        _ => {
            let given = payload.get("release").map_or("undefined".to_owned(), Value::to_string);
            return Err(invalid(format!("The release payload's generation {given} is not 1 or 2.")));
        }
    };
    let product = match string(payload.get("product"), "product")? {
        "telo" => ReleaseProduct::Telo,
        "control-plane" => ReleaseProduct::ControlPlane,
        other => return Err(invalid(format!("product {} is not telo or control-plane.", quoted(other)))),
    };
    let version = owned(payload.get("version"), "version")?;
    if !is_semver(&version) {
        return Err(invalid(format!("version {} is not a SemVer version.", quoted(&version))));
    }
    let published_at = owned(payload.get("publishedAt"), "publishedAt")?;
    if !is_timestamp(&published_at) {
        return Err(invalid("publishedAt is not an RFC 3339 timestamp."));
    }
    let images = each(payload.get("images"), "images", image)?;
    let files = each(payload.get("files"), "files", |raw, place| file(raw, place, generation, &version))?;
    let mut names = HashSet::new();
    if let Some(file) = files.iter().find(|file| !names.insert(file.name.as_str())) {
        return Err(invalid(format!("files lists {} twice.", quoted(&file.name))));
    }
    let (mut contracts, mut agent_generations) = (None, None);
    match product {
        ReleaseProduct::Telo => {
            let given = object(payload.get("contracts"), "contracts")?;
            contracts = Some(ReleaseContracts { deploy: generations(given.get("deploy"), "contracts.deploy")? });
        }
        ReleaseProduct::ControlPlane => {
            agent_generations = Some(generations(payload.get("agentGenerations"), "agentGenerations")?);
        }
    }
    Ok(ReleasePayload { product, version, published_at, images, files, contracts, agent_generations })
}

fn image(raw: &Value, place: &str) -> Checked<ReleaseImage> {
    let image = object(Some(raw), place)?;
    let role = match string(image.get("role"), &format!("{place}.role"))? {
        "runtime" => ImageRole::Runtime,
        "control-plane" => ImageRole::ControlPlane,
        "deploy-agent" => ImageRole::DeployAgent,
        "deploy-proxy" => ImageRole::DeployProxy,
        "acme-client" => ImageRole::AcmeClient,
        other => return Err(invalid(format!("{place}.role {} is unknown.", quoted(other)))),
    };
    let platforms = each(image.get("platforms"), &format!("{place}.platforms"), platform)?;
    Ok(ReleaseImage {
        role,
        repository: owned(image.get("repository"), &format!("{place}.repository"))?,
        tag: owned(image.get("tag"), &format!("{place}.tag"))?,
        digest: digest(image.get("digest"), &format!("{place}.digest"))?,
        platforms,
    })
}

fn platform(raw: &Value, place: &str) -> Checked<ReleaseImagePlatform> {
    let platform = object(Some(raw), place)?;
    let libc = match platform.get("libc") {
        Some(Value::Null) => None,
        Some(Value::String(libc)) if !libc.is_empty() => Some(libc.clone()),
        _ => return Err(invalid(format!("{place}.libc must be a string or null."))),
    };
    let abi = optional_string(platform.get("abi"), &format!("{place}.abi"))?;
    Ok(ReleaseImagePlatform {
        os: owned(platform.get("os"), &format!("{place}.os"))?,
        arch: owned(platform.get("arch"), &format!("{place}.arch"))?,
        libc,
        abi,
        digest: digest(platform.get("digest"), &format!("{place}.digest"))?,
    })
}

const FILE_OS: &[&str] = &[
    "aix", "android", "darwin", "dragonfly", "freebsd", "illumos", "ios", "js", "linux", "netbsd", "openbsd", "plan9", "solaris", "wasip1",
    "windows",
];
const FILE_ARCH: &[&str] = &[
    "386", "amd64", "arm", "arm64", "loong64", "mips", "mips64", "mips64le", "mipsle", "ppc64", "ppc64le", "riscv64", "s390x", "wasm",
];

/// The frozen reading of a generation 1 file: its `libc` follows from the documented asset grammar
/// `telo-<version>-<os>-<arch>[-<libc>].(tar.gz|zip)`, matched exactly and only for a role `cli` linux
/// file (no suffix is `gnu`); every other file with an `os` has none (`null`). `x64` is `amd64`.
fn generation_one_libc(name: &str, role: &str, os: &str, arch: Option<&str>, version: &str) -> Option<String> {
    if role != "cli" || os != "linux" {
        return None;
    }
    let rest = name.strip_prefix("telo-")?.strip_prefix(version)?.strip_prefix("-linux-")?.strip_prefix(arch?)?;
    let rest = rest.strip_suffix(".tar.gz").or_else(|| rest.strip_suffix(".zip"))?;
    match rest {
        "" | "-gnu" => Some("gnu".to_owned()),
        "-musl" => Some("musl".to_owned()),
        _ => None,
    }
}

fn file(raw: &Value, place: &str, generation: u64, version: &str) -> Checked<ReleaseFile> {
    let file = object(Some(raw), place)?;
    let sha256 = owned(file.get("sha256"), &format!("{place}.sha256"))?;
    if !lowercase_hex(&sha256) {
        return Err(invalid(format!("{place}.sha256 must be 64 lowercase hex characters.")));
    }
    let bytes = safe_integer(file.get("bytes"))
        .ok_or_else(|| invalid(format!("{place}.bytes must be a non-negative integer.")))?;
    let name = owned(file.get("name"), &format!("{place}.name"))?;
    if name.contains(['/', '\\']) || name == "." || name == ".." {
        return Err(invalid(format!("{place}.name must be a plain file name.")));
    }
    let os = optional_string(file.get("os"), &format!("{place}.os"))?;
    let mut arch = optional_string(file.get("arch"), &format!("{place}.arch"))?;
    let role = owned(file.get("role"), &format!("{place}.role"))?;
    let libc = if generation == 1 {
        let libc = os.as_deref().map(|os| generation_one_libc(&name, &role, os, arch.as_deref(), version));
        if arch.as_deref() == Some("x64") {
            arch = Some("amd64".to_owned());
        }
        libc
    } else {
        if let Some(os) = os.as_deref().filter(|os| !FILE_OS.contains(os)) {
            return Err(invalid(format!("{place}.os {} is not an OCI / GOOS operating system.", quoted(os))));
        }
        if let Some(arch) = arch.as_deref().filter(|arch| !FILE_ARCH.contains(arch)) {
            return Err(invalid(format!("{place}.arch {} is not an OCI / GOOS architecture.", quoted(arch))));
        }
        if os.is_some() != file.contains_key("libc") {
            return Err(invalid(format!("{place}.libc must be present exactly when os is.")));
        }
        match file.get("libc") {
            None => None,
            Some(Value::Null) => Some(None),
            Some(Value::String(libc)) if matches!(libc.as_str(), "gnu" | "musl") => Some(Some(libc.clone())),
            Some(_) => return Err(invalid(format!("{place}.libc must be gnu, musl or null."))),
        }
    };
    Ok(ReleaseFile { name, os, arch, libc, role, bytes, sha256 })
}

/// `<date>T<time>[.<fraction>](Z|±hh:mm)` whose every field is in range: what Node's check and its
/// `Date.parse` accept together, where a day is at most 31 in any month and the hour 24 is midnight.
fn is_timestamp(text: &str) -> bool {
    let bytes = text.as_bytes();
    let Some((stamp, rest)) = bytes.split_at_checked(19) else { return false };
    let number = |bytes: &[u8]| {
        bytes.iter().try_fold(0u32, |value, byte| {
            byte.is_ascii_digit().then(|| value * 10 + u32::from(byte - b'0'))
        })
    };
    let field = |from: usize, to: usize| number(&stamp[from..to]);
    if [(4, b'-'), (7, b'-'), (10, b'T'), (13, b':'), (16, b':')].iter().any(|(at, byte)| stamp[*at] != *byte) {
        return false;
    }
    let (Some(_), Some(month), Some(day), Some(hour), Some(minute), Some(second)) =
        (field(0, 4), field(5, 7), field(8, 10), field(11, 13), field(14, 16), field(17, 19))
    else {
        return false;
    };
    let (fraction, zone): (&[u8], &[u8]) = match rest {
        [b'.', after @ ..] => {
            let digits = after.iter().take_while(|byte| byte.is_ascii_digit()).count();
            if digits == 0 {
                return false;
            }
            after.split_at(digits)
        }
        _ => (&[], rest),
    };
    let zone = match zone {
        b"Z" => true,
        [b'+' | b'-', zone @ ..] if zone.len() == 5 && zone[2] == b':' => {
            matches!((number(&zone[..2]), number(&zone[3..])), (Some(0..=23), Some(0..=59)))
        }
        _ => false,
    };
    // Node reads a fraction to the millisecond.
    let midnight = hour == 24 && minute == 0 && second == 0 && fraction.iter().take(3).all(|digit| *digit == b'0');
    zone && (1..=12).contains(&month) && (1..=31).contains(&day) && (hour <= 23 || midnight) && minute <= 59 && second <= 59
}

/// Closed: a reader that ignored a restriction it does not know would trust too much.
fn closed(value: &Object, members: &[&str], place: &str) -> Checked<()> {
    match value.keys().find(|name| !members.contains(&name.as_str())) {
        None => Ok(()),
        Some(unknown) => Err(invalid(format!("{place} has the unknown member {}.", quoted(unknown)))),
    }
}

pub fn validate_release_keys_payload(value: &Value) -> Checked<ReleaseKeysPayload> {
    const WHERE: &str = "The release-keys payload";
    let payload = object(Some(value), WHERE)?;
    closed(payload, &["version", "keys"], WHERE)?;
    let version = safe_integer(payload.get("version"))
        .filter(|version| *version >= 1)
        .ok_or_else(|| invalid("version must be a positive integer."))?;
    let keys = each(payload.get("keys"), "keys", listed_key)?;
    if keys.is_empty() {
        return Err(invalid("keys must list at least one key."));
    }
    let mut listed = HashSet::new();
    if !keys.iter().all(|key| listed.insert(key.keyid.as_str())) {
        return Err(invalid("keys lists a key twice."));
    }
    Ok(ReleaseKeysPayload { version, keys })
}

fn listed_key(raw: &Value, place: &str) -> Checked<ListedReleaseKey> {
    let key = object(Some(raw), place)?;
    closed(key, &["keyid", "publicKey", "releases"], place)?;
    let keyid = owned(key.get("keyid"), &format!("{place}.keyid"))?;
    let public_key = owned(key.get("publicKey"), &format!("{place}.publicKey"))?;
    if key_id_of(&public_key)? != keyid {
        return Err(invalid(format!("{place}.keyid is not the SHA-256 of its public key.")));
    }
    if !key.contains_key("releases") {
        return Ok(ListedReleaseKey { keyid, public_key, releases: None });
    }
    let at = format!("{place}.releases");
    let releases = each(key.get("releases"), &at, |entry, place| digest(Some(entry), place))?;
    if releases.is_empty() {
        return Err(invalid(format!(
            "{at} must list at least one release; a key with none to vouch for is removed."
        )));
    }
    let mut listed = HashSet::new();
    if !releases.iter().all(|release| listed.insert(release.as_str())) {
        return Err(invalid(format!("{at} lists a release twice.")));
    }
    Ok(ListedReleaseKey { keyid, public_key, releases: Some(releases) })
}
