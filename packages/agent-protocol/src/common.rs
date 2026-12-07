//! What several parts of the contract are made of. No Node twin.

use telorun_deploy_protocol::is_id;

use crate::bounds::{ARTIFACTS, CERTIFICATES_BYTES, FEATURES, MESSAGE_CHARACTERS, TIMEOUT_SECONDS};
use crate::shape::{
    count, filled_list, integer, list, nullable, objects, of, text, text_of, unions, word, words, Boolean, Integer,
    List, Reading, Shape, Text, Word, Words, MAX_SAFE_INTEGER,
};

/// The generation this crate specifies.
pub const GENERATION: u64 = 1;

/// The prefixes of the ids only this contract uses; the others are the deploy protocol's.
pub const PREPARATION_ID_PREFIX: &str = "prp";
pub const LOG_TAIL_ID_PREFIX: &str = "ltl";
pub const CHECK_ID_PREFIX: &str = "chk";

pub(crate) fn id() -> Text {
    text_of("an id", 69, is_id)
}

/// Grows with every change of the item it is on, and is never reused for another.
pub(crate) fn item_generation() -> Integer<u64> {
    integer(1, MAX_SAFE_INTEGER)
}

pub(crate) fn is_lowercase_hex(text: &str, length: usize) -> bool {
    text.len() == length && text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

pub(crate) fn digest() -> Text {
    text_of("sha256: and 64 lowercase hex digits", 71, |text| {
        text.strip_prefix("sha256:").is_some_and(|hex| is_lowercase_hex(hex, 64))
    })
}

pub(crate) fn sha256() -> Text {
    text_of("64 lowercase hex digits", 64, |text| is_lowercase_hex(text, 64))
}

pub(crate) fn timestamp() -> Text {
    text_of("an RFC 3339 instant in UTC, with Z", 35, is_timestamp)
}

fn is_timestamp(text: &str) -> bool {
    let Some((seconds, rest)) = text.split_at_checked("2026-12-01T00:00:00".len()) else {
        return false;
    };
    let bytes = seconds.as_bytes();
    let shaped = bytes.iter().enumerate().all(|(at, byte)| match at {
        4 | 7 => *byte == b'-',
        10 => *byte == b'T',
        13 | 16 => *byte == b':',
        _ => byte.is_ascii_digit(),
    });
    let number = |at: usize| u32::from(bytes[at].wrapping_sub(b'0')) * 10 + u32::from(bytes[at + 1].wrapping_sub(b'0'));
    let fraction = match rest.strip_suffix('Z') {
        None => false,
        Some("") => true,
        Some(fraction) => fraction
            .strip_prefix('.')
            .is_some_and(|digits| (1..=9).contains(&digits.len()) && digits.bytes().all(|byte| byte.is_ascii_digit())),
    };
    shaped
        && fraction
        && (1..=12).contains(&number(5))
        && (1..=31).contains(&number(8))
        && number(11) <= 23
        && number(14) <= 59
        && number(17) <= 59
}

pub(crate) fn base64url(most: usize) -> Text {
    text_of("unpadded base64url", most, |text| {
        !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    })
}

/// 32 bytes.
pub(crate) fn base64url_key() -> Text {
    text_of("32 bytes of unpadded base64url", 43, |text| {
        telorun_deploy_protocol::decode_base64url(text).is_some_and(|bytes| bytes.len() == 32)
    })
}

pub(crate) fn is_identifier(text: &str) -> bool {
    text.starts_with(|letter: char| letter.is_ascii_alphabetic() || letter == '_')
        && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

fn is_path(text: &str) -> bool {
    text.split('.').all(is_identifier)
}

pub(crate) fn environment_name() -> Text {
    text_of("the name of an environment variable", 256, is_identifier)
}

/// A need's path, as `telo needs report` spells it.
pub(crate) fn need_path() -> Text {
    text_of("the path of a need", 1024, is_path)
}

/// A port of the application, by its name in `ports:`.
pub(crate) fn port_name() -> Text {
    text_of("the name of a port", 128, is_identifier)
}

/// Where a volume is below an instance's state directory.
pub(crate) fn mount_point() -> Text {
    text_of("needs/<need path>, below apps/<application path>/ for a child application's", 1024, |text| {
        let mut rest = text;
        while let Some(below) = rest.strip_prefix("apps/") {
            match below.split_once('/') {
                Some((application, then)) if is_path(application) => rest = then,
                _ => return false,
            }
        }
        rest.strip_prefix("needs/").is_some_and(is_path)
    })
}

fn is_feature(text: &str) -> bool {
    text.split('.').all(|word| {
        word.starts_with(|letter: char| letter.is_ascii_lowercase())
            && word.bytes().all(|byte| byte.is_ascii_alphanumeric())
    })
}

pub(crate) fn features() -> List<Text> {
    list(FEATURES, text_of("the name of a feature", 64, is_feature))
}

/// A lowercase host name, with `*.` first for a wildcard.
pub(crate) fn host_pattern() -> Text {
    text_of("a lowercase host name, with *. first for a wildcard", 255, |text| {
        text.strip_prefix("*.").unwrap_or(text).split('.').all(is_label)
    })
}

/// A lowercase host name, never a wildcard.
pub(crate) fn host_name() -> Text {
    text_of("a lowercase host name", 255, |text| text.split('.').all(is_label))
}

/// A lowercase host name or an IP address (an IPv6 one without brackets), never a wildcard.
pub(crate) fn host_or_address() -> Text {
    text_of("a lowercase host name or an IP address", 255, |text| {
        text.parse::<std::net::IpAddr>().is_ok() || text.split('.').all(is_label)
    })
}

fn is_label(text: &str) -> bool {
    const MAX_LABEL_BYTES: usize = 63;
    (1..=MAX_LABEL_BYTES).contains(&text.len())
        && !text.starts_with('-')
        && !text.ends_with('-')
        && text.bytes().all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'-'))
}

