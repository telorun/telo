//! The whole configuration of Caddy, computed from the table of routes and the machine's own configuration:
//! nothing of it is anywhere else. No Node twin.

use std::collections::{BTreeMap, BTreeSet};
use std::net::{IpAddr, SocketAddr};
use std::time::Duration;

use serde_json::{json, Map, Value};
use telo_agent_protocol::{CertificatePolicy, EdgeEndpoint, RouteAddress};

use crate::bounds::{CONTROL_PLANE_HOLD, PROXY_GRACE, REQUEST_HEADER_BYTES, ROUTER_HOLD, STREAM_CLOSE_DELAY};
use crate::config::{Config, Proxy, Upstream};
use crate::machine::edge::{EdgeRoute, ForwardTo, RouteTable, Upstreams, PEER_ADDRESS_PATH};
use crate::machine::forwards::same_address;

/// Where the proxy has what it is given, whatever runs it.
pub const ADMIN_DIRECTORY: &str = "/run/telo-deploy-proxy";
pub const ADMIN_SOCKET: &str = "admin.sock";
pub const BOOTSTRAP: &str = "/etc/telo/bootstrap.json";
pub const CERTIFICATES: &str = "/etc/telo/certificates";
pub const AUTHORITY: &str = "/etc/telo/ca";
pub const CONTROL_PLANE_DIRECTORY: &str = "/run/telo-control-plane";
pub const LOG_DIRECTORY: &str = "/var/log/telo-deploy-proxy";
pub const TLS_LOG: &str = "tls.log";

/// Where the authority's certificate is served, on the hosts it signs for.
const AUTHORITY_PATH: &str = "/.well-known/telo-ca.pem";
/// The label a family of hosts is asked for its certificate with.
const ANY_LABEL: &str = "telo";
const ZEROSSL: &str = "https://acme.zerossl.com/v2/DV90";

/// How long Caddy dials an upstream, and how long it pauses before it dials again while a request is held.
const UPSTREAM_DIAL: Duration = Duration::from_secs(1);
const UPSTREAM_TRY: Duration = Duration::from_millis(100);

/// Within how long of an upstream address beginning to accept a request held for it reaches it: one pause and one
/// dial.
pub fn retry_window() -> Duration {
    UPSTREAM_TRY + UPSTREAM_DIAL
}

/// A duration as Caddy reads it: whole seconds as such, else milliseconds.
fn caddy_duration(of: Duration) -> String {
    match of.subsec_millis() {
        0 => format!("{}s", of.as_secs()),
        _ => format!("{}ms", of.as_millis()),
    }
}

/// Where the proxy is configured from: the socket of its generation's own directory (behind [`ADMIN_DIRECTORY`]
/// where it runs in a root of its own), one socket of the machine's, or a loopback port where there are no
/// sockets (Windows).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AdminAt {
    Generation,
    Directory(std::path::PathBuf),
    Loopback(u16),
}

/// Where the proxy finds what it is given: its own root's paths, or, for a proxy run on the machine's own files
/// (the host driver), the machine's.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProxyPaths {
    pub admin: AdminAt,
    pub certificates: String,
    pub authority: String,
    pub control_plane: String,
    pub log: String,
}

impl Default for ProxyPaths {
    fn default() -> Self {
        Self {
            admin: AdminAt::Generation,
            certificates: CERTIFICATES.to_owned(),
            authority: AUTHORITY.to_owned(),
            control_plane: CONTROL_PLANE_DIRECTORY.to_owned(),
            log: LOG_DIRECTORY.to_owned(),
        }
    }
}

/// What a test has otherwise.
#[derive(Debug, Clone)]
pub struct EdgeOptions {
    /// The one address everything is listened on; all of the machine's where it is not given.
    pub bind: Option<IpAddr>,
    pub http: u16,
    pub https: u16,
    /// How long what a proxy holds goes on once it stops listening: Caddy's grace at a load, and the drain of
    /// one that another proxy replaced, which the engine is then given to stop it.
    pub grace: Duration,
    pub stream_close_delay: Duration,
    /// What the proxy is called, and the session router where a driver names it.
    pub name: String,
    pub router_name: String,
    /// An image the engine has already, in place of the pinned one.
    pub image: Option<String>,
    pub acme_client_image: Option<String>,
    /// Where the proxy finds what it is given.
    pub paths: ProxyPaths,
    /// A loopback `proxy.behind.listen` is listened at on the other family's loopback too, at the same port: where
    /// the proxy shares this program's network and that loopback is there (the host driver).
    pub loopback_twin: bool,
    /// Behind a cluster's routing layer, which leads hosts to `proxy.behind.listen` and appends whom it saw to
    /// `X-Forwarded-For`.
    pub routing_layer: Option<RoutingLayer>,
}

/// Behind a cluster's routing layer: what reaches the listener is its data plane, so the client is the hop the
/// layer appended to `X-Forwarded-For` — never the connection's address, the data plane's, nor an entry before that
/// hop, which a client wrote — and a peer is believed by that hop.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoutingLayer {
    /// Where another machine's edge reaches this one, answered at [`PEER_ADDRESS_PATH`]; none where the layer
    /// leads no such host here.
    pub edge_host: Option<String>,
}

const EVERY_ADDRESS: [&str; 2] = ["0.0.0.0/0", "::/0"];

/// The last entry of `X-Forwarded-For`, and the one before it.
const LAST_HOP: &str = r"([0-9A-Fa-f:.]+)\s*$";
const HOP_BEFORE_LAST: &str = r"([0-9A-Fa-f:.]+)\s*,\s*[0-9A-Fa-f:.]+\s*$";
/// Every line of `X-Forwarded-For` joined by `,`, in order: a layer that adds a line of its own leaves the client's
/// lines before it, and `header_regexp`, which takes the first line that matches, would take a client's.
const FORWARDED_FOR: &str = "{http.request.header.X-Forwarded-For}";

/// Takes the client's address from the `X-Forwarded-For` entry `pattern` captures, where there is one.
fn client_from(pattern: &str) -> Value {
    json!({
        "match": [{ "vars_regexp": { FORWARDED_FOR: { "name": "hop", "pattern": pattern } } }],
        "handle": [{ "handler": "vars", "client_ip": "{http.regexp.hop.1}" }],
    })
}

impl Default for EdgeOptions {
    fn default() -> Self {
        Self {
            bind: None,
            http: 80,
            https: 443,
            grace: PROXY_GRACE,
            stream_close_delay: STREAM_CLOSE_DELAY,
            name: "telo-deploy-proxy".to_owned(),
            router_name: crate::machine::router::ROUTER_NAME.to_owned(),
            image: None,
            acme_client_image: None,
            paths: ProxyPaths::default(),
            loopback_twin: false,
            routing_layer: None,
        }
    }
}

/// A route by whose it is and where.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct RouteKey(String, String, String);

impl RouteKey {
    pub fn new(environment_id: &str, need: &str, at: &RouteAddress) -> Self {
        let at = match at {
            RouteAddress::Host(of) => of.host.clone(),
            RouteAddress::Port(of) => format!(":{}", of.port),
            RouteAddress::Other(_) => "?".to_owned(),
        };
        Self(environment_id.to_owned(), need.to_owned(), at)
    }

    pub fn of(route: &EdgeRoute) -> Self {
        Self::new(&route.environment_id, &route.need, &route.at)
    }
}

/// A certificate of the operator's own, as it is in force.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Provided {
    pub hosts: Vec<String>,
    /// Its file's name below [`CERTIFICATES`].
    pub file: String,
}

/// The authority the machine signs by itself.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Authority {
    /// SHA-256 of the root (DER), lowercase hex.
    pub fingerprint: String,
    /// The root (PEM).
    pub certificate: String,
}

impl Authority {
    /// Another root is another authority: what one signed is never taken for the other's.
    fn id(&self) -> String {
        format!("telo-{}", self.fingerprint)
    }
}

/// The intermediate of the authority the control plane's tokens pin, which signs for the target's base domains:
/// what a client that pins that authority verifies.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Intermediate {
    /// SHA-256 of the intermediate (DER), lowercase hex: its files, and its name in Caddy.
    pub fingerprint: String,
    /// The authority that signed it (PEM).
    pub issuer: String,
    /// The only names it signs for, each with every name below it.
    pub domains: Vec<String>,
}

impl Intermediate {
    fn id(&self) -> String {
        format!("telo-{}", self.fingerprint)
    }

    /// Whether it signs for a host, `*.` first for a family of them.
    pub fn covers(&self, host: &str) -> bool {
        let name = host.strip_prefix("*.").unwrap_or(host);
        self.domains.iter().any(|domain| name == domain || name.strip_suffix(domain.as_str()).is_some_and(|rest| rest.ends_with('.')))
    }
}

#[derive(Debug)]
pub struct Asked<'a> {
    pub table: &'a RouteTable,
    pub config: &'a Config,
    pub options: &'a EdgeOptions,
    pub provided: &'a [Provided],
    pub authority: Option<&'a Authority>,
    /// What signs, in the authority's place, for the hosts it covers.
    pub intermediate: Option<&'a Intermediate>,
    /// Where the proxy asks whether a host's certificate may be issued on demand; none issues so before it.
    pub ask: Option<&'a str>,
    /// The file an ACME directory is verified by, below [`CERTIFICATES`].
    pub acme_authority: Option<&'a str>,
    /// The machine's own address, where no domain leads to it.
    pub machine: Option<IpAddr>,
}

impl Asked<'_> {
    /// The address another machine's edge reaches this one at: the one everything is listened on, where that is
    /// one, else the machine's own.
    fn edge_address(&self) -> Option<IpAddr> {
        self.options.bind.filter(|bind| !bind.is_unspecified()).or(self.machine)
    }
}

/// An address as a URL's authority writes it.
fn authority_of(address: IpAddr, port: Option<u16>) -> String {
    let host = match address {
        IpAddr::V6(address) => format!("[{address}]"),
        IpAddr::V4(address) => address.to_string(),
    };
    port.map_or(host.clone(), |port| format!("{host}:{port}"))
}

/// Where another machine's edge reaches this one, and what verifies it: behind a proxy of the operator's own its
/// listener, loopback or not, the machine's address where it listens on all of them; else the machine's own
/// address under its own authority. `None` where there is no address or no authority yet.
pub fn edge_endpoint(
    config: &Config,
    options: &EdgeOptions,
    authority: Option<&Authority>,
    machine: Option<IpAddr>,
) -> Option<EdgeEndpoint> {
    if let Some(behind) = &config.proxy.behind {
        let listen = behind.listen;
        let address = match listen.ip().is_unspecified() {
            true => machine?,
            false => listen.ip(),
        };
        let port = (listen.port() != 80).then_some(listen.port());
        return Some(EdgeEndpoint { url: format!("http://{}", authority_of(address, port)), ca: None });
    }
    let address = options.bind.filter(|bind| !bind.is_unspecified()).or(machine)?;
    let authority = authority?;
    let port = (options.https != 443).then_some(options.https);
    Some(EdgeEndpoint {
        url: format!("https://{}", authority_of(address, port)),
        ca: Some(authority.certificate.clone()),
    })
}

