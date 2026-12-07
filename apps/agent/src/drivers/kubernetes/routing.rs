//! Routing, carried over from the k8s runner: which layer routes (`resolve`), the objects a route is made of on
//! it (`route_objects`), and whether that layer took a route (`verdict`, `health`), which is told apart from
//! whether the application answers. No Node twin.

use serde_json::{json, Value};
use telo_agent_protocol::RoutingState;

use super::api::{Cluster, Resource};
use super::settings::{Mode, Settings};

pub const GATEWAY_GROUP: &str = "gateway.networking.k8s.io";
/// Served versions of Gateway API, preferred first: a route posted at a version not served is a 404.
const GATEWAY_VERSIONS: [&str; 2] = ["v1", "v1beta1"];
/// What nominates the class an Ingress that names none goes to.
const DEFAULT_CLASS: &str = "ingressclass.kubernetes.io/is-default-class";
const ISSUER_ANNOTATION: &str = "cert-manager.io/cluster-issuer";
/// The backend protocol of the ingress-nginx family, which governs a whole Ingress.
const BACKEND_PROTOCOL: &str = "nginx.ingress.kubernetes.io/backend-protocol";
/// Where a copy of `routing.ingressTlsSecret` is in each application's namespace.
pub const EDGE_TLS_SECRET: &str = "edge-tls";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IngressClass {
    pub name: String,
    pub default: bool,
}

/// What the cluster routes with. A probe that failed is said as such, never folded into "none".
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Support {
    /// The served version of Gateway API, `None` where the group is not served.
    pub gateway_version: Option<String>,
    pub ingress_classes: Result<Vec<IngressClass>, String>,
}

/// The layer routes are made on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Layer {
    None,
    /// The class each Ingress names; `None` leaves it to the cluster's default class.
    Ingress {
        class: Option<String>,
    },
    Gateway {
        version: String,
        name: String,
        namespace: String,
    },
}

/// What the cluster has to route with, asked of it.
pub async fn detect(cluster: &Cluster) -> Support {
    let gateway_version = match cluster.get(&format!("/apis/{GATEWAY_GROUP}")).await {
        Ok(group) => {
            let served: Vec<&str> =
                group["versions"].as_array().into_iter().flatten().filter_map(|of| of["version"].as_str()).collect();
            let preferred = group["preferredVersion"]["version"].as_str();
            GATEWAY_VERSIONS.into_iter().find(|version| served.contains(version)).or(preferred).map(str::to_owned)
        }
        Err(_) => None,
    };
    let ingress_classes = match cluster.list(&Resource::ingress_classes(), None, "").await {
        Ok(listed) => Ok(listed
            .items
            .iter()
            .map(|class| IngressClass {
                name: class["metadata"]["name"].as_str().unwrap_or_default().to_owned(),
                default: class["metadata"]["annotations"][DEFAULT_CLASS].as_str() == Some("true"),
            })
            .collect()),
        Err(error) => Err(error.why()),
    };
    Support { gateway_version, ingress_classes }
}

/// A listener of the Gateway routes attach to: its protocol (`HTTP`, `HTTPS`, …) and the hostname it is limited to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listener {
    pub protocol: String,
    pub hostname: Option<String>,
}

/// The listeners of the layer's Gateway, read as it is now; `None` on another layer.
pub async fn gateway_listeners(cluster: &Cluster, layer: &Layer) -> Option<Result<Vec<Listener>, String>> {
    let Layer::Gateway { version, name, namespace } = layer else { return None };
    let resource = Resource::new(&format!("{GATEWAY_GROUP}/{version}"), "Gateway", "gateways", true);
    Some(match cluster.read(&resource, Some(namespace), name).await {
        Ok(Some(gateway)) => Ok(gateway["spec"]["listeners"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|listener| Listener {
                protocol: listener["protocol"].as_str().unwrap_or_default().to_owned(),
                hostname: listener["hostname"].as_str().map(str::to_owned),
            })
            .collect()),
        Ok(None) => Err(format!("Gateway {namespace}/{name} is not there")),
        Err(error) => Err(format!("Gateway {namespace}/{name} cannot be read: {}", error.why())),
    })
}

