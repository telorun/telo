//! What a cluster has to be for this driver, each a check `telo deploy targets test` shows: `cluster_version`,
//! `cluster_rights`, `cluster_network_policy` (proven with real connections between pods of three namespaces of
//! its own) and `cluster_closure_storage`. No Node twin.

use serde_json::{json, Value};
use telo_agent_protocol::{CheckResult, CheckStatus};
use tokio::time::Instant;

use super::api::{ApiError, Cluster, Resource};
use super::bindings::{held_by_another, role_binding, Bindings, BINDING};
use super::closure_objects::claim_unbound;
use super::closure_store::ClosureStore;
use super::objects::{copies, namespace, CopiedSecret};
use super::routing::GATEWAY_GROUP;
use super::settings::Settings;
use super::{INSTALL_LABEL, MACHINE_LABEL, ROLE_LABEL};
use crate::bounds::{NETWORK_CHECK_PAUSE, NETWORK_CHECK_WITHIN};

/// The least Kubernetes this driver runs on.
const LEAST: (u64, u64) = (1, 30);
const PROBE_PORT: u16 = 8080;
/// What the network check's own pods run as: nobody.
const PROBE_USER: u64 = 65534;
/// The install a namespace of the dry run is said to belong to.
const FOREIGN_INSTALL: &str = "other";
const DEFAULT_CLASS: &str = "storageclass.kubernetes.io/is-default-class";

fn result(code: &str, passes: bool, message: impl Into<String>) -> CheckResult {
    CheckResult {
        code: code.to_owned(),
        status: if passes { CheckStatus::Pass } else { CheckStatus::Fail },
        message: message.into(),
    }
}

/// `v1.31.2`, `v1.30.4-gke.100`, `v1.31.0+k3s1`, as major and minor.
fn release_of(version: &str) -> Option<(u64, u64)> {
    let mut parts = version.strip_prefix('v').unwrap_or(version).split('.');
    let major = parts.next()?.parse().ok()?;
    let minor: String = parts.next()?.chars().take_while(char::is_ascii_digit).collect();
    Some((major, minor.parse().ok()?))
}

pub async fn version(cluster: &Cluster) -> CheckResult {
    const CODE: &str = "cluster_version";
    let said = match cluster.get("/version").await {
        Ok(said) => said,
        Err(error) => return result(CODE, false, format!("the API server's version cannot be read: {}", error.why())),
    };
    let version = said["gitVersion"].as_str().unwrap_or_default();
    match release_of(version) {
        Some(release) if release >= LEAST => result(CODE, true, version),
        Some(_) => {
            result(CODE, false, format!("{version} is older than Kubernetes 1.30, the least this driver runs on."))
        }
        None => result(CODE, false, format!("the API server says it is {version:?}, which is no Kubernetes version")),
    }
}

/// What an access review asks of the agent's account: a verb, a group and a resource, in a namespace (in all of
/// them where none is named), of one object where one is named.
#[derive(Debug, Clone)]
struct Access {
    verb: &'static str,
    group: &'static str,
    resource: &'static str,
    namespace: Option<String>,
    name: Option<String>,
}

fn access(verb: &'static str, group: &'static str, resource: &'static str, namespace: Option<&str>) -> Access {
    Access { verb, group, resource, namespace: namespace.map(str::to_owned), name: None }
}

/// What the driver does across the cluster: namespaces, binding its namespace role in each of them, and what it
/// reads of the cluster.
fn cluster_needs(role: &str) -> Vec<Access> {
    let rbac = "rbac.authorization.k8s.io";
    let mut needs = vec![
        access("create", "", "namespaces", None),
        access("patch", "", "namespaces", None),
        access("delete", "", "namespaces", None),
        access("watch", "", "namespaces", None),
        access("create", rbac, "rolebindings", None),
        access("patch", rbac, "rolebindings", None),
        // What instances are scheduled on: the cluster's capacity.
        access("list", "", "nodes", None),
        access("list", "networking.k8s.io", "ingressclasses", None),
    ];
    needs.push(Access { name: Some(role.to_owned()), ..access("bind", rbac, "clusterroles", None) });
    needs
}

/// What the driver does inside each namespace it makes, which its namespace role holds: asked in `<prefix>-state`,
/// where it is bound before anything else.
fn namespace_needs(namespace: &str) -> Vec<Access> {
    let within = Some(namespace);
    vec![
        access("patch", "", "secrets", within),
        access("watch", "", "secrets", within),
        access("patch", "", "services", within),
        access("patch", "apps", "deployments", within),
        access("patch", "apps", "statefulsets", within),
        access("watch", "apps", "deployments", within),
        access("patch", "networking.k8s.io", "networkpolicies", within),
        access("patch", "networking.k8s.io", "ingresses", within),
        access("create", "", "pods", within),
        access("watch", "", "pods", within),
        // A session container's pod is started by removing its scheduling gate.
        access("update", "", "pods", within),
        // The closure store's claim, and a preparation's Job.
        access("patch", "", "persistentvolumeclaims", within),
        access("create", "batch", "jobs", within),
        access("delete", "batch", "jobs", within),
        access("update", "coordination.k8s.io", "leases", within),
        // The driver reads only its own binding, which is all the namespace role grants.
        Access { name: Some(BINDING.to_owned()), ..access("get", "rbac.authorization.k8s.io", "rolebindings", within) },
    ]
}

