//! Fetching, extracting and writing what a module's `sources:` block stages, on
//! first use. Mirrors `../../../nodejs/src/bundle/source-staging.ts`: a file or a
//! directory is written only once it matches the pin, whole under a name of this
//! process's own renamed into place, so a reader sees the old one or the staged one
//! and never a partial write. No process locks the module directory: two staging one
//! entry at once each write the same bytes. Staging every entry of a module
//! (`telo release stage`) is the Node CLI's, which this runtime does not carry.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{ErrorKind, Read};
use std::path::Path;
use std::time::Duration;

use sha2::{Digest, Sha256};
use telo_analyzer::source_entries::{
    resolve_source_url, source_url_problem, ModuleSource, SourceEntry, SourcePin,
};
use ureq::Agent;

use crate::bundle::files_integrity::{compute_directory_digest, PayloadFile};
use crate::bundle::layer_entry_rules::{describe_layer_violations, find_layer_violations};
use crate::bundle::source_mirror::SourceMirror;
use crate::bundle::staged_directory::{replace_directory, set_mode, write_link, DIRECTORY_SCOPE};
use crate::bundle::staged_entry::{check_staged_entry, StagedEntryState};
use crate::bundle::tar::{read_archive_entries, ArchiveEntry};
use crate::cache_entries::temporary_name;
use telorun_oci_client::{resolve_location, EgressAgent, EgressRefusal};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const FETCH_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const MAX_ARCHIVE_BYTES: u64 = 512 * 1024 * 1024;
const MAX_EXTRACTED_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_REDIRECTS: usize = 10;

#[derive(Debug, thiserror::Error)]
pub enum StagingError {
    /// The archive could not be obtained: the network, the upstream, or the
    /// egress policy refused it.
    #[error("{0}")]
    Fetch(String),
    /// The archive was obtained and does not hold what its entry declares: the
    /// member is absent or ambiguous, the archive does not read, or the content
    /// differs from the pin.
    #[error("{0}")]
    Content(String),
    /// Anything else: a write that failed, a path that would stage outside the
    /// module.
    #[error("{0}")]
    Failed(String),
}

impl StagingError {
    /// The clause after "the file is staged by source 'x'", saying which kind of
    /// failure it was, so a failed write is never read as a bad pin. `what` is the
    /// entry: `file` or `directory`.
    pub fn describe(&self, what: &str) -> String {
        match self {
            StagingError::Fetch(detail) => format!("and its archive could not be fetched: {detail}"),
            StagingError::Content(detail) => format!("but its archive does not hold the pinned {what}: {detail}"),
            StagingError::Failed(detail) => format!("and staging it failed: {detail}"),
        }
    }
}

fn io_failed(err: std::io::Error) -> StagingError {
    StagingError::Failed(err.to_string())
}

/// What a staged entry is once [`ensure_staged_entry`] returns: staging leaves
/// nothing short of a match, and an unpinned entry is never staged.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EnsuredEntryState {
    Match,
    Unpinned,
}

/// GET `url`, following redirects here so each hop is vetted — by the egress
/// policy and by the rule a source's own url follows — and bounded in time and
/// size. With a source mirror the request goes to the mirror alone and no hop may
/// leave it.
fn fetch_archive(url: &str, mirror: Option<&SourceMirror>) -> Result<Vec<u8>, StagingError> {
    let asked = match mirror {
        Some(mirror) => format!("{url} through the source mirror {}", mirror.base),
        None => url.to_string(),
    };
    let agent = EgressAgent::new(
        Agent::config_builder()
            .http_status_as_error(false)
            .max_redirects(0)
            .timeout_connect(Some(CONNECT_TIMEOUT))
            .timeout_global(Some(FETCH_TIMEOUT))
            .build(),
    );
    let mut current = mirror.map_or_else(|| url.to_string(), |mirror| mirror.request_for(url));
    for hop in 0..=MAX_REDIRECTS {
        let mut response = agent.get(&current).call().map_err(|err| {
            StagingError::Fetch(match EgressRefusal::of(&err) {
                Some(refusal) => {
                    let request = if mirror.is_some() { &asked } else { &current };
                    format!("the archive request {request} was refused: {refusal}")
                }
                None => format!("could not fetch the archive {asked}: {err}"),
            })
        })?;
        let status = response.status();
        let location = status
            .is_redirection()
            .then(|| response.headers().get("location"))
            .flatten()
            .and_then(|value| value.to_str().ok())
            .map(str::to_string);
        if let Some(location) = location {
            if hop == MAX_REDIRECTS {
                break;
            }
            let next = resolve_location(&current, &location);
            if let Some(mirror) = mirror {
                if !mirror.holds(&next) {
                    return Err(StagingError::Fetch(format!(
                        "the archive request {asked} was redirected to {next}, away from the mirror"
                    )));
                }
                current = next;
                continue;
            }
            if let Some((_, detail)) = source_url_problem(&next) {
                return Err(StagingError::Fetch(format!(
                    "the archive request {url} was redirected to {next}: {detail}"
                )));
            }
            current = next;
            continue;
        }
        if !status.is_success() {
            return Err(StagingError::Fetch(format!(
                "the archive request {asked} answered {} {}",
                status.as_u16(),
                status.canonical_reason().unwrap_or("")
            )));
        }
        let mut bytes = Vec::new();
        response
            .body_mut()
            .as_reader()
            .take(MAX_ARCHIVE_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|err| StagingError::Fetch(format!("could not fetch the archive {asked}: {err}")))?;
        if bytes.len() as u64 > MAX_ARCHIVE_BYTES {
            return Err(StagingError::Fetch(format!(
                "the archive {asked} is larger than the {MAX_ARCHIVE_BYTES}-byte limit"
            )));
        }
        return Ok(bytes);
    }
    Err(StagingError::Fetch(format!(
        "the archive request {asked} was redirected more than {MAX_REDIRECTS} times"
    )))
}

