//! The kubernetes driver's `Replacement`: an agent in a cluster moves to its next release by moving its own
//! Deployment (`<helm release>`, found through its pod's ReplicaSet), and nothing else. It sets container `agent`'s
//! image to `<repository of its own image>@<the release's signed index digest>` and the pod template's
//! annotations `deploy.telo.run/image` and `deploy.telo.run/release`, which the new pod reads its image back from.
//! The chart's rollout (`maxSurge: 1`, `maxUnavailable: 0`) starts the next release beside this one, ready while it
//! waits for the Lease, then ends this one, whose Lease it takes. While the next release's pod is not ready, what its
//! kubelet says of it (`ImagePullBackOff`, …) is what the update waits on; once the update gives up, the image and
//! annotations are put back — by the digest its own pod runs (`status.containerStatuses[agent].imageID`), since the
//! chart may have installed it by tag and its confinement admits only a digest. After a teardown the agent waits to be removed: its Deployment is the chart's, and
//! `helm uninstall` removes it. No Node twin.

use std::cell::RefCell;
use std::path::Path;
use std::rc::Rc;

use serde_json::{json, Value};

use super::api::{Cluster, Resource};
use super::driver::repository_of;
use super::{IMAGE_ANNOTATION, RELEASE_ANNOTATION};
use crate::driver::{Replacement, Session, Successor};
use crate::Work;

/// The agent's container in its own pod.
pub const CONTAINER: &str = "agent";
const NOT_HERE: &str = "a cluster's agent is replaced by its Deployment's rollout, never by a successor it starts itself";

pub struct ClusterReplacement {
    cluster: Rc<Cluster>,
    /// The agent's own namespace, pod and image, as its pod's annotation names it.
    namespace: String,
    pod: String,
    image: String,
    /// That image by the digest its pod runs, read once: what a failed update puts back.
    by_digest: RefCell<Option<String>>,
    deployment: RefCell<Option<String>>,
}

/// The image of the next release: its signed index, in the repository the agent's own image is pulled from.
pub fn next_image(own: &str, index: &str) -> Result<String, String> {
    let hex = index.strip_prefix("sha256:").unwrap_or_default();
    if hex.len() != 64 || !hex.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)) {
        return Err(format!("the release names {index:?} as the agent's image, which is no sha256 digest"));
    }
    Ok(format!("{}@{index}", repository_of(own)))
}

/// `own` by the digest a container runs, from its status's `imageID` (`docker.io/acme/telo-agent@sha256:…`,
/// `docker-pullable://…@sha256:…`), in the repository `own` names: what the confinement admits as the agent's image.
pub fn by_digest(own: &str, image_id: &str) -> Result<String, String> {
    let digest = match own.split_once('@') {
        Some((_, digest)) => digest,
        None => image_id.rsplit_once('@').map_or("", |(_, digest)| digest),
    };
    let hex = digest.strip_prefix("sha256:").unwrap_or_default();
    if hex.len() != 64 || !hex.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)) {
        return Err(format!(
            "the agent's pod runs {own}, and its container runtime names no digest of it (imageID {image_id:?}), so a \
             failed update could not be put back: install the chart with image.digest set"
        ));
    }
    Ok(format!("{}@{digest}", repository_of(own)))
}

/// What is applied of the Deployment: the image and the two annotations, nothing else.
pub fn moved(namespace: &str, deployment: &str, image: &str, release: &str) -> Value {
    json!({
        "apiVersion": "apps/v1", "kind": "Deployment",
        "metadata": { "name": deployment, "namespace": namespace },
        "spec": { "template": {
            "metadata": { "annotations": { IMAGE_ANNOTATION: image, RELEASE_ANNOTATION: release } },
            "spec": { "containers": [{ "name": CONTAINER, "image": image }] },
        } },
    })
}

/// The owner of `kind` an object names.
fn owner<'a>(object: &'a Value, kind: &str) -> Option<&'a str> {
    let owners = object["metadata"]["ownerReferences"].as_array()?;
    owners.iter().find(|owner| owner["kind"] == kind).and_then(|owner| owner["name"].as_str())
}

/// The image the Deployment's pods are to run.
fn wanted_image(deployment: &Value) -> Option<&str> {
    let containers = deployment["spec"]["template"]["spec"]["containers"].as_array()?;
    containers.iter().find(|container| container["name"] == CONTAINER).and_then(|container| container["image"].as_str())
}

