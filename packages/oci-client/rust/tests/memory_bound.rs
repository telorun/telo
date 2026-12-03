//! The heap a blob takes on its way through, measured: a process of its own, since the allocator is
//! global.

use std::alloc::{GlobalAlloc, Layout, System};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;

use telorun_http_transport::{EgressPolicy, HttpClient};
use telorun_oci_client::{AsyncOciClient, OciClient};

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

const GIB: usize = 1 << 30;
static ZEROS: [u8; 1 << 20] = [0; 1 << 20];
/// Of [`GIB`] zero bytes.
const DIGEST: &str = "sha256:49bc20df15e412a64472421e13fe86ff1c5165e18b2afccf160d4dc19fe68a14";

/// A registry serving the blob, with no memory of its own.
fn registry() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let host = listener.local_addr().unwrap().to_string();
    thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let _ = stream.read(&mut [0; 4096]).unwrap();
            write!(stream, "HTTP/1.1 200 OK\r\ncontent-length: {GIB}\r\n\r\n").unwrap();
            for _ in 0..GIB / ZEROS.len() {
                stream.write_all(&ZEROS).unwrap();
            }
        }
    });
    host
}

// One test, so nothing else allocates while it measures.
#[test]
fn a_blob_of_a_gib_is_never_held() {
    let host = registry();
    let (read, blocking) = growth(|| {
        let client = OciClient::new(&host, "acme/tool").with_credentials(Box::new(|_| None));
        let mut blob = client.open_blob(DIGEST).unwrap();
        let mut piece = vec![0; 64 * 1024];
        let mut read = 0;
        loop {
            match blob.read(&mut piece).unwrap() {
                0 => return read,
                length => read += length,
            }
        }
    });
    assert_eq!(read, GIB);

    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let (read, asynchronous) = growth(|| {
        runtime.block_on(async {
            let http = HttpClient::tcp(None, EgressPolicy::open());
            let mut blob = AsyncOciClient::new(http, &host, "acme/tool").open_blob(DIGEST).await.unwrap();
            let mut read = 0;
            while let Some(chunk) = blob.chunk().await.unwrap() {
                assert!(chunk.len() <= 64 * 1024);
                read += chunk.len();
            }
            read
        })
    });
    assert_eq!(read, GIB);
    println!("heap for a blob of 1 GiB: {blocking} bytes blocking, {asynchronous} bytes asynchronous");
    assert!(blocking < 1 << 20, "{blocking} bytes of heap");
    assert!(asynchronous < 1 << 20, "{asynchronous} bytes of heap");
}