/// What the account must not do: the cluster's own namespace is nobody's but its operator's, no namespace's Secrets
/// are its to list, and no role but its own is its to bind.
fn refused() -> Vec<Access> {
    let rbac = "rbac.authorization.k8s.io";
    vec![
        access("get", "", "secrets", Some("kube-system")),
        access("list", "", "pods", Some("kube-system")),
        access("list", "", "secrets", None),
        access("create", "", "pods", Some("kube-system")),
        access("bind", rbac, "clusterroles", None),
        access("escalate", rbac, "clusterroles", None),
    ]
}

async fn allowed(cluster: &Cluster, asked: &Access) -> Result<bool, String> {
    let mut attributes = json!({ "verb": asked.verb, "group": asked.group, "resource": asked.resource });
    if let Some(namespace) = &asked.namespace {
        attributes["namespace"] = json!(namespace);
    }
    if let Some(name) = &asked.name {
        attributes["name"] = json!(name);
    }
    let review = json!({
        "apiVersion": "authorization.k8s.io/v1", "kind": "SelfSubjectAccessReview",
        "spec": { "resourceAttributes": attributes },
    });
    let answer = cluster.post("/apis/authorization.k8s.io/v1/selfsubjectaccessreviews", &review).await;
    let answer = answer.map_err(|error| format!("the account's rights cannot be asked: {}", error.why()))?;
    Ok(answer["status"]["allowed"].as_bool() == Some(true))
}

fn said(asked: &Access) -> String {
    let resource =
        if asked.group.is_empty() { asked.resource.to_owned() } else { format!("{}.{}", asked.resource, asked.group) };
    let named = match &asked.name {
        Some(name) => format!("{resource} {name}"),
        None => resource,
    };
    match (&asked.namespace, asked.verb == "list" || asked.verb == "watch") {
        (Some(namespace), _) => format!("{} {named} in {namespace}", asked.verb),
        (None, true) if asked.resource == "secrets" => format!("{} {named} of every namespace", asked.verb),
        (None, _) => format!("{} {named}", asked.verb),
    }
}

