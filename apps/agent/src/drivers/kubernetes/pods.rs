//! The pods of one namespace (an environment's, a session's), as a watch of that namespace shows them, and what
//! each is as an instance: read with no write, and asked of the namespace alone, never of every namespace. Its
//! watch is one of the driver's watch connections; a refusal there puts the agent's binding in the namespace again. No Node twin.

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::rc::Rc;

use serde_json::{json, Value};
use telo_agent_protocol::{ExitReason, Instance, InstanceExit, InstanceState};
use tokio::sync::Notify;
use tokio::task::JoinHandle;

use super::api::{ApiError, Cluster, EventKind, Resource};
use super::bindings::Bindings;
use super::watches::{WatchConnections, WatchSlot};
use super::objects::{APP, DEPLOYMENT_ANNOTATION, WORKLOAD, WORKLOAD_LABEL};
use super::MACHINE_LABEL;
use crate::control_plane::Backoff;

/// What is kept of a pod: who it is and how it stands.
fn kept(pod: &Value) -> Value {
    let metadata = &pod["metadata"];
    json!({
        "metadata": {
            "name": metadata["name"],
            "annotations": metadata["annotations"],
            "creationTimestamp": metadata["creationTimestamp"],
            "deletionTimestamp": metadata["deletionTimestamp"],
        },
        "status": pod["status"],
    })
}

/// The pods of a namespace, for as long as it is watched.
pub struct Pods {
    namespace: String,
    /// Each kept whole (but its managed fields), not only who it is and how it stands.
    whole: bool,
    pods: RefCell<BTreeMap<String, Value>>,
    synced: Cell<bool>,
    watch: RefCell<Option<JoinHandle<()>>>,
}

impl Drop for Pods {
    fn drop(&mut self) {
        if let Some(watch) = self.watch.borrow_mut().take() {
            watch.abort();
        }
    }
}

impl Pods {
    /// Watches the instances of `namespace`, waking `woken` at every change.
    pub fn watch(
        cluster: Rc<Cluster>,
        watches: &WatchConnections,
        bindings: Rc<Bindings>,
        namespace: &str,
        machine: &str,
        woken: Rc<Notify>,
    ) -> Rc<Self> {
        let selector = format!("{MACHINE_LABEL}={machine},{WORKLOAD_LABEL}={WORKLOAD}");
        Self::watch_selected(cluster, watches, bindings, namespace, selector, false, woken)
    }

    /// Watches the pods of `namespace` that `selector` selects, each kept whole where `whole`.
    pub fn watch_selected(
        cluster: Rc<Cluster>,
        watches: &WatchConnections,
        bindings: Rc<Bindings>,
        namespace: &str,
        selector: String,
        whole: bool,
        woken: Rc<Notify>,
    ) -> Rc<Self> {
        let pods = Rc::new(Self {
            namespace: namespace.to_owned(),
            whole,
            pods: RefCell::default(),
            synced: Cell::new(false),
            watch: RefCell::default(),
        });
        let watching = Watching { cluster, slot: watches.take(), bindings, selector, woken };
        let watching = tokio::task::spawn_local(keep_watching(Rc::downgrade(&pods), watching));
        *pods.watch.borrow_mut() = Some(watching);
        pods
    }

    pub fn namespace(&self) -> &str {
        &self.namespace
    }

    /// Whether a list of them was read yet.
    pub fn synced(&self) -> bool {
        self.synced.get()
    }

    pub fn all(&self) -> Vec<Value> {
        self.pods.borrow().values().cloned().collect()
    }

    pub fn get(&self, name: &str) -> Option<Value> {
        self.pods.borrow().get(name).cloned()
    }

    fn kept(&self, pod: &Value) -> Value {
        match self.whole {
            true => {
                let mut pod = pod.clone();
                pod["metadata"].as_object_mut().map(|metadata| metadata.remove("managedFields"));
                pod
            }
            false => kept(pod),
        }
    }
}

/// What a namespace's pods are watched with.
struct Watching {
    cluster: Rc<Cluster>,
    slot: WatchSlot,
    bindings: Rc<Bindings>,
    selector: String,
    woken: Rc<Notify>,
}

impl Watching {
    async fn refused(&self, namespace: &str, error: &ApiError) {
        if error.is_forbidden() {
            self.bindings.repair(namespace).await;
        }
    }
}

