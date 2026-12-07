//! Making a closure in a cluster, or building a source into an application archive: one Job per preparation in `<prefix>-closures` (`backoffLimit: 0`,
//! `activeDeadlineSeconds` the preparation's time limit, no account token, `restricted`), its steps those of
//! `preparation_steps.rs`. The agent admits its pod's address at the relay (`cluster_relay.rs`) and treats what it
//! uploads as hostile: the head and the document held to their bounds, the archive held to `CLOSURE_BYTES` and the
//! archive's bounds, its digest computed by the agent's own reader as it streams into the closure store, which
//! verifies it again, and its `closure.json` read from the stream. Nothing of it is spooled by the agent. It is
//! sent to the control plane from the store, with the fencing token. A Job whose `pack` image is not this agent's
//! is replaced, never adopted. Each Job has a Secret of its name, owned by it, holding the preparation's token
//! (`token`, 32 random bytes as hex), mounted into `stage` and `pack` alone; the relay asks it of the archive's read
//! and the result, and an agent adopting a running Job reads it back. A source's Job stages the source archive,
//! builds it (`telo deploy build`, generation 2, its packages fetched through the relay's mirror reads) and packs
//! the application archive the build wrote, which the agent verifies by its own reader as it passes and streams on
//! to the control plane under the fencing token: no closure is made and none is stored. No Node twin.

use std::net::IpAddr;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde_json::{json, Value};
use telo_agent_protocol::bounds::CLOSURE_BYTES;
use telo_agent_protocol::{
    agent_url, AgentRequestId, ApplicationContract, PreparedVersion, PresentPreparation, StoredClosure,
};
use telorun_application_archive::{
    ArchiveEvent, ArchiveReader, Sha2Sha256, UnpackOptions, UnpackResult, APPLICATION_BOUNDS,
};
use telorun_deploy_protocol::OutcomeCode;
use telorun_http_transport::http::StatusCode;
use telorun_http_transport::Body;
use tokio::time::{sleep, Instant};

use super::api::{ApiError, Cluster, Resource};
use super::bindings::Bindings;
use super::closure_store::{hex_of, ClosureStore, StoreError};
use super::cluster_relay::{Admission, ArchiveRead};
use super::objects::{restricted_container, INSTANCE_USER};
use super::preparation_steps::{
    ArchiveHead, Chunks, Framed, BUILT, PROGRAM, SOURCE, TOKEN_DIRECTORY, TOKEN_FILE, TREE, WORK,
};
use super::settings::Settings;
use super::{MACHINE_LABEL, PREPARATION_ROLE, ROLE_LABEL};
use crate::bounds::{
    CLOSURE_DOCUMENT_BYTES, CLUSTER_STEP_CPU_MILLICORES, CLUSTER_STEP_MEMORY_MIB, PREPARATION_GRACE, PREPARATION_POLL,
    PREPARATION_TOKEN_BYTES, TRANSFER_TRIES,
};
use crate::control_plane::{Backoff, CallError, ControlPlane};
use crate::driver::{outcome, PreparationFailure};
use crate::machine::closures::contract_from;
use crate::machine::environment::CLOSURE_ROOT;
use crate::machine::instances::PreparationEnd;

/// The generation of the deploy contract this agent prepares by, and builds a source by.
const CONTRACT: u64 = 1;
const SOURCE_CONTRACT: u64 = 2;
/// The label a preparation's Job and pod carry, its value a hash of the preparation's id.
const PREPARATION_LABEL: &str = "deploy.telo.run/preparation";
const ID_ANNOTATION: &str = "deploy.telo.run/preparation-id";
/// The key of a preparation's Secret, and the volume it is mounted from.
const TOKEN_KEY: &str = "token";
const TOKEN_VOLUME: &str = "token";
/// What a SIGKILL of `telo deploy prepare` is in a pod, where no deadline but the pod's own kills it.
const SIGKILL: i32 = 9;

fn failure(message: &str, detail: impl Into<String>, again: bool) -> PreparationFailure {
    PreparationFailure {
        outcome: Box::new(outcome(OutcomeCode::PreparationFailed, message, Some(detail.into()))),
        diagnostics: Vec::new(),
        refusals: Vec::new(),
        again,
    }
}

fn later(detail: impl Into<String>) -> PreparationFailure {
    failure("The version could not be prepared now.", detail, true)
}

