//! The name of a closure. No Node twin.

use aws_lc_rs::digest::{digest, SHA256};
use serde_json::Value;

use crate::common::ClosurePlatform;
use crate::desired::PreparedVersion;

/// What a closure is made from, and nothing else.
#[derive(Debug, Clone)]
pub struct ClosureIdentity<'a> {
    pub version: &'a PreparedVersion,
    /// The digest of the runtime's artifact for the platform: an image's, or `sha256:` and a binary's.
    pub runtime: &'a str,
    pub platform: &'a ClosurePlatform,
    /// The deploy contract generation.
    pub contract: u64,
}

/// `sha256:<hex>` of the RFC 8785 text of the identity, so every side names a closure alike.
pub fn closure_key(identity: &ClosureIdentity<'_>) -> String {
    let ClosureIdentity { version, runtime, platform, contract } = identity;
    let version = match version {
        PreparedVersion::Archive(archive) => object(&[("digest", &text(&archive.digest)), ("type", &text("archive"))]),
        PreparedVersion::Oci(oci) => {
            object(&[("digest", &text(&oci.digest)), ("pin", &text(&oci.pin)), ("type", &text("oci"))])
        }
        PreparedVersion::Source(source) => {
            object(&[("digest", &text(&source.digest)), ("type", &text("source"))])
        }
    };
    let libc = platform.libc.as_deref().map_or_else(|| "null".to_owned(), text);
    let platform = object(&[
        ("abi", &text(&platform.abi)),
        ("arch", &text(&platform.arch)),
        ("libc", &libc),
        ("os", &text(&platform.os)),
    ]);
    let identity = object(&[
        ("contract", &contract.to_string()),
        ("format", "1"),
        ("platform", &platform),
        ("runtime", &text(runtime)),
        ("version", &version),
    ]);
    let mut key = String::from("sha256:");
    for byte in digest(&SHA256, identity.as_bytes()).as_ref() {
        key.push_str(&format!("{byte:02x}"));
    }
    key
}

/// The canonical text of an object, whose members are named in order.
fn object(members: &[(&str, &str)]) -> String {
    let members: Vec<_> = members.iter().map(|(name, value)| format!("\"{name}\":{value}")).collect();
    format!("{{{}}}", members.join(","))
}

/// A string as RFC 8785 writes it, which is as JSON's shortest escapes do.
fn text(value: &str) -> String {
    Value::from(value).to_string()
}