fn member_name(name: &str) -> &str {
    let mut name = name;
    while let Some(rest) = name.strip_prefix("./") {
        name = rest;
    }
    name
}

/// One file out of an archive's entries.
fn extract_member(entries: Vec<ArchiveEntry>, member: &str) -> Result<(Vec<u8>, bool), StagingError> {
    let mut matches: Vec<PayloadFile> = entries
        .into_iter()
        .filter_map(|entry| match entry {
            ArchiveEntry::Payload(file) if member_name(file.name()) == member_name(member) => Some(file),
            _ => None,
        })
        .collect();
    if matches.len() > 1 {
        return Err(StagingError::Content(format!(
            "member '{member}' occurs {} times in the archive, so which file it names is ambiguous",
            matches.len()
        )));
    }
    match matches.pop() {
        None => Err(StagingError::Content(format!("member '{member}' is not in the archive"))),
        Some(PayloadFile::Link { .. }) => Err(StagingError::Content(format!(
            "member '{member}' is a symbolic link in the archive, not a file"
        ))),
        Some(PayloadFile::Regular { content, executable, .. }) => Ok((content, executable)),
    }
}

/// The segments of an archive path, `.` and empty ones dropped.
fn segments_of(name: &str) -> Vec<&str> {
    name.split('/').filter(|segment| !segment.is_empty() && *segment != ".").collect()
}

/// The path a segment list names once its `..` are applied, climbing out dropped.
fn resolved_segments<'a>(segments: &[&'a str]) -> Vec<&'a str> {
    let mut out = Vec::new();
    for segment in segments {
        if *segment == ".." {
            out.pop();
        } else {
            out.push(*segment);
        }
    }
    out
}