/// Where the edge listens behind a proxy: `listen`, and for a loopback one, with `twin`, the other family's loopback
/// at the same port.
fn listened(listen: SocketAddr, twin: bool) -> Vec<String> {
    let other: Option<IpAddr> = match listen.ip() {
        IpAddr::V4(ip) if ip.is_loopback() => Some(std::net::Ipv6Addr::LOCALHOST.into()),
        IpAddr::V6(ip) if ip.is_loopback() => Some(std::net::Ipv4Addr::LOCALHOST.into()),
        _ => None,
    };
    let twins = other.filter(|_| twin).map(|other| SocketAddr::new(other, listen.port()));
    [listen].into_iter().chain(twins).map(|address| address.to_string()).collect()
}

/// The certificates of a PEM text, each as base64 of its DER, as Caddy is given an authority inline.
fn certificates_of(pem: &str) -> Vec<String> {
    let mut certificates = Vec::new();
    let mut current: Option<String> = None;
    for line in pem.lines().map(str::trim) {
        match line {
            "-----BEGIN CERTIFICATE-----" => current = Some(String::new()),
            "-----END CERTIFICATE-----" => certificates.extend(current.take().filter(|text| !text.is_empty())),
            _ => {
                if let Some(text) = current.as_mut() {
                    text.push_str(line);
                }
            }
        }
    }
    let base64 =
        |text: &String| text.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'='));
    certificates.into_iter().filter(base64).collect()
}

/// How a host's certificate is had.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tls {
    Acme,
    Internal,
    Provided,
}

/// One thing that is answered over TLS, and how it is asked whether it is.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct Site {
    /// Without `*.`; the machine's address for a port of it.
    pub name: String,
    pub port: u16,
    pub wildcard: bool,
}

#[derive(Debug, Default)]
pub struct Plan {
    pub configuration: Value,
    /// What each route is answered as; `None` where there is no TLS.
    pub routed: BTreeMap<RouteKey, Option<(Site, Tls)>>,
    /// Routes that are in none of it: why they cannot be, for good.
    pub refused: BTreeMap<RouteKey, String>,
    /// And those that may be another time.
    pub pending: BTreeMap<RouteKey, String>,
    /// Hosts and ports something is answered at, with the control plane's own.
    pub sites: Vec<(Site, Tls)>,
    /// Nothing is answered at all.
    pub nothing: bool,
    /// Why the session hosts' route is not in it, where the table has one.
    pub sessions_left_out: Option<String>,
    /// Families of hosts (`*.` first) whose certificates are issued one host at a time as each is first asked, by an
    /// authority the edge holds; that of the session hosts too, whose hosts are admitted only while served.
    pub on_demand: BTreeSet<String>,
    pub session_family: Option<String>,
}

/// Whether a public authority vouches for a host: a name of the public DNS. The control plane judges its own
/// address by the same rule.
pub(crate) fn is_publicly_certifiable(host: &str) -> bool {
    // Special-use names no public DNS delegates (RFC 6761, RFC 6762, RFC 8375), and ones private networks use.
    const PRIVATE: [&str; 11] = [
        "localhost",
        "local",
        "internal",
        "lan",
        "home",
        "corp",
        "intranet",
        "home.arpa",
        "test",
        "example",
        "invalid",
    ];
    if host.parse::<IpAddr>().is_ok() || !host.contains('.') {
        return false;
    }
    !PRIVATE.iter().any(|suffix| host == *suffix || host.strip_suffix(suffix).is_some_and(|rest| rest.ends_with('.')))
}

/// Whether a certificate for `pattern` is one for `host`, exact or a family.
pub fn covers(pattern: &str, host: &str) -> bool {
    if pattern == host {
        return true;
    }
    let one_label = pattern.strip_prefix("*.").and_then(|suffix| host.strip_suffix(suffix)?.strip_suffix('.'));
    one_label.is_some_and(|label| !label.is_empty() && !label.contains('.') && label != "*")
}

fn seconds(of: Duration) -> String {
    format!("{}ms", of.as_millis())
}

fn answered(status: u16, body: &str) -> Value {
    json!({
        "handler": "static_response",
        "status_code": status,
        "headers": { "Content-Type": ["text/plain; charset=utf-8"], "Cache-Control": ["no-store"] },
        "body": body,
    })
}

fn not_found() -> Value {
    json!({ "handle": [answered(404, "Nothing is served at this address.\n")] })
}

/// Requests of one host, and of no other.
fn at_host(host: Option<&str>, handle: Vec<Value>) -> Value {
    let mut route = json!({ "handle": handle, "terminal": true });
    if let Some(host) = host {
        route["match"] = json!([{ "host": [host] }]);
    }
    route
}

/// What answers one host, and what it takes first.
struct Answer {
    host: Option<String>,
    handle: Vec<Value>,
    /// Whose `X-Forwarded-*` it believes.
    forwarded_from: Vec<String>,
    /// Its certificate's attempt: one that differs is another configuration, so its certificate is tried again.
    attempt: u64,
}

/// What every answer of a listener believes the `X-Forwarded-*` of.
fn forwarders(answers: &[Answer]) -> BTreeSet<String> {
    answers.iter().flat_map(|answer| answer.forwarded_from.iter().cloned()).collect()
}

/// Exact hosts before families of them, the longer first, and what has no host last. An answer drops what a peer
/// its listener believes, and it does not, says of the request's origin.
fn ordered(answers: Vec<Answer>, believed: &BTreeSet<String>) -> Vec<Value> {
    ordered_believing(answers, believed, true)
}

/// The same; where `strip` is false nothing is dropped: behind a routing layer the client's address is never one a
/// peer said, and what the layer says of the request's origin is believed.
fn ordered_believing(mut answers: Vec<Answer>, believed: &BTreeSet<String>, strip: bool) -> Vec<Value> {
    answers.sort_by_key(|answer| {
        let host = answer.host.as_deref().unwrap_or_default();
        (answer.host.is_none(), host.starts_with("*."), std::cmp::Reverse(host.len()), host.to_owned())
    });
    let routes = answers.into_iter().map(|answer| {
        let mut handle = answer.handle;
        let doubted: Vec<&String> = believed.iter().filter(|peer| !answer.forwarded_from.contains(peer)).collect();
        if strip && !doubted.is_empty() {
            handle.insert(
                0,
                json!({
                    "handler": "subroute",
                    "routes": [{
                        "match": [{ "remote_ip": { "ranges": doubted } }],
                        // What the server took of them for the client's address goes too.
                        "handle": [
                            {
                                "handler": "headers",
                                "request": { "delete": ["X-Forwarded-For", "X-Forwarded-Proto", "X-Forwarded-Host"] },
                            },
                            { "handler": "vars", "client_ip": "{http.request.remote.host}" },
                        ],
                    }],
                }),
            );
        }
        let mut route = at_host(answer.host.as_deref(), handle);
        if answer.attempt > 0 {
            let at = answer.host.as_deref().unwrap_or("*");
            route["@id"] = format!("telo-certificate-{at}-{}", answer.attempt).into();
        }
        route
    });
    routes.chain([not_found()]).collect()
}

/// What a listener that believes `peers` says of it.
fn believing(server: &mut Value, peers: Vec<String>) {
    if !peers.is_empty() {
        server["trusted_proxies"] = json!({ "source": "static", "ranges": peers });
        server["trusted_proxies_strict"] = 1.into();
    }
}

struct Planning<'a> {
    asked: &'a Asked<'a>,
    plan: Plan,
    /// By the port they are answered at.
    answers: BTreeMap<u16, Vec<Answer>>,
    taken: BTreeSet<(u16, Option<String>)>,
    issued: BTreeMap<&'static str, BTreeSet<String>>,
    /// Hosts whose certificate is a file's.
    skipped: BTreeSet<String>,
}

/// How long a certificate the edge issues from an authority it holds lives.
pub const LEAF_LIFETIME: Duration = Duration::from_secs(12 * 60 * 60);

const ACME: &str = "acme";
const INTERNAL: &str = "internal";

