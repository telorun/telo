//! What an environment's pods write, as somebody asked to see it, read from the cluster's pod log API: nothing
//! is read unless somebody asked, and only while the pod is there. The API gives stdout and stderr together, so
//! every line is told as stdout, at the time the cluster read it. No Node twin.

use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;

use serde_json::Value;
use telo_agent_protocol::{LogEndCode, LogGapReason, LogInstanceState, LogStream};
use tokio::sync::mpsc::{self, Sender};
use tokio::task::{spawn_local, JoinHandle};
use tokio::time::sleep;

use super::api::{LogAsked, Resource};
use super::driver::Kubernetes;
use super::objects::{APP, WORKLOAD, WORKLOAD_LABEL};
use super::pods::{container, deployment_of, name_of};
use super::MACHINE_LABEL;
use crate::bounds::{OUTPUT_LINES, OUTPUT_LINE_BYTES, POD_OUTPUT_LOOK};
use crate::driver::{Output, OutputRequest};
use crate::instants::{instant, now, parse};

pub fn open(driver: Rc<Kubernetes>, request: OutputRequest) -> mpsc::Receiver<Output> {
    let (sender, receiver) = mpsc::channel(OUTPUT_LINES);
    spawn_local(async move {
        let reading = read(&driver, &request, &sender);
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

/// One pod as output tells of it.
#[derive(Debug, Clone)]
struct Pod {
    namespace: String,
    name: String,
    deployment_id: String,
    run: u64,
    started_at: Option<String>,
    running: bool,
}

fn pod_of(namespace: &str, pod: &Value) -> Pod {
    let app = container(pod, APP, false);
    let running = app.map(|app| &app["state"]["running"]).filter(|running| running.is_object());
    Pod {
        namespace: namespace.to_owned(),
        name: name_of(pod).to_owned(),
        deployment_id: deployment_of(pod).unwrap_or_default().to_owned(),
        run: app.and_then(|app| app["restartCount"].as_u64()).unwrap_or(0),
        started_at: running.and_then(|running| running["startedAt"].as_str()).map(str::to_owned),
        running: running.is_some(),
    }
}

/// The pods of the environment asked about, `None` where it is not on this target.
async fn pods_of(driver: &Kubernetes, request: &OutputRequest) -> Option<Vec<Pod>> {
    let namespace = driver.namespace_of(&request.environment_id)?;
    let selector = format!("{MACHINE_LABEL}={},{WORKLOAD_LABEL}={WORKLOAD}", driver.machine);
    let listed = match driver.cluster.list(&Resource::pods(), Some(&namespace), &selector).await {
        Ok(listed) => listed.items,
        // What its task watches, where the API server is not answering a list now.
        Err(_) => driver.pods_of(&request.environment_id),
    };
    let wanted = |pod: &Pod| request.instances.as_ref().is_none_or(|labels| labels.contains(&pod.name));
    let mut pods: Vec<Pod> = listed.iter().map(|pod| pod_of(&namespace, pod)).filter(wanted).collect();
    pods.sort_by(|a, b| a.name.cmp(&b.name));
    Some(pods)
}

async fn read(driver: &Rc<Kubernetes>, request: &OutputRequest, sender: &Sender<Output>) {
    let Some(first) = pods_of(driver, request).await else {
        let gone = "The environment is not on this target.".to_owned();
        drop(sender.send(Output::End(LogEndCode::EnvironmentDeleted, gone)).await);
        return;
    };
    // The backlog of each, one after the other; what is written meanwhile is read after it.
    let begun = instant(now());
    let until = request.until.clone().or_else(|| request.follow.then(|| begun.clone()));
    let mut known: BTreeMap<String, u64> = BTreeMap::new();
    for pod in &first {
        known.insert(pod.name.clone(), pod.run);
        let asked = Asked { follow: false, since: request.since.clone(), until: until.clone(), tail: request.tail };
        if !copy(driver, pod, &asked, sender).await {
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
    for pod in first.iter().filter(|pod| pod.running) {
        follow(driver, pod.clone(), Some(begun.clone()), sender, &mut readers);
    }
    loop {
        sleep(POD_OUTPUT_LOOK).await;
        let Some(now_there) = pods_of(driver, request).await else {
            let gone = "The environment is gone from this target.".to_owned();
            drop(sender.send(Output::End(LogEndCode::EnvironmentDeleted, gone)).await);
            return;
        };
        let there: BTreeSet<String> = now_there.iter().map(|pod| pod.name.clone()).collect();
        for pod in now_there {
            let state = match known.get(&pod.name) {
                None if pod.running => LogInstanceState::Running,
                Some(run) if *run != pod.run && pod.running => LogInstanceState::Restarted,
                Some(_) | None => {
                    // Its reader ended with the stream, or broke: what it writes from now on is read by another.
                    let over = readers.0.get(&pod.name).is_none_or(JoinHandle::is_finished);
                    if known.contains_key(&pod.name) && over && pod.running {
                        follow(driver, pod, Some(instant(now())), sender, &mut readers);
                    }
                    continue;
                }
            };
            known.insert(pod.name.clone(), pod.run);
            let told = Output::Instance {
                instance: pod.name.clone(),
                deployment_id: pod.deployment_id.clone(),
                state,
                run: pod.run,
            };
            if sender.send(told).await.is_err() {
                return;
            }
            let since = pod.started_at.clone();
            follow(driver, pod, since, sender, &mut readers);
        }
        let gone: Vec<String> = known.keys().filter(|name| !there.contains(*name)).cloned().collect();
        for name in gone {
            let run = known.remove(&name).unwrap_or(0);
            readers.0.remove(&name);
            let stopped =
                Output::Instance { instance: name, deployment_id: String::new(), state: LogInstanceState::Stopped, run };
            if sender.send(stopped).await.is_err() {
                return;
            }
        }
    }
}

/// What of a container's log is copied.
struct Asked {
    follow: bool,
    since: Option<String>,
    until: Option<String>,
    tail: Option<u64>,
}

fn follow(driver: &Rc<Kubernetes>, pod: Pod, since: Option<String>, sender: &Sender<Output>, readers: &mut Readers) {
    let (driver, sender, name) = (Rc::clone(driver), sender.clone(), pod.name.clone());
    let reader = spawn_local(async move {
        let asked = Asked { follow: true, since, until: None, tail: None };
        copy(&driver, &pod, &asked, &sender).await;
    });
    if let Some(before) = readers.0.insert(name, reader) {
        before.abort();
    }
}

/// A line of the log API, split into its time and what was written.
fn split_line(line: &[u8]) -> Option<(i64, &[u8])> {
    let space = line.iter().position(|byte| *byte == b' ')?;
    let time = parse(std::str::from_utf8(&line[..space]).ok()?)?;
    Some((time, &line[space + 1..]))
}

/// Copies a pod's output; `false` once nobody reads it.
async fn copy(driver: &Kubernetes, pod: &Pod, asked: &Asked, sender: &Sender<Output>) -> bool {
    let gap = |reason| Output::Gap { instance: Some(pod.name.clone()), reason, dropped: None };
    let until = asked.until.as_deref().and_then(parse);
    let log = LogAsked { container: APP, follow: asked.follow, since: asked.since.as_deref(), tail: asked.tail };
    let mut body = match driver.cluster.pod_log(&pod.namespace, &pod.name, &log).await {
        Ok(body) => body,
        Err(error) => {
            tracing::info!(pod = pod.name, why = error.why(), "a pod's output cannot be read");
            return sender.send(gap(LogGapReason::HistoryUnavailable)).await.is_ok();
        }
    };
    // What of a line is held until its end comes, and whether it went on past what is read of one.
    let (mut held, mut cut) = (Vec::new(), false);
    loop {
        let chunk = match body.chunk().await {
            Ok(Some(chunk)) => chunk,
            Ok(None) => return true,
            Err(error) => {
                tracing::info!(pod = pod.name, why = error.message, "a pod's output broke off");
                return sender.send(gap(LogGapReason::SourceRestarted)).await.is_ok();
            }
        };
        for piece in chunk.split_inclusive(|byte| *byte == b'\n') {
            let ends = piece.last() == Some(&b'\n');
            let piece = if ends { &piece[..piece.len() - 1] } else { piece };
            let room = (OUTPUT_LINE_BYTES + 64).saturating_sub(held.len());
            cut |= piece.len() > room;
            held.extend_from_slice(&piece[..piece.len().min(room)]);
            if !ends {
                continue;
            }
            let line = std::mem::take(&mut held);
            let was_cut = std::mem::take(&mut cut);
            let Some((at, bytes)) = split_line(&line) else { continue };
            if until.is_some_and(|until| at > until) {
                continue;
            }
            let mut bytes = bytes.to_vec();
            let cut = was_cut || bytes.len() > OUTPUT_LINE_BYTES;
            bytes.truncate(OUTPUT_LINE_BYTES);
            let line = Output::Line {
                time: instant(at),
                instance: pod.name.clone(),
                deployment_id: pod.deployment_id.clone(),
                run: pod.run,
                stream: LogStream::Stdout,
                bytes,
                cut,
            };
            if sender.send(line).await.is_err() {
                return false;
            }
        }
    }
}
