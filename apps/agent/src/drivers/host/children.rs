//! The host driver's children: every process it starts, contained (`platform::containment`) so that its whole
//! tree ends with the agent however the agent ends, its output kept in files of its own, and how it ended
//! written beside them. One task per child holds it and does what is asked of it. No Node twin.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::rc::Rc;
use std::time::Duration;

use telo_agent_protocol::{ExitReason, LogStream};
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::sync::{mpsc, watch};
use tokio::task::spawn_local;

use crate::bounds::{ENGINE_IDLE, OUTPUT_FILE_MIB, OUTPUT_LINES, OUTPUT_LINE_BYTES, UNIT_ENDS_EVERY};
use crate::instants::{instant, now, parse};
use crate::machine::instances::{End, EngineError, OutputRange, RawOutput};
use crate::platform::containment::{Contained, Ending, Exit, Input, Owner};

/// What is asked of a child that runs.
enum Ask {
    Terminate,
    End,
}

/// A child that runs, as its task holds it.
struct Running {
    asks: mpsc::UnboundedSender<Ask>,
    /// Turns true once it ended and its end is written.
    ended: watch::Receiver<bool>,
}

/// How a child is started.
pub struct Started<'a> {
    pub program: &'a Path,
    pub arguments: &'a [String],
    pub environment: &'a [(String, String)],
    pub directory: &'a Path,
}

/// The children of one kind, each with a directory of its own for its output and its end.
pub struct Children {
    owner: Owner,
    running: RefCell<BTreeMap<String, Running>>,
}

/// One line of a child's output as its file keeps it: `<millis>\t<o|e>\t<0|1>\t<bytes>`.
fn record(stream: LogStream, cut: bool, bytes: &[u8]) -> Vec<u8> {
    let stream = if stream == LogStream::Stderr { 'e' } else { 'o' };
    let mut line = format!("{}\t{stream}\t{}\t", now(), u8::from(cut)).into_bytes();
    line.extend_from_slice(bytes);
    line.push(b'\n');
    line
}

fn read_record(line: &[u8]) -> Option<(i64, LogStream, bool, Vec<u8>)> {
    let mut parts = line.splitn(4, |byte| *byte == b'\t');
    let at = std::str::from_utf8(parts.next()?).ok()?.parse().ok()?;
    let stream = if parts.next()? == b"e" { LogStream::Stderr } else { LogStream::Stdout };
    let cut = parts.next()? == b"1";
    Some((at, stream, cut, parts.next()?.to_vec()))
}

/// Where a child's output and end are.
pub fn output_file(directory: &Path) -> PathBuf {
    directory.join("output")
}

fn previous_output(directory: &Path) -> PathBuf {
    directory.join("output.1")
}

pub fn end_file(directory: &Path) -> PathBuf {
    directory.join("ended")
}

/// How a child ended, as its file says it; `None` where there is no such file or it does not read (told of).
pub fn end_of(directory: &Path) -> Option<End> {
    let file = end_file(directory);
    let text = match std::fs::read_to_string(&file) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return None,
        Err(error) => {
            tracing::warn!(%error, file = %file.display(), "how a child ended cannot be read");
            return None;
        }
    };
    let end = serde_json::from_str::<serde_json::Value>(&text).ok().and_then(|value| {
        let reason = match value.get("reason")?.as_str()? {
            "finished" => ExitReason::Finished,
            "failed" => ExitReason::Failed,
            "stopped" => ExitReason::Stopped,
            "killed" => ExitReason::Killed,
            _ => ExitReason::Unknown,
        };
        Some(End {
            at: value.get("at")?.as_i64()?,
            code: value.get("code").and_then(serde_json::Value::as_i64),
            signal: value.get("signal").and_then(|signal| signal.as_str()).map(str::to_owned),
            reason,
        })
    });
    if end.is_none() {
        tracing::warn!(file = %file.display(), "how a child ended is not what its file should say");
    }
    end
}

fn end_from(exit: &std::io::Result<Exit>) -> End {
    let at = now();
    let Ok(exit) = exit else { return End { at, code: None, signal: None, reason: ExitReason::Unknown } };
    let (code, signal) = (exit.status.code().map(i64::from), crate::platform::signal_of(&exit.status));
    let reason = match (exit.ending, code, signal.as_deref()) {
        (Ending::Stopped, ..) => ExitReason::Stopped,
        (Ending::Finished, Some(0), _) => ExitReason::Finished,
        (Ending::Finished, _, Some("SIGKILL")) => ExitReason::Killed,
        (Ending::Finished, ..) => ExitReason::Failed,
    };
    End { at, code, signal, reason }
}