/// Whether a listener answers every host below `base` over TLS: an `HTTPS` one limited to no hostname, or to a
/// wildcard `base` is below or is.
pub fn serves_tls_below(listeners: &[Listener], base: &str) -> bool {
    let covers = |hostname: &str| {
        hostname.strip_prefix("*.").is_some_and(|suffix| base == suffix || base.ends_with(&format!(".{suffix}")))
    };
    listeners.iter().any(|listener| listener.protocol == "HTTPS" && listener.hostname.as_deref().is_none_or(covers))
}

/// The layer, decided once at the start so that a cluster nothing routes on refuses then, not with each route.
/// `auto` decides on what is configured (a named Gateway, then a class, then a class the cluster marked default)
/// before what is installed; two usable layers and nothing configured refuse.
pub fn resolve(settings: &Settings, support: &Support, agent_namespace: &str) -> Result<Layer, String> {
    let (routing, gateway) = (&settings.routing, &settings.gateway);
    let gateway_layer = |version: &str| Layer::Gateway {
        version: version.to_owned(),
        name: gateway.name.clone().unwrap_or_default(),
        namespace: gateway.namespace.clone().unwrap_or_else(|| agent_namespace.to_owned()),
    };
    let no_group = |what: &str| {
        format!("{what}, but this cluster does not serve {GATEWAY_GROUP}: install the Gateway API, or set routing.mode ingress")
    };
    match routing.mode {
        Mode::None => return Ok(Layer::None),
        Mode::Ingress => return Ok(Layer::Ingress { class: routing.ingress_class_name.clone() }),
        Mode::Gateway => {
            let version = support.gateway_version.as_deref().ok_or_else(|| no_group("routing.mode is gateway"))?;
            return Ok(gateway_layer(version));
        }
        Mode::Auto => {}
    }
    if gateway.name.is_some() {
        let version = support.gateway_version.as_deref().ok_or_else(|| no_group("gateway.name is set"))?;
        return Ok(gateway_layer(version));
    }
    if let Some(class) = &routing.ingress_class_name {
        return Ok(Layer::Ingress { class: Some(class.clone()) });
    }
    let classes = support.ingress_classes.as_ref();
    if classes.is_ok_and(|classes| classes.iter().any(|class| class.default)) {
        return Ok(Layer::Ingress { class: None });
    }
    let named: Vec<&str> =
        classes.map(|classes| classes.iter().map(|class| class.name.as_str()).collect()).unwrap_or_default();
    match (support.gateway_version.is_some(), named.as_slice()) {
        (true, [_, ..]) => Err(format!(
            "routing.mode auto found two usable layers, {} and Gateway API, and neither is configured. Set \
             routing.mode, gateway.name or routing.ingressClassName.",
            classes_said(&named)
        )),
        (true, []) => Err("routing.mode auto found Gateway API alone, and gateway.name names no Gateway for routes to \
                           attach to. Set gateway.name (and gateway.namespace where it is not the agent's)."
            .to_owned()),
        (false, [only]) => Ok(Layer::Ingress { class: Some((*only).to_owned()) }),
        (false, [_, _, ..]) => Err(format!(
            "routing.mode auto found {} and none of them is the cluster's default. Set routing.ingressClassName.",
            classes_said(&named)
        )),
        (false, []) => match &support.ingress_classes {
            Err(why) => Err(format!(
                "routing.mode auto cannot tell how this cluster routes: its IngressClasses cannot be listed ({why}) and \
                 {GATEWAY_GROUP} is not served. Grant list on ingressclasses, or set routing.mode."
            )),
            Ok(_) => Err(format!(
                "routing.mode auto found nothing to route with: no IngressClass, and {GATEWAY_GROUP} is not served. \
                 Install an Ingress controller or the Gateway API, or set routing.mode none."
            )),
        },
    }
}

fn classes_said(names: &[&str]) -> String {
    match names {
        [one] => format!("IngressClass {one}"),
        [rest @ .., last] => format!("IngressClasses {} and {last}", rest.join(", ")),
        [] => String::new(),
    }
}

/// The application protocol a routed port speaks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Protocol {
    Http,
    Https,
    Grpc,
}