/// One directory out of an archive's entries: every file and link beneath `member`
/// (`.` for the whole archive), by path relative to it. A hard link is the file it
/// names. Nothing of it may leave the directory: a name or a link's target that
/// does, a link leading to anything but a file of the directory, and an entry that
/// is no file or link refuse it whole. Without `execute_bits` no file of it is
/// executable.
fn extract_directory(
    entries: &[ArchiveEntry],
    member: &str,
    execute_bits: bool,
) -> Result<Vec<PayloadFile>, StagingError> {
    let refuse = |reason: String| StagingError::Content(format!("member '{member}' {reason}"));
    let prefix = segments_of(member);
    if prefix.contains(&"..") {
        return Err(refuse("points outside the archive".into()));
    }
    let mut inside: Vec<(String, &ArchiveEntry)> = Vec::new();
    let mut present = prefix.is_empty();
    for entry in entries {
        let segments = segments_of(entry.name());
        if segments.contains(&"..") {
            if segments.starts_with(&prefix) || resolved_segments(&segments).starts_with(&prefix) {
                return Err(refuse(format!("cannot be staged: the archive path '{}' leads through '..'", entry.name())));
            }
            continue;
        }
        if !segments.starts_with(&prefix) {
            continue;
        }
        let is_directory = matches!(entry, ArchiveEntry::Other { kind: "directory", .. });
        if segments.len() == prefix.len() {
            if !is_directory && !prefix.is_empty() {
                let what = match entry {
                    ArchiveEntry::Payload(PayloadFile::Link { .. }) => "a symbolic link",
                    _ => "one file",
                };
                return Err(refuse(format!("is {what} in the archive, not a directory")));
            }
            present = true;
            continue;
        }
        present = true;
        if !is_directory {
            inside.push((segments[prefix.len()..].join("/"), entry));
        }
    }
    if !present {
        return Err(refuse("is not in the archive".into()));
    }
    if inside.is_empty() {
        return Err(refuse("holds no file in the archive".into()));
    }

    let by_name: HashMap<&str, &ArchiveEntry> = inside.iter().map(|(name, entry)| (name.as_str(), *entry)).collect();
    let mut files = Vec::new();
    let mut problems = Vec::new();
    let unshippable = |text: &str| text.contains(['\\', '\0']);
    for (name, entry) in &inside {
        let link = match entry {
            ArchiveEntry::Payload(PayloadFile::Link { link, .. }) => link.as_str(),
            _ => "",
        };
        if unshippable(name) || unshippable(link) {
            problems.push(format!("  '{name}': holds a character no path of a module may"));
            continue;
        }
        let file = match entry {
            ArchiveEntry::Other { kind, .. } => {
                problems.push(format!("  '{name}': is a {kind}; only files and links can ship"));
                continue;
            }
            ArchiveEntry::HardLink { target, .. } => match hard_linked_file(target, &prefix, &by_name) {
                Some(file) => file,
                None => {
                    problems.push(format!(
                        "  '{name}' → '{target}': is a hard link to nothing that is a file of the directory"
                    ));
                    continue;
                }
            },
            ArchiveEntry::Payload(file) => file,
        };
        files.push(match file {
            PayloadFile::Link { link, .. } => PayloadFile::Link { name: name.clone(), link: link.clone() },
            PayloadFile::Regular { content, executable, .. } => PayloadFile::Regular {
                name: name.clone(),
                content: content.clone(),
                executable: execute_bits && *executable,
            },
        });
    }
    let violations = find_layer_violations(&files, DIRECTORY_SCOPE);
    if !violations.is_empty() {
        problems.push(describe_layer_violations(&violations));
    }
    if !problems.is_empty() {
        return Err(refuse(format!(
            "cannot be staged, because an entry of it would not stay a file of the directory:\n{}",
            problems.join("\n")
        )));
    }
    Ok(files)
}

/// The file a hard link names, through any chain of them, within the directory.
fn hard_linked_file<'a>(
    start: &'a str,
    prefix: &[&str],
    by_name: &HashMap<&str, &'a ArchiveEntry>,
) -> Option<&'a PayloadFile> {
    let mut visited: HashSet<String> = HashSet::new();
    let mut target = start;
    loop {
        let segments = segments_of(target);
        if segments.contains(&"..") || !segments.starts_with(prefix) {
            return None;
        }
        let name = segments[prefix.len()..].join("/");
        let entry = by_name.get(name.as_str())?;
        if !visited.insert(name) {
            return None;
        }
        match entry {
            ArchiveEntry::Payload(file @ PayloadFile::Regular { .. }) => return Some(file),
            ArchiveEntry::HardLink { target: next, .. } => target = next,
            _ => return None,
        }
    }
}

/// Refuse an entry whose parent path crosses a symbolic link or a non-directory
/// on disk: the path is confined as text, but a checked-out link would carry the
/// write below it outside the module.
fn assert_confined(dir: &Path, entry_path: &str) -> Result<(), StagingError> {
    let segments: Vec<&str> = entry_path.split('/').collect();
    let mut current = dir.to_path_buf();
    for segment in &segments[..segments.len().saturating_sub(1)] {
        current.push(segment);
        let metadata = match fs::symlink_metadata(&current) {
            Ok(metadata) => metadata,
            Err(err) if err.kind() == ErrorKind::NotFound => return Ok(()),
            Err(err) => return Err(io_failed(err)),
        };
        let relative = current.strip_prefix(dir).unwrap_or(&current).display().to_string();
        if metadata.file_type().is_symlink() {
            return Err(StagingError::Failed(format!(
                "'{relative}' is a symbolic link on disk; staging below it would write outside the module. Replace it with a directory."
            )));
        }
        if !metadata.is_dir() {
            return Err(StagingError::Failed(format!(
                "'{relative}' exists on disk and is not a directory."
            )));
        }
    }
    Ok(())
}

