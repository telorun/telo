//! A volume's copy in a cluster, as its item names it: one task per volume, level-triggered as on a machine
//! (`machine/copies.rs`), its work on files done by a Job per step in the volume's namespace — `copy-<16 hex of the
//! volume's id>`, the agent's own image running the hidden `copy` (`copy_steps.rs`), no account token, `restricted`,
//! the claim at `/volume` — and a Secret of its name it owns, holding its token. The agent decides each step from its
//! ledger and the item, makes the Job with the record it holds, admits the Job's pod at the relay, writes each record
//! the pod keeps to the ledger before it answers, and removes the Job once its pod ended, so a Job killed anywhere is
//! the same step again from what the ledger and the claim hold. A final round is sent only once no instance mounts
//! the claim; an earlier round of a claim one writer mounts runs on the node its instance runs on. A copy the item
//! names no more is forgotten by a Job that empties the claim's `copy/`. No Node twin.

use std::net::IpAddr;
use std::rc::Rc;

use serde_json::{json, Value};
use telo_agent_protocol::{CopyRole, Deployment, DesiredVolume, ObservedCopy, Outcome, PresentVolume, VolumeAccess, VolumeCopy};
use telorun_http_transport::http::StatusCode;
use tokio::sync::Notify;
use tokio::task::{spawn_local, JoinHandle};
use tokio::time::{sleep, Instant};

use super::api::{ApiError, Resource};
use super::cluster_relay::Reported;
use super::copy_steps::{CopyStep, TOKEN_DIRECTORY, TOKEN_FILE, VOLUME};
use super::driver::Kubernetes;
use super::environments::ClusterRun;
use super::objects::{claim_name, restricted_container, INSTANCE_USER, VOLUME_ANNOTATION, WORKLOAD, WORKLOAD_LABEL};
use super::preparation::job_token;
use super::{COPY_ROLE, MACHINE_LABEL, ROLE_LABEL};
use crate::bounds::{CLUSTER_STEP_CPU_MILLICORES, CLUSTER_STEP_MEMORY_MIB, COPY_JOB_GONE_WITHIN, PREPARATION_POLL, RECONCILE};
use crate::control_plane::Backoff;
use crate::ledger::{read_document, write_document, Kind};
use crate::machine::copies::{copy_view, round_unsent, used_and_refused, CopyRecord, Next, UNMOUNTED_PAUSE};

/// The label a copy's Job and pod carry, its value the hash its claim is named by.
const COPY_LABEL: &str = "deploy.telo.run/copy";

/// What a copy's side says of its volume, as the volume's view carries it.
pub type CopyShown = (ObservedCopy, Option<u64>, Option<Outcome>);

/// A copy's task, and what wakes it.
pub struct CopyTask {
    task: JoinHandle<()>,
    wake: Rc<Notify>,
}

/// The hash a volume's claim and its copy's Job are named by.
fn hash_of(volume_id: &str) -> String {
    claim_name(volume_id).trim_start_matches("volume-").to_owned()
}

pub fn job_name(volume_id: &str) -> String {
    format!("copy-{}", hash_of(volume_id))
}

/// Whether `pod` mounts `claim` and has not ended.
fn mounts(pod: &Value, claim: &str) -> bool {
    let ended = matches!(pod["status"]["phase"].as_str(), Some("Succeeded" | "Failed"));
    let volumes = pod["spec"]["volumes"].as_array().into_iter().flatten();
    !ended && volumes.into_iter().any(|volume| volume["persistentVolumeClaim"]["claimName"] == claim)
}

/// Why a copy pod's container ended, as the kubelet kept it.
fn ended_why(pod: &Value) -> String {
    let statuses = pod["status"]["containerStatuses"].as_array().cloned().unwrap_or_default();
    let ended = statuses.iter().find(|status| status["name"] == "copy").map(|status| status["state"]["terminated"].clone());
    match ended {
        Some(ended) if ended.is_object() => {
            let said = ended["message"].as_str().unwrap_or_default().trim();
            format!("its step ended with status {}: {said}", ended["exitCode"]).trim_end_matches(": ").to_owned()
        }
        _ => format!("its pod {}", pod["status"]["reason"].as_str().unwrap_or("failed")),
    }
}

