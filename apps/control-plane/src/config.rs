//! What the environment says: every `TELO_CONTROL_PLANE_*` variable, all optional. No Node twin.

use std::path::{Path, PathBuf};

use telorun_deploy_protocol::normalize_address;
use url::Url;

use crate::blobs::location::{read_blob_location, BlobLocation};
use crate::bounds::{MIRROR_BYTES, NAME_CHARACTERS, PORT};
use crate::error::ConfigError;
use crate::identity::client_address::TrustedProxies;
use crate::mirror::registry::{is_registry, is_repository, is_tag};

pub struct Config {
    /// The one address clients and agents know it by.
    pub address: String,
    pub state_dir: PathBuf,
    pub database_url: Option<String>,
    pub blobs: BlobLocation,
    pub backups: BlobLocation,
    pub encryption_key: Option<String>,
    pub encryption_key_file: Option<PathBuf>,
    pub cache_max_bytes: u64,
    /// Whose word of a client's address is believed.
    pub trusted_proxies: TrustedProxies,
    /// `SSL_CERT_FILE`: authorities trusted beside the public ones.
    pub certificates: Option<PathBuf>,
    /// The images `X+unreleased` is run by, `<registry>/<repository>:<tag>` each; empty but in a build with the
    /// feature `unreleased-runtime`.
    pub unreleased_images: Vec<String>,
    /// Page origins admitted beside the control plane's own and those listed in the store, as normalized origins.
    /// No variable sets it: a host that embeds the control plane names them.
    pub allowed_origins: Vec<String>,
    /// The co-resident session agent every session is offered (`TELO_CONTROL_PLANE_SESSION_AGENT_FILE`).
    pub session_agent: Option<crate::session_agent::SessionAgentConfig>,
    /// What people see this control plane called (`TELO_CONTROL_PLANE_NAME`); `None` for its host.
    pub name: Option<String>,
    /// The most running sessions one account holds across every target; `None` for no such cap.
    pub max_sessions_per_owner: Option<u64>,
    /// The most shares one account holds connected at once; `None` for as many as it keeps.
    pub max_connected_shares_per_owner: Option<u64>,
    /// Bytes per second a share's tunnel carries each way; `None` for no shaping.
    pub max_share_bytes_per_second: Option<u64>,
    /// Where a package of npm's default registry is fetched in its place (`TELO_CONTROL_PLANE_PACKAGE_UPSTREAM`),
    /// ending in `/`; `None` asks the registry itself.
    pub package_upstream: Option<Url>,
    /// The machine's own target `serve` makes at start where no target is local
    /// (`TELO_CONTROL_PLANE_LOCAL_TARGET`, `…_LOCAL_TARGET_BASE_DOMAIN`).
    pub local_target: Option<LocalTarget>,
    /// Whether Studio's web build is served (`TELO_CONTROL_PLANE_STUDIO_ENABLED`, `true` unless `false`).
    pub studio_enabled: bool,
    /// The origin Studio is served at where it is another than the control plane's own
    /// (`TELO_CONTROL_PLANE_STUDIO_URL`), normalized.
    pub studio_url: Option<String>,
}

/// The local target a control plane makes for itself.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalTarget {
    pub name: String,
    pub base_domain: Option<String>,
}

const PREFIX: &str = "TELO_CONTROL_PLANE_";