impl Protocol {
    fn as_str(self) -> &'static str {
        match self {
            Self::Http => "http",
            Self::Https => "https",
            Self::Grpc => "grpc",
        }
    }
}

/// How a host has its certificate, as its route says.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CertificateSource {
    /// A public authority's, by ACME.
    Acme,
    /// The target's own authority's.
    Internal,
    /// Held outside Telo.
    External,
}

/// One public host and the port of the environment's Service it leads to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoutedPort {
    pub host: String,
    pub port: u16,
    pub protocol: Protocol,
    pub certificate: CertificateSource,
}

/// The objects of an environment's routes, and the hosts no object routes, each with why.
#[derive(Debug, Default)]
pub struct Routed {
    pub objects: Vec<(Resource, Value)>,
    pub refused: Vec<(String, String)>,
}

fn short_hash(text: &str) -> String {
    let digest = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, text.as_bytes());
    digest.as_ref()[..6].iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The Secret an issuer keeps a host's certificate in, beside the Ingress that names it.
pub fn tls_secret(host: &str) -> String {
    format!("tls-{}", short_hash(host))
}

/// The issuer a host's certificate comes from on an Ingress; `Ok(None)` where none is named.
fn issuer_of(settings: &Settings, route: &RoutedPort) -> Result<Option<String>, String> {
    let certificates = &settings.certificates;
    if certificates.external {
        return Ok(None);
    }
    match route.certificate {
        CertificateSource::External => Ok(None),
        CertificateSource::Internal => certificates.internal_issuer.clone().map(Some).ok_or_else(|| {
            "no public authority vouches for this host and certificates.internalIssuer names no issuer".to_owned()
        }),
        CertificateSource::Acme => {
            let wildcard = route.host.starts_with("*.");
            let issuer = match wildcard {
                true => certificates.dns01_issuer.clone(),
                false => certificates.http01_issuer.clone().or_else(|| certificates.dns01_issuer.clone()),
            };
            let wanted = if wildcard { "certificates.dns01Issuer" } else { "certificates.http01Issuer or dns01Issuer" };
            issuer
                .map(Some)
                .ok_or_else(|| format!("its certificate is a public authority's and {wanted} names no issuer"))
        }
    }
}

/// The routing objects of one namespace's routes, all leading to its Service `service`: on an Ingress one object
/// per protocol and issuer (an annotation governs a whole Ingress), on a Gateway one route per host. A Gateway
/// routes `http` alone; a host whose certificate has no issuer is not routed.
pub fn route_objects(
    layer: &Layer,
    settings: &Settings,
    namespace: &str,
    service: &str,
    routes: &[RoutedPort],
) -> Routed {
    let mut routed = Routed::default();
    match layer {
        Layer::None => {
            let why = "routing.mode is none: nothing routes this cluster's hosts";
            routed.refused = routes.iter().map(|route| (route.host.clone(), why.to_owned())).collect();
        }
        Layer::Ingress { class } => {
            let mut groups: std::collections::BTreeMap<(Protocol, Option<String>), Vec<&RoutedPort>> =
                Default::default();
            for route in routes {
                match issuer_of(settings, route) {
                    Ok(issuer) => groups.entry((route.protocol, issuer)).or_default().push(route),
                    Err(why) => routed.refused.push((route.host.clone(), why)),
                }
            }
            for ((protocol, issuer), routes) in groups {
                let name = match &issuer {
                    Some(issuer) => format!("routes-{}-{}", protocol.as_str(), short_hash(issuer)),
                    None => format!("routes-{}", protocol.as_str()),
                };
                routed.objects.push((
                    Resource::ingresses(),
                    ingress(settings, class, namespace, service, &name, protocol, issuer, &routes),
                ));
            }
        }
        Layer::Gateway { version, name, namespace: gateway_namespace } => {
            for route in routes {
                if route.protocol != Protocol::Http {
                    let why = format!(
                        "a Gateway routes http ports alone, and this one is {}: set routing.mode ingress",
                        route.protocol.as_str()
                    );
                    routed.refused.push((route.host.clone(), why));
                    continue;
                }
                let object = json!({
                    "apiVersion": format!("{GATEWAY_GROUP}/{version}"),
                    "kind": "HTTPRoute",
                    "metadata": { "name": format!("route-{}", short_hash(&route.host)), "namespace": namespace },
                    "spec": {
                        "parentRefs": [{ "group": GATEWAY_GROUP, "kind": "Gateway", "name": name, "namespace": gateway_namespace }],
                        "hostnames": [route.host],
                        "rules": [{ "backendRefs": [{ "name": service, "port": route.port }] }],
                    },
                });
                routed.objects.push((Resource::http_routes(version), object));
            }
        }
    }
    routed
}