impl Planning<'_> {
    /// A connection of its own for every request: one that is kept would lead where the address did before. An
    /// instance is told one client address, the one this edge determined, so an application trusts one hop.
    fn instance_proxy(&self, addresses: &[SocketAddr], hold: Duration) -> Value {
        let mut handle = self.reverse_proxy(&addresses.first().map(ToString::to_string).unwrap_or_default(), hold);
        // Instances reached by their own endpoints are taken in turn, any one that accepts.
        handle["upstreams"] = addresses.iter().map(|address| json!({ "dial": address.to_string() })).collect();
        handle["headers"] = json!({ "request": { "set": { "X-Forwarded-For": ["{http.vars.client_ip}"] } } });
        handle
    }

    fn reverse_proxy(&self, dial: &str, hold: Duration) -> Value {
        json!({
            "handler": "reverse_proxy",
            "upstreams": [{ "dial": dial }],
            "transport": {
                "protocol": "http",
                "dial_timeout": caddy_duration(UPSTREAM_DIAL),
                "compression": false,
                "versions": ["1.1"],
                "keep_alive": { "enabled": false },
            },
            "stream_close_delay": seconds(self.asked.options.stream_close_delay),
            "load_balancing": { "try_duration": seconds(hold), "try_interval": caddy_duration(UPSTREAM_TRY) },
        })
    }

    fn handle(&self, upstreams: &Upstreams, at: &RouteAddress) -> Result<Value, Why> {
        Ok(match upstreams {
            Upstreams::Service { address, hold } => self.instance_proxy(&[*address], *hold),
            Upstreams::Instances { endpoints, hold } if !endpoints.is_empty() => self.instance_proxy(endpoints, *hold),
            Upstreams::None | Upstreams::Instances { .. } => answered(503, "Nothing serves here yet.\n"),
            Upstreams::Suspended => answered(503, "This application is suspended.\n"),
            Upstreams::Forward(forward) => self.forward(forward, at)?,
        })
    }

    /// Each request to another machine's edge, verified by its own authority: with the host it answers by, and
    /// the client's address this edge determined in place of whatever the client said.
    fn forward(&self, forward: &ForwardTo, at: &RouteAddress) -> Result<Value, Why> {
        let url = &forward.edge.url;
        let (secure, authority) = match (url.strip_prefix("https://"), url.strip_prefix("http://")) {
            (Some(authority), _) => (true, authority),
            (None, Some(authority)) => (false, authority),
            _ => return Err(Why::Refused(format!("{url} is no address of an edge."))),
        };
        let unreadable = || Why::Refused(format!("{url} names no port."));
        let default = if secure { 443 } else { 80 };
        let (host, port) = match authority.strip_prefix('[') {
            Some(rest) => {
                let (inside, after) = rest.split_once(']').ok_or_else(unreadable)?;
                let port = match after.strip_prefix(':') {
                    Some(port) => port.parse::<u16>().map_err(|_| unreadable())?,
                    None if after.is_empty() => default,
                    None => return Err(unreadable()),
                };
                (format!("[{inside}]"), port)
            }
            None => match authority.split_once(':') {
                Some((host, port)) => (host.to_owned(), port.parse::<u16>().map_err(|_| unreadable())?),
                None => (authority.to_owned(), default),
            },
        };
        let (port, host_header) = match (&forward.to, at) {
            (RouteAddress::Host(to), RouteAddress::Host(at)) if to.host == at.host => {
                (port, "{http.request.hostport}".to_owned())
            }
            (RouteAddress::Host(to), _) if !to.host.starts_with("*.") => (port, to.host.clone()),
            (RouteAddress::Port(to), _) => (to.port, "{http.request.hostport}".to_owned()),
            _ => return Err(Why::Refused("This agent does not know where the forward leads.".to_owned())),
        };
        let mut transport = json!({
            "protocol": "http",
            "dial_timeout": caddy_duration(UPSTREAM_DIAL),
            "compression": false,
            "versions": ["1.1"],
            "keep_alive": { "enabled": false },
        });
        match (secure, forward.edge.ca.as_deref()) {
            (false, _) => {}
            // A cluster's routing layer, whose hosts a public authority certifies.
            (true, None) => transport["tls"] = json!({}),
            (true, Some(ca)) => {
                let certificates = certificates_of(ca);
                if certificates.is_empty() {
                    return Err(Why::Refused(format!("{url} is named with an authority that holds no certificate.")));
                }
                transport["tls"] = json!({ "ca": { "provider": "inline", "trusted_ca_certs": certificates } });
            }
        }
        Ok(json!({
            "handler": "reverse_proxy",
            "upstreams": [{ "dial": format!("{host}:{port}") }],
            "headers": { "request": { "set": {
                "Host": [host_header],
                "X-Forwarded-For": ["{http.vars.client_ip}"],
            } } },
            "transport": transport,
            "stream_close_delay": seconds(self.asked.options.stream_close_delay),
        }))
    }

    fn proxy(&self) -> &Proxy {
        &self.asked.config.proxy
    }

    fn provided(&self, host: &str) -> bool {
        self.asked.provided.iter().any(|of| of.hosts.iter().any(|pattern| covers(pattern, host)))
    }

    /// How the certificate of a host is had; why it is not.
    fn tls(&self, host: &str, policy: &CertificatePolicy) -> Result<Tls, Why> {
        if self.provided(host) {
            return Ok(Tls::Provided);
        }
        match policy {
            CertificatePolicy::Acme if host.starts_with("*.") => Err(Why::Refused(format!(
                "{host} is a family of hosts, and this machine has no certificate that covers it: proxy.certificates \
                 of its configuration names one, from files or by DNS-01."
            ))),
            CertificatePolicy::Acme => Ok(Tls::Acme),
            CertificatePolicy::Internal if self.asked.authority.is_none() => {
                Err(Why::Pending("This machine's own authority is not there yet.".to_owned()))
            }
            CertificatePolicy::Internal => Ok(Tls::Internal),
            // What the control plane heard of this machine is out of date: it says so itself soon.
            CertificatePolicy::External | CertificatePolicy::Other(_) => {
                Err(Why::Pending("This machine has no proxy in front of it.".to_owned()))
            }
        }
    }

    /// Whether a host's certificates are issued on demand: a family's, by an authority the edge holds, of which no
    /// certificate is a wildcard. None is issued so before the proxy has whom to ask.
    fn on_demand(&self, host: &str, tls: Tls) -> Result<bool, Why> {
        if tls != Tls::Internal || !host.starts_with("*.") {
            return Ok(false);
        }
        if self.asked.ask.is_none() {
            return Err(Why::Pending("The edge does not answer yet whose host a certificate is issued for.".to_owned()));
        }
        Ok(true)
    }

    /// Notes a family whose certificates are issued on demand, and keeps the proxy from issuing one for all of it.
    fn issue_on_demand(&mut self, host: &str) {
        self.plan.on_demand.insert(host.to_owned());
        self.skipped.insert(host.to_owned());
    }

    fn take(&mut self, port: u16, host: Option<&str>) -> Result<(), Why> {
        match self.taken.insert((port, host.map(str::to_owned))) {
            true => Ok(()),
            false => Err(Why::Refused("Another route of this machine has that address.".to_owned())),
        }
    }

    /// Notes how the certificate of a host is had, for whoever obtains it.
    fn issue(&mut self, host: &str, tls: Tls) {
        match tls {
            Tls::Provided => drop(self.skipped.insert(host.to_owned())),
            Tls::Acme => drop(self.issued.entry(ACME).or_default().insert(host.to_owned())),
            Tls::Internal if self.plan.on_demand.contains(host) => {}
            Tls::Internal => drop(self.issued.entry(INTERNAL).or_default().insert(host.to_owned())),
        }
    }

    fn site(&mut self, host: &str, port: u16, tls: Tls) -> Site {
        self.issue(host, tls);
        let (name, wildcard) = match host.strip_prefix("*.") {
            Some(name) => (name, true),
            None => (host, false),
        };
        let site = Site { name: name.to_owned(), port, wildcard };
        if !self.plan.sites.iter().any(|(known, _)| *known == site) {
            self.plan.sites.push((site.clone(), tls));
        }
        site
    }

    fn answer(&mut self, port: u16, host: Option<&str>, tls: Option<Tls>, handle: Value) {
        self.answer_for(port, host, tls, handle, None);
    }

    fn answer_for(
        &mut self,
        port: u16,
        host: Option<&str>,
        tls: Option<Tls>,
        handle: Value,
        route: Option<&EdgeRoute>,
    ) {
        let mut handles = Vec::new();
        if let (Some(Tls::Internal), Some(authority)) = (tls, self.asked.authority) {
            let signer = self.asked.intermediate.filter(|of| host.is_some_and(|host| of.covers(host)));
            let certificate = signer.map_or(&authority.certificate, |of| &of.issuer);
            handles.push(json!({
                "handler": "subroute",
                "routes": [{
                    "match": [{ "path": [AUTHORITY_PATH] }],
                    "handle": [{
                        "handler": "static_response",
                        "headers": { "Content-Type": ["application/x-pem-file"] },
                        "body": certificate,
                    }],
                    "terminal": true,
                }],
            }));
        }
        handles.push(handle);
        let answer = Answer {
            host: host.map(str::to_owned),
            handle: handles,
            forwarded_from: route.map(|route| route.forwarded_from.clone()).unwrap_or_default(),
            attempt: route.map_or(0, |route| route.certificate_attempt),
        };
        self.answers.entry(port).or_default().push(answer);
    }

    fn route(&mut self, route: &EdgeRoute) -> Result<Option<(Site, Tls)>, Why> {
        let handle = self.handle(&route.upstreams, &route.at)?;
        self.place(route, handle)
    }

    /// A forward and the environment's own route at one address, as one route: a request from a peer the
    /// environment's route believes is answered by it, every other is forwarded. Answered by the forward alone
    /// where that route believes nobody.
    fn forwarded_here(&mut self, forward: &EdgeRoute, own: &EdgeRoute) -> Result<Option<(Site, Tls)>, Why> {
        let forwarded = self.handle(&forward.upstreams, &forward.at)?;
        let handle = match own.forwarded_from.is_empty() {
            true => forwarded,
            false => {
                let own_handle = self.handle(&own.upstreams, &own.at)?;
                let believed = match self.asked.options.routing_layer.is_some() {
                    // The peer is the hop the layer appended; the client, the one it named before it.
                    true => json!({
                        "match": [{ "client_ip": { "ranges": own.forwarded_from } }],
                        "handle": [
                            { "handler": "subroute", "routes": [client_from(HOP_BEFORE_LAST)] },
                            own_handle,
                        ],
                        "terminal": true,
                    }),
                    false => json!({
                        "match": [{ "remote_ip": { "ranges": own.forwarded_from } }],
                        "handle": [own_handle],
                        "terminal": true,
                    }),
                };
                json!({ "handler": "subroute", "routes": [believed, { "handle": [forwarded] }] })
            }
        };
        self.place(own, handle)
    }

    fn place(&mut self, route: &EdgeRoute, handle: Value) -> Result<Option<(Site, Tls)>, Why> {
        match &route.at {
            RouteAddress::Host(at) if self.proxy().behind.is_some() => {
                self.take(0, Some(&at.host))?;
                self.answer_for(0, Some(&at.host), None, handle, Some(route));
                Ok(None)
            }
            RouteAddress::Host(at) => {
                let tls = self.tls(&at.host, &route.certificate)?;
                let port = self.asked.options.https;
                let on_demand = self.on_demand(&at.host, tls)?;
                self.take(port, Some(&at.host))?;
                self.answer_for(port, Some(&at.host), Some(tls), handle, Some(route));
                // Each host of a family gets its own certificate at its first handshake: there is none to look at ahead.
                if on_demand {
                    self.issue_on_demand(&at.host);
                    return Ok(None);
                }
                Ok(Some((self.site(&at.host, port, tls), tls)))
            }
            RouteAddress::Port(_) if self.proxy().behind.is_some() => {
                Err(Why::Refused(crate::machine::NO_PORT_BEHIND_A_PROXY.to_owned()))
            }
            RouteAddress::Port(at) => {
                if self.asked.authority.is_none() {
                    return Err(Why::Pending("This machine's own authority is not there yet.".to_owned()));
                }
                let Some(machine) = self.asked.machine else {
                    return Err(Why::Refused("This machine has no address of its own.".to_owned()));
                };
                if at.port == self.asked.options.http || at.port == self.asked.options.https {
                    return Err(Why::Refused(format!("Port {} of this machine is not an application's.", at.port)));
                }
                self.take(at.port, None)?;
                self.answer_for(at.port, None, Some(Tls::Internal), handle, Some(route));
                Ok(Some((self.site(&machine.to_string(), at.port, Tls::Internal), Tls::Internal)))
            }
            RouteAddress::Other(_) => Err(Why::Refused("This agent does not know where the route is.".to_owned())),
        }
    }

    /// Each host the control plane of this machine's own target is answered at, to its upstream.
    fn control_plane(&mut self) {
        let Some(local) = &self.asked.config.control_plane else { return };
        let dial = match &local.upstream {
            Upstream::Socket(socket) => {
                let socket = socket.file_name().unwrap_or_default().to_string_lossy();
                format!("unix/{}/{socket}", self.asked.options.paths.control_plane)
            }
            Upstream::Http { host, port } if host.contains(':') => format!("[{host}]:{port}"),
            Upstream::Http { host, port } => format!("{host}:{port}"),
        };
        let handle = self.reverse_proxy(&dial, CONTROL_PLANE_HOLD);
        for host in self.asked.table.control_plane.clone() {
            if self.proxy().behind.is_some() {
                // First come first served, and it comes first: no application's route takes its place.
                if self.take(0, Some(&host)).is_ok() {
                    self.answer(0, Some(&host), None, handle.clone());
                }
                continue;
            }
            let policy = match is_publicly_certifiable(&host) {
                true => CertificatePolicy::Acme,
                false => CertificatePolicy::Internal,
            };
            let port = self.asked.options.https;
            if let (Ok(tls), Ok(())) = (self.tls(&host, &policy), self.take(port, Some(&host))) {
                // The control plane serves the certificates it is verified by itself.
                self.answer(port, Some(&host), None, handle.clone());
                self.site(&host, port, tls);
            }
        }
    }

    /// What answers where another machine's edge reaches this one: the address a request came from, to whoever
    /// names the edge's own address as the host.
    fn edge(&mut self) {
        let layer = self.asked.options.routing_layer.clone();
        let peer = json!({
            "handler": "static_response",
            "status_code": 200,
            "headers": { "Content-Type": ["text/plain; charset=utf-8"], "Cache-Control": ["no-store"] },
            "body": if layer.is_some() { "{http.vars.client_ip}" } else { "{http.request.remote.host}" },
        });
        let handle = json!({
            "handler": "subroute",
            "routes": [
                { "match": [{ "path": [PEER_ADDRESS_PATH] }], "handle": [peer], "terminal": true },
                { "handle": [answered(404, "Nothing is served at this address.\n")] },
            ],
        });
        if let Some(layer) = layer {
            if let Some(host) = layer.edge_host.filter(|host| self.take(0, Some(host)).is_ok()) {
                self.answer(0, Some(&host), None, handle);
            }
            return;
        }
        let asked = self.asked;
        let Some(endpoint) = edge_endpoint(asked.config, asked.options, asked.authority, asked.machine) else { return };
        let authority = endpoint.url.split_once("://").map_or("", |(_, authority)| authority);
        let host = match authority.strip_prefix('[') {
            Some(rest) => rest.split_once(']').map_or(rest, |(host, _)| host),
            None => authority.split_once(':').map_or(authority, |(host, _)| host),
        }
        .to_owned();
        if self.proxy().behind.is_some() {
            if self.take(0, Some(&host)).is_ok() {
                self.answer(0, Some(&host), None, handle);
            }
            return;
        }
        let port = self.asked.options.https;
        if self.take(port, Some(&host)).is_ok() {
            self.answer(port, Some(&host), Some(Tls::Internal), handle);
            self.site(&host, port, Tls::Internal);
        }
    }

    /// Every host below the session base domain that no other route has, to the session router's listener, after
    /// every other route of its listener.
    fn sessions(&mut self) {
        let Some(route) = &self.asked.table.sessions else { return };
        let host = format!("*.{}", route.base_domain);
        let mut handle = self.reverse_proxy(&route.upstream.dial(), ROUTER_HOLD);
        handle["headers"] = json!({ "request": { "set": { "X-Forwarded-For": ["{http.vars.client_ip}"] } } });
        let placed = match self.proxy().behind.is_some() {
            true => self.take(0, Some(&host)).map(|()| self.answer(0, Some(&host), None, handle)),
            false => self.tls(&host, &CertificatePolicy::Internal).and_then(|tls| {
                let port = self.asked.options.https;
                let on_demand = self.on_demand(&host, tls)?;
                self.take(port, Some(&host))?;
                self.answer(port, Some(&host), Some(tls), handle);
                match on_demand {
                    true => self.issue_on_demand(&host),
                    false => drop(self.site(&host, port, tls)),
                }
                Ok(())
            }),
        };
        if placed.is_ok() && self.plan.on_demand.contains(&host) {
            self.plan.session_family = Some(host.clone());
        }
        if let Err(Why::Refused(why) | Why::Pending(why)) = placed {
            self.plan.sessions_left_out = Some(format!("Session hosts ({host}) are not routed: {why}"));
        }
    }

    fn listen(&self, port: u16) -> Value {
        match self.asked.options.bind {
            Some(address) => json!([SocketAddr::new(address, port).to_string()]),
            None => json!([format!(":{port}")]),
        }
    }

    /// What is listened on where nothing is in front.
    fn public_servers(&mut self) -> Map<String, Value> {
        let options = self.asked.options;
        let mut servers = Map::new();
        let machine = self.asked.machine.filter(|_| self.asked.authority.is_some()).map(|of| of.to_string());
        let edge = self.asked.edge_address().filter(|_| self.asked.authority.is_some()).map(|of| of.to_string());
        let mut redirected: BTreeSet<String> = BTreeSet::new();
        for (port, answers) in std::mem::take(&mut self.answers) {
            let hosts: Vec<String> = answers.iter().filter_map(|answer| answer.host.clone()).collect();
            let mut policy = json!({});
            // Whoever names an address sends no name.
            let named = if port == options.https { edge.as_ref() } else { machine.as_ref() };
            if let Some(address) = named {
                policy["default_sni"] = address.as_str().into();
            }
            let mut server = json!({
                "listen": self.listen(port),
                "protocols": ["h1", "h2"],
                "max_header_bytes": REQUEST_HEADER_BYTES,
                "tls_connection_policies": [policy],
            });
            if port == options.https {
                redirected.extend(hosts);
                server["automatic_https"] = json!({ "disable_redirects": true, "skip_certificates": self.skipped });
            } else {
                server["automatic_https"] = json!({ "disable": true });
            }
            let believed = forwarders(&answers);
            believing(&mut server, believed.iter().cloned().collect());
            server["routes"] = ordered(answers, &believed).into();
            servers.insert(format!("port-{port}"), server);
        }
        // A challenge for a certificate is answered here before any route is looked at.
        let mut routes = Vec::new();
        if !redirected.is_empty() {
            let port = if options.https == 443 { String::new() } else { format!(":{}", options.https) };
            let to = format!("https://{{http.request.host}}{port}{{http.request.uri}}");
            let hosts: Vec<_> = redirected.into_iter().collect();
            routes.push(json!({
                "match": [{ "host": hosts }],
                "handle": [{
                    "handler": "static_response",
                    "status_code": 308,
                    "headers": { "Location": [to], "Connection": ["close"] },
                }],
                "terminal": true,
            }));
        }
        routes.push(not_found());
        servers.insert(
            "http".to_owned(),
            json!({
                "listen": self.listen(options.http),
                "protocols": ["h1"],
                "max_header_bytes": REQUEST_HEADER_BYTES,
                "automatic_https": { "disable": true },
                "routes": routes,
            }),
        );
        servers
    }

    fn tls_app(&self) -> Value {
        let asked = self.asked;
        let Proxy { acme, .. } = self.proxy();
        let hosts = |of: &str| self.issued.get(of).cloned().unwrap_or_default();
        let mut policies = Vec::new();
        let obtained = hosts(ACME);
        if !obtained.is_empty() {
            let mut issuer = json!({ "module": "acme" });
            if let Some(directory) = &acme.directory {
                issuer["ca"] = directory.as_str().into();
            }
            if let Some(email) = &acme.email {
                issuer["email"] = email.as_str().into();
            }
            if let Some(file) = asked.acme_authority {
                issuer["trusted_roots_pem_files"] = json!([format!("{}/{file}", asked.options.paths.certificates)]);
            }
            let mut issuers = vec![issuer];
            if let (Some(email), None) = (&acme.email, &acme.directory) {
                issuers.push(json!({ "module": "acme", "ca": ZEROSSL, "email": email }));
            }
            policies.push(json!({ "subjects": obtained, "issuers": issuers }));
        }
        let own = hosts(INTERNAL);
        // What the intermediate covers is signed by it; the rest, addresses included, by the machine's own root.
        let (chained, rooted): (BTreeSet<String>, BTreeSet<String>) =
            own.iter().cloned().partition(|host| asked.intermediate.is_some_and(|of| of.covers(host)));
        let internal = |ca: String| json!([{ "module": "internal", "ca": ca, "lifetime": caddy_duration(LEAF_LIFETIME) }]);
        if let (false, Some(intermediate)) = (chained.is_empty(), asked.intermediate) {
            policies.push(json!({ "subjects": chained, "issuers": internal(intermediate.id()) }));
        }
        if let (false, Some(authority)) = (rooted.is_empty(), asked.authority) {
            policies.push(json!({ "subjects": rooted, "issuers": internal(authority.id()) }));
        }
        let families = &self.plan.on_demand;
        let (chained, rooted): (BTreeSet<String>, BTreeSet<String>) =
            families.iter().cloned().partition(|host| asked.intermediate.is_some_and(|of| of.covers(host)));
        if let (false, Some(intermediate)) = (chained.is_empty(), asked.intermediate) {
            policies.push(json!({ "subjects": chained, "issuers": internal(intermediate.id()), "on_demand": true }));
        }
        if let (false, Some(authority)) = (rooted.is_empty(), asked.authority) {
            policies.push(json!({ "subjects": rooted, "issuers": internal(authority.id()), "on_demand": true }));
        }
        let mut certificates = Map::new();
        let automated: BTreeSet<_> = hosts(ACME).union(&own).cloned().collect();
        if !automated.is_empty() {
            certificates.insert("automate".to_owned(), json!(automated));
        }
        if !asked.provided.is_empty() {
            let files = asked.provided.iter().map(|of| {
                let file = format!("{}/{}", asked.options.paths.certificates, of.file);
                json!({ "certificate": file, "key": file })
            });
            certificates.insert("load_files".to_owned(), files.collect());
        }
        let mut automation = json!({ "policies": policies });
        if let (false, Some(ask)) = (families.is_empty(), asked.ask) {
            automation["on_demand"] = json!({ "permission": { "module": "http", "endpoint": ask } });
        }
        json!({ "automation": automation, "certificates": certificates })
    }

    fn configuration(&mut self) -> Value {
        let options = self.asked.options;
        let mut http = json!({ "grace_period": seconds(options.grace) });
        let mut apps = Map::new();
        if let Some(behind) = self.proxy().behind.clone() {
            let answers = self.answers.remove(&0).unwrap_or_default();
            let believed = forwarders(&answers);
            let layer = options.routing_layer.is_some();
            // Only a routing layer's data plane reaches its listener, so what it says of a request is believed.
            let mut trusted = match layer {
                true => EVERY_ADDRESS.map(str::to_owned).to_vec(),
                false => behind.trusted(),
            };
            if !layer {
                trusted.extend(believed.iter().filter(|peer| !trusted.contains(peer)).cloned().collect::<Vec<_>>());
            }
            let mut routes: Vec<Value> = layer.then(|| client_from(LAST_HOP)).into_iter().collect();
            routes.extend(ordered_believing(answers, &believed, !layer));
            http["servers"] = json!({
                "behind": {
                    "listen": listened(behind.listen, options.loopback_twin),
                    "protocols": ["h1", "h2c"],
                    "max_header_bytes": REQUEST_HEADER_BYTES,
                    "automatic_https": { "disable": true },
                    "trusted_proxies": { "source": "static", "ranges": trusted },
                    "trusted_proxies_strict": 1,
                    "routes": routes,
                },
            });
        } else {
            http["http_port"] = options.http.into();
            http["https_port"] = options.https.into();
            http["servers"] = self.public_servers().into();
            apps.insert("tls".to_owned(), self.tls_app());
            if let Some(authority) = self.asked.authority {
                let mut authorities = Map::new();
                authorities.insert(
                    authority.id(),
                    json!({
                        "name": "Telo",
                        "install_trust": false,
                        "root": {
                            "certificate": format!("{}/{}.crt", options.paths.authority, authority.fingerprint),
                            "private_key": format!("{}/{}.key", options.paths.authority, authority.fingerprint),
                            "format": "pem_file",
                        },
                    }),
                );
                if let Some(intermediate) = self.asked.intermediate {
                    // Its authority's key is the control plane's: Caddy signs with the intermediate alone.
                    authorities.insert(
                        intermediate.id(),
                        json!({
                            "name": "Telo",
                            "install_trust": false,
                            "root": {
                                "certificate": format!("{}/{}.issuer.crt", options.paths.authority, intermediate.fingerprint),
                                "format": "pem_file",
                            },
                            "intermediate": {
                                "certificate": format!("{}/{}.crt", options.paths.authority, intermediate.fingerprint),
                                "private_key": format!("{}/{}.key", options.paths.authority, intermediate.fingerprint),
                                "format": "pem_file",
                            },
                        }),
                    );
                }
                apps.insert("pki".to_owned(), json!({ "certificate_authorities": authorities }));
            }
        }
        apps.insert("http".to_owned(), http);
        let paths = &options.paths;
        json!({ "admin": admin(paths), "logging": logging(paths), "apps": apps })
    }
}

