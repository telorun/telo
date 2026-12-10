//! What `<prefix>-edge` holds: the namespace, its `deny-all` NetworkPolicy and copies of the Secrets its pods pull
//! with and an Ingress's certificate is; the proxy's objects, computed from its configuration and the hosts the
//! routing layer leads to it — the Secret `proxy` holding the configuration, the Deployment `proxy` running the
//! pinned Caddy (its pods carrying the configuration's hash, so a new one rolls out), the Service `proxy`, its
//! NetworkPolicy (in only from the routing layer's data plane, out only to the cluster's DNS, the applications'
//! instances and addresses outside the cluster but `network.egressExcept`) and a route object per host; and the
//! session router's — the Secret `router` holding its control token, the Deployment `router` running `telo-router`
//! from the agent image its build was recorded with, the Service `router`, its NetworkPolicy (in from the data plane
//! and, for control, the agent's pod; out to sessions' pods and each share's relay) and the one route object of
//! `*.<base domain>`. Route objects are named after the Service they lead to. No Node twin.

use std::net::SocketAddr;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde_json::{json, Value};

use super::api::Resource;
use super::closure_objects::{agent_peer, AgentPlace};
use super::objects::{copies, data_plane, dns, namespace, outside, restricted_container, CopiedSecret, WORKLOAD, WORKLOAD_LABEL};
use super::router::{ROUTER, ROUTER_ANNOTATION, ROUTER_CONTROL_PORT, ROUTER_LISTEN_PORT, TOKEN_ENTRY};
use super::routing::{route_objects, CertificateSource, Layer, Protocol, Routed, RoutedPort};
use super::session_objects::{FRONT_ROLE, ROUTER_ROLE, SESSION_ROLE, SLOT_ROLE};
use super::settings::Settings;
use super::{MACHINE_LABEL, PROXY_ROLE, ROLE_LABEL};
use crate::bounds::{PROXY_CPU_MILLICORES, PROXY_GRACE, PROXY_MEMORY_MIB, ROUTER_CPU_MILLICORES, ROUTER_MEMORY_MIB};
use crate::machine::caddy::configuration::is_publicly_certifiable;

/// What the applier prunes them by.
pub const SCOPE: &str = "edge";
/// The name of the proxy's Deployment, Service, Secret and container.
pub const PROXY: &str = "proxy";
/// What the proxy listens on in its pod, and what its Service answers at.
pub const LISTEN_PORT: u16 = 8080;
pub const SERVICE_PORT: u16 = 80;
/// The configuration a pod of the proxy runs, on its template.
pub const CONFIGURATION_ANNOTATION: &str = "deploy.telo.run/configuration";
const CONFIGURATION_DIRECTORY: &str = "/etc/telo";
const CONFIGURATION_FILE: &str = "caddy.json";
/// The proxy's user on a machine, and in a cluster; the router's too.
const PROXY_USER: u64 = 65530;
/// Where the agent's image holds the router it carries.
const ROUTER_PROGRAM: &str = "/telo-router";
const ROUTER_REPLICAS: u64 = 2;

/// Each route object named after the Service it leads to, so the proxy's and the router's never share a name.
fn named_after(service: &str, mut routed: Routed) -> Routed {
    for (_, object) in &mut routed.objects {
        let name = object["metadata"]["name"].as_str().unwrap_or_default();
        object["metadata"]["name"] = json!(format!("{service}-{name}"));
    }
    routed
}

/// The routing objects leading `hosts` to the proxy's Service.
pub fn proxy_routes(layer: &Layer, settings: &Settings, hosts: &[RoutedPort]) -> Routed {
    named_after(PROXY, route_objects(layer, settings, &settings.edge_namespace(), PROXY, hosts))
}

/// How `*.<base>` has its one certificate: as capability `sessions` judges it (`sessions::wildcard_route`).
fn wildcard_certificate(settings: &Settings, layer: &Layer, base: &str) -> CertificateSource {
    match layer {
        Layer::Ingress { .. } if !settings.certificates.external => match is_publicly_certifiable(base) {
            true => CertificateSource::Acme,
            false => CertificateSource::Internal,
        },
        _ => CertificateSource::External,
    }
}

