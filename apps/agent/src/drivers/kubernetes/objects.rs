//! What one environment is in the cluster, computed from what it runs and nothing else: its namespace under the
//! `restricted` standard, the Secret of its values, its workload, its Service, its NetworkPolicies, the Secrets it
//! is given copies of and its routes. No Node twin.

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde_json::{json, Map, Value};
use telo_agent_protocol::{ApplicationPort, EnvironmentNames, PortProtocol, Resources, Timeouts, VolumeAccess};

use super::api::{ApiError, Cluster, Resource};
use super::closure_objects::{agent_peer, AgentPlace};
use super::closure_store::{FETCH_TREE, READ_PORT};
use super::routing::{route_objects, Layer, RoutedPort};
use super::settings::Settings;
use super::{COPY_ROLE, ENVIRONMENT_ANNOTATION, INSTALL_LABEL, MACHINE_LABEL, PROXY_ROLE, ROLE_LABEL, STORE_ROLE};
use crate::bounds::HEALTHY_FOR;
use crate::machine::environment::CLOSURE_ROOT;

/// What selects an environment's pods.
pub const WORKLOAD_LABEL: &str = "deploy.telo.run/workload";
pub const WORKLOAD: &str = "app";
/// The deployment a pod runs, on its template.
pub const DEPLOYMENT_ANNOTATION: &str = "deploy.telo.run/deployment";
/// The name of its workload, its Service and its container.
pub const APP: &str = "app";
/// An instance's state directory, where its volumes are too, as on a machine.
pub const STATE_ROOT: &str = "/state";
/// The user and group every instance runs as: not root, as the `restricted` standard asks, and the one volumes are
/// given to, as on a Docker machine.
pub const INSTANCE_USER: u64 = 1000;
/// The roles of the agent's own namespaces: traffic from none of them reaches an application's routed port.
const OWN_ROLES: [&str; 6] = ["environment", "session", "check", "state", "closures", "edge"];
const LINK_LOCAL: [&str; 2] = ["169.254.0.0/16", "fe80::/10"];

/// A claim an instance mounts, its `files/` at a directory below its state directory.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClaimMount {
    pub claim: String,
    /// `needs/<need path>`.
    pub at: String,
}

/// A volume of the environment, as its claim is: provisioned by the cluster, never bound to a volume there was.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VolumeClaim {
    pub volume_id: String,
    pub access: VolumeAccess,
    pub size_mib: u64,
}

/// What an instance sees of a volume, beside which a copy keeps its records (`copy/`).
pub const VOLUME_FILES: &str = "files";
pub const VOLUME_COPY_RECORDS: &str = "copy";
/// The id of the one storage offering: a claim of `storage.storageClass`, or of the cluster's default class.
pub const CLAIM_OFFERING: &str = "claim";
/// A claim's annotation naming its volume, which a name cannot hold.
pub const VOLUME_ANNOTATION: &str = "deploy.telo.run/volume";

/// The claim of a volume, by its id.
pub fn claim_name(volume_id: &str) -> String {
    format!("volume-{}", &sha256_hex(volume_id.as_bytes())[..16])
}

/// The claim of a volume in its environment's namespace: one writer's on one node at a time, or many writers'.
pub fn volume_claim(settings: &Settings, namespace: &str, volume: &VolumeClaim) -> Value {
    let mode = match volume.access {
        VolumeAccess::SingleWriter => "ReadWriteOnce",
        _ => "ReadWriteMany",
    };
    let mut claim = json!({
        "apiVersion": "v1", "kind": "PersistentVolumeClaim",
        "metadata": {
            "name": claim_name(&volume.volume_id),
            "namespace": namespace,
            "annotations": { VOLUME_ANNOTATION: volume.volume_id },
        },
        "spec": {
            "accessModes": [mode],
            "resources": { "requests": { "storage": format!("{}Mi", volume.size_mib) } },
        },
    });
    if let Some(class) = &settings.storage.storage_class {
        claim["spec"]["storageClassName"] = json!(class);
    }
    claim
}

/// The init container that has each claim's `files/` and `copy/` made as the instance's user before anything
/// mounts `files/` alone: a directory the kubelet made for a `subPath` would be root's. The agent's own image, the
/// hidden `directories`; `None` where nothing is mounted.
pub fn volumes_init_container(image: &str, claims: &[ClaimMount]) -> Option<Value> {
    if claims.is_empty() {
        return None;
    }
    let mut arguments = vec![json!("directories")];
    let mut mounts = Vec::new();
    for at in 0..claims.len() {
        let root = format!("/volumes/{at}");
        arguments.push(json!(format!("{root}/{VOLUME_FILES}")));
        arguments.push(json!(format!("{root}/{VOLUME_COPY_RECORDS}")));
        mounts.push(json!({ "name": format!("volume-{at}"), "mountPath": root }));
    }
    let mut container = restricted_container("volumes", image, 32, 50, json!(arguments));
    container["volumeMounts"] = json!(mounts);
    Some(container)
}

