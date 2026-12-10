//! What the driver runs with: the `kubernetes` member of `config.yaml`, which the `telo-agent` chart renders from
//! its values and `config-schema.json` holds the shape of. No Node twin.

use std::collections::BTreeMap;

use serde::Deserialize;
use serde_json::Value;

use super::{IMAGE_ANNOTATION, INSTALL_LABEL};
use crate::config::{Config, IpRange};

/// What the pod is given its own image by, from its annotation `deploy.telo.run/image`.
pub const OWN_IMAGE_VARIABLE: &str = "TELO_AGENT_IMAGE";

const PREFIX: &str = "telo";
const CLOSURE_STORE_SIZE: &str = "20Gi";

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub namespace_prefix: String,
    /// The Helm release name, which every namespace the agent makes carries as `deploy.telo.run/install`: the
    /// install's identity, told by the chart and never derived.
    pub install: String,
    /// What pulls the agent's own image.
    pub image: AgentImage,
    /// The agent's own image, by digest, which the checks, the closure store and a preparation's own steps run: the
    /// pod's, never the configuration's (`TELO_AGENT_IMAGE`, from its annotation `deploy.telo.run/image`).
    #[serde(skip)]
    pub own_image: Option<String>,
    /// The ClusterRole the agent binds to its own ServiceAccount in each namespace it makes.
    pub namespace_role: Option<String>,
    /// The ValidatingAdmissionPolicy that confines the agent's account.
    pub confinement_policy: Option<String>,
    pub instances: Placement,
    pub runtime_image: RuntimeImage,
    pub routing: Routing,
    pub gateway: Gateway,
    pub certificates: Certificates,
    pub storage: Storage,
    pub closures: ClosureStore,
    pub network: Network,
    /// The Service in the agent's own namespace that leads to the relay a preparation reaches it through.
    pub relay_service: Option<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            namespace_prefix: PREFIX.to_owned(),
            install: String::new(),
            image: AgentImage::default(),
            own_image: None,
            namespace_role: None,
            confinement_policy: None,
            instances: Placement::default(),
            runtime_image: RuntimeImage::default(),
            routing: Routing::default(),
            gateway: Gateway::default(),
            certificates: Certificates::default(),
            storage: Storage::default(),
            closures: ClosureStore::default(),
            network: Network::default(),
            relay_service: None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Placement {
    pub architecture: Option<String>,
    pub node_selector: BTreeMap<String, String>,
    /// As the schema holds them, handed to the cluster as they are.
    pub tolerations: Vec<Value>,
    pub runtime_class_name: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentImage {
    /// Secrets of the agent's namespace that pull it, copied into every namespace that runs it.
    #[serde(default)]
    pub pull_secrets: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RuntimeImage {
    pub repository: Option<String>,
    pub pull_secrets: Vec<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Auto,
    Ingress,
    Gateway,
    None,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Routing {
    pub mode: Mode,
    pub ingress_class_name: Option<String>,
    pub ingress_tls_secret: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Gateway {
    pub name: Option<String>,
    pub namespace: Option<String>,
    pub data_plane_namespaces: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Certificates {
    #[serde(rename = "http01Issuer")]
    pub http01_issuer: Option<String>,
    #[serde(rename = "dns01Issuer")]
    pub dns01_issuer: Option<String>,
    pub internal_issuer: Option<String>,
    pub external: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Storage {
    pub storage_class: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
pub enum AccessMode {
    #[default]
    ReadWriteMany,
    ReadWriteOnce,
}

impl AccessMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ReadWriteMany => "ReadWriteMany",
            Self::ReadWriteOnce => "ReadWriteOnce",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ClosureStore {
    pub storage_class: Option<String>,
    pub size: String,
    pub access_mode: AccessMode,
}

impl Default for ClosureStore {
    fn default() -> Self {
        Self { storage_class: None, size: CLOSURE_STORE_SIZE.to_owned(), access_mode: AccessMode::default() }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Network {
    pub egress_except: Vec<IpRange>,
}

impl Settings {
    /// The configuration's member, held to what the schema cannot say.
    pub fn of(config: &Config) -> Result<Self, String> {
        let Some(member) = &config.kubernetes else {
            return Ok(Self::default());
        };
        let settings: Self =
            serde_json::from_value(member.clone()).map_err(|error| format!("/kubernetes does not read: {error}"))?;
        settings.check()?;
        Ok(settings)
    }

    fn check(&self) -> Result<(), String> {
        let (routing, gateway, certificates) = (&self.routing, &self.gateway, &self.certificates);
        if routing.mode == Mode::Gateway && gateway.name.is_none() {
            return Err(
                "/kubernetes/routing/mode is gateway and /kubernetes/gateway/name names none: a route names the \
                        Gateway it attaches to"
                    .to_owned(),
            );
        }
        if gateway.namespace.is_some() && gateway.name.is_none() {
            return Err("/kubernetes/gateway/namespace is given without /kubernetes/gateway/name".to_owned());
        }
        if routing.mode == Mode::Gateway && routing.ingress_tls_secret.is_some() {
            return Err(
                "/kubernetes/routing/ingressTlsSecret is named, but routes are a Gateway's, whose listener holds \
                        the certificate: name it there and leave ingressTlsSecret out"
                    .to_owned(),
            );
        }
        let issuers = [&certificates.http01_issuer, &certificates.dns01_issuer, &certificates.internal_issuer];
        if certificates.external && issuers.iter().any(|issuer| issuer.is_some()) {
            return Err(
                "/kubernetes/certificates/external is true, and an issuer is named beside it: certificates are \
                        either held outside Telo or issued here"
                    .to_owned(),
            );
        }
        Ok(())
    }

    /// The agent's own image, by digest, or why there is none.
    pub fn agent_image(&self) -> Result<&str, String> {
        self.own_image.as_deref().ok_or_else(|| {
            format!("the agent's own image is not known ({OWN_IMAGE_VARIABLE}, which the pod is given from its annotation {IMAGE_ANNOTATION})")
        })
    }

    /// The role bound in each namespace the agent makes, or why there is none.
    pub fn namespace_role(&self) -> Result<&str, String> {
        let role = self.namespace_role.as_deref();
        role.ok_or_else(|| "kubernetes.namespaceRole names no ClusterRole: the agent binds it in each namespace it makes".to_owned())
    }

    /// The Helm release name every namespace the agent makes carries, or why there is none.
    pub fn install(&self) -> Result<&str, String> {
        match self.install.as_str() {
            "" => Err("kubernetes.install names no Helm release: every namespace the agent makes carries it as the install that owns it".to_owned()),
            install => Ok(install),
        }
    }

    /// What the driver does not open without, each said by name.
    pub fn required(&self) -> Result<(), String> {
        self.install()?;
        self.agent_image().map_err(|why| format!("{why}: every instance's `closure` init container runs it"))?;
        if self.relay_service.is_none() {
            return Err("kubernetes.relayService names no Service: preparations and the closure store's policies need the relay".to_owned());
        }
        self.namespace_role().map(drop)
    }

    /// Whether a namespace is one the agent makes: `<prefix>-state`, `-closures`, `-edge`, `-app-*`, `-session-*`
    /// and `-check-a|b|c`, and nothing else.
    pub fn owns(&self, namespace: &str) -> bool {
        let Some(rest) = namespace.strip_prefix(&format!("{}-", self.namespace_prefix)) else { return false };
        let below = |prefix: &str| rest.strip_prefix(prefix).is_some_and(|name| !name.is_empty());
        matches!(rest, "state" | "closures" | "edge" | "check-a" | "check-b" | "check-c") || below("app-") || below("session-")
    }

    /// Why a namespace of the agent's own naming that carries another install's label (or none) is not the agent's,
    /// or `None` where it is this install's.
    pub fn foreign(&self, namespace: &Value) -> Option<String> {
        let name = namespace["metadata"]["name"].as_str().unwrap_or_default();
        let held = namespace["metadata"]["labels"][INSTALL_LABEL].as_str();
        if held == Some(self.install.as_str()) {
            return None;
        }
        Some(match held {
            Some(other) => format!(
                "the namespace {name} is labelled {INSTALL_LABEL}: {other}, another install's, not this install's ({}); its name \
                 falls under kubernetes.namespacePrefix {}, which another install's names overlap: give each install a prefix \
                 no other's names begin with",
                self.install, self.namespace_prefix
            ),
            None => format!(
                "the namespace {name} is not labelled {INSTALL_LABEL}, so it was made by none of Telo's installs; its name \
                 falls under kubernetes.namespacePrefix {}: remove it or choose another kubernetes.namespacePrefix",
                self.namespace_prefix
            ),
        })
    }

    /// The Secrets a pod running the agent's image and the runtime's pulls with, each once.
    pub fn pull_secrets(&self, agent: bool, runtime: bool) -> Vec<String> {
        let mut names: Vec<String> = Vec::new();
        let agent_secrets = self.image.pull_secrets.iter().filter(|_| agent);
        for name in agent_secrets.chain(self.runtime_image.pull_secrets.iter().filter(|_| runtime)) {
            if !names.contains(name) {
                names.push(name.clone());
            }
        }
        names
    }

    fn namespace(&self, rest: &str) -> String {
        format!("{}-{rest}", self.namespace_prefix)
    }

    /// Where the ledger and the agent's own state are kept; it outlives the chart.
    pub fn state_namespace(&self) -> String {
        self.namespace("state")
    }

    pub fn closures_namespace(&self) -> String {
        self.namespace("closures")
    }

    pub fn edge_namespace(&self) -> String {
        self.namespace("edge")
    }

    /// An environment's, by the label it was given once and for good.
    pub fn session_namespace(&self, id: &str) -> String {
        self.namespace(&format!("session-{id}"))
    }

    pub fn app_namespace(&self, release: &str) -> String {
        self.namespace(&format!("app-{release}"))
    }

    /// One of the network check's three.
    pub fn check_namespace(&self, which: char) -> String {
        self.namespace(&format!("check-{which}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(text: &str) -> Result<Settings, String> {
        let config = Config::load(Some(text)).map_err(|refusal| refusal.message)?;
        Settings::of(&config)
    }

    #[test]
    fn what_the_chart_renders_is_read_and_held_to_what_the_schema_cannot_say() {
        assert_eq!(of("{}").unwrap(), Settings::default());
        let gateway = of("kubernetes:\n  namespacePrefix: acme\n  instances: { architecture: amd64, nodeSelector: { pool: apps }, tolerations: [{ key: dedicated, value: apps, effect: NoSchedule }], runtimeClassName: gvisor }\n  routing: { mode: auto }\n  gateway: { name: public, namespace: gateway-system, dataPlaneNamespaces: [gateway-system] }\n  certificates: { dns01Issuer: letsencrypt-dns, internalIssuer: telo-internal-ca }\n  storage: { storageClass: standard-rwo }\n  closures: { storageClass: standard-rwx, size: 50Gi, accessMode: ReadWriteMany }\n  network: { egressExcept: [10.0.0.0/8, 169.254.169.254/32] }").unwrap();
        assert_eq!(gateway.app_namespace("shop-x7"), "acme-app-shop-x7");
        assert_eq!(gateway.state_namespace(), "acme-state");
        assert_eq!(gateway.check_namespace('b'), "acme-check-b");
        assert_eq!(gateway.instances.tolerations.len(), 1);
        assert_eq!(gateway.network.egress_except[1].to_string(), "169.254.169.254/32");
        assert_eq!(gateway.closures.size, "50Gi");
        let mut images = of("kubernetes: { install: acme, image: { pullSecrets: [agent-pull, both] }, runtimeImage: { pullSecrets: [both, runtime-pull] }, relayService: telo-agent-relay, namespaceRole: telo-agent-namespace }").unwrap();
        assert!(images.required().unwrap_err().contains(OWN_IMAGE_VARIABLE));
        images.own_image = Some("registry.example.com/telo-agent@sha256:1".to_owned());
        assert_eq!(images.agent_image().unwrap(), "registry.example.com/telo-agent@sha256:1");
        images.required().unwrap();
        assert_eq!(images.pull_secrets(true, true), ["agent-pull", "both", "runtime-pull"]);
        assert_eq!(images.pull_secrets(true, false), ["agent-pull", "both"]);
        assert_eq!(images.relay_service.as_deref(), Some("telo-agent-relay"));
        images.namespace_role = None;
        assert!(images.required().unwrap_err().contains("kubernetes.namespaceRole"));
        images.install.clear();
        assert!(images.required().unwrap_err().contains("kubernetes.install"));
        for (namespace, owned) in [
            ("telo-state", true), ("telo-closures", true), ("telo-edge", true), ("telo-app-shop-x7", true),
            ("telo-session-s1", true), ("telo-check-b", true), ("telo-check-d", false), ("telo-app-", false),
            ("kube-system", false), ("telo-agent", false), ("acme-app-shop", false),
        ] {
            assert_eq!(images.owns(namespace), owned, "{namespace}");
        }
        let ingress =
            of("kubernetes: { routing: { mode: auto, ingressClassName: nginx, ingressTlsSecret: telo-wildcard }, certificates: { external: true } }")
                .unwrap();
        assert_eq!(ingress.namespace_prefix, "telo");
        assert!(ingress.certificates.external);
        for (text, why) in [
            ("kubernetes: { routing: { mode: gateway } }", "names the Gateway"),
            ("kubernetes: { gateway: { namespace: gw } }", "without /kubernetes/gateway/name"),
            ("kubernetes: { routing: { mode: gateway, ingressTlsSecret: t }, gateway: { name: g } }", "listener holds"),
            ("kubernetes: { certificates: { external: true, http01Issuer: le } }", "either held outside"),
            ("kubernetes: { namespacePrefix: Telo }", "/kubernetes/namespacePrefix"),
            ("kubernetes: { routing: { mode: mesh } }", "/kubernetes/routing/mode"),
            ("kubernetes: { closures: { size: 50GB } }", "/kubernetes/closures/size"),
            ("kubernetes: { image: \"registry.example.com/telo-agent@sha256:1\" }", "/kubernetes/image"),
            ("kubernetes: { image: { reference: \"registry.example.com/telo-agent@sha256:1\" } }", "/kubernetes/image"),
            (
                "kubernetes: { instances: { tolerations: [{ effect: Sometimes }] } }",
                "/kubernetes/instances/tolerations/0/effect",
            ),
        ] {
            let refused = of(text).unwrap_err();
            assert!(refused.contains(why), "{text}: {refused}");
        }
    }
}
