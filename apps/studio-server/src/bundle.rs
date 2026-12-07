//! What `telo-studio-server` bundles: a telo release (its executable and its signed release document), Caddy (with
//! its licence) and the session router, embedded by `build.rs` and laid down in the root by digest, so a start reads nothing from
//! the network and an update leaves what the last release laid down to what still names it. No Node twin.

use std::io;
use std::path::{Path, PathBuf};

use aws_lc_rs::digest::{digest, SHA256};
use telo_agent::drivers::{HostProgram, HostRuntime};
use telorun_release_signature::decode_base64_url;

use crate::refusal::Refusal;

mod embedded {
    include!(concat!(env!("OUT_DIR"), "/bundled.rs"));
}

/// What the stack runs, wherever it came from: laid down from this executable, or a test's stand-ins.
#[derive(Debug, Clone)]
pub struct Bundle {
    pub telo: HostRuntime,
    /// The telo release's signed `release.dsse.json`, kept by the control plane so sessions and deployments
    /// resolve to it with no network.
    pub release: String,
    pub caddy: PathBuf,
    pub router: HostProgram,
}

/// The release a signed release document names, read from its payload; its signature is the control plane's to
/// verify whenever it is used.
pub fn release_version(envelope: &str) -> Result<String, Refusal> {
    let refused = |why: &str| Refusal::other(format!("the bundled telo release document does not read: {why}"));
    let envelope: serde_json::Value = serde_json::from_str(envelope).map_err(|_| refused("it is not JSON"))?;
    let payload = envelope["payload"].as_str().ok_or_else(|| refused("it has no payload"))?;
    let payload = decode_base64_url(payload, "the payload").map_err(|_| refused("its payload is not base64url"))?;
    let payload: serde_json::Value = serde_json::from_slice(&payload).map_err(|_| refused("its payload is not JSON"))?;
    match (payload["product"].as_str(), payload["version"].as_str()) {
        (Some("telo"), Some(version)) if !version.is_empty() => Ok(version.to_owned()),
        _ => Err(refused("it is no telo release")),
    }
}

/// Lays down what this executable embeds below `programs`, each file at `<sha256>/<name>` unless it is there
/// whole already.
pub fn lay_down(programs: &Path) -> Result<Bundle, Refusal> {
    let missing = [
        ("telo release", embedded::TELO.is_none() || embedded::TELO_RELEASE.is_none()),
        ("Caddy", embedded::CADDY.is_none()),
        ("session router", embedded::ROUTER.is_none()),
        ("Studio web build", !telo_control_plane::studio::embedded()),
    ];
    let missing: Vec<&str> = missing.iter().filter(|(_, none)| *none).map(|(what, _)| *what).collect();
    if !missing.is_empty() {
        return Err(Refusal::new(
            "bundle_missing",
            format!(
                "this build of telo-studio-server bundles no {}: it is built with TELO_STUDIO_SERVER_TELO, \
                 TELO_STUDIO_SERVER_TELO_RELEASE, TELO_STUDIO_SERVER_CADDY, TELO_STUDIO_SERVER_ROUTER and \
                 TELO_CONTROL_PLANE_STUDIO naming them",
                missing.join(", no ")
            ),
        ));
    }
    let (Some(telo), Some(release), Some(caddy), Some(router)) =
        (embedded::TELO, embedded::TELO_RELEASE, embedded::CADDY, embedded::ROUTER)
    else {
        unreachable!("each was looked at above")
    };
    let release = String::from_utf8(release.to_vec())
        .map_err(|_| Refusal::other("the bundled telo release document is not UTF-8"))?;
    let version = release_version(&release)?;
    let bundle = Bundle {
        telo: HostRuntime {
            program: placed(programs, &executable("telo"), telo)?,
            arguments: Vec::new(),
            version,
            libc: embedded::TELO_LIBC.map(str::to_owned),
        },
        release,
        caddy: with_licence(placed(programs, &executable("caddy"), caddy)?)?,
        router: HostProgram { program: placed(programs, &executable("telo-router"), router)?, arguments: Vec::new() },
    };
    let kept = [&bundle.telo.program, &bundle.caddy, &bundle.router.program];
    // What a held directory keeps is removed by a later start.
    remove_other_bundles(programs, &kept);
    Ok(bundle)
}

/// Removes what an earlier release laid down below `programs`: every directory but those the new bundle's files
/// are in. One that cannot be removed (a program still running from it on Windows) is told of and left, and
/// answered, for a later start to remove.
fn remove_other_bundles(programs: &Path, kept: &[&PathBuf]) -> Vec<PathBuf> {
    let mut left = Vec::new();
    let entries = match std::fs::read_dir(programs) {
        Ok(entries) => entries,
        Err(error) => {
            tracing::warn!(%error, directory = %programs.display(), "the programs of earlier releases cannot be listed");
            return left;
        }
    };
    for entry in entries {
        let path = match entry {
            Ok(entry) => entry.path(),
            Err(error) => {
                tracing::warn!(%error, directory = %programs.display(), "a program of an earlier release cannot be listed");
                continue;
            }
        };
        if kept.iter().any(|file| file.parent() == Some(path.as_path())) {
            continue;
        }
        if let Err(error) = std::fs::remove_dir_all(&path) {
            tracing::warn!(%error, directory = %path.display(), "the programs of an earlier release cannot be removed");
            left.push(path);
        }
    }
    left
}

