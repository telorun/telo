//! What the environment says: every `TELO_CONTROL_PLANE_*` variable, all optional. No Node twin.

use std::path::{Path, PathBuf};

use telorun_deploy_protocol::normalize_address;
use url::Url;

use crate::blobs::location::{read_blob_location, BlobLocation};
use crate::bounds::{MIRROR_BYTES, PORT};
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
            state_dir,
        })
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
        ] {
            let error = config(&[(name, value)]).err().unwrap();
            assert!(error.0.contains(name), "{}", error.0);
        }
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