/// What the deploy protocol addresses a project, stage or app by.
pub(crate) fn slug() -> Text {
    text_of("a slug: 1 to 63 of a-z, 0-9 and -, - neither first nor last", 63, is_label)
}

/// A git object id: 40 or 64 lowercase hex digits.
pub(crate) fn commit() -> Text {
    text_of("40 or 64 lowercase hex digits", 64, |text| is_lowercase_hex(text, 40) || is_lowercase_hex(text, 64))
}

/// An opaque label of an instance.
pub(crate) fn instance_label() -> Text {
    text_of("1 to 32 of a-z, 0-9 and -", 32, |text| {
        !text.is_empty() && text.bytes().all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'-'))
    })
}

fn is_abi(text: &str) -> bool {
    text.split_once('-').is_some_and(|(family, generation)| {
        !family.is_empty()
            && family.bytes().all(|byte| byte.is_ascii_lowercase())
            && !generation.is_empty()
            && generation.bytes().all(|byte| byte.is_ascii_digit())
    })
}

pub(crate) fn is_code(text: &str) -> bool {
    text.starts_with(|letter: char| letter.is_ascii_lowercase())
        && text.bytes().all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'_'))
}

/// A sentence, or what stands beside one.
pub(crate) fn sentence() -> Text {
    text(1, MESSAGE_CHARACTERS)
}

pub(crate) fn detail() -> Text {
    text(0, MESSAGE_CHARACTERS)
}

words! {
    pub enum VolumeAccess {
        SingleWriter = "single-writer",
        Shared = "shared",
    }

    pub enum Trigger {
        Deploy = "deploy",
        Promote = "promote",
        Redeploy = "redeploy",
        Rollback = "rollback",
        Restart = "restart",
        Addresses = "addresses",
        Resume = "resume",
        Drain = "drain",
        _ => Other
    }
}

impl Trigger {
    /// The deploy protocol's word for what made a deployment, as the deployment carries it.
    pub fn of(word: &str) -> Self {
        <Self as Word>::known(word).unwrap_or_else(|| Self::Other(word.to_owned()))
    }
}

pub(crate) fn volume_access() -> Words<VolumeAccess> {
    word()
}

/// An IP address, as `std::net::IpAddr` reads one.
pub(crate) fn ip_address() -> Text {
    text_of("an IP address", 45, |text| text.parse::<std::net::IpAddr>().is_ok())
}

/// `http://` or `https://` and an authority alone: no user, path, query or fragment.
fn is_origin(text: &str) -> bool {
    let Some(authority) = text.strip_prefix("https://").or_else(|| text.strip_prefix("http://")) else {
        return false;
    };
    !authority.is_empty()
        && !authority.contains(|letter: char| letter.is_whitespace() || matches!(letter, '/' | '?' | '#' | '@'))
}

/// An edge another machine is sent to, as its own reader holds it: one reached over plain HTTP has no authority.
pub(crate) struct Endpoint;

pub(crate) fn endpoint() -> Endpoint {
    Endpoint
}

impl Shape for Endpoint {
    type Value = EdgeEndpoint;

    fn read<'de, D: serde::Deserializer<'de>>(&self, source: D, reading: &Reading) -> Result<EdgeEndpoint, D::Error> {
        let read = of::<EdgeEndpoint>().read(source, reading)?;
        if read.url.starts_with("http://") && read.ca.is_some() {
            return reading.member("ca", || reading.refuse("must be null where the url is http"));
        }
        Ok(read)
    }
}