fn reason_word(reason: &ExitReason) -> &'static str {
    match reason {
        ExitReason::Finished => "finished",
        ExitReason::Failed => "failed",
        ExitReason::Stopped => "stopped",
        ExitReason::Killed => "killed",
        _ => "unknown",
    }
}

impl Children {
    pub fn new(owner: Owner) -> Self {
        Self { owner, running: RefCell::default() }
    }

    /// Whether `id` runs.
    pub fn runs(&self, id: &str) -> bool {
        self.running.borrow().get(id).is_some_and(|running| !*running.ended.borrow())
    }

    /// Starts `id`, its output and end in `directory`; `ended` is called once its end is written. One that runs
    /// is left as it is.
    pub fn start(&self, id: &str, started: Started<'_>, directory: &Path, ended: Rc<dyn Fn()>) -> Result<(), EngineError> {
        if self.runs(id) {
            return Ok(());
        }
        let mut command = std::process::Command::new(started.program);
        command.args(started.arguments).current_dir(started.directory);
        // The graphical session and everything else of this process's, but what is Telo's to say.
        for (name, _) in std::env::vars_os() {
            if name.to_str().is_some_and(|name| name.starts_with("TELO_")) {
                command.env_remove(name);
            }
        }
        command.envs(started.environment.iter().map(|(name, value)| (name, value)));
        command.stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = self.owner.spawn(command, Input::Null).map_err(|error| {
            EngineError::Refused(format!("{} cannot be started: {error}", started.program.display()))
        })?;
        crate::files::remove_file(&end_file(directory)).map_err(|error| EngineError::Unavailable(error.to_string()))?;
        let (asks, receiving) = mpsc::unbounded_channel();
        let (ending, ended_watch) = watch::channel(false);
        self.running.borrow_mut().insert(id.to_owned(), Running { asks, ended: ended_watch });
        let (lines, written) = mpsc::channel(OUTPUT_LINES);
        let readers = [
            child.take_stdout().map(|out| spawn_local(read_lines(out, LogStream::Stdout, lines.clone()))),
            child.take_stderr().map(|out| spawn_local(read_lines(out, LogStream::Stderr, lines.clone()))),
        ];
        drop(lines);
        let writer = spawn_local(write_lines(written, directory.to_owned()));
        let directory = directory.to_owned();
        spawn_local(async move {
            let exit = hold(&mut child, receiving).await;
            for reader in readers.into_iter().flatten() {
                let _ = reader.await;
            }
            let _ = writer.await;
            let end = end_from(&exit);
            if let Err(error) = &exit {
                tracing::warn!(%error, "how a child ended is not known");
            }
            let document = serde_json::json!({
                "at": end.at,
                "code": end.code,
                "signal": end.signal,
                "reason": reason_word(&end.reason),
            });
            let written = crate::files::write_private(&end_file(&directory), document.to_string().as_bytes());
            if let Err(error) = written {
                tracing::warn!(%error, "how a child ended cannot be written");
            }
            let _ = ending.send(true);
            ended();
        });
        Ok(())
    }

    /// Asks `id` to end, and ends it after `grace`; whether it was running.
    pub async fn stop(&self, id: &str, grace: Duration) -> Result<bool, EngineError> {
        let Some((asks, mut ended)) = self.handle(id) else { return Ok(false) };
        if *ended.borrow() {
            return Ok(false);
        }
        let _ = asks.send(Ask::Terminate);
        if tokio::time::timeout(grace, ended.wait_for(|ended| *ended)).await.is_err() {
            let _ = asks.send(Ask::End);
            let done = tokio::time::timeout(ENGINE_IDLE, ended.wait_for(|ended| *ended)).await;
            done.map_err(|_| EngineError::Unavailable(format!("{id} did not end")))?.ok();
        }
        Ok(true)
    }