impl Config {
    pub fn from_env(env: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let read = |name: &str| {
            let value = env(&format!("{PREFIX}{name}"))?;
            let value = value.trim();
            (!value.is_empty()).then(|| value.to_owned())
        };
        let path = |name: &str| match read(name).map(PathBuf::from) {
            Some(path) if !path.is_absolute() => Err(ConfigError(format!("{PREFIX}{name} must be an absolute path"))),
            path => Ok(path),
        };
        let state_dir = path("STATE_DIR")?.unwrap_or_else(|| PathBuf::from("/var/lib/telo-control-plane"));
        let (encryption_key, encryption_key_file) = (read("ENCRYPTION_KEY"), path("ENCRYPTION_KEY_FILE")?);
        if encryption_key.is_some() && encryption_key_file.is_some() {
            return Err(ConfigError(format!("set {PREFIX}ENCRYPTION_KEY or {PREFIX}ENCRYPTION_KEY_FILE, not both")));
        }
        let public_url = read("PUBLIC_URL").unwrap_or_else(|| format!("http://localhost:{PORT}"));
        let location =
            |name: &str| read(name).map(|url| read_blob_location(&format!("{PREFIX}{name}"), &url, &env)).transpose();
        Ok(Self {
            address: normalize_address(&public_url)
                .map_err(|error| ConfigError(format!("{PREFIX}PUBLIC_URL: {error}")))?,
            database_url: read("DATABASE_URL").map(database_url).transpose()?,
            blobs: location("BLOB_URL")?.unwrap_or_else(|| BlobLocation::Directory(state_dir.join("blobs"))),
            backups: location("BACKUP_URL")?.unwrap_or_else(|| BlobLocation::Directory(state_dir.join("backups"))),
            encryption_key,
            encryption_key_file,
            cache_max_bytes: read("CACHE_MAX_BYTES").map(|text| bytes(&text)).transpose()?.unwrap_or(MIRROR_BYTES),
            trusted_proxies: read("TRUSTED_PROXIES")
                .map(|text| trusted_proxies(&text))
                .transpose()?
                .unwrap_or_default(),
            certificates: env("SSL_CERT_FILE").filter(|file| !file.is_empty()).map(PathBuf::from),
            unreleased_images: read("UNRELEASED_IMAGES")
                .map(|text| unreleased_images(&text))
                .transpose()?
                .unwrap_or_default(),
            allowed_origins: Vec::new(),
            session_agent: path("SESSION_AGENT_FILE")?
                .map(|file| crate::session_agent::read_file(&file, &env))
                .transpose()?,
            name: read("NAME").map(|text| name(&text)).transpose()?,
            max_sessions_per_owner: read("MAX_SESSIONS_PER_OWNER").map(|text| above_zero("MAX_SESSIONS_PER_OWNER", &text)).transpose()?,
            max_connected_shares_per_owner: read("MAX_CONNECTED_SHARES_PER_OWNER")
                .map(|text| above_zero("MAX_CONNECTED_SHARES_PER_OWNER", &text))
                .transpose()?,
            max_share_bytes_per_second: read("MAX_SHARE_BYTES_PER_SECOND")
                .map(|text| above_zero("MAX_SHARE_BYTES_PER_SECOND", &text))
                .transpose()?,
            package_upstream: read("PACKAGE_UPSTREAM").map(|text| package_upstream(&text)).transpose()?,
            local_target: local_target(read("LOCAL_TARGET"), read("LOCAL_TARGET_BASE_DOMAIN"))?,
            studio_enabled: match read("STUDIO_ENABLED").as_deref() {
                None | Some("true") => true,
                Some("false") => false,
                Some(_) => return Err(ConfigError(format!("{PREFIX}STUDIO_ENABLED must be true or false"))),
            },
            studio_url: read("STUDIO_URL").map(|text| studio_url(&text)).transpose()?,
            state_dir,
        })
    }

    /// The name people see: `TELO_CONTROL_PLANE_NAME`, else the address's host.
    pub fn display_name(&self) -> String {
        let host = || Url::parse(&self.address).ok().and_then(|url| url.host_str().map(str::to_owned));
        self.name.clone().or_else(host).unwrap_or_else(|| self.address.clone())
    }

    /// The path of the address, without a slash at its end: empty for a whole host.
    pub fn root(&self) -> &str {
        let after_scheme = self.address.find("://").map_or(0, |at| at + 3);
        self.address[after_scheme..].find('/').map_or("", |at| &self.address[after_scheme + at..])
    }