async fn keep_watching(this: std::rc::Weak<Pods>, watching: Watching) {
    let Watching { cluster, slot, selector, woken, .. } = &watching;
    {
        let pods = Resource::pods();
        let mut backoff = Backoff::default();
        loop {
            let Some(namespace) = this.upgrade().map(|of| of.namespace.clone()) else { return };
            let listed = match cluster.list(&pods, Some(&namespace), selector).await {
                Ok(listed) => listed,
                Err(error) => {
                    tracing::info!(namespace, why = error.why(), "a namespace's pods cannot be listed now");
                    watching.refused(&namespace, &error).await;
                    tokio::time::sleep(backoff.next(None)).await;
                    continue;
                }
            };
            let Some(of) = this.upgrade() else { return };
            let held: BTreeMap<String, Value> = listed
                .items
                .iter()
                .map(|pod| (pod["metadata"]["name"].as_str().unwrap_or_default().to_owned(), of.kept(pod)))
                .collect();
            *of.pods.borrow_mut() = held;
            of.synced.set(true);
            drop(of);
            woken.notify_one();
            let mut version = listed.resource_version;
            loop {
                let mut watch = match slot.cluster().watch_in(&pods, Some(&namespace), selector, &version).await {
                    Ok(watch) => watch,
                    Err(error) if error.is_gone() => break,
                    Err(error) => {
                        tracing::info!(namespace, why = error.why(), "a namespace's pods cannot be watched now");
                        watching.refused(&namespace, &error).await;
                        tokio::time::sleep(backoff.next(None)).await;
                        break;
                    }
                };
                backoff.reset();
                let mut again = false;
                while let Some(event) = watch.next().await {
                    let event = match event {
                        Ok(event) => event,
                        Err(error) => {
                            again = error.is_gone();
                            break;
                        }
                    };
                    if let Some(at) = event.object["metadata"]["resourceVersion"].as_str() {
                        version = at.to_owned();
                    }
                    let Some(of) = this.upgrade() else { return };
                    let name = event.object["metadata"]["name"].as_str().unwrap_or_default().to_owned();
                    match event.kind {
                        EventKind::Bookmark => continue,
                        EventKind::Added | EventKind::Modified => {
                            let kept = of.kept(&event.object);
                            drop(of.pods.borrow_mut().insert(name, kept))
                        }
                        EventKind::Deleted => drop(of.pods.borrow_mut().remove(&name)),
                    }
                    woken.notify_one();
                }
                if again {
                    break;
                }
            }
        }
    }
}

/// The deployment a pod runs.
pub fn deployment_of(pod: &Value) -> Option<&str> {
    pod["metadata"]["annotations"][DEPLOYMENT_ANNOTATION].as_str()
}

pub fn name_of(pod: &Value) -> &str {
    pod["metadata"]["name"].as_str().unwrap_or_default()
}

/// The status of a container of a pod, of its init containers where `init`.
pub fn container<'a>(pod: &'a Value, name: &str, init: bool) -> Option<&'a Value> {
    let list = if init { "initContainerStatuses" } else { "containerStatuses" };
    pod["status"][list].as_array()?.iter().find(|status| status["name"] == name)
}

fn condition<'a>(pod: &'a Value, kind: &str) -> Option<&'a Value> {
    pod["status"]["conditions"].as_array()?.iter().find(|condition| condition["type"] == kind)
}

/// Whether the pod is ready, and since when.
pub fn ready(pod: &Value) -> Option<String> {
    let ready = condition(pod, "Ready").filter(|condition| condition["status"] == "True")?;
    Some(ready["lastTransitionTime"].as_str().unwrap_or_default().to_owned())
}

/// Why the cluster has nowhere to run it, where it has not.
pub fn unschedulable(pod: &Value) -> Option<String> {
    let scheduled = condition(pod, "PodScheduled")?;
    (scheduled["status"] == "False" && scheduled["reason"] == "Unschedulable")
        .then(|| scheduled["message"].as_str().unwrap_or("no node fits it").to_owned())
}

/// How a container last ended, as the protocol says it.
pub fn exit_of(terminated: &Value) -> InstanceExit {
    let code = terminated["exitCode"].as_i64();
    let reason = match (terminated["reason"].as_str(), code) {
        (Some("OOMKilled"), _) => ExitReason::OutOfMemory,
        (_, Some(0)) => ExitReason::Finished,
        (Some("Error"), _) | (_, Some(_)) => ExitReason::Failed,
        _ => ExitReason::Unknown,
    };
    InstanceExit {
        at: terminated["finishedAt"].as_str().unwrap_or("1970-01-01T00:00:00Z").to_owned(),
        code,
        signal: terminated["signal"].as_i64().map(|signal| signal.to_string()),
        reason,
    }
}

