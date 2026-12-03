use std::io::{self, Read, Write};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde_json::Value;
use telorun_application_archive::*;

mod memory_sink;
use memory_sink::MemorySink;

fn options(digest: &str, links: bool) -> UnpackOptions {
    UnpackOptions { expected_digest: digest.to_owned(), links, bounds: None }
}

fn gzip(tar: &[u8]) -> Vec<u8> {
    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    encoder.write_all(tar).unwrap();
    encoder.finish().unwrap()
}

#[test]
fn a_source_that_fails_is_reported_as_it_failed() {
    struct Failing(bool);
    impl Read for Failing {
        fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
            if std::mem::replace(&mut self.0, true) {
                return Err(io::Error::new(io::ErrorKind::ConnectionReset, "network down"));
            }
            out[..2].copy_from_slice(&[0x1f, 0x8b]);
            Ok(2)
        }
    }
    let mut sink = MemorySink::default();
    let failure = unpack_archive::<Sha2Sha256>(options("sha256:0", false), &mut Failing(false), &mut sink)
        .expect_err("the source fails");
    assert!(matches!(failure.error, TransferError::Io(error) if error.kind() == io::ErrorKind::ConnectionReset));
    assert_eq!(sink.aborted.as_deref(), Some("network down"));
}

#[test]
fn a_failure_to_discard_is_reported_beside_what_stopped_the_unpacking() {
    struct Stuck;
    impl ArchiveSink for Stuck {
        fn open_file(&mut self, _: &str, _: bool, _: u64) -> io::Result<()> {
            Ok(())
        }
        fn write(&mut self, _: &[u8]) -> io::Result<()> {
            Ok(())
        }
        fn close_file(&mut self) -> io::Result<()> {
            Ok(())
        }
        fn create_link(&mut self, _: &str, _: &str) -> io::Result<()> {
            Ok(())
        }
        fn commit(&mut self) -> io::Result<()> {
            Ok(())
        }
        fn abort(&mut self, _: &TransferError) -> io::Result<()> {
            Err(io::Error::other("disk gone"))
        }
    }
    let failure = unpack_archive::<Sha2Sha256>(options("", false), &mut &b"nothing"[..], &mut Stuck).unwrap_err();
    assert!(matches!(failure.error, TransferError::Archive(ref error) if error.reason == "gzip-invalid"));
    assert_eq!(failure.abort_failure.unwrap().to_string(), "disk gone");
}

#[test]
fn a_file_that_is_not_its_declared_size_stops_the_build() {
    let tree = || PackOptions {
        files: vec![ArchiveInput::File(ArchiveFile { path: "a".into(), executable: false, size: 10 })],
        links: true,
        ..PackOptions::default()
    };
    for bytes in [vec![0; 3], vec![0; 11]] {
        let failure = pack_archive::<Sha2Sha256, _>(tree(), |_| Ok(&bytes[..]), &mut io::sink()).unwrap_err();
        assert!(matches!(failure, TransferError::Archive(error) if error.reason == "source-size-mismatch"));
    }
}

#[test]
fn the_optional_gzip_header_fields_are_read() {
    let tar = [0; 1024];
    let mut encoder = flate2::GzBuilder::new()
        .extra(vec![7; 300])
        .filename("archive.tar")
        .comment("a comment")
        .write(Vec::new(), flate2::Compression::fast());
    encoder.write_all(&tar).unwrap();
    let mut archive = encoder.finish().unwrap();
    let digest = format!("sha256:{}", to_hex(&hash(LISTING_HEADER.as_bytes())));
    let unpack = |archive: &[u8]| {
        unpack_archive::<Sha2Sha256>(options(&digest, true), &mut &archive[..], &mut MemorySink::default())
    };
    assert_eq!(unpack(&archive).unwrap().digest, digest);

    // A header with its own checksum, right and wrong.
    archive = gzip(&tar);
    archive[3] = 2;
    let mut crc = flate2::Crc::new();
    crc.update(&archive[..10]);
    let sum = (crc.sum() as u16).to_le_bytes();
    let with = |sum: [u8; 2]| [&archive[..10], &sum, &archive[10..]].concat();
    assert_eq!(unpack(&with(sum)).unwrap().digest, digest);
    assert!(unpack(&with([!sum[0], sum[1]])).is_err());
}

fn hash(data: &[u8]) -> [u8; 32] {
    let mut hasher = Sha2Sha256::new();
    hasher.update(data);
    hasher.finish()
}

/// The fuzzed reader: an answer for every mutation, and no refused path ever handed over.
#[test]
fn every_mutation_is_refused_or_a_whole_archive() {
    let vectors: Value = serde_json::from_str(include_str!("../../conformance/vectors.json")).unwrap();
    let mut seed = 20_261_201u32;
    let mut next = |bound: usize| {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        seed as usize % bound
    };
    for vector in vectors["valid"].as_array().unwrap() {
        let archive = STANDARD.decode(vector["archive"].as_str().unwrap()).unwrap();
        let links = vector["links"] == true;
        let mut tar = Vec::new();
        flate2::read::GzDecoder::new(&archive[..]).read_to_end(&mut tar).unwrap();
        for round in 0..240 {
            // Half the rounds mutate the tar, half the compressed bytes themselves.
            let mut mutated = if round % 2 == 0 { tar.clone() } else { archive.clone() };
            for _ in 0..=next(3) {
                let at = next(mutated.len());
                mutated[at] = next(256) as u8;
            }
            let mutated = if round % 2 == 0 { gzip(&mutated) } else { mutated };
            let mut sink = MemorySink::default();
            let digest = vector["digest"].as_str().unwrap();
            let outcome = unpack_archive::<Sha2Sha256>(options(digest, links), &mut &mutated[..], &mut sink);
            assert_eq!(sink.committed, outcome.is_ok());
            for path in sink.files.keys().chain(sink.links.keys()) {
                assert_eq!(path_violation(path), None);
            }
        }
    }
}