/// The routing object among `objects` that routes `host`, by its kind and name.
pub fn object_routing(objects: &[(Resource, Value)], host: &str) -> Option<(Resource, String)> {
    objects.iter().find_map(|(resource, object)| {
        let rules = object["spec"]["rules"].as_array().into_iter().flatten();
        let hosts = object["spec"]["hostnames"].as_array().into_iter().flatten();
        let routes = match resource.kind.as_str() {
            "Ingress" => rules.into_iter().any(|rule| rule["host"] == host),
            "HTTPRoute" => hosts.into_iter().any(|name| name == host),
            _ => false,
        };
        let name = object["metadata"]["name"].as_str()?.to_owned();
        routes.then(|| (resource.clone(), name))
    })
}

#[allow(clippy::too_many_arguments)]
fn ingress(
    settings: &Settings,
    class: &Option<String>,
    namespace: &str,
    service: &str,
    name: &str,
    protocol: Protocol,
    issuer: Option<String>,
    routes: &[&RoutedPort],
) -> Value {
    let rules: Vec<Value> = routes
        .iter()
        .map(|route| {
            json!({
                "host": route.host,
                "http": { "paths": [{
                    "path": "/", "pathType": "Prefix",
                    "backend": { "service": { "name": service, "port": { "number": route.port } } },
                }] },
            })
        })
        .collect();
    let tls: Vec<Value> = match &issuer {
        // One certificate per host, which the issuer keeps in the Secret named.
        Some(_) => routes
            .iter()
            .map(|route| json!({ "hosts": [route.host], "secretName": tls_secret(&route.host) }))
            .collect(),
        None if settings.routing.ingress_tls_secret.is_some() => {
            let hosts: Vec<&str> = routes.iter().map(|route| route.host.as_str()).collect();
            vec![json!({ "hosts": hosts, "secretName": EDGE_TLS_SECRET })]
        }
        None => Vec::new(),
    };
    let mut annotations = serde_json::Map::new();
    if let Some(issuer) = issuer {
        annotations.insert(ISSUER_ANNOTATION.to_owned(), json!(issuer));
    }
    match protocol {
        Protocol::Http => {}
        Protocol::Https => drop(annotations.insert(BACKEND_PROTOCOL.to_owned(), json!("HTTPS"))),
        Protocol::Grpc => drop(annotations.insert(BACKEND_PROTOCOL.to_owned(), json!("GRPC"))),
    }
    let mut spec = json!({ "rules": rules });
    if let Some(class) = class {
        spec["ingressClassName"] = json!(class);
    }
    if !tls.is_empty() {
        spec["tls"] = json!(tls);
    }
    json!({
        "apiVersion": "networking.k8s.io/v1",
        "kind": "Ingress",
        "metadata": { "name": name, "namespace": namespace, "annotations": annotations },
        "spec": spec,
    })
}

/// What a routing layer said of a route's object.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    Programmed,
    Pending,
    Rejected(String),
}