fn refused(detail: impl Into<String>) -> PreparationFailure {
    failure("The version could not be prepared.", detail, false)
}

fn hex_of_bytes(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex_of_bytes(aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, bytes).as_ref())
}

/// Where a preparation reaches the agent: the relay Service's address and port, and the port the agent listens
/// on in its pod, which its NetworkPolicy names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RelayAddress {
    pub address: IpAddr,
    pub port: u16,
    pub target_port: u16,
}

impl RelayAddress {
    pub fn authority(&self) -> String {
        match self.address {
            IpAddr::V4(address) => format!("{address}:{}", self.port),
            IpAddr::V6(address) => format!("[{address}]:{}", self.port),
        }
    }
}

/// The relay Service (`kubernetes.relayService`) of the agent's namespace, as the chart rendered it.
pub async fn relay_address(cluster: &Cluster, namespace: &str, service: &str) -> Result<RelayAddress, String> {
    let read = cluster.read(&Resource::services(), Some(namespace), service).await;
    let read = read.map_err(|error| format!("Service {service} of {namespace} cannot be read: {}", error.why()))?;
    let service_of =
        read.ok_or_else(|| format!("Service {service} of {namespace} (kubernetes.relayService) is not there"))?;
    let spec = &service_of["spec"];
    let address = spec["clusterIP"].as_str().and_then(|address| address.parse().ok());
    let address = address.ok_or_else(|| format!("Service {service} of {namespace} has no cluster address"))?;
    let port = &spec["ports"][0];
    let number = |value: &Value| value.as_u64().and_then(|number| u16::try_from(number).ok());
    let target = if port["targetPort"].is_null() { number(&port["port"]) } else { number(&port["targetPort"]) };
    match (number(&port["port"]), target) {
        (Some(port), Some(target_port)) => Ok(RelayAddress { address, port, target_port }),
        _ => Err(format!("Service {service} of {namespace} names no port and numbered targetPort")),
    }
}

/// What preparing is bounded by: the target's limits, as on a machine.
#[derive(Debug, Clone, Copy)]
pub struct Bounds {
    pub within: Duration,
    pub memory_mib: u64,
    pub cpu_millicores: u64,
}

/// A closure in the store: its digest, what its unpack found and what its `closure.json` says.
#[derive(Debug, Clone)]
pub struct InStore {
    pub digest: String,
    pub unpacked: UnpackResult,
    pub contract: ApplicationContract,
}

/// What a preparation came to: how `telo deploy prepare` (a source's `build`) ended, which the caller judges as on
/// a machine, and the closure it made, in the store, or the archive a build wrote, already stored at the control
/// plane.
pub struct Made {
    pub end: PreparationEnd,
    pub closure: Option<InStore>,
    pub built: Option<StoredClosure>,
}

pub struct Preparer {
    pub cluster: Rc<Cluster>,
    pub settings: Settings,
    pub machine: String,
    pub relay: RelayAddress,
    pub admission: Arc<Admission>,
    pub store: Rc<ClosureStore>,
    /// The control plane's address, whose archive path the relay sends a preparation's one read on to.
    pub control_plane: String,
    /// What puts the agent's binding in `<prefix>-closures` again where it is refused there.
    pub bindings: Rc<Bindings>,
}

pub fn job_name(id: &str) -> String {
    format!("prepare-{}", &sha256_hex(id.as_bytes())[..16])
}

impl Preparer {
    fn archive_read(&self, digest: &str) -> Result<ArchiveRead, PreparationFailure> {
        let parameters = [("digest", digest)];
        let asked =
            agent_url("", AgentRequestId::GetArchive, &parameters, &[]).map_err(|error| refused(error.to_string()))?;
        let whole = agent_url(&self.control_plane, AgentRequestId::GetArchive, &parameters, &[]);
        let whole = whole.map_err(|error| refused(error.to_string()))?;
        let onward = url::Url::parse(&whole).map_err(|error| refused(error.to_string()))?.path().to_owned();
        Ok(ArchiveRead { asked, onward })
    }

