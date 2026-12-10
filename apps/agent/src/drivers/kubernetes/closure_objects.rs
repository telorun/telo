//! What `<prefix>-closures` holds, computed from the settings and nothing else: the claim `closure-store`, the
//! Deployment `closure-store` (the agent's image, one replica replaced by `Recreate` on a `ReadWriteOnce` claim,
//! two spread over nodes on `ReadWriteMany`), the Service `closure-store`, the Secret `closure-store-key`, copies
//! of the Secrets that pull the agent's and the runtime's images, and the NetworkPolicies: nothing in or out of the
//! namespace, but the store's read port from application namespaces and the agent, its write port from the agent
//! alone, and a preparation's pods out to the agent's relay alone. None is the chart's, so all of it outlives
//! `helm uninstall`; a teardown with `purge` removes the namespace. No Node twin.

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde_json::{json, Value};

use super::api::{ApiError, Cluster, Resource};
use super::closure_store::{READ_PORT, STORE, WRITE_PORT};
use super::objects::{copies, namespace, restricted_container, CopiedSecret, INSTANCE_USER};
use super::settings::{AccessMode, Settings};
use super::{AGENT_ROLE, INSTALL_LABEL, PREPARATION_ROLE, ROLE_LABEL, STORE_ROLE};
use crate::bounds::{CLOSURE_STORE_CPU_MILLICORES, CLOSURE_STORE_MEMORY_MIB};

/// What the applier prunes them by.
pub const SCOPE: &str = "closures";
pub const KEY_SECRET: &str = "closure-store-key";
const KEY_ENTRY: &str = "key";
const STORE_DIRECTORY: &str = "/store";
const KEY_DIRECTORY: &str = "/key";

/// Where the agent runs, and the port its relay listens on in its pod.
pub struct AgentPlace<'a> {
    pub namespace: &'a str,
    pub relay_port: u16,
    /// The Helm release, which the chart labels the agent's pod with: another install's pod in the same namespace
    /// is not the agent.
    pub install: &'a str,
}

/// The agent's pod, as a policy of another namespace selects it.
pub fn agent_peer(agent: &AgentPlace) -> Value {
    json!({
        "namespaceSelector": { "matchLabels": { "kubernetes.io/metadata.name": agent.namespace } },
        "podSelector": { "matchLabels": { ROLE_LABEL: AGENT_ROLE, INSTALL_LABEL: agent.install } },
    })
}

/// Every object of `<prefix>-closures`. `key` is the store's, which is read before and kept; `copied` the Secrets
/// that pull the agent's and the runtime's images (`Settings::pull_secrets(true, true)`), which a preparation's
/// Job runs too.
pub fn closure_store_objects(
    settings: &Settings,
    machine: &str,
    agent: &AgentPlace,
    image: &str,
    key: &[u8],
    copied: &[CopiedSecret],
) -> Vec<(Resource, Value)> {
    let name = settings.closures_namespace();
    let store = &settings.closures;
    let mut claim = json!({
        "apiVersion": "v1", "kind": "PersistentVolumeClaim",
        "metadata": { "name": STORE, "namespace": name },
        "spec": { "accessModes": [store.access_mode.as_str()], "resources": { "requests": { "storage": store.size } } },
    });
    if let Some(class) = &store.storage_class {
        claim["spec"]["storageClassName"] = json!(class);
    }
    let key_hex: String = key.iter().map(|byte| format!("{byte:02x}")).collect();
    let key_secret = json!({
        "apiVersion": "v1", "kind": "Secret", "type": "Opaque", "immutable": true,
        "metadata": { "name": KEY_SECRET, "namespace": name },
        "data": { KEY_ENTRY: STANDARD.encode(key_hex) },
    });
    let mut objects = vec![
        (Resource::namespaces(), namespace(settings, &name, machine, "closures", None)),
        (Resource::persistent_volume_claims(), claim),
        (Resource::secrets(), key_secret),
        (Resource::deployments(), deployment(settings, &name, image)),
        (
            Resource::services(),
            json!({
                "apiVersion": "v1", "kind": "Service",
                "metadata": { "name": STORE, "namespace": name },
                "spec": {
                    "type": "ClusterIP",
                    "selector": { ROLE_LABEL: STORE_ROLE },
                    "ports": [
                        { "name": "read", "port": READ_PORT, "targetPort": READ_PORT, "protocol": "TCP" },
                        { "name": "write", "port": WRITE_PORT, "targetPort": WRITE_PORT, "protocol": "TCP" },
                    ],
                },
            }),
        ),
    ];
    objects.extend(copies(&name, copied));
    objects.extend(policies(&name, agent).into_iter().map(|policy| (Resource::network_policies(), policy)));
    objects
}