/// Answers a record a copy Job put.
fn answered(answer: tokio::sync::oneshot::Sender<StatusCode>, status: StatusCode, volume: &str) {
    if answer.send(status).is_err() {
        tracing::info!(volume, %status, "a copy's Job went away before its record was answered");
    }
}

/// What a copy Job's follower is woken by.
enum Event {
    Reported(Reported),
    /// Its item may name another copy now.
    Woken,
    Looked,
}

/// What a copy Job is to do: one step of a copy, or forgetting what a copy left on the claim.
enum JobStep<'a> {
    Step { step: &'a CopyStep, relay: String },
    Forget,
}

impl Kubernetes {
    /// The Job of a copy's step, in the volume's namespace; `beside` where it is to run on the node of the instance
    /// that mounts a claim one writer mounts.
    fn copy_job(&self, namespace: &str, volume_id: &str, what: &JobStep, beside: bool) -> Result<Value, String> {
        let (name, hash) = (job_name(volume_id), hash_of(volume_id));
        let mut arguments = vec![json!("copy"), json!("--volume"), json!(VOLUME)];
        let mut mounts = vec![json!({ "name": "volume", "mountPath": VOLUME }), json!({ "name": "tmp", "mountPath": "/tmp" })];
        let mut volumes = vec![
            json!({ "name": "volume", "persistentVolumeClaim": { "claimName": claim_name(volume_id) } }),
            json!({ "name": "tmp", "emptyDir": {} }),
        ];
        match what {
            JobStep::Step { step, relay } => {
                let step = serde_json::to_string(step).map_err(|error| error.to_string())?;
                arguments.extend([json!("--relay"), json!(relay), json!("--token-file"), json!(TOKEN_FILE), json!("--step"), json!(step)]);
                mounts.push(json!({ "name": "token", "mountPath": TOKEN_DIRECTORY, "readOnly": true }));
                // Read by the group the pod's fsGroup gives it, nobody else.
                volumes.push(json!({ "name": "token", "secret": { "secretName": name, "defaultMode": 0o440 } }));
            }
            JobStep::Forget => arguments.push(json!("--forget")),
        }
        let mut container =
            restricted_container("copy", self.agent_image(), CLUSTER_STEP_MEMORY_MIB, CLUSTER_STEP_CPU_MILLICORES, json!(arguments));
        container["volumeMounts"] = json!(mounts);
        container["terminationMessagePolicy"] = json!("FallbackToLogsOnError");
        let labels = json!({ MACHINE_LABEL: self.machine, ROLE_LABEL: COPY_ROLE, COPY_LABEL: hash });
        let placement = &self.settings.instances;
        let mut node_selector = json!({ "kubernetes.io/os": "linux" });
        for (key, value) in &placement.node_selector {
            node_selector[key] = json!(value);
        }
        let mut pod = json!({
            "restartPolicy": "Never",
            "automountServiceAccountToken": false,
            "enableServiceLinks": false,
            "securityContext": {
                "runAsNonRoot": true, "runAsUser": INSTANCE_USER, "runAsGroup": INSTANCE_USER, "fsGroup": INSTANCE_USER,
                "fsGroupChangePolicy": "OnRootMismatch",
                "seccompProfile": { "type": "RuntimeDefault" },
            },
            "nodeSelector": node_selector,
            "containers": [container],
            "volumes": volumes,
        });
        if beside {
            // A claim one node mounts at a time: its earlier rounds are read where its instance runs.
            pod["affinity"] = json!({ "podAffinity": { "requiredDuringSchedulingIgnoredDuringExecution": [{
                "labelSelector": { "matchLabels": { WORKLOAD_LABEL: WORKLOAD } },
                "topologyKey": "kubernetes.io/hostname",
            }] } });
        }
        if !placement.tolerations.is_empty() {
            pod["tolerations"] = json!(placement.tolerations);
        }
        let pull = self.settings.pull_secrets(true, false);
        if !pull.is_empty() {
            pod["imagePullSecrets"] = json!(pull.iter().map(|name| json!({ "name": name })).collect::<Vec<_>>());
        }
        Ok(json!({
            "apiVersion": "batch/v1", "kind": "Job",
            "metadata": {
                "name": name, "namespace": namespace, "labels": labels,
                "annotations": { VOLUME_ANNOTATION: volume_id },
            },
            "spec": { "backoffLimit": 0, "template": { "metadata": { "labels": labels }, "spec": pod } },
        }))
    }