    /// The port listened on: the address's own where it is plain HTTP on this machine.
    pub fn port(&self) -> u16 {
        let plain = self.address.strip_prefix("http://").and_then(|_| Url::parse(&self.address).ok());
        plain.and_then(|url| url.port_or_known_default()).unwrap_or(PORT)
    }

    /// The socket the machine's proxy and its agent dial.
    pub fn socket(&self) -> PathBuf {
        socket_file(&self.state_dir)
    }
}

pub fn socket_file(state_dir: &Path) -> PathBuf {
    state_dir.join("run").join("control-plane.sock")
}

/// The local target's name (a DNS label) and its base domain (a lowercase host name), which needs a name.
fn local_target(name: Option<String>, base_domain: Option<String>) -> Result<Option<LocalTarget>, ConfigError> {
    let Some(name) = name else {
        return match base_domain {
            Some(_) => Err(ConfigError(format!("{PREFIX}LOCAL_TARGET_BASE_DOMAIN is set without {PREFIX}LOCAL_TARGET"))),
            None => Ok(None),
        };
    };
    if !is_label(&name) {
        return Err(ConfigError(format!(
            "{PREFIX}LOCAL_TARGET must be 1 to 63 of a-z, 0-9 and -, - neither first nor last"
        )));
    }
    if let Some(domain) = &base_domain {
        if domain.len() > 253 || !domain.split('.').all(is_label) {
            return Err(ConfigError(format!("{PREFIX}LOCAL_TARGET_BASE_DOMAIN must be a lowercase host name")));
        }
    }
    Ok(Some(LocalTarget { name, base_domain }))
}

fn is_label(text: &str) -> bool {
    (1..=63).contains(&text.len())
        && !text.starts_with('-')
        && !text.ends_with('-')
        && text.bytes().all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'-'))
}

/// An `https` origin, or `http` on a host of this machine, as an origin an operator lists is; never an IP address.
fn studio_url(text: &str) -> Result<String, ConfigError> {
    let refused = |why: String| ConfigError(format!("{PREFIX}STUDIO_URL: {why}"));
    let origin = crate::identity::origins::normalized_origin(text).map_err(refused)?;
    let url = Url::parse(&origin).map_err(|error| refused(error.to_string()))?;
    match url.host() {
        Some(url::Host::Domain(_)) => Ok(origin),
        _ => Err(refused(format!("{text} names an IP address; Studio is served at a host name"))),
    }
}

/// A name of at most `NAME_CHARACTERS` characters with no control character.
fn name(text: &str) -> Result<String, ConfigError> {
    if text.chars().count() > NAME_CHARACTERS || text.chars().any(char::is_control) {
        return Err(ConfigError(format!(
            "{PREFIX}NAME must be at most {NAME_CHARACTERS} characters with no control character"
        )));
    }
    Ok(text.to_owned())
}

/// A whole number above 0, or why the variable `name` is refused.
fn above_zero(name: &str, text: &str) -> Result<u64, ConfigError> {
    match text.parse::<u64>() {
        Ok(number) if number > 0 => Ok(number),
        _ => Err(ConfigError(format!("{PREFIX}{name} must be a whole number above 0"))),
    }
}

/// An `http(s)` base URL with a host and no credential, query or fragment, read as a directory.
fn package_upstream(text: &str) -> Result<Url, ConfigError> {
    let refused = || {
        ConfigError(format!(
            "{PREFIX}PACKAGE_UPSTREAM must be an http:// or https:// URL with a host and no credential, query or fragment"
        ))
    };
    let mut url = Url::parse(text).map_err(|_| refused())?;
    let plain = url.username().is_empty() && url.password().is_none();
    let bare = url.query().is_none() && url.fragment().is_none();
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() || !plain || !bare {
        return Err(refused());
    }
    if !url.path().ends_with('/') {
        let path = format!("{}/", url.path());
        url.set_path(&path);
    }
    Ok(url)
}