    /// Ends every child that runs at once, and waits for the ends to be written, for `QUIT_END_WAIT` at most.
    pub async fn end_all(&self) {
        let running: Vec<_> = self.running.borrow().values().map(|running| (running.asks.clone(), running.ended.clone())).collect();
        let mut waiting = Vec::new();
        for (asks, ended) in running {
            if !*ended.borrow() {
                let _ = asks.send(Ask::End);
                waiting.push(ended);
            }
        }
        let ended = async {
            for mut ended in waiting {
                let _ = ended.wait_for(|ended| *ended).await;
            }
        };
        let _ = tokio::time::timeout(crate::bounds::QUIT_END_WAIT, ended).await;
    }

    /// Forgets `id`, ending it at once where it runs.
    pub async fn forget(&self, id: &str) -> Result<(), EngineError> {
        self.stop(id, Duration::ZERO).await?;
        self.running.borrow_mut().remove(id);
        Ok(())
    }

    /// Every child known, running or ended.
    pub fn known(&self) -> Vec<String> {
        self.running.borrow().keys().cloned().collect()
    }

    fn handle(&self, id: &str) -> Option<(mpsc::UnboundedSender<Ask>, watch::Receiver<bool>)> {
        let running = self.running.borrow();
        let running = running.get(id)?;
        Some((running.asks.clone(), running.ended.clone()))
    }
}

/// Holds a child until it ends, doing what is asked of it meanwhile.
async fn hold(child: &mut Contained, mut asks: mpsc::UnboundedReceiver<Ask>) -> std::io::Result<Exit> {
    loop {
        tokio::select! {
            exit = child.wait() => return exit,
            ask = asks.recv() => {
                let done = match ask {
                    Some(Ask::Terminate) => child.terminate(),
                    Some(Ask::End) => child.end(),
                    // Nobody holds it any more: ended once, then only waited for.
                    None => {
                        if let Err(error) = child.end() {
                            tracing::warn!(%error, "a child was not signalled");
                        }
                        return child.wait().await;
                    }
                };
                if let Err(error) = done {
                    tracing::warn!(%error, "a child was not signalled");
                }
            }
        }
    }
}

/// Reads one stream of a child line by line, each line held to `OUTPUT_LINE_BYTES` and the rest of it dropped.
async fn read_lines(mut from: impl AsyncRead + Unpin, stream: LogStream, lines: mpsc::Sender<Vec<u8>>) {
    let (mut line, mut cut) = (Vec::new(), false);
    let mut buffer = [0u8; 8192];
    loop {
        let read = match from.read(&mut buffer).await {
            Ok(0) => break,
            Ok(read) => read,
            Err(error) => {
                tracing::warn!(%error, ?stream, "a child's output stopped being read");
                break;
            }
        };
        for byte in &buffer[..read] {
            if *byte == b'\n' {
                let whole = std::mem::take(&mut line);
                if lines.send(record(stream.clone(), cut, &whole)).await.is_err() {
                    return;
                }
                cut = false;
            } else if line.len() < OUTPUT_LINE_BYTES {
                line.push(*byte);
            } else {
                cut = true;
            }
        }
    }
    if !line.is_empty() {
        let _ = lines.send(record(stream, cut, &line)).await;
    }
}

/// Appends what the readers read to the output file, keeping the one before once it passes `OUTPUT_FILE_MIB`.
async fn write_lines(mut lines: mpsc::Receiver<Vec<u8>>, directory: PathBuf) {
    use tokio::io::AsyncWriteExt;
    let file = output_file(&directory);
    let open = || {
        let file = output_file(&directory);
        async move { tokio::fs::OpenOptions::new().create(true).append(true).open(file).await }
    };
    let Ok(mut out) = open().await else {
        tracing::warn!(file = %file.display(), "a child's output cannot be kept");
        while lines.recv().await.is_some() {}
        return;
    };
    let mut rotating = true;
    while let Some(line) = lines.recv().await {
        if let Err(error) = out.write_all(&line).await {
            tracing::warn!(%error, file = %file.display(), "a child's output cannot be kept");
            continue;
        }
        if !rotating {
            continue;
        }
        let long = match out.metadata().await {
            Ok(found) => found.len() > OUTPUT_FILE_MIB * 1024 * 1024,
            Err(error) => {
                tracing::warn!(%error, file = %file.display(), "a child's output file cannot be measured; it is no longer rotated");
                rotating = false;
                false
            }
        };
        if !long {
            continue;
        }
        if let Err(error) = tokio::fs::rename(&file, previous_output(&directory)).await {
            tracing::warn!(%error, file = %file.display(), "a child's output file cannot be kept as the one before; it is no longer rotated");
            rotating = false;
            continue;
        }
        match open().await {
            Ok(again) => out = again,
            Err(error) => {
                tracing::warn!(%error, file = %file.display(), "a child's output file cannot be opened again; it is no longer kept");
                while lines.recv().await.is_some() {}
                return;
            }
        }
    }
    if let Err(error) = out.flush().await {
        tracing::warn!(%error, file = %file.display(), "a child's output cannot be flushed");
    }
}