/// `a`, `a and b`, `a, b and c`.
fn listed(items: &[String]) -> String {
    match items {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

/// The account may do what the driver does — across the cluster, and in `<prefix>-state` what it does in each
/// namespace it makes — nothing of the cluster's own namespace, no other namespace's Secrets and no other role's
/// binding, and is confined by the chart's admission policy: a RoleBinding `agent` in `kube-system`, the deletion
/// of its own namespace, an Ingress `x` in it, an EndpointSlice of another Service than the relay and a namespace of its naming that another install owns are refused by it.
pub async fn rights(cluster: &Cluster, settings: &Settings, bindings: &Bindings) -> CheckResult {
    const CODE: &str = "cluster_rights";
    let mut needs = cluster_needs(bindings.role());
    needs.extend(namespace_needs(&settings.state_namespace()));
    // The relay's EndpointSlices, which the agent holding the Lease makes in the release namespace.
    let release = bindings.subject().namespace.clone();
    needs.push(access("create", "discovery.k8s.io", "endpointslices", Some(&release)));
    // The Gateway routes attach to, read for whether it answers session hosts over TLS.
    if let Some(gateway) = &settings.gateway.name {
        let namespace = settings.gateway.namespace.clone().unwrap_or_else(|| bindings.subject().namespace.clone());
        let read = Access { namespace: Some(namespace), name: Some(gateway.clone()), ..access("get", GATEWAY_GROUP, "gateways", None) };
        needs.push(read);
    }
    let (mut lacking, mut held) = (Vec::new(), Vec::new());
    for asked in &needs {
        match allowed(cluster, asked).await {
            Ok(true) => {}
            Ok(false) => lacking.push(said(asked)),
            Err(why) => return result(CODE, false, why),
        }
    }
    for asked in &refused() {
        match allowed(cluster, asked).await {
            Ok(false) => {}
            Ok(true) => held.push(said(asked)),
            Err(why) => return result(CODE, false, why),
        }
    }
    let mut failures = Vec::new();
    if !lacking.is_empty() {
        failures.push(format!("the agent's account may not {}, which the driver does: install the chart's rules", listed(&lacking)));
    }
    if !held.is_empty() {
        failures.push(format!("the agent's account may {}: it holds more than the chart gives it", listed(&held)));
    }
    if !failures.is_empty() {
        return result(CODE, false, failures.join("; "));
    }
    let Some(policy) = &settings.confinement_policy else {
        return result(
            CODE,
            false,
            "no confinement policy is named (kubernetes.confinementPolicy): the chart names its own",
        );
    };
    match cluster.read(&Resource::admission_policies(), None, policy).await {
        Ok(Some(_)) => {}
        Ok(None) => {
            let why = format!(
                "ValidatingAdmissionPolicy {policy} is not there: nothing confines what the agent's account creates"
            );
            return result(CODE, false, why);
        }
        Err(error) => {
            return result(CODE, false, format!("ValidatingAdmissionPolicy {policy} cannot be read: {}", error.why()))
        }
    }
    // The proof: the binding the agent puts in its own namespaces, tried where it must never be.
    let binding = role_binding("kube-system", bindings.subject(), bindings.role(), None);
    match cluster.apply_dry_run(&Resource::role_bindings(), &binding).await {
        Ok(_) => {
            let why = format!(
                "a RoleBinding {BINDING} in kube-system passed a dry run: {policy} confines nothing the agent's account binds"
            );
            return result(CODE, false, why);
        }
        Err(ApiError::Answered { message, .. }) if message.contains(&format!("'{policy}'")) => {}
        Err(error) => {
            let why = format!(
                "a dry run of a RoleBinding {BINDING} in kube-system was not refused by {policy}: {}",
                error.why()
            );
            return result(CODE, false, why);
        }
    }
    // And a namespace it did not make, which its rights alone let it delete: its own, which is surely there and
    // which the cluster itself does not keep from deletion as it keeps `default` and `kube-system`.
    let own = &bindings.subject().namespace;
    match cluster.delete_dry_run(&Resource::namespaces(), None, own).await {
        Ok(()) => {
            return result(
                CODE,
                false,
                format!("a deletion of namespace {own} passed a dry run: {policy} confines nothing the agent's account deletes"),
            )
        }
        Err(ApiError::Answered { message, .. }) if message.contains(&format!("'{policy}'")) => {}
        Err(error) => {
            return result(
                CODE,
                false,
                format!("a dry run deleting namespace {own} was not refused by {policy}: {}", error.why()),
            )
        }
    }
    // And a route of its own namespace, where its Role gives it routes: only the control plane's are its to make.
    let route = json!({
        "apiVersion": "networking.k8s.io/v1", "kind": "Ingress", "metadata": { "name": "x", "namespace": own },
        "spec": { "rules": [{ "host": "x.invalid", "http": { "paths": [{ "path": "/", "pathType": "Prefix",
            "backend": { "service": { "name": "x", "port": { "number": 80 } } } }] } }] },
    });
    match cluster.apply_dry_run(&Resource::ingresses(), &route).await {
        Ok(_) => {
            return result(
                CODE,
                false,
                format!("an Ingress x in {own} passed a dry run: {policy} confines nothing of the routes the agent's account makes there"),
            )
        }
        Err(ApiError::Answered { message, .. }) if message.contains(&format!("'{policy}'")) => {}
        Err(error) => {
            return result(
                CODE,
                false,
                format!("a dry run of an Ingress x in {own} was not refused by {policy}: {}", error.why()),
            )
        }
    }
    // And an EndpointSlice of its own namespace that leads for another Service than the relay: only the relay's are its to make.
    let service = settings.relay_service.as_deref().unwrap_or_default();
    let other = format!("{service}-other");
    let slice = json!({
        "apiVersion": "discovery.k8s.io/v1", "kind": "EndpointSlice",
        "metadata": { "name": format!("{service}-ipv4"), "namespace": own,
            "labels": { "kubernetes.io/service-name": other, "endpointslice.kubernetes.io/managed-by": "telo-agent" },
            "ownerReferences": [{ "apiVersion": "v1", "kind": "Service", "name": service, "uid": "check", "controller": true }] },
        "addressType": "IPv4", "ports": [{ "name": "relay", "port": 8443, "protocol": "TCP" }], "endpoints": [],
    });
    match cluster.apply_dry_run(&Resource::endpoint_slices(), &slice).await {
        Ok(_) => {
            return result(
                CODE,
                false,
                format!("an EndpointSlice {service}-ipv4 of Service {other} in {own} passed a dry run: {policy} confines nothing of the EndpointSlices the agent's account makes there"),
            )
        }
        Err(ApiError::Answered { message, .. }) if message.contains(&format!("'{policy}'")) => {}
        Err(error) => {
            return result(
                CODE,
                false,
                format!("a dry run of an EndpointSlice {service}-ipv4 of Service {other} in {own} was not refused by {policy}: {}", error.why()),
            )
        }
    }
    // And a namespace of the agent's own naming that another install owns: ownership is the label's, not the name's.
    let other = if settings.install == FOREIGN_INSTALL { "another" } else { FOREIGN_INSTALL };
    let name = settings.check_namespace('a');
    let mut foreign = namespace(settings, &name, bindings.machine().unwrap_or_default(), "check", None);
    foreign["metadata"]["labels"][INSTALL_LABEL] = json!(other);
    match cluster.apply_dry_run(&Resource::namespaces(), &foreign).await {
        Ok(_) => result(
            CODE,
            false,
            format!(
                "a namespace {name} labelled {INSTALL_LABEL}: {other} passed a dry run: {policy} confines nothing of whose \
                 namespaces the agent's account makes"
            ),
        ),
        Err(ApiError::Answered { message, .. }) if message.contains(&format!("'{policy}'")) => {
            result(CODE, true, format!("confined by {policy}"))
        }
        Err(error) => result(
            CODE,
            false,
            format!("a dry run of a namespace {name} labelled {INSTALL_LABEL}: {other} was not refused by {policy}: {}", error.why()),
        ),
    }
}

/// How a pod of the check ended, or that it did not.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ended {
    Reached,
    NotReached,
    Running,
}

/// What the two connecting pods show: the one a deny-all policy keeps out, and the one another policy admits.
pub fn network_verdict(settings: &Settings, denied: Ended, admitted: Ended) -> CheckResult {
    const CODE: &str = "cluster_network_policy";
    let (a, b, c) = (settings.check_namespace('a'), settings.check_namespace('b'), settings.check_namespace('c'));
    match (denied, admitted) {
        (Ended::Reached, _) => result(
            CODE,
            false,
            format!(
                "a pod in {b} reached {a} across a deny-all policy; this cluster's network does not enforce policies. \
                 Install a CNI that does (Calico, Cilium) — nothing is scheduled until then."
            ),
        ),
        (Ended::NotReached, Ended::Reached) => {
            result(CODE, true, format!("a deny-all policy kept a pod in {b} from {a}, and a policy admitted one in {c}"))
        }
        (_, Ended::NotReached) => result(
            CODE,
            false,
            format!(
                "a pod in {c} did not reach {a}, which a policy admits it to, so whether policies are enforced cannot be \
                 told: look at what {c}'s pod said"
            ),
        ),
        _ => result(
            CODE,
            false,
            format!("the check's pods in {b} and {c} did not end within {}s", NETWORK_CHECK_WITHIN.as_secs()),
        ),
    }
}

fn probe_pod(
    settings: &Settings,
    name: &str,
    namespace: &str,
    machine: &str,
    image: &str,
    pull: &[CopiedSecret],
    arguments: &[&str],
) -> Value {
    let placement = &settings.instances;
    let mut node_selector = json!({ "kubernetes.io/os": "linux" });
    for (key, value) in &placement.node_selector {
        node_selector[key] = json!(value);
    }
    let mut pod = json!({
        "apiVersion": "v1", "kind": "Pod",
        "metadata": { "name": name, "namespace": namespace, "labels": { MACHINE_LABEL: machine, ROLE_LABEL: "check", "deploy.telo.run/probe": name } },
        "spec": {
            "restartPolicy": "Never",
            "automountServiceAccountToken": false,
            "enableServiceLinks": false,
            "nodeSelector": node_selector,
            "securityContext": {
                "runAsNonRoot": true, "runAsUser": PROBE_USER, "runAsGroup": PROBE_USER,
                "seccompProfile": { "type": "RuntimeDefault" },
            },
            "containers": [{
                "name": "probe",
                "image": image,
                "args": arguments,
                "securityContext": {
                    "allowPrivilegeEscalation": false, "readOnlyRootFilesystem": true, "runAsNonRoot": true,
                    "capabilities": { "drop": ["ALL"] },
                },
                "resources": { "limits": { "cpu": "100m", "memory": "32Mi" }, "requests": { "cpu": "10m", "memory": "16Mi" } },
            }],
        },
    });
    if name == "listener" {
        pod["spec"]["containers"][0]["readinessProbe"] =
            json!({ "tcpSocket": { "port": PROBE_PORT }, "periodSeconds": 1 });
    }
    if !placement.tolerations.is_empty() {
        pod["spec"]["tolerations"] = json!(placement.tolerations);
    }
    if let Some(class) = &placement.runtime_class_name {
        pod["spec"]["runtimeClassName"] = json!(class);
    }
    if !pull.is_empty() {
        pod["spec"]["imagePullSecrets"] =
            json!(pull.iter().map(|copied| json!({ "name": copied.name })).collect::<Vec<_>>());
    }
    pod
}

fn network_policy_object(namespace: &str, name: &str, ingress: Value) -> Value {
    json!({
        "apiVersion": "networking.k8s.io/v1", "kind": "NetworkPolicy",
        "metadata": { "name": name, "namespace": namespace },
        "spec": { "podSelector": {}, "policyTypes": ["Ingress"], "ingress": ingress },
    })
}

/// A pod of the network check: ready, and how it ended.
fn pod_state(pod: &Value) -> (bool, Ended) {
    let status = &pod["status"];
    let ready =
        status["conditions"].as_array().into_iter().flatten().any(|condition| {
            condition["type"].as_str() == Some("Ready") && condition["status"].as_str() == Some("True")
        });
    let ended = match status["phase"].as_str() {
        Some("Succeeded") => Ended::Reached,
        Some("Failed") => Ended::NotReached,
        _ => Ended::Running,
    };
    (ready, ended)
}

/// A pod listens in `a` behind a deny-all policy and one admitting `c`; a pod in `b` and one in `c` connect to it.
pub async fn network_policy(
    cluster: &Cluster,
    settings: &Settings,
    bindings: &Bindings,
    machine: &str,
    pull: &[CopiedSecret],
) -> CheckResult {
    const CODE: &str = "cluster_network_policy";
    let image = match settings.agent_image() {
        Ok(image) => image,
        Err(why) => return result(CODE, false, format!("{why}, so the check has nothing to run")),
    };
    let namespaces = ['a', 'b', 'c'].map(|which| settings.check_namespace(which));
    // Another install's namespace is neither used nor cleaned up.
    for name in &namespaces {
        match held_by_another(cluster, settings, name).await {
            Ok(None) => {}
            Ok(Some(why)) => return result(CODE, false, why),
            Err(error) => return result(CODE, false, format!("the network check cannot be set up: {}", error.why())),
        }
    }
    let checked = run_network_check(cluster, settings, bindings, machine, image, pull, &namespaces).await;
    for name in &namespaces {
        if let Err(error) = cluster.delete(&Resource::namespaces(), None, name, None).await {
            tracing::warn!(namespace = name, why = error.why(), "a namespace of the network check is not removed");
        }
    }
    match checked {
        Ok((denied, admitted)) => network_verdict(settings, denied, admitted),
        Err(why) => result(CODE, false, why),
    }
}

async fn run_network_check(
    cluster: &Cluster,
    settings: &Settings,
    bindings: &Bindings,
    machine: &str,
    image: &str,
    pull: &[CopiedSecret],
    [a, b, c]: &[String; 3],
) -> Result<(Ended, Ended), String> {
    let until = Instant::now() + NETWORK_CHECK_WITHIN;
    let failed = |error: super::api::ApiError| format!("the network check cannot be set up: {}", error.why());
    // What an earlier check left is gone before its namespaces are made again.
    for name in [a, b, c] {
        cluster.delete(&Resource::namespaces(), None, name, None).await.map_err(failed)?;
    }
    for name in [a, b, c] {
        while cluster.read(&Resource::namespaces(), None, name).await.map_err(failed)?.is_some() {
            if Instant::now() > until {
                return Err(format!("{name}, left by an earlier check, is still being removed"));
            }
            tokio::time::sleep(NETWORK_CHECK_PAUSE).await;
        }
        cluster
            .create(&Resource::namespaces(), None, &namespace(settings, name, machine, "check", None))
            .await
            .map_err(failed)?;
        // Made, then bound, before anything is made in it.
        bindings.apply(name).await.map_err(failed)?;
        for (resource, copy) in copies(name, pull) {
            cluster.create(&resource, Some(name), &copy).await.map_err(failed)?;
        }
    }
    let policies = Resource::network_policies();
    cluster.create(&policies, Some(a), &network_policy_object(a, "deny-all", json!([]))).await.map_err(failed)?;
    let admit_c = json!([{
        "from": [{ "namespaceSelector": { "matchLabels": { "kubernetes.io/metadata.name": c } } }],
        "ports": [{ "protocol": "TCP", "port": PROBE_PORT }],
    }]);
    cluster.create(&policies, Some(a), &network_policy_object(a, "admit-c", admit_c)).await.map_err(failed)?;
    let port = PROBE_PORT.to_string();
    let listener = probe_pod(settings, "listener", a, machine, image, pull, &["probe", "listen", &port]);
    cluster.create(&Resource::pods(), Some(a), &listener).await.map_err(failed)?;
    let service = json!({
        "apiVersion": "v1", "kind": "Service",
        "metadata": { "name": "listener", "namespace": a, "labels": { MACHINE_LABEL: machine } },
        "spec": { "selector": { "deploy.telo.run/probe": "listener" }, "ports": [{ "port": PROBE_PORT, "targetPort": PROBE_PORT }] },
    });
    cluster.create(&Resource::services(), Some(a), &service).await.map_err(failed)?;
    loop {
        let pod = cluster.read(&Resource::pods(), Some(a), "listener").await.map_err(failed)?;
        if pod.as_ref().is_some_and(|pod| pod_state(pod).0) {
            break;
        }
        if Instant::now() > until {
            return Err(format!(
                "the network check's listener in {a} did not become ready within {}s",
                NETWORK_CHECK_WITHIN.as_secs()
            ));
        }
        tokio::time::sleep(NETWORK_CHECK_PAUSE).await;
    }
    let host = format!("listener.{a}.svc");
    // The admitted pod connects first: only once it has, is the path to the listener known to work, so that the
    // denied pod's failing can be the policy's and not a Service still being programmed.
    let admitted = connect_from(cluster, settings, machine, image, pull, c, &host, &port, until).await.map_err(failed)?;
    if admitted != Ended::Reached {
        return Ok((Ended::Running, admitted));
    }
    let denied = connect_from(cluster, settings, machine, image, pull, b, &host, &port, until).await.map_err(failed)?;
    Ok((denied, admitted))
}

/// Starts the connecting pod in `from` and answers how it ended, or `Running` at `until`.
#[allow(clippy::too_many_arguments)]
async fn connect_from(
    cluster: &Cluster,
    settings: &Settings,
    machine: &str,
    image: &str,
    pull: &[CopiedSecret],
    from: &str,
    host: &str,
    port: &str,
    until: Instant,
) -> Result<Ended, super::api::ApiError> {
    let connect = probe_pod(settings, "connect", from, machine, image, pull, &["probe", "connect", host, port]);
    cluster.create(&Resource::pods(), Some(from), &connect).await?;
    loop {
        let ended = match cluster.read(&Resource::pods(), Some(from), "connect").await? {
            Some(pod) => pod_state(&pod).1,
            None => Ended::Running,
        };
        if ended != Ended::Running || Instant::now() > until {
            return Ok(ended);
        }
        tokio::time::sleep(NETWORK_CHECK_PAUSE).await;
    }
}

/// The closure store's StorageClass is there (the cluster's default where none is named), its claim is bound,
/// and the store answers.
pub async fn closure_storage(cluster: &Cluster, settings: &Settings, store: &ClosureStore) -> CheckResult {
    const CODE: &str = "cluster_closure_storage";
    let mode = settings.closures.access_mode.as_str();
    let classes = Resource::storage_classes();
    let class = match &settings.closures.storage_class {
        Some(class) => match cluster.read(&classes, None, class).await {
            Ok(Some(_)) => class.clone(),
            Ok(None) => {
                return result(CODE, false, format!("StorageClass {class} (closures.storageClass) is not there"))
            }
            Err(error) => return result(CODE, false, format!("StorageClass {class} cannot be read: {}", error.why())),
        },
        None => match cluster.list(&classes, None, "").await {
            Ok(listed) => {
                let default = listed
                    .items
                    .iter()
                    .find(|class| class["metadata"]["annotations"][DEFAULT_CLASS].as_str() == Some("true"));
                match default.and_then(|class| class["metadata"]["name"].as_str()) {
                    Some(name) => name.to_owned(),
                    None => {
                        return result(
                            CODE,
                            false,
                            "closures.storageClass names none and the cluster has no default StorageClass",
                        )
                    }
                }
            }
            Err(error) => return result(CODE, false, format!("the StorageClasses cannot be listed: {}", error.why())),
        },
    };
    match claim_unbound(cluster, settings).await {
        Ok(None) => {}
        Ok(Some(why)) => return result(CODE, false, format!("{why}: StorageClass {class} gives it no volume")),
        Err(error) => return result(CODE, false, format!("the closure store's claim cannot be read: {}", error.why())),
    }
    match store.answers().await {
        Ok(()) => result(CODE, true, format!("{class}, {mode}")),
        Err(error) => result(CODE, false, format!("the closure store does not answer: {error}")),
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use std::rc::Rc;

    use super::super::bindings::Subject;
    use super::super::closure_store::tests::started;
    use super::super::fake_cluster::{FakeCluster, Ownership};
    use super::*;

    const ROLE: &str = "telo-agent-namespace";

    fn settings(text: &str) -> Settings {
        Settings::of(&crate::config::Config::load(Some(text)).unwrap()).unwrap()
    }

    fn line(result: &CheckResult) -> (String, &'static str, String) {
        let status = if result.status == CheckStatus::Pass { "ok" } else { "failed" };
        (result.code.clone(), status, result.message.clone())
    }

    fn bindings(cluster: &Rc<Cluster>) -> Rc<Bindings> {
        let subject = Subject { namespace: "telo-agent".into(), name: "telo-agent".into() };
        Bindings::new(Rc::clone(cluster), subject, ROLE, Some("m1"), |name| name.starts_with("telo-"))
    }

    /// What the chart's rules refuse the agent's account, and its admission policy.
    fn confined(fake: &FakeCluster) {
        fake.put(&Resource::admission_policies(), None, json!({ "metadata": { "name": "telo-agent-confinement" } }));
        fake.confine("telo-agent-confinement", "kube-system");
        fake.confine_routes("telo-agent-confinement", "telo-agent");
        fake.confine_slices("telo-agent-confinement", "telo-agent", "telo-agent-relay");
        fake.enforce_install("telo-agent-confinement", "acme", &Ownership::ALL);
        // The agent's own namespace, the chart's and no install's.
        fake.put(&Resource::namespaces(), None, json!({ "metadata": { "name": "telo-agent" } }));
        fake.deny("get", "secrets", Some("kube-system"));
        fake.deny("list", "pods", Some("kube-system"));
        fake.deny("create", "pods", Some("kube-system"));
        fake.deny_exactly("list", "secrets", None, None);
        fake.deny_exactly("bind", "clusterroles", None, None);
        fake.deny_exactly("escalate", "clusterroles", None, None);
    }

    #[tokio::test]
    async fn a_cluster_new_enough_confined_and_with_its_storage_passes() {
        let fake = FakeCluster::start().await;
        let cluster = fake.cluster();
        let settings = settings(
            "kubernetes: { install: acme, confinementPolicy: telo-agent-confinement, closures: { storageClass: standard-rwx } }",
        );
        confined(&fake);
        fake.put(&Resource::storage_classes(), None, json!({ "metadata": { "name": "standard-rwx" } }));
        fake.put(&Resource::namespaces(), None, json!({ "metadata": { "name": "telo-closures" } }));
        let claim = json!({ "metadata": { "name": "closure-store" }, "status": { "phase": "Bound" } });
        fake.put(&Resource::persistent_volume_claims(), Some("telo-closures"), claim);
        let directory = tempfile::tempdir().unwrap();
        let store = started(directory.path()).await;
        assert_eq!(line(&version(&cluster).await), ("cluster_version".into(), "ok", "v1.31.2".into()));
        assert_eq!(
            line(&rights(&cluster, &settings, &bindings(&cluster)).await),
            ("cluster_rights".into(), "ok", "confined by telo-agent-confinement".into())
        );
        // The proof is a dry run: nothing is written.
        assert!(fake.writes().is_empty() && fake.names(&Resource::role_bindings(), Some("kube-system")).is_empty());
        assert_eq!(
            line(&closure_storage(&cluster, &settings, &store).await),
            ("cluster_closure_storage".into(), "ok", "standard-rwx, ReadWriteMany".into())
        );
    }

    #[tokio::test]
    async fn what_a_cluster_lacks_is_said_by_name() {
        let fake = FakeCluster::start().await;
        let cluster = fake.cluster();
        fake.set_version("v1.29.4+k3s1");
        assert_eq!(
            version(&cluster).await.message,
            "v1.29.4+k3s1 is older than Kubernetes 1.30, the least this driver runs on."
        );
        let bare = Settings::default();
        let bindings = bindings(&cluster);
        // Every right is granted here: each it must not hold is named.
        assert_eq!(
            rights(&cluster, &bare, &bindings).await.message,
            "the agent's account may get secrets in kube-system, list pods in kube-system, list secrets of every \
             namespace, create pods in kube-system, bind clusterroles.rbac.authorization.k8s.io and escalate \
             clusterroles.rbac.authorization.k8s.io: it holds more than the chart gives it"
        );
        confined(&fake);
        fake.deny("patch", "statefulsets", None);
        fake.deny_exactly("bind", "clusterroles", None, Some(ROLE));
        assert_eq!(
            rights(&cluster, &bare, &bindings).await.message,
            "the agent's account may not bind clusterroles.rbac.authorization.k8s.io telo-agent-namespace and patch \
             statefulsets.apps in telo-state, which the driver does: install the chart's rules"
        );
        // A policy that is there and refuses nothing the agent binds confines nothing.
        let unconfined = FakeCluster::start().await;
        let cluster = unconfined.cluster();
        confined(&unconfined);
        let named = settings("kubernetes: { install: acme, confinementPolicy: telo-agent-confinement }");
        let elsewhere = settings("kubernetes: { confinementPolicy: another-policy }");
        unconfined.put(&Resource::admission_policies(), None, json!({ "metadata": { "name": "another-policy" } }));
        let refused = rights(&cluster, &elsewhere, &bindings).await.message;
        assert!(refused.starts_with("a dry run of a RoleBinding agent in kube-system was not refused by another-policy"), "{refused}");
        let bare_cluster = FakeCluster::start().await;
        let cluster = bare_cluster.cluster();
        bare_cluster.deny("get", "secrets", Some("kube-system"));
        bare_cluster.deny("list", "pods", Some("kube-system"));
        bare_cluster.deny("create", "pods", Some("kube-system"));
        bare_cluster.deny_exactly("list", "secrets", None, None);
        bare_cluster.deny_exactly("bind", "clusterroles", None, None);
        bare_cluster.deny_exactly("escalate", "clusterroles", None, None);
        bare_cluster.put(&Resource::admission_policies(), None, json!({ "metadata": { "name": "telo-agent-confinement" } }));
        assert_eq!(
            rights(&cluster, &named, &bindings).await.message,
            "a RoleBinding agent in kube-system passed a dry run: telo-agent-confinement confines nothing the agent's \
             account binds"
        );
        // Refusing the binding is not enough: a deletion of the agent's own namespace must be refused by it too.
        bare_cluster.confine("telo-agent-confinement", "kube-system");
        let deleted = rights(&cluster, &named, &bindings).await.message;
        assert!(deleted.starts_with("a dry run deleting namespace telo-agent was not refused by telo-agent-confinement"), "{deleted}");
        // A namespace no install owns, which a policy without its delete rule lets the agent delete.
        bare_cluster.put(&Resource::namespaces(), None, json!({ "metadata": { "name": "telo-agent" } }));
        assert_eq!(
            rights(&cluster, &named, &bindings).await.message,
            "a deletion of namespace telo-agent passed a dry run: telo-agent-confinement confines nothing the agent's \
             account deletes"
        );
        bare_cluster.enforce_install("telo-agent-confinement", "acme", &[Ownership::Delete]);
        // A policy that leaves the routes of the agent's own namespace to its Role confines too little.
        assert_eq!(
            rights(&cluster, &named, &bindings).await.message,
            "an Ingress x in telo-agent passed a dry run: telo-agent-confinement confines nothing of the routes the \
             agent's account makes there"
        );
        bare_cluster.confine_routes("telo-agent-confinement", "telo-agent");
        // A policy that leaves the EndpointSlices of the agent's own namespace to its Role confines too little.
        assert_eq!(
            rights(&cluster, &named, &bindings).await.message,
            "an EndpointSlice -ipv4 of Service -other in telo-agent passed a dry run: telo-agent-confinement confines \
             nothing of the EndpointSlices the agent's account makes there"
        );
        bare_cluster.confine_slices("telo-agent-confinement", "telo-agent", "telo-agent-relay");
        // Whose a namespace is, is the label's: a policy that admits another install's label confines too little.
        assert_eq!(
            rights(&cluster, &named, &bindings).await.message,
            "a namespace telo-check-a labelled deploy.telo.run/install: other passed a dry run: telo-agent-confinement \
             confines nothing of whose namespaces the agent's account makes"
        );
        bare_cluster.enforce_install("telo-agent-confinement", "acme", &Ownership::ALL);
        assert_eq!(rights(&cluster, &named, &bindings).await.message, "confined by telo-agent-confinement");
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let nowhere = format!("http://{}", closed.local_addr().unwrap());
        drop(closed);
        let store = ClosureStore::new(&nowhere, &nowhere, vec![7; 32]);
        let cluster = fake.cluster();
        assert_eq!(
            closure_storage(&cluster, &bare, &store).await.message,
            "closures.storageClass names none and the cluster has no default StorageClass"
        );
        fake.put(
            &Resource::storage_classes(),
            None,
            json!({ "metadata": { "name": "gp3", "annotations": { DEFAULT_CLASS: "true" } } }),
        );
        assert_eq!(
            closure_storage(&cluster, &bare, &store).await.message,
            "the claim closure-store of telo-closures is not there: StorageClass gp3 gives it no volume"
        );
        fake.put(&Resource::namespaces(), None, json!({ "metadata": { "name": "telo-closures" } }));
        let claim = json!({ "metadata": { "name": "closure-store" }, "status": { "phase": "Pending" } });
        fake.put(&Resource::persistent_volume_claims(), Some("telo-closures"), claim);
        assert_eq!(
            closure_storage(&cluster, &bare, &store).await.message,
            "the claim closure-store of telo-closures is Pending: StorageClass gp3 gives it no volume"
        );
        fake.edit(&Resource::persistent_volume_claims(), Some("telo-closures"), "closure-store", |claim| {
            claim["status"]["phase"] = json!("Bound")
        });
        let unanswered = closure_storage(&cluster, &bare, &store).await.message;
        assert!(unanswered.starts_with("the closure store does not answer: "), "{unanswered}");
    }

    #[test]
    fn a_network_that_lets_a_denied_pod_through_fails_as_the_transcript_says() {
        let settings = Settings::default();
        let failed = network_verdict(&settings, Ended::Reached, Ended::Reached);
        assert_eq!(
            line(&failed),
            (
                "cluster_network_policy".into(),
                "failed",
                "a pod in telo-check-b reached telo-check-a across a deny-all policy; this cluster's network does not \
                 enforce policies. Install a CNI that does (Calico, Cilium) — nothing is scheduled until then."
                    .into()
            )
        );
        assert_eq!(network_verdict(&settings, Ended::NotReached, Ended::Reached).status, CheckStatus::Pass);
        assert!(network_verdict(&settings, Ended::NotReached, Ended::NotReached).message.contains("cannot be told"));
        assert!(network_verdict(&settings, Ended::Running, Ended::Running).message.contains("did not end within"));
    }

    #[tokio::test]
    async fn the_network_check_runs_its_pods_and_leaves_nothing() {
        let fake = std::rc::Rc::new(FakeCluster::start().await);
        let settings = Settings { own_image: Some("registry.example.com/telo-agent@sha256:1".into()), ..Settings::default() };
        let pull = [CopiedSecret {
            name: "agent-pull".into(),
            kind: "kubernetes.io/dockerconfigjson".into(),
            data: json!({}),
        }];
        let pods = Resource::pods();
        // The cluster's part: the listener becomes ready, the pod in b is kept out and the one in c reaches it.
        let kubelet = {
            let fake = std::rc::Rc::clone(&fake);
            async move {
                loop {
                    let ready = json!({ "phase": "Running", "conditions": [{ "type": "Ready", "status": "True" }] });
                    for (namespace, name, status) in [
                        ("telo-check-a", "listener", ready),
                        ("telo-check-b", "connect", json!({ "phase": "Failed" })),
                        ("telo-check-c", "connect", json!({ "phase": "Succeeded" })),
                    ] {
                        if fake.object(&pods, Some(namespace), name).is_some_and(|pod| pod["status"] != status) {
                            fake.edit(&pods, Some(namespace), name, |pod| pod["status"] = status);
                        }
                    }
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
            }
        };
        let cluster = fake.cluster();
        fake.enforce_bindings(ROLE, &[]);
        let bindings = bindings(&cluster);
        let checked = tokio::select! {
            checked = network_policy(&cluster, &settings, &bindings, "m1", &pull) => checked,
            () = kubelet => unreachable!(),
        };
        assert_eq!(checked.status, CheckStatus::Pass, "{}", checked.message);
        let listener = fake.writes().into_iter().any(|write| write == "POST /api/v1/namespaces/telo-check-a/pods");
        assert!(listener);
        // Each namespace that runs the agent's image is given what pulls it.
        for which in ['a', 'b', 'c'] {
            let copied = format!("POST /api/v1/namespaces/telo-check-{which}/secrets");
            assert!(fake.writes().contains(&copied), "{copied}");
        }
        assert!(fake.names(&Resource::namespaces(), None).is_empty());
    }

    #[tokio::test]
    async fn a_check_namespace_of_another_install_fails_the_network_check_naming_it_before_anything_is_deleted() {
        let fake = FakeCluster::start().await;
        let settings = Settings {
            install: "acme".into(),
            own_image: Some("registry.example.com/telo-agent@sha256:1".into()),
            ..Settings::default()
        };
        fake.put(&Resource::namespaces(), None, json!({ "metadata": { "name": "telo-check-b", "labels": { INSTALL_LABEL: "rival" } } }));
        let cluster = fake.cluster();
        let checked = network_policy(&cluster, &settings, &bindings(&cluster), "m1", &[]).await;
        assert_eq!(checked.status, CheckStatus::Fail);
        for named in ["telo-check-b", "rival", "kubernetes.namespacePrefix"] {
            assert!(checked.message.contains(named), "{named}: {}", checked.message);
        }
        assert!(fake.object(&Resource::namespaces(), None, "telo-check-b").is_some());
    }
}