fn database_url(text: String) -> Result<String, ConfigError> {
    if text.starts_with("postgres://") || text.starts_with("postgresql://") {
        return Ok(text);
    }
    Err(ConfigError(format!("{PREFIX}DATABASE_URL must be a postgres:// URL")))
}

fn trusted_proxies(text: &str) -> Result<TrustedProxies, ConfigError> {
    TrustedProxies::read(text)
        .ok_or_else(|| ConfigError(format!("{PREFIX}TRUSTED_PROXIES must be comma-separated addresses or CIDRs")))
}

fn unreleased_images(text: &str) -> Result<Vec<String>, ConfigError> {
    let name = format!("{PREFIX}UNRELEASED_IMAGES");
    if !cfg!(feature = "unreleased-runtime") {
        return Err(ConfigError(format!(
            "{name} is set, and this build runs no unreleased telo: it was built without the feature unreleased-runtime"
        )));
    }
    let mut images: Vec<String> = Vec::new();
    for image in text
        .split(',')
        .map(str::trim)
        .filter(|image| !image.is_empty())
    {
        if !is_image(image) {
            return Err(ConfigError(format!(
                "{name}: {image} is no <registry>/<repository>:<tag>"
            )));
        }
        if images.iter().any(|named| named == image) {
            return Err(ConfigError(format!("{name} names {image} twice")));
        }
        images.push(image.to_owned());
    }
    Ok(images)
}

/// `<registry>/<repository>:<tag>`.
fn is_image(text: &str) -> bool {
    let Some((registry, rest)) = text.split_once('/') else {
        return false;
    };
    let Some((repository, tag)) = rest.rsplit_once(':') else {
        return false;
    };
    is_registry(registry) && is_repository(repository) && is_tag(tag)
}

