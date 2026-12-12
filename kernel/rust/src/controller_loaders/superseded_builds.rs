//! How the libraries family (`cargo/<backend>/libraries/`) reclaims what nothing
//! uses (`kernel/specs/runtime-seam.md` §9). Mirrors
//! `../../../nodejs/src/controller-loaders/superseded-builds.ts`, narrowed to the
//! one family this kernel has: a native library per crate, each content entry
//! carrying a use mark (its modification time) and each crate one index entry,
//! `<id>.index.json`, naming its current entry by `key`. The Node file's other
//! families (`controller-src/`, `browser-src/`, `linked/`) are JavaScript builds
//! this kernel has none of.
//!
//! The rules are Node's: a writer replacing an index entry first marks the entry it
//! supersedes as used now; a process using an entry marks it when it takes it and
//! renews the mark hourly while it runs; after any publication every entry that is
//! not an index entry, that no index entry names and whose mark is older than a day
//! is renamed to a temporary name and removed. A failed mark or reclaim is a warning
//! on stderr, never a failed build, and a family this process cannot write is never
//! marked or reclaimed.

use std::collections::HashSet;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, SystemTime};

use sha2::{Digest, Sha256};

use crate::cache_entries::{replace_index_file, temporary_name};

const RECLAIM_AFTER: Duration = Duration::from_secs(24 * 60 * 60);
const RENEW_EVERY: Duration = Duration::from_secs(60 * 60);
const INDEX_SUFFIX: &str = ".index.json";

/// The index entry of the crate at `crate_path` (absolute, symlinks resolved,
/// Windows' verbatim `\\?\` prefix stripped): the first 32 hex characters of
/// SHA-256 over the path's UTF-8 bytes, then `.index.json`.
pub fn library_index_name(crate_path: &str) -> String {
    let digest: String = Sha256::digest(crate_path.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect();
    format!("{}{INDEX_SUFFIX}", &digest[..32])
}

/// The bytes of an index entry naming the library entry `key`.
pub fn library_index_text(key: &str) -> String {
    format!("{}\n", serde_json::json!({ "key": key }))
}

/// `crate_path` canonicalized, with Windows' verbatim prefix removed.
pub fn canonical_crate_path(crate_path: &Path) -> io::Result<String> {
    let canonical = fs::canonicalize(crate_path)?.to_string_lossy().into_owned();
    Ok(match canonical.strip_prefix(r"\\?\") {
        Some(rest) => match rest.strip_prefix(r"UNC\") {
            Some(share) => format!(r"\\{share}"),
            None => rest.to_string(),
        },
        None => canonical,
    })
}

fn warn(what: &str, dir: &Path, err: &dyn std::fmt::Display) {
    eprintln!("telo: warning: {what} ({}): {err}", dir.display());
}

fn family_writable(family_dir: &Path) -> bool {
    match fs::metadata(family_dir) {
        Ok(meta) => meta.is_dir() && !meta.permissions().readonly() && probe_writable(family_dir),
        Err(_) => false,
    }
}

/// A read-only mode bit says little for a directory; creating and removing a
/// probe is the answer.
fn probe_writable(family_dir: &Path) -> bool {
    let probe = temporary_name(&family_dir.join(".writable"));
    match fs::create_dir(&probe) {
        Ok(()) => {
            let _ = fs::remove_dir(&probe);
            true
        }
        Err(_) => false,
    }
}

enum Mark {
    Marked,
    Absent,
    Failed,
}

fn mark_used(dir: &Path) -> Mark {
    match filetime::set_file_mtime(dir, filetime::FileTime::now()) {
        Ok(()) => Mark::Marked,
        Err(err) if err.kind() == ErrorKind::NotFound => Mark::Absent,
        Err(err) => {
            warn("could not mark a cached build as used", dir, &err);
            Mark::Failed
        }
    }
}

fn held() -> &'static Mutex<HashSet<PathBuf>> {
    static HELD: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    HELD.get_or_init(|| Mutex::new(HashSet::new()))
}

fn start_renewal() {
    static STARTED: OnceLock<()> = OnceLock::new();
    STARTED.get_or_init(|| {
        // Detached: a running thread never keeps the process alive past `main`.
        thread::spawn(|| loop {
            thread::sleep(RENEW_EVERY);
            let dirs: Vec<PathBuf> = held().lock().map(|set| set.iter().cloned().collect()).unwrap_or_default();
            for dir in dirs {
                if let Mark::Absent = mark_used(&dir) {
                    if let Ok(mut set) = held().lock() {
                        set.remove(&dir);
                    }
                    warn("a cached build this process holds was removed", &dir, &"no longer there");
                }
            }
        });
    });
}

/// Take `dir`, a content entry of a family, for as long as this process runs: its
/// mark is set now and renewed every hour. Answers `false` when the entry is no
/// longer there, which the caller treats as a miss.
pub fn hold_build(dir: &Path) -> bool {
    let Some(family) = dir.parent() else { return false };
    if !family_writable(family) {
        return dir.exists();
    }
    if let Mark::Absent = mark_used(dir) {
        return false;
    }
    if let Ok(mut set) = held().lock() {
        set.insert(dir.to_path_buf());
    }
    start_renewal();
    true
}