    /// Keeps a task for each volume of `volumes` whose item names a copy, or whose copy left a record to forget.
    pub(super) fn tend_copies(&self, volumes: &[PresentVolume]) {
        for volume in volumes {
            let recorded = self.copy_shown.borrow().contains_key(&volume.volume_id);
            if volume.copy.is_some() || recorded {
                self.tend_copy(&volume.volume_id);
            }
        }
    }

    /// The task of a volume's copy, started where there is none running, woken where there is.
    pub(super) fn tend_copy(&self, volume: &str) {
        let Some(me) = self.me() else { return };
        let mut tasks = self.copy_tasks.borrow_mut();
        if let Some(task) = tasks.get(volume).filter(|task| !task.task.is_finished()) {
            task.wake.notify_one();
            return;
        }
        let wake = Rc::new(Notify::new());
        let task = spawn_local(me.copy(volume.to_owned(), Rc::clone(&wake)));
        tasks.insert(volume.to_owned(), CopyTask { task, wake });
    }

    /// Starts the task of every copy the ledger holds a record of, as the driver starts.
    pub(super) async fn resume_copies(&self) -> Result<(), String> {
        let holdings = self.holdings()?;
        for volume in holdings.ledger().ids(Kind::Copy).await.map_err(|error| error.to_string())? {
            self.tend_copy(&volume);
        }
        Ok(())
    }

    async fn copy(self: Rc<Self>, volume: String, wake: Rc<Notify>) {
        let mut backoff = Backoff::default();
        loop {
            let pause = match self.copy_step(&volume, &wake).await {
                Ok(Next::Done) => return,
                Ok(Next::Now) => {
                    backoff.reset();
                    continue;
                }
                Ok(Next::Wait(pause)) => {
                    backoff.reset();
                    pause
                }
                Err(why) => {
                    tracing::warn!(volume, why, "a step of a volume's copy is tried again");
                    backoff.next(None)
                }
            };
            tokio::select! {
                () = sleep(pause) => {}
                () = wake.notified() => {}
            }
        }
    }

    /// The namespace a volume's environment is or was in.
    async fn volume_namespace(&self, item: &PresentVolume) -> Result<Option<String>, String> {
        let holdings = self.holdings()?;
        let named = holdings.environments.get(&item.environment_id).and_then(|head| head.names).map(|names| names.label);
        let label = match named {
            Some(label) => Some(label),
            None => {
                let run: Option<ClusterRun> = read_document(holdings.ledger(), Kind::Run, &item.environment_id)
                    .await
                    .map_err(|error| error.to_string())?;
                run.and_then(|run| run.label)
            }
        };
        Ok(label.map(|label| self.settings.app_namespace(&label)))
    }