fn bytes(text: &str) -> Result<u64, ConfigError> {
    let digits = text.bytes().all(|byte| byte.is_ascii_digit());
    text.parse()
        .ok()
        .filter(|bytes| digits && *bytes > 0)
        .ok_or_else(|| ConfigError(format!("{PREFIX}CACHE_MAX_BYTES must be a whole number of bytes, at least 1")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(variables: &[(&str, &str)]) -> Result<Config, ConfigError> {
        Config::from_env(|name| {
            variables.iter().find(|(known, _)| *known == name).map(|(_, value)| (*value).to_owned())
        })
    }

    #[test]
    fn nothing_is_required() {
        let config = config(&[]).unwrap();
        assert_eq!((config.address.as_str(), config.port(), config.root()), ("http://localhost:8080", 8080, ""));
        assert_eq!(config.socket(), Path::new("/var/lib/telo-control-plane/run/control-plane.sock"));
        assert!(
            matches!(config.blobs, BlobLocation::Directory(path) if path == Path::new("/var/lib/telo-control-plane/blobs"))
        );
    }

    #[test]
    fn the_port_is_the_address_s_where_it_is_this_machine_s() {
        let of = |url: &str| config(&[("TELO_CONTROL_PLANE_PUBLIC_URL", url)]).unwrap();
        assert_eq!(
            (of("http://127.0.0.1:9000/a").port(), of("http://127.0.0.1:9000/a").root().to_owned()),
            (9000, "/a".to_owned())
        );
        assert_eq!(of("https://telo.example.com:8443").port(), 8080);
    }

    #[test]
    fn a_variable_that_does_not_read_is_refused_by_name() {
        for (name, value) in [
            ("TELO_CONTROL_PLANE_PUBLIC_URL", "http://example.com"),
            ("TELO_CONTROL_PLANE_STATE_DIR", "relative"),
            ("TELO_CONTROL_PLANE_DATABASE_URL", "mysql://x"),
            ("TELO_CONTROL_PLANE_BLOB_URL", "gs://x"),
            ("TELO_CONTROL_PLANE_CACHE_MAX_BYTES", "-1"),
            ("TELO_CONTROL_PLANE_TRUSTED_PROXIES", "10.0.0.0/8,proxy"),
            ("TELO_CONTROL_PLANE_ENCRYPTION_KEY_FILE", "relative"),
            ("TELO_CONTROL_PLANE_PACKAGE_UPSTREAM", "https://me:secret@npm.example.com/"),
            ("TELO_CONTROL_PLANE_LOCAL_TARGET", "Local"),
            ("TELO_CONTROL_PLANE_LOCAL_TARGET_BASE_DOMAIN", "apps.example.com"),
            ("TELO_CONTROL_PLANE_STUDIO_ENABLED", "no"),
            ("TELO_CONTROL_PLANE_STUDIO_URL", "https://studio.example.org/app"),
            ("TELO_CONTROL_PLANE_STUDIO_URL", "https://203.0.113.7"),
        ] {
            let error = config(&[(name, value)]).err().unwrap();
            assert!(error.0.contains(name), "{}", error.0);
        }
    }

    #[test]
    fn the_name_is_the_one_set_else_the_address_s_host() {
        let named = config(&[("TELO_CONTROL_PLANE_NAME", "Acme Cloud")]).unwrap();
        assert_eq!(named.display_name(), "Acme Cloud");
        let unnamed = config(&[("TELO_CONTROL_PLANE_PUBLIC_URL", "https://cp.example.org:8443")]).unwrap();
        assert_eq!(unnamed.display_name(), "cp.example.org");
        assert!(config(&[("TELO_CONTROL_PLANE_NAME", "a\nb")]).is_err());
    }

    #[test]
    fn the_local_target_and_studio_are_read() {
        let config = config(&[
            ("TELO_CONTROL_PLANE_LOCAL_TARGET", "local"),
            ("TELO_CONTROL_PLANE_LOCAL_TARGET_BASE_DOMAIN", "apps.example.com"),
            ("TELO_CONTROL_PLANE_STUDIO_URL", "https://Studio.Example.org/"),
        ])
        .unwrap();
        let local = LocalTarget { name: "local".into(), base_domain: Some("apps.example.com".into()) };
        assert_eq!(config.local_target, Some(local));
        assert_eq!((config.studio_enabled, config.studio_url.as_deref()), (true, Some("https://studio.example.org")));
        let off = self::config(&[("TELO_CONTROL_PLANE_STUDIO_ENABLED", "false")]).unwrap();
        assert!(!off.studio_enabled && off.local_target.is_none());
    }

    #[test]
    #[cfg(not(feature = "unreleased-runtime"))]
    fn unreleased_images_are_refused_by_a_build_without_the_feature() {
        let error = config(&[(
            "TELO_CONTROL_PLANE_UNRELEASED_IMAGES",
            "registry:5000/telo/node:dev",
        )])
        .err()
        .unwrap();
        assert!(
            error.0.contains("TELO_CONTROL_PLANE_UNRELEASED_IMAGES"),
            "{}",
            error.0
        );
        assert!(error.0.contains("unreleased-runtime"), "{}", error.0);
        assert!(config(&[]).unwrap().unreleased_images.is_empty());
    }

    #[test]
    #[cfg(feature = "unreleased-runtime")]
    fn unreleased_images_are_references_with_a_registry_and_a_tag() {
        let images = |text: &str| {
            config(&[("TELO_CONTROL_PLANE_UNRELEASED_IMAGES", text)]).map(|it| it.unreleased_images)
        };
        assert_eq!(
            images(" registry:5000/telo/node:dev , ghcr.io/acme/node:x").unwrap(),
            ["registry:5000/telo/node:dev", "ghcr.io/acme/node:x"]
        );
        for refused in [
            "telo/node",
            "registry:5000/telo/node",
            "registry:5000/Telo/node:x",
            "a/b:c,a/b:c",
        ] {
            let error = images(refused).err().unwrap();
            assert!(
                error.0.contains("TELO_CONTROL_PLANE_UNRELEASED_IMAGES"),
                "{refused}: {}",
                error.0
            );
        }
    }
}
