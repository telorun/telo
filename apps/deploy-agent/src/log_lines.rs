//! One line of an instance's output, as it leaves the machine: what it is, without its secrets, within the
//! bounds of one. No Node twin.

use serde_json::{Map, Value};
use telo_deploy_agent_protocol::bounds::LOG_LINE_BYTES;
use telo_deploy_agent_protocol::{
    LogContent, LogEntry, LogLine, LogRecord, LogStream, LogText, PresentLogTail, Redactor,
};

use crate::instants::this_instant;

/// A line as it was read.
pub struct Line {
    pub time: String,
    pub instance: String,
    pub deployment_id: String,
    pub run: u64,
    pub stream: LogStream,
    pub bytes: Vec<u8>,
    pub cut: bool,
}

/// What a tail is told of a line; `None` where its filters leave it out.
pub fn entry(line: Line, redactor: &Redactor, tail: &PresentLogTail) -> Option<LogEntry> {
    let text = String::from_utf8_lossy(&line.bytes).into_owned();
    let content = match record(&text).filter(|_| !line.cut) {
        Some(record) => {
            if tail.min_severity.is_some_and(|least| record.severity < least) {
                return None;
            }
            LogContent::Record(record)
        }
        None => LogContent::Text(LogText { text }),
    };
    let known = telorun_time(&line.time);
    let entry = LogEntry::Line(LogLine {
        time: if known { line.time } else { this_instant() },
        instance: line.instance,
        deployment_id: Some(line.deployment_id),
        run: line.run,
        stream: Some(line.stream),
        truncated: line.cut,
        content,
    });
    let LogEntry::Line(line) = redactor.redact_entry(entry) else { return None };
    if let Some(query) = &tail.query {
        // It is looked for in what is told, so nobody learns of a secret by asking for it.
        let said = match &line.content {
            LogContent::Text(text) => text.text.clone(),
            LogContent::Record(record) => Value::Object(record.record.clone()).to_string(),
        };
        if !said.to_lowercase().contains(&query.to_lowercase()) {
            return None;
        }
    }
    Some(LogEntry::Line(bounded(line)))
}

/// Whether the wire takes it as an instant.
fn telorun_time(text: &str) -> bool {
    text.ends_with('Z') && text.len() <= 35 && crate::instants::parse(text).is_some()
}

/// A line of Telo's JSON log format; `None` for any other.
fn record(text: &str) -> Option<LogRecord> {
    const LEVEL_CHARACTERS: usize = 32;
    if !text.starts_with('{') {
        return None;
    }
    let record: Map<String, Value> = serde_json::from_str(text).ok()?;
    let severity = record.get("severity")?.as_u64().and_then(|severity| u8::try_from(severity).ok())?;
    let level = record.get("level")?.as_str()?.to_owned();
    let message = record.get("msg")?.as_str()?.to_owned();
    ((1..=24).contains(&severity) && level.chars().count() <= LEVEL_CHARACTERS).then_some(LogRecord {
        severity,
        level,
        message,
        record,
    })
}

/// Cut at the bound of a line, at a character's end; a record that is longer is cut as the text it is.
fn bounded(mut line: LogLine) -> LogLine {
    let cut = |text: &mut String| {
        let mut end = LOG_LINE_BYTES.min(text.len());
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        let was = text.len();
        text.truncate(end);
        end < was
    };
    if let LogContent::Record(record) = &line.content {
        let text = Value::Object(record.record.clone()).to_string();
        if text.len() > LOG_LINE_BYTES || record.message.len() > LOG_LINE_BYTES {
            line.content = LogContent::Text(LogText { text });
        }
    }
    if let LogContent::Text(text) = &mut line.content {
        line.truncated |= cut(&mut text.text);
    }
    line
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use telo_deploy_agent_protocol::{Input, Inputs, REDACTED};

    use super::*;

    fn tail(min_severity: Option<u8>, query: Option<&str>) -> PresentLogTail {
        PresentLogTail {
            id: "ltl_aaaaaaaaaa".into(),
            generation: 1,
            environment_id: "env_aaaaaaaaaa".into(),
            follow: true,
            since: None,
            until: None,
            tail: None,
            instances: None,
            min_severity,
            query: query.map(str::to_owned),
            expires_at: "2026-12-01T10:00:00Z".into(),
        }
    }

    fn told(text: &str, tail: &PresentLogTail) -> Option<LogLine> {
        let secret = Input { value: "correct horse battery".into(), secret: true };
        let redactor = Redactor::new(&Inputs { values: BTreeMap::from([("S".to_owned(), secret)]) });
        let line = Line {
            time: "2026-12-01T10:00:00.000000001Z".into(),
            instance: "a".into(),
            deployment_id: "dpl_aaaaaaaaaa".into(),
            run: 0,
            stream: LogStream::Stdout,
            bytes: text.as_bytes().to_vec(),
            cut: false,
        };
        match entry(line, &redactor, tail) {
            Some(LogEntry::Line(line)) => Some(line),
            _ => None,
        }
    }

    #[test]
    fn a_line_leaves_without_its_secrets_before_it_is_cut_or_searched() {
        let text = |line: LogLine| match line.content {
            LogContent::Text(text) => text.text,
            LogContent::Record(record) => record.message,
        };
        let any = tail(None, None);
        assert_eq!(text(told("with correct horse battery", &any).unwrap()), format!("with {REDACTED}"));
        // At the bound no part of it is left.
        let long = format!("{}correct horse battery", "x".repeat(LOG_LINE_BYTES - 5));
        let line = told(&long, &any).unwrap();
        assert!(line.truncated && !text(line).contains("corr"));
        assert!(told("correct horse battery", &tail(None, Some("horse"))).is_none());
        assert!(told("Some TEXT", &tail(None, Some("text"))).is_some());

        let record = r#"{"time":"2026-12-01T10:00:00Z","level":"info","severity":9,"msg":"correct horse battery"}"#;
        let line = told(record, &any).unwrap();
        assert!(
            matches!(&line.content, LogContent::Record(record) if record.severity == 9 && record.message == REDACTED)
        );
        assert!(told(record, &tail(Some(17), None)).is_none());
        assert!(told("no record passes", &tail(Some(17), None)).is_some());
    }
}