    /// The Job of a preparation.
    pub fn job(
        &self,
        item: &PresentPreparation,
        runtime_image: &str,
        bounds: Bounds,
    ) -> Result<Value, PreparationFailure> {
        let wanted = if matches!(item.version, PreparedVersion::Source(_)) { SOURCE_CONTRACT } else { CONTRACT };
        if item.contract != wanted {
            return Err(refused(format!(
                "this agent asks generation {wanted} of the deploy contract of a version of this kind"
            )));
        }
        let image = self.settings.agent_image().map_err(later)?;
        let relay = self.relay.authority();
        let mut stage_arguments = vec![json!("stage"), json!("--work"), json!(WORK), json!("--relay"), json!(relay)];
        let name = job_name(&item.id);
        let entry = match &item.version {
            PreparedVersion::Oci(oci) => {
                oci.reference().ok_or_else(|| refused("its pin is not sha256- and 64 hex digits"))?
            }
            PreparedVersion::Archive(archive) => {
                let read = self.archive_read(&archive.digest)?;
                stage_arguments.extend([json!("--archive"), json!(archive.digest), json!("--path"), json!(read.asked)]);
                format!("{CLOSURE_ROOT}/{}", item.entry)
            }
            PreparedVersion::Source(source) => {
                let read = self.archive_read(&source.digest)?;
                stage_arguments.extend([
                    json!("--archive"),
                    json!(source.digest),
                    json!("--path"),
                    json!(read.asked),
                    json!("--source"),
                    json!(item.entry),
                ]);
                format!("{CLOSURE_ROOT}/{SOURCE}/{}", item.entry)
            }
        };
        let mut platform = format!("{}/{}", item.platform.os, item.platform.arch);
        if let Some(libc) = &item.platform.libc {
            platform.push('/');
            platform.push_str(libc);
        }
        let mirror = format!("http://{relay}");
        stage_arguments.extend([json!("--token-file"), json!(TOKEN_FILE)]);
        let work = json!({ "name": "work", "mountPath": WORK });
        let token = json!({ "name": TOKEN_VOLUME, "mountPath": TOKEN_DIRECTORY, "readOnly": true });
        let mut stage = restricted_container(
            "stage",
            image,
            CLUSTER_STEP_MEMORY_MIB,
            CLUSTER_STEP_CPU_MILLICORES,
            json!(stage_arguments),
        );
        stage["volumeMounts"] = json!([work, token]);
        stage["terminationMessagePolicy"] = json!("FallbackToLogsOnError");
        let built = matches!(item.version, PreparedVersion::Source(_));
        let mut prepare_arguments = vec![json!("run-prepare"), json!("--out"), json!(format!("{WORK}/out")), json!("--")];
        if built {
            let source_root = format!("{CLOSURE_ROOT}/{SOURCE}/src");
            prepare_arguments.extend(
                ["telo", "deploy", "build", &entry, "--contract", &SOURCE_CONTRACT.to_string(), "--root", &source_root, "--output"]
                    .map(|argument| json!(argument)),
            );
            prepare_arguments.push(json!(format!("{CLOSURE_ROOT}/{BUILT}")));
        } else {
            prepare_arguments.extend(
                [
                    "telo",
                    "deploy",
                    "prepare",
                    "--contract",
                    &CONTRACT.to_string(),
                    "--entry",
                    &entry,
                    "--platform",
                    &platform,
                    "--abi",
                    &item.platform.abi,
                    "--output",
                    CLOSURE_ROOT,
                ]
                .map(|argument| json!(argument)),
            );
        }
        let step = if built { "build" } else { "prepare" };
        let mut prepare = restricted_container(
            step,
            runtime_image,
            bounds.memory_mib,
            bounds.cpu_millicores,
            json!(prepare_arguments),
        );
        prepare["command"] = json!([format!("{WORK}/{PROGRAM}")]);
        prepare["env"] = json!([
            { "name": "TELO_CACHE_DIR", "value": format!("{CLOSURE_ROOT}/cache") },
            { "name": "TELO_OCI_MIRRORS", "value": format!("*={mirror}") },
            { "name": "TELO_SOURCE_MIRROR", "value": format!("{mirror}/sources") },
        ]);
        prepare["volumeMounts"] = json!([
            work,
            { "name": "work", "mountPath": CLOSURE_ROOT, "subPath": TREE },
            { "name": "tmp", "mountPath": "/tmp" },
        ]);
        let mut pack_arguments = vec!["pack", "--work", WORK, "--relay", &relay, "--token-file", TOKEN_FILE];
        if built {
            pack_arguments.push("--build");
        }
        let mut pack = restricted_container(
            "pack",
            image,
            CLUSTER_STEP_MEMORY_MIB,
            CLUSTER_STEP_CPU_MILLICORES,
            json!(pack_arguments),
        );
        pack["volumeMounts"] = json!([work, token]);
        pack["terminationMessagePolicy"] = json!("FallbackToLogsOnError");
        let hash = &sha256_hex(item.id.as_bytes())[..16];
        let labels = json!({ MACHINE_LABEL: self.machine, ROLE_LABEL: PREPARATION_ROLE, PREPARATION_LABEL: hash });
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
                "seccompProfile": { "type": "RuntimeDefault" },
            },
            "nodeSelector": node_selector,
            "initContainers": [stage, prepare],
            "containers": [pack],
            "volumes": [
                { "name": "work", "emptyDir": {} },
                { "name": "tmp", "emptyDir": {} },
                // Read by the group the pod's fsGroup gives it, nobody else.
                { "name": TOKEN_VOLUME, "secret": { "secretName": name, "defaultMode": 0o440 } },
            ],
        });
        if !placement.tolerations.is_empty() {
            pod["tolerations"] = json!(placement.tolerations);
        }
        let pull = self.settings.pull_secrets(true, true);
        if !pull.is_empty() {
            pod["imagePullSecrets"] = json!(pull.iter().map(|name| json!({ "name": name })).collect::<Vec<_>>());
        }
        Ok(json!({
            "apiVersion": "batch/v1", "kind": "Job",
            "metadata": {
                "name": name,
                "namespace": self.settings.closures_namespace(),
                "labels": labels,
                "annotations": { ID_ANNOTATION: item.id },
            },
            "spec": {
                "backoffLimit": 0,
                "activeDeadlineSeconds": bounds.within.as_secs(),
                "template": { "metadata": { "labels": labels }, "spec": pod },
            },
        }))
    }

    /// Runs a preparation's Job, or adopts the one this agent's image runs, to its result.
    pub async fn prepare(
        &self,
        item: &PresentPreparation,
        runtime_image: &str,
        bounds: Bounds,
        control_plane: &ControlPlane,
    ) -> Result<Made, PreparationFailure> {
        let job = self.job(item, runtime_image, bounds)?;
        let (namespace, name) = (self.settings.closures_namespace(), job_name(&item.id));
        let failed = |error: ApiError| later(format!("the preparation's Job: {}", error.why()));
        let there = match self.cluster.read(&Resource::jobs(), Some(&namespace), &name).await {
            Ok(there) => there,
            Err(error) => {
                // Refused there, the binding is put again for the next try.
                if error.is_forbidden() {
                    self.bindings.repair(&namespace).await;
                }
                return Err(failed(error));
            }
        };
        let ours = |job: &Value| {
            job["spec"]["template"]["spec"]["containers"][0]["image"] == self.settings.agent_image().unwrap_or_default()
        };
        let running = match there {
            Some(there) if ours(&there) => there,
            there => {
                if there.is_some() {
                    self.remove_job(&namespace, &name, bounds.within).await?;
                }
                self.cluster.create(&Resource::jobs(), Some(&namespace), &job).await.map_err(failed)?
            }
        };
        // Its pod waits for the Secret it mounts: one that never came is made now, one there is read back.
        let token = self.token(&running).await.map_err(failed)?;
        let made = self.follow(item, &namespace, &name, &token, bounds, control_plane).await;
        self.admission.dismiss(&item.id);
        if let Err(error) = self.cluster.delete(&Resource::jobs(), Some(&namespace), &name, None).await {
            // The next preparation of the same id replaces it; one nobody wants any more is the sweep's.
            tracing::warn!(job = name, why = error.why(), "a preparation's Job is not removed");
        }
        made
    }

    /// The token of a preparation's Job, from the Secret it owns, made where there is none of its own.
    async fn token(&self, job: &Value) -> Result<String, ApiError> {
        let labels = json!({ MACHINE_LABEL: self.machine, ROLE_LABEL: PREPARATION_ROLE });
        job_token(&self.cluster, &self.settings.closures_namespace(), job, labels).await
    }

    async fn remove_job(&self, namespace: &str, name: &str, within: Duration) -> Result<(), PreparationFailure> {
        let failed = |error: ApiError| later(format!("an earlier preparation's Job: {}", error.why()));
        self.cluster.delete(&Resource::jobs(), Some(namespace), name, None).await.map_err(failed)?;
        let until = Instant::now() + within;
        while self.cluster.read(&Resource::jobs(), Some(namespace), name).await.map_err(failed)?.is_some() {
            if Instant::now() > until {
                return Err(later(format!("an earlier preparation's Job {name} is still being removed")));
            }
            sleep(PREPARATION_POLL).await;
        }
        Ok(())
    }

    async fn follow(
        &self,
        item: &PresentPreparation,
        namespace: &str,
        name: &str,
        token: &str,
        bounds: Bounds,
        control_plane: &ControlPlane,
    ) -> Result<Made, PreparationFailure> {
        let until = Instant::now() + bounds.within + PREPARATION_GRACE;
        let late = || {
            failure(
                "The version was not prepared in time.",
                format!("it took longer than {} seconds", bounds.within.as_secs()),
                false,
            )
        };
        let selector = format!("{PREPARATION_LABEL}={}", &sha256_hex(item.id.as_bytes())[..16]);
        let archive = match &item.version {
            PreparedVersion::Archive(archive) => Some(self.archive_read(&archive.digest)?),
            PreparedVersion::Oci(_) => None,
            PreparedVersion::Source(source) => Some(self.archive_read(&source.digest)?),
        };
        let mut admitted: Option<(IpAddr, tokio::sync::oneshot::Receiver<super::cluster_relay::Delivered>)> = None;
        loop {
            if Instant::now() > until {
                return Err(late());
            }
            let job = self.cluster.read(&Resource::jobs(), Some(namespace), name).await;
            let pods = self.cluster.list(&Resource::pods(), Some(namespace), &selector).await;
            match (job, pods) {
                (Ok(None), _) => return Err(later(format!("the preparation's Job {name} was removed"))),
                (Ok(Some(job)), Ok(pods)) => {
                    let deadline =
                        job["status"]["conditions"].as_array().into_iter().flatten().any(|condition| {
                            condition["type"] == "Failed" && condition["reason"] == "DeadlineExceeded"
                        });
                    if deadline {
                        return Err(late());
                    }
                    if let Some(pod) = pods.items.first() {
                        let phase = pod["status"]["phase"].as_str().unwrap_or_default();
                        if matches!(phase, "Succeeded" | "Failed") {
                            return ended(pod, &late);
                        }
                        let address =
                            pod["status"]["podIP"].as_str().and_then(|address| address.parse::<IpAddr>().ok());
                        if let Some(address) =
                            address.filter(|address| admitted.as_ref().is_none_or(|(at, _)| at != address))
                        {
                            admitted = Some((address, self.admission.admit(address, &item.id, token, archive.clone())));
                        }
                    }
                }
                (Err(error), _) | (_, Err(error)) => {
                    tracing::info!(why = error.why(), "a preparation's Job cannot be looked at now");
                }
            }
            let delivered = match admitted.as_mut() {
                Some((_, receiver)) => tokio::select! {
                    delivered = receiver => delivered.ok(),
                    () = sleep(PREPARATION_POLL) => None,
                },
                None => {
                    sleep(PREPARATION_POLL).await;
                    None
                }
            };
            if let Some(delivered) = delivered {
                let made = self.receive(item, delivered.body, control_plane).await;
                let status = if made.is_ok() { StatusCode::OK } else { StatusCode::UNPROCESSABLE_ENTITY };
                if delivered.answer.send(status).is_err() {
                    tracing::info!(preparation = item.id, "the result's sender went away before it was answered");
                }
                return made;
            }
        }
    }

    /// A result, as hostile as anything else the preparation made.
    async fn receive(
        &self,
        item: &PresentPreparation,
        body: impl Chunks,
        control_plane: &ControlPlane,
    ) -> Result<Made, PreparationFailure> {
        let mut framed = Framed::new(body);
        let (head, document, progress) = framed.parts().await.map_err(|why| refused(format!("its result: {why}")))?;
        let signal = head.ended.signal;
        let end = PreparationEnd {
            code: head.ended.code.map_or_else(|| 128 + i64::from(signal.unwrap_or(0)), i64::from),
            out_of_memory: signal == Some(SIGKILL),
            document,
            document_cut: head.ended.document_cut,
            progress: String::from_utf8_lossy(&progress).into_owned(),
        };
        if let Some(why) = head.refused {
            return Err(refused(format!("its tree cannot be packed: {why}")));
        }
        let Some(archive) = head.archive else { return Ok(Made { end, closure: None, built: None }) };
        if matches!(item.version, PreparedVersion::Source(_)) {
            let built = stream_build(control_plane, item, &archive, &mut framed).await?;
            return Ok(Made { end, closure: None, built: Some(built) });
        }
        if archive.bytes > CLOSURE_BYTES {
            return Err(refused(format!("the closure it made is larger than {CLOSURE_BYTES} bytes")));
        }
        if hex_of(&archive.digest).is_none() {
            return Err(refused("the closure it made names no digest"));
        }
        let streamed = stream_into_store(&self.store, &archive.digest, Some(archive.bytes), &mut framed).await?;
        let (unpacked, closure_json) = streamed;
        let contract = contract_from(&closure_json).map_err(|why| refused(format!("its closure.json {why}")))?;
        if contract.entry != item.entry {
            return Err(refused("its closure.json is of another entry"));
        }
        Ok(Made { end, closure: Some(InStore { digest: archive.digest, unpacked, contract }), built: None })
    }
}

