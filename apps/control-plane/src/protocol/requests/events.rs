//! A deployment, followed. No Node twin.

use std::sync::Arc;

use telorun_http_transport::http::HeaderMap;
use telorun_http_transport::IncomingBody;

use crate::bounds::EVENTS_AT_ONCE;
use crate::error::Failure;
use crate::host::Host;
use crate::in_read;
use crate::model::deployments::{deployment_topic, event_view, events_after, EventRow};
use crate::model::rows::DeploymentRow;
use crate::protocol::event_stream::{open, Reader, Waited};
use crate::protocol::handlers::Call;
use crate::protocol::message::{header, Outgoing};
use crate::protocol::refusal::Refusal;
use crate::store::records::by_id;

/// Events after one, and whether none is to follow them.
async fn after(host: &Host, id: &str, seq: i64) -> Result<(Vec<EventRow>, bool), Failure> {
    in_read!(&host.store, tx => {
        let row: Option<DeploymentRow> = by_id(&tx, id).await?;
        let Some(row) = row else { return Ok((Vec::new(), true)) };
        let events = events_after(&tx, id, seq, EVENTS_AT_ONCE).await?;
        let whole = (events.len() as i64) < EVENTS_AT_ONCE;
        Ok((events, whole && row.finished_at.is_some()))
    })
}

pub async fn follow(call: &Call<'_>, _: IncomingBody, headers: &HeaderMap) -> Result<Outgoing, Failure> {
    let id = call.scope.deployment()?.id.clone();
    let seq = header(headers, "last-event-id").and_then(|text| text.parse().ok()).unwrap_or(0);
    let (events, over) = after(call.host, &id, seq).await?;
    if events.is_empty() && over {
        return Ok(Outgoing::empty(204));
    }
    let turn = Arc::clone(&call.host.limits.followers).try_acquire_owned().map_err(|_| Refusal::busy())?;
    let (reader, outgoing) = open(call);
    let host = Arc::clone(call.host);
    tokio::spawn(async move {
        let _turn = turn;
        if let Err(failure) = Box::pin(sent(&host, reader, &id, seq)).await {
            tracing::warn!(deployment = id, error = %failure, "a deployment could not be followed on");
        }
    });
    Ok(outgoing)
}

async fn sent(host: &Arc<Host>, mut reader: Reader, id: &str, mut seq: i64) -> Result<(), Failure> {
    let topic = deployment_topic(id);
    loop {
        let mut waiter = host.store.wake().listen();
        let (events, over) = after(host, id, seq).await?;
        let more = events.len() as i64 == EVENTS_AT_ONCE;
        for event in events {
            seq = event.seq;
            let id = seq.to_string();
            if !reader.send(Some(&id), &event_view(event)).await {
                return Ok(());
            }
        }
        if over {
            reader.finish().await;
            return Ok(());
        }
        if !more && reader.wait(host, &mut waiter, &topic, telorun_deploy_protocol::KEEPALIVE).await == Waited::Over {
            reader.finish().await;
            return Ok(());
        }
    }
}