/// A Secret of the agent's namespace an environment is given a copy of: an image's pull secret, the Ingress's
/// certificate.
#[derive(Debug, Clone, PartialEq)]
pub struct CopiedSecret {
    pub name: String,
    pub kind: String,
    /// Its `data`, as read.
    pub data: Value,
}

/// One environment, as the driver decided it is to run. Its values are secrets, so it has no `Debug`.
pub struct EnvironmentWorkload<'a> {
    pub environment_id: &'a str,
    pub names: &'a EnvironmentNames,
    pub deployment_id: &'a str,
    /// The runtime image, by digest.
    pub image: &'a str,
    pub arguments: &'a [String],
    /// The instance's environment, every variable of it.
    pub values: &'a [(String, String)],
    pub ports: &'a [ApplicationPort],
    pub health_port: u16,
    pub resources: &'a Resources,
    pub timeouts: &'a Timeouts,
    /// 0 while it is suspended.
    pub replicas: u32,
    /// A volume is written by one instance alone: never two at once, a replacement included.
    pub single_writer: bool,
    pub claims: &'a [ClaimMount],
    /// Every volume of the environment, mounted or not: each is kept for as long as its item is there.
    pub volumes: &'a [VolumeClaim],
    /// Run before the application, each with the volume `closure` to fill: its directory `telo` is what the
    /// instance reads at `/telo` (`closure_store::closure_init_container`).
    pub init_containers: &'a [Value],
    pub routes: &'a [RoutedPort],
    pub copied: &'a [CopiedSecret],
    /// The runtime image's and, for the `closure` init container, the agent image's (`Settings::pull_secrets`).
    pub pull_secrets: &'a [String],
    /// Where a copy Job of the namespace reaches the agent's relay.
    pub agent: &'a AgentPlace<'a>,
    /// Hosts a forward holds, which the cluster's proxy is led to in place of a route object of the environment's.
    pub withheld: &'a std::collections::BTreeSet<String>,
}

/// The objects of one environment, and the hosts no route is made for, each with why.
#[derive(Debug)]
pub struct Rendered {
    pub namespace: String,
    /// What its objects are pruned by.
    pub scope: String,
    pub objects: Vec<(Resource, Value)>,
    pub refused: Vec<(String, String)>,
}

pub fn scope_of(names: &EnvironmentNames) -> String {
    scope_of_label(&names.label)
}

/// What an environment's objects are pruned by, from the label it was given once and for good.
pub fn scope_of_label(label: &str) -> String {
    format!("app-{label}")
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, bytes);
    digest.as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The namespace of an environment: what is allowed of a pod is the `restricted` standard's, whatever it asks.
pub fn namespace(settings: &Settings, name: &str, machine: &str, role: &str, environment_id: Option<&str>) -> Value {
    let mut namespace = json!({
        "apiVersion": "v1", "kind": "Namespace",
        "metadata": {
            "name": name,
            "labels": {
                MACHINE_LABEL: machine,
                INSTALL_LABEL: settings.install,
                ROLE_LABEL: role,
                "pod-security.kubernetes.io/enforce": "restricted",
                "pod-security.kubernetes.io/enforce-version": "latest",
                "pod-security.kubernetes.io/warn": "restricted",
                "pod-security.kubernetes.io/audit": "restricted",
            },
        },
    });
    if let Some(id) = environment_id {
        namespace["metadata"]["annotations"] = json!({ ENVIRONMENT_ANNOTATION: id });
    }
    namespace
}

/// A container under the `restricted` standard: no privilege, no capability, a read-only root, as nobody root.
pub fn restricted_container(name: &str, image: &str, memory_mib: u64, cpu_millicores: u64, args: Value) -> Value {
    let quantities = json!({ "cpu": format!("{cpu_millicores}m"), "memory": format!("{memory_mib}Mi") });
    json!({
        "name": name,
        "image": image,
        "args": args,
        "resources": { "requests": quantities, "limits": quantities },
        "securityContext": {
            "allowPrivilegeEscalation": false,
            "readOnlyRootFilesystem": true,
            "runAsNonRoot": true,
            "capabilities": { "drop": ["ALL"] },
        },
    })
}

