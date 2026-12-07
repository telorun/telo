//! What an environment's instances say on a systemd machine: a journal namespace per environment
//! (`telo-app-<environment id>`), at most `JOURNAL_NAMESPACE_MIB` for all its instances together, written to
//! by `systemd-cat`, which keeps standard output at priority 6 and standard error at 3. No Node twin.

use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde_json::Value;
use telo_agent_protocol::LogStream;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::mpsc;

use super::commands::{run, Tools};
use crate::bounds::{JOURNAL_NAMESPACE_MIB, OUTPUT_LINES, OUTPUT_LINE_BYTES, UNIT_ENDS_EVERY};
use crate::instants::{epoch_text, instant};
use crate::machine::instances::{EngineError, OutputRange, RawOutput};

/// Where systemd reads a namespace's settings.
const SETTINGS: &str = "/etc/systemd";
const STDOUT_PRIORITY: &str = "6";
const STDERR_PRIORITY: &str = "3";

fn settings_of(namespace: &str) -> PathBuf {
    Path::new(SETTINGS).join(format!("journald@{namespace}.conf"))
}

/// The settings of a namespace: the bound of what it keeps, in memory and on disk.
pub fn settings() -> String {
    format!("[Journal]\nSystemMaxUse={JOURNAL_NAMESPACE_MIB}M\nRuntimeMaxUse={JOURNAL_NAMESPACE_MIB}M\n")
}

/// Has a namespace's settings written, before anything writes to it.
pub fn configure(namespace: &str) -> std::io::Result<()> {
    let path = settings_of(namespace);
    if std::fs::read_to_string(&path).is_ok_and(|held| held == settings()) {
        return Ok(());
    }
    let beside = path.with_extension("conf.new");
    std::fs::write(&beside, settings())?;
    std::fs::rename(&beside, &path)
}

/// Removes a namespace whole: its journald, its settings and what it kept.
pub async fn forget(tools: &Tools, namespace: &str) -> Result<(), EngineError> {
    for unit in [
        format!("systemd-journald@{namespace}.service"),
        format!("systemd-journald@{namespace}.socket"),
        format!("systemd-journald-varlink@{namespace}.socket"),
    ] {
        if let Err(error) = run(&tools.systemctl, &["stop", &unit]).await {
            if !error.why().contains("not loaded") {
                return Err(error);
            }
        }
    }
    let namespace = namespace.to_owned();
    let done = crate::files::blocking(move || {
        crate::files::remove_file(&settings_of(&namespace))?;
        let machine_id = std::fs::read_to_string("/etc/machine-id").unwrap_or_default();
        let machine_id = machine_id.trim();
        if !machine_id.is_empty() {
            for above in ["/var/log/journal", "/run/log/journal"] {
                crate::files::remove_tree(&Path::new(above).join(format!("{machine_id}.{namespace}")))?;
            }
        }
        Ok(())
    });
    done.await.map_err(|error| EngineError::Unavailable(format!("a journal namespace cannot be removed: {error}")))
}

/// One entry as `journalctl -o json` writes it, as a line of output; `None` for one of neither stream.
pub fn line_of(entry: &[u8]) -> Option<RawOutput> {
    let entry: Value = serde_json::from_slice(entry).ok()?;
    let stream = match entry["PRIORITY"].as_str()? {
        STDOUT_PRIORITY => LogStream::Stdout,
        STDERR_PRIORITY => LogStream::Stderr,
        _ => return None,
    };
    let micros: i64 = entry["__REALTIME_TIMESTAMP"].as_str()?.parse().ok()?;
    let mut bytes = match &entry["MESSAGE"] {
        Value::String(text) => text.as_bytes().to_vec(),
        // What is not UTF-8 is a list of its bytes.
        Value::Array(bytes) => bytes.iter().filter_map(Value::as_u64).filter_map(|byte| u8::try_from(byte).ok()).collect(),
        _ => Vec::new(),
    };
    let mut cut = entry["_LINE_BREAK"].as_str().is_some_and(|why| why == "line-max");
    if bytes.len() > OUTPUT_LINE_BYTES {
        bytes.truncate(OUTPUT_LINE_BYTES);
        cut = true;
    }
    Some(RawOutput::Line { time: instant(micros.div_euclid(1000)), stream, bytes, cut })
}

