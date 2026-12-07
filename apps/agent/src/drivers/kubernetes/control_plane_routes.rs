//! The hosts the control plane of this cluster's own target is answered at (the desired state's
//! `controlPlaneHosts`), each led by one route object in the agent's own namespace to the Service
//! `controlPlane.upstream` names, through the routing layer in force and with the certificate rules of an
//! environment's host. Their health is told per host in `facts.details.controlPlaneRoutes`. No Node twin.

use std::cell::RefCell;
use std::collections::BTreeMap;

use serde_json::{json, Value};
use telo_agent_protocol::RoutingState;
use tokio::time::Instant;

use super::api::Resource;
use super::driver::{Gate, Kubernetes};
use super::routing::{health, object_routing, route_objects, verdict, CertificateSource, Layer, Protocol, RoutedPort, EDGE_TLS_SECRET};
use super::settings::Settings;
use crate::bounds::ROUTE_PROGRAMMED_WITHIN;
use crate::config::Upstream;
use crate::machine::caddy::configuration::is_publicly_certifiable;

/// The applier's scope of these route objects.
const SCOPE: &str = "control-plane";
/// What every route object of it is named after.
const NAMED: &str = "control-plane";

/// How a host is routed: by a route object, or not, and why.
#[derive(Debug, Clone, PartialEq)]
enum Slot {
    Object { resource: Resource, name: String },
    Refused(String),
}

#[derive(Default)]
pub struct ControlPlaneRoutes {
    slots: RefCell<BTreeMap<String, Slot>>,
    /// When each host's route object was first wanted, which the layer has `ROUTE_PROGRAMMED_WITHIN` to take.
    since: RefCell<BTreeMap<String, Instant>>,
}

/// The Service `upstream` names in the agent's own namespace, and its port: `http://<service>.<namespace>.svc:<port>`
/// (or `.svc.cluster.local`, or the Service's name alone).
pub fn service_of(upstream: &Upstream, own_namespace: &str) -> Result<(String, u16), String> {
    let refused = || {
        format!(
            "controlPlane.upstream is to be http://<service>.{own_namespace}.svc:<port>, a Service of the agent's own \
             namespace, for the routing layer to lead the control plane's hosts to"
        )
    };
    let Upstream::Http { host, port } = upstream else { return Err(refused()) };
    let named = host.strip_suffix(".cluster.local").unwrap_or(host);
    let service = match named.split('.').collect::<Vec<_>>()[..] {
        [service] => service,
        [service, namespace] | [service, namespace, "svc"] if namespace == own_namespace => service,
        _ => return Err(refused()),
    };
    Ok((service.to_owned(), *port))
}

/// How a host of the control plane has its certificate: the wildcard of the default base domain where it is one label
/// below it and one is configured, else a public authority's where one vouches for it, else the internal issuer's.
pub fn certificate_of(settings: &Settings, layer: &Layer, base: Option<&str>, host: &str) -> CertificateSource {
    let below = base.is_some_and(|base| host.split_once('.').is_some_and(|(label, rest)| !label.is_empty() && rest == base));
    let wildcard = match layer {
        Layer::Ingress { .. } => settings.certificates.external || settings.routing.ingress_tls_secret.is_some(),
        // The Gateway's own listener holds the certificate of what it answers.
        Layer::Gateway { .. } => true,
        Layer::None => false,
    };
    match (below && wildcard, is_publicly_certifiable(host)) {
        (true, _) => CertificateSource::External,
        (false, true) => CertificateSource::Acme,
        (false, false) => CertificateSource::Internal,
    }
}

/// The route objects leading `hosts` to `service`, in the agent's own namespace: named after the control plane, and
/// on an Ingress with the wildcard Secret of the namespace (`routing.ingressTlsSecret`, never a copy).
pub fn route_objects_of(
    layer: &Layer,
    settings: &Settings,
    own_namespace: &str,
    service: &str,
    hosts: &[RoutedPort],
) -> (Vec<(Resource, Value)>, Vec<(String, String)>) {
    let mut routed = route_objects(layer, settings, own_namespace, service, hosts);
    for (_, object) in &mut routed.objects {
        let name = object["metadata"]["name"].as_str().unwrap_or_default();
        object["metadata"]["name"] = json!(format!("{NAMED}-{name}"));
        // Read without indexing: an index would add `tls: null`, which a route of a Gateway has no field for.
        let entries = object.get_mut("spec").and_then(|spec| spec.get_mut("tls")).and_then(Value::as_array_mut).into_iter().flatten();
        for entry in entries.filter(|entry| entry["secretName"] == EDGE_TLS_SECRET) {
            entry["secretName"] = json!(settings.routing.ingress_tls_secret);
        }
    }
    (routed.objects, routed.refused)
}