fn deployment(settings: &Settings, namespace: &str, image: &str) -> Value {
    let mut container = restricted_container(
        "store",
        image,
        CLOSURE_STORE_MEMORY_MIB,
        CLOSURE_STORE_CPU_MILLICORES,
        json!([
            "closure-store",
            "serve",
            "--directory",
            STORE_DIRECTORY,
            "--key-file",
            format!("{KEY_DIRECTORY}/{KEY_ENTRY}"),
            "--read",
            READ_PORT.to_string(),
            "--write",
            WRITE_PORT.to_string(),
        ]),
    );
    container["ports"] = json!([
        { "name": "read", "containerPort": READ_PORT, "protocol": "TCP" },
        { "name": "write", "containerPort": WRITE_PORT, "protocol": "TCP" },
    ]);
    container["readinessProbe"] = json!({ "httpGet": { "path": "/healthz", "port": READ_PORT }, "periodSeconds": 5 });
    container["volumeMounts"] = json!([
        { "name": "store", "mountPath": STORE_DIRECTORY },
        { "name": "key", "mountPath": KEY_DIRECTORY, "readOnly": true },
    ]);
    let labels = json!({ ROLE_LABEL: STORE_ROLE });
    let mut pod = json!({
        "automountServiceAccountToken": false,
        "enableServiceLinks": false,
        "securityContext": {
            "runAsNonRoot": true, "runAsUser": INSTANCE_USER, "runAsGroup": INSTANCE_USER, "fsGroup": INSTANCE_USER,
            "fsGroupChangePolicy": "OnRootMismatch", "seccompProfile": { "type": "RuntimeDefault" },
        },
        "nodeSelector": { "kubernetes.io/os": "linux" },
        "containers": [container],
        "volumes": [
            { "name": "store", "persistentVolumeClaim": { "claimName": STORE } },
            { "name": "key", "secret": { "secretName": KEY_SECRET } },
        ],
    });
    let pull = settings.pull_secrets(true, false);
    if !pull.is_empty() {
        pod["imagePullSecrets"] = json!(pull.iter().map(|name| json!({ "name": name })).collect::<Vec<_>>());
    }
    // A claim one node mounts is one writer, replaced only once it is gone; one every node mounts serves twice.
    let (replicas, strategy) = match settings.closures.access_mode {
        AccessMode::ReadWriteOnce => (1, json!({ "type": "Recreate" })),
        AccessMode::ReadWriteMany => {
            pod["topologySpreadConstraints"] = json!([{
                "maxSkew": 1, "topologyKey": "kubernetes.io/hostname", "whenUnsatisfiable": "ScheduleAnyway",
                "labelSelector": { "matchLabels": labels },
            }]);
            (2, json!({ "type": "RollingUpdate", "rollingUpdate": { "maxUnavailable": 1, "maxSurge": 0 } }))
        }
    };
    json!({
        "apiVersion": "apps/v1", "kind": "Deployment",
        "metadata": { "name": STORE, "namespace": namespace },
        "spec": {
            "replicas": replicas,
            "selector": { "matchLabels": labels },
            "strategy": strategy,
            "revisionHistoryLimit": 2,
            "template": { "metadata": { "labels": labels }, "spec": pod },
        },
    })
}