/// How the next release's pods stand: whether the rollout goes on (it did not exceed its deadline), and what
/// is said of it — the first of its pods that is ready, or what keeps the first that is not.
fn rollout(deployment: &Value, pods: &[Value], image: &str) -> (bool, String) {
    let next: Vec<&Value> = pods.iter().filter(|pod| pod["metadata"]["annotations"][IMAGE_ANNOTATION] == image).collect();
    let ready = |pod: &&&Value| {
        let conditions = pod["status"]["conditions"].as_array().cloned().unwrap_or_default();
        conditions.iter().any(|condition| condition["type"] == "Ready" && condition["status"] == "True")
    };
    if let Some(pod) = next.iter().find(ready) {
        let name = pod["metadata"]["name"].as_str().unwrap_or_default();
        return (true, format!("the next release's pod {name} is ready"));
    }
    let deadline = deployment["status"]["conditions"].as_array().into_iter().flatten().any(|condition| {
        condition["type"] == "Progressing" && condition["reason"] == "ProgressDeadlineExceeded"
    });
    let said = match next.first() {
        None => "the next release's pod is not made yet".to_owned(),
        Some(pod) => {
            let name = pod["metadata"]["name"].as_str().unwrap_or_default();
            let statuses = pod["status"]["containerStatuses"].as_array().cloned().unwrap_or_default();
            let state = statuses.iter().find(|status| status["name"] == CONTAINER).map(|status| status["state"].clone());
            let state = state.unwrap_or_default();
            match (state["waiting"].is_object(), state["terminated"].is_object()) {
                (true, _) => {
                    let waiting = &state["waiting"];
                    let reason = waiting["reason"].as_str().unwrap_or("waiting");
                    match waiting["message"].as_str().filter(|message| !message.is_empty()) {
                        Some(message) => format!("the next release's pod {name} waits: {reason} ({message})"),
                        None => format!("the next release's pod {name} waits: {reason}"),
                    }
                }
                (false, true) => {
                    let ended = &state["terminated"];
                    let reason = ended["reason"].as_str().unwrap_or("ended");
                    format!("the next release's pod {name} ended: {reason}, status {}", ended["exitCode"])
                }
                (false, false) => format!("the next release's pod {name} is not ready yet"),
            }
        }
    };
    (!deadline, said)
}

impl ClusterReplacement {
    pub fn new(cluster: Rc<Cluster>, namespace: &str, pod: &str, image: &str) -> Self {
        Self {
            cluster,
            namespace: namespace.to_owned(),
            pod: pod.to_owned(),
            image: image.to_owned(),
            by_digest: RefCell::default(),
            deployment: RefCell::default(),
        }
    }

    /// The agent's own image by the digest its pod runs.
    async fn own_by_digest(&self) -> Result<String, String> {
        if let Some(image) = self.by_digest.borrow().clone() {
            return Ok(image);
        }
        let pod = self.cluster.read(&Resource::pods(), Some(&self.namespace), &self.pod).await;
        let pod = pod.map_err(|error| format!("the agent's pod {} cannot be read: {}", self.pod, error.why()))?;
        let pod = pod.ok_or_else(|| format!("the agent's pod {} of {} is not there", self.pod, self.namespace))?;
        let statuses = pod["status"]["containerStatuses"].as_array().cloned().unwrap_or_default();
        let status = statuses.iter().find(|status| status["name"] == CONTAINER);
        let image_id = status.and_then(|status| status["imageID"].as_str()).unwrap_or_default();
        let image = by_digest(&self.image, image_id)?;
        *self.by_digest.borrow_mut() = Some(image.clone());
        Ok(image)
    }

    /// The Deployment this pod is of: the owner of its ReplicaSet.
    async fn deployment(&self) -> Result<String, String> {
        if let Some(name) = self.deployment.borrow().clone() {
            return Ok(name);
        }
        let read = |resource: Resource, name: String| async move {
            let read = self.cluster.read(&resource, Some(&self.namespace), &name).await;
            let read = read.map_err(|error| format!("{} {name} cannot be read: {}", resource.kind, error.why()))?;
            read.ok_or_else(|| format!("{} {name} of {} is not there", resource.kind, self.namespace))
        };
        let pod = read(Resource::pods(), self.pod.clone()).await?;
        let replica_set = owner(&pod, "ReplicaSet").ok_or_else(|| format!("the agent's pod {} is of no ReplicaSet", self.pod))?;
        let replica_set = read(Resource::replica_sets(), replica_set.to_owned()).await?;
        let name = owner(&replica_set, "Deployment").ok_or_else(|| format!("the agent's pod {} is of no Deployment", self.pod))?;
        *self.deployment.borrow_mut() = Some(name.to_owned());
        Ok(name.to_owned())
    }