/// The one routing object leading `*.<base>` to the router's Service, named `router`: on an Ingress with one TLS
/// entry, the certificate of `certificates.dns01Issuer` or `internalIssuer`, else `routing.ingressTlsSecret`'s.
pub fn router_route(layer: &Layer, settings: &Settings, base: &str) -> Routed {
    let host = RoutedPort {
        host: format!("*.{base}"),
        port: SERVICE_PORT,
        protocol: Protocol::Http,
        certificate: wildcard_certificate(settings, layer, base),
    };
    let mut routed = route_objects(layer, settings, &settings.edge_namespace(), ROUTER, &[host]);
    for (_, object) in &mut routed.objects {
        object["metadata"]["name"] = json!(ROUTER);
    }
    routed
}

/// What `<prefix>-edge` holds whatever runs there: the namespace, `deny-all` and the copies of `copied`.
pub fn edge_namespace_objects(settings: &Settings, machine: &str, copied: &[CopiedSecret]) -> Vec<(Resource, Value)> {
    let name = settings.edge_namespace();
    let mut objects = vec![(Resource::namespaces(), namespace(settings, &name, machine, "edge", None))];
    objects.extend(copies(&name, copied));
    objects.push((Resource::network_policies(), policy(&name, "deny-all", json!({ "podSelector": {}, "policyTypes": ["Ingress", "Egress"] }))));
    objects
}

fn policy(namespace: &str, name: &str, spec: Value) -> Value {
    json!({
        "apiVersion": "networking.k8s.io/v1", "kind": "NetworkPolicy",
        "metadata": { "name": name, "namespace": namespace },
        "spec": spec,
    })
}

/// Where `instances.*` places a pod of the edge: Linux nodes of its node selector, with its tolerations.
fn placed(settings: &Settings, pod: &mut Value) {
    let placement = &settings.instances;
    let mut node_selector = serde_json::Map::new();
    node_selector.insert("kubernetes.io/os".to_owned(), json!("linux"));
    node_selector.extend(placement.node_selector.iter().map(|(key, value)| (key.clone(), json!(value))));
    pod["nodeSelector"] = json!(node_selector);
    if !placement.tolerations.is_empty() {
        pod["tolerations"] = json!(placement.tolerations);
    }
}

/// What pulls a pod of the edge: the copies of `image.pullSecrets` its namespace holds.
fn pulled(settings: &Settings, pod: &mut Value) {
    let pull = settings.pull_secrets(true, false);
    if !pull.is_empty() {
        pod["imagePullSecrets"] = json!(pull.iter().map(|name| json!({ "name": name })).collect::<Vec<_>>());
    }
}

