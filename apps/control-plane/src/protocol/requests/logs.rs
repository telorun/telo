//! An environment's output, read where it runs. No Node twin.

use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::json;
use telo_deploy_agent_protocol as agent;
use telo_deploy_agent_protocol::LOG_TAIL_ID_PREFIX;
use telorun_deploy_protocol::shapes::{
    LogEnd, LogEndCode, LogEvent, LogGap, LogGapReason, LogInstance, LogInstanceState, LogLine, LogLineKind,
    LogLineStream, LogLive,
};
use telorun_deploy_protocol::{decode_base64url, encode_base64url};
use telorun_http_transport::http::HeaderMap;
use telorun_http_transport::IncomingBody;

use crate::agents::log_batches::{tail_topic, Piece, PieceRow};
use crate::bounds::{AGENT_CONNECTED, HOUR, LOG_CURSOR_INSTANCES, LOG_EVERY, LOG_FIRST_WAIT, LOG_TAIL_LIFE};
use crate::error::Failure;
use crate::host::Host;
use crate::instants::instant;
use crate::model::desired_items::{put_item, Item, ItemKind};
use crate::model::placements::facts_of;
use crate::model::publication::{target_of, wanted_deployment};
use crate::protocol::event_stream::{open, Reader, Waited};
use crate::protocol::handlers::Call;
use crate::protocol::message::{header, Outgoing};
use crate::protocol::refusal::Refusal;
use crate::random::new_own_id;
use crate::store::records::select;
use crate::{in_read, in_write, values};

/// What a reader was sent last of each instance: an instant, and how many lines of it.
type Cursor = BTreeMap<String, (String, u64)>;

fn encoded(cursor: &Cursor) -> String {
    encode_base64url(json!(cursor).to_string().as_bytes())
}

fn decoded(text: &str) -> Option<Cursor> {
    let cursor: Cursor = serde_json::from_slice(&decode_base64url(text)?).ok()?;
    let timed = |(at, _): &(String, u64)| order(at).is_some();
    (!cursor.is_empty() && cursor.len() <= LOG_CURSOR_INSTANCES && cursor.values().all(timed)).then_some(cursor)
}

/// An instant as text that compares as it does: with nine digits after the second.
fn order(at: &str) -> Option<String> {
    let text = at.strip_suffix('Z')?;
    let (second, fraction) = text.split_once('.').unwrap_or((text, ""));
    let digits = fraction.len() <= 9 && fraction.bytes().all(|byte| byte.is_ascii_digit());
    (second.len() == "2026-12-01T00:00:00".len() && digits).then(|| format!("{second}.{fraction:0<9}"))
}

/// An instant as an agent reads it.
fn utc(at: &str) -> Option<String> {
    if order(at).is_some() {
        return Some(at.to_owned());
    }
    crate::instants::parse(at).map(instant)
}

struct Asked {
    follow: bool,
    since: Option<String>,
    until: Option<String>,
    tail: Option<u64>,
    instances: Option<Vec<String>>,
    min_severity: Option<u8>,
    query: Option<String>,
    cursor: Cursor,
}

fn asked(call: &Call<'_>, headers: &HeaderMap) -> Result<Asked, Refusal> {
    let follow = call.query("follow") != Some("false");
    if follow && call.query("until").is_some() {
        return Err(Refusal::malformed("/query/until", "is only for follow=false"));
    }
    let mut instances = Vec::new();
    for (_, label) in call.query.iter().filter(|(name, _)| name == "instance") {
        let plain = |byte: u8| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'-');
        if label.is_empty() || label.len() > 32 || !label.bytes().all(plain) {
            return Err(Refusal::malformed("/query/instance", "is no instance's label"));
        }
        instances.push(label.clone());
    }
    if instances.len() > agent::bounds::TAILED_INSTANCES {
        return Err(Refusal::malformed("/query/instance", "names too many instances"));
    }
    let instant_of = |name: &str| match call.query(name) {
        Some(at) => utc(at).map(Some).ok_or_else(|| Refusal::malformed(&format!("/query/{name}"), "is no instant")),
        None => Ok(None),
    };
    let query = call.query("q").filter(|text| !text.is_empty());
    if query.is_some_and(|text| text.chars().count() > 1024) {
        return Err(Refusal::malformed("/query/q", "is too long"));
    }
    // It wins over `since` and `tail`.
    let cursor = header(headers, "last-event-id").and_then(decoded).unwrap_or_default();
    let resumed = cursor.values().map(|(at, _)| at.clone()).min_by_key(|at| order(at));
    let tail = call.query("tail").and_then(|text| text.parse().ok()).unwrap_or(100);
    Ok(Asked {
        follow,
        tail: resumed.is_none().then_some(tail),
        since: match resumed {
            Some(at) => Some(at),
            None => instant_of("since")?,
        },
        until: instant_of("until")?,
        instances: (!instances.is_empty()).then_some(instances),
        min_severity: call.query("minSeverity").and_then(|text| text.parse().ok()),
        query: query.map(str::to_owned),
        cursor,
    })
}

