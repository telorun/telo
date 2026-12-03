//! The heap packing and unpacking hold, measured: a process of its own, since the allocator is global.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};

use telorun_application_archive::*;

struct Counting;

static LIVE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let live = LIVE.fetch_add(layout.size(), Ordering::Relaxed) + layout.size();
        PEAK.fetch_max(live, Ordering::Relaxed);
        System.alloc(layout)
    }
    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        LIVE.fetch_sub(layout.size(), Ordering::Relaxed);
        System.dealloc(pointer, layout);
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

/// The most the heap grew by while `body` ran.
fn growth<T>(body: impl FnOnce() -> T) -> (T, usize) {
    let before = LIVE.load(Ordering::Relaxed);
    PEAK.store(before, Ordering::Relaxed);
    let result = body();
    (result, PEAK.load(Ordering::Relaxed) - before)
}

/// Cheap, through the hasher's seam: what is measured is memory, over more bytes than an unoptimized
/// SHA-256 reads in a test's time. Long data is sampled, a path's every byte read.
struct Checksum(u64);

impl Sha256Hasher for Checksum {
    fn new() -> Self {
        Self(0xcbf2_9ce4_8422_2325)
    }
    fn update(&mut self, data: &[u8]) {
        for byte in data.iter().step_by(1 + data.len() / 512) {
            self.0 = (self.0 ^ u64::from(*byte)).wrapping_mul(0x0100_0000_01b3);
        }
    }
    fn finish(self) -> [u8; 32] {
        let mut out = [0; 32];
        out[..8].copy_from_slice(&self.0.to_le_bytes());
        out
    }
}

const MIB: usize = 1 << 20;

fn tree() -> UnpackOptions {
    UnpackOptions { expected_digest: String::new(), links: true, bounds: None }
}

fn file(path: String, size: usize) -> ArchiveInput {
    ArchiveInput::File(ArchiveFile { path, executable: false, size: size as u64 })
}

/// Feeds what the builder made to the reader, counting the bytes handed over.
fn feed(reader: &mut ArchiveReader<Checksum>, made: &mut Vec<u8>) -> usize {
    let mut input = &made[..];
    let mut read = 0;
    loop {
        match reader.next_event(&mut input).unwrap() {
            ArchiveEvent::NeedInput => break,
            ArchiveEvent::Data(chunk) => read += chunk.len(),
            _ => {}
        }
    }
    made.clear();
    read
}

// One test, so nothing else allocates while it measures.
#[test]
fn the_heap_is_bounded_whatever_the_sizes() {
    const SIZE: usize = 256 * MIB;
    let chunk = vec![7; MIB];
    let (read, peak) = growth(|| {
        let pack = PackOptions { files: vec![file("big".into(), SIZE)], links: true, ..PackOptions::default() };
        let mut builder = ArchiveBuilder::<Checksum>::new(pack).unwrap();
        let mut reader = ArchiveReader::<Checksum>::new(tree());
        let (mut made, mut read) = (Vec::new(), 0);
        loop {
            match builder.step(&mut made).unwrap() {
                PackStep::Entry => {}
                PackStep::File(_) => {
                    for _ in 0..SIZE / chunk.len() {
                        builder.write(&chunk, &mut made).unwrap();
                        read += feed(&mut reader, &mut made);
                    }
                }
                PackStep::Done(_) => {
                    read += feed(&mut reader, &mut made);
                    assert_eq!(reader.finish().unwrap_err().reason, "digest-mismatch");
                    return read;
                }
            }
        }
    });
    assert_eq!(read, SIZE);
    assert!(peak < MIB, "a 256 MiB file took {peak} bytes of heap");

    // A closure's every entry: the reader keeps a hash of each path, not its text.
    let entries = CLOSURE_BOUNDS.max_entries as usize;
    let peak = reading_entries(entries, |i| {
        format!("cache/node_modules/package-{:05}/dist/generated/module-{i:06}.js", i / 10)
    });
    assert!(peak < 12 * MIB, "{entries} entries took {peak} bytes of heap");

    // And every directory the bound admits beside them.
    let peak = reading_entries(entries, |i| format!("d{i:06}/{}", "f".repeat(80)));
    assert!(peak < 16 * MIB, "{entries} entries, each in a directory of its own, took {peak} bytes of heap");

    // And all the link text the bound admits.
    let links = (0..entries).map(|i| {
        ArchiveInput::Link(ArchiveLink { path: format!("bin/link-{i:06}"), target: format!("../lib/link-target-{i:06}") })
    });
    let peak = reading(links.collect());
    assert!(peak < 24 * MIB, "{entries} links took {peak} bytes of heap");
}

/// The heap the reader takes over a tree of empty files.
fn reading_entries(entries: usize, path: impl Fn(usize) -> String) -> usize {
    reading((0..entries).map(|i| file(path(i), 0)).collect())
}

/// The heap the reader takes over a tree.
fn reading(files: Vec<ArchiveInput>) -> usize {
    let mut archive = Vec::new();
    let pack = PackOptions { files, links: true, ..PackOptions::default() };
    pack_archive::<Checksum, _>(pack, |_| Ok(&b""[..]), &mut archive).unwrap();
    let (_, peak) = growth(|| {
        let mut reader = ArchiveReader::<Checksum>::new(tree());
        for piece in archive.chunks(64 * 1024) {
            let mut piece = piece.to_vec();
            feed(&mut reader, &mut piece);
        }
        assert_eq!(reader.finish().unwrap_err().reason, "digest-mismatch");
    });
    peak
}