enum Why {
    Refused(String),
    Pending(String),
}

impl Planning<'_> {
    fn note(&mut self, key: RouteKey, planned: Result<Option<(Site, Tls)>, Why>) {
        match planned {
            Ok(site) => drop(self.plan.routed.insert(key, site)),
            Err(Why::Refused(why)) => drop(self.plan.refused.insert(key, why)),
            Err(Why::Pending(why)) => drop(self.plan.pending.insert(key, why)),
        }
    }
}

/// Where it is configured from; owner and group may write, nobody else does anything.
pub fn admin_address(paths: &ProxyPaths) -> String {
    match &paths.admin {
        AdminAt::Generation => format!("unix/{ADMIN_DIRECTORY}/{ADMIN_SOCKET}|0220"),
        AdminAt::Directory(directory) => format!("unix/{}|0220", directory.join(ADMIN_SOCKET).display()),
        AdminAt::Loopback(port) => format!("127.0.0.1:{port}"),
    }
}

fn admin(paths: &ProxyPaths) -> Value {
    json!({ "listen": admin_address(paths) })
}

fn logging(paths: &ProxyPaths) -> Value {
    json!({
        "logs": {
            "default": { "level": "WARN" },
            // Why a certificate was not obtained.
            "certificates": {
                "level": "INFO",
                "include": ["tls"],
                "writer": {
                    "output": "file",
                    "filename": format!("{}/{TLS_LOG}", paths.log),
                    "mode": "0640",
                    "roll_size_mb": 1,
                    "roll_keep": 2,
                    "roll_gzip": false,
                },
            },
        },
    })
}