fn policies(namespace: &str, agent: &AgentPlace) -> Vec<Value> {
    let policy = |name: &str, spec: Value| {
        json!({
            "apiVersion": "networking.k8s.io/v1", "kind": "NetworkPolicy",
            "metadata": { "name": name, "namespace": namespace },
            "spec": spec,
        })
    };
    let applications = json!({ "namespaceSelector": { "matchLabels": { ROLE_LABEL: "environment" } } });
    let tcp = |port: u16| json!({ "protocol": "TCP", "port": port });
    vec![
        policy("deny-all", json!({ "podSelector": {}, "policyTypes": ["Ingress", "Egress"] })),
        policy(
            STORE,
            json!({
                "podSelector": { "matchLabels": { ROLE_LABEL: STORE_ROLE } },
                "policyTypes": ["Ingress"],
                "ingress": [
                    { "from": [applications, agent_peer(agent)], "ports": [tcp(READ_PORT)] },
                    { "from": [agent_peer(agent)], "ports": [tcp(WRITE_PORT)] },
                ],
            }),
        ),
        policy(
            "preparations",
            json!({
                "podSelector": { "matchLabels": { ROLE_LABEL: PREPARATION_ROLE } },
                "policyTypes": ["Ingress", "Egress"],
                "egress": [{ "to": [agent_peer(agent)], "ports": [tcp(agent.relay_port)] }],
            }),
        ),
    ]
}

/// A key for a store that has none yet.
pub fn fresh_key() -> Result<Vec<u8>, ApiError> {
    let mut key = vec![0; 32];
    aws_lc_rs::rand::fill(&mut key).map_err(|_| ApiError::Unavailable("no random bytes".to_owned()))?;
    Ok(key)
}

/// The store's key: the one its Secret holds, or a new one where there is none yet.
pub async fn store_key(cluster: &Cluster, settings: &Settings) -> Result<Vec<u8>, ApiError> {
    let secret = cluster.read(&Resource::secrets(), Some(&settings.closures_namespace()), KEY_SECRET).await?;
    let Some(secret) = secret else { return fresh_key() };
    let encoded = secret["data"][KEY_ENTRY].as_str().unwrap_or_default();
    let text = STANDARD.decode(encoded).ok().and_then(|bytes| String::from_utf8(bytes).ok()).unwrap_or_default();
    let key: Option<Vec<u8>> = (text.len() == 64)
        .then(|| (0..64).step_by(2).map(|at| u8::from_str_radix(&text[at..at + 2], 16).ok()).collect())
        .flatten();
    key.ok_or_else(|| ApiError::Unavailable(format!("Secret {KEY_SECRET} holds no key of the store's")))
}

/// What a teardown removes, with `purge` or without: the namespace, and the archives with it.
pub async fn remove_closure_store(cluster: &Cluster, settings: &Settings) -> Result<(), ApiError> {
    cluster.delete(&Resource::namespaces(), None, &settings.closures_namespace(), None).await
}