    async fn read_deployment(&self) -> Result<(String, Value), String> {
        let name = self.deployment().await?;
        let read = self.cluster.read(&Resource::deployments(), Some(&self.namespace), &name).await;
        let read = read.map_err(|error| format!("Deployment {name} cannot be read: {}", error.why()))?;
        let deployment = read.ok_or_else(|| format!("Deployment {name} of {} is not there", self.namespace))?;
        Ok((name, deployment))
    }

    async fn apply(&self, deployment: &str, image: &str, release: &str) -> Result<(), String> {
        let object = moved(&self.namespace, deployment, image, release);
        let applied = self.cluster.apply(&Resource::deployments(), &object).await;
        applied.map(drop).map_err(|error| format!("Deployment {deployment} cannot be moved to {image}: {}", error.why()))
    }
}

impl Replacement for ClusterReplacement {
    fn start_successor<'a>(&'a self, _: &'a Session, successor: &'a Successor) -> Work<'a, Result<(), String>> {
        Box::pin(async move {
            let index = successor.index.as_deref().ok_or("its release names no image index of the agent's")?;
            let image = next_image(&self.image, index)?;
            // Known before anything moves: what puts it back.
            self.own_by_digest().await?;
            let deployment = self.deployment().await?;
            self.apply(&deployment, &image, &successor.version).await
        })
    }

    fn successor(&self) -> Work<'_, Result<Option<(bool, String)>, String>> {
        Box::pin(async move {
            let (name, deployment) = self.read_deployment().await?;
            let Some(image) = wanted_image(&deployment).filter(|image| *image != self.image) else { return Ok(None) };
            // A Deployment put back by an earlier run of this pod names its image by digest.
            if *image == self.own_by_digest().await? {
                return Ok(None);
            }
            let labels = deployment["spec"]["selector"]["matchLabels"].as_object().cloned().unwrap_or_default();
            let selector: Vec<String> =
                labels.iter().map(|(key, value)| format!("{key}={}", value.as_str().unwrap_or_default())).collect();
            let pods = self.cluster.list(&Resource::pods(), Some(&self.namespace), &selector.join(",")).await;
            let pods = pods.map_err(|error| format!("the pods of Deployment {name} cannot be listed: {}", error.why()))?;
            let (going_on, said) = rollout(&deployment, &pods.items, image);
            Ok(Some((going_on, said)))
        })
    }

    fn remove_successor(&self) -> Work<'_, Result<(), String>> {
        Box::pin(async move {
            let (name, deployment) = self.read_deployment().await?;
            let own = self.own_by_digest().await?;
            if wanted_image(&deployment).is_some_and(|image| image == self.image || image == own) {
                return Ok(());
            }
            self.apply(&name, &own, crate::version()).await
        })
    }

    fn runs<'a>(&'a self, _: &'a str) -> Work<'a, Result<Option<bool>, String>> {
        Box::pin(std::future::ready(Err(NOT_HERE.to_owned())))
    }

    fn persist<'a>(&'a self, _: Option<&'a str>) -> Work<'a, Result<(), String>> {
        Box::pin(std::future::ready(Err(NOT_HERE.to_owned())))
    }

    fn stop<'a>(&'a self, _: &'a str) -> Work<'a, Result<(), String>> {
        Box::pin(std::future::ready(Err(NOT_HERE.to_owned())))
    }

    fn start<'a>(&'a self, _: &'a str) -> Work<'a, Result<(), String>> {
        Box::pin(std::future::ready(Err(NOT_HERE.to_owned())))
    }

    fn take_place<'a>(&'a self, _: &'a str, _: &'a str) -> Work<'a, Result<(), String>> {
        Box::pin(std::future::ready(Err(NOT_HERE.to_owned())))
    }

    fn remove_itself<'a>(&'a self, _: &'a Path, _: bool) -> Work<'a, Result<(), String>> {
        Box::pin(async move {
            tracing::info!(
                namespace = self.namespace,
                "everything the agent made is removed; its Deployment is its chart's: `helm uninstall` removes it"
            );
            std::future::pending().await
        })
    }
}

#[cfg(test)]
#[path = "replacement_tests.rs"]
mod tests;
