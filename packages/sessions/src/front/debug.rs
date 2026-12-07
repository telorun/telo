//! A run's kernel debug stream: read from its inspect endpoint (`GET /events`,
//! resumed with `Last-Event-ID` across reconnects), cut into frames with a bound
//! on what is buffered, and kept per app in a ring a client replays from its
//! cursor. A frame over `FRAME_MAX_BYTES` is kept as a stand-in naming its event,
//! timestamp and size. No Node twin — the crate runs where no runtime is.

use std::collections::VecDeque;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::front::slot::AppSlot;

/// The largest frame relayed as written (the runner protocol's 1 MiB).
pub const FRAME_MAX_BYTES: usize = 1024 * 1024;
/// What one app's ring keeps: 4 MiB of frames, and always the newest.
pub const RING_BYTES: usize = 4 * FRAME_MAX_BYTES;
const RECONNECT_DELAY: Duration = Duration::from_millis(500);
const HEAD_BYTES: usize = 4096;
const MAX_RESPONSE_HEAD: usize = 16 * 1024;

/// One frame as a client reads it: its cursor and its `data` text.
pub struct DebugEntry {
    pub cursor: u64,
    pub data: String,
}

pub struct DebugRing {
    entries: VecDeque<Arc<DebugEntry>>,
    bytes: usize,
    next_cursor: u64,
}

impl Default for DebugRing {
    fn default() -> Self {
        DebugRing { entries: VecDeque::new(), bytes: 0, next_cursor: 1 }
    }
}

impl DebugRing {
    pub fn push(&mut self, data: String) -> Arc<DebugEntry> {
        let entry = Arc::new(DebugEntry { cursor: self.next_cursor, data });
        self.next_cursor += 1;
        self.bytes += entry.data.len();
        self.entries.push_back(Arc::clone(&entry));
        while self.bytes > RING_BYTES && self.entries.len() > 1 {
            if let Some(dropped) = self.entries.pop_front() {
                self.bytes -= dropped.data.len();
            }
        }
        entry
    }

    /// Every retained frame after `cursor`, oldest first.
    pub fn after(&self, cursor: u64) -> Vec<Arc<DebugEntry>> {
        self.entries.iter().filter(|entry| entry.cursor > cursor).cloned().collect()
    }
}

/// One SSE block's `id:` and `data:`, as the producer wrote them.
#[derive(Debug, PartialEq, Eq)]
pub struct Block {
    pub id: Option<u64>,
    pub data: String,
}

/// Cuts an SSE byte stream into blocks, holding at most one bounded frame: a
/// block that passes `FRAME_MAX_BYTES` is consumed as it arrives and becomes a
/// stand-in carrying its head's event name and timestamp.
#[derive(Default)]
pub struct SseReader {
    buffer: Vec<u8>,
    /// While skipping an oversized block: its head, the bytes seen and whether the last was a newline.
    oversized: Option<(Vec<u8>, usize, bool)>,
}

impl SseReader {
    pub fn feed(&mut self, mut bytes: &[u8], out: &mut Vec<Block>) {
        while !bytes.is_empty() {
            if let Some((head, seen, ended_in_newline)) = &mut self.oversized {
                if *ended_in_newline && bytes[0] == b'\n' {
                    out.push(stand_in(head, *seen - 1));
                    self.oversized = None;
                    bytes = &bytes[1..];
                    continue;
                }
                match find_separator(bytes) {
                    Some(at) => {
                        *seen += at;
                        out.push(stand_in(head, *seen));
                        self.oversized = None;
                        bytes = &bytes[at + 2..];
                    }
                    None => {
                        *seen += bytes.len();
                        *ended_in_newline = bytes.last() == Some(&b'\n');
                        return;
                    }
                }
                continue;
            }
            let scan_from = self.buffer.len().saturating_sub(1);
            self.buffer.extend_from_slice(bytes);
            bytes = &[];
            let mut start = 0;
            let mut search = scan_from;
            while let Some(at) = find_separator(&self.buffer[search..]).map(|at| at + search) {
                let block = &self.buffer[start..at];
                if block.len() > FRAME_MAX_BYTES {
                    out.push(stand_in(&block[..HEAD_BYTES], block.len()));
                } else if let Some(parsed) = parse_block(block) {
                    out.push(parsed);
                }
                start = at + 2;
                search = start;
            }
            self.buffer.drain(..start);
            if self.buffer.len() > FRAME_MAX_BYTES {
                let head = self.buffer[..HEAD_BYTES].to_vec();
                let seen = self.buffer.len();
                let ended_in_newline = self.buffer.last() == Some(&b'\n');
                self.buffer = Vec::new();
                self.oversized = Some((head, seen, ended_in_newline));
            }
        }
    }
}

fn find_separator(bytes: &[u8]) -> Option<usize> {
    bytes.windows(2).position(|pair| pair == b"\n\n")
}

fn parse_block(block: &[u8]) -> Option<Block> {
    let text = String::from_utf8_lossy(block);
    let mut id = None;
    let mut data: Vec<&str> = Vec::new();
    for line in text.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if let Some(value) = line.strip_prefix("id:") {
            id = value.trim().parse().ok();
        } else if let Some(value) = line.strip_prefix("data:") {
            data.push(value.strip_prefix(' ').unwrap_or(value));
        }
    }
    (!data.is_empty()).then(|| Block { id, data: data.join("\n") })
}

