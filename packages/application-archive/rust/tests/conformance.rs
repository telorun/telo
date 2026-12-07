//! Every vector of `conformance/vectors.json`, fed whole and in uneven pieces, with the default hasher
//! and with one a host supplies.

use std::collections::BTreeMap;
use std::io;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde_json::Value;
use telorun_application_archive::*;

mod memory_sink;
use memory_sink::MemorySink;

fn vectors() -> Value {
    serde_json::from_str(include_str!("../../conformance/vectors.json")).unwrap()
}

fn rows(name: &str) -> Vec<Value> {
    let rows = vectors()[name].as_array().unwrap().clone();
    assert!(!rows.is_empty());
    rows
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap()
}

fn content(file: &Value) -> Vec<u8> {
    match file["base64"].as_str() {
        Some(base64) => STANDARD.decode(base64).unwrap(),
        None => file["text"].as_str().unwrap_or("").into(),
    }
}

fn inputs(row: &Value) -> Vec<ArchiveInput> {
    let file = |file: &Value| {
        let path = text(file, "path").to_owned();
        match file["link"].as_str() {
            Some(target) => ArchiveInput::Link(ArchiveLink { path, target: target.to_owned() }),
            None => ArchiveInput::File(ArchiveFile {
                path,
                executable: file["executable"] == true,
                size: content(file).len() as u64,
            }),
        }
    };
    row["files"].as_array().unwrap().iter().map(file).collect()
}

fn index(row: &Value) -> Option<ArchiveIndex> {
    let index = row["index"].as_object()?;
    let module = |module: &Value| ArchiveModule {
        path: text(module, "path").to_owned(),
        name: text(module, "name").to_owned(),
        kind: match text(module, "kind") {
            "application" => ArchiveModuleKind::Application,
            _ => ArchiveModuleKind::Library,
        },
    };
    Some(ArchiveIndex {
        built_by: index["builtBy"].as_str().unwrap().to_owned(),
        application: ArchiveApplication {
            name: text(&index["application"], "name").to_owned(),
            version: index["application"]["version"].as_str().map(str::to_owned),
        },
        entry: index["entry"].as_str().unwrap().to_owned(),
        modules: index["modules"].as_array().unwrap().iter().map(module).collect(),
    })
}

fn bounds(row: &Value) -> Option<ArchiveBounds> {
    let given = row["bounds"].as_object()?;
    let profile = if row["links"] == true { CLOSURE_BOUNDS } else { APPLICATION_BOUNDS };
    let bound = |name: &str, default| given.get(name).map_or(default, |value| value.as_u64().unwrap());
    Some(ArchiveBounds {
        max_compressed_bytes: bound("maxCompressedBytes", profile.max_compressed_bytes),
        max_unpacked_bytes: bound("maxUnpackedBytes", profile.max_unpacked_bytes),
        max_entries: bound("maxEntries", profile.max_entries),
        max_link_bytes: bound("maxLinkBytes", profile.max_link_bytes),
    })
}

fn options(row: &Value, digest: &str) -> UnpackOptions {
    UnpackOptions {
        expected_digest: text(row, digest).to_owned(),
        links: row["links"] == true,
        bounds: bounds(row),
    }
}

/// Hands out at most `piece` bytes a read.
struct Pieces<'a> {
    bytes: &'a [u8],
    piece: usize,
}

impl io::Read for Pieces<'_> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        let length = self.piece.min(out.len());
        self.bytes.read(&mut out[..length])
    }
}

/// A hasher of the host's own, behind the same seam.
struct HostSha256(Sha2Sha256);

impl Sha256Hasher for HostSha256 {
    fn new() -> Self {
        Self(Sha2Sha256::new())
    }
    fn update(&mut self, data: &[u8]) {
        self.0.update(data);
    }
    fn finish(self) -> [u8; 32] {
        self.0.finish()
    }
}

const PIECES: [usize; 3] = [usize::MAX, 1, 509];

fn gunzip(archive: &[u8]) -> Vec<u8> {
    let mut tar = Vec::new();
    io::Read::read_to_end(&mut flate2::read::GzDecoder::new(archive), &mut tar).unwrap();
    tar
}

