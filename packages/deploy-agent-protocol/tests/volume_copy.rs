//! `conformance/volume-copy.json`: chunks made byte by byte elsewhere, read by `ChunkReader`; chunks
//! `ChunkWriter` makes, read back; and manifest digests.

use base64::Engine;
use serde_json::{json, Value};
use telo_deploy_agent_protocol::*;

fn vectors() -> Value {
    serde_json::from_str(include_str!("../conformance/volume-copy.json")).unwrap()
}

fn bytes(value: &Value) -> Vec<u8> {
    base64::engine::general_purpose::STANDARD.decode(value.as_str().unwrap()).unwrap()
}

/// Every event of a chunk, fed `step` bytes at a time, as JSON; the end as it read, or its refusal.
fn read(chunk: &[u8], step: usize) -> Result<(Vec<Value>, Option<CopyEnd>), (String, &'static str)> {
    let mut reader = ChunkReader::new();
    let (mut entries, mut end): (Vec<Value>, Option<CopyEnd>) = (Vec::new(), None);
    let refused = |error: telorun_application_archive::ArchiveError| (error.code.as_str().to_owned(), error.reason);
    for piece in chunk.chunks(step) {
        let mut input = piece;
        loop {
            match reader.next_event(&mut input).map_err(refused)? {
                ChunkEvent::NeedInput => break,
                ChunkEvent::Entry(entry) => entries.push(described(&entry)),
                ChunkEvent::Data(data) => {
                    let last = entries.last_mut().unwrap();
                    let mut had = last["data"].as_str().unwrap_or_default().to_owned();
                    had.push_str(std::str::from_utf8(data).unwrap());
                    last["data"] = json!(had);
                }
                ChunkEvent::EntryEnd => {}
                ChunkEvent::End(read) => end = Some(read),
            }
        }
    }
    reader.finish().map_err(refused)?;
    Ok((entries, end))
}

fn described(entry: &CopyEntry) -> Value {
    let path = String::from_utf8(entry.path.clone()).unwrap();
    let mtime = |mtime: &Mtime| json!([mtime.seconds, mtime.nanos]);
    match &entry.body {
        EntryBody::Directory { mode, mtime: at } => {
            json!({ "path": path, "type": "directory", "mode": mode, "mtime": mtime(at) })
        }
        EntryBody::Symlink { target, mtime: at } => {
            json!({ "path": path, "type": "symlink", "target": String::from_utf8(target.clone()).unwrap(), "mtime": mtime(at) })
        }
        EntryBody::File { mode, mtime: at, offset, length, size } => json!({
            "path": path, "type": "file", "mode": mode, "mtime": mtime(at), "offset": offset, "length": length,
            "size": size,
        }),
        EntryBody::Removed => json!({ "path": path, "type": "removed" }),
    }
}

#[test]
fn a_chunk_made_elsewhere_reads_as_its_entries_whatever_the_bytes_arrive_in() {
    let vectors = vectors();
    let chunk = bytes(&vectors["chunk"]["base64"]);
    let mut expected: Vec<Value> = vectors["chunk"]["entries"].as_array().unwrap().clone();
    for entry in &mut expected {
        if entry["type"] == "file" && entry["data"].as_str() == Some("") {
            entry.as_object_mut().unwrap().remove("data");
        }
    }
    let end: CopyEnd = serde_json::from_value(vectors["chunk"]["end"].clone()).unwrap();
    for step in [1, 7, 512, chunk.len()] {
        let (entries, read_end) = read(&chunk, step).unwrap();
        assert_eq!(entries, expected, "fed {step} bytes at a time");
        assert_eq!(read_end.as_ref(), Some(&end));
    }
}

#[test]
fn every_hostile_chunk_is_refused_for_its_reason() {
    for row in vectors()["refused"].as_array().unwrap() {
        let reason = row["reason"].as_str().unwrap();
        let refused = read(&bytes(&row["base64"]), 4096).expect_err(reason);
        assert_eq!(refused.1, reason, "{row}");
        let code = if reason.ends_with("too-large") { "archive_too_large" } else { "archive_malformed" };
        assert_eq!(refused.0, code, "{row}");
    }
}

#[test]
fn a_range_below_two_to_the_sixty_third_reads_up_to_its_limit() {
    for row in vectors()["accepted"].as_array().unwrap() {
        let (entries, _) = read(&bytes(&row["base64"]), 4096).unwrap();
        let [entry] = entries.as_slice() else { panic!("{row}: one entry, not {entries:?}") };
        assert_eq!(entry["path"], row["path"], "{row}");
        for field in ["offset", "size"] {
            assert_eq!(entry[field].to_string(), row[field].as_str().unwrap(), "{row}");
        }
    }
    let mut writer = ChunkWriter::new();
    let file = |size| CopyEntry {
        path: b"r".to_vec(),
        body: EntryBody::File { mode: 0o600, mtime: Mtime::default(), offset: 0, length: 0, size },
    };
    assert_eq!(writer.entry(&file(RANGE_LIMIT), &mut Vec::new()), Err("range"));
    assert_eq!(writer.entry(&file(RANGE_LIMIT - 1), &mut Vec::new()), Ok(()));
}