/// Whether the claim is bound: `Ok(None)` where it is, else what it is.
pub async fn claim_unbound(cluster: &Cluster, settings: &Settings) -> Result<Option<String>, ApiError> {
    let namespace = settings.closures_namespace();
    let claim = cluster.read(&Resource::persistent_volume_claims(), Some(&namespace), STORE).await?;
    Ok(match claim {
        None => Some(format!("the claim {STORE} of {namespace} is not there")),
        Some(claim) => match claim["status"]["phase"].as_str() {
            Some("Bound") => None,
            phase => Some(format!("the claim {STORE} of {namespace} is {}", phase.unwrap_or("not yet bound"))),
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of_kind<'a>(objects: &'a [(Resource, Value)], kind: &str, name: &str) -> &'a Value {
        let found = objects.iter().find(|(_, object)| object["kind"] == kind && object["metadata"]["name"] == name);
        &found.unwrap_or_else(|| panic!("no {kind} {name}")).1
    }

    fn render(text: &str) -> Vec<(Resource, Value)> {
        let settings = Settings::of(&crate::config::Config::load(Some(text)).unwrap()).unwrap();
        let agent = AgentPlace { namespace: "telo-agent", relay_port: 8443, install: "acme" };
        closure_store_objects(&settings, "m1", &agent, "registry.example.com/telo-agent@sha256:1", &[7; 32], &[])
    }

    #[test]
    fn the_store_is_one_writer_on_a_claim_one_node_mounts_and_two_spread_on_one_every_node_mounts() {
        let once =
            render("kubernetes: { closures: { accessMode: ReadWriteOnce, storageClass: standard-rwo, size: 5Gi } }");
        let spec = &of_kind(&once, "Deployment", STORE)["spec"];
        assert_eq!((spec["replicas"].as_u64(), spec["strategy"]["type"].as_str()), (Some(1), Some("Recreate")));
        let claim = &of_kind(&once, "PersistentVolumeClaim", STORE)["spec"];
        assert_eq!(claim["accessModes"], json!(["ReadWriteOnce"]));
        assert_eq!(
            (claim["storageClassName"].as_str(), claim["resources"]["requests"]["storage"].as_str()),
            (Some("standard-rwo"), Some("5Gi"))
        );
        let many = render("kubernetes: { image: { pullSecrets: [agent-pull] } }");
        let spec = &of_kind(&many, "Deployment", STORE)["spec"];
        assert_eq!(spec["replicas"], 2);
        let pod = &spec["template"]["spec"];
        assert_eq!(pod["topologySpreadConstraints"][0]["topologyKey"], "kubernetes.io/hostname");
        assert_eq!(pod["automountServiceAccountToken"], false);
        assert_eq!(pod["securityContext"]["seccompProfile"]["type"], "RuntimeDefault");
        assert_eq!(pod["containers"][0]["securityContext"]["readOnlyRootFilesystem"], true);
        assert_eq!(pod["imagePullSecrets"], json!([{ "name": "agent-pull" }]));
        assert_eq!(
            of_kind(&many, "Namespace", "telo-closures")["metadata"]["labels"]["pod-security.kubernetes.io/enforce"],
            "restricted"
        );
        assert_eq!(of_kind(&many, "Secret", KEY_SECRET)["data"][KEY_ENTRY], STANDARD.encode("07".repeat(32)));
    }

    #[test]
    fn the_store_is_written_by_the_agent_alone_and_a_preparation_reaches_its_relay_alone() {
        let objects = render("{}");
        let agent = json!({
            "namespaceSelector": { "matchLabels": { "kubernetes.io/metadata.name": "telo-agent" } },
            "podSelector": { "matchLabels": { ROLE_LABEL: AGENT_ROLE, INSTALL_LABEL: "acme" } },
        });
        let store = &of_kind(&objects, "NetworkPolicy", STORE)["spec"];
        assert_eq!(store["ingress"][0]["ports"], json!([{ "protocol": "TCP", "port": READ_PORT }]));
        assert_eq!(store["ingress"][0]["from"][1], agent);
        assert_eq!(
            store["ingress"][1],
            json!({ "from": [agent], "ports": [{ "protocol": "TCP", "port": WRITE_PORT }] })
        );
        let preparations = &of_kind(&objects, "NetworkPolicy", "preparations")["spec"];
        assert_eq!(preparations["policyTypes"], json!(["Ingress", "Egress"]));
        assert_eq!(preparations["podSelector"]["matchLabels"][ROLE_LABEL], PREPARATION_ROLE);
        // Out to the agent's relay port and nowhere else: no DNS, no API server, no store, no internet; in from
        // nobody.
        assert_eq!(preparations["egress"], json!([{ "to": [agent], "ports": [{ "protocol": "TCP", "port": 8443 }] }]));
        assert!(preparations.get("ingress").is_none());
        let deny = &of_kind(&objects, "NetworkPolicy", "deny-all")["spec"];
        assert_eq!(deny, &json!({ "podSelector": {}, "policyTypes": ["Ingress", "Egress"] }));
    }
}