/// Where a log is read, or why it is not.
enum Opened {
    Tail(String),
    /// It runs nowhere.
    Nowhere,
    Ended(LogEndCode, &'static str),
}

pub async fn follow(call: &Call<'_>, _: IncomingBody, headers: &HeaderMap) -> Result<Outgoing, Failure> {
    let asked = asked(call, headers)?;
    let environment = call.scope.environment()?;
    let host = call.host;
    let turn = Arc::clone(&host.limits.log_followers).try_acquire_owned().map_err(|_| Refusal::busy())?;
    let opened = in_write!(&host.store, tx => {
        let running = wanted_deployment(&tx, environment).await?;
        if environment.suspended || running.is_none() {
            return Ok(Opened::Nowhere);
        }
        call.audited(&tx, "logs.opened", ("environment", &environment.id), json!({ "follow": asked.follow })).await?;
        let target = target_of(&tx, environment).await?;
        let sql = "SELECT 1 AS found FROM agents WHERE target_id = ? AND coalesce(last_seen_at, enrolled_at) > ?";
        if !tx.exists(sql, values![&target.id, tx.now - AGENT_CONNECTED]).await? {
            return Ok(Opened::Ended(LogEndCode::TargetUnreachable, "Where it runs does not answer."));
        }
        let logs = facts_of(&target)?.and_then(|facts| facts.capabilities.get("logs").cloned());
        if logs.is_some_and(|logs| logs.status.as_str() == "unavailable") {
            return Ok(Opened::Ended(LogEndCode::LogsUnavailable, "Output cannot be read where it runs."));
        }
        let id = new_own_id(LOG_TAIL_ID_PREFIX)?;
        tx.run(
            "INSERT INTO log_tails (id, environment_id, target_id, next_sequence, next_piece, kept_bytes, expires_at, \
             created_at) VALUES (?, ?, ?, 0, 0, 0, ?, ?)",
            values![&id, &environment.id, &target.id, tx.now + LOG_TAIL_LIFE, tx.now],
        )
        .await?;
        let wanted = agent::LogTail::Present(agent::PresentLogTail {
            id: id.clone(),
            generation: 1,
            environment_id: environment.id.clone(),
            follow: asked.follow,
            since: asked.since.clone(),
            until: asked.until.clone(),
            tail: asked.tail,
            instances: asked.instances.clone(),
            min_severity: asked.min_severity,
            query: asked.query.clone(),
            expires_at: instant(tx.now + HOUR),
        });
        let item = Item { target: &target.id, kind: ItemKind::LogTail, id: &id };
        put_item(&tx, &item, true, &wanted, 0).await?;
        Ok(Opened::Tail(id))
    })?;
    let (mut reader, outgoing) = match &opened {
        Opened::Nowhere => return Ok(Outgoing::empty(204)),
        _ => open(call),
    };
    let host = Arc::clone(host);
    tokio::spawn(async move {
        let _turn = turn;
        match opened {
            Opened::Tail(id) => {
                let until = host.store.now() + HOUR;
                let read = Box::pin(read(&host, reader, &id, asked.cursor, until)).await;
                if let Err(failure) = read {
                    tracing::warn!(tail = id, error = %failure, "a log could not be followed on");
                }
                let ended: Result<(), Failure> = in_write!(&host.store, tx => end_tail(&tx, &id).await);
                if let Err(failure) = ended {
                    // It ends by itself, a little later.
                    tracing::warn!(tail = id, error = %failure, "a log tail could not be ended");
                }
            }
            Opened::Ended(code, message) => {
                let end = LogEvent::End(LogEnd { code, message: message.to_owned() });
                reader.send(None, &end).await;
                reader.finish().await;
            }
            Opened::Nowhere => {}
        }
    });
    Ok(outgoing)
}

/// Ends a tail: its agent is told, and what it sent is gone.
pub async fn end_tail(tx: &crate::store::Tx<'_>, id: &str) -> Result<(), Failure> {
    let Some(mut row) = tx.get("SELECT target_id FROM log_tails WHERE id = ?", values![id]).await? else {
        return Ok(());
    };
    let target: String = row.take("target_id")?;
    tx.run("DELETE FROM log_tails WHERE id = ?", values![id]).await?;
    let item = Item { target: &target, kind: ItemKind::LogTail, id };
    let absent = agent::LogTail::Absent(agent::AbsentItem { id: id.to_owned(), generation: 1 });
    put_item(tx, &item, false, &absent, 1).await?;
    Ok(())
}

/// What arrived, and whether its agent is still heard from; `None` once the tail is gone.
async fn arrived(host: &Host, id: &str) -> Result<Option<(Vec<PieceRow>, bool)>, Failure> {
    in_read!(&host.store, tx => {
        let sql = "SELECT a.target_id AS found FROM log_tails t LEFT JOIN agents a ON a.target_id = t.target_id \
                   AND coalesce(a.last_seen_at, a.enrolled_at) > ? WHERE t.id = ?";
        let Some(mut row) = tx.get(sql, values![tx.now - AGENT_CONNECTED, id]).await? else { return Ok(None) };
        let connected = row.take::<Option<String>>("found")?.is_some();
        let pieces = select(&tx, "WHERE log_tail_id = ? ORDER BY piece LIMIT 2", values![id]).await?;
        Ok(Some((pieces, connected)))
    })
}

async fn read(host: &Arc<Host>, mut reader: Reader, id: &str, mut cursor: Cursor, until: i64) -> Result<(), Failure> {
    let topic = tail_topic(id);
    let opened = host.store.now();
    let mut heard = false;
    let mut renewed = opened;
    // What was sent before it was opened again.
    let mut skipping = cursor.clone();
    let mut counted: BTreeMap<String, (String, u64)> = BTreeMap::new();
    loop {
        let mut waiter = host.store.wake().listen();
        let Some((pieces, connected)) = arrived(host, id).await? else {
            let message = "The environment was deleted.".to_owned();
            let end = LogEvent::End(LogEnd { code: LogEndCode::EnvironmentDeleted, message });
            reader.send(None, &end).await;
            reader.finish().await;
            return Ok(());
        };
        let nothing = pieces.is_empty();
        for piece in pieces {
            heard = true;
            for event in events_of(&piece)? {
                let line = match event {
                    LogEvent::Line(line) => line,
                    other => {
                        let over = matches!(other, LogEvent::End(_));
                        if !reader.send(None, &other).await {
                            return Ok(());
                        }
                        if over {
                            reader.finish().await;
                            return Ok(());
                        }
                        continue;
                    }
                };
                if skipped(&mut skipping, &mut counted, &line) {
                    continue;
                }
                advance(&mut cursor, &line);
                let event_id = encoded(&cursor);
                if !reader.send(Some(&event_id), &LogEvent::Line(line)).await {
                    return Ok(());
                }
            }
            in_write!(&host.store, tx => {
                tx.run("DELETE FROM log_pieces WHERE log_tail_id = ? AND piece = ?", values![id, piece.piece]).await?;
                let sql = "UPDATE log_tails SET kept_bytes = kept_bytes - ? WHERE id = ?";
                tx.run(sql, values![piece.bytes, id]).await
            })?;
        }
        if !nothing {
            continue;
        }
        let now = host.store.now();
        let end = if !connected {
            Some((LogEndCode::TargetUnreachable, "Where it runs does not answer."))
        } else if !heard && now - opened > LOG_FIRST_WAIT {
            Some((LogEndCode::SourceUnavailable, "The output could not be read."))
        } else {
            None
        };
        if let Some((code, message)) = end {
            reader.send(None, &LogEvent::End(LogEnd { code, message: message.to_owned() })).await;
            reader.finish().await;
            return Ok(());
        }
        if now - renewed > LOG_TAIL_LIFE / 4 {
            renewed = now;
            in_write!(&host.store, tx => {
                tx.run("UPDATE log_tails SET expires_at = ? WHERE id = ?", values![tx.now + LOG_TAIL_LIFE, id]).await
            })?;
        }
        if now >= until || reader.wait(host, &mut waiter, &topic, LOG_EVERY).await == Waited::Over {
            reader.finish().await;
            return Ok(());
        }
    }
}

/// Whether a line was sent before the stream was opened again.
fn skipped(skipping: &mut Cursor, counted: &mut Cursor, line: &LogLine) -> bool {
    let Some((at, lines)) = skipping.get(&line.instance).cloned() else { return false };
    match order(&line.time).cmp(&order(&at)) {
        std::cmp::Ordering::Less => true,
        std::cmp::Ordering::Equal => {
            let seen = counted.entry(line.instance.clone()).or_insert_with(|| (at, 0));
            seen.1 += 1;
            seen.1 <= lines
        }
        std::cmp::Ordering::Greater => {
            skipping.remove(&line.instance);
            false
        }
    }
}

fn advance(cursor: &mut Cursor, line: &LogLine) {
    if cursor.len() >= LOG_CURSOR_INSTANCES && !cursor.contains_key(&line.instance) {
        // The one that has been quiet longest says least of what is still to come.
        let quiet = cursor.iter().min_by_key(|(_, (at, _))| order(at)).map(|(label, _)| label.clone());
        if let Some(quiet) = quiet {
            cursor.remove(&quiet);
        }
    }
    match cursor.get_mut(&line.instance) {
        Some((at, lines)) if *at == line.time => *lines += 1,
        _ => {
            cursor.insert(line.instance.clone(), (line.time.clone(), 1));
        }
    }
}

/// What arrived in a piece, lines of several instances by when they were recorded.
fn events_of(row: &PieceRow) -> Result<Vec<LogEvent>, Failure> {
    let entries = match serde_json::from_str(&row.entries_json)? {
        Piece::Dropped { dropped } => {
            return Ok(vec![LogEvent::Gap(LogGap {
                at: instant(crate::instants::now()),
                instance: None,
                reason: LogGapReason::ClientTooSlow,
                dropped: Some(dropped),
            })]);
        }
        Piece::Entries(entries) => entries,
    };
    let mut events: Vec<LogEvent> = entries.into_iter().map(event).collect();
    // Only lines next to each other change places: what stands between them says something of where it is.
    let is_line = |event: &LogEvent| matches!(event, LogEvent::Line(_));
    for run in events.chunk_by_mut(|left, right| is_line(left) == is_line(right)) {
        if run.first().is_some_and(is_line) {
            run.sort_by_cached_key(|event| match event {
                LogEvent::Line(line) => order(&line.time),
                _ => None,
            });
        }
    }
    Ok(events)
}

fn number(number: u64) -> i64 {
    i64::try_from(number).unwrap_or(i64::MAX)
}

fn event(entry: agent::LogEntry) -> LogEvent {
    match entry {
        agent::LogEntry::Line(line) => {
            let mut event = LogLine {
                time: line.time,
                instance: line.instance,
                deployment_id: line.deployment_id,
                run: number(line.run),
                stream: line.stream.map(|stream| LogLineStream::from(stream.as_str())),
                truncated: line.truncated,
                kind: LogLineKind::Text,
                text: None,
                severity: None,
                level: None,
                message: None,
                record: None,
            };
            match line.content {
                agent::LogContent::Text(text) => event.text = Some(text.text),
                agent::LogContent::Record(record) => {
                    event.kind = LogLineKind::Record;
                    event.severity = Some(record.severity.into());
                    event.level = Some(record.level);
                    event.message = Some(record.message);
                    event.record = Some(record.record);
                }
            }
            LogEvent::Line(event)
        }
        agent::LogEntry::Instance(instance) => LogEvent::Instance(LogInstance {
            instance: instance.instance,
            deployment_id: instance.deployment_id,
            state: LogInstanceState::from(instance.state.as_str()),
            run: number(instance.run),
            at: instance.at,
        }),
        agent::LogEntry::Gap(gap) => LogEvent::Gap(LogGap {
            at: gap.at,
            instance: gap.instance,
            reason: LogGapReason::from(gap.reason.as_str()),
            dropped: gap.dropped.map(number),
        }),
        agent::LogEntry::Live(live) => LogEvent::Live(LogLive { at: live.at }),
        agent::LogEntry::End(end) => {
            LogEvent::End(LogEnd { code: LogEndCode::from(end.code.as_str()), message: end.message })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(instance: &str, time: &str) -> LogLine {
        LogLine {
            time: time.to_owned(),
            instance: instance.to_owned(),
            deployment_id: None,
            run: 0,
            stream: None,
            truncated: false,
            kind: LogLineKind::Text,
            text: Some(String::new()),
            severity: None,
            level: None,
            message: None,
            record: None,
        }
    }

    #[test]
    fn a_stream_opened_again_goes_on_after_the_last_line_of_each_instance() {
        let lines = [
            line("a", "2026-12-01T00:00:00.1Z"),
            line("b", "2026-12-01T00:00:00.100000001Z"),
            line("a", "2026-12-01T00:00:00.100Z"),
            line("a", "2026-12-01T00:00:01Z"),
            line("b", "2026-12-01T00:00:00.5Z"),
            line("c", "2026-12-01T00:00:00Z"),
        ];
        let mut cursor = Cursor::new();
        for line in &lines[..2] {
            advance(&mut cursor, line);
        }
        let cursor = decoded(&encoded(&cursor)).unwrap();
        let (mut skipping, mut counted) = (cursor.clone(), Cursor::new());
        let sent: Vec<bool> = lines.iter().map(|line| !skipped(&mut skipping, &mut counted, line)).collect();
        assert_eq!(sent, [false, false, true, true, true, true]);
        assert_eq!(
            cursor.values().map(|(at, _)| at.clone()).min_by_key(|at| order(at)).unwrap(),
            "2026-12-01T00:00:00.1Z"
        );
    }

    #[test]
    fn a_cursor_of_something_else_is_none() {
        for text in ["", "12", "e30", "bm90IGpzb24", &encode_base64url(b"{\"a\":[\"yesterday\",1]}")] {
            assert_eq!(decoded(text), None, "{text}");
        }
    }
}
