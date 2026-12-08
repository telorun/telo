//! What a session is in a cluster: its namespace `<prefix>-session-<id>` (`restricted`, role `session`), the claim
//! `storage` its workspace and its runs' state are kept on, its NetworkPolicies, the pull Secrets its images need,
//! and its pods — `front` (the session supervisor's front, in the agent's image) and a slot pod per app
//! (`app-<name>`) and for the session agent (`agent`), each the supervisor's slot role in its runtime's image on
//! the claim's node; a session's containers are pods of it too (`session_containers.rs`). Pods are bare and never
//! restarted: the agent alone makes one anew. Pure. No Node twin.

use serde_json::{json, Map, Value};
use telo_sessions::front::config as front_config;
use telo_sessions::slot::supervisor_config as slot_config;

use super::api::Resource;
use super::closure_objects::{agent_peer, AgentPlace};
use super::objects::{copies, dns, namespace, outside, restricted_container, CopiedSecret};
use super::settings::Settings;
use super::{MACHINE_LABEL, ROLE_LABEL};
use crate::bounds::{FRONT_CONTROL_PORT, FRONT_PORT, SESSION_STOP_SECONDS, SLOT_PORTS};
use crate::machine::instances::{SESSION_STATE_AT, SESSION_WORKSPACE_AT};

/// The session a pod or namespace is of, by its id.
pub const SESSION_LABEL: &str = "deploy.telo.run/session";
/// The slot a slot pod is: `app-<name>` or `agent`.
pub const SLOT_LABEL: &str = "deploy.telo.run/slot";
/// The roles of a session's namespace and pods.
pub const SESSION_ROLE: &str = "session";
pub const FRONT_ROLE: &str = "session-front";
pub const SLOT_ROLE: &str = "session-slot";
pub const CONTAINER_ROLE: &str = "session-container";
/// The pods of the routing layer's session router, in `<prefix>-edge`.
pub const ROUTER_ROLE: &str = "router";
/// The front's pod and container.
pub const FRONT: &str = "front";
/// A slot pod's container.
pub const SLOT: &str = "slot";
/// The claim every pod of the session mounts.
pub const STORAGE: &str = "storage";
/// Where a slot pod has the supervisor its init container placed: the file the front's image holds.
pub const SUPERVISOR_AT: &str = "/runtime/supervisor";
const RUNTIME_DIRECTORY: &str = "/runtime";
const STORAGE_AT: &str = "/storage";
const STORAGE_SIZE: &str = "10Gi";
const WORKSPACE: &str = "workspace";
const STATE: &str = "state";
/// The hidden step of the agent's image that places the supervisor for a slot.
pub const PLACE_SUPERVISOR: &str = "place-supervisor";

/// What a session's objects are pruned by.
pub fn scope(id: &str) -> String {
    format!("session-{id}")
}

/// Where and as whom a session's pods run.
pub struct SessionPlace<'a> {
    pub settings: &'a Settings,
    pub machine: &'a str,
    pub session_id: &'a str,
    /// The uid and gid every process of the session runs as; the claim is the gid's.
    pub user: (u32, u32),
    /// The Secrets that pull the agent's and the runtime's images, copied into the session's namespace.
    pub pull_secrets: &'a [String],
    /// `sessions.storageClass` and `sessions.size`.
    pub storage_class: Option<&'a str>,
    pub size: Option<&'a str>,
}

impl SessionPlace<'_> {
    pub fn namespace(&self) -> String {
        self.settings.session_namespace(self.session_id)
    }
}

/// Memory and CPU of one pod.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Share {
    pub memory_mib: u64,
    pub cpu_millicores: u64,
}

/// The ports of a session's pods others reach: `routed`, what the routing layer's session router reaches them on
/// (the front's session port and every port its slots' runs listen on for a host); `probed`, the session agent's
/// port, which its front tries in the agent's slot.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SessionPorts {
    pub routed: Vec<u16>,
    pub probed: Vec<u16>,
}

/// The objects of a session that its pods need: the namespace, the claim, its policies and the pull Secrets.
pub fn session_objects(
    place: &SessionPlace,
    agent: &AgentPlace,
    copied: &[CopiedSecret],
    ports: &SessionPorts,
) -> Vec<(Resource, Value)> {
    let name = place.namespace();
    let mut objects = vec![
        (Resource::namespaces(), namespace(place.settings, &name, place.machine, SESSION_ROLE, None)),
        (Resource::persistent_volume_claims(), claim(place, &name)),
    ];
    objects.extend(policies(place.settings, &name, agent, ports).into_iter().map(|policy| (Resource::network_policies(), policy)));
    objects.extend(copies(&name, copied));
    objects
}