impl Kubernetes {
    /// Keeps a route object per host the control plane says it is answered at, and none where it says none.
    pub(super) async fn keep_control_plane_routes(&self) -> Result<(), String> {
        let hosts = self.context.get().and_then(|context| context.control_plane_hosts.borrow().clone());
        let (Some(local), Some(hosts)) = (self.config.control_plane.as_ref(), hosts) else { return Ok(()) };
        let routes = &self.control_plane_routes;
        if hosts.is_empty() || !matches!(self.gate(), Gate::Passed(_)) {
            if hosts.is_empty() {
                self.applier.forget(SCOPE).await.map_err(|error| format!("the control plane's routes are not removed: {}", error.why()))?;
                routes.slots.borrow_mut().clear();
                routes.since.borrow_mut().clear();
            }
            return Ok(());
        }
        let (service, port) = match service_of(&local.upstream, &self.own_namespace) {
            Ok(service) => service,
            Err(why) => {
                *routes.slots.borrow_mut() = hosts.iter().map(|host| (host.clone(), Slot::Refused(why.clone()))).collect();
                return Ok(());
            }
        };
        let base = self.base_domain();
        let wanted: Vec<RoutedPort> = hosts
            .iter()
            .map(|host| RoutedPort {
                host: host.clone(),
                port,
                protocol: Protocol::Http,
                certificate: certificate_of(&self.settings, &self.layer, base.as_deref(), host),
            })
            .collect();
        let (objects, refused) = route_objects_of(&self.layer, &self.settings, &self.own_namespace, &service, &wanted);
        let mut slots: BTreeMap<String, Slot> = refused.into_iter().map(|(host, why)| (host, Slot::Refused(why))).collect();
        for host in &hosts {
            if let Some((resource, name)) = object_routing(&objects, host) {
                slots.insert(host.to_owned(), Slot::Object { resource, name });
            }
        }
        let kinds: Vec<Resource> = match &self.layer {
            Layer::Ingress { .. } => vec![Resource::ingresses()],
            Layer::Gateway { version, .. } => vec![Resource::http_routes(version)],
            Layer::None => Vec::new(),
        };
        match objects.is_empty() {
            true => self.applier.forget(SCOPE).await,
            false => self.applier.want(SCOPE, &kinds, objects).await,
        }
        .map_err(|error| format!("the control plane's routes are not applied: {}", error.why()))?;
        {
            let mut since = routes.since.borrow_mut();
            since.retain(|host, _| matches!(slots.get(host), Some(Slot::Object { .. })));
            for (host, slot) in &slots {
                if matches!(slot, Slot::Object { .. }) {
                    since.entry(host.clone()).or_insert_with(Instant::now);
                }
            }
        }
        *routes.slots.borrow_mut() = slots;
        Ok(())
    }

    /// How the routing layer takes each host of the control plane, as `facts.details.controlPlaneRoutes` says it.
    pub(super) fn control_plane_route_details(&self) -> Option<Value> {
        let slots = self.control_plane_routes.slots.borrow();
        if slots.is_empty() {
            return None;
        }
        let mut told = serde_json::Map::new();
        for (host, slot) in slots.iter() {
            let (routing, message) = match slot {
                Slot::Refused(why) => (RoutingState::Refused, Some(why.clone())),
                Slot::Object { resource, name } => {
                    let shown = self.applier.shown(resource, Some(&self.own_namespace), name);
                    let object = json!({ "status": shown.map(|shown| shown.status).unwrap_or_default() });
                    let since = self.control_plane_routes.since.borrow().get(host).copied();
                    let late = since.is_some_and(|since| since.elapsed() > ROUTE_PROGRAMMED_WITHIN);
                    health(&self.layer, &verdict(&self.layer, &object), late)
                }
            };
            told.insert(host.clone(), json!({ "routing": routing, "message": message }));
        }
        Some(Value::Object(told))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_upstream_is_a_service_of_the_agent_s_own_namespace() {
        let http = |host: &str| Upstream::Http { host: host.to_owned(), port: 8080 };
        for host in ["telo-control-plane.telo.svc", "telo-control-plane.telo.svc.cluster.local", "telo-control-plane.telo", "telo-control-plane"] {
            assert_eq!(service_of(&http(host), "telo"), Ok(("telo-control-plane".to_owned(), 8080)), "{host}");
        }
        for refused in [http("telo-control-plane.other.svc"), http("cp.example.com"), Upstream::Socket("/run/cp.sock".into())] {
            assert!(service_of(&refused, "telo").unwrap_err().contains("telo.svc"), "{refused:?}");
        }
    }

    #[test]
    fn a_gateway_route_holds_no_tls_and_an_ingress_names_the_wildcard_secret() {
        let settings = |text: &str| Settings::of(&crate::config::Config::load(Some(text)).unwrap()).unwrap();
        let hosts = [RoutedPort { host: "cp.apps.example.com".into(), port: 8080, protocol: Protocol::Http, certificate: CertificateSource::External }];
        let gateway = Layer::Gateway { version: "v1".into(), name: "public".into(), namespace: "gateway-system".into() };
        let (objects, refused) = route_objects_of(&gateway, &settings("kubernetes: { routing: { mode: auto } }"), "telo", "telo-control-plane", &hosts);
        assert!(refused.is_empty(), "{refused:?}");
        assert!(!objects.is_empty());
        for (_, object) in &objects {
            assert!(object["metadata"]["name"].as_str().unwrap().starts_with("control-plane-"), "{object}");
            assert!(object["spec"].get("tls").is_none(), "{object}");
        }

        let ingress = Layer::Ingress { class: Some("nginx".into()) };
        let external = settings("kubernetes: { routing: { ingressClassName: nginx, ingressTlsSecret: telo-wildcard }, certificates: { external: true } }");
        let (objects, _) = route_objects_of(&ingress, &external, "telo", "telo-control-plane", &hosts);
        assert_eq!(objects[0].1["spec"]["tls"][0]["secretName"], "telo-wildcard");
    }
}
