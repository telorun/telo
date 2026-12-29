# Changelog

## 0.3.1 - 2026-12-29
### Fixed
* The published JavaScript holds no comment and is ASCII, so Node keeps it in memory at one byte per character; type declarations keep their documentation.

## 0.3.0 - 2026-12-13
### Added
* A source archive: a workspace packed below src/ with telo-source.json first, in the application archive's container, bounds and listing digest — packSource and unpackSource in Node, ArchiveReader::new_source and unpack_source in Rust. Its paths never lie in node_modules, .telo or .git, and an application archive reader and a source archive reader each refuse the other's archive as archive-kind-mismatch.

## 0.2.0 - 2026-12-05
### Added
* New package @telorun/application-archive and its Rust crate telorun-application-archive: the Telo application archive, a deterministic gzipped tar identified by the digest of its content listing, packed and unpacked as streams under hard bounds (100 MiB compressed, 512 MiB unpacked, 20 000 entries in at most as many directories, an index of 1 MiB; a link-carrying tree mode for closures with its own bounds, 8 MiB of link text among them). A streaming hostile-safe reader refuses unsafe paths, links, tar types and trailing data and reports archive_digest_mismatch, archive_too_large or archive_malformed. The npm package is browser-safe, with no dependency and no Node built-in; the crate is a reader and a builder that take bytes and answer entries, do no I/O and hold a bounded heap whatever the sizes. Both run one set of vectors.