/// What a session's namespace keeps, each kind watched there.
pub fn session_kinds() -> Vec<Resource> {
    vec![Resource::persistent_volume_claims(), Resource::network_policies(), Resource::secrets()]
}

/// The claim `storage`: one node's at a time, of `sessions.storageClass` (else the default class) and `sessions.size`.
fn claim(place: &SessionPlace, namespace: &str) -> Value {
    let (class, size) = (place.storage_class, place.size);
    let mut claim = json!({
        "apiVersion": "v1", "kind": "PersistentVolumeClaim",
        "metadata": { "name": STORAGE, "namespace": namespace },
        "spec": {
            "accessModes": ["ReadWriteOnce"],
            "resources": { "requests": { "storage": size.unwrap_or(STORAGE_SIZE) } },
        },
    });
    if let Some(class) = class {
        claim["spec"]["storageClassName"] = json!(class);
    }
    claim
}

fn policy(namespace: &str, name: &str, spec: Value) -> Value {
    json!({
        "apiVersion": "networking.k8s.io/v1", "kind": "NetworkPolicy",
        "metadata": { "name": name, "namespace": namespace },
        "spec": spec,
    })
}

fn of_role(role: &str) -> Value {
    json!({ "podSelector": { "matchLabels": { ROLE_LABEL: role } } })
}

fn slot_ports() -> Value {
    json!([{ "protocol": "TCP", "port": SLOT_PORTS.start(), "endPort": SLOT_PORTS.end() }])
}

/// The slots of the session's apps, never its session agent's.
fn app_slots() -> Value {
    json!({ "matchExpressions": [
        { "key": ROLE_LABEL, "operator": "In", "values": [SLOT_ROLE] },
        { "key": SLOT_LABEL, "operator": "NotIn", "values": [crate::sessions::AGENT_SLOT] },
    ] })
}

/// The session agent's slot.
fn agent_slot() -> Value {
    json!({ "podSelector": { "matchLabels": { ROLE_LABEL: SLOT_ROLE, SLOT_LABEL: crate::sessions::AGENT_SLOT } } })
}

/// Nothing in or out but what follows. The front: the agent's control connection in, its slots' listeners out, and
/// the session agent's port out (`probed`), which `agent` lets in from it alone.
/// The slots: their front in, the cluster's DNS and any address but link-local ones and `network.egressExcept`
/// out. `engine`: the apps' slots out to the agent's relay, where their session's container engine is served, and
/// to the session's containers. `containers`: the apps' slots in, the cluster's DNS and the same addresses out.
/// `routed`: the session router's pods in, on the routed ports alone.
fn policies(settings: &Settings, namespace: &str, agent: &AgentPlace, session_ports: &SessionPorts) -> Vec<Value> {
    let policy = |name: &str, spec: Value| policy(namespace, name, spec);
    let probed: Vec<Value> = session_ports.probed.iter().map(|port| json!({ "protocol": "TCP", "port": port })).collect();
    let mut front_out = vec![json!({ "to": [of_role(SLOT_ROLE)], "ports": slot_ports() })];
    // An empty list of ports would be every port: none is said where there is no agent.
    if !probed.is_empty() {
        front_out.push(json!({ "to": [agent_slot()], "ports": probed }));
    }
    let mut policies = vec![
        policy("deny-all", json!({ "podSelector": {}, "policyTypes": ["Ingress", "Egress"] })),
        policy(
            FRONT,
            json!({
                "podSelector": { "matchLabels": { ROLE_LABEL: FRONT_ROLE } },
                "policyTypes": ["Ingress", "Egress"],
                "ingress": [{ "from": [agent_peer(agent)], "ports": [{ "protocol": "TCP", "port": FRONT_CONTROL_PORT }] }],
                "egress": front_out,
            }),
        ),
        policy(
            "slots",
            json!({
                "podSelector": { "matchLabels": { ROLE_LABEL: SLOT_ROLE } },
                "policyTypes": ["Ingress", "Egress"],
                "ingress": [{ "from": [of_role(FRONT_ROLE)], "ports": slot_ports() }],
                "egress": [dns(), { "to": outside(settings) }],
            }),
        ),
        policy(
            "engine",
            json!({
                "podSelector": app_slots(),
                "policyTypes": ["Egress"],
                "egress": [
                    { "to": [agent_peer(agent)], "ports": [{ "protocol": "TCP", "port": agent.relay_port }] },
                    { "to": [of_role(CONTAINER_ROLE)] },
                ],
            }),
        ),
        policy(
            "containers",
            json!({
                "podSelector": { "matchLabels": { ROLE_LABEL: CONTAINER_ROLE } },
                "policyTypes": ["Ingress", "Egress"],
                "ingress": [{ "from": [{ "podSelector": app_slots() }] }],
                "egress": [dns(), { "to": outside(settings) }],
            }),
        ),
    ];
    if !probed.is_empty() {
        policies.push(policy(
            "agent",
            json!({
                "podSelector": agent_slot()["podSelector"],
                "policyTypes": ["Ingress"],
                "ingress": [{ "from": [of_role(FRONT_ROLE)], "ports": probed }],
            }),
        ));
    }
    let mut ports: Vec<u16> = [FRONT_PORT].into_iter().chain(session_ports.routed.iter().copied()).collect();
    ports.sort_unstable();
    ports.dedup();
    let ports: Vec<Value> = ports.iter().map(|port| json!({ "protocol": "TCP", "port": port })).collect();
    let router = json!({
        "namespaceSelector": { "matchLabels": { "kubernetes.io/metadata.name": settings.edge_namespace() } },
        "podSelector": { "matchLabels": { ROLE_LABEL: ROUTER_ROLE } },
    });
    policies.push(policy(
        "routed",
        json!({
            "podSelector": { "matchExpressions": [{ "key": ROLE_LABEL, "operator": "In", "values": [FRONT_ROLE, SLOT_ROLE] }] },
            "policyTypes": ["Ingress"],
            "ingress": [{ "from": [router], "ports": ports }],
        }),
    ));
    policies
}

