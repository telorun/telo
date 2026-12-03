//! What instances write, as somebody asked to see it. Nothing is read unless somebody did. No Node twin.

use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;
use std::time::Duration;

use telo_deploy_agent_protocol::{LogEndCode, LogGapReason, LogInstanceState};
use tokio::sync::mpsc::{self, Sender};
use tokio::task::{spawn_local, JoinHandle};
use tokio::time::sleep;

use super::instances::{OutputRange, RawOutput, SeenState};
use super::run::{InstanceRun, Run};
use super::Machine;
use crate::bounds::OUTPUT_LINES;
use crate::driver::{Output, OutputRequest};
use crate::instants::instant;
use crate::ledger::{read_document, Kind};

/// How often whoever follows looks for instances that came or went.
const LOOK: Duration = Duration::from_secs(1);

pub fn open(machine: Rc<Machine>, request: OutputRequest) -> mpsc::Receiver<Output> {
    let (sender, receiver) = mpsc::channel(OUTPUT_LINES);
    spawn_local(async move {
        let reading = read(&machine, &request, &sender);
        let closed = sender.closed();
        tokio::select! {
            () = reading => {}
            () = closed => {}
        }
    });
    receiver
}

/// The readers of one request, ended with it.
#[derive(Default)]
struct Readers(BTreeMap<String, JoinHandle<()>>);

impl Drop for Readers {
    fn drop(&mut self) {
        for reader in self.0.values() {
            reader.abort();
        }
    }
}

async fn instances_of(machine: &Machine, request: &OutputRequest) -> Option<Vec<InstanceRun>> {
    let holdings = machine.holdings().ok()?;
    holdings.environments.get(&request.environment_id).filter(|head| head.present)?;
    let run = read_document::<Run>(holdings.ledger(), Kind::Run, &request.environment_id).await.ok()?;
    let wanted = |instance: &InstanceRun| request.instances.as_ref().is_none_or(|labels| labels.contains(&instance.id));
    Some(run.unwrap_or_default().instances.into_iter().filter(wanted).collect())
}

async fn read(machine: &Machine, request: &OutputRequest, sender: &Sender<Output>) {
    let Some(first) = instances_of(machine, request).await else {
        let gone = "The environment is not on this target.".to_owned();
        drop(sender.send(Output::End(LogEndCode::EnvironmentDeleted, gone)).await);
        return;
    };
    // The backlog of each, one after the other; what is written meanwhile is read after it.
    let begun = instant(crate::instants::now());
    let mut known: BTreeMap<String, u64> = BTreeMap::new();
    for instance in &first {
        known.insert(instance.id.clone(), instance.run);
        let range = OutputRange {
            follow: false,
            since: request.since.clone(),
            until: request.until.clone().or_else(|| request.follow.then(|| begun.clone())),
            tail: request.tail,
        };
        if !copy(machine, instance, &range, sender).await {
            return;
        }
    }
    if !request.follow {
        drop(sender.send(Output::End(LogEndCode::Complete, String::new())).await);
        return;
    }
    if sender.send(Output::Live).await.is_err() {
        return;
    }
    let mut readers = Readers::default();
    let Some(me) = machine.me.upgrade() else { return };
    for instance in first {
        follow(&me, instance, Some(begun.clone()), sender, &mut readers);
    }
    loop {
        sleep(LOOK).await;
        let Some(now) = instances_of(machine, request).await else {
            let gone = "The environment is gone from this target.".to_owned();
            drop(sender.send(Output::End(LogEndCode::EnvironmentDeleted, gone)).await);
            return;
        };
        let there: BTreeSet<_> = now.iter().map(|instance| instance.id.clone()).collect();
        let running: BTreeSet<_> = match machine.instances.seen(Some(&request.environment_id)).await {
            Ok(seen) => seen.into_iter().filter(|seen| seen.state == SeenState::Running).map(|seen| seen.id).collect(),
            Err(_) => continue,
        };
        for instance in now {
            let state = match known.get(&instance.id) {
                None if running.contains(&instance.id) => LogInstanceState::Running,
                Some(run) if *run != instance.run && running.contains(&instance.id) => LogInstanceState::Restarted,
                Some(_) | None => {
                    // Its reader ended with it, or broke: what it writes from now on is read by another.
                    let over = readers.0.get(&instance.id).is_none_or(JoinHandle::is_finished);
                    if known.contains_key(&instance.id) && over && running.contains(&instance.id) {
                        follow(&me, instance, Some(instant(crate::instants::now())), sender, &mut readers);
                    }
                    continue;
                }
            };
            known.insert(instance.id.clone(), instance.run);
            if sender.send(told(&instance, state)).await.is_err() {
                return;
            }
            let since = instance.started_at.map(instant);
            let over = readers.0.get(&instance.id).is_none_or(JoinHandle::is_finished);
            if over {
                follow(&me, instance, since, sender, &mut readers);
            }
        }
        let gone: Vec<_> = known.keys().filter(|id| !there.contains(*id)).cloned().collect();
        for id in gone {
            let run = known.remove(&id).unwrap_or(0);
            readers.0.remove(&id);
            let stopped =
                Output::Instance { instance: id, deployment_id: String::new(), state: LogInstanceState::Stopped, run };
            if sender.send(stopped).await.is_err() {
                return;
            }
        }
    }
}

fn told(instance: &InstanceRun, state: LogInstanceState) -> Output {
    Output::Instance {
        instance: instance.id.clone(),
        deployment_id: instance.deployment_id.clone(),
        state,
        run: instance.run,
    }
}

fn follow(
    machine: &Rc<Machine>,
    instance: InstanceRun,
    since: Option<String>,
    sender: &Sender<Output>,
    readers: &mut Readers,
) {
    let (machine, sender, id) = (Rc::clone(machine), sender.clone(), instance.id.clone());
    let reader = spawn_local(async move {
        let range = OutputRange { follow: true, since, until: None, tail: None };
        copy(&machine, &instance, &range, &sender).await;
    });
    if let Some(before) = readers.0.insert(id, reader) {
        before.abort();
    }
}

/// Copies an instance's output; `false` once nobody reads it.
async fn copy(machine: &Machine, instance: &InstanceRun, range: &OutputRange, sender: &Sender<Output>) -> bool {
    let gap = |reason| Output::Gap { instance: Some(instance.id.clone()), reason, dropped: None };
    let mut lines = match machine.instances.output(&instance.id, range).await {
        Ok(lines) => lines,
        Err(error) => {
            tracing::info!(instance = instance.id, why = error.why(), "an instance's output cannot be read");
            return sender.send(gap(LogGapReason::HistoryUnavailable)).await.is_ok();
        }
    };
    while let Some(line) = lines.recv().await {
        let sent = match line {
            RawOutput::Line { time, stream, bytes, cut } => Output::Line {
                time,
                instance: instance.id.clone(),
                deployment_id: instance.deployment_id.clone(),
                run: instance.run,
                stream,
                bytes,
                cut,
            },
            RawOutput::Broken(why) => {
                tracing::info!(instance = instance.id, why, "an instance's output broke off");
                gap(LogGapReason::SourceRestarted)
            }
        };
        if sender.send(sent).await.is_err() {
            return false;
        }
    }
    true
}