/// The proxy's objects but its routes: `image` is the pinned Caddy by digest, `configuration` what it runs.
pub fn proxy_objects(settings: &Settings, layer: &Layer, image: &str, configuration: &Value) -> Vec<(Resource, Value)> {
    let name = settings.edge_namespace();
    let text = configuration.to_string();
    let digest = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, text.as_bytes());
    let hash: String = digest.as_ref().iter().map(|byte| format!("{byte:02x}")).collect();
    let mut objects = vec![(
        Resource::secrets(),
        json!({
            "apiVersion": "v1", "kind": "Secret", "type": "Opaque",
            "metadata": { "name": PROXY, "namespace": name },
            "data": { CONFIGURATION_FILE: STANDARD.encode(&text) },
        }),
    )];
    let quantities = json!({ "cpu": format!("{PROXY_CPU_MILLICORES}m"), "memory": format!("{PROXY_MEMORY_MIB}Mi") });
    let mut pod = json!({
        "automountServiceAccountToken": false,
        "enableServiceLinks": false,
        "securityContext": {
            "runAsNonRoot": true,
            "runAsUser": PROXY_USER,
            "runAsGroup": PROXY_USER,
            "seccompProfile": { "type": "RuntimeDefault" },
        },
        "containers": [{
            "name": PROXY,
            "image": image,
            "command": ["caddy"],
            "args": ["run", "--config", format!("{CONFIGURATION_DIRECTORY}/{CONFIGURATION_FILE}")],
            "ports": [{ "containerPort": LISTEN_PORT, "protocol": "TCP" }],
            "readinessProbe": { "tcpSocket": { "port": LISTEN_PORT }, "periodSeconds": 2, "failureThreshold": 1 },
            "resources": { "requests": quantities, "limits": quantities },
            "securityContext": {
                "allowPrivilegeEscalation": false,
                "readOnlyRootFilesystem": true,
                "runAsNonRoot": true,
                // The image's executable holds the capability to bind low ports, which an exec refuses where the
                // bounding set lacks it; nothing here binds one, and no new privilege is ever gained.
                "capabilities": { "drop": ["ALL"], "add": ["NET_BIND_SERVICE"] },
            },
            "volumeMounts": [
                { "name": "configuration", "mountPath": CONFIGURATION_DIRECTORY, "readOnly": true },
                { "name": "data", "mountPath": "/data" },
                { "name": "config", "mountPath": "/config" },
                { "name": "tmp", "mountPath": "/tmp" },
            ],
        }],
        "volumes": [
            { "name": "configuration", "secret": { "secretName": PROXY } },
            { "name": "data", "emptyDir": {} },
            { "name": "config", "emptyDir": {} },
            { "name": "tmp", "emptyDir": {} },
        ],
    });
    placed(settings, &mut pod);
    pulled(settings, &mut pod);
    let labels = json!({ ROLE_LABEL: PROXY_ROLE });
    objects.push((
        Resource::deployments(),
        json!({
            "apiVersion": "apps/v1", "kind": "Deployment",
            "metadata": { "name": PROXY, "namespace": name },
            "spec": {
                "replicas": 1,
                "selector": { "matchLabels": labels },
                "strategy": { "type": "RollingUpdate", "rollingUpdate": { "maxUnavailable": 0, "maxSurge": 1 } },
                "revisionHistoryLimit": 2,
                "template": {
                    "metadata": { "labels": labels, "annotations": { CONFIGURATION_ANNOTATION: hash } },
                    "spec": pod,
                },
            },
        }),
    ));
    objects.push((
        Resource::services(),
        json!({
            "apiVersion": "v1", "kind": "Service",
            "metadata": { "name": PROXY, "namespace": name },
            "spec": {
                "type": "ClusterIP",
                "selector": labels,
                "ports": [{ "name": "http", "port": SERVICE_PORT, "targetPort": LISTEN_PORT, "protocol": "TCP" }],
            },
        }),
    ));
    let instances = json!({
        "namespaceSelector": { "matchLabels": { ROLE_LABEL: "environment" } },
        "podSelector": { "matchLabels": { WORKLOAD_LABEL: WORKLOAD } },
    });
    let spec = json!({
        "podSelector": { "matchLabels": labels },
        "policyTypes": ["Ingress", "Egress"],
        "ingress": [{ "from": data_plane(settings, layer), "ports": [{ "protocol": "TCP", "port": LISTEN_PORT }] }],
        "egress": [dns(), { "to": [instances] }, { "to": outside(settings) }],
    });
    objects.push((Resource::network_policies(), policy(&name, PROXY, spec)));
    objects
}

/// What the session router is run with.
pub struct RouterPlace<'a> {
    /// The agent image the router build was recorded with, by digest: it carries `telo-router`.
    pub image: &'a str,
    /// The SHA-256 of that router build.
    pub sha256: &'a str,
    /// Its control token.
    pub token: &'a str,
    pub machine: &'a str,
    pub agent: &'a AgentPlace<'a>,
    /// The relay of every present share, which its hosts lead to.
    pub share_upstreams: &'a [SocketAddr],
}