/// What every pod of the session is: no account token, as the session's user, the claim its gid's, placed where
/// `instances.*` says, pulled with the session's copies, never restarted.
pub fn pod_spec(place: &SessionPlace, mut spec: Map<String, Value>) -> Value {
    let (uid, gid) = place.user;
    let placement = &place.settings.instances;
    let mut node_selector = Map::new();
    node_selector.insert("kubernetes.io/os".to_owned(), json!("linux"));
    if let Some(architecture) = &placement.architecture {
        node_selector.insert("kubernetes.io/arch".to_owned(), json!(architecture));
    }
    node_selector.extend(placement.node_selector.iter().map(|(key, value)| (key.clone(), json!(value))));
    spec.insert("restartPolicy".to_owned(), json!("Never"));
    spec.insert("automountServiceAccountToken".to_owned(), json!(false));
    spec.insert("enableServiceLinks".to_owned(), json!(false));
    spec.insert("terminationGracePeriodSeconds".to_owned(), json!(SESSION_STOP_SECONDS));
    spec.insert(
        "securityContext".to_owned(),
        json!({
            "runAsNonRoot": true,
            "runAsUser": uid,
            "runAsGroup": gid,
            "fsGroup": gid,
            "fsGroupChangePolicy": "OnRootMismatch",
            "seccompProfile": { "type": "RuntimeDefault" },
        }),
    );
    spec.insert("nodeSelector".to_owned(), Value::Object(node_selector));
    if !placement.tolerations.is_empty() {
        spec.insert("tolerations".to_owned(), json!(placement.tolerations));
    }
    if let Some(class) = &placement.runtime_class_name {
        spec.insert("runtimeClassName".to_owned(), json!(class));
    }
    if !place.pull_secrets.is_empty() {
        let secrets: Vec<Value> = place.pull_secrets.iter().map(|name| json!({ "name": name })).collect();
        spec.insert("imagePullSecrets".to_owned(), json!(secrets));
    }
    Value::Object(spec)
}

fn variables(pairs: &[(&str, String)]) -> Value {
    pairs.iter().map(|(name, value)| json!({ "name": name, "value": value })).collect()
}

/// The front's pod.
pub struct FrontPod<'a> {
    /// The agent's image, by digest: it is the session supervisor, and the image every slot of this front places
    /// its supervisor from.
    pub image: &'a str,
    pub token: &'a str,
    pub created_at: &'a str,
    pub share: Share,
}