/// An Ingress is programmed once its controller wrote an address: Ingress has no way to say no, so a class
/// nobody claims is told by the deadline. A Gateway route is accepted, or rejected with a reason, by the Gateway
/// it names.
pub fn verdict(layer: &Layer, object: &Value) -> Verdict {
    match layer {
        Layer::None => Verdict::Rejected("routing.mode is none".to_owned()),
        Layer::Ingress { .. } => {
            let assigned = object["status"]["loadBalancer"]["ingress"].as_array().is_some_and(|of| !of.is_empty());
            if assigned {
                Verdict::Programmed
            } else {
                Verdict::Pending
            }
        }
        Layer::Gateway { name, namespace, .. } => {
            let parents = object["status"]["parents"].as_array().into_iter().flatten();
            let ours = parents.into_iter().find(|parent| {
                let reference = &parent["parentRef"];
                reference["name"].as_str() == Some(name)
                    && reference["namespace"].as_str().is_none_or(|of| of == namespace)
            });
            let Some(ours) = ours else {
                return Verdict::Pending;
            };
            let condition = |kind: &str| {
                let conditions = ours["conditions"].as_array().into_iter().flatten();
                conditions.into_iter().find(|condition| condition["type"].as_str() == Some(kind)).cloned()
            };
            for kind in ["Accepted", "ResolvedRefs"] {
                if let Some(condition) =
                    condition(kind).filter(|condition| condition["status"].as_str() == Some("False"))
                {
                    let reason = condition["reason"].as_str().unwrap_or(kind);
                    let message = condition["message"].as_str().unwrap_or_default();
                    return Verdict::Rejected(
                        format!("Gateway {namespace}/{name} did not accept the route: {reason}. {message}")
                            .trim()
                            .to_owned(),
                    );
                }
            }
            match condition("Accepted").is_some_and(|condition| condition["status"].as_str() == Some("True")) {
                true => Verdict::Programmed,
                false => Verdict::Pending,
            }
        }
    }
}