/// A pod as an instance of its environment.
pub fn instance_of(pod: &Value) -> Instance {
    let app = container(pod, APP, false);
    let restarts = app.and_then(|app| app["restartCount"].as_u64()).unwrap_or(0);
    let running = app.map(|app| &app["state"]["running"]).filter(|running| running.is_object());
    let terminated = app.map(|app| &app["state"]["terminated"]).filter(|ended| ended.is_object());
    let waiting = app.and_then(|app| app["state"]["waiting"]["reason"].as_str());
    let ready_at = ready(pod);
    let phase = pod["status"]["phase"].as_str().unwrap_or_default();
    let state = if pod["metadata"]["deletionTimestamp"].is_string() {
        if running.is_some() { InstanceState::Draining } else { InstanceState::Stopping }
    } else if matches!(phase, "Succeeded" | "Failed") || terminated.is_some() || waiting == Some("CrashLoopBackOff") {
        InstanceState::Exited
    } else if running.is_none() {
        if app.is_some() { InstanceState::Starting } else { InstanceState::Creating }
    } else if ready_at.is_some() {
        InstanceState::Ready
    } else if app.is_some_and(|app| app["started"] == true) && restarts == 0 {
        InstanceState::Starting
    } else {
        InstanceState::Unready
    };
    let last = app.map(|app| &app["lastState"]["terminated"]).filter(|ended| ended.is_object());
    Instance {
        label: name_of(pod).to_owned(),
        deployment_id: deployment_of(pod).unwrap_or_default().to_owned(),
        state,
        run: restarts,
        started_at: running.and_then(|running| running["startedAt"].as_str()).map(str::to_owned),
        ready_at,
        health: None,
        last_exit: terminated.or(last).map(exit_of),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pod_is_the_instance_its_statuses_say() {
        let pod = |status: Value| {
            json!({ "metadata": { "name": "app-7c9-x2k4p", "annotations": { DEPLOYMENT_ANNOTATION: "dep_1" } }, "status": status })
        };
        let ready = pod(json!({
            "phase": "Running",
            "conditions": [{ "type": "Ready", "status": "True", "lastTransitionTime": "2026-12-07T10:00:12Z" }],
            "containerStatuses": [{ "name": APP, "restartCount": 1, "started": true,
                "state": { "running": { "startedAt": "2026-12-07T10:00:00Z" } },
                "lastState": { "terminated": { "exitCode": 137, "reason": "OOMKilled", "finishedAt": "2026-12-07T09:59:58Z" } } }],
        }));
        let instance = instance_of(&ready);
        assert_eq!((instance.state, instance.run, instance.deployment_id.as_str()), (InstanceState::Ready, 1, "dep_1"));
        assert_eq!(instance.ready_at.as_deref(), Some("2026-12-07T10:00:12Z"));
        assert_eq!(instance.last_exit.unwrap().reason, ExitReason::OutOfMemory);
        let crashing = pod(json!({ "phase": "Running", "containerStatuses": [{ "name": APP, "restartCount": 3,
            "state": { "waiting": { "reason": "CrashLoopBackOff" } },
            "lastState": { "terminated": { "exitCode": 2, "finishedAt": "2026-12-07T10:00:00Z" } } }] }));
        let crashed = instance_of(&crashing);
        assert_eq!((crashed.state, crashed.last_exit.unwrap().code), (InstanceState::Exited, Some(2)));
        assert_eq!(instance_of(&pod(json!({ "phase": "Pending" }))).state, InstanceState::Creating);
        let mut leaving = ready.clone();
        leaving["metadata"]["deletionTimestamp"] = json!("2026-12-07T10:01:00Z");
        assert_eq!(instance_of(&leaving).state, InstanceState::Draining);
        let pending = pod(json!({ "phase": "Pending", "conditions": [{ "type": "PodScheduled", "status": "False",
            "reason": "Unschedulable", "message": "0/3 nodes are available: 3 Insufficient memory." }] }));
        assert_eq!(unschedulable(&pending).as_deref(), Some("0/3 nodes are available: 3 Insufficient memory."));
    }
}