/// An instance's output as its journal has it; followed until `ended` is there and what came before it is
/// read.
pub fn output(
    tools: &Tools,
    namespace: &str,
    instance_id: &str,
    range: &OutputRange,
    ended: PathBuf,
) -> Result<mpsc::Receiver<RawOutput>, EngineError> {
    let mut arguments = vec![
        format!("--namespace={namespace}"),
        "--output=json".to_owned(),
        "--output-fields=MESSAGE,PRIORITY,_LINE_BREAK".to_owned(),
        "--quiet".to_owned(),
        "--no-pager".to_owned(),
        format!("SYSLOG_IDENTIFIER={instance_id}"),
    ];
    for (option, at) in [("--since", &range.since), ("--until", &range.until)] {
        if let Some(at) = at.as_deref().and_then(epoch_text) {
            arguments.push(format!("{option}=@{at}"));
        }
    }
    if let Some(tail) = range.tail {
        arguments.push(format!("--lines={tail}"));
    }
    if range.follow {
        arguments.push("--follow".to_owned());
    }
    let mut command = tokio::process::Command::new(&tools.journalctl);
    command.args(&arguments).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
    let mut child = command.spawn().map_err(|error| EngineError::Unavailable(format!("journalctl cannot be run: {error}")))?;
    let stdout = child.stdout.take().ok_or_else(|| EngineError::Unavailable("journalctl has no output".to_owned()))?;
    let (sender, receiver) = mpsc::channel(OUTPUT_LINES);
    let follow = range.follow;
    tokio::task::spawn_local(async move {
        let mut lines = BufReader::new(stdout);
        let mut entry = Vec::new();
        let mut ticks = tokio::time::interval(UNIT_ENDS_EVERY);
        // Once the instance ended, what it wrote before is read for one more tick.
        let mut ending = false;
        loop {
            tokio::select! {
                read = lines.read_until(b'\n', &mut entry) => match read {
                    Ok(0) => break,
                    Ok(_) => {
                        if let Some(line) = line_of(&entry) {
                            if sender.send(line).await.is_err() {
                                break;
                            }
                        }
                        entry.clear();
                    }
                    Err(error) => {
                        drop(sender.send(RawOutput::Broken(error.to_string())).await);
                        break;
                    }
                },
                _ = ticks.tick(), if follow => {
                    if ending {
                        break;
                    }
                    ending = ended.exists();
                }
                () = sender.closed() => break,
            }
        }
        drop(child.kill().await);
    });
    Ok(receiver)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn standard_error_is_told_from_standard_output_by_its_priority() {
        let entry = br#"{"__REALTIME_TIMESTAMP":"1700000000123456","PRIORITY":"3","MESSAGE":"failed"}"#;
        let Some(RawOutput::Line { time, stream, bytes, cut }) = line_of(entry) else { panic!() };
        assert_eq!((time.as_str(), stream, bytes.as_slice(), cut), ("2023-11-14T22:13:20.123Z", LogStream::Stderr, &b"failed"[..], false));
        let entry = br#"{"__REALTIME_TIMESTAMP":"1","PRIORITY":"6","MESSAGE":[104,255],"_LINE_BREAK":"line-max"}"#;
        let Some(RawOutput::Line { stream, bytes, cut, .. }) = line_of(entry) else { panic!() };
        assert_eq!((stream, bytes.as_slice(), cut), (LogStream::Stdout, &[104, 255][..], true));
        assert!(line_of(br#"{"__REALTIME_TIMESTAMP":"1","PRIORITY":"5","MESSAGE":"systemd"}"#).is_none());
        assert!(settings().contains("SystemMaxUse=100M"));
    }
}
