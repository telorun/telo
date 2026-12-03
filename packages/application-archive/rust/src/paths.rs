use std::borrow::Cow;
use std::collections::HashSet;
use std::marker::PhantomData;

use unicode_normalization::{is_nfc, UnicodeNormalization};

use crate::bounds::ArchiveBounds;
use crate::errors::{malformed, too_large, ArchiveError};
use crate::sha256::Sha256Hasher;

pub(crate) const MAX_PATH_BYTES: usize = 1024;
pub(crate) const MAX_SEGMENT_BYTES: usize = 255;

/// A text as a refusal shows it: quoted and escaped.
pub(crate) fn quoted(text: &str) -> String {
    serde_json::Value::from(text).to_string()
}

fn has_control(text: &str) -> bool {
    text.chars().any(char::is_control)
}

/// The rule an archive path breaks, as a stable word, or `None` when it is valid.
pub fn path_violation(path: &str) -> Option<&'static str> {
    if path.is_empty() {
        return Some("path-empty");
    }
    if path.starts_with('/') {
        return Some("path-absolute");
    }
    if path.contains('\\') {
        return Some("path-backslash");
    }
    if has_control(path) {
        return Some("path-control-character");
    }
    if !is_nfc(path) {
        return Some("path-not-nfc");
    }
    if path.len() > MAX_PATH_BYTES {
        return Some("path-too-long");
    }
    path.split('/').find_map(|segment| match segment {
        "" => Some("path-empty-segment"),
        "." => Some("path-dot-segment"),
        ".." => Some("path-dotdot-segment"),
        _ if segment.len() > MAX_SEGMENT_BYTES => Some("path-segment-too-long"),
        _ => None,
    })
}

pub(crate) fn assert_path(path: &str) -> Result<(), ArchiveError> {
    match path_violation(path) {
        None => Ok(()),
        Some(reason) => {
            Err(malformed(reason, format!("The path {} is refused ({reason}).", quoted(path))))
        }
    }
}

/// The rule a link target breaks, or `None`. A target is relative text that may climb with `..`.
pub fn link_target_violation(target: &str) -> Option<&'static str> {
    if target.is_empty() {
        return Some("link-target-empty");
    }
    if target.starts_with('/') {
        return Some("link-target-absolute");
    }
    if target.contains('\\') {
        return Some("link-target-backslash");
    }
    if has_control(target) {
        return Some("link-target-control-character");
    }
    if target.len() > MAX_PATH_BYTES {
        return Some("link-target-too-long");
    }
    target.split('/').find_map(|segment| match segment {
        "" => Some("link-target-empty-segment"),
        "." => Some("link-target-dot-segment"),
        _ => None,
    })
}

/// Equal after NFC and case folding: two paths with one fold cannot share a case-insensitive filesystem.
pub(crate) fn fold_path(path: &str) -> Cow<'_, str> {
    if path.is_ascii() {
        if path.bytes().any(|byte| byte.is_ascii_uppercase()) {
            Cow::Owned(path.to_ascii_lowercase())
        } else {
            Cow::Borrowed(path)
        }
    } else {
        Cow::Owned(path.to_uppercase().to_lowercase().nfc().collect())
    }
}

/// The part of a folded path's hash a set keeps.
pub(crate) type FoldKey = [u8; 16];

pub(crate) fn fold_key(hash: &[u8; 32]) -> FoldKey {
    let mut key = [0; 16];
    key.copy_from_slice(&hash[..16]);
    key
}

/// What the tree built so far holds, so a new path can be refused when it equals an earlier one after
/// folding, sits below a file, or is a directory of a file. Paths are added in path order. It holds a
/// 16-byte hash per file and directory, never their text; two folds sharing one would refuse an
/// archive, and no collision goes unseen. The distinct directories are bounded as the entries are.
pub(crate) struct PathRegistry<H> {
    files: HashSet<FoldKey>,
    directories: HashSet<FoldKey>,
    max_directories: u64,
    /// The folded path added last, and where each of its directories ends with its hash.
    last: String,
    chain: Vec<(usize, [u8; 32])>,
    hasher: PhantomData<fn() -> H>,
}

impl<H: Sha256Hasher> PathRegistry<H> {
    /// `bounds` is the archive's, whose entry bound the distinct directories are held to as well.
    pub(crate) fn new(bounds: &ArchiveBounds) -> Self {
        Self {
            max_directories: bounds.max_entries,
            files: HashSet::new(),
            directories: HashSet::new(),
            last: String::new(),
            chain: Vec::new(),
            hasher: PhantomData,
        }
    }

    pub(crate) fn add(&mut self, path: &str) -> Result<(), ArchiveError> {
        let folded = fold_path(path);
        let common = folded.bytes().zip(self.last.bytes()).take_while(|(a, b)| a == b).count();
        let shared = self.chain.iter().take_while(|(end, _)| *end < common).count();
        self.chain.truncate(shared);

        // The directories the last path shares are known to hold no file of their own name.
        let mut below_file = false;
        let mut start = self.chain.last().map_or(0, |(end, _)| end + 1);
        while let Some(length) = folded[start..].find('/') {
            let hash = self.chained(&folded[start..start + length]);
            below_file |= self.files.contains(&fold_key(&hash));
            self.chain.push((start + length, hash));
            start += length + 1;
        }
        let key = fold_key(&self.chained(&folded[start..]));
        if self.directories.contains(&key) {
            return Err(malformed(
                "path-file-and-directory",
                format!("The path {} is also a directory of another path.", quoted(path)),
            ));
        }
        if self.files.contains(&key) {
            return Err(malformed(
                "path-collision",
                format!(
                    "The path {} equals another after Unicode normalization and case folding.",
                    quoted(path)
                ),
            ));
        }
        if below_file {
            return Err(malformed(
                "path-file-and-directory",
                format!("The path {} lies below a file.", quoted(path)),
            ));
        }
        for (_, hash) in &self.chain[shared..] {
            self.directories.insert(fold_key(hash));
            if self.directories.len() as u64 > self.max_directories {
                let bound = self.max_directories;
                return Err(too_large(
                    "too-many-entries",
                    format!("The archive holds more than {bound} directories."),
                ));
            }
        }
        self.files.insert(key);
        self.last = folded.into_owned();
        Ok(())
    }

    /// The hash of `segment` below the directory the chain ends with.
    fn chained(&self, segment: &str) -> [u8; 32] {
        let mut hasher = H::new();
        if let Some((_, parent)) = self.chain.last() {
            hasher.update(parent);
            hasher.update(b"/");
        }
        hasher.update(segment.as_bytes());
        hasher.finish()
    }
}