/// The Secrets of the agent's namespace named, as each namespace that runs one of its images is given them; one
/// that is not there is named.
pub async fn copied_secrets(
    cluster: &Cluster,
    own_namespace: &str,
    names: &[String],
) -> Result<Vec<CopiedSecret>, ApiError> {
    let mut copied = Vec::new();
    for name in names {
        let Some(secret) = cluster.read(&Resource::secrets(), Some(own_namespace), name).await? else {
            return Err(ApiError::Unavailable(format!("Secret {name} of {own_namespace} is not there")));
        };
        let kind = secret["type"].as_str().unwrap_or("Opaque").to_owned();
        copied.push(CopiedSecret { name: name.clone(), kind, data: secret["data"].clone() });
    }
    Ok(copied)
}

/// A copy of each in `namespace`.
pub fn copies(namespace: &str, copied: &[CopiedSecret]) -> Vec<(Resource, Value)> {
    let copy = |copied: &CopiedSecret| {
        json!({
            "apiVersion": "v1", "kind": "Secret", "type": copied.kind,
            "metadata": { "name": copied.name, "namespace": namespace },
            "data": copied.data,
        })
    };
    copied.iter().map(|copied| (Resource::secrets(), copy(copied))).collect()
}

/// The values of a deployment, which never change for it, so the Secret is immutable and named after it.
pub fn values_secret(namespace: &str, deployment_id: &str, values: &[(String, String)]) -> (String, Value) {
    let name = format!("values-{}", &sha256_hex(deployment_id.as_bytes())[..16]);
    let data: Map<String, Value> =
        values.iter().map(|(key, value)| (key.clone(), json!(STANDARD.encode(value)))).collect();
    let secret = json!({
        "apiVersion": "v1", "kind": "Secret", "type": "Opaque", "immutable": true,
        "metadata": { "name": name, "namespace": namespace },
        "data": data,
    });
    (name, secret)
}

/// The pod every instance is: no account token, nobody's rights, a read-only root, nothing to write but its state
/// directory, its volumes and `/tmp`, and the version at `/telo`, read-only.
fn pod(settings: &Settings, workload: &EnvironmentWorkload, values: &str) -> Value {
    let (resources, timeouts) = (workload.resources, workload.timeouts);
    let quantities = json!({
        "cpu": format!("{}m", resources.cpu_millicores),
        "memory": format!("{}Mi", resources.memory_mib),
    });
    let mut mounts = vec![
        json!({ "name": "closure", "mountPath": CLOSURE_ROOT, "readOnly": true, "subPath": FETCH_TREE }),
        json!({ "name": "state", "mountPath": STATE_ROOT }),
        json!({ "name": "tmp", "mountPath": "/tmp" }),
    ];
    let mut volumes = vec![
        json!({ "name": "closure", "emptyDir": {} }),
        json!({ "name": "state", "emptyDir": {} }),
        json!({ "name": "tmp", "emptyDir": {} }),
    ];
    for (at, claim) in workload.claims.iter().enumerate() {
        let name = format!("volume-{at}");
        mounts.push(json!({ "name": name, "mountPath": format!("{STATE_ROOT}/{}", claim.at), "subPath": VOLUME_FILES }));
        volumes.push(json!({ "name": name, "persistentVolumeClaim": { "claimName": claim.claim } }));
    }
    let ports: Vec<Value> = workload
        .ports
        .iter()
        .map(|port| {
            let protocol = if port.protocol == PortProtocol::Udp { "UDP" } else { "TCP" };
            json!({ "containerPort": port.port, "protocol": protocol })
        })
        .collect();
    let mut container = json!({
        "name": APP,
        "image": workload.image,
        "command": ["telo"],
        "args": workload.arguments,
        "envFrom": [{ "secretRef": { "name": values } }],
        "ports": ports,
        "readinessProbe": {
            "httpGet": { "path": "/readyz", "port": workload.health_port },
            "periodSeconds": 2, "timeoutSeconds": 2, "successThreshold": 1, "failureThreshold": 1,
        },
        "resources": { "requests": quantities, "limits": quantities },
        "securityContext": {
            "allowPrivilegeEscalation": false,
            "readOnlyRootFilesystem": true,
            "runAsNonRoot": true,
            "capabilities": { "drop": ["ALL"] },
        },
        "volumeMounts": mounts,
    });
    if timeouts.drain_seconds > 0 {
        // Endpoints are taken out while it sleeps; then it is asked to end.
        container["lifecycle"] = json!({ "preStop": { "sleep": { "seconds": timeouts.drain_seconds } } });
    }
    let placement = &settings.instances;
    let mut node_selector = Map::new();
    node_selector.insert("kubernetes.io/os".to_owned(), json!("linux"));
    if let Some(architecture) = &placement.architecture {
        node_selector.insert("kubernetes.io/arch".to_owned(), json!(architecture));
    }
    node_selector.extend(placement.node_selector.iter().map(|(key, value)| (key.clone(), json!(value))));
    let mut pod = json!({
        "automountServiceAccountToken": false,
        "enableServiceLinks": false,
        "securityContext": {
            "runAsNonRoot": true,
            "runAsUser": INSTANCE_USER,
            "runAsGroup": INSTANCE_USER,
            "fsGroup": INSTANCE_USER,
            "fsGroupChangePolicy": "OnRootMismatch",
            "seccompProfile": { "type": "RuntimeDefault" },
        },
        "nodeSelector": node_selector,
        "terminationGracePeriodSeconds": timeouts.drain_seconds + timeouts.stop_seconds,
        "initContainers": workload.init_containers,
        "containers": [container],
        "volumes": volumes,
    });
    if !placement.tolerations.is_empty() {
        pod["tolerations"] = json!(placement.tolerations);
    }
    if let Some(class) = &placement.runtime_class_name {
        pod["runtimeClassName"] = json!(class);
    }
    if !workload.pull_secrets.is_empty() {
        let secrets: Vec<Value> = workload.pull_secrets.iter().map(|name| json!({ "name": name })).collect();
        pod["imagePullSecrets"] = json!(secrets);
    }
    pod
}