fn valid<H: Sha256Hasher>() {
    for row in rows("valid") {
        let name = text(&row, "name");
        let archive = STANDARD.decode(text(&row, "archive")).unwrap();
        let files = row["files"].as_array().unwrap();
        for piece in PIECES {
            let mut sink = MemorySink::default();
            let mut source = Pieces { bytes: &archive, piece };
            let result = unpack_archive::<H>(options(&row, "digest"), &mut source, &mut sink).unwrap();
            assert_eq!(result.digest, text(&row, "digest"), "{name}");
            assert_eq!(result.index, index(&row), "{name}");
            assert_eq!(result.compressed_bytes, archive.len() as u64, "{name}");
            assert!(sink.committed, "{name}");
            let expected: BTreeMap<_, _> = files
                .iter()
                .filter(|file| file["link"].is_null())
                .map(|file| (text(file, "path").to_owned(), (file["executable"] == true, content(file))))
                .collect();
            assert_eq!(sink.files, expected, "{name}");
            let links: BTreeMap<_, _> = files
                .iter()
                .filter_map(|file| Some((text(file, "path").to_owned(), file["link"].as_str()?.to_owned())))
                .collect();
            assert_eq!(sink.links, links, "{name}");

            let pack = PackOptions {
                files: inputs(&row),
                index: index(&row),
                links: row["links"] == true,
                bounds: None,
            };
            let bytes: BTreeMap<_, _> =
                files.iter().map(|file| (text(file, "path").to_owned(), content(file))).collect();
            let mut packed = Vec::new();
            let open = |file: &ArchiveFile| Ok(Pieces { bytes: &bytes[&file.path], piece });
            let result = pack_archive::<H, _>(pack, open, &mut packed).unwrap();
            assert_eq!(result.digest, text(&row, "digest"), "{name}");
            assert_eq!(result.compressed_bytes, packed.len() as u64, "{name}");
            assert!(gunzip(&packed) == gunzip(&archive), "{name}: the tar is rebuilt byte for byte");
        }
    }
}

#[test]
fn valid_archives_unpack_to_their_digest_and_are_rebuilt_byte_for_byte() {
    valid::<Sha2Sha256>();
    valid::<HostSha256>();
}

fn expectation(row: &Value) -> (&str, &str) {
    (text(&row["expect"], "code"), text(&row["expect"], "reason"))
}

#[test]
fn unpacking_refuses_what_the_vectors_say_and_commits_nothing() {
    for row in rows("unpackRefusals") {
        let name = text(&row, "name");
        let archive = STANDARD.decode(text(&row, "archive")).unwrap();
        for piece in PIECES {
            let mut sink = MemorySink::default();
            let mut source = Pieces { bytes: &archive, piece };
            let failure = unpack_archive::<Sha2Sha256>(options(&row, "expectedDigest"), &mut source, &mut sink)
                .expect_err(name);
            let TransferError::Archive(error) = failure.error else { panic!("{name}: {failure}") };
            assert_eq!((error.code.as_str(), error.reason), expectation(&row), "{name}: {error}");
            assert!(!sink.committed && sink.aborted.is_some(), "{name}");
        }
    }
}

#[test]
fn building_refuses_what_the_vectors_say_before_a_byte() {
    for row in rows("buildRefusals") {
        let name = text(&row, "name");
        let pack = PackOptions {
            files: inputs(&row),
            index: index(&row),
            links: row["links"] == true,
            bounds: bounds(&row),
        };
        let Err(error) = ArchiveBuilder::<Sha2Sha256>::new(pack) else { panic!("{name}: packed") };
        assert_eq!((error.code.as_str(), error.reason), expectation(&row), "{name}: {error}");
    }
}

fn source_rows(name: &str) -> Vec<Value> {
    let rows = vectors()["source"][name].as_array().unwrap().clone();
    assert!(!rows.is_empty());
    rows
}

fn source_options(row: &Value, digest: &str) -> SourceUnpackOptions {
    SourceUnpackOptions { expected_digest: text(row, digest).to_owned(), bounds: bounds(row) }
}

#[test]
fn source_archives_unpack_to_their_digest_and_index() {
    for row in source_rows("valid") {
        let name = text(&row, "name");
        let archive = STANDARD.decode(text(&row, "archive")).unwrap();
        for piece in PIECES {
            let mut sink = MemorySink::default();
            let mut source = Pieces { bytes: &archive, piece };
            let result = unpack_source::<Sha2Sha256>(source_options(&row, "digest"), &mut source, &mut sink).unwrap();
            assert_eq!(result.digest, text(&row, "digest"), "{name}");
            assert_eq!(result.source, Some(SourceIndex { entry: text(&row["index"], "entry").to_owned() }), "{name}");
            assert_eq!(result.index, None, "{name}");
            assert!(sink.committed, "{name}");
            let expected: BTreeMap<_, _> = row["files"]
                .as_array()
                .unwrap()
                .iter()
                .map(|file| (text(file, "path").to_owned(), (file["executable"] == true, content(file))))
                .collect();
            assert_eq!(sink.files, expected, "{name}");
        }
    }
}

#[test]
fn source_archive_reading_refuses_what_the_vectors_say_and_commits_nothing() {
    for row in source_rows("unpackRefusals") {
        let name = text(&row, "name");
        let archive = STANDARD.decode(text(&row, "archive")).unwrap();
        for piece in PIECES {
            let mut sink = MemorySink::default();
            let mut source = Pieces { bytes: &archive, piece };
            let failure = unpack_source::<Sha2Sha256>(source_options(&row, "expectedDigest"), &mut source, &mut sink)
                .expect_err(name);
            let TransferError::Archive(error) = failure.error else { panic!("{name}: {failure}") };
            assert_eq!((error.code.as_str(), error.reason), expectation(&row), "{name}: {error}");
            assert!(!sink.committed && sink.aborted.is_some(), "{name}");
        }
    }
}