/// What a proxy that has no configuration yet is started with.
pub fn bootstrap(paths: &ProxyPaths) -> Value {
    json!({ "admin": admin(paths), "logging": logging(paths) })
}

/// What an earlier proxy is loaded with once another has its ports: it listens on nothing, and keeps nothing, so
/// that what every proxy resumes stays the configuration in force.
pub fn drained(paths: &ProxyPaths) -> Value {
    let mut admin = admin(paths);
    admin["config"] = json!({ "persist": false });
    json!({ "admin": admin, "logging": logging(paths) })
}

pub fn plan(asked: &Asked<'_>) -> Plan {
    let mut planning = Planning {
        asked,
        plan: Plan::default(),
        answers: BTreeMap::new(),
        taken: BTreeSet::new(),
        issued: BTreeMap::new(),
        skipped: BTreeSet::new(),
    };
    planning.control_plane();
    planning.edge();
    // An environment's route at an address a forward holds is planned with it, unless the forward cannot be.
    let routes = &asked.table.routes;
    let own_at =
        |forward: &EdgeRoute| routes.iter().position(|route| !route.forwards() && same_address(&route.at, &forward.at));
    let mut merged = BTreeSet::new();
    for route in routes {
        let own = route.forwards().then(|| own_at(route)).flatten().filter(|at| !merged.contains(at));
        let planned = match own {
            Some(at) => planning.forwarded_here(route, &routes[at]),
            None if route.forwards() => planning.route(route),
            None => continue,
        };
        if let (Some(at), Ok(site)) = (own, &planned) {
            merged.insert(at);
            planning.plan.routed.insert(RouteKey::of(&routes[at]), site.clone());
        }
        planning.note(RouteKey::of(route), planned);
    }
    for (at, route) in routes.iter().enumerate().filter(|(_, route)| !route.forwards()) {
        if !merged.contains(&at) {
            let planned = planning.route(route);
            planning.note(RouteKey::of(route), planned);
        }
    }
    planning.sessions();
    planning.plan.nothing = planning.answers.is_empty();
    let configuration = planning.configuration();
    Plan { configuration, ..planning.plan }
}

