#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ArchiveBounds {
    /// Bytes of the gzip stream, counted as they arrive.
    pub max_compressed_bytes: u64,
    /// Bytes of file content (and link text), the sum of the entries' sizes.
    pub max_unpacked_bytes: u64,
    /// Files and links; the distinct directories they lie in are held to the same number.
    pub max_entries: u64,
    /// Bytes of the links' paths and targets, which a reader holds until the end.
    pub max_link_bytes: u64,
}

const MIB: u64 = 1024 * 1024;
const MAX_LINK_BYTES: u64 = 8 * MIB;

/// The bounds of an application archive.
pub const APPLICATION_BOUNDS: ArchiveBounds = ArchiveBounds {
    max_compressed_bytes: 100 * MIB,
    max_unpacked_bytes: 512 * MIB,
    max_entries: 20_000,
    max_link_bytes: MAX_LINK_BYTES,
};

/// The bounds of a closure tree (`links: true`).
pub const CLOSURE_BOUNDS: ArchiveBounds = ArchiveBounds {
    max_compressed_bytes: 2048 * MIB,
    max_unpacked_bytes: 4096 * MIB,
    max_entries: 200_000,
    max_link_bytes: MAX_LINK_BYTES,
};

pub(crate) fn bounds_for(links: bool, given: Option<ArchiveBounds>) -> ArchiveBounds {
    given.unwrap_or(if links { CLOSURE_BOUNDS } else { APPLICATION_BOUNDS })
}

pub const APPLICATION_ARCHIVE_MEDIA_TYPE: &str =
    "application/vnd.telo.application-archive.v1.tar+gzip";
pub const CLOSURE_ARCHIVE_MEDIA_TYPE: &str = "application/vnd.telo.closure.v1.tar+gzip";
pub const SOURCE_ARCHIVE_MEDIA_TYPE: &str = "application/vnd.telo.source-archive.v1.tar+gzip";
