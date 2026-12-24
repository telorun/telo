//! A staged entry measured against the `sources:` entry that stages it. Mirrors
//! `../../../nodejs/src/bundle/staged-entry.ts` — the one rule `telo release
//! stage`, publish and both kernels apply to a source checkout, so a file one of
//! them accepts none of the others refuses.

use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use sha2::{Digest, Sha256};
use telo_analyzer::source_entries::{ModuleSource, SourceEntry};

use crate::bundle::files_integrity::{compute_directory_digest, list_payload_files, read_payload_file, PayloadFile};

/// What is on disk at a staged path.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StagedEntryState {
    Match,
    Unpinned,
    Missing(String),
    Mismatch(String),
}

/// Check a staged entry against its declaration: a file's bytes and execute bit
/// against its pin, a directory's digest against its own, a link's stored target
/// against `target`. A link is followed
/// through the entries of its own source, so it matches only when the file at the
/// end of the chain does.
pub fn check_staged_entry(
    dir: &Path,
    source: &ModuleSource,
    entry: &SourceEntry,
) -> std::io::Result<StagedEntryState> {
    let mut visited: Vec<&str> = Vec::new();
    let mut current = entry;
    loop {
        let via = if std::ptr::eq(current, entry) {
            String::new()
        } else {
            format!("through the link to '{}', ", current.path())
        };
        visited.push(current.path());
        let abs = dir.join(current.path());
        let metadata = match fs::symlink_metadata(&abs) {
            Ok(metadata) => Some(metadata),
            Err(err) if matches!(err.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => None,
            Err(err) => return Err(err),
        };
        match current {
            SourceEntry::Link { path, target, resolved, .. } => {
                let Some(metadata) = metadata else {
                    return Ok(StagedEntryState::Missing(format!("{via}'{path}' is not on disk")));
                };
                let stored = if metadata.file_type().is_symlink() {
                    Some(fs::read_link(&abs)?.to_string_lossy().replace('\\', "/"))
                } else {
                    None
                };
                if stored.as_deref() != Some(target.as_str()) {
                    return Ok(StagedEntryState::Mismatch(format!(
                        "{via}'{path}' is not a symbolic link to '{target}'"
                    )));
                }
                match source.entries.iter().find(|candidate| candidate.path() == resolved) {
                    Some(next) if !visited.contains(&next.path()) => current = next,
                    _ => {
                        return Ok(StagedEntryState::Mismatch(format!(
                            "{via}the link '{path}' does not lead to a file entry of source '{}'",
                            source.name
                        )))
                    }
                }
            }
            SourceEntry::Directory { path, execute_bits, pin, .. } => {
                let Some(pin) = pin else {
                    return Ok(StagedEntryState::Unpinned);
                };
                let Some(metadata) = metadata else {
                    return Ok(StagedEntryState::Missing(format!("{via}'{path}' is not on disk")));
                };
                if !metadata.is_dir() {
                    return Ok(StagedEntryState::Mismatch(format!("{via}'{path}' is not a directory")));
                }
                let digest = match measure_directory(&abs, *execute_bits)? {
                    Ok(digest) => digest,
                    Err(problem) => return Ok(StagedEntryState::Mismatch(format!("{via}'{path}' {problem}"))),
                };
                if digest == pin.sha256 {
                    return Ok(StagedEntryState::Match);
                }
                let note = if cfg!(windows) && *execute_bits {
                    " — this system keeps no execute bit, so a directory holding an executable file cannot be verified on it"
                } else {
                    ""
                };
                return Ok(StagedEntryState::Mismatch(format!(
                    "{via}'{path}' hashes to sha256 {digest} as a directory, but the pin is {}{note}",
                    pin.sha256
                )));
            }
            SourceEntry::File { path, pin, .. } => {
                let Some(pin) = pin else {
                    return Ok(StagedEntryState::Unpinned);
                };
                let Some(metadata) = metadata else {
                    return Ok(StagedEntryState::Missing(format!("{via}'{path}' is not on disk")));
                };
                if !metadata.is_file() {
                    return Ok(StagedEntryState::Mismatch(format!("{via}'{path}' is not a regular file")));
                }
                let executable = is_executable(&metadata);
                // Windows has no execute bit, so every file reads as not
                // executable there; the bytes are what can be verified.
                if cfg!(unix) && executable != pin.executable {
                    return Ok(StagedEntryState::Mismatch(format!(
                        "{via}'{path}' is {}executable, but the pin says executable: {}",
                        if executable { "" } else { "not " },
                        pin.executable
                    )));
                }
                let digest: String = Sha256::digest(fs::read(&abs)?)
                    .iter()
                    .map(|byte| format!("{byte:02x}"))
                    .collect();
                if digest != pin.sha256 {
                    return Ok(StagedEntryState::Mismatch(format!(
                        "{via}'{path}' hashes to sha256 {digest}, but the pin is {}",
                        pin.sha256
                    )));
                }
                return Ok(StagedEntryState::Match);
            }
        }
    }
}

/// The digest of the directory at `abs` as its pin was computed, or why it has none.
fn measure_directory(abs: &Path, execute_bits: bool) -> std::io::Result<Result<String, String>> {
    let measured = || -> std::io::Result<Result<String, String>> {
        let names = list_payload_files(abs, "")?;
        for name in &names {
            let kind = fs::symlink_metadata(abs.join(name))?.file_type();
            if !kind.is_file() && !kind.is_symlink() {
                return Ok(Err(format!("holds '{name}', which is neither a file nor a symbolic link")));
            }
        }
        let files: Vec<PayloadFile> =
            names.iter().map(|name| read_payload_file(abs, name)).collect::<std::io::Result<_>>()?;
        Ok(Ok(compute_directory_digest(&files, execute_bits)))
    };
    match measured() {
        // Another process replacing the directory moves it aside while it is read.
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(Err("changed while it was read".to_string())),
        other => other,
    }
}

#[cfg(unix)]
fn is_executable(metadata: &fs::Metadata) -> bool {
    use std::os::unix::fs::PermissionsExt;
    metadata.permissions().mode() & 0o111 != 0
}

/// Windows carries no execute bit; the caller does not compare it there.
#[cfg(windows)]
fn is_executable(_metadata: &fs::Metadata) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use telo_analyzer::source_entries::read_module_sources;

    #[cfg(unix)]
    #[test]
    fn matches_mismatches_and_misses_as_the_node_rule_does() {
        let dir = tempfile::tempdir().unwrap();
        let sha: String = Sha256::digest(b"bar").iter().map(|b| format!("{b:02x}")).collect();
        let owner = json!({ "sources": { "lib": {
            "version": "1", "purl": "pkg:generic/lib", "url": "https://e.test/x.tgz", "archive": "tar.gz", "notices": ["L"],
            "entries": {
                "native/libx.so.1": { "upstream": "x", "member": "m", "sha256": sha, "executable": false },
                "native/libx.so": { "target": "libx.so.1" },
                "native/unpinned.so": { "upstream": "x", "member": "m" },
            },
        } } });
        let read = read_module_sources(&owner);
        assert_eq!(read.problems, []);
        let source = &read.sources[0];
        let entry = |path: &str| source.entries.iter().find(|e| e.path() == path).unwrap();
        let check = |path: &str| check_staged_entry(dir.path(), source, entry(path)).unwrap();

        assert!(matches!(check("native/libx.so"), StagedEntryState::Missing(_)));
        assert_eq!(check("native/unpinned.so"), StagedEntryState::Unpinned);
        fs::create_dir_all(dir.path().join("native")).unwrap();
        fs::write(dir.path().join("native/libx.so.1"), "bar").unwrap();
        std::os::unix::fs::symlink("libx.so.1", dir.path().join("native/libx.so")).unwrap();
        assert_eq!(check("native/libx.so"), StagedEntryState::Match);
        fs::write(dir.path().join("native/libx.so.1"), "tampered").unwrap();
        assert!(matches!(check("native/libx.so"), StagedEntryState::Mismatch(detail) if detail.contains("through the link")));
    }

    #[cfg(unix)]
    #[test]
    fn holds_a_directory_to_its_one_digest_and_a_windows_one_whatever_its_execute_bits() {
        use std::os::unix::fs::PermissionsExt;
        // Computed apart from this crate, from the lines the artifact spec gives.
        const PIN: &str = "137add2145de8dd4ff3885a7b764da1344f8c1df759e06beffcc1d4bdc9f9274";
        const WINDOWS_PIN: &str = "d70d76fa79a84f30b588ff245a6c40333ce741660984e0ab76fffbe4f54ff04c";
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("native/runtime");
        let check = |os: &str, sha256: &str| {
            let read = read_module_sources(&json!({
                "native": [{ "name": "runtime", "format": "tree", "os": os, "arch": "amd64", "entry": "directory", "path": "native/runtime" }],
                "sources": { "runtime": {
                    "version": "1", "purl": "pkg:generic/runtime", "url": "https://e.test/x.tgz", "archive": "tar.gz", "notices": ["L"],
                    "entries": { "native/runtime": { "upstream": "x", "member": "m", "sha256": sha256 } },
                } },
            }));
            assert_eq!(read.problems, []);
            let source = &read.sources[0];
            check_staged_entry(dir.path(), source, &source.entries[0]).unwrap()
        };

        assert!(matches!(check("linux", PIN), StagedEntryState::Missing(_)));
        fs::create_dir_all(root.join("bin")).unwrap();
        fs::create_dir_all(root.join("lib")).unwrap();
        fs::write(root.join("bin/tool"), "#!/bin/sh\n").unwrap();
        fs::set_permissions(root.join("bin/tool"), fs::Permissions::from_mode(0o755)).unwrap();
        fs::write(root.join("lib/libx.so.1"), "elf").unwrap();
        std::os::unix::fs::symlink("libx.so.1", root.join("lib/libx.so")).unwrap();
        assert_eq!(check("linux", PIN), StagedEntryState::Match);
        assert_eq!(check("windows", WINDOWS_PIN), StagedEntryState::Match);

        fs::set_permissions(root.join("bin/tool"), fs::Permissions::from_mode(0o644)).unwrap();
        assert!(matches!(check("linux", PIN), StagedEntryState::Mismatch(_)));
        assert_eq!(check("windows", WINDOWS_PIN), StagedEntryState::Match);

        fs::set_permissions(root.join("bin/tool"), fs::Permissions::from_mode(0o755)).unwrap();
        fs::write(root.join("lib/libx.so.1"), "elF").unwrap();
        assert!(matches!(check("linux", PIN), StagedEntryState::Mismatch(detail) if detail.contains("as a directory")));
    }
}