/// Caddy's licence, laid down beside the executable it came with.
const CADDY_LICENCE: &str = include_str!("../../agent/upstream-licenses/deploy-proxy.txt");

fn with_licence(caddy: PathBuf) -> Result<PathBuf, Refusal> {
    let licence = caddy.with_file_name("LICENSE");
    if std::fs::read_to_string(&licence).is_ok_and(|held| held == CADDY_LICENCE) {
        return Ok(caddy);
    }
    std::fs::write(&licence, CADDY_LICENCE)
        .map_err(|error| Refusal::other(format!("{} cannot be laid down: {error}", licence.display())))?;
    Ok(caddy)
}

fn executable(name: &str) -> String {
    format!("{name}{}", std::env::consts::EXE_SUFFIX)
}

/// `bytes` as the executable `<programs>/<sha256>/<name>`, written through a temporary file and one rename.
fn placed(programs: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf, Refusal> {
    let hex: String = digest(&SHA256, bytes).as_ref().iter().map(|byte| format!("{byte:02x}")).collect();
    let directory = programs.join(hex);
    let path = directory.join(name);
    let failed = |error: io::Error| Refusal::other(format!("{} cannot be laid down: {error}", path.display()));
    if std::fs::read(&path).is_ok_and(|held| digest(&SHA256, &held).as_ref() == digest(&SHA256, bytes).as_ref()) {
        return Ok(path);
    }
    std::fs::create_dir_all(&directory).map_err(failed)?;
    let temporary = directory.join(format!("{name}.part"));
    std::fs::write(&temporary, bytes).map_err(failed)?;
    executable_mode(&temporary).map_err(failed)?;
    std::fs::rename(&temporary, &path).map_err(failed)?;
    Ok(path)
}

#[cfg(unix)]
fn executable_mode(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755))
}

#[cfg(not(unix))]
fn executable_mode(_: &Path) -> io::Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn envelope(payload: &str) -> String {
        let encoded = telorun_release_signature::encode_base64_url(payload.as_bytes());
        serde_json::json!({ "payloadType": "x", "payload": encoded, "signatures": [] }).to_string()
    }

    #[test]
    fn the_release_is_read_from_its_payload() {
        assert_eq!(release_version(&envelope(r#"{"product":"telo","version":"0.150.0"}"#)).unwrap(), "0.150.0");
        assert!(release_version(&envelope(r#"{"product":"control-plane","version":"0.2.1"}"#)).is_err());
        assert!(release_version("{}").is_err());
    }

    #[test]
    fn a_program_is_laid_down_once_by_its_digest() {
        let directory = tempfile::tempdir().unwrap();
        let path = placed(directory.path(), "telo", b"program").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"program");
        let modified = std::fs::metadata(&path).unwrap().modified().unwrap();
        assert_eq!(placed(directory.path(), "telo", b"program").unwrap(), path);
        assert_eq!(std::fs::metadata(&path).unwrap().modified().unwrap(), modified);
        assert_ne!(placed(directory.path(), "telo", b"another").unwrap(), path);
    }

    #[test]
    fn a_file_that_is_not_what_its_digest_names_is_laid_down_again() {
        let directory = tempfile::tempdir().unwrap();
        let path = placed(directory.path(), "telo", b"program").unwrap();
        std::fs::write(&path, b"damaged").unwrap();
        assert_eq!(placed(directory.path(), "telo", b"program").unwrap(), path);
        assert_eq!(std::fs::read(&path).unwrap(), b"program");
    }

    #[test]
    fn the_programs_of_earlier_releases_are_removed_and_the_new_ones_are_not() {
        let directory = tempfile::tempdir().unwrap();
        let before = placed(directory.path(), "telo", b"before").unwrap();
        let now = placed(directory.path(), "telo", b"now").unwrap();
        assert!(remove_other_bundles(directory.path(), &[&now]).is_empty());
        assert!(!before.exists());
        assert!(now.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_directory_that_cannot_be_removed_is_left_and_answered_while_the_rest_goes() {
        use std::os::unix::fs::PermissionsExt;
        let directory = tempfile::tempdir().unwrap();
        let held = placed(directory.path(), "telo", b"held").unwrap();
        let other = placed(directory.path(), "telo", b"other").unwrap();
        let now = placed(directory.path(), "telo", b"now").unwrap();
        let held_directory = held.parent().unwrap().to_owned();
        std::fs::set_permissions(&held_directory, std::fs::Permissions::from_mode(0o555)).unwrap();
        // A user the permissions do not bind (root) cannot hold a directory this way.
        let bound = std::fs::write(held_directory.join("probe"), b"").is_err();
        let left = remove_other_bundles(directory.path(), &[&now]);
        std::fs::set_permissions(&held_directory, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(!other.exists());
        assert!(now.exists());
        if bound {
            assert_eq!(left, vec![held_directory]);
            assert!(held.exists());
        }
    }
}