/// The token of a Job of the agent's, from the Secret of its name it owns (`token`, random as hex), made where there
/// is none of its own; one an earlier Job of the name owned is replaced. `labels` are the Secret's.
pub(super) async fn job_token(cluster: &Cluster, namespace: &str, job: &Value, labels: Value) -> Result<String, ApiError> {
    let name = job["metadata"]["name"].as_str().unwrap_or_default();
    let uid = job["metadata"]["uid"].as_str().unwrap_or_default();
    let secrets = Resource::secrets();
    let unusable = |why: String| ApiError::Unavailable(format!("the token Secret {name} of {namespace}: {why}"));
    for _ in 0..2 {
        if let Some(secret) = cluster.read(&secrets, Some(namespace), name).await? {
            let owners = secret["metadata"]["ownerReferences"].as_array().cloned().unwrap_or_default();
            if owners.iter().any(|owner| owner["uid"] == uid) {
                let data = secret["data"][TOKEN_KEY].as_str().ok_or_else(|| unusable("it holds no token".to_owned()))?;
                let token = STANDARD.decode(data).map_err(|error| unusable(error.to_string()))?;
                return String::from_utf8(token).map_err(|error| unusable(error.to_string()));
            }
            // An earlier Job's, which its collector has yet to remove.
            let version = secret["metadata"]["resourceVersion"].as_str().map(str::to_owned);
            cluster.delete(&secrets, Some(namespace), name, version.as_deref()).await?;
        }
        let mut bytes = [0u8; PREPARATION_TOKEN_BYTES];
        aws_lc_rs::rand::fill(&mut bytes).map_err(|_| unusable("the system has no random source".to_owned()))?;
        let token = hex_of_bytes(&bytes);
        let secret = json!({
            "apiVersion": "v1", "kind": "Secret",
            "metadata": {
                "name": name, "namespace": namespace,
                "labels": labels,
                "ownerReferences": [{ "apiVersion": "batch/v1", "kind": "Job", "name": name, "uid": uid, "controller": true }],
            },
            "type": "Opaque",
            "immutable": true,
            "data": { TOKEN_KEY: STANDARD.encode(&token) },
        });
        match cluster.create(&secrets, Some(namespace), &secret).await {
            Ok(_) => return Ok(token),
            // Made meanwhile: read again.
            Err(error) if error.is_conflict() => {}
            Err(error) => return Err(error),
        }
    }
    Err(unusable("it is made and removed by somebody else".to_owned()))
}

