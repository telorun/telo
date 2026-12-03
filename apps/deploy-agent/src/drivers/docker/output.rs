//! What a container writes, as the engine keeps it. No Node twin.

use std::collections::VecDeque;

use telo_deploy_agent_protocol::LogStream;
use telorun_http_transport::IncomingBody;
use tokio::sync::mpsc;

use super::engine::{encoded, Called};
use super::Docker;
use crate::bounds::{ENGINE_STREAM_IDLE, OUTPUT_LINES, OUTPUT_LINE_BYTES};
use crate::instants::epoch_text;
use crate::machine::instances::{OutputRange, RawOutput};

impl Docker {
    pub async fn output_of(&self, id: &str, range: &OutputRange) -> Called<mpsc::Receiver<RawOutput>> {
        let mut path = format!("/containers/telo-{}-{id}/logs?stdout=1&stderr=1&timestamps=1", self.machine);
        if range.follow {
            path.push_str("&follow=1");
        }
        for (name, at) in [("since", &range.since), ("until", &range.until)] {
            if let Some(at) = at.as_deref().and_then(epoch_text) {
                path.push_str(&format!("&{name}={at}"));
            }
        }
        let tail = range.tail.map_or_else(|| "all".to_owned(), |lines| lines.to_string());
        path.push_str(&format!("&tail={}", encoded(&tail)));
        let body = self.engine.stream(&path, ENGINE_STREAM_IDLE).await?;
        let (sender, receiver) = mpsc::channel(OUTPUT_LINES);
        tokio::task::spawn_local(async move {
            let closed = sender.clone();
            tokio::select! {
                () = copy(body, sender) => {}
                () = closed.closed() => {}
            }
        });
        Ok(receiver)
    }
}

async fn copy(mut body: IncomingBody, sender: mpsc::Sender<RawOutput>) {
    let mut reader = Reader::default();
    loop {
        match body.chunk().await {
            Ok(Some(chunk)) => reader.held.extend(chunk.iter()),
            Ok(None) => break,
            Err(error) => {
                drop(sender.send(RawOutput::Broken(error.message)).await);
                return;
            }
        }
        loop {
            match reader.next() {
                Ok(Some(line)) => {
                    if sender.send(line).await.is_err() {
                        return;
                    }
                }
                Ok(None) => break,
                Err(why) => {
                    drop(sender.send(RawOutput::Broken(why.to_owned())).await);
                    return;
                }
            }
        }
    }
    for line in reader.rest() {
        if sender.send(line).await.is_err() {
            return;
        }
    }
}

/// A line that is not whole yet.
#[derive(Default)]
struct Part {
    time: String,
    bytes: Vec<u8>,
    cut: bool,
}

/// Takes the engine's frames apart: a stream's number, three bytes, a length, and a message of that length,
/// which is its time, a space, and a line or a part of a longer one.
#[derive(Default)]
struct Reader {
    held: VecDeque<u8>,
    parts: [Part; 2],
}

const HEAD: usize = 8;
/// The engine splits a longer message itself.
const FRAME_BYTES: usize = 1024 * 1024;

impl Reader {
    fn next(&mut self) -> Result<Option<RawOutput>, &'static str> {
        loop {
            if self.held.len() < HEAD {
                return Ok(None);
            }
            let length = (4..HEAD).fold(0usize, |length, at| length << 8 | usize::from(self.held[at]));
            if length > FRAME_BYTES {
                return Err("the engine's output does not read");
            }
            if self.held.len() < HEAD + length {
                return Ok(None);
            }
            let stream = self.held[0];
            let message: Vec<u8> = self.held.drain(..HEAD + length).skip(HEAD).collect();
            let at = usize::from(stream == 2);
            let part = &mut self.parts[at];
            let (time, text) = match message.iter().position(|byte| *byte == b' ') {
                Some(space) => (String::from_utf8_lossy(&message[..space]).into_owned(), &message[space + 1..]),
                None => (String::new(), &message[..]),
            };
            if part.time.is_empty() {
                part.time = time;
            }
            let (text, whole) = match text.strip_suffix(b"\n") {
                Some(text) => (text, true),
                None => (text, false),
            };
            let room = OUTPUT_LINE_BYTES.saturating_sub(part.bytes.len());
            part.cut |= text.len() > room;
            part.bytes.extend_from_slice(&text[..text.len().min(room)]);
            if whole {
                return Ok(Some(line(at, std::mem::take(part))));
            }
        }
    }

    fn rest(self) -> Vec<RawOutput> {
        let rest = self.parts.into_iter().enumerate().filter(|(_, part)| !part.bytes.is_empty());
        rest.map(|(at, part)| line(at, part)).collect()
    }
}

fn line(at: usize, part: Part) -> RawOutput {
    let stream = if at == 1 { LogStream::Stderr } else { LogStream::Stdout };
    let bytes = part.bytes.strip_suffix(b"\r").map(<[u8]>::to_vec).unwrap_or(part.bytes);
    RawOutput::Line { time: part.time, stream, bytes, cut: part.cut }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_are_put_together_into_lines_of_each_stream() {
        let frame = |stream: u8, text: &str| {
            let mut frame = vec![stream, 0, 0, 0];
            frame.extend_from_slice(&u32::try_from(text.len()).unwrap().to_be_bytes());
            frame.extend_from_slice(text.as_bytes());
            frame
        };
        let bytes = [
            frame(1, "2026-12-01T10:00:00.000000001Z first pa"),
            frame(2, "2026-12-01T10:00:01Z wrong\r\n"),
            frame(1, "2026-12-01T10:00:02Z rt\n"),
            frame(1, "2026-12-01T10:00:03Z left"),
        ]
        .concat();
        let mut reader = Reader::default();
        let mut lines = Vec::new();
        for byte in bytes {
            reader.held.push_back(byte);
            while let Some(line) = reader.next().unwrap() {
                lines.push(line);
            }
        }
        lines.extend(reader.rest());
        let lines: Vec<_> = lines
            .into_iter()
            .map(|line| match line {
                RawOutput::Line { time, stream, bytes, .. } => {
                    format!("{time} {} {}", stream.as_str(), String::from_utf8(bytes).unwrap())
                }
                RawOutput::Broken(why) => why,
            })
            .collect();
        assert_eq!(
            lines,
            [
                "2026-12-01T10:00:01Z stderr wrong",
                "2026-12-01T10:00:00.000000001Z stdout first part",
                "2026-12-01T10:00:03Z stdout left",
            ]
        );
    }
}