    async fn copy_step(&self, volume: &str, wake: &Notify) -> Result<Next, String> {
        let holdings = self.holdings()?;
        let unread = |error: crate::ledger::LedgerError| error.to_string();
        let present = holdings.volumes.get(volume).is_some_and(|head| head.present);
        let item = match holdings.volume(volume).await.map_err(unread)? {
            Some(DesiredVolume::Present(item)) if present => item,
            // Its claim goes with its item: nothing of the copy is left to empty.
            _ => return self.forget_copy(volume, None).await.map(|()| Next::Done),
        };
        let Some(namespace) = self.volume_namespace(&item).await? else { return Ok(Next::Wait(RECONCILE)) };
        let Some(copy) = item.copy.clone() else {
            return self.forget_copy(volume, Some(&namespace)).await.map(|()| Next::Done);
        };
        let record: Option<CopyRecord> = read_document(holdings.ledger(), Kind::Copy, volume).await.map_err(unread)?;
        self.show_copy(volume, &copy, record.as_ref());
        let sends = copy.role == CopyRole::Send;
        let held = CopyRecord::of(&copy, record.as_ref());
        let remains = match held {
            None => true,
            Some(held) if sends => round_unsent(&copy, held),
            Some(held) => held.refusal.is_none() && held.verified_round < copy.round,
        };
        if !remains {
            return Ok(Next::Wait(RECONCILE));
        }
        let claim = claim_name(volume);
        let shown = self.applier.shown(&Resource::persistent_volume_claims(), Some(&namespace), &claim);
        if shown.is_none() {
            // Its environment's task makes the claim.
            return Ok(Next::Wait(RECONCILE));
        }
        let mounted = self.mounted(&namespace, &claim).await?;
        if sends && copy.r#final && mounted {
            return Ok(Next::Wait(UNMOUNTED_PAUSE));
        }
        let beside = sends && mounted && item.access == VolumeAccess::SingleWriter;
        let step = CopyStep { copy, record };
        let progressed = self.copy_job_step(volume, &namespace, &step, beside, wake).await?;
        Ok(if progressed { Next::Now } else { Next::Wait(RECONCILE) })
    }

    /// Whether a pod of the volume's environment mounts `claim` and has not ended.
    async fn mounted(&self, namespace: &str, claim: &str) -> Result<bool, String> {
        let selector = format!("{MACHINE_LABEL}={},{WORKLOAD_LABEL}={WORKLOAD}", self.machine);
        let listed = self.cluster.list(&Resource::pods(), Some(namespace), &selector).await;
        let listed = listed.map_err(|error| format!("what mounts {claim} cannot be read: {}", error.why()))?;
        Ok(listed.items.iter().any(|pod| mounts(pod, claim)))
    }

    /// Removes a copy Job of an earlier step, and waits until it is gone with its pod, so no two write the claim.
    async fn clear_copy_job(&self, namespace: &str, volume: &str) -> Result<(), String> {
        let (name, selector) = (job_name(volume), format!("{COPY_LABEL}={}", hash_of(volume)));
        let failed = |error: ApiError| format!("the copy's Job {name} of {namespace}: {}", error.why());
        let until = Instant::now() + COPY_JOB_GONE_WITHIN;
        loop {
            let job = self.cluster.read(&Resource::jobs(), Some(namespace), &name).await.map_err(failed)?;
            let pods = self.cluster.list_metadata(&Resource::pods(), Some(namespace), &selector).await.map_err(failed)?;
            if job.is_none() && pods.items.is_empty() {
                return Ok(());
            }
            if job.is_some() {
                self.cluster.delete(&Resource::jobs(), Some(namespace), &name, None).await.map_err(failed)?;
            }
            for pod in pods.items.iter().filter_map(|pod| pod["metadata"]["name"].as_str()) {
                self.cluster.delete(&Resource::pods(), Some(namespace), pod, None).await.map_err(failed)?;
            }
            if Instant::now() > until {
                return Err(format!("the copy's Job {name} of {namespace} is still being removed"));
            }
            sleep(PREPARATION_POLL).await;
        }
    }

    /// Makes a Job of one copy step, follows it to its end and removes it: whether it kept anything.
    async fn copy_job_step(&self, volume: &str, namespace: &str, step: &CopyStep, beside: bool, wake: &Notify) -> Result<bool, String> {
        self.clear_copy_job(namespace, volume).await?;
        let what = JobStep::Step { step, relay: self.relay.authority() };
        let job = self.copy_job(namespace, volume, &what, beside)?;
        let made = self.create_copy_job(namespace, &job).await?;
        let labels = json!({ MACHINE_LABEL: self.machine, ROLE_LABEL: COPY_ROLE });
        let token = job_token(&self.cluster, namespace, &made, labels).await;
        let token = token.map_err(|error| format!("the copy's token: {}", error.why()))?;
        let name = job_name(volume);
        let followed = self.follow_copy(volume, namespace, step, &token, wake).await;
        self.relay_admission.dismiss(&name);
        if let Err(error) = self.cluster.delete(&Resource::jobs(), Some(namespace), &name, None).await {
            // The next step removes it before it makes its own.
            tracing::warn!(job = name, why = error.why(), "a copy's Job is not removed");
        }
        followed
    }

    async fn create_copy_job(&self, namespace: &str, job: &Value) -> Result<Value, String> {
        match self.cluster.create(&Resource::jobs(), Some(namespace), job).await {
            Ok(made) => Ok(made),
            Err(error) => {
                // Refused there, the binding is put again for the next try.
                if error.is_forbidden() {
                    self.bindings.repair(namespace).await;
                }
                Err(format!("the copy's Job: {}", error.why()))
            }
        }
    }

    /// Follows a copy Job's pod to its end, keeping each record it puts: whether it kept any. A Job its item names no
    /// more is given up.
    async fn follow_copy(&self, volume: &str, namespace: &str, step: &CopyStep, token: &str, wake: &Notify) -> Result<bool, String> {
        let name = job_name(volume);
        let selector = format!("{COPY_LABEL}={}", hash_of(volume));
        let control_plane = self.session()?.control_plane.address().to_owned();
        let sends = step.copy.role == CopyRole::Send;
        let mut admitted: Option<(IpAddr, tokio::sync::mpsc::UnboundedReceiver<Reported>)> = None;
        let mut kept = false;
        loop {
            let job = self.cluster.read(&Resource::jobs(), Some(namespace), &name).await;
            let pods = self.cluster.list(&Resource::pods(), Some(namespace), &selector).await;
            match (job, pods) {
                (Ok(None), _) => return Err(format!("the copy's Job {name} was removed")),
                (Ok(Some(job)), Ok(pods)) => {
                    if let Some(pod) = pods.items.first() {
                        match pod["status"]["phase"].as_str() {
                            Some("Succeeded") => return Ok(kept),
                            Some("Failed") => return Err(ended_why(pod)),
                            _ => {}
                        }
                        let address = pod["status"]["podIP"].as_str().and_then(|address| address.parse::<IpAddr>().ok());
                        if let Some(address) = address.filter(|address| admitted.as_ref().is_none_or(|(at, _)| at != address)) {
                            let records = self.relay_admission.admit_copy(address, &name, token, &step.copy.id, sends, &control_plane);
                            admitted = Some((address, records));
                        }
                    } else {
                        let failed = job["status"]["conditions"].as_array().into_iter().flatten().find(|condition| {
                            condition["type"] == "Failed" && condition["status"] == "True"
                        });
                        if let Some(failed) = failed {
                            return Err(format!("the copy's Job failed: {}", failed["message"].as_str().unwrap_or_default()));
                        }
                    }
                }
                (Err(error), _) | (_, Err(error)) => tracing::info!(why = error.why(), "a copy's Job cannot be looked at now"),
            }
            let event = match admitted.as_mut() {
                Some((_, records)) => tokio::select! {
                    reported = records.recv() => reported.map_or(Event::Looked, Event::Reported),
                    () = sleep(PREPARATION_POLL) => Event::Looked,
                    () = wake.notified() => Event::Woken,
                },
                None => tokio::select! {
                    () = sleep(PREPARATION_POLL) => Event::Looked,
                    () = wake.notified() => Event::Woken,
                },
            };
            match event {
                Event::Reported(reported) => kept |= self.keep_reported(volume, &step.copy, reported).await,
                Event::Woken if !self.still_named(volume, &step.copy).await? => return Ok(kept),
                Event::Woken | Event::Looked => {}
            }
        }
    }

    /// Whether the volume's item still names the copy a Job runs, with the same side.
    async fn still_named(&self, volume: &str, copy: &VolumeCopy) -> Result<bool, String> {
        let holdings = self.holdings()?;
        let item = holdings.volume(volume).await.map_err(|error| error.to_string())?;
        let present = holdings.volumes.get(volume).is_some_and(|head| head.present);
        Ok(matches!(item, Some(DesiredVolume::Present(item))
            if present && item.copy.as_ref().is_some_and(|named| named.id == copy.id && named.role == copy.role)))
    }

    /// Writes a record a copy Job kept to the ledger, then answers it: whether it was kept.
    async fn keep_reported(&self, volume: &str, copy: &VolumeCopy, reported: Reported) -> bool {
        let Reported { kept, answer } = reported;
        let record = kept.record;
        if record.id != copy.id || record.sends != (copy.role == CopyRole::Send) {
            answered(answer, StatusCode::UNPROCESSABLE_ENTITY, volume);
            return false;
        }
        let written = match self.holdings() {
            Ok(holdings) => write_document(holdings.ledger(), Kind::Copy, volume, &record).await.map_err(|error| error.to_string()),
            Err(why) => Err(why),
        };
        if let Err(why) = written {
            tracing::warn!(volume, why, "a copy's record is not kept");
            answered(answer, StatusCode::SERVICE_UNAVAILABLE, volume);
            return false;
        }
        self.show_copy(volume, copy, Some(&record));
        if let Some(point) = &kept.point {
            if point == "copy.verified" {
                // What mounts the volume may start now.
                self.wake_environments();
            }
            self.faults.reached(point).await;
        }
        answered(answer, StatusCode::NO_CONTENT, volume);
        true
    }

    /// Lets go of a volume's copy: what it left on the claim, where the claim is there still, then its record.
    async fn forget_copy(&self, volume: &str, namespace: Option<&str>) -> Result<(), String> {
        let holdings = self.holdings()?;
        let ledger = holdings.ledger();
        if ledger.read(Kind::Copy, volume).await.map_err(|error| error.to_string())?.is_some() {
            let claim = claim_name(volume);
            let claimed = namespace.filter(|namespace| {
                self.applier.shown(&Resource::persistent_volume_claims(), Some(namespace), &claim).is_some()
            });
            if let Some(namespace) = claimed {
                self.forget_on_claim(namespace, volume).await?;
            }
            ledger.remove(Kind::Copy, volume).await.map_err(|error| error.to_string())?;
        }
        if self.copy_shown.borrow_mut().remove(volume).is_some() {
            self.changed();
        }
        Ok(())
    }

    /// Runs a Job that empties the claim's `copy/`, to its end.
    async fn forget_on_claim(&self, namespace: &str, volume: &str) -> Result<(), String> {
        self.clear_copy_job(namespace, volume).await?;
        let job = self.copy_job(namespace, volume, &JobStep::Forget, false)?;
        self.create_copy_job(namespace, &job).await?;
        let (name, selector) = (job_name(volume), format!("{COPY_LABEL}={}", hash_of(volume)));
        let ended = loop {
            let pods = self.cluster.list(&Resource::pods(), Some(namespace), &selector).await;
            let pods = pods.map_err(|error| format!("the copy's Job {name}: {}", error.why()))?;
            match pods.items.first().map(|pod| (pod["status"]["phase"].as_str(), pod)) {
                Some((Some("Succeeded"), _)) => break Ok(()),
                Some((Some("Failed"), pod)) => break Err(format!("what the copy left is not removed: {}", ended_why(pod))),
                _ => sleep(PREPARATION_POLL).await,
            }
        };
        if let Err(error) = self.cluster.delete(&Resource::jobs(), Some(namespace), &name, None).await {
            tracing::warn!(job = name, why = error.why(), "a copy's Job is not removed");
        }
        ended
    }

    /// Tells what a copy's side did, at once.
    fn show_copy(&self, volume: &str, copy: &VolumeCopy, record: Option<&CopyRecord>) {
        let (used, refused) = used_and_refused(copy, record);
        let shown = (copy_view(copy, record), used, refused);
        let mut views = self.copy_shown.borrow_mut();
        if views.get(volume) != Some(&shown) {
            views.insert(volume.to_owned(), shown);
            drop(views);
            self.changed();
        }
    }

    /// What a volume's copy says of it, as last shown.
    pub(super) fn copy_shown(&self, volume: &str) -> Option<CopyShown> {
        self.copy_shown.borrow().get(volume).cloned()
    }

    /// Whether a mount of `deployment` waits for a copy still to be received: one that is not both final and
    /// verified.
    pub(super) async fn waits_for_copy(&self, deployment: &Deployment) -> Result<bool, String> {
        let holdings = self.holdings()?;
        for mount in &deployment.mounts {
            let item = holdings.volume(&mount.volume_id).await.map_err(|error| error.to_string())?;
            let Some(DesiredVolume::Present(item)) = item else { continue };
            let Some(copy) = item.copy.filter(|copy| copy.role != CopyRole::Send) else { continue };
            let record: Option<CopyRecord> =
                read_document(holdings.ledger(), Kind::Copy, &mount.volume_id).await.map_err(|error| error.to_string())?;
            let done = CopyRecord::of(&copy, record.as_ref()).is_some_and(|record| record.verified_round >= copy.round);
            if !(copy.r#final && done) {
                return Ok(true);
            }
        }
        Ok(false)
    }
}