impl<C: Chunks> Chunks for Framed<C> {
    async fn next_chunk(&mut self) -> Result<Option<bytes::Bytes>, String> {
        self.rest().await
    }
}

/// How a preparation's pod ended without a result, by its status alone.
fn ended(pod: &Value, late: &dyn Fn() -> PreparationFailure) -> Result<Made, PreparationFailure> {
    if pod["status"]["reason"] == "DeadlineExceeded" {
        return Err(late());
    }
    let terminated = |list: &str, name: &str| {
        let statuses = pod["status"][list].as_array().cloned().unwrap_or_default();
        statuses.into_iter().find(|status| status["name"] == name).map(|status| status["state"]["terminated"].clone())
    };
    let said = |state: &Value| state["message"].as_str().unwrap_or_default().trim().to_owned();
    if let Some(stage) = terminated("initContainerStatuses", "stage")
        .filter(|state| state["exitCode"].as_i64().is_some_and(|code| code != 0))
    {
        let why = format!("its stage ended with status {}: {}", stage["exitCode"], said(&stage));
        return Err(if stage["exitCode"] == 1 { refused(why) } else { later(why) });
    }
    let step = ["prepare", "build"].into_iter().find_map(|name| {
        terminated("initContainerStatuses", name).filter(|state| !state.is_null()).map(|state| (name, state))
    });
    if let Some((name, prepare)) = step {
        if prepare["reason"] == "OOMKilled" {
            let end = PreparationEnd {
                code: 137,
                out_of_memory: true,
                document: Vec::new(),
                document_cut: false,
                progress: String::new(),
            };
            return Ok(Made { end, closure: None, built: None });
        }
        if prepare["exitCode"].as_i64().is_some_and(|code| code != 0) {
            return Err(later(format!(
                "its {name} step ended with status {}: {}",
                prepare["exitCode"],
                said(&prepare)
            )));
        }
    }
    let pack = terminated("containerStatuses", "pack").unwrap_or_default();
    Err(later(format!("its result was not delivered: {}", said(&pack))))
}

