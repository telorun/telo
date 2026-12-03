
use crate::sha256::{to_hex, Sha256Hasher};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ListingMode {
    Plain,
    Executable,
    Link,
}

impl ListingMode {
    pub(crate) fn of(executable: bool) -> Self {
        if executable {
            Self::Executable
        } else {
            Self::Plain
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Plain => "644",
            Self::Executable => "755",
            Self::Link => "link",
        }
    }
}

pub const LISTING_HEADER: &str = "telo-archive-1\n";

/// The digest listing `telo-archive-1`, hashed as entries arrive in path order. The index entry, which
/// travels first in the tar but sorts by its own path, is held until its place comes.
pub(crate) struct ListingDigest<H> {
    hasher: H,
    held: Option<(String, String)>,
}

impl<H: Sha256Hasher> ListingDigest<H> {
    pub(crate) fn new() -> Self {
        let mut hasher = H::new();
        hasher.update(LISTING_HEADER.as_bytes());
        Self { hasher, held: None }
    }

    /// Holds the line of an entry that is out of order in the tar.
    pub(crate) fn hold(&mut self, path: &str, mode: ListingMode, size: u64, sha256: &[u8; 32]) {
        self.held = Some((path.to_owned(), line_of(path, mode, size, sha256)));
    }

    pub(crate) fn add(&mut self, path: &str, mode: ListingMode, size: u64, sha256: &[u8; 32]) {
        if let Some((held, line)) = &self.held {
            if held.as_str() < path {
                self.hasher.update(line.as_bytes());
                self.held = None;
            }
        }
        self.hasher.update(line_of(path, mode, size, sha256).as_bytes());
    }

    /// `sha256:<hex>` of the whole listing.
    pub(crate) fn finish(mut self) -> String {
        if let Some((_, line)) = self.held.take() {
            self.hasher.update(line.as_bytes());
        }
        format!("sha256:{}", to_hex(&self.hasher.finish()))
    }
}

fn line_of(path: &str, mode: ListingMode, size: u64, sha256: &[u8; 32]) -> String {
    format!("{} {size} {} {path}\n", mode.as_str(), to_hex(sha256))
}
