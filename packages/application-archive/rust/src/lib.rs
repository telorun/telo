//! The Telo application archive: a deterministic gzipped tar identified by the digest of its content
//! listing, under hard bounds. The twin of `@telorun/application-archive`, whose README is the
//! specification and whose `conformance/` both run.
//!
//! [`ArchiveReader`] and [`ArchiveBuilder`] do no I/O: bytes go in, entries come out, so an
//! asynchronous caller awaits between any two steps. [`unpack_archive`] and [`pack_archive`] drive
//! them over [`std::io`].

#![forbid(unsafe_code)]

mod bounds;
mod errors;
mod index_file;
mod links;
mod listing;
mod pack;
mod paths;
mod sha256;
mod source_index;
mod streams;
mod tar_format;
mod unpack;

pub use bounds::{
    ArchiveBounds, APPLICATION_ARCHIVE_MEDIA_TYPE, APPLICATION_BOUNDS, CLOSURE_ARCHIVE_MEDIA_TYPE,
    CLOSURE_BOUNDS, SOURCE_ARCHIVE_MEDIA_TYPE,
};
pub use errors::{ArchiveError, ArchiveErrorCode, TransferError};
pub use index_file::{
    parse_archive_index, serialize_archive_index, validate_archive_index, ArchiveApplication,
    ArchiveIndex, ArchiveModule, ArchiveModuleKind, APP_ROOT, INDEX_PATH,
};
pub use listing::LISTING_HEADER;
pub use pack::{
    pack_archive, ArchiveBuilder, ArchiveFile, ArchiveInput, ArchiveLink, PackOptions, PackResult,
    PackStep,
};
pub use paths::{link_target_violation, path_violation};
pub use sha256::{to_hex, Sha256Hasher, Sha2Sha256};
pub use source_index::{
    excluded_source_name, parse_source_index, serialize_source_index, validate_source_index, SourceIndex,
    SOURCE_EXCLUDED_NAMES, SOURCE_INDEX_PATH, SOURCE_ROOT,
};
pub use streams::{Gunzip, Gzip};
pub use unpack::{
    unpack_archive, unpack_source, ArchiveEvent, ArchiveReader, ArchiveSink, SourceUnpackOptions,
    UnpackFailure, UnpackOptions, UnpackResult,
};