/// Streams an archive into the store, verified by this agent's own reader as it passes, its `closure.json` read
/// on the way. `declared` is what its head said it holds.
pub(super) async fn stream_into_store(
    store: &Rc<ClosureStore>,
    digest: &str,
    declared: Option<u64>,
    source: &mut impl Chunks,
) -> Result<(UnpackResult, Vec<u8>), PreparationFailure> {
    let (mut sender, body) = Body::channel(declared);
    let put = {
        let (store, digest) = (Rc::clone(store), digest.to_owned());
        tokio::task::spawn_local(async move { store.put(&digest, body).await })
    };
    let options = UnpackOptions { expected_digest: digest.to_owned(), links: true, bounds: None };
    let mut reader = ArchiveReader::<Sha2Sha256>::new(options);
    let (mut held, mut closure_json, mut capturing) = (0u64, Vec::new(), false);
    let most = declared.unwrap_or(CLOSURE_BYTES).min(CLOSURE_BYTES);
    let looped: Result<(), String> = async {
        while let Some(chunk) = source.next_chunk().await? {
            held += chunk.len() as u64;
            if held > most {
                return Err(format!("the closure is larger than {most} bytes"));
            }
            super::closure_store::feed(&mut reader, &chunk, |event| match event {
                ArchiveEvent::File { path, .. } => capturing = path == "closure.json",
                ArchiveEvent::Data(data) if capturing && closure_json.len() as u64 <= CLOSURE_DOCUMENT_BYTES => {
                    closure_json.extend_from_slice(data)
                }
                ArchiveEvent::FileEnd => capturing = false,
                _ => {}
            })?;
            if !sender.send(chunk).await {
                return Err("the closure store took no more of it".to_owned());
            }
        }
        if declared.is_some_and(|declared| declared != held) {
            return Err("the closure is shorter than its head says".to_owned());
        }
        Ok(())
    }
    .await;
    let read = looped.and_then(|()| reader.finish().map_err(|error| error.message));
    let unpacked = match read {
        Ok(unpacked) => {
            sender.finish().await;
            unpacked
        }
        Err(why) => {
            sender.fail(std::io::Error::other(why.clone())).await;
            // The store never keeps what failed on the way; its own answer adds nothing to why.
            if let Ok(Err(StoreError::Unavailable(store))) = put.await {
                tracing::info!(why = store, "the closure store saw the refused closure end");
            }
            return Err(refused(format!("the closure it made: {why}")));
        }
    };
    match put.await {
        Ok(Ok(())) => Ok((unpacked, closure_json)),
        Ok(Err(StoreError::Refused(why))) => Err(refused(format!("the closure store refuses it: {why}"))),
        Ok(Err(StoreError::Unavailable(why))) => Err(later(why)),
        Err(error) => Err(later(format!("the closure was not stored: {error}"))),
    }
}

