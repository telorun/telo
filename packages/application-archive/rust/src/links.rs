use std::collections::HashSet;

use crate::bounds::ArchiveBounds;
use crate::errors::{malformed, too_large, ArchiveError};
use crate::paths::{fold_key, fold_path, quoted};
use crate::sha256::{sha256, Sha256Hasher};

/// What is held of the links is made in pieces of this size, so growing never copies it.
const PIECE_BYTES: usize = 64 * 1024;

/// The links of a tree, their text held to its bound.
pub(crate) struct LinkTargets {
    /// `<path>\0<target>\0` of each; neither holds a NUL.
    pieces: Vec<String>,
    bytes: u64,
    max_bytes: u64,
}

impl LinkTargets {
    pub(crate) fn new(bounds: &ArchiveBounds) -> Self {
        Self { pieces: Vec::new(), bytes: 0, max_bytes: bounds.max_link_bytes }
    }

    pub(crate) fn add(&mut self, path: &str, target: &str) -> Result<(), ArchiveError> {
        let bytes = path.len() + target.len();
        self.bytes += bytes as u64;
        if self.bytes > self.max_bytes {
            let bound = self.max_bytes;
            return Err(too_large(
                "too-much-link-text",
                format!("The archive's link paths and targets hold more than {bound} bytes."),
            ));
        }
        if self.pieces.last().is_none_or(|piece| piece.capacity() - piece.len() < bytes + 2) {
            self.pieces.push(String::with_capacity(PIECE_BYTES.max(bytes + 2)));
        }
        if let Some(piece) = self.pieces.last_mut() {
            for text in [path, "\0", target, "\0"] {
                piece.push_str(text);
            }
        }
        Ok(())
    }

    fn iter(&self) -> impl Iterator<Item = (&str, &str)> {
        self.pieces.iter().flat_map(|piece| {
            let mut texts = piece.split_terminator('\0');
            std::iter::from_fn(move || Some((texts.next()?, texts.next()?)))
        })
    }

    /// Holds every link to the tree: a target may climb with `..` but never above the root, and a walk
    /// through its target never crosses another link, so no consumer that follows one can leave the tree.
    pub(crate) fn check_confinement<H: Sha256Hasher>(&self) -> Result<(), ArchiveError> {
        let key = |path: &str| fold_key(&sha256::<H>(fold_path(path).as_bytes()));
        let link_paths: HashSet<_> = self.iter().map(|(path, _)| key(path)).collect();
        for (path, target) in self.iter() {
            let mut stack: Vec<&str> = path.split('/').collect();
            stack.pop();
            let last = target.split('/').count() - 1;
            for (i, segment) in target.split('/').enumerate() {
                if segment != ".." {
                    stack.push(segment);
                } else if stack.pop().is_none() {
                    return Err(malformed(
                        "link-escapes-tree",
                        format!("The link {} points above the tree.", quoted(path)),
                    ));
                }
                if i < last && link_paths.contains(&key(&stack.join("/"))) {
                    return Err(malformed(
                        "link-through-link",
                        format!("The link {} points through another link.", quoted(path)),
                    ));
                }
            }
        }
        Ok(())
    }
}