impl Site {
    /// What a client that asks for it names.
    pub fn server_name(&self) -> String {
        match self.wildcard {
            true => format!("{ANY_LABEL}.{}", self.name),
            false => self.name.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use telo_agent_protocol::{HostAddress, PortAddress, RouteUse};

    use super::*;

    fn host(host: &str, certificate: CertificatePolicy, upstreams: Upstreams) -> EdgeRoute {
        let at = RouteAddress::Host(HostAddress { host: host.to_owned() });
        EdgeRoute {
            environment_id: format!("env_{host}"),
            need: "site".to_owned(),
            port: "http".to_owned(),
            at,
            r#use: RouteUse::Address,
            certificate,
            upstreams,
            forwarded_from: Vec::new(),
            certificate_attempt: 0,
        }
    }

    fn service(seconds: u64) -> Upstreams {
        Upstreams::Service { address: "10.214.0.30:8080".parse().unwrap(), hold: Duration::from_secs(seconds) }
    }

    fn planned(config: &str, routes: Vec<EdgeRoute>, authority: bool, provided: &[Provided]) -> Plan {
        planned_at(config, &[], routes, authority, provided)
    }

    /// As [`planned`], the control plane said to be answered at `hosts`.
    fn planned_at(config: &str, hosts: &[&str], routes: Vec<EdgeRoute>, authority: bool, provided: &[Provided]) -> Plan {
        let config = Config::load(Some(&format!("{config}\n#"))).unwrap();
        let authority =
            authority.then(|| Authority { fingerprint: "ab".repeat(32), certificate: "the root".to_owned() });
        let control_plane = hosts.iter().map(|host| (*host).to_owned()).collect();
        plan(&Asked {
            table: &RouteTable { routes, sessions: None, control_plane },
            config: &config,
            options: &EdgeOptions::default(),
            provided,
            authority: authority.as_ref(),
            intermediate: None,
            ask: Some(ASK),
            acme_authority: None,
            machine: Some("203.0.113.7".parse().unwrap()),
        })
    }

    fn handler(plan: &Plan, server: &str, route: usize) -> Value {
        let routes = &plan.configuration["apps"]["http"]["servers"][server]["routes"];
        routes[route]["handle"].as_array().unwrap().last().unwrap().clone()
    }

    #[test]
    fn a_request_waits_by_whom_it_is_for() {
        let routes = vec![
            host("a.example.com", CertificatePolicy::Acme, service(45)),
            host("bb.example.com", CertificatePolicy::Acme, Upstreams::Suspended),
        ];
        let local = "controlPlane: { upstream: /var/lib/cp/run/cp.sock }";
        let plan = planned_at(local, &["telo.apps.example.com"], routes, false, &[]);
        let of = |at| handler(&plan, "port-443", at);
        // The control plane, by its socket.
        assert_eq!(of(0)["upstreams"], json!([{ "dial": "unix//run/telo-control-plane/cp.sock" }]));
        assert_eq!(of(0)["load_balancing"], json!({ "try_duration": "120000ms", "try_interval": "100ms" }));
        assert_eq!(of(1)["status_code"], 503);
        assert_eq!(of(2)["upstreams"], json!([{ "dial": "10.214.0.30:8080" }]));
        assert_eq!(of(2)["load_balancing"], json!({ "try_duration": "45000ms", "try_interval": "100ms" }));
        // What was kept open would lead where the address did before.
        assert_eq!(of(2)["transport"]["keep_alive"], json!({ "enabled": false }));
        assert_eq!(of(2)["stream_close_delay"], "86400000ms");
        assert_eq!(of(3)["status_code"], 404);
        let server = &plan.configuration["apps"]["http"]["servers"]["port-443"];
        assert_eq!((&server["protocols"], &server["max_header_bytes"]), (&json!(["h1", "h2"]), &json!(65536)));
    }

    #[test]
    fn every_host_the_control_plane_is_answered_at_leads_to_its_upstream_and_none_without_one() {
        let hosts = ["telo.apps.example.com", "studio.example.org"];
        let plan = planned_at("controlPlane: { upstream: \"http://cp.telo.svc:8080\" }", &hosts, Vec::new(), false, &[]);
        let routes = plan.configuration["apps"]["http"]["servers"]["port-443"]["routes"].as_array().unwrap().clone();
        for (at, host) in hosts.iter().enumerate() {
            assert_eq!(routes[at]["match"][0]["host"], json!([host]), "{routes:?}");
            assert_eq!(handler(&plan, "port-443", at)["upstreams"], json!([{ "dial": "cp.telo.svc:8080" }]));
        }
        assert!(hosts.iter().all(|host| plan.sites.iter().any(|(site, _)| site.name == *host)), "{:?}", plan.sites);
        // Told no host, or configured with no control plane, it leads none.
        for (config, hosts) in [("controlPlane: { upstream: /a/b/c }", &[][..]), ("", &hosts[..])] {
            let plan = planned_at(config, hosts, Vec::new(), false, &[]);
            assert!(plan.sites.is_empty(), "{config}: {:?}", plan.sites);
        }
    }

    #[test]
    fn only_names_of_the_public_dns_are_publicly_certifiable() {
        assert!(is_publicly_certifiable("telo.example.com"));
        for host in ["10.0.0.1", "server", "nas.local", "x.home.arpa", "telo.apps.test", "a.example", "b.invalid"] {
            assert!(!is_publicly_certifiable(host), "{host}");
        }
    }

    #[test]
    fn a_certificate_is_had_one_way_and_a_route_without_one_says_why() {
        let provided = [Provided { hosts: vec!["*.corp.example.com".into()], file: "x.pem".into() }];
        let routes = vec![
            host("a.example.com", CertificatePolicy::Acme, service(30)),
            host("b.corp.example.com", CertificatePolicy::Acme, service(30)),
            host("*.corp.example.com", CertificatePolicy::Acme, service(30)),
            host("*.other.example.com", CertificatePolicy::Acme, service(30)),
            host("c.internal", CertificatePolicy::Internal, service(30)),
            host("d.example.com", CertificatePolicy::External, service(30)),
        ];
        let plan = planned("proxy: { acme: { email: a@example.com } }", routes.clone(), true, &provided);
        let tls = &plan.configuration["apps"]["tls"];
        assert_eq!(tls["automation"]["policies"][0]["subjects"], json!(["a.example.com"]));
        let issuers = &tls["automation"]["policies"][0]["issuers"];
        assert_eq!((&issuers[0]["ca"], &issuers[1]["ca"]), (&Value::Null, &json!(ZEROSSL)));
        // The machine's own address is where another machine's edge reaches this one.
        assert_eq!(tls["automation"]["policies"][1]["subjects"], json!(["203.0.113.7", "c.internal"]));
        assert_eq!(tls["certificates"]["automate"], json!(["203.0.113.7", "a.example.com", "c.internal"]));
        assert_eq!(
            plan.configuration["apps"]["http"]["servers"]["port-443"]["automatic_https"]["skip_certificates"],
            json!(["*.corp.example.com", "b.corp.example.com"])
        );
        let authorities = plan.configuration["apps"]["pki"]["certificate_authorities"].as_object().unwrap();
        assert_eq!(authorities.keys().collect::<Vec<_>>(), [&format!("telo-{}", "ab".repeat(32))]);
        let refused: Vec<_> = plan.refused.values().collect();
        assert!(refused.len() == 1 && refused[0].contains("proxy.certificates"), "{refused:?}");
        assert_eq!(plan.pending.len(), 1);
        // A family of hosts comes after every host of it.
        let served = plan.configuration["apps"]["http"]["servers"]["port-443"]["routes"].as_array().unwrap();
        assert_eq!(served[served.len() - 2]["match"], json!([{ "host": ["*.corp.example.com"] }]));
        // Without an email nobody but the first is asked, and with a directory nobody else is.
        for config in ["", "proxy: { acme: { email: a@example.com, directory: \"https://ca.example.com/dir\" } }"] {
            let plan = planned(config, routes.clone(), false, &[]);
            let issuers = &plan.configuration["apps"]["tls"]["automation"]["policies"][0]["issuers"];
            assert_eq!(issuers.as_array().unwrap().len(), 1);
        }
    }

    /// Where the control plane signed an intermediate, what it covers is issued by it, served with its authority's
    /// certificate; an address and any other name stay the machine's own root's.
    #[test]
    fn hosts_below_the_base_domains_are_issued_by_the_control_plane_s_intermediate() {
        let config = Config::load(Some("#")).unwrap();
        let authority = Authority { fingerprint: "ab".repeat(32), certificate: "the root".to_owned() };
        let intermediate = Intermediate {
            fingerprint: "cd".repeat(32),
            issuer: "the control plane's".to_owned(),
            domains: vec!["lab.internal".to_owned()],
        };
        let sessions = crate::machine::edge::SessionsRoute {
            base_domain: "apps.lab.internal".to_owned(),
            upstream: crate::machine::edge::RouterListener::Socket("/var/lib/telo-agent/router/edge.sock".into()),
        };
        let routes = vec![
            host("shop.lab.internal", CertificatePolicy::Internal, service(30)),
            host("nas.home.internal", CertificatePolicy::Internal, service(30)),
        ];
        let plan = plan(&Asked {
            table: &RouteTable { routes, sessions: Some(sessions), control_plane: Vec::new() },
            config: &config,
            options: &EdgeOptions::default(),
            provided: &[],
            authority: Some(&authority),
            intermediate: Some(&intermediate),
            ask: Some(ASK),
            acme_authority: None,
            machine: Some("203.0.113.7".parse().unwrap()),
        });
        let policies = &plan.configuration["apps"]["tls"]["automation"]["policies"];
        let (chained, rooted) = (format!("telo-{}", "cd".repeat(32)), format!("telo-{}", "ab".repeat(32)));
        let issuer = |ca: &str| json!([{ "module": "internal", "ca": ca, "lifetime": "43200s" }]);
        assert_eq!(policies[0], json!({ "subjects": ["shop.lab.internal"], "issuers": issuer(&chained) }));
        assert_eq!(policies[1], json!({ "subjects": ["203.0.113.7", "nas.home.internal"], "issuers": issuer(&rooted) }));
        // The session hosts' family: never a wildcard, each host's own when it is first asked.
        assert_eq!(
            policies[2],
            json!({ "subjects": ["*.apps.lab.internal"], "issuers": issuer(&chained), "on_demand": true })
        );
        let paths = ProxyPaths::default();
        assert_eq!(
            plan.configuration["apps"]["pki"]["certificate_authorities"][&chained],
            json!({
                "name": "Telo",
                "install_trust": false,
                "root": { "certificate": format!("{}/{}.issuer.crt", paths.authority, "cd".repeat(32)), "format": "pem_file" },
                "intermediate": {
                    "certificate": format!("{}/{}.crt", paths.authority, "cd".repeat(32)),
                    "private_key": format!("{}/{}.key", paths.authority, "cd".repeat(32)),
                    "format": "pem_file",
                },
            })
        );
        // Each host serves the certificate of the authority it chains to.
        let served = |host: &str| {
            let routes = plan.configuration["apps"]["http"]["servers"]["port-443"]["routes"].as_array().unwrap().clone();
            let route = routes.into_iter().find(|route| route["match"] == json!([{ "host": [host] }])).unwrap();
            route["handle"][0]["routes"][0]["handle"][0]["body"].clone()
        };
        assert_eq!(served("shop.lab.internal"), json!("the control plane's"));
        assert_eq!(served("nas.home.internal"), json!("the root"));
    }

    /// No certificate the edge issues from an authority it holds is a wildcard: a family's hosts are each issued as
    /// first asked, once the proxy has whom to ask whether to.
    #[test]
    fn a_family_under_the_machine_s_authority_is_issued_one_host_at_a_time() {
        let config = Config::load(Some("#")).unwrap();
        let authority = Authority { fingerprint: "ab".repeat(32), certificate: "the root".to_owned() };
        let family = host("*.shop.internal", CertificatePolicy::Internal, service(30));
        let planned = |ask: Option<&str>| {
            plan(&Asked {
                table: &RouteTable { routes: vec![family.clone()], sessions: None, control_plane: Vec::new() },
                config: &config,
                options: &EdgeOptions::default(),
                provided: &[],
                authority: Some(&authority),
                intermediate: None,
                ask,
                acme_authority: None,
                machine: None,
            })
        };
        let unasked = planned(None);
        assert!(unasked.pending.values().any(|why| why.contains("does not answer yet")), "{:?}", unasked.pending);
        let plan = planned(Some(ASK));
        assert_eq!(plan.routed.get(&RouteKey::of(&family)), Some(&None));
        assert_eq!((plan.on_demand.iter().map(String::as_str).collect::<Vec<_>>(), plan.session_family), (vec!["*.shop.internal"], None));
        let tls = &plan.configuration["apps"]["tls"];
        assert_eq!(tls["automation"]["policies"][0]["on_demand"], true);
        assert_eq!(tls["automation"]["on_demand"], json!({ "permission": { "module": "http", "endpoint": ASK } }));
        assert_eq!(tls["certificates"]["automate"], Value::Null);
        let server = &plan.configuration["apps"]["http"]["servers"]["port-443"];
        assert_eq!(server["automatic_https"]["skip_certificates"], json!(["*.shop.internal"]));
    }

    /// Every session host goes one way, after every environment's route, to the router's one listener; an
    /// environment's route at the family itself keeps it.
    #[test]
    fn session_hosts_are_one_route_to_the_router_after_every_other() {
        let config = Config::load(Some("#")).unwrap();
        let sessions = crate::machine::edge::SessionsRoute {
            base_domain: "apps.example.com".to_owned(),
            upstream: crate::machine::edge::RouterListener::Socket("/var/lib/telo-agent/router/edge.sock".into()),
        };
        let provided = [Provided { hosts: vec!["*.apps.example.com".to_owned()], file: "w.pem".to_owned() }];
        let planned = |routes: Vec<EdgeRoute>, provided: &[Provided], authority: bool| {
            let authority = authority.then(|| Authority { fingerprint: "ab".repeat(32), certificate: "root".to_owned() });
            plan(&Asked {
                table: &RouteTable { routes, sessions: Some(sessions.clone()), control_plane: Vec::new() },
                config: &config,
                options: &EdgeOptions::default(),
                provided,
                authority: authority.as_ref(),
                intermediate: None,
                ask: Some(ASK),
                acme_authority: None,
                machine: None,
            })
        };
        let shop = host("shop.apps.example.com", CertificatePolicy::Acme, service(30));
        let plan = planned(vec![shop.clone()], &provided, false);
        let routes = &plan.configuration["apps"]["http"]["servers"]["port-443"]["routes"];
        assert_eq!(routes[0]["match"], json!([{ "host": ["shop.apps.example.com"] }]));
        assert_eq!(routes[1]["match"], json!([{ "host": ["*.apps.example.com"] }]));
        let router = routes[1]["handle"].as_array().unwrap().last().unwrap();
        assert_eq!(router["upstreams"], json!([{ "dial": "unix//var/lib/telo-agent/router/edge.sock" }]));
        assert_eq!(router["headers"]["request"]["set"]["X-Forwarded-For"], json!(["{http.vars.client_ip}"]));
        assert_eq!(plan.sessions_left_out, None);
        // Under the machine's own authority where nothing provided covers it, each host's own as it is first asked;
        // pending until the authority is there.
        let plan = planned(Vec::new(), &[], true);
        assert_eq!(plan.session_family.as_deref(), Some("*.apps.example.com"));
        assert!(plan.sites.is_empty(), "{:?}", plan.sites);
        assert!(planned(Vec::new(), &[], false).sessions_left_out.is_some());
        // An environment's route at the family keeps it.
        let family = host("*.apps.example.com", CertificatePolicy::Acme, service(30));
        let plan = planned(vec![family], &provided, false);
        assert!(plan.sessions_left_out.as_deref().is_some_and(|why| why.contains("Another route")), "{:?}", plan.sessions_left_out);
    }

    #[test]
    fn behind_a_proxy_there_is_one_plain_listener() {
        let port = EdgeRoute {
            at: RouteAddress::Port(PortAddress { port: 20001 }),
            ..host("p", CertificatePolicy::Internal, service(30))
        };
        let routes = vec![host("a.example.com", CertificatePolicy::External, service(30)), port.clone()];
        let local = "controlPlane: { upstream: /var/lib/cp/run/cp.sock }\nproxy: { behind: {} }";
        let plan = planned_at(local, &["telo.example.com"], routes, true, &[]);
        let servers = plan.configuration["apps"]["http"]["servers"].as_object().unwrap();
        assert_eq!(servers.keys().collect::<Vec<_>>(), ["behind"]);
        assert_eq!(servers["behind"]["listen"], json!(["127.0.0.1:8080"]));
        assert_eq!(servers["behind"]["trusted_proxies"]["ranges"], json!(["127.0.0.0/8", "::1/128"]));
        assert_eq!(servers["behind"]["trusted_proxies_strict"], 1);
        assert_eq!(
            (&plan.configuration["apps"]["tls"], &plan.configuration["apps"]["pki"]),
            (&Value::Null, &Value::Null)
        );
        assert_eq!((plan.sites.len(), plan.refused.len()), (0, 1));
        // With nothing in front, the port is one under the machine's own authority.
        let plan = planned("", vec![port], true, &[]);
        assert_eq!(plan.configuration["apps"]["http"]["servers"]["port-20001"]["listen"], json!([":20001"]));
        assert_eq!(plan.configuration["apps"]["tls"]["certificates"]["automate"], json!(["203.0.113.7"]));
        assert_eq!(plan.sites[0].0.server_name(), "203.0.113.7");
    }

    #[test]
    fn an_earlier_proxy_listens_on_nothing_and_keeps_nothing() {
        let paths = ProxyPaths::default();
        let drained = drained(&paths);
        assert_eq!(drained["apps"], Value::Null);
        assert_eq!(drained["admin"], json!({ "listen": admin_address(&paths), "config": { "persist": false } }));
    }

    #[test]
    fn a_proxy_on_the_machine_s_own_files_is_configured_at_its_own_paths_in_every_document() {
        let native = |admin| ProxyPaths {
            admin,
            certificates: "/home/ana/root/proxy/certificates".to_owned(),
            authority: "/home/ana/root/proxy/authority".to_owned(),
            control_plane: "/home/ana/root/cp".to_owned(),
            log: "/home/ana/root/proxy/log".to_owned(),
        };
        let unix = native(AdminAt::Directory("/home/ana/root/proxy/admin".into()));
        let loopback = native(AdminAt::Loopback(20123));
        assert_eq!(admin_address(&ProxyPaths::default()), "unix//run/telo-deploy-proxy/admin.sock|0220");
        // A directory of sockets is Unix's: a Windows host administers over loopback.
        #[cfg(unix)]
        assert_eq!(admin_address(&unix), "unix//home/ana/root/proxy/admin/admin.sock|0220");
        #[cfg(not(unix))]
        let _ = unix;
        assert_eq!(admin_address(&loopback), "127.0.0.1:20123");
        let options = EdgeOptions { paths: loopback.clone(), ..EdgeOptions::default() };
        let config = Config::load(Some("proxy: { behind: { listen: 127.0.0.1:7700 } }")).unwrap();
        let table = RouteTable::default();
        let asked = Asked {
            table: &table,
            config: &config,
            options: &options,
            provided: &[],
            authority: None,
            intermediate: None,
            ask: Some(ASK),
            acme_authority: None,
            machine: None,
        };
        let planned = plan(&asked).configuration;
        for document in [planned, bootstrap(&loopback), drained(&loopback)] {
            assert_eq!(document["admin"]["listen"], "127.0.0.1:20123");
            let log = &document["logging"]["logs"]["certificates"]["writer"]["filename"];
            assert_eq!(log, "/home/ana/root/proxy/log/tls.log");
        }
    }

    #[test]
    fn nothing_routed_is_nothing_to_run_but_an_edge_another_machine_is_sent_to() {
        assert!(planned("", Vec::new(), false, &[]).nothing);
        assert!(!planned("", Vec::new(), true, &[]).nothing);
        assert!(!planned("proxy: { behind: {} }", Vec::new(), false, &[]).nothing);
        assert!(!planned_at("controlPlane: { upstream: /a/b/c }", &["a.example.com"], Vec::new(), false, &[]).nothing);
    }

    fn forward(at: RouteAddress, to: RouteAddress, url: &str, ca: Option<&str>) -> EdgeRoute {
        let edge = EdgeEndpoint { url: url.to_owned(), ca: ca.map(str::to_owned) };
        EdgeRoute {
            at,
            need: String::new(),
            upstreams: Upstreams::Forward(Box::new(ForwardTo { edge, to })),
            ..host("x", CertificatePolicy::Acme, Upstreams::None)
        }
    }

    fn at_host(host: &str) -> RouteAddress {
        RouteAddress::Host(HostAddress { host: host.to_owned() })
    }

    fn at_port(port: u16) -> RouteAddress {
        RouteAddress::Port(PortAddress { port })
    }

    const ROOT: &str = "-----BEGIN CERTIFICATE-----\nMIIB\nAA==\n-----END CERTIFICATE-----\n";
    const ASK: &str = "http://127.0.0.1:20999/ask";

    #[test]
    fn a_forward_hands_each_request_to_the_other_edge_as_it_was_asked() {
        let routes = vec![
            forward(at_host("a.example.com"), at_host("a.example.com"), "https://198.51.100.7", Some(ROOT)),
            forward(at_port(20001), at_port(20003), "https://[2001:db8::7]:8443", Some(ROOT)),
            forward(at_port(20002), at_host("b.eu.example.com"), "http://198.51.100.7:8080", None),
            forward(at_host("c.example.com"), at_host("c.example.com"), "https://198.51.100.7", None),
        ];
        let plan = planned("", routes, true, &[]);
        let proxy = |server: &str, at: usize| {
            let handle = handler(&plan, server, at);
            assert_eq!(handle["handler"], "reverse_proxy", "{handle:#}");
            handle
        };
        let host = |server, at| proxy(server, at)["headers"]["request"]["set"].clone();
        // The host its client asked for, and the client's address this edge determined, whatever it was told.
        // Exact hosts, the longer first: this one before the machine's own address.
        let a = proxy("port-443", 0);
        assert_eq!(a["upstreams"], json!([{ "dial": "198.51.100.7:443" }]));
        assert_eq!(host("port-443", 0)["Host"], json!(["{http.request.hostport}"]));
        assert_eq!(host("port-443", 0)["X-Forwarded-For"], json!(["{http.vars.client_ip}"]));
        assert_eq!(a["transport"]["tls"]["ca"], json!({ "provider": "inline", "trusted_ca_certs": ["MIIBAA=="] }));
        // A port of the machine leads to a port of the other; a port that is now a host is asked as that host.
        assert_eq!(proxy("port-20001", 0)["upstreams"], json!([{ "dial": "[2001:db8::7]:20003" }]));
        let b = proxy("port-20002", 0);
        assert_eq!(
            (&b["upstreams"], &b["transport"]["tls"]),
            (&json!([{ "dial": "198.51.100.7:8080" }]), &Value::Null)
        );
        assert_eq!(host("port-20002", 0)["Host"], json!(["b.eu.example.com"]));
        // An edge over TLS named with no authority is verified by the public roots.
        assert_eq!(proxy("port-443", 1)["transport"]["tls"], json!({}));
    }

    #[test]
    fn the_forwarding_peers_of_a_route_are_believed_there_alone_and_a_new_attempt_is_another_configuration() {
        let mut moved = host("a.example.com", CertificatePolicy::Acme, service(30));
        moved.forwarded_from = vec!["192.0.2.80".into()];
        moved.certificate_attempt = 2;
        let routes = vec![moved, host("b.example.com", CertificatePolicy::Acme, service(30))];
        let plan = planned("", routes, true, &[]);
        let server = &plan.configuration["apps"]["http"]["servers"]["port-443"];
        assert_eq!(server["trusted_proxies"]["ranges"], json!(["192.0.2.80"]));
        let routes = server["routes"].as_array().unwrap();
        let of = |host: &str| routes.iter().find(|route| route["match"][0]["host"][0] == host).unwrap().clone();
        assert_eq!(of("a.example.com")["@id"], "telo-certificate-a.example.com-2");
        assert_eq!(of("a.example.com")["handle"][0]["handler"], "reverse_proxy");
        let stripped = &of("b.example.com")["handle"][0];
        assert_eq!(stripped["routes"][0]["match"], json!([{ "remote_ip": { "ranges": ["192.0.2.80"] } }]));
        assert_eq!(stripped["routes"][0]["handle"][0]["request"]["delete"][0], "X-Forwarded-For");
        assert_eq!(
            stripped["routes"][0]["handle"][1],
            json!({ "handler": "vars", "client_ip": "{http.request.remote.host}" })
        );
        assert_eq!(of("b.example.com")["@id"], Value::Null);
    }

    #[test]
    fn an_address_both_forwarded_and_served_here_is_answered_here_for_the_peers_it_believes_and_forwarded_otherwise() {
        let mut own = host("a.example.com", CertificatePolicy::Acme, service(30));
        own.forwarded_from = vec!["198.51.100.7".into()];
        own.certificate_attempt = 3;
        let away = forward(at_host("a.example.com"), at_host("a.example.com"), "https://198.51.100.7", Some(ROOT));
        let away = EdgeRoute { environment_id: own.environment_id.clone(), ..away };
        let plan = planned("", vec![away.clone(), own.clone()], true, &[]);
        assert!(plan.refused.is_empty() && plan.pending.is_empty(), "{:?} {:?}", plan.refused, plan.pending);
        assert!(plan.routed.contains_key(&RouteKey::of(&own)) && plan.routed.contains_key(&RouteKey::of(&away)));
        let server = &plan.configuration["apps"]["http"]["servers"]["port-443"];
        let at: Vec<_> = server["routes"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|route| route["match"][0]["host"][0] == "a.example.com")
            .cloned()
            .collect();
        // One route for the address: its peers first, to the environment's own address, then the forward.
        assert_eq!(at.len(), 1, "{at:#?}");
        assert_eq!(at[0]["@id"], "telo-certificate-a.example.com-3");
        let both = &at[0]["handle"].as_array().unwrap().last().unwrap()["routes"];
        assert_eq!(both[0]["match"], json!([{ "remote_ip": { "ranges": ["198.51.100.7"] } }]));
        assert_eq!(both[0]["terminal"], true);
        assert_eq!(both[0]["handle"][0]["upstreams"], json!([{ "dial": "10.214.0.30:8080" }]));
        assert_eq!(both[1]["handle"][0]["upstreams"], json!([{ "dial": "198.51.100.7:443" }]));
        assert_eq!(server["trusted_proxies"]["ranges"], json!(["198.51.100.7"]));
        // A route that believes nobody is answered by the forward alone; a forward that cannot be leaves it alone.
        own.forwarded_from.clear();
        let plan = planned("", vec![away.clone(), own.clone()], true, &[]);
        assert_eq!(handler(&plan, "port-443", 0)["upstreams"], json!([{ "dial": "198.51.100.7:443" }]));
        // An authority that holds no certificate verifies nothing (one named with none is the public roots').
        let unverifiable = forward(at_host("a.example.com"), at_host("a.example.com"), "https://198.51.100.7", Some("none"));
        let unverifiable = EdgeRoute { environment_id: own.environment_id.clone(), ..unverifiable };
        let plan = planned("", vec![unverifiable.clone(), own.clone()], true, &[]);
        assert!(plan.refused.contains_key(&RouteKey::of(&unverifiable)));
        assert_eq!(handler(&plan, "port-443", 0)["upstreams"], json!([{ "dial": "10.214.0.30:8080" }]));
    }

    #[test]
    fn an_instance_is_told_one_client_address_the_one_the_edge_determined() {
        let routes = vec![host("a.example.com", CertificatePolicy::Acme, service(30))];
        for config in ["", "proxy: { behind: { trustedProxies: [192.0.2.1] } }"] {
            let plan = planned(config, routes.clone(), true, &[]);
            let server = if config.is_empty() { "port-443" } else { "behind" };
            let routes = plan.configuration["apps"]["http"]["servers"][server]["routes"].as_array().unwrap().clone();
            let at = routes.iter().find(|route| route["match"][0]["host"][0] == "a.example.com").unwrap();
            let proxy = at["handle"].as_array().unwrap().last().unwrap();
            assert_eq!(proxy["headers"]["request"]["set"], json!({ "X-Forwarded-For": ["{http.vars.client_ip}"] }));
        }
    }

    /// Behind a cluster's routing layer the client is the hop the layer appended, a peer is believed by that hop
    /// (never by the connection, which is the data plane's), and the edge another machine is sent to is the host
    /// the layer leads here.
    #[test]
    fn behind_a_routing_layer_the_client_is_the_hop_it_appended_and_a_peer_is_believed_by_it() {
        let behind = crate::config::Behind { listen: "0.0.0.0:8080".parse().unwrap(), ..Default::default() };
        let config = Config { proxy: Proxy { behind: Some(behind), ..Proxy::default() }, ..Config::default() };
        let options = EdgeOptions {
            routing_layer: Some(RoutingLayer { edge_host: Some("edge-k3.apps.example.com".to_owned()) }),
            ..EdgeOptions::default()
        };
        let mut own = host("a.example.com", CertificatePolicy::Acme, service(30));
        own.forwarded_from = vec!["198.51.100.7".into()];
        let away = forward(at_host("a.example.com"), at_host("a.example.com"), "https://198.51.100.7", Some(ROOT));
        let away = EdgeRoute { environment_id: own.environment_id.clone(), ..away };
        let other = forward(at_host("b.example.com"), at_host("b.example.com"), "https://198.51.100.7", Some(ROOT));
        let table = RouteTable { routes: vec![away, own, other], sessions: None, control_plane: Vec::new() };
        let plan = plan(&Asked {
            table: &table,
            config: &config,
            options: &options,
            provided: &[],
            authority: None,
            intermediate: None,
            ask: None,
            acme_authority: None,
            machine: None,
        });
        assert!(plan.refused.is_empty() && plan.pending.is_empty(), "{:?} {:?}", plan.refused, plan.pending);
        let server = &plan.configuration["apps"]["http"]["servers"]["behind"];
        assert_eq!((&server["listen"], &server["automatic_https"]), (&json!(["0.0.0.0:8080"]), &json!({ "disable": true })));
        assert_eq!(server["trusted_proxies"]["ranges"], json!(["0.0.0.0/0", "::/0"]));
        assert_eq!(plan.configuration["apps"]["tls"], Value::Null);
        let routes = server["routes"].as_array().unwrap();
        // First of all, the client is the hop the layer appended.
        assert_eq!(routes[0], client_from(LAST_HOP));
        assert_eq!(routes[0]["handle"][0], json!({ "handler": "vars", "client_ip": "{http.regexp.hop.1}" }));
        // Read off every line of the header joined, so a line the layer added after a client's own is the one taken:
        // `X-Forwarded-For: 6.6.6.6` then `X-Forwarded-For: 192.0.2.1` is `6.6.6.6,192.0.2.1`, client 192.0.2.1.
        let matcher = json!([{ "vars_regexp": { "{http.request.header.X-Forwarded-For}": { "name": "hop", "pattern": LAST_HOP } } }]);
        assert_eq!(routes[0]["match"], matcher);
        let at = |host: &str| routes.iter().find(|route| route["match"][0]["host"][0] == host).unwrap().clone();
        // A peer is believed by that hop, and the client it named before it is told to the instance.
        let both = at("a.example.com")["handle"].as_array().unwrap().last().unwrap()["routes"].clone();
        assert_eq!(both[0]["match"], json!([{ "client_ip": { "ranges": ["198.51.100.7"] } }]));
        assert_eq!(both[0]["handle"][0]["routes"][0], client_from(HOP_BEFORE_LAST));
        assert_eq!(both[0]["handle"][1]["upstreams"], json!([{ "dial": "10.214.0.30:8080" }]));
        assert_eq!(both[1]["handle"][0]["upstreams"], json!([{ "dial": "198.51.100.7:443" }]));
        // Nothing the layer said of the request is dropped where the peer is not believed.
        assert_eq!(at("b.example.com")["handle"][0]["handler"], "reverse_proxy");
        let edge = at("edge-k3.apps.example.com");
        assert_eq!(edge["handle"][0]["routes"][0]["match"], json!([{ "path": [PEER_ADDRESS_PATH] }]));
        assert_eq!(edge["handle"][0]["routes"][0]["handle"][0]["body"], "{http.vars.client_ip}");
    }

    #[test]
    fn a_loopback_listener_is_listened_at_on_both_loopbacks_where_the_other_is_there() {
        let at = |text: &str| text.parse::<SocketAddr>().unwrap();
        assert_eq!(listened(at("127.0.0.1:7700"), true), ["127.0.0.1:7700", "[::1]:7700"]);
        assert_eq!(listened(at("[::1]:7700"), true), ["[::1]:7700", "127.0.0.1:7700"]);
        assert_eq!(listened(at("127.0.0.1:7700"), false), ["127.0.0.1:7700"]);
        assert_eq!(listened(at("0.0.0.0:7700"), true), ["0.0.0.0:7700"]);
    }

    #[test]
    fn the_edge_says_where_it_is_reached_and_who_asks_it() {
        let config = |text: &str| Config::load(Some(&format!("{text}\n#"))).unwrap();
        let authority = Authority { fingerprint: "ab".repeat(32), certificate: ROOT.to_owned() };
        let machine = Some("203.0.113.7".parse().unwrap());
        let options = EdgeOptions::default();
        let public = edge_endpoint(&config(""), &options, Some(&authority), machine).unwrap();
        assert_eq!((public.url.as_str(), public.ca.as_deref()), ("https://203.0.113.7", Some(ROOT)));
        assert_eq!(edge_endpoint(&config(""), &options, None, machine), None);
        let v6 = edge_endpoint(
            &config(""),
            &EdgeOptions { https: 8443, ..options.clone() },
            Some(&authority),
            Some("2001:db8::7".parse().unwrap()),
        );
        assert_eq!(v6.unwrap().url, "https://[2001:db8::7]:8443");
        let behind = |listen: &str| {
            let text = format!("proxy: {{ behind: {{ listen: \"{listen}\", trustedProxies: [192.0.2.1] }} }}");
            edge_endpoint(&config(&text), &options, None, machine).unwrap()
        };
        assert_eq!(behind("127.0.0.1:8080"), EdgeEndpoint { url: "http://127.0.0.1:8080".into(), ca: None });
        assert_eq!(behind("0.0.0.0:8080").url, "http://203.0.113.7:8080");
        let plan = planned("", Vec::new(), true, &[]);
        let edge = handler(&plan, "port-443", 0);
        assert_eq!(edge["routes"][0]["match"], json!([{ "path": [PEER_ADDRESS_PATH] }]));
        assert_eq!(edge["routes"][0]["handle"][0]["body"], "{http.request.remote.host}");
        let server = &plan.configuration["apps"]["http"]["servers"]["port-443"];
        assert_eq!(server["routes"][0]["match"], json!([{ "host": ["203.0.113.7"] }]));
        assert_eq!(server["tls_connection_policies"][0]["default_sni"], "203.0.113.7");
    }
}