/// The pod `front`: the session supervisor's front, its session origin and control listener on every address of
/// the pod, the workspace below the claim. An init container makes the claim's `workspace` and `state` as the
/// session's user first: a directory the kubelet made for a `subPath` would be root's.
pub fn front_pod(place: &SessionPlace, front: &FrontPod) -> Value {
    let namespace = place.namespace();
    let environment = [
        (front_config::LISTEN_VARIABLE, format!(":{FRONT_PORT}")),
        (front_config::CONTROL_LISTEN_VARIABLE, format!(":{FRONT_CONTROL_PORT}")),
        (front_config::TOKEN_VARIABLE, front.token.to_owned()),
        (front_config::CREATED_AT_VARIABLE, front.created_at.to_owned()),
    ];
    let arguments = json!(["supervisor", "front", "--workspace", SESSION_WORKSPACE_AT]);
    let mut container = restricted_container(FRONT, front.image, front.share.memory_mib, front.share.cpu_millicores, arguments);
    container["env"] = variables(&environment);
    container["workingDir"] = json!(SESSION_WORKSPACE_AT);
    container["ports"] = json!([
        { "name": "session", "containerPort": FRONT_PORT, "protocol": "TCP" },
        { "name": "control", "containerPort": FRONT_CONTROL_PORT, "protocol": "TCP" },
    ]);
    container["volumeMounts"] = json!([
        { "name": STORAGE, "mountPath": SESSION_WORKSPACE_AT, "subPath": WORKSPACE },
        { "name": "tmp", "mountPath": "/tmp" },
    ]);
    let directories = [format!("{STORAGE_AT}/{WORKSPACE}"), format!("{STORAGE_AT}/{STATE}")];
    let arguments = json!(["directories", directories[0], directories[1]]);
    let mut init = restricted_container("directories", front.image, 32, 50, arguments);
    init["volumeMounts"] = json!([{ "name": STORAGE, "mountPath": STORAGE_AT }]);
    let mut spec = Map::new();
    spec.insert("initContainers".to_owned(), json!([init]));
    spec.insert("containers".to_owned(), json!([container]));
    spec.insert(
        "volumes".to_owned(),
        json!([
            { "name": STORAGE, "persistentVolumeClaim": { "claimName": STORAGE } },
            { "name": "tmp", "emptyDir": {} },
        ]),
    );
    json!({
        "apiVersion": "v1", "kind": "Pod",
        "metadata": {
            "name": FRONT,
            "namespace": namespace,
            "labels": { MACHINE_LABEL: place.machine, SESSION_LABEL: place.session_id, ROLE_LABEL: FRONT_ROLE },
        },
        "spec": pod_spec(place, spec),
    })
}

/// A slot pod.
pub struct SlotPod<'a> {
    /// `app-<name>` or `agent`: the pod's name and its slot label.
    pub name: &'a str,
    /// Its runtime's image, which its runs run in.
    pub runtime_image: &'a str,
    /// The image its front was made with, which its supervisor is placed from.
    pub supervisor_image: &'a str,
    pub port: u16,
    pub token: &'a str,
    pub share: Share,
}

/// A slot pod: the supervisor's slot role in its runtime's image, listening on `port` of every address for its
/// front alone, as the session's user, with the session's workspace and state, on the front's node — the claim is
/// one node's. Its init container places the supervisor of the front's image at `/runtime/supervisor`, so it speaks
/// what the front speaks.
pub fn slot_pod(place: &SessionPlace, slot: &SlotPod) -> Value {
    let namespace = place.namespace();
    let environment = [
        (slot_config::LISTEN_VARIABLE, format!(":{}", slot.port)),
        (slot_config::TOKEN_VARIABLE, slot.token.to_owned()),
    ];
    let quantities = json!({ "cpu": format!("{}m", slot.share.cpu_millicores), "memory": format!("{}Mi", slot.share.memory_mib) });
    let container = json!({
        "name": SLOT,
        "image": slot.runtime_image,
        "command": [SUPERVISOR_AT],
        "args": ["supervisor", "--workspace", SESSION_WORKSPACE_AT],
        "env": variables(&environment),
        "workingDir": SESSION_WORKSPACE_AT,
        "ports": [{ "name": "slot", "containerPort": slot.port, "protocol": "TCP" }],
        "resources": { "requests": quantities, "limits": quantities },
        "securityContext": {
            "allowPrivilegeEscalation": false,
            "runAsNonRoot": true,
            "capabilities": { "drop": ["ALL"] },
        },
        "volumeMounts": [
            { "name": "runtime", "mountPath": RUNTIME_DIRECTORY, "readOnly": true },
            { "name": STORAGE, "mountPath": SESSION_WORKSPACE_AT, "subPath": WORKSPACE },
            { "name": STORAGE, "mountPath": SESSION_STATE_AT, "subPath": STATE },
        ],
    });
    let arguments = json!([PLACE_SUPERVISOR, "--into", SUPERVISOR_AT]);
    let mut init = restricted_container("supervisor", slot.supervisor_image, 32, 50, arguments);
    init["volumeMounts"] = json!([{ "name": "runtime", "mountPath": RUNTIME_DIRECTORY }]);
    let mut spec = Map::new();
    spec.insert("initContainers".to_owned(), json!([init]));
    spec.insert("containers".to_owned(), json!([container]));
    spec.insert(
        "volumes".to_owned(),
        json!([
            { "name": "runtime", "emptyDir": {} },
            { "name": STORAGE, "persistentVolumeClaim": { "claimName": STORAGE } },
        ]),
    );
    spec.insert(
        "affinity".to_owned(),
        json!({ "podAffinity": { "requiredDuringSchedulingIgnoredDuringExecution": [{
            "labelSelector": { "matchLabels": { SESSION_LABEL: place.session_id, ROLE_LABEL: FRONT_ROLE } },
            "topologyKey": "kubernetes.io/hostname",
        }] } }),
    );
    json!({
        "apiVersion": "v1", "kind": "Pod",
        "metadata": {
            "name": slot.name,
            "namespace": namespace,
            "labels": {
                MACHINE_LABEL: place.machine,
                SESSION_LABEL: place.session_id,
                ROLE_LABEL: SLOT_ROLE,
                SLOT_LABEL: slot.name,
            },
        },
        "spec": pod_spec(place, spec),
    })
}

