//! A native directory on disk: judging a checked-in one, and putting a whole one in
//! place. Mirrors `../../../nodejs/src/bundle/staged-directory.ts`; measuring one
//! against its pin is `staged_entry.rs`'s, the only reader of it here.

use std::collections::HashSet;
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

use crate::bundle::files_integrity::{list_payload_files, PayloadFile};
use crate::bundle::layer_entry_rules::{describe_layer_violations, find_layer_violations, EntryScope};
use crate::cache_entries::temporary_name;

/// The entry rules of a layer, over one directory alone.
pub const DIRECTORY_SCOPE: EntryScope = EntryScope { root: "the directory", set: "the directory" };

/// Why the directory at `abs`, which no source stages, could not ship as it is:
/// what publish refuses of it, or `None`. Reads no file.
pub fn directory_problem(abs: &Path) -> std::io::Result<Option<String>> {
    let names = list_payload_files(abs, "")?;
    if names.is_empty() {
        return Ok(Some("it holds no file".to_string()));
    }
    let mut entries = Vec::new();
    for name in names {
        let file = abs.join(&name);
        let kind = fs::symlink_metadata(&file)?.file_type();
        if kind.is_symlink() {
            let link = fs::read_link(&file)?.to_string_lossy().replace('\\', "/");
            entries.push(PayloadFile::Link { name, link });
        } else if kind.is_file() {
            entries.push(PayloadFile::Regular { name, content: Vec::new(), executable: false });
        } else {
            return Ok(Some(format!("'{name}' is neither a file nor a symbolic link")));
        }
    }
    let violations = find_layer_violations(&entries, DIRECTORY_SCOPE);
    Ok((!violations.is_empty()).then(|| describe_layer_violations(&violations)))
}

/// How often a rename may lose to another process staging the same directory.
const REPLACE_ATTEMPTS: usize = 5;

/// Put a directory holding exactly `files` at `abs`: built whole beside it, under a
/// name of this process's own, and renamed into place, so a reader sees the old
/// directory or the new one and never a partial one. A copy another process put
/// there first stands when `matches` accepts it.
pub fn replace_directory(
    abs: &Path,
    files: &[PayloadFile],
    matches: impl Fn() -> std::io::Result<bool>,
) -> std::io::Result<()> {
    if let Some(parent) = abs.parent() {
        fs::create_dir_all(parent)?;
    }
    let built = temporary_name(abs);
    let placed = build_directory(&built, files).and_then(|()| place(&built, abs, matches));
    // Present unless it was renamed into place.
    match fs::remove_dir_all(&built) {
        Err(err) if err.kind() != ErrorKind::NotFound => placed.and(Err(err)),
        _ => placed,
    }
}

fn place(built: &Path, abs: &Path, matches: impl Fn() -> std::io::Result<bool>) -> std::io::Result<()> {
    let aside = built.with_extension("old");
    for attempt in 1.. {
        let Err(refused) = fs::rename(built, abs) else { return Ok(()) };
        if matches()? {
            return Ok(());
        }
        if attempt == REPLACE_ATTEMPTS {
            return Err(refused);
        }
        // What stands is not a copy of this directory: it is moved aside whole, and
        // back when nothing could take its place.
        match fs::rename(abs, &aside) {
            Err(err) if err.kind() == ErrorKind::NotFound => continue,
            other => other?,
        }
        let placed = fs::rename(built, abs);
        if let Err(failed) = placed {
            if fs::symlink_metadata(abs).is_err() {
                fs::rename(&aside, abs)?;
                return Err(failed);
            }
            remove_entry(&aside)?;
            continue;
        }
        return remove_entry(&aside);
    }
    Ok(())
}

/// Remove what was moved aside: a directory, or a file that stood where one belongs.
fn remove_entry(path: &Path) -> std::io::Result<()> {
    if fs::symlink_metadata(path)?.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
}

/// Write `files` into the new directory `root`: files first, so nothing is ever
/// written through a link, and each path once, so two names a case-insensitive
/// filesystem takes for one are an error rather than one file lost.
fn build_directory(root: &Path, files: &[PayloadFile]) -> std::io::Result<()> {
    fs::create_dir(root)?;
    let mut made: HashSet<PathBuf> = HashSet::from([root.to_path_buf()]);
    let mut at = |name: &str| -> std::io::Result<PathBuf> {
        let file = root.join(name);
        let parent = file.parent().unwrap_or(root).to_path_buf();
        if !made.contains(&parent) {
            fs::create_dir_all(&parent)?;
            made.insert(parent);
        }
        Ok(file)
    };
    for file in files {
        if let PayloadFile::Regular { name, content, executable } = file {
            let path = at(name)?;
            fs::OpenOptions::new().write(true).create_new(true).open(&path)?.write_all(content)?;
            set_mode(&path, *executable)?;
        }
    }
    for file in files {
        if let PayloadFile::Link { name, link } = file {
            write_link(link, &at(name)?)?;
        }
    }
    Ok(())
}

/// The mode a staged file is written with. Windows carries no execute bit.
#[cfg(unix)]
pub(crate) fn set_mode(path: &Path, executable: bool) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(if executable { 0o755 } else { 0o644 }))
}

#[cfg(windows)]
pub(crate) fn set_mode(_path: &Path, _executable: bool) -> std::io::Result<()> {
    Ok(())
}

#[cfg(unix)]
pub(crate) fn write_link(target: &str, path: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, path)
}

#[cfg(windows)]
pub(crate) fn write_link(target: &str, path: &Path) -> std::io::Result<()> {
    std::os::windows::fs::symlink_file(target, path)
}
