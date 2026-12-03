//! Takes a deployment's secret values out of what leaves the machine. No Node twin.

use std::collections::BTreeSet;

use serde_json::{Map, Value};

use crate::bounds::REDACTED_CHARACTERS;
use crate::log_batches::{LogContent, LogEntry};
use crate::sealed_inputs::Inputs;

pub const REDACTED: &str = "[redacted]";

/// Each secret of at least [`REDACTED_CHARACTERS`] characters, as it is, as JSON spells it inside a
/// string, and line by line when it holds several.
pub struct Redactor {
    /// The longest first, so a secret holding another is taken whole.
    spelled: Vec<String>,
    /// The first byte of any of them.
    starts: [bool; 256],
}

impl Redactor {
    pub fn new(inputs: &Inputs) -> Self {
        let mut spelled = BTreeSet::new();
        for input in inputs.values.values().filter(|input| input.secret) {
            let lines = input.value.split('\n').map(|line| line.strip_suffix('\r').unwrap_or(line));
            for part in std::iter::once(&*input.value).chain(lines) {
                if part.chars().count() < REDACTED_CHARACTERS {
                    continue;
                }
                let json = Value::from(part).to_string();
                spelled.insert(json[1..json.len() - 1].to_owned());
                spelled.insert(part.to_owned());
            }
        }
        let mut spelled = Vec::from_iter(spelled);
        spelled.sort_by_key(|part| std::cmp::Reverse(part.len()));
        let mut starts = [false; 256];
        for byte in spelled.iter().filter_map(|part| part.bytes().next()) {
            starts[usize::from(byte)] = true;
        }
        Self { spelled, starts }
    }

    pub fn redact(&self, text: &str) -> String {
        let mut redacted = String::with_capacity(text.len());
        let mut kept = 0;
        let mut at = 0;
        while let Some(&byte) = text.as_bytes().get(at) {
            let rest = &text.as_bytes()[at..];
            let secret = self.starts[usize::from(byte)]
                .then(|| self.spelled.iter().find(|part| rest.starts_with(part.as_bytes())))
                .flatten();
            match secret {
                None => at += 1,
                // Both ends of a secret are ends of characters, as its own text is whole.
                Some(part) => {
                    redacted.push_str(&text[kept..at]);
                    redacted.push_str(REDACTED);
                    at += part.len();
                    kept = at;
                }
            }
        }
        redacted.push_str(&text[kept..]);
        redacted
    }

    /// An entry with every string a line holds redacted, member names included. It comes before a line
    /// is cut, so no part of a secret is left at its end.
    pub fn redact_entry(&self, mut entry: LogEntry) -> LogEntry {
        if let LogEntry::Line(line) = &mut entry {
            match &mut line.content {
                LogContent::Text(text) => text.text = self.redact(&text.text),
                LogContent::Record(record) => {
                    record.message = self.redact(&record.message);
                    record.record = self.redact_members(std::mem::take(&mut record.record));
                }
            }
        }
        entry
    }

    fn redact_members(&self, members: Map<String, Value>) -> Map<String, Value> {
        members.into_iter().map(|(name, value)| (self.redact(&name), self.redact_value(value))).collect()
    }

    fn redact_value(&self, value: Value) -> Value {
        match value {
            Value::String(text) => Value::String(self.redact(&text)),
            Value::Array(items) => items.into_iter().map(|item| self.redact_value(item)).collect(),
            Value::Object(members) => Value::Object(self.redact_members(members)),
            other => other,
        }
    }
}
