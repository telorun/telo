//! `TELO_SOURCE_MIRROR`: the base URL `sources:` downloads are asked of instead of their
//! upstream. Mirrors `../../../nodejs/src/bundle/source-mirror.ts`; normative:
//! `kernel/specs/registry-mirrors.md` §4.

use telorun_oci_client::percent_encode;

use crate::error::KernelError;
use crate::transports::mirror_address::host_and_port;

pub const SOURCE_MIRROR_SETTING: &str = "TELO_SOURCE_MIRROR";

/// A base URL source downloads go through.
#[derive(Debug, Clone)]
pub struct SourceMirror {
    /// The base as it was written.
    pub base: String,
    origin: String,
}

fn invalid(reason: &str) -> KernelError {
    KernelError::new(
        "ERR_SOURCE_MIRROR_INVALID",
        format!(
            "Environment variable {SOURCE_MIRROR_SETTING} is not a base URL: {reason}. \
             Write http://host[:port][/path] or https://host[:port][/path]."
        ),
    )
}

/// `<scheme>://<host>:<port>`, the port written out; `None` for anything but an http(s) URL
/// without a credential.
fn origin_of(url: &str) -> Option<String> {
    let (scheme, rest) = url.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    let default_port = match scheme.as_str() {
        "http" => "80",
        "https" => "443",
        _ => return None,
    };
    let authority = host_and_port(rest.split(['/', '?', '#']).next().unwrap_or(""))?;
    let has_port = authority.rsplit_once(':').is_some_and(|(_, port)| !port.ends_with(']'));
    Some(if has_port { format!("{scheme}://{authority}") } else { format!("{scheme}://{authority}:{default_port}") })
}

impl SourceMirror {
    pub fn parse(value: Option<&str>) -> Result<Option<Self>, KernelError> {
        let Some(value) = value.filter(|value| !value.is_empty()) else {
            return Ok(None);
        };
        if value.contains('@') {
            return Err(invalid("it holds a credential"));
        }
        let Some((scheme, rest)) =
            ["http://", "https://"].into_iter().find_map(|scheme| Some((scheme, value.strip_prefix(scheme)?)))
        else {
            return Err(invalid("it does not start with \"http://\" or \"https://\""));
        };
        let (host, path) = rest.find('/').map_or((rest, ""), |slash| rest.split_at(slash));
        let origin = host_and_port(host).and_then(|host| origin_of(&format!("{scheme}{host}")));
        let Some(origin) = origin else {
            return Err(invalid("it names no host"));
        };
        let path_char = |b: u8| b.is_ascii_alphanumeric() || b"/._~%-".contains(&b);
        if !path.bytes().all(path_char) {
            return Err(invalid("its path holds a character other than letters, digits and / . _ ~ % -"));
        }
        Ok(Some(Self { base: value.to_string(), origin }))
    }

    /// The mirror the process was started with.
    pub fn of_process() -> Result<Option<Self>, KernelError> {
        match std::env::var_os(SOURCE_MIRROR_SETTING) {
            Some(value) => Self::parse(Some(&value.to_string_lossy())),
            None => Ok(None),
        }
    }

    /// The request for the upstream `url`.
    pub fn request_for(&self, url: &str) -> String {
        format!("{}?url={}", self.base, percent_encode(url))
    }

    /// Whether `url` is asked of the mirror itself.
    pub fn holds(&self, url: &str) -> bool {
        origin_of(url).is_some_and(|origin| origin == self.origin)
    }
}
