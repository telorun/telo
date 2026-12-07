//! A session's event stream: status, app, run, open-URL, route and endpoint events, replayed from a cursor and
//! followed until the session is `stopped` or `failed`. Debug frames are read at `sessionUrl`, never here. While
//! it is read the session does not idle. No Node twin.

use std::sync::Arc;

use serde_json::Value;

use super::sessions::owned;
use crate::bounds::{EVENTS_AT_ONCE, SESSION_TOUCH_EVERY};
use crate::error::Failure;
use crate::host::Host;
use crate::identity::caller::Caller;
use crate::model::sessions::{
    agent_token, events_after, session_topic, touch, with_agent, SessionRow, FAILED, STOPPED,
};
use crate::protocol::event_stream::{open_for, Reader, Waited};
use crate::protocol::message::{header, Incoming, Outgoing};
use crate::protocol::refusal::Refusal;
use crate::store::records::select_one;
use crate::{in_read, in_write, values};

pub async fn follow(
    host: &Arc<Host>,
    incoming: Incoming,
    caller: Caller,
    id: &str,
) -> Result<Outgoing, Failure> {
    let from_query = incoming
        .query()
        .into_iter()
        .find(|(name, _)| name == "lastEventId")
        .map(|(_, value)| value);
    let seq = header(&incoming.head.headers, "last-event-id")
        .map(str::to_owned)
        .or(from_query)
        .and_then(|text| text.parse::<i64>().ok())
        .unwrap_or(0);
    in_write!(&host.store, tx => {
        let row = owned(&tx, &caller, id).await?;
        touch(&tx, &row.id).await
    })?;
    let turn = Arc::clone(&host.limits.followers)
        .try_acquire_owned()
        .map_err(|_| Refusal::busy())?;
    let (reader, outgoing) = open_for(&caller);
    let host = Arc::clone(host);
    let id = id.to_owned();
    tokio::spawn(async move {
        let _turn = turn;
        if let Err(failure) = Box::pin(sent(&host, reader, &id, seq)).await {
            tracing::warn!(session = id, error = %failure, "a session could not be followed on");
        }
    });
    Ok(outgoing)
}

/// Events after `seq`, each as its owner reads it, and the session as it is now; `None` once it is gone.
async fn after(
    host: &Host,
    id: &str,
    seq: i64,
) -> Result<Option<(Vec<(i64, Value)>, SessionRow)>, Failure> {
    in_read!(&host.store, tx => {
        let row: Option<SessionRow> = select_one(&tx, "WHERE id = ?", values![id]).await?;
        let Some(row) = row else { return Ok(None) };
        let token = agent_token(&tx, host, &row).await?;
        let agent = host.sessions.agent.as_ref().filter(|_| row.agent_name.is_some()).zip(token.as_deref());
        let listener = crate::model::addresses::listener_of_target(&tx, &row.target_id).await?;
        let mut events = Vec::new();
        for (seq, text) in events_after(&tx, id, seq, EVENTS_AT_ONCE).await? {
            events.push((seq, with_agent(serde_json::from_str(&text)?, &row, agent, &listener)));
        }
        Ok(Some((events, row)))
    })
}

async fn sent(host: &Arc<Host>, mut reader: Reader, id: &str, mut seq: i64) -> Result<(), Failure> {
    let topic = session_topic(id);
    let mut touched = host.store.now();
    loop {
        let mut waiter = host.store.wake().listen();
        let Some((events, row)) = after(host, id, seq).await? else {
            reader.finish().await;
            return Ok(());
        };
        let more = events.len() as i64 == EVENTS_AT_ONCE;
        for (at, event) in events {
            seq = at;
            if !reader.send(Some(&seq.to_string()), &event).await {
                return Ok(());
            }
        }
        // Over once the session is, every event before its end sent: an earlier failure a resume followed is not.
        if matches!(row.status.as_str(), STOPPED | FAILED) && !more {
            reader.finish().await;
            return Ok(());
        }
        if host.store.now() - touched >= SESSION_TOUCH_EVERY {
            touched = host.store.now();
            in_write!(&host.store, tx => touch(&tx, id).await)?;
        }
        if !more
            && reader
                .wait(
                    host,
                    &mut waiter,
                    &topic,
                    telorun_deploy_protocol::KEEPALIVE,
                )
                .await
                == Waited::Over
        {
            reader.finish().await;
            return Ok(());
        }
    }
}