/// A Deployment that surges one and never has fewer ready than asked, or, for a single writer, a StatefulSet of
/// one, which makes no replacement before the one it replaces is gone, a node that cannot be reached included.
fn workload(
    settings: &Settings,
    workload: &EnvironmentWorkload,
    machine: &str,
    namespace: &str,
    values: &str,
) -> (Resource, Value) {
    let template = json!({
        "metadata": {
            "labels": { WORKLOAD_LABEL: WORKLOAD, MACHINE_LABEL: machine },
            "annotations": { DEPLOYMENT_ANNOTATION: workload.deployment_id },
        },
        "spec": pod(settings, workload, values),
    });
    let healthy_for = HEALTHY_FOR.as_secs();
    let selector = json!({ "matchLabels": { WORKLOAD_LABEL: WORKLOAD } });
    match workload.single_writer {
        false => (
            Resource::deployments(),
            json!({
                "apiVersion": "apps/v1", "kind": "Deployment",
                "metadata": { "name": APP, "namespace": namespace },
                "spec": {
                    "replicas": workload.replicas,
                    "selector": selector,
                    "strategy": { "type": "RollingUpdate", "rollingUpdate": { "maxUnavailable": 0, "maxSurge": 1 } },
                    "minReadySeconds": healthy_for,
                    "progressDeadlineSeconds": workload.timeouts.start_seconds + healthy_for,
                    "revisionHistoryLimit": 2,
                    "template": template,
                },
            }),
        ),
        true => (
            Resource::stateful_sets(),
            json!({
                "apiVersion": "apps/v1", "kind": "StatefulSet",
                "metadata": { "name": APP, "namespace": namespace },
                "spec": {
                    "replicas": workload.replicas.min(1),
                    "serviceName": APP,
                    "selector": selector,
                    "podManagementPolicy": "OrderedReady",
                    "updateStrategy": { "type": "RollingUpdate" },
                    "minReadySeconds": healthy_for,
                    "revisionHistoryLimit": 2,
                    "template": template,
                },
            }),
        ),
    }
}

fn policy(namespace: &str, name: &str, spec: Value) -> Value {
    json!({
        "apiVersion": "networking.k8s.io/v1", "kind": "NetworkPolicy",
        "metadata": { "name": name, "namespace": namespace },
        "spec": spec,
    })
}

/// What an environment's namespace holds while a volume of it may be copied, whatever runs there: nothing in or
/// out but a copy Job's way to the agent's relay.
pub fn copy_policies(namespace: &str, agent: &AgentPlace) -> Vec<(Resource, Value)> {
    let copies = policy(
        namespace,
        "copies",
        json!({
            "podSelector": { "matchLabels": { ROLE_LABEL: COPY_ROLE } },
            "policyTypes": ["Ingress", "Egress"],
            "egress": [{ "to": [agent_peer(agent)], "ports": [{ "protocol": "TCP", "port": agent.relay_port }] }],
        }),
    );
    let deny = policy(namespace, "deny-all", json!({ "podSelector": {}, "policyTypes": ["Ingress", "Egress"] }));
    [deny, copies].into_iter().map(|policy| (Resource::network_policies(), policy)).collect()
}