/// How a route stands, from its object's verdict and how long it has waited for one: a route nobody claims within
/// the deadline is refused, with what would claim it.
pub fn health(layer: &Layer, verdict: &Verdict, waited_past_deadline: bool) -> (RoutingState, Option<String>) {
    match verdict {
        Verdict::Programmed => (RoutingState::Routed, None),
        Verdict::Rejected(why) => (RoutingState::Refused, Some(why.clone())),
        Verdict::Pending if !waited_past_deadline => (RoutingState::Pending, None),
        Verdict::Pending => {
            let why = match layer {
                Layer::Ingress { class: Some(class) } => {
                    format!("no Ingress controller claimed the route for IngressClass {class}")
                }
                Layer::Ingress { class: None } => {
                    "no Ingress controller claimed the route, which names no class".to_owned()
                }
                Layer::Gateway { name, namespace, .. } => {
                    format!("Gateway {namespace}/{name} said nothing of the route: is it there, and does it admit routes of this namespace?")
                }
                Layer::None => "routing.mode is none".to_owned(),
            };
            (RoutingState::Refused, Some(why))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::fake_cluster::FakeCluster;
    use super::*;

    fn settings(text: &str) -> Settings {
        let config = crate::config::Config::load(Some(text)).unwrap();
        Settings::of(&config).unwrap()
    }

    fn support(gateway: bool, classes: &[(&str, bool)]) -> Support {
        Support {
            gateway_version: gateway.then(|| "v1".to_owned()),
            ingress_classes: Ok(classes
                .iter()
                .map(|(name, default)| IngressClass { name: (*name).to_owned(), default: *default })
                .collect()),
        }
    }

    #[test]
    fn auto_takes_what_is_configured_before_what_is_installed_and_refuses_two_unconfigured_layers() {
        let auto = settings("{}");
        let refused = resolve(&auto, &support(true, &[("nginx", false)]), "telo-agent").unwrap_err();
        assert_eq!(
            refused,
            "routing.mode auto found two usable layers, IngressClass nginx and Gateway API, and neither is configured. \
             Set routing.mode, gateway.name or routing.ingressClassName."
        );
        let named_gateway = settings("kubernetes: { gateway: { name: public, namespace: gateway-system } }");
        assert_eq!(
            resolve(&named_gateway, &support(true, &[("nginx", false)]), "telo-agent").unwrap(),
            Layer::Gateway { version: "v1".into(), name: "public".into(), namespace: "gateway-system".into() }
        );
        let named_class = settings("kubernetes: { routing: { ingressClassName: nginx } }");
        assert_eq!(
            resolve(&named_class, &support(true, &[("nginx", false)]), "telo-agent").unwrap(),
            Layer::Ingress { class: Some("nginx".into()) }
        );
        // A class the cluster marked default is configuration too.
        assert_eq!(resolve(&auto, &support(true, &[("nginx", true)]), "a").unwrap(), Layer::Ingress { class: None });
        assert_eq!(
            resolve(&auto, &support(false, &[("traefik", false)]), "a").unwrap(),
            Layer::Ingress { class: Some("traefik".into()) }
        );
        assert!(resolve(&auto, &support(false, &[("a", false), ("b", false)]), "a")
            .unwrap_err()
            .contains("IngressClasses a and b"));
        assert!(resolve(&auto, &support(true, &[]), "a").unwrap_err().contains("Set gateway.name"));
        assert!(resolve(&auto, &support(false, &[]), "a").unwrap_err().contains("nothing to route with"));
        let unreadable = Support { gateway_version: None, ingress_classes: Err("forbidden".into()) };
        assert!(resolve(&auto, &unreadable, "a").unwrap_err().contains("cannot be listed (forbidden)"));
        assert!(resolve(&named_gateway, &support(false, &[]), "a").unwrap_err().contains("gateway.name is set"));
        let none = settings("kubernetes: { routing: { mode: none } }");
        assert_eq!(resolve(&none, &support(true, &[("x", false)]), "a").unwrap(), Layer::None);
        let own = settings("kubernetes: { gateway: { name: public } }");
        assert!(
            matches!(resolve(&own, &support(true, &[]), "telo-agent").unwrap(), Layer::Gateway { namespace, .. } if namespace == "telo-agent")
        );
    }

    #[tokio::test]
    async fn what_the_cluster_routes_with_is_asked_of_it() {
        let fake = FakeCluster::start().await;
        fake.serve_group(GATEWAY_GROUP, &["v1beta1"]);
        fake.put(
            &Resource::ingress_classes(),
            None,
            json!({
                "apiVersion": "networking.k8s.io/v1", "kind": "IngressClass",
                "metadata": { "name": "nginx", "annotations": { DEFAULT_CLASS: "true" } },
            }),
        );
        let found = detect(&fake.cluster()).await;
        assert_eq!(
            found,
            Support {
                gateway_version: Some("v1beta1".into()),
                ingress_classes: Ok(vec![IngressClass { name: "nginx".into(), default: true }]),
            }
        );
    }

    fn routes() -> Vec<RoutedPort> {
        vec![
            RoutedPort {
                host: "shop.example.com".into(),
                port: 8080,
                protocol: Protocol::Http,
                certificate: CertificateSource::Acme,
            },
            RoutedPort {
                host: "*.shop.example.com".into(),
                port: 8080,
                protocol: Protocol::Http,
                certificate: CertificateSource::Acme,
            },
            RoutedPort {
                host: "api.example.com".into(),
                port: 9443,
                protocol: Protocol::Grpc,
                certificate: CertificateSource::Acme,
            },
            RoutedPort {
                host: "shop.lab.internal".into(),
                port: 8080,
                protocol: Protocol::Http,
                certificate: CertificateSource::Internal,
            },
        ]
    }

    #[test]
    fn an_ingress_per_protocol_and_issuer_and_a_gateway_route_per_http_host() {
        let issuers = settings("kubernetes: { certificates: { http01Issuer: le-http, dns01Issuer: le-dns } }");
        let layer = Layer::Ingress { class: Some("nginx".into()) };
        let routed = route_objects(&layer, &issuers, "telo-app-shop", "app", &routes());
        assert_eq!(
            routed.refused,
            vec![(
                "shop.lab.internal".to_owned(),
                "no public authority vouches for this host and certificates.internalIssuer names no issuer".to_owned()
            )]
        );
        assert_eq!(routed.objects.len(), 3);
        let named = |prefix: &str, issuer: &str| -> Vec<&Value> {
            let objects = routed.objects.iter().map(|(_, object)| object);
            objects
                .filter(|object| {
                    object["metadata"]["name"].as_str().unwrap().starts_with(prefix)
                        && object["metadata"]["annotations"][ISSUER_ANNOTATION] == issuer
                })
                .collect()
        };
        let http = named("routes-http-", "le-http");
        assert_eq!(http.len(), 1);
        assert_eq!(http[0]["spec"]["ingressClassName"], "nginx");
        assert_eq!(http[0]["spec"]["rules"][0]["host"], "shop.example.com");
        assert_eq!(
            http[0]["spec"]["tls"][0],
            json!({ "hosts": ["shop.example.com"], "secretName": format!("tls-{}", short_hash("shop.example.com")) })
        );
        // A wildcard takes the DNS-01 issuer.
        let wildcard = named("routes-http-", "le-dns");
        assert_eq!(wildcard[0]["spec"]["rules"][0]["host"], "*.shop.example.com");
        let grpc = named("routes-grpc-", "le-http");
        assert_eq!(grpc[0]["metadata"]["annotations"][BACKEND_PROTOCOL], "GRPC");
        assert_eq!(
            grpc[0]["spec"]["rules"][0]["http"]["paths"][0]["backend"]["service"],
            json!({ "name": "app", "port": { "number": 9443 } })
        );

        let external = settings("kubernetes: { routing: { ingressClassName: nginx, ingressTlsSecret: telo-wildcard }, certificates: { external: true } }");
        let routed = route_objects(&layer, &external, "telo-app-shop", "app", &routes());
        assert!(routed.refused.is_empty());
        let http = routed.objects.iter().find(|(_, object)| object["metadata"]["name"] == "routes-http").unwrap();
        assert_eq!(http.1["spec"]["tls"][0]["secretName"], EDGE_TLS_SECRET);
        assert_eq!(http.1["metadata"]["annotations"], json!({}));

        let gateway =
            Layer::Gateway { version: "v1".into(), name: "public".into(), namespace: "gateway-system".into() };
        let routed = route_objects(&gateway, &external, "telo-app-shop", "app", &routes());
        assert_eq!(routed.objects.len(), 3);
        assert_eq!(routed.refused[0].0, "api.example.com");
        assert!(routed.refused[0].1.contains("a Gateway routes http ports alone"));
        let (resource, route) = &routed.objects[0];
        assert_eq!(resource.plural, "httproutes");
        assert_eq!(
            route["spec"]["parentRefs"][0],
            json!({ "group": GATEWAY_GROUP, "kind": "Gateway", "name": "public", "namespace": "gateway-system" })
        );
        assert_eq!(route["spec"]["rules"][0]["backendRefs"][0], json!({ "name": "app", "port": 8080 }));
        assert!(route_objects(&Layer::None, &external, "n", "app", &routes()).objects.is_empty());
    }

    #[test]
    fn route_health_is_what_the_layer_said_and_a_route_nobody_claims_is_refused_at_the_deadline() {
        let ingress = Layer::Ingress { class: Some("nginx".into()) };
        let unclaimed = json!({ "status": { "loadBalancer": {} } });
        assert_eq!(verdict(&ingress, &unclaimed), Verdict::Pending);
        assert_eq!(health(&ingress, &Verdict::Pending, false), (RoutingState::Pending, None));
        let (state, why) = health(&ingress, &Verdict::Pending, true);
        assert_eq!(
            (state, why.unwrap()),
            (RoutingState::Refused, "no Ingress controller claimed the route for IngressClass nginx".to_owned())
        );
        let claimed = json!({ "status": { "loadBalancer": { "ingress": [{ "ip": "192.0.2.1" }] } } });
        assert_eq!(health(&ingress, &verdict(&ingress, &claimed), true), (RoutingState::Routed, None));

        let gateway = Layer::Gateway { version: "v1".into(), name: "public".into(), namespace: "gw".into() };
        let parent = |status: &str, reason: &str| {
            json!({ "status": { "parents": [{
            "parentRef": { "name": "public", "namespace": "gw" },
            "conditions": [{ "type": "Accepted", "status": status, "reason": reason, "message": "listener admits no route of this namespace" }],
        }] } })
        };
        assert_eq!(verdict(&gateway, &parent("True", "Accepted")), Verdict::Programmed);
        let Verdict::Rejected(why) = verdict(&gateway, &parent("False", "NotAllowedByListeners")) else { panic!() };
        assert_eq!(why, "Gateway gw/public did not accept the route: NotAllowedByListeners. listener admits no route of this namespace");
        assert_eq!(verdict(&gateway, &json!({})), Verdict::Pending);
    }
}