/// Replace `abs` in one step, so a concurrent reader sees the old entry or the
/// new one and never a partial write.
fn replace_entry(abs: &Path, write: impl FnOnce(&Path) -> std::io::Result<()>) -> Result<(), StagingError> {
    if let Some(parent) = abs.parent() {
        fs::create_dir_all(parent).map_err(io_failed)?;
    }
    let temp = temporary_name(abs);
    let written = write(&temp).and_then(|()| fs::rename(&temp, abs));
    if let Err(err) = written {
        let _ = fs::remove_file(&temp);
        return Err(io_failed(err));
    }
    Ok(())
}

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Every entry of the archive a source names.
fn read_archive(
    source: &ModuleSource,
    url: &str,
    mirror: Option<&SourceMirror>,
) -> Result<Vec<ArchiveEntry>, StagingError> {
    let archive = fetch_archive(url, mirror)?;
    read_archive_entries(&archive, MAX_EXTRACTED_BYTES).map_err(|err| {
        StagingError::Content(format!("the archive {url} does not read as {}: {err}{}", source.archive, served_by(mirror)))
    })
}

/// How a refusal of an archive's content names the mirror that served it.
fn served_by(mirror: Option<&SourceMirror>) -> String {
    mirror.map_or_else(String::new, |mirror| format!(" (served by the source mirror {})", mirror.base))
}

/// Write one file entry out of its archive's entries, once its bytes and execute
/// bit match the pin. `matches` says whether what stands there does.
fn stage_file_entry(
    abs: &Path,
    entries: Vec<ArchiveEntry>,
    member: &str,
    pin: &SourcePin,
    served: &str,
    matches: impl Fn() -> std::io::Result<bool>,
) -> Result<(), StagingError> {
    let (content, executable) = extract_member(entries, member)?;
    let digest = sha256_hex(&content);
    if digest != pin.sha256 {
        return Err(StagingError::Content(format!(
            "member '{member}' hashes to sha256 {digest}, but the pin is {}{served}",
            pin.sha256
        )));
    }
    if executable != pin.executable {
        return Err(StagingError::Content(format!(
            "member '{member}' is {}executable, but the pin says executable: {}{served}",
            if executable { "" } else { "not " },
            pin.executable
        )));
    }
    let replaced = replace_entry(abs, |temp| {
        fs::write(temp, &content)?;
        set_mode(temp, executable)
    });
    // Windows refuses to replace a library another process has staged and loaded.
    if replaced.is_err() && matches().map_err(io_failed)? {
        return Ok(());
    }
    replaced
}

/// Put one directory entry out of its archive's entries in place whole, once its
/// digest matches the pin. `matches` says whether what stands there does.
fn stage_directory_entry(
    abs: &Path,
    entries: &[ArchiveEntry],
    member: &str,
    execute_bits: bool,
    sha256: &str,
    served: &str,
    matches: impl Fn() -> std::io::Result<bool>,
) -> Result<(), StagingError> {
    let files = extract_directory(entries, member, execute_bits)?;
    let digest = compute_directory_digest(&files, execute_bits);
    if digest != sha256 {
        return Err(StagingError::Content(format!(
            "member '{member}' hashes to sha256 {digest} as a directory, but the pin is {sha256}{served}"
        )));
    }
    replace_directory(abs, &files, matches).map_err(io_failed)
}

fn stage_link_entry(dir: &Path, path: &str, target: &str) -> Result<(), StagingError> {
    assert_confined(dir, path)?;
    let abs = dir.join(path);
    let stored = fs::symlink_metadata(&abs)
        .ok()
        .filter(|metadata| metadata.file_type().is_symlink())
        .and_then(|_| fs::read_link(&abs).ok());
    if stored.is_some_and(|stored| stored.to_string_lossy().replace('\\', "/") == target) {
        return Ok(());
    }
    replace_entry(&abs, |temp| write_link(target, temp))
}

/// Bring one staged entry to its pin, staging it when it is missing or no longer
/// matches — following a link through its source to the file it leads to, and
/// creating the links on the way. An unpinned entry is returned as it is, never
/// staged.
pub fn ensure_staged_entry(
    dir: &Path,
    source: &ModuleSource,
    entry: &SourceEntry,
) -> Result<EnsuredEntryState, StagingError> {
    ensure_staged_entry_through(dir, source, entry, || {
        SourceMirror::of_process().map_err(|err| StagingError::Failed(err.message))
    })
}