/// Streams the application archive a build wrote to the control plane under the fencing token, verified by this
/// agent's own reader as it passes: a body the reader refuses is cut off, so the control plane keeps none of it.
/// `archive` is what the result's head says it holds.
async fn stream_build(
    control_plane: &ControlPlane,
    item: &PresentPreparation,
    archive: &ArchiveHead,
    source: &mut impl Chunks,
) -> Result<StoredClosure, PreparationFailure> {
    let most = APPLICATION_BOUNDS.max_compressed_bytes;
    if archive.bytes > most {
        return Err(refused(format!("the archive it made is larger than {most} bytes")));
    }
    if hex_of(&archive.digest).is_none() {
        return Err(refused("the archive it made names no digest"));
    }
    let (mut sender, body) = Body::channel(Some(archive.bytes));
    let options = UnpackOptions { expected_digest: archive.digest.clone(), links: false, bounds: None };
    let mut reader = ArchiveReader::<Sha2Sha256>::new(options);
    let feeding = async {
        let mut held = 0u64;
        let read: Result<(), String> = async {
            while let Some(chunk) = source.next_chunk().await? {
                held += chunk.len() as u64;
                if held > archive.bytes {
                    return Err(format!("the archive is larger than its head says, {} bytes", archive.bytes));
                }
                super::closure_store::feed(&mut reader, &chunk, |_| {})?;
                if !sender.send(chunk).await {
                    return Err("the control plane took no more of it".to_owned());
                }
            }
            match held == archive.bytes {
                true => Ok(()),
                false => Err("the archive is shorter than its head says".to_owned()),
            }
        }
        .await;
        match read.and_then(|()| reader.finish().map_err(|error| error.message)) {
            Ok(unpacked) => {
                sender.finish().await;
                Ok(unpacked)
            }
            Err(why) => {
                sender.fail(std::io::Error::other(why.clone())).await;
                Err(why)
            }
        }
    };
    let put = control_plane.store_build(&item.key, item.fencing_token, &archive.digest, body);
    let (read, put) = tokio::join!(feeding, put);
    let unpacked = read.map_err(|why| refused(format!("the archive it made: {why}")))?;
    let stored = match put {
        Ok(stored) => stored,
        Err(error) if error.again().is_some() => return Err(later(error.to_string())),
        Err(error) => return Err(not_stored(&error)),
    };
    Ok(StoredClosure {
        key: stored.key,
        digest: stored.digest,
        bytes: unpacked.compressed_bytes,
        unpacked_bytes: unpacked.unpacked_bytes,
        files: unpacked.entries,
    })
}

