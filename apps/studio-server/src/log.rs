//! The stack's log: JSON lines in the root's `server.log`, the file before kept as `server.log.1`. Standard
//! output is the announcement's alone, which the desktop shell reads. No Node twin.

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use serde_json::{Map, Value};
use telo_control_plane::instants::{instant, now};
use tracing::field::{Field, Visit};
use tracing::span::{Attributes, Id, Record};
use tracing::{Event, Level, Metadata, Subscriber};

/// What one file holds before it is moved aside.
const FILE_BYTES: u64 = 16 * 1024 * 1024;

/// The crates whose `info` is written; every other's from `warn`.
const OURS: [&str; 4] = ["telo_studio_server", "telo_control_plane", "telo_agent", "telo_sessions"];

struct Lines {
    spans: AtomicU64,
    file: Mutex<Written>,
}

struct Written {
    path: PathBuf,
    file: File,
    bytes: u64,
}

/// Makes the log this process's, at `path`. A second call changes nothing.
pub fn start(path: &Path) -> Result<(), String> {
    let file = open(path).map_err(|error| format!("{} cannot be written: {error}", path.display()))?;
    let bytes = file.metadata().map(|held| held.len()).unwrap_or(0);
    let lines = Lines { spans: AtomicU64::new(1), file: Mutex::new(Written { path: path.to_owned(), file, bytes }) };
    // Somebody else's subscriber, as in a test, is kept.
    let _ = tracing::subscriber::set_global_default(lines);
    Ok(())
}

fn open(path: &Path) -> std::io::Result<File> {
    OpenOptions::new().create(true).append(true).open(path)
}

impl Written {
    fn write(&mut self, line: &[u8]) {
        if self.bytes + line.len() as u64 > FILE_BYTES {
            let before = self.path.with_extension("log.1");
            // A file that cannot be moved aside is written on: losing the log's bound loses nothing else.
            if std::fs::rename(&self.path, &before).is_ok() {
                if let Ok(file) = open(&self.path) {
                    self.file = file;
                    self.bytes = 0;
                }
            }
        }
        if self.file.write_all(line).is_ok() {
            self.bytes += line.len() as u64;
        }
    }
}

impl Subscriber for Lines {
    fn enabled(&self, metadata: &Metadata<'_>) -> bool {
        let ours = OURS.iter().any(|crate_name| metadata.target().starts_with(crate_name));
        let most = if ours { Level::INFO } else { Level::WARN };
        metadata.is_event() && *metadata.level() <= most
    }

    fn new_span(&self, _: &Attributes<'_>) -> Id {
        Id::from_u64(self.spans.fetch_add(1, Ordering::Relaxed).max(1))
    }

    fn record(&self, _: &Id, _: &Record<'_>) {}

    fn record_follows_from(&self, _: &Id, _: &Id) {}

    fn event(&self, event: &Event<'_>) {
        let mut line = Line(Map::new());
        line.0.insert("time".into(), instant(now()).into());
        line.0.insert("level".into(), event.metadata().level().as_str().to_ascii_lowercase().into());
        line.0.insert("target".into(), event.metadata().target().into());
        event.record(&mut line);
        let mut text = Value::Object(line.0).to_string();
        text.push('\n');
        if let Ok(mut written) = self.file.lock() {
            written.write(text.as_bytes());
        }
    }

    fn enter(&self, _: &Id) {}

    fn exit(&self, _: &Id) {}
}

struct Line(Map<String, Value>);

impl Visit for Line {
    fn record_str(&mut self, field: &Field, value: &str) {
        self.0.insert(field.name().into(), value.into());
    }

    fn record_u64(&mut self, field: &Field, value: u64) {
        self.0.insert(field.name().into(), value.into());
    }

    fn record_i64(&mut self, field: &Field, value: i64) {
        self.0.insert(field.name().into(), value.into());
    }

    fn record_bool(&mut self, field: &Field, value: bool) {
        self.0.insert(field.name().into(), value.into());
    }

    fn record_debug(&mut self, field: &Field, value: &dyn std::fmt::Debug) {
        self.0.insert(field.name().into(), format!("{value:?}").into());
    }
}