/// The policies of an environment's namespace: nothing in or out but what follows. Out, from its instances: the
/// cluster's DNS, the closure store's read port (`closure-store` of `<prefix>-closures`), and any address but
/// link-local ones and `network.egressExcept`; from a copy Job, the agent's relay alone (`copy_policies`). In: its
/// routed ports, from the routing layer's data plane — the Gateway's namespaces where they are named, otherwise any
/// namespace that is not one of the agent's.
fn network_policies(settings: &Settings, layer: &Layer, namespace: &str, routed_ports: &[u16]) -> Vec<Value> {
    let policy = |name: &str, spec: Value| policy(namespace, name, spec);
    let mut policies = vec![
        policy(
            "egress",
            json!({
                "podSelector": { "matchLabels": { WORKLOAD_LABEL: WORKLOAD } },
                "policyTypes": ["Egress"],
                "egress": [
                    dns(),
                    {
                        "to": [{
                            "namespaceSelector": { "matchLabels": { "kubernetes.io/metadata.name": settings.closures_namespace() } },
                            "podSelector": { "matchLabels": { ROLE_LABEL: STORE_ROLE } },
                        }],
                        "ports": [{ "protocol": "TCP", "port": READ_PORT }],
                    },
                    { "to": outside(settings) },
                ],
            }),
        ),
    ];
    if !routed_ports.is_empty() {
        let mut data_plane = data_plane(settings, layer);
        // The cluster's proxy answers here what a peer it believes forwards to an address it also forwards.
        data_plane.push(json!({
            "namespaceSelector": { "matchLabels": { "kubernetes.io/metadata.name": settings.edge_namespace() } },
            "podSelector": { "matchLabels": { ROLE_LABEL: PROXY_ROLE } },
        }));
        let ports: Vec<Value> = routed_ports.iter().map(|port| json!({ "protocol": "TCP", "port": port })).collect();
        policies.push(policy(
            "routed",
            json!({
                "podSelector": { "matchLabels": { WORKLOAD_LABEL: WORKLOAD } },
                "policyTypes": ["Ingress"],
                "ingress": [{ "from": data_plane, "ports": ports }],
            }),
        ));
    }
    policies
}

/// Who reaches what the routing layer leads to: the Gateway's data plane namespaces where they are named, otherwise
/// any namespace that is not one of the agent's.
pub fn data_plane(settings: &Settings, layer: &Layer) -> Vec<Value> {
    match layer {
        Layer::Gateway { .. } if !settings.gateway.data_plane_namespaces.is_empty() => settings
            .gateway
            .data_plane_namespaces
            .iter()
            .map(|name| json!({ "namespaceSelector": { "matchLabels": { "kubernetes.io/metadata.name": name } } }))
            .collect(),
        _ => vec![json!({ "namespaceSelector": { "matchExpressions": [
            { "key": ROLE_LABEL, "operator": "NotIn", "values": OWN_ROLES },
        ] } })],
    }
}

/// The cluster's DNS, as an egress rule.
pub fn dns() -> Value {
    json!({
        "to": [{
            "namespaceSelector": { "matchLabels": { "kubernetes.io/metadata.name": "kube-system" } },
            "podSelector": { "matchLabels": { "k8s-app": "kube-dns" } },
        }],
        "ports": [{ "protocol": "UDP", "port": 53 }, { "protocol": "TCP", "port": 53 }],
    })
}

/// Every address but link-local ones and `network.egressExcept`, as egress peers.
pub fn outside(settings: &Settings) -> Value {
    let mut except_v4: Vec<String> = vec![LINK_LOCAL[0].to_owned()];
    let mut except_v6: Vec<String> = vec![LINK_LOCAL[1].to_owned()];
    for range in &settings.network.egress_except {
        let range = range.to_string();
        match range.contains(':') {
            true => except_v6.push(range),
            false => except_v4.push(range),
        }
    }
    json!([
        { "ipBlock": { "cidr": "0.0.0.0/0", "except": except_v4 } },
        { "ipBlock": { "cidr": "::/0", "except": except_v6 } },
    ])
}

/// The claims of an environment's volumes.
pub fn volume_claims(settings: &Settings, namespace: &str, volumes: &[VolumeClaim]) -> Vec<(Resource, Value)> {
    volumes.iter().map(|volume| (Resource::persistent_volume_claims(), volume_claim(settings, namespace, volume))).collect()
}