objects! {
    /// Where a machine's edge is reached by another machine's, and what verifies it.
    pub struct EdgeEndpoint {
        /// `https://<address>` or `http://<address>:<port>`: an origin, IPv6 in brackets.
        url: String = "url", text_of("an http or https origin", 300, is_origin);
        /// The certificates (PEM) of the machine's own authority; null over plain HTTP.
        ca: Option<String> = "ca", nullable(text(1, CERTIFICATES_BYTES));
    }

    /// What instances run on.
    pub struct Platform {
        os: String = "os", text(1, 32);
        arch: String = "arch", text(1, 32);
        /// `gnu` or `musl`; null where the platform has none.
        libc: Option<String> = "libc", nullable(text(1, 32));
    }

    /// What a closure is prepared for.
    pub struct ClosurePlatform {
        os: String = "os", text(1, 32);
        arch: String = "arch", text(1, 32);
        libc: Option<String> = "libc", nullable(text(1, 32));
        abi: String = "abi", text_of("a family, - and a generation", 64, is_abi);
    }

    pub struct ImageArtifact {
        reference: String = "reference", text(1, 512);
        digest: String = "digest", digest();
    }

    pub struct BinaryArtifact {
        file: String = "file", text(1, 255);
        os: String = "os", text(1, 32);
        arch: String = "arch", text(1, 32);
        libc: Option<String> = "libc", nullable(text(1, 32));
        sha256: String = "sha256", sha256();
    }

    pub struct Runtime {
        telo: String = "telo", text(1, 128);
        kernel: String = "kernel", text(1, 32);
        artifacts: Vec<RuntimeArtifact> = "artifacts", filled_list(ARTIFACTS, of());
    }

    /// A prepared closure, as the control plane stores it.
    pub struct ClosureReference {
        key: String = "key", digest();
        /// The listing digest of its tree, which an agent verifies before it is used.
        digest: String = "digest", digest();
        /// Compressed, as transferred.
        bytes: u64 = "bytes", count();
        /// True while the control plane holds no bytes for it: an agent holding it sends it (`PUT /closures`).
        missing: bool = "missing", Boolean;
    }

    pub struct Resources {
        cpu_millicores: u64 = "cpuMillicores", integer(1, MAX_SAFE_INTEGER);
        memory_mib: u64 = "memoryMiB", integer(1, MAX_SAFE_INTEGER);
    }

    pub struct Timeouts {
        /// Until an instance is healthy.
        start_seconds: u64 = "startSeconds", integer(1, TIMEOUT_SECONDS);
        /// From losing traffic to being stopped.
        drain_seconds: u64 = "drainSeconds", integer(0, TIMEOUT_SECONDS);
        /// Until a stopping instance is killed.
        stop_seconds: u64 = "stopSeconds", integer(1, TIMEOUT_SECONDS);
    }

    /// Why something could not be done: an outcome code of the deploy protocol.
    pub struct Outcome {
        code: String = "code", text_of("an outcome code", 64, is_code);
        /// One complete sentence that names nothing of the machine and no value.
        message: String = "message", sentence();
        /// What failed, in its own words; null when the message says it all.
        detail: Option<String> = "detail", nullable(detail());
    }

    /// Which project, stage and app an environment is, for labels and for people on the machine.
    pub struct EnvironmentNames {
        project: String = "project", text(1, 128);
        stage: String = "stage", text(1, 128);
        app: String = "app", text(1, 128);
        /// Made once and never reused: the driver names what it makes after it.
        label: String = "label", text_of("a label of at most 24 characters", 24, is_label);
    }
}

unions! {
    /// One form the runtime is had in; an agent takes the first its driver runs.
    pub enum RuntimeArtifact by "type" {
        Image(ImageArtifact) = "image",
        Binary(BinaryArtifact) = "binary",
        _ => Other
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_triggers_an_agent_knows_are_the_deploy_protocol_s() {
        let schema: serde_json::Value =
            serde_json::from_str(include_str!("../../deploy-protocol/deploy-protocol-schema.json")).unwrap();
        let known = schema["$defs"]["Trigger"]["x-telo-known"].as_array().unwrap();
        let known: Vec<&str> = known.iter().map(|word| word.as_str().unwrap()).collect();
        assert_eq!(<Trigger as Word>::WORDS, known.as_slice());
        assert!(known
            .iter()
            .all(|word| Trigger::of(word).as_str() == *word && !matches!(Trigger::of(word), Trigger::Other(_))));
    }
}