/// The session router's objects but its route: two replicas of `telo-router`, replaced one at a time and only once
/// the new one is ready, which it is once it holds a table and listens.
pub fn router_objects(settings: &Settings, layer: &Layer, router: &RouterPlace) -> Vec<(Resource, Value)> {
    let name = settings.edge_namespace();
    let mut objects = vec![(
        Resource::secrets(),
        json!({
            "apiVersion": "v1", "kind": "Secret", "type": "Opaque", "immutable": true,
            "metadata": { "name": ROUTER, "namespace": name },
            "data": { TOKEN_ENTRY: STANDARD.encode(router.token) },
        }),
    )];
    let arguments = json!([
        "--listen", format!(":{ROUTER_LISTEN_PORT}"),
        "--control", format!(":{ROUTER_CONTROL_PORT}"),
        "--grace", PROXY_GRACE.as_secs().to_string(),
    ]);
    let mut container = restricted_container(ROUTER, router.image, ROUTER_MEMORY_MIB, ROUTER_CPU_MILLICORES, arguments);
    container["command"] = json!([ROUTER_PROGRAM]);
    container["env"] = json!([{
        "name": "TELO_ROUTER_CONTROL_TOKEN",
        "valueFrom": { "secretKeyRef": { "name": ROUTER, "key": TOKEN_ENTRY } },
    }]);
    container["ports"] = json!([
        { "name": "http", "containerPort": ROUTER_LISTEN_PORT, "protocol": "TCP" },
        { "name": "control", "containerPort": ROUTER_CONTROL_PORT, "protocol": "TCP" },
    ]);
    // It listens only once it holds a table: a pod with none is sent no request.
    container["readinessProbe"] = json!({ "tcpSocket": { "port": ROUTER_LISTEN_PORT }, "periodSeconds": 2, "failureThreshold": 1 });
    let labels = json!({ ROLE_LABEL: ROUTER_ROLE });
    let mut pod = json!({
        "automountServiceAccountToken": false,
        "enableServiceLinks": false,
        "terminationGracePeriodSeconds": PROXY_GRACE.as_secs() + 5,
        "securityContext": {
            "runAsNonRoot": true,
            "runAsUser": PROXY_USER,
            "runAsGroup": PROXY_USER,
            "seccompProfile": { "type": "RuntimeDefault" },
        },
        "containers": [container],
        "topologySpreadConstraints": [{
            "maxSkew": 1, "topologyKey": "kubernetes.io/hostname", "whenUnsatisfiable": "ScheduleAnyway",
            "labelSelector": { "matchLabels": labels },
        }],
    });
    placed(settings, &mut pod);
    pulled(settings, &mut pod);
    objects.push((
        Resource::deployments(),
        json!({
            "apiVersion": "apps/v1", "kind": "Deployment",
            "metadata": { "name": ROUTER, "namespace": name },
            "spec": {
                "replicas": ROUTER_REPLICAS,
                "selector": { "matchLabels": labels },
                "strategy": { "type": "RollingUpdate", "rollingUpdate": { "maxUnavailable": 0, "maxSurge": 1 } },
                "revisionHistoryLimit": 2,
                "template": {
                    "metadata": { "labels": labels, "annotations": { ROUTER_ANNOTATION: router.sha256 } },
                    "spec": pod,
                },
            },
        }),
    ));
    objects.push((
        Resource::services(),
        json!({
            "apiVersion": "v1", "kind": "Service",
            "metadata": { "name": ROUTER, "namespace": name },
            "spec": {
                "type": "ClusterIP",
                "selector": labels,
                "ports": [{ "name": "http", "port": SERVICE_PORT, "targetPort": ROUTER_LISTEN_PORT, "protocol": "TCP" }],
            },
        }),
    ));
    let sessions = json!({
        "namespaceSelector": { "matchLabels": { ROLE_LABEL: SESSION_ROLE, MACHINE_LABEL: router.machine } },
        "podSelector": { "matchExpressions": [{ "key": ROLE_LABEL, "operator": "In", "values": [FRONT_ROLE, SLOT_ROLE] }] },
    });
    let mut egress = vec![json!({ "to": [sessions] })];
    egress.extend(router.share_upstreams.iter().map(|upstream| {
        let cidr = match upstream {
            SocketAddr::V4(at) => format!("{}/32", at.ip()),
            SocketAddr::V6(at) => format!("{}/128", at.ip()),
        };
        json!({ "to": [{ "ipBlock": { "cidr": cidr } }], "ports": [{ "protocol": "TCP", "port": upstream.port() }] })
    }));
    let tcp = |port: u16| json!([{ "protocol": "TCP", "port": port }]);
    let spec = json!({
        "podSelector": { "matchLabels": labels },
        "policyTypes": ["Ingress", "Egress"],
        "ingress": [
            { "from": data_plane(settings, layer), "ports": tcp(ROUTER_LISTEN_PORT) },
            { "from": [agent_peer(router.agent)], "ports": tcp(ROUTER_CONTROL_PORT) },
        ],
        "egress": egress,
    });
    objects.push((Resource::network_policies(), policy(&name, ROUTER, spec)));
    objects
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(text: &str) -> Settings {
        Settings::of(&crate::config::Config::load(Some(text)).unwrap()).unwrap()
    }

    /// Each setting that takes sessions makes one route object, `router`, holding `*.<base>` with one certificate.
    #[test]
    fn the_session_hosts_are_one_route_object_with_one_certificate_per_issuer_setting() {
        let ingress = Layer::Ingress { class: Some("nginx".into()) };
        let one = |text: &str, layer: &Layer, base: &str| {
            let routed = router_route(layer, &settings(text), base);
            assert!(routed.refused.is_empty(), "{:?}", routed.refused);
            assert_eq!(routed.objects.len(), 1);
            let (_, object) = routed.objects.into_iter().next().unwrap();
            assert_eq!(object["metadata"]["name"], ROUTER);
            object
        };
        let dns = one("kubernetes: { certificates: { dns01Issuer: le-dns } }", &ingress, "apps.example.com");
        assert_eq!(dns["metadata"]["annotations"]["cert-manager.io/cluster-issuer"], "le-dns");
        let wildcard = "*.apps.example.com";
        assert_eq!(dns["spec"]["tls"], json!([{ "hosts": [wildcard], "secretName": super::super::routing::tls_secret(wildcard) }]));
        assert_eq!(dns["spec"]["rules"][0]["http"]["paths"][0]["backend"]["service"], json!({ "name": ROUTER, "port": { "number": 80 } }));
        let internal = one("kubernetes: { certificates: { internalIssuer: acme-ca } }", &ingress, "lab.internal");
        assert_eq!(internal["metadata"]["annotations"]["cert-manager.io/cluster-issuer"], "acme-ca");
        assert_eq!(internal["spec"]["tls"].as_array().unwrap().len(), 1);
        let external = "kubernetes: { certificates: { external: true }, routing: { ingressTlsSecret: acme-wildcard } }";
        let held = one(external, &ingress, "apps.example.com");
        assert_eq!(held["spec"]["tls"], json!([{ "hosts": [wildcard], "secretName": "edge-tls" }]));
        assert_eq!(held["metadata"]["annotations"], json!({}));
        let gateway = Layer::Gateway { version: "v1".into(), name: "public".into(), namespace: "gateway-system".into() };
        let route = one("{}", &gateway, "apps.example.com");
        assert_eq!((route["kind"].as_str(), &route["spec"]["hostnames"]), (Some("HTTPRoute"), &json!([wildcard])));
        // The proxy's route objects never share the router's name.
        let hosts = [RoutedPort { host: "shop.example.com".into(), port: SERVICE_PORT, protocol: Protocol::Http, certificate: CertificateSource::Acme }];
        let proxied = proxy_routes(&ingress, &settings("kubernetes: { certificates: { http01Issuer: le-http } }"), &hosts);
        assert!(proxied.objects[0].1["metadata"]["name"].as_str().unwrap().starts_with("proxy-"));
    }

    #[test]
    fn the_edge_s_pods_are_pulled_with_the_agent_image_s_pull_secrets() {
        let pulled = settings("kubernetes: { image: { pullSecrets: [acme-pull] } }");
        let ingress = Layer::Ingress { class: Some("nginx".into()) };
        let pod_of = |objects: Vec<(Resource, Value)>| {
            let (_, deployment) = objects.into_iter().find(|(resource, _)| *resource == Resource::deployments()).unwrap();
            deployment["spec"]["template"]["spec"].clone()
        };
        let image = "registry.example.com/caddy@sha256:1";
        let proxy = pod_of(proxy_objects(&pulled, &ingress, image, &json!({})));
        assert_eq!(proxy["imagePullSecrets"], json!([{ "name": "acme-pull" }]));
        let agent = AgentPlace { namespace: "telo-agent", relay_port: 8443, install: "acme" };
        let place = RouterPlace { image, sha256: "7", token: "t", machine: "m1", agent: &agent, share_upstreams: &[] };
        assert_eq!(pod_of(router_objects(&pulled, &ingress, &place))["imagePullSecrets"], json!([{ "name": "acme-pull" }]));
        // None named, none given.
        assert!(pod_of(proxy_objects(&settings("{}"), &ingress, image, &json!({}))).get("imagePullSecrets").is_none());
    }

    #[test]
    fn the_router_listens_on_a_host_less_port_so_an_ipv6_only_pod_accepts() {
        let ingress = Layer::Ingress { class: Some("nginx".into()) };
        let agent = AgentPlace { namespace: "telo-agent", relay_port: 8443, install: "acme" };
        let place = RouterPlace { image: "registry.example.com/telo@sha256:1", sha256: "7", token: "t", machine: "m1", agent: &agent, share_upstreams: &[] };
        let (_, deployment) = router_objects(&settings("{}"), &ingress, &place).into_iter().find(|(resource, _)| *resource == Resource::deployments()).unwrap();
        let arguments = &deployment["spec"]["template"]["spec"]["containers"][0]["args"];
        assert_eq!(arguments.as_array().unwrap()[..4], [json!("--listen"), json!(format!(":{ROUTER_LISTEN_PORT}")), json!("--control"), json!(format!(":{ROUTER_CONTROL_PORT}"))]);
    }
}