/// The key an index entry names; `None` for one absent or unparseable.
pub fn named_key(file: &Path) -> io::Result<Option<String>> {
    let text = match fs::read_to_string(file) {
        Ok(text) => text,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err),
    };
    Ok(serde_json::from_str::<serde_json::Value>(&text)
        .ok()
        .and_then(|value| value.get("key").and_then(|key| key.as_str().map(str::to_string))))
}

/// Replace the index entry `index_file` of the family in `family_dir` with
/// `content`, after marking the entry it supersedes, then reclaim the family.
/// A failed index write is the caller's error; a failed mark or reclaim is a warning.
pub fn replace_build_index(
    family_dir: &Path,
    index_file: &Path,
    content: &str,
    superseded: Option<&str>,
) -> io::Result<()> {
    let writable = family_writable(family_dir);
    if writable {
        if let Some(key) = superseded {
            mark_used(&family_dir.join(key));
        }
    }
    replace_index_file(index_file, content.as_bytes())?;
    if writable {
        reclaim_family(family_dir);
    }
    Ok(())
}

/// Reclaim the family in `family_dir` after this process placed a content entry in it.
pub fn reclaim_after_placing(family_dir: &Path) {
    if family_writable(family_dir) {
        reclaim_family(family_dir);
    }
}

fn reclaim_family(family_dir: &Path) {
    let names: Vec<String> = match fs::read_dir(family_dir) {
        Ok(entries) => entries.filter_map(|entry| entry.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).collect(),
        Err(err) => {
            warn("could not list a build cache to reclaim it", family_dir, &err);
            return;
        }
    };
    let mut named: HashSet<String> = HashSet::new();
    for name in names.iter().filter(|name| name.ends_with(INDEX_SUFFIX)) {
        match named_key(&family_dir.join(name)) {
            Ok(key) => named.extend(key),
            Err(err) => {
                // An index that cannot be read says nothing about what is named: reclaim nothing.
                warn("could not read a build index to reclaim the cache", family_dir, &err);
                return;
            }
        }
    }
    let cutoff = SystemTime::now().checked_sub(RECLAIM_AFTER).unwrap_or(SystemTime::UNIX_EPOCH);
    for name in names {
        if name.ends_with(INDEX_SUFFIX) || named.contains(&name) {
            continue;
        }
        let entry = family_dir.join(&name);
        let reclaimed = (|| -> io::Result<()> {
            if fs::symlink_metadata(&entry)?.modified()? > cutoff {
                return Ok(());
            }
            let doomed = temporary_name(&entry);
            fs::rename(&entry, &doomed)?;
            if doomed.is_dir() {
                fs::remove_dir_all(&doomed)
            } else {
                fs::remove_file(&doomed)
            }
        })();
        if let Err(err) = reclaimed {
            if err.kind() != ErrorKind::NotFound {
                warn("could not reclaim a superseded build", &entry, &err);
            }
        }
    }
}

/// The marks this process holds, for a test to start from nothing.
#[cfg(test)]
pub(crate) fn forget_held() {
    if let Ok(mut set) = held().lock() {
        set.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use filetime::{set_file_mtime, FileTime};

    fn aged(path: &Path) {
        let old = FileTime::from_system_time(SystemTime::now() - Duration::from_secs(48 * 60 * 60));
        set_file_mtime(path, old).unwrap();
    }

    fn build(family: &Path, index: &Path, key: &str) {
        let dir = family.join(key);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("libecho.so"), key).unwrap();
        assert!(hold_build(&dir));
        let current = named_key(index).unwrap();
        if current.as_deref() != Some(key) {
            replace_build_index(family, index, &library_index_text(key), current.as_deref()).unwrap();
        }
    }

    /// Library 1 is aged past a day when the third build replaces the index: it is
    /// reclaimed; library 2, just marked superseded, and library 3 remain.
    #[test]
    fn reclaims_an_aged_superseded_library_and_keeps_the_just_superseded_one() {
        forget_held();
        let family = tempfile::tempdir().unwrap();
        let index = family.path().join(library_index_name("/acme/echo"));
        build(family.path(), &index, "sha256-1");
        aged(&family.path().join("sha256-1"));
        build(family.path(), &index, "sha256-2");
        aged(&family.path().join("sha256-1"));
        aged(&family.path().join("sha256-2"));
        build(family.path(), &index, "sha256-3");
        assert!(!family.path().join("sha256-1").exists());
        assert!(family.path().join("sha256-2").exists());
        assert!(family.path().join("sha256-3").exists());
        assert_eq!(named_key(&index).unwrap().as_deref(), Some("sha256-3"));
    }

    #[cfg(unix)]
    #[test]
    fn a_read_only_family_is_neither_marked_nor_reclaimed() {
        use std::os::unix::fs::PermissionsExt;
        forget_held();
        let family = tempfile::tempdir().unwrap();
        let old = family.path().join("sha256-old");
        fs::create_dir(&old).unwrap();
        aged(&old);
        let before = fs::metadata(&old).unwrap().modified().unwrap();
        fs::set_permissions(family.path(), fs::Permissions::from_mode(0o555)).unwrap();
        // A privileged user can still write: nothing to prove then.
        let writable = probe_writable(family.path());
        if !writable {
            assert!(hold_build(&old));
            reclaim_after_placing(family.path());
        }
        fs::set_permissions(family.path(), fs::Permissions::from_mode(0o755)).unwrap();
        assert!(old.exists());
        if !writable {
            assert_eq!(fs::metadata(&old).unwrap().modified().unwrap(), before);
        }
    }
}