/// Everything one environment is in the cluster.
pub fn environment_objects(
    settings: &Settings,
    layer: &Layer,
    machine: &str,
    workload_of: &EnvironmentWorkload,
) -> Rendered {
    let namespace_name = settings.app_namespace(&workload_of.names.label);
    let mut objects = vec![(
        Resource::namespaces(),
        namespace(settings, &namespace_name, machine, "environment", Some(workload_of.environment_id)),
    )];
    let (values, secret) = values_secret(&namespace_name, workload_of.deployment_id, workload_of.values);
    objects.push((Resource::secrets(), secret));
    objects.extend(copies(&namespace_name, workload_of.copied));
    objects.extend(volume_claims(settings, &namespace_name, workload_of.volumes));
    objects.push(workload(settings, workload_of, machine, &namespace_name, &values));
    let mut routed_ports: Vec<u16> = workload_of.routes.iter().map(|route| route.port).collect();
    routed_ports.sort_unstable();
    routed_ports.dedup();
    if !routed_ports.is_empty() {
        let ports: Vec<Value> = routed_ports
            .iter()
            .map(|port| json!({ "name": format!("p{port}"), "port": port, "targetPort": port, "protocol": "TCP" }))
            .collect();
        objects.push((
            Resource::services(),
            json!({
                "apiVersion": "v1", "kind": "Service",
                "metadata": { "name": APP, "namespace": namespace_name },
                "spec": { "type": "ClusterIP", "selector": { WORKLOAD_LABEL: WORKLOAD }, "ports": ports },
            }),
        ));
    }
    objects.extend(copy_policies(&namespace_name, workload_of.agent));
    objects.extend(
        network_policies(settings, layer, &namespace_name, &routed_ports)
            .into_iter()
            .map(|policy| (Resource::network_policies(), policy)),
    );
    let routes: Vec<RoutedPort> =
        workload_of.routes.iter().filter(|route| !workload_of.withheld.contains(&route.host)).cloned().collect();
    let routed = route_objects(layer, settings, &namespace_name, APP, &routes);
    objects.extend(routed.objects);
    Rendered { namespace: namespace_name, scope: scope_of(workload_of.names), objects, refused: routed.refused }
}

#[cfg(test)]
mod tests {
    use super::super::routing::{CertificateSource, Protocol};
    use super::*;

    fn settings(text: &str) -> Settings {
        Settings::of(&crate::config::Config::load(Some(text)).unwrap()).unwrap()
    }

