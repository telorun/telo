use std::fmt;
use std::time::Duration;

use serde::Serialize;

/// One event of a stream: its cursor, and the text of its `data`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StreamEvent {
    pub id: Option<String>,
    pub data: String,
}

/// A comment keeps a quiet stream open; a host sends one this often.
pub const KEEPALIVE: Duration = Duration::from_secs(20);

/// What a decoder holds of one event.
pub const MAX_EVENT_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EventStreamError {
    /// An event's id holds a line break or a NUL.
    Id,
    /// An event's data is not JSON.
    Data,
    /// An event is larger than [`MAX_EVENT_BYTES`].
    TooLarge,
}

impl fmt::Display for EventStreamError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Id => f.write_str("an event's id holds no line break and no NUL"),
            Self::Data => f.write_str("an event's data is not JSON"),
            Self::TooLarge => write!(f, "an event is larger than {MAX_EVENT_BYTES} bytes"),
        }
    }
}

impl std::error::Error for EventStreamError {}

pub fn encode_event(id: Option<&str>, data: &impl Serialize) -> Result<String, EventStreamError> {
    let data = serde_json::to_string(data).map_err(|_| EventStreamError::Data)?;
    match id {
        None => Ok(format!("data: {data}\n\n")),
        Some(id) if id.contains(['\r', '\n', '\0']) => Err(EventStreamError::Id),
        Some(id) => Ok(format!("id: {id}\ndata: {data}\n\n")),
    }
}

pub fn encode_comment(text: &str) -> String {
    format!(": {text}\n\n")
}

/// Reads `text/event-stream` as it arrives (WHATWG): lines end in LF, CR or CRLF, a comment and an
/// unknown field are skipped, an event with no data is none, and one the stream was cut in is lost.
#[derive(Debug, Default)]
pub struct EventStreamDecoder {
    line: Vec<u8>,
    /// The last byte ended a line with a CR, so an LF that follows is the same ending.
    after_cr: bool,
    started: bool,
    data: Option<String>,
    pending_id: Option<String>,
    last_event_id: Option<String>,
}

impl EventStreamDecoder {
    pub fn new() -> Self {
        Self::default()
    }

    /// What `Last-Event-ID` resumes after.
    pub fn last_event_id(&self) -> Option<&str> {
        self.last_event_id.as_deref()
    }

    /// The events completed by `chunk`.
    pub fn push(&mut self, chunk: &[u8]) -> Result<Vec<StreamEvent>, EventStreamError> {
        let mut events = Vec::new();
        for &byte in chunk {
            let ended_by_cr = std::mem::replace(&mut self.after_cr, byte == b'\r');
            match byte {
                b'\n' if ended_by_cr => {}
                b'\r' | b'\n' => {
                    let line = std::mem::take(&mut self.line);
                    events.extend(self.line_read(&line));
                }
                _ => {
                    if self.line.len() + self.data.as_ref().map_or(0, String::len) >= MAX_EVENT_BYTES {
                        return Err(EventStreamError::TooLarge);
                    }
                    self.line.push(byte);
                }
            }
        }
        Ok(events)
    }

    fn line_read(&mut self, line: &[u8]) -> Option<StreamEvent> {
        const BYTE_ORDER_MARK: &[u8] = b"\xef\xbb\xbf";
        let line = match std::mem::replace(&mut self.started, true) {
            false => line.strip_prefix(BYTE_ORDER_MARK).unwrap_or(line),
            true => line,
        };
        if line.is_empty() {
            self.last_event_id = self.pending_id.clone();
            return self.data.take().map(|data| StreamEvent { id: self.last_event_id.clone(), data });
        }
        let text = String::from_utf8_lossy(line);
        let (field, value) = text.split_once(':').unwrap_or((&text, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            "data" => match &mut self.data {
                None => self.data = Some(value.to_owned()),
                Some(data) => {
                    data.push('\n');
                    data.push_str(value);
                }
            },
            "id" if !value.contains('\0') => self.pending_id = Some(value.to_owned()),
            _ => {}
        }
        None
    }
}