fn ensure_staged_entry_through(
    dir: &Path,
    source: &ModuleSource,
    entry: &SourceEntry,
    mirror: impl Fn() -> Result<Option<SourceMirror>, StagingError>,
) -> Result<EnsuredEntryState, StagingError> {
    match check_staged_entry(dir, source, entry).map_err(io_failed)? {
        StagedEntryState::Match => return Ok(EnsuredEntryState::Match),
        StagedEntryState::Unpinned => return Ok(EnsuredEntryState::Unpinned),
        StagedEntryState::Missing(_) | StagedEntryState::Mismatch(_) => {}
    }

    let mut links: Vec<(&str, &str)> = Vec::new();
    let mut staged = entry;
    let upstream = loop {
        match staged {
            SourceEntry::File { upstream, pin, .. } => break pin.as_ref().map(|_| upstream),
            SourceEntry::Directory { upstream, pin, .. } => break pin.as_ref().map(|_| upstream),
            SourceEntry::Link { path, target, resolved, .. } => {
                if links.iter().any(|(seen, _)| seen == path) {
                    return Err(StagingError::Failed(format!(
                        "the link '{}' of source '{}' leads back to '{path}'",
                        entry.path(),
                        source.name
                    )));
                }
                links.push((path, target));
                staged = source.entries.iter().find(|candidate| candidate.path() == resolved).ok_or_else(|| {
                    StagingError::Failed(format!(
                        "the link '{path}' of source '{}' leads to no entry of that source",
                        source.name
                    ))
                })?;
            }
        }
    };
    let Some(upstream) = upstream else {
        return Ok(EnsuredEntryState::Unpinned);
    };
    let url = resolve_source_url(source, upstream);
    let mirror = mirror()?;

    let matches = || Ok(check_staged_entry(dir, source, staged)? == StagedEntryState::Match);
    if !matches().map_err(io_failed)? {
        let path = staged.path();
        eprintln!("telo: staging '{path}' of the module at {} from {url}", dir.display());
        assert_confined(dir, path)?;
        let entries = read_archive(source, &url, mirror.as_ref())?;
        let served = served_by(mirror.as_ref());
        let abs = dir.join(path);
        match staged {
            SourceEntry::File { member, pin: Some(pin), .. } => {
                stage_file_entry(&abs, entries, member, pin, &served, matches)?
            }
            SourceEntry::Directory { member, execute_bits, pin: Some(pin), .. } => {
                stage_directory_entry(&abs, &entries, member, *execute_bits, &pin.sha256, &served, matches)?
            }
            _ => return Ok(EnsuredEntryState::Unpinned),
        }
    }
    for (path, target) in links.iter().rev() {
        stage_link_entry(dir, path, target)?;
    }
    Ok(EnsuredEntryState::Match)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Write;
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use telo_analyzer::source_entries::read_module_sources;

    const LIB: &[u8] = b"\x7fELF library bytes";

    fn archive() -> Vec<u8> {
        let mut builder = tar::Builder::new(Vec::new());
        let mut header = tar::Header::new_gnu();
        header.set_size(LIB.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        builder.append_data(&mut header, "package/lib/libx.so.1", LIB).unwrap();
        let mut entry = |kind: tar::EntryType, name: &str, link: Option<&str>, content: &[u8]| {
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(kind);
            header.set_size(content.len() as u64);
            header.set_mode(0o755);
            match link {
                Some(link) => builder.append_link(&mut header, name, link).unwrap(),
                None => builder.append_data(&mut header, name, content).unwrap(),
            }
        };
        // What `git archive` writes first: a PAX global header, not a member.
        entry(tar::EntryType::XGlobalHeader, "pax_global_header", None, b"52 comment=0123456789abcdef0123456789abcdef01234567\n");
        entry(tar::EntryType::Directory, "package/runtime/", None, b"");
        entry(tar::EntryType::Regular, "package/runtime/bin/tool", None, LIB);
        entry(tar::EntryType::Link, "package/runtime/again", Some("package/runtime/bin/tool"), b"");
        entry(tar::EntryType::Symlink, "package/runtime/tool", Some("bin/tool"), b"");
        let tar = builder.into_inner().unwrap();
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        gz.write_all(&tar).unwrap();
        gz.finish().unwrap()
    }

    /// Serves the archive at `/lib-1.0.0.tgz` and 404 elsewhere, counting requests.
    fn serve() -> (String, Arc<AtomicUsize>) {
        let (base, requests, _) = serve_recording();
        (base, requests)
    }

    /// [`serve`], with every request target in order; `/mirror` answers as a source mirror
    /// holding the archive and `/away` redirects to the upstream.
    fn serve_recording() -> (String, Arc<AtomicUsize>, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let requests = Arc::new(AtomicUsize::new(0));
        let counted = Arc::clone(&requests);
        let recorded = Arc::new(Mutex::new(Vec::new()));
        let targets = Arc::clone(&recorded);
        let body = archive();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") && stream.read(&mut byte).is_ok_and(|n| n == 1) {
                    head.push(byte[0]);
                }
                counted.fetch_add(1, Ordering::SeqCst);
                let target = String::from_utf8_lossy(&head).split(' ').nth(1).unwrap_or("").to_string();
                targets.lock().unwrap().push(target.clone());
                if target.starts_with("/away?") {
                    let _ = write!(stream, "HTTP/1.1 302 Found\r\nLocation: https://up.invalid/lib-1.0.0.tgz\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                    continue;
                }
                let found = target == "/lib-1.0.0.tgz" || target.starts_with("/mirror?");
                let (status, payload): (&str, &[u8]) = if found { ("200 OK", &body) } else { ("404 Not Found", b"") };
                let _ = write!(stream, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", payload.len());
                let _ = stream.write_all(payload);
            }
        });
        (base, requests, recorded)
    }

    fn source(url: &str, sha256: &str) -> ModuleSource {
        let read = read_module_sources(&json!({ "sources": { "lib": {
            "version": "1.0.0", "purl": "pkg:generic/lib", "url": url, "archive": "tar.gz", "notices": ["LICENSE"],
            "entries": {
                "native/libx.so.1": { "upstream": "x", "member": "package/lib/libx.so.1", "sha256": sha256, "executable": false },
                "native/libx.so": { "target": "libx.so.1" },
                "native/unpinned.so": { "upstream": "x", "member": "package/lib/libx.so.1" },
            },
        } } }));
        assert_eq!(read.problems, []);
        read.sources.into_iter().next().unwrap()
    }

    fn entry<'a>(source: &'a ModuleSource, path: &str) -> &'a SourceEntry {
        source.entries.iter().find(|candidate| candidate.path() == path).unwrap()
    }

    #[test]
    fn stages_a_missing_file_and_the_link_leading_to_it() {
        let (base, requests) = serve();
        let dir = tempfile::tempdir().unwrap();
        let lib = source(&format!("{base}/lib-{{version}}.tgz"), &sha256_hex(LIB));
        let state = ensure_staged_entry(dir.path(), &lib, entry(&lib, "native/libx.so")).unwrap();
        assert_eq!(state, EnsuredEntryState::Match);
        assert_eq!(fs::read(dir.path().join("native/libx.so")).unwrap(), LIB);
        assert_eq!(requests.load(Ordering::SeqCst), 1);

        // Already matching: no second fetch.
        ensure_staged_entry(dir.path(), &lib, entry(&lib, "native/libx.so.1")).unwrap();
        assert_eq!(requests.load(Ordering::SeqCst), 1);
    }

    /// The entries of an archive holding `runtime/`, with one more.
    fn runtime_entries(extra: Option<ArchiveEntry>) -> Vec<ArchiveEntry> {
        let file = |name: &str| {
            ArchiveEntry::Payload(PayloadFile::Regular { name: name.into(), content: LIB.into(), executable: false })
        };
        let mut entries = vec![file("./runtime/bin/tool"), file("other/x")];
        entries.extend(extra);
        entries
    }

    /// The archive's `package/runtime`, its hard link staged as the file it names.
    fn runtime() -> Vec<PayloadFile> {
        let file = |name: &str| PayloadFile::Regular { name: name.into(), content: LIB.into(), executable: true };
        vec![file("again"), file("bin/tool"), PayloadFile::Link { name: "tool".into(), link: "bin/tool".into() }]
    }

    #[cfg(unix)]
    #[test]
    fn stages_a_directory_whole_over_what_stood_there() {
        use crate::bundle::files_integrity::{list_payload_files, read_payload_file};
        let (base, requests) = serve();
        let dir = tempfile::tempdir().unwrap();
        let abs = dir.path().join("native/runtime");
        fs::create_dir_all(&abs).unwrap();
        fs::write(abs.join("stale"), "an older release").unwrap();
        let stage = |sha256: &str| {
            let read = read_module_sources(&json!({
                "native": [{ "name": "runtime", "format": "tree", "os": "linux", "arch": "amd64", "entry": "directory", "path": "native/runtime" }],
                "sources": { "runtime": {
                    "version": "1.0.0", "purl": "pkg:generic/runtime", "url": format!("{base}/lib-{{version}}.tgz"),
                    "archive": "tar.gz", "notices": ["LICENSE"],
                    "entries": { "native/runtime": { "upstream": "x", "member": "package/runtime", "sha256": sha256 } },
                } },
            }));
            assert_eq!(read.problems, []);
            ensure_staged_entry(dir.path(), &read.sources[0], &read.sources[0].entries[0])
        };

        let refused = stage(&"0".repeat(64)).unwrap_err();
        assert!(refused.to_string().contains("as a directory, but the pin is"), "{refused}");
        assert!(abs.join("stale").exists());

        let pin = compute_directory_digest(&runtime(), true);
        assert_eq!(stage(&pin).unwrap(), EnsuredEntryState::Match);
        let placed: Vec<PayloadFile> =
            list_payload_files(&abs, "").unwrap().iter().map(|name| read_payload_file(&abs, name).unwrap()).collect();
        assert_eq!(placed, runtime());
        let beside: Vec<_> = fs::read_dir(dir.path().join("native")).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(beside, ["runtime"]);

        // Already matching: no third fetch.
        stage(&pin).unwrap();
        assert_eq!(requests.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn stages_a_dot_member_past_the_archives_pax_global_header() {
        let (base, _requests) = serve();
        let dir = tempfile::tempdir().unwrap();
        let stage = |sha256: &str| {
            let read = read_module_sources(&json!({
                "native": [{ "name": "all", "format": "tree", "os": "linux", "arch": "amd64", "entry": "directory", "path": "native/all" }],
                "sources": { "all": {
                    "version": "1.0.0", "purl": "pkg:generic/all", "url": format!("{base}/lib-{{version}}.tgz"),
                    "archive": "tar.gz", "notices": ["LICENSE"],
                    "entries": { "native/all": { "upstream": "x", "member": ".", "sha256": sha256 } },
                } },
            }));
            assert_eq!(read.problems, []);
            ensure_staged_entry(dir.path(), &read.sources[0], &read.sources[0].entries[0])
        };

        let refused = stage(&"0".repeat(64)).unwrap_err();
        assert!(refused.to_string().contains("as a directory, but the pin is"), "{refused}");

        let file = |name: &str, executable: bool| PayloadFile::Regular {
            name: name.into(),
            content: LIB.into(),
            executable,
        };
        let whole = vec![
            file("package/lib/libx.so.1", false),
            file("package/runtime/again", true),
            file("package/runtime/bin/tool", true),
            PayloadFile::Link { name: "package/runtime/tool".into(), link: "bin/tool".into() },
        ];
        let pin = compute_directory_digest(&whole, true);
        assert_eq!(stage(&pin).unwrap(), EnsuredEntryState::Match);
    }

    #[test]
    fn refuses_a_directory_an_entry_of_which_would_leave_it() {
        let link = |link: &str| ArchiveEntry::Payload(PayloadFile::Link { name: "runtime/out".into(), link: link.into() });
        let hard = |target: &str| ArchiveEntry::HardLink { name: "runtime/out".into(), target: target.into() };
        let cases = [
            (link("../other/x"), "'out' → '../other/x': escapes the directory"),
            (link("/etc/passwd"), "is absolute, so it escapes the directory"),
            (hard("other/x"), "is a hard link to nothing that is a file of the directory"),
            (ArchiveEntry::Other { name: "runtime/out".into(), kind: "fifo" }, "is a fifo; only files and links can ship"),
            (ArchiveEntry::Other { name: "x/../runtime/out".into(), kind: "fifo" }, "leads through '..'"),
        ];
        for (extra, reason) in cases {
            let refused = extract_directory(&runtime_entries(Some(extra)), "runtime", true).unwrap_err();
            assert!(matches!(&refused, StagingError::Content(detail) if detail.contains(reason)), "{refused}");
        }
        for (member, reason) in [("other/x", "is one file in the archive"), ("gone", "is not in the archive")] {
            let refused = extract_directory(&runtime_entries(None), member, true).unwrap_err().to_string();
            assert!(refused.contains(reason), "{refused}");
        }
    }

    /// A read-only directory refuses the replacement, as Windows does for a loaded library.
    #[cfg(unix)]
    #[test]
    fn keeps_a_copy_that_matches_when_it_cannot_replace_it() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let native = dir.path().join("native");
        fs::create_dir(&native).unwrap();
        let abs = native.join("libx.so.1");
        fs::write(&abs, LIB).unwrap();
        fs::set_permissions(&native, fs::Permissions::from_mode(0o555)).unwrap();
        let pin = SourcePin { sha256: sha256_hex(LIB), executable: false };
        let stage = |matches: bool| {
            let entries = read_archive_entries(&archive(), MAX_EXTRACTED_BYTES).unwrap();
            stage_file_entry(&abs, entries, "package/lib/libx.so.1", &pin, "", || Ok(matches))
        };
        // Root writes into a read-only directory, so nothing is refused there.
        let refuses = fs::write(native.join("probe"), b"").is_err();
        let (kept, refused) = (stage(true), stage(false));
        fs::set_permissions(&native, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(kept.is_ok(), "{kept:?}");
        assert_eq!(refused.is_err(), refuses, "{refused:?}");
    }

    #[test]
    fn stages_a_stale_file_again() {
        let (base, _) = serve();
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("native")).unwrap();
        fs::write(dir.path().join("native/libx.so.1"), "an older release").unwrap();
        let lib = source(&format!("{base}/lib-{{version}}.tgz"), &sha256_hex(LIB));
        assert_eq!(
            ensure_staged_entry(dir.path(), &lib, entry(&lib, "native/libx.so.1")).unwrap(),
            EnsuredEntryState::Match
        );
        assert_eq!(fs::read(dir.path().join("native/libx.so.1")).unwrap(), LIB);
    }

    #[test]
    fn refuses_bytes_that_do_not_match_the_pin_and_writes_nothing() {
        let (base, _) = serve();
        let dir = tempfile::tempdir().unwrap();
        let lib = source(&format!("{base}/lib-{{version}}.tgz"), &"0".repeat(64));
        match ensure_staged_entry(dir.path(), &lib, entry(&lib, "native/libx.so.1")) {
            Err(StagingError::Content(detail)) => assert!(detail.contains("hashes to sha256"), "{detail}"),
            other => panic!("expected a pin mismatch, got {other:?}"),
        }
        assert!(!dir.path().join("native/libx.so.1").exists());
    }

    #[cfg(unix)]
    #[test]
    fn reports_a_failure_that_is_neither_a_fetch_nor_the_archive_content_as_neither() {
        let (base, requests) = serve();
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), dir.path().join("native")).unwrap();
        let lib = source(&format!("{base}/lib-{{version}}.tgz"), &sha256_hex(LIB));
        match ensure_staged_entry(dir.path(), &lib, entry(&lib, "native/libx.so.1")) {
            Err(StagingError::Failed(detail)) => assert!(detail.contains("'native' is a symbolic link"), "{detail}"),
            other => panic!("expected a staging failure, got {other:?}"),
        }
        assert_eq!(requests.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn reports_an_upstream_that_cannot_provide_the_archive_as_a_fetch_failure() {
        let (base, _) = serve();
        let dir = tempfile::tempdir().unwrap();
        let lib = source(&format!("{base}/gone-{{version}}.tgz"), &sha256_hex(LIB));
        match ensure_staged_entry(dir.path(), &lib, entry(&lib, "native/libx.so.1")) {
            Err(StagingError::Fetch(detail)) => assert!(detail.contains("gone-1.0.0.tgz answered 404"), "{detail}"),
            other => panic!("expected a fetch failure, got {other:?}"),
        }
    }

    #[test]
    fn returns_an_unpinned_entry_without_fetching_it() {
        let (base, requests) = serve();
        let dir = tempfile::tempdir().unwrap();
        let lib = source(&format!("{base}/lib-{{version}}.tgz"), &sha256_hex(LIB));
        assert_eq!(
            ensure_staged_entry(dir.path(), &lib, entry(&lib, "native/unpinned.so")).unwrap(),
            EnsuredEntryState::Unpinned
        );
        assert_eq!(requests.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn a_source_mirror_is_asked_alone_for_the_upstream_url() {
        let (base, _, targets) = serve_recording();
        let upstream = "https://up.invalid/lib-{version}.tgz";
        let asked = format!("?url={}", telorun_oci_client::percent_encode("https://up.invalid/lib-1.0.0.tgz"));
        let stage = |at: &str, sha256: &str| {
            let dir = tempfile::tempdir().unwrap();
            let lib = source(upstream, sha256);
            let mirror = SourceMirror::parse(Some(&format!("{base}{at}"))).unwrap();
            ensure_staged_entry_through(dir.path(), &lib, entry(&lib, "native/libx.so.1"), || Ok(mirror.clone()))
        };
        let good = sha256_hex(LIB);
        assert_eq!(stage("/mirror", &good).unwrap(), EnsuredEntryState::Match);
        let refusals = [
            ("/gone", good.clone(), format!("through the source mirror {base}/gone answered 404")),
            ("/away", good, "was redirected to https://up.invalid/lib-1.0.0.tgz, away from the mirror".to_string()),
            ("/mirror", "0".repeat(64), format!("served by the source mirror {base}/mirror")),
        ];
        for (at, sha256, message) in refusals {
            let refused = stage(at, &sha256).unwrap_err().to_string();
            assert!(refused.contains(&message), "{refused}");
        }
        let expected: Vec<String> = ["/mirror", "/gone", "/away", "/mirror"].iter().map(|at| format!("{at}{asked}")).collect();
        assert_eq!(*targets.lock().unwrap(), expected);
    }
}