/// Stores a prepared closure at the control plane from the closure store, with the fencing token, whole again
/// after each time it was cut off; the first one stored is the key's, whoever made it, and one another agent
/// stored first is fetched into the store.
pub async fn upload(
    store: &Rc<ClosureStore>,
    control_plane: &ControlPlane,
    item: &PresentPreparation,
    made: &InStore,
) -> Result<StoredClosure, PreparationFailure> {
    let mut backoff = Backoff::default();
    let mut tries = 0;
    let stored = loop {
        let body = store.read(&made.digest, 0).await.map_err(|error| later(error.to_string()))?;
        let sent =
            control_plane.store_closure(&item.key, Some(item.fencing_token), &made.digest, Body::streamed(body)).await;
        let error = match sent {
            Ok(stored) => break stored,
            Err(error) => error,
        };
        tries += 1;
        match error.again() {
            Some(pause) if tries < TRANSFER_TRIES => sleep(backoff.next(pause)).await,
            Some(_) => return Err(later(error.to_string())),
            None => return Err(not_stored(&error)),
        }
    };
    let of = |unpacked: &UnpackResult| StoredClosure {
        key: stored.key.clone(),
        digest: stored.digest.clone(),
        bytes: unpacked.compressed_bytes,
        unpacked_bytes: unpacked.unpacked_bytes,
        files: unpacked.entries,
    };
    if stored.digest == made.digest {
        return Ok(of(&made.unpacked));
    }
    let transfer = control_plane.closure(&stored.key, 0).await.map_err(|error| later(error.to_string()))?;
    let mut body = transfer.body;
    let (unpacked, _) = stream_into_store(store, &stored.digest, None, &mut body).await?;
    Ok(of(&unpacked))
}

fn not_stored(error: &CallError) -> PreparationFailure {
    match error.code() {
        // Another agent has the work now, or nobody wants it.
        Some("version_mismatch" | "not_found") => later(error.to_string()),
        _ => failure("The prepared version was not stored.", error.to_string(), false),
    }
}

#[cfg(test)]
#[path = "preparation_tests.rs"]
pub(super) mod tests;
