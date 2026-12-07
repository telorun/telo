//! The output an agent sends. No Node twin.

use crate::bounds::{LOG_BATCH_ENTRIES, LOG_LINE_BYTES};
use crate::common::{detail, id, instance_label, timestamp};
use crate::shape::{count, filled_list, integer, json, nullable, objects, of, text, unions, word, words, Boolean};

words! {
    pub enum LogStream {
        Stdout = "stdout",
        Stderr = "stderr",
    }

    pub enum LogInstanceState {
        Running = "running",
        Restarted = "restarted",
        Stopped = "stopped",
    }

    pub enum LogGapReason {
        RateLimited = "rate_limited",
        BacklogTruncated = "backlog_truncated",
        HistoryUnavailable = "history_unavailable",
        SourceRestarted = "source_restarted",
    }

    pub enum LogEndCode {
        Complete = "complete",
        LogsUnavailable = "logs_unavailable",
        SourceUnavailable = "source_unavailable",
        EnvironmentDeleted = "environment_deleted",
    }
}

objects! {
    pub struct LogLine {
        /// When it was recorded: RFC 3339, up to nanoseconds.
        time: String = "time", timestamp();
        instance: String = "instance", instance_label();
        deployment_id: Option<String> = "deploymentId", nullable(id());
        run: u64 = "run", count();
        /// Null where the driver cannot tell.
        stream: Option<LogStream> = "stream", nullable(word());
        /// Cut at the bound of a line.
        truncated: bool = "truncated", Boolean;
        content: LogContent = "content", of();
    }

    pub struct LogText {
        text: String = "text", text(0, LOG_LINE_BYTES);
    }

    pub struct LogRecord {
        severity: u8 = "severity", integer(1, 24);
        level: String = "level", text(0, 32);
        message: String = "message", text(0, LOG_LINE_BYTES);
        record: serde_json::Map<String, serde_json::Value> = "record", json(LOG_LINE_BYTES);
    }

    pub struct LogInstance {
        at: String = "at", timestamp();
        instance: String = "instance", instance_label();
        deployment_id: Option<String> = "deploymentId", nullable(id());
        state: LogInstanceState = "state", word();
        run: u64 = "run", count();
    }

    pub struct LogGap {
        at: String = "at", timestamp();
        instance: Option<String> = "instance", nullable(instance_label());
        reason: LogGapReason = "reason", word();
        dropped: Option<u64> = "dropped", nullable(count());
    }

    /// The backlog has been sent.
    pub struct LogLive {
        at: String = "at", timestamp();
    }

    pub struct LogEnd {
        code: LogEndCode = "code", word();
        message: String = "message", detail();
    }

    /// `POST /agent/v1/log-batches`.
    pub struct LogBatch {
        tail_id: String = "tailId", id();
        /// 0, then one more for each batch of the tail.
        sequence: u64 = "sequence", count();
        entries: Vec<LogEntry> = "entries", filled_list(LOG_BATCH_ENTRIES, of());
    }

    pub struct LogBatchResponse {
        /// The sequence expected next.
        next: u64 = "next", count();
        /// Nobody reads the tail any more: send nothing further.
        stop: bool = "stop", Boolean;
    }
}

unions! {
    pub enum LogContent by "kind" {
        Text(LogText) = "text",
        Record(LogRecord) = "record",
    }

    /// One line of output, or one thing about the stream of them. Each member means what the deploy
    /// protocol's of that name does.
    pub enum LogEntry by "type" {
        Line(LogLine) = "line",
        Instance(LogInstance) = "instance",
        Gap(LogGap) = "gap",
        Live(LogLive) = "live",
        End(LogEnd) = "end",
    }
}