    fn of_kind<'a>(rendered: &'a Rendered, kind: &str, name: &str) -> &'a Value {
        let found =
            rendered.objects.iter().find(|(_, object)| object["kind"] == kind && object["metadata"]["name"] == name);
        &found.unwrap_or_else(|| panic!("no {kind} {name}")).1
    }

    fn render(settings: &Settings, layer: &Layer, single_writer: bool) -> Rendered {
        let names = EnvironmentNames {
            project: "acme".into(),
            stage: "production".into(),
            app: "shop".into(),
            label: "shop-x7".into(),
        };
        let ports = [
            ApplicationPort { name: "web".into(), port: 8080, protocol: PortProtocol::Tcp },
            ApplicationPort { name: "dns".into(), port: 5353, protocol: PortProtocol::Udp },
        ];
        let resources = Resources { cpu_millicores: 500, memory_mib: 512 };
        let timeouts = Timeouts { start_seconds: 60, drain_seconds: 5, stop_seconds: 10 };
        let values =
            [("DATABASE_URL".to_owned(), "postgres://shop".to_owned()), ("PORT".to_owned(), "8080".to_owned())];
        let routes = [RoutedPort {
            host: "shop.example.com".into(),
            port: 8080,
            protocol: Protocol::Http,
            certificate: CertificateSource::Acme,
        }];
        let claims = [ClaimMount { claim: claim_name("vol_0000000001"), at: "needs/data".into() }];
        let volumes = [VolumeClaim { volume_id: "vol_0000000001".into(), access: VolumeAccess::SingleWriter, size_mib: 1024 }];
        let arguments = ["run".to_owned(), "--no-input".to_owned(), "/telo/telo.yaml".to_owned()];
        let init = [json!({ "name": "closure", "image": "agent@sha256:1" })];
        let pull = ["registry-pull".to_owned()];
        environment_objects(
            settings,
            layer,
            "m1",
            &EnvironmentWorkload {
                environment_id: "env_0000000000000001",
                names: &names,
                deployment_id: "dep_0000000000000001",
                image: "registry.example.com/telo@sha256:abc",
                arguments: &arguments,
                values: &values,
                ports: &ports,
                health_port: 9180,
                resources: &resources,
                timeouts: &timeouts,
                replicas: 3,
                single_writer,
                claims: &claims,
                volumes: &volumes,
                init_containers: &init,
                routes: &routes,
                copied: &[],
                pull_secrets: &pull,
                agent: &AgentPlace { namespace: "telo-agent", relay_port: 8443, install: "acme" },
                withheld: &Default::default(),
            },
        )
    }

    #[test]
    fn an_environment_is_a_restricted_namespace_whose_pods_have_no_rights() {
        let settings = settings(
            "kubernetes: { instances: { architecture: arm64, nodeSelector: { pool: apps }, runtimeClassName: gvisor }, certificates: { http01Issuer: le } }",
        );
        let rendered = render(&settings, &Layer::Ingress { class: Some("nginx".into()) }, false);
        assert_eq!((rendered.namespace.as_str(), rendered.scope.as_str()), ("telo-app-shop-x7", "app-shop-x7"));
        let namespace = of_kind(&rendered, "Namespace", "telo-app-shop-x7");
        assert_eq!(namespace["metadata"]["labels"]["pod-security.kubernetes.io/enforce"], "restricted");
        assert_eq!(namespace["metadata"]["annotations"][ENVIRONMENT_ANNOTATION], "env_0000000000000001");
        let values = rendered.objects.iter().find(|(_, object)| object["kind"] == "Secret").unwrap();
        assert_eq!(values.1["immutable"], true);
        assert_eq!(values.1["data"]["DATABASE_URL"], STANDARD.encode("postgres://shop"));
        let deployment = of_kind(&rendered, "Deployment", "app");
        let pod = &deployment["spec"]["template"]["spec"];
        assert_eq!(pod["automountServiceAccountToken"], false);
        assert_eq!(pod["securityContext"]["runAsUser"], INSTANCE_USER);
        assert_eq!(pod["securityContext"]["seccompProfile"]["type"], "RuntimeDefault");
        assert_eq!(
            pod["nodeSelector"],
            json!({ "kubernetes.io/os": "linux", "kubernetes.io/arch": "arm64", "pool": "apps" })
        );
        assert_eq!(pod["runtimeClassName"], "gvisor");
        assert_eq!(pod["imagePullSecrets"], json!([{ "name": "registry-pull" }]));
        assert_eq!(pod["terminationGracePeriodSeconds"], 15);
        assert_eq!(pod["initContainers"][0]["name"], "closure");
        let container = &pod["containers"][0];
        assert_eq!(container["securityContext"]["capabilities"]["drop"], json!(["ALL"]));
        assert_eq!(container["securityContext"]["readOnlyRootFilesystem"], true);
        assert_eq!(container["envFrom"][0]["secretRef"]["name"], values.1["metadata"]["name"]);
        assert_eq!(
            container["volumeMounts"][0],
            json!({ "name": "closure", "mountPath": "/telo", "readOnly": true, "subPath": "telo" })
        );
        // A volume is a claim the cluster provisions, and an instance sees its `files/` alone.
        assert_eq!(container["volumeMounts"][3], json!({ "name": "volume-0", "mountPath": "/state/needs/data", "subPath": "files" }));
        let claim = of_kind(&rendered, "PersistentVolumeClaim", &claim_name("vol_0000000001"));
        assert_eq!(claim["spec"], json!({ "accessModes": ["ReadWriteOnce"], "resources": { "requests": { "storage": "1024Mi" } } }));
        assert_eq!(claim["metadata"]["annotations"][VOLUME_ANNOTATION], "vol_0000000001");
        let init = volumes_init_container("agent@sha256:1", &[ClaimMount { claim: "c".into(), at: "needs/data".into() }]).unwrap();
        assert_eq!(init["args"], json!(["directories", "/volumes/0/files", "/volumes/0/copy"]));
        assert_eq!(init["volumeMounts"], json!([{ "name": "volume-0", "mountPath": "/volumes/0" }]));
        assert_eq!(container["resources"]["limits"], json!({ "cpu": "500m", "memory": "512Mi" }));
        assert_eq!(container["lifecycle"]["preStop"]["sleep"]["seconds"], 5);
        let service = of_kind(&rendered, "Service", "app");
        assert_eq!(
            service["spec"]["ports"],
            json!([{ "name": "p8080", "port": 8080, "targetPort": 8080, "protocol": "TCP" }])
        );
        assert!(rendered.objects.iter().any(|(resource, _)| resource.kind == "Ingress"));
    }

    #[test]
    fn a_rollout_keeps_every_instance_ready_and_a_single_writer_never_runs_twice() {
        let settings = Settings::default();
        let layer = Layer::Ingress { class: None };
        let deployment = render(&settings, &layer, false);
        let spec = &of_kind(&deployment, "Deployment", "app")["spec"];
        assert_eq!(spec["strategy"]["rollingUpdate"], json!({ "maxUnavailable": 0, "maxSurge": 1 }));
        assert_eq!(spec["replicas"], 3);
        assert_eq!(spec["minReadySeconds"], 10);
        assert!(!deployment.objects.iter().any(|(resource, _)| resource.kind == "StatefulSet"));
        let single = render(&settings, &layer, true);
        let spec = &of_kind(&single, "StatefulSet", "app")["spec"];
        assert_eq!(spec["replicas"], 1);
        assert_eq!(spec["podManagementPolicy"], "OrderedReady");
        assert!(!single.objects.iter().any(|(resource, _)| resource.kind == "Deployment"));
    }

    #[test]
    fn nothing_reaches_an_instance_but_the_data_plane_and_it_reaches_nothing_excepted() {
        let gateway = settings("kubernetes: { gateway: { name: public, namespace: gw, dataPlaneNamespaces: [gw] }, network: { egressExcept: [10.0.0.0/8, \"fd00::/8\"] } }");
        let layer = Layer::Gateway { version: "v1".into(), name: "public".into(), namespace: "gw".into() };
        let rendered = render(&gateway, &layer, false);
        assert_eq!(
            of_kind(&rendered, "NetworkPolicy", "deny-all")["spec"]["policyTypes"],
            json!(["Ingress", "Egress"])
        );
        let instances = &of_kind(&rendered, "NetworkPolicy", "egress")["spec"];
        assert_eq!(instances["podSelector"]["matchLabels"][WORKLOAD_LABEL], WORKLOAD);
        let egress = &instances["egress"];
        // A copy Job reaches the agent's relay and nothing else.
        let copies = &of_kind(&rendered, "NetworkPolicy", "copies")["spec"];
        assert_eq!(copies["podSelector"]["matchLabels"][ROLE_LABEL], COPY_ROLE);
        assert_eq!(copies["policyTypes"], json!(["Ingress", "Egress"]));
        let agent = agent_peer(&AgentPlace { namespace: "telo-agent", relay_port: 8443, install: "acme" });
        assert_eq!(copies["egress"], json!([{ "to": [agent], "ports": [{ "protocol": "TCP", "port": 8443 }] }]));
        // The closure store's read port, and nothing else of it.
        assert_eq!(egress[1]["to"][0]["podSelector"]["matchLabels"][ROLE_LABEL], STORE_ROLE);
        let store_namespace = &egress[1]["to"][0]["namespaceSelector"]["matchLabels"]["kubernetes.io/metadata.name"];
        assert_eq!(store_namespace, "telo-closures");
        assert_eq!(egress[1]["ports"], json!([{ "protocol": "TCP", "port": READ_PORT }]));
        assert_eq!(
            egress[2]["to"][0]["ipBlock"],
            json!({ "cidr": "0.0.0.0/0", "except": ["169.254.0.0/16", "10.0.0.0/8"] })
        );
        assert_eq!(egress[2]["to"][1]["ipBlock"], json!({ "cidr": "::/0", "except": ["fe80::/10", "fd00::/8"] }));
        assert_eq!(egress[0]["ports"][0], json!({ "protocol": "UDP", "port": 53 }));
        let routed = &of_kind(&rendered, "NetworkPolicy", "routed")["spec"]["ingress"][0];
        // The data plane, and the cluster's proxy answering here what a peer it believes forwards.
        assert_eq!(
            routed["from"],
            json!([
                { "namespaceSelector": { "matchLabels": { "kubernetes.io/metadata.name": "gw" } } },
                {
                    "namespaceSelector": { "matchLabels": { "kubernetes.io/metadata.name": "telo-edge" } },
                    "podSelector": { "matchLabels": { ROLE_LABEL: PROXY_ROLE } },
                },
            ])
        );
        assert_eq!(routed["ports"], json!([{ "protocol": "TCP", "port": 8080 }]));
        assert!(rendered.objects.iter().any(|(resource, _)| resource.kind == "HTTPRoute"));
        let ingress = render(&Settings::default(), &Layer::Ingress { class: None }, false);
        let from = &of_kind(&ingress, "NetworkPolicy", "routed")["spec"]["ingress"][0]["from"][0];
        assert_eq!(from["namespaceSelector"]["matchExpressions"][0]["operator"], "NotIn");
    }
}