/// Opens a file of a child's output; `None` where there is none (yet).
async fn open_output(file: &Path) -> std::io::Result<Option<tokio::fs::File>> {
    match tokio::fs::File::open(file).await {
        Ok(opened) => Ok(Some(opened)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// Reads what an open file of output holds past what was read of it, and takes the whole lines of it off
/// `pending`, which keeps a line not yet written whole.
async fn whole_lines(file: &mut tokio::fs::File, pending: &mut Vec<u8>) -> std::io::Result<Vec<(i64, LogStream, bool, Vec<u8>)>> {
    file.read_to_end(pending).await?;
    let whole = pending.iter().rposition(|byte| *byte == b'\n').map_or(0, |last| last + 1);
    let lines: Vec<_> = pending[..whole].split(|byte| *byte == b'\n').filter_map(read_record).collect();
    pending.drain(..whole);
    Ok(lines)
}

/// A child's output in `directory`, as asked: its backlog within `since`, `until` and `tail`, then, followed,
/// what comes until it ended. The file is held open as it is followed, so only what is new is read, and once it
/// is kept as the one before, what it still had is read before the new one. It looks twice a second and sees one
/// rotation per look: a child writing over two files' worth between looks loses the middle one's lines.
pub fn output(directory: &Path, range: &OutputRange) -> mpsc::Receiver<RawOutput> {
    let (sender, receiver) = mpsc::channel(OUTPUT_LINES);
    let (directory, range) = (directory.to_owned(), range.clone());
    spawn_local(async move {
        let unread = |file: &Path, error: std::io::Error| RawOutput::Broken(format!("{} cannot be read: {error}", file.display()));
        let since = range.since.as_deref().and_then(parse);
        let until = range.until.as_deref().and_then(parse);
        let within = |at: i64| since.is_none_or(|since| at >= since) && until.is_none_or(|until| at <= until);
        let (previous, current) = (previous_output(&directory), output_file(&directory));
        // The file followed is opened before the one before it is read, so nothing written between is lost.
        let mut held = match open_output(&current).await {
            Ok(held) => held,
            Err(error) => return drop(sender.send(unread(&current, error)).await),
        };
        let mut backlog = match tokio::fs::read(&previous).await {
            Ok(bytes) => bytes.split(|byte| *byte == b'\n').filter_map(read_record).collect(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(error) => return drop(sender.send(unread(&previous, error)).await),
        };
        let mut pending = Vec::new();
        if let Some(file) = held.as_mut() {
            match whole_lines(file, &mut pending).await {
                Ok(lines) => backlog.extend(lines),
                Err(error) => return drop(sender.send(unread(&current, error)).await),
            }
        }
        backlog.retain(|(at, ..)| within(*at));
        let skip = range.tail.map_or(0, |tail| backlog.len().saturating_sub(usize::try_from(tail).unwrap_or(usize::MAX)));
        for (at, stream, cut, bytes) in backlog.into_iter().skip(skip) {
            if sender.send(RawOutput::Line { time: instant(at), stream, bytes, cut }).await.is_err() {
                return;
            }
        }
        if !range.follow {
            return;
        }
        loop {
            let over = end_file(&directory).exists();
            let mut read = false;
            if let Some(file) = held.as_mut() {
                let lines = match whole_lines(file, &mut pending).await {
                    Ok(lines) => lines,
                    Err(error) => return drop(sender.send(unread(&current, error)).await),
                };
                read = !lines.is_empty();
                for (at, stream, cut, bytes) in lines {
                    if until.is_some_and(|until| at > until) {
                        return;
                    }
                    if sender.send(RawOutput::Line { time: instant(at), stream, bytes, cut }).await.is_err() {
                        return;
                    }
                }
            }
            // Read to its end: where the path names another file now, the held one was kept as the one before.
            let there = match open_output(&current).await {
                Ok(there) => there,
                Err(error) => return drop(sender.send(unread(&current, error)).await),
            };
            if let Some(there) = there {
                let moved = match &held {
                    None => true,
                    // The held file is measured first: Windows tells files apart by length, so output appended
                    // between the two looks must not make the same file look shorter.
                    Some(file) => match file.metadata().await {
                        Ok(of_held) => match there.metadata().await {
                            Ok(at_path) => crate::platform::another_file(&of_held, &at_path),
                            Err(error) => return drop(sender.send(unread(&current, error)).await),
                        },
                        Err(error) => return drop(sender.send(unread(&current, error)).await),
                    },
                };
                if moved {
                    // What was appended between the last read and the rename is still in the held file.
                    if let Some(file) = held.as_mut() {
                        let lines = match whole_lines(file, &mut pending).await {
                            Ok(lines) => lines,
                            Err(error) => return drop(sender.send(unread(&current, error)).await),
                        };
                        for (at, stream, cut, bytes) in lines {
                            if until.is_some_and(|until| at > until) {
                                return;
                            }
                            if sender.send(RawOutput::Line { time: instant(at), stream, bytes, cut }).await.is_err() {
                                return;
                            }
                        }
                    }
                    (held, pending) = (Some(there), Vec::new());
                    continue;
                }
            }
            if read {
                continue;
            }
            if over {
                return;
            }
            tokio::time::sleep(UNIT_ENDS_EVERY).await;
        }
    });
    receiver
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_of_output_is_kept_whole_with_its_stream_and_time() {
        let kept = record(LogStream::Stderr, true, b"a\tb");
        let (at, stream, cut, bytes) = read_record(&kept[..kept.len() - 1]).unwrap();
        assert!(at > 0 && cut);
        assert_eq!((stream, bytes), (LogStream::Stderr, b"a\tb".to_vec()));
    }

    fn lines(of: &[&str]) -> Vec<u8> {
        of.iter().flat_map(|line| record(LogStream::Stdout, false, line.as_bytes())).collect()
    }

    async fn said(output: &mut mpsc::Receiver<RawOutput>, count: usize) -> Vec<String> {
        let mut said = Vec::new();
        while said.len() < count {
            match tokio::time::timeout(Duration::from_secs(10), output.recv()).await.unwrap() {
                Some(RawOutput::Line { bytes, .. }) => said.push(String::from_utf8(bytes).unwrap()),
                other => panic!("{other:?} after {said:?}"),
            }
        }
        said
    }

    #[tokio::test]
    async fn a_follower_reads_what_the_file_had_before_it_was_kept_as_the_one_before_then_the_new_one() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().to_owned();
        tokio::task::LocalSet::new()
            .run_until(async move {
                std::fs::write(output_file(&path), lines(&["one", "two"])).unwrap();
                let mut output = output(&path, &OutputRange { follow: true, ..OutputRange::default() });
                assert_eq!(said(&mut output, 2).await, ["one", "two"]);
                // Written, then kept as the one before before the follower looked again, then a new file.
                let mut file = std::fs::OpenOptions::new().append(true).open(output_file(&path)).unwrap();
                std::io::Write::write_all(&mut file, &lines(&["three"])).unwrap();
                std::fs::rename(output_file(&path), previous_output(&path)).unwrap();
                std::fs::write(output_file(&path), lines(&["four"])).unwrap();
                assert_eq!(said(&mut output, 2).await, ["three", "four"]);
                std::fs::write(end_file(&path), b"{}").unwrap();
                assert!(tokio::time::timeout(Duration::from_secs(10), output.recv()).await.unwrap().is_none());
            })
            .await;
    }

    #[tokio::test]
    async fn output_that_cannot_be_read_is_told_and_none_there_is_none() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().to_owned();
        tokio::task::LocalSet::new()
            .run_until(async move {
                let mut output = output(&path, &OutputRange::default());
                assert!(output.recv().await.is_none(), "no output yet is no line and no failure");
                std::fs::create_dir(previous_output(&path)).unwrap();
                let mut output = super::output(&path, &OutputRange::default());
                let told = output.recv().await;
                assert!(matches!(&told, Some(RawOutput::Broken(why)) if why.contains("output.1")), "{told:?}");
            })
            .await;
    }
}