/// The stand-in for a frame too large to relay, read off its head alone.
fn stand_in(head: &[u8], size: usize) -> Block {
    let head = String::from_utf8_lossy(head);
    let field = |name: &str| -> Option<String> {
        let marker = format!("\"{name}\":\"");
        let start = head.find(&marker)? + marker.len();
        let rest = &head[start..];
        let end = rest.find(['"', '\\'])?;
        Some(rest[..end].to_string())
    };
    let timestamp = field("timestamp").unwrap_or_else(now_rfc3339);
    let event = field("event").unwrap_or_else(|| "Runner.DebugFrameOmitted".to_string());
    let frame = json!({
        "kind": "event",
        "timestamp": timestamp,
        "event": event,
        "payload": {
            "omitted": format!("this frame was {size} bytes, over the {FRAME_MAX_BYTES} a session's front relays; read it from the workload's own debug output"),
            "bytes": size,
        },
    });
    Block { id: None, data: frame.to_string() }
}

pub fn now_rfc3339() -> String {
    time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_else(|_| "1970-01-01T00:00:00Z".to_string())
}

/// The event name and payload of a frame's `data`, when it is an event frame.
pub fn event_of(data: &str) -> Option<(String, Value)> {
    let Value::Object(mut frame) = serde_json::from_str::<Value>(data).ok()? else { return None };
    if frame.get("kind").is_some_and(|kind| kind != "event") {
        return None;
    }
    let event = frame.get("event")?.as_str()?.to_string();
    Some((event, frame.remove("payload").unwrap_or(Value::Null)))
}

/// Reads `port`'s debug stream through the slot until aborted, retrying a
/// stream that fails or ends. `on_block` is handed each block in order.
pub async fn relay(slot: Arc<dyn AppSlot>, port: u16, mut on_block: impl FnMut(Block) + Send) {
    // Carried across reconnects, so a drop never replays what was delivered.
    let mut last_id = 0u64;
    loop {
        if let Err(error) = relay_once(&slot, port, &mut last_id, &mut on_block).await {
            crate::log::info(&format!("the debug stream on 127.0.0.1:{port}: {error}"));
        }
        tokio::time::sleep(RECONNECT_DELAY).await;
    }
}

async fn relay_once(
    slot: &Arc<dyn AppSlot>,
    port: u16,
    last_id: &mut u64,
    on_block: &mut (impl FnMut(Block) + Send),
) -> std::io::Result<()> {
    let mut stream = slot.connect(port).await?;
    let resume = if *last_id > 0 { format!("Last-Event-ID: {last_id}\r\n") } else { String::new() };
    // HTTP/1.0: the body is delimited by the connection's end, never chunked.
    let request = format!("GET /events HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nAccept: text/event-stream\r\n{resume}\r\n");
    stream.write_all(request.as_bytes()).await?;
    let mut head = Vec::new();
    let mut chunk = vec![0u8; 64 * 1024];
    let body_start = loop {
        let read = stream.read(&mut chunk).await?;
        if read == 0 {
            return Err(std::io::Error::other("the inspect endpoint closed before answering"));
        }
        head.extend_from_slice(&chunk[..read]);
        if let Some(at) = head.windows(4).position(|window| window == b"\r\n\r\n") {
            break at + 4;
        }
        if head.len() > MAX_RESPONSE_HEAD {
            return Err(std::io::Error::other("the inspect endpoint's answer has no end to its head"));
        }
    };
    let status = String::from_utf8_lossy(&head[..head.iter().position(|b| *b == b'\r').unwrap_or(0)]).to_string();
    if status.split(' ').nth(1) != Some("200") {
        return Err(std::io::Error::other(format!("the inspect endpoint answered {status:?}")));
    }
    let mut reader = SseReader::default();
    let mut blocks = Vec::new();
    reader.feed(&head[body_start..], &mut blocks);
    loop {
        for block in blocks.drain(..) {
            let id = block.id;
            on_block(block);
            // After delivery, so a frame nobody saw is not skipped on reconnect.
            if let Some(id) = id {
                *last_id = id;
            }
        }
        let read = stream.read(&mut chunk).await?;
        if read == 0 {
            return Ok(());
        }
        reader.feed(&chunk[..read], &mut blocks);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cuts_blocks_across_chunks_and_replaces_an_oversized_one() {
        let mut reader = SseReader::default();
        let mut out = Vec::new();
        reader.feed(b"id: 1\ndata: {\"a\"", &mut out);
        reader.feed(b":1}\n\n: heartbeat\n\n", &mut out);
        assert_eq!(out, vec![Block { id: Some(1), data: "{\"a\":1}".into() }]);
        out.clear();
        let mut big = br#"data: {"kind":"event","timestamp":"2026-12-06T10:00:00Z","event":"Acme.Invoked","payload":""#.to_vec();
        big.extend(std::iter::repeat(b'x').take(FRAME_MAX_BYTES + 10));
        for piece in big.chunks(100_000) {
            reader.feed(piece, &mut out);
        }
        reader.feed(b"\"}\n\nid: 3\ndata: {}\n\n", &mut out);
        assert_eq!(out.len(), 2);
        let (event, payload) = event_of(&out[0].data).unwrap();
        assert_eq!(event, "Acme.Invoked");
        assert!(payload["bytes"].as_u64().unwrap() > FRAME_MAX_BYTES as u64);
        assert_eq!(out[1], Block { id: Some(3), data: "{}".into() });
    }
}