#[test]
fn a_manifest_digest_is_the_listing_s_whatever_computes_it() {
    for row in vectors()["manifests"].as_array().unwrap() {
        let mut manifest = ManifestDigest::default();
        for path in row["rows"].as_array().unwrap() {
            let target = path["target"].as_str().map(str::as_bytes);
            let kind = match path["kind"].as_str().unwrap() {
                "directory" => ManifestKind::Directory,
                "file" => ManifestKind::File { size: path["size"].as_u64().unwrap() },
                _ => ManifestKind::Symlink { target: target.unwrap() },
            };
            let mode = path["mode"].as_u64().unwrap_or(0) as u32;
            manifest
                .add(path["path"].as_str().unwrap().as_bytes(), kind, mode, path["mtime"].as_i64().unwrap())
                .unwrap();
        }
        assert_eq!(manifest.finish(), row["digest"].as_str().unwrap());
    }
    let mut manifest = ManifestDigest::default();
    manifest.add(b"b", ManifestKind::Directory, 0o755, 0).unwrap();
    assert_eq!(manifest.add(b"a", ManifestKind::Directory, 0o755, 0), Err("manifest-order"));
}

#[test]
fn what_the_writer_makes_reads_back_and_a_full_chunk_is_cut() {
    let mut writer = ChunkWriter::new();
    let mut out = Vec::new();
    let mtime = Mtime { seconds: 1_700_000_000, nanos: 123_456_789 };
    let odd = b"\xff\xfename".to_vec();
    let entries = [
        CopyEntry { path: b"d".to_vec(), body: EntryBody::Directory { mode: 0o750, mtime } },
        CopyEntry {
            path: b"d/f".to_vec(),
            body: EntryBody::File { mode: 0o640, mtime, offset: 0, length: 3, size: 3 },
        },
        CopyEntry { path: b"d/l".to_vec(), body: EntryBody::Symlink { target: b"f".to_vec(), mtime } },
        CopyEntry { path: b"e".to_vec(), body: EntryBody::Removed },
        CopyEntry { path: [b"long/".repeat(100), odd].concat(), body: EntryBody::Directory { mode: 0o700, mtime } },
    ];
    for entry in &entries {
        writer.entry(entry, &mut out).unwrap();
        if let EntryBody::File { .. } = entry.body {
            writer.data(b"abc", &mut out).unwrap();
        }
    }
    let end = CopyEnd {
        round: 3,
        entries: 5,
        files: 1,
        bytes: 3,
        skipped: 2,
        manifest: format!("sha256:{}", "0".repeat(64)),
    };
    writer.end(&end, &mut out).unwrap();
    writer.finish(&mut out).unwrap();
    let mut reader = ChunkReader::new();
    let mut input = out.as_slice();
    let mut read = Vec::new();
    loop {
        match reader.next_event(&mut input).unwrap() {
            ChunkEvent::Entry(entry) => read.push(entry),
            ChunkEvent::End(at) => assert_eq!(at, end),
            ChunkEvent::NeedInput => break,
            _ => {}
        }
    }
    reader.finish().unwrap();
    assert_eq!(read, entries);

    // An entry past the chunk's room is refused, and what fits is said.
    let mut writer = ChunkWriter::new();
    let file = |length| CopyEntry {
        path: b"big".to_vec(),
        body: EntryBody::File { mode: 0o600, mtime, offset: 0, length, size: length },
    };
    let room = writer.room(&file(0)).unwrap();
    assert!(room > 60 * 1024 * 1024 && room < bounds::VOLUME_COPY_CHUNK_BYTES, "{room}");
    assert_eq!(writer.entry(&file(room + 512), &mut Vec::new()), Err("chunk-full"));
    assert_eq!(writer.entry(&file(5), &mut Vec::new()).map(drop), Ok(()));
}

#[test]
fn incompressible_data_up_to_the_room_said_stays_within_a_chunk() {
    let mut writer = ChunkWriter::new();
    let mtime = Mtime::default();
    let entry = |length| CopyEntry {
        path: b"noise".to_vec(),
        body: EntryBody::File { mode: 0o600, mtime, offset: 0, length, size: length },
    };
    let room = writer.room(&entry(0)).unwrap();
    let mut out = Vec::new();
    writer.entry(&entry(room), &mut out).unwrap();
    // Noise no deflate shrinks: a xorshift stream.
    let mut state: u64 = 0x9e37_79b9_7f4a_7c15;
    let mut block = vec![0u8; 1 << 20];
    let mut left = room;
    while left > 0 {
        for byte in block.iter_mut() {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            *byte = state as u8;
        }
        let take = left.min(block.len() as u64) as usize;
        writer.data(&block[..take], &mut out).unwrap();
        left -= take as u64;
    }
    let end = CopyEnd {
        round: 1,
        entries: 1,
        files: 1,
        bytes: room,
        skipped: 0,
        manifest: format!("sha256:{}", "a".repeat(64)),
    };
    writer.end(&end, &mut out).unwrap();
    let compressed = writer.finish(&mut out).unwrap();
    assert_eq!(compressed, out.len() as u64);
    assert!(compressed <= bounds::VOLUME_COPY_CHUNK_BYTES, "{compressed}");
}

#[test]
fn a_content_digest_reads_back_and_another_algorithm_alone_is_none() {
    let digest = [7u8; 32];
    assert_eq!(parse_content_digest(Some(&content_digest(&digest))), Some(digest));
    assert_eq!(parse_content_digest(Some("sha-512=:AAAA:")), None);
    assert_eq!(parse_content_digest(Some(&format!("sha-512=:AAAA:, {}", content_digest(&digest)))), Some(digest));
}