/// A variable of a pod's first container of `name`, as its spec gives it.
pub fn variable<'a>(pod: &'a Value, container: &str, name: &str) -> Option<&'a str> {
    let containers = pod["spec"]["containers"].as_array()?;
    let container = containers.iter().find(|of| of["name"] == container)?;
    let found = container["env"].as_array()?.iter().find(|variable| variable["name"] == name)?;
    found["value"].as_str()
}

/// The image of a pod's container `name`, of its init containers where `init`.
pub fn image_of<'a>(pod: &'a Value, name: &str, init: bool) -> Option<&'a str> {
    let list = if init { "initContainers" } else { "containers" };
    pod["spec"][list].as_array()?.iter().find(|of| of["name"] == name)?["image"].as_str()
}

/// The port a slot pod's supervisor listens on, as its spec says.
pub fn slot_port(pod: &Value) -> Option<u16> {
    variable(pod, SLOT, slot_config::LISTEN_VARIABLE)?.rsplit_once(':')?.1.parse().ok()
}

/// Its share, as its first container asks it.
pub fn share_of(pod: &Value, container: &str) -> Option<Share> {
    let containers = pod["spec"]["containers"].as_array()?;
    let requests = &containers.iter().find(|of| of["name"] == container)?["resources"]["requests"];
    let memory_mib = requests["memory"].as_str()?.strip_suffix("Mi")?.parse().ok()?;
    let cpu_millicores = requests["cpu"].as_str()?.strip_suffix('m')?.parse().ok()?;
    Some(Share { memory_mib, cpu_millicores })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings() -> Settings {
        let config = crate::config::Config::load(Some("kubernetes: { instances: { architecture: arm64 } }")).unwrap();
        Settings::of(&config).unwrap()
    }

    #[test]
    fn a_slot_is_on_its_front_s_node_and_places_the_front_s_supervisor() {
        let settings = settings();
        let place = SessionPlace {
            settings: &settings,
            machine: "m1",
            session_id: "k3x9q2",
            user: (1000, 1000),
            pull_secrets: &[],
            storage_class: Some("fast"),
            size: Some("4Gi"),
        };
        let slot = SlotPod {
            name: "app-shop",
            runtime_image: "ghcr.io/telorun/telo@sha256:1",
            supervisor_image: "ghcr.io/telorun/telo-agent@sha256:9",
            port: 61_100,
            token: "t",
            share: Share { memory_mib: 640, cpu_millicores: 250 },
        };
        let pod = slot_pod(&place, &slot);
        assert_eq!(pod["metadata"]["namespace"], "telo-session-k3x9q2");
        assert_eq!(image_of(&pod, "supervisor", true), Some("ghcr.io/telorun/telo-agent@sha256:9"));
        assert_eq!(pod["spec"]["affinity"]["podAffinity"]["requiredDuringSchedulingIgnoredDuringExecution"][0]["topologyKey"], "kubernetes.io/hostname");
        assert_eq!((slot_port(&pod), share_of(&pod, SLOT)), (Some(61_100), Some(slot.share)));
        assert_eq!(pod["spec"]["nodeSelector"]["kubernetes.io/arch"], "arm64");
        let claim = claim(&place, "telo-session-k3x9q2");
        assert_eq!((claim["spec"]["storageClassName"].as_str(), claim["spec"]["resources"]["requests"]["storage"].as_str()), (Some("fast"), Some("4Gi")));
    }
}
