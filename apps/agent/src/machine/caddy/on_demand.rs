//! Whom the proxy asks before it issues a host's certificate on demand: a host of a family in force, and of the
//! session hosts' family only one of a session served now, so an unknown name under a base domain gets none. On the
//! machine's loopback, at a port kept across starts so the configuration names the same one. No Node twin.

use std::collections::BTreeSet;
use std::io;
use std::net::{Ipv4Addr, SocketAddr};
use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};

use telorun_http_transport::http::{Method, StatusCode};
use telorun_http_transport::{serve, Body, IncomingBody, Listener, Peer, Request, Response, ServerOptions};

use crate::files::{read_bounded, write_private};

const PATH: &str = "/telo/on-demand";

/// What may be issued now.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Admitted {
    /// Families (`*.` first) in force whose hosts are issued on demand.
    pub families: BTreeSet<String>,
    /// Of them, the session hosts', whose hosts are admitted only while served.
    pub session_family: Option<String>,
    pub session_hosts: BTreeSet<String>,
}

impl Admitted {
    /// Whether the certificate of `name` may be issued: one label of a family in force.
    pub fn admits(&self, name: &str) -> bool {
        let name = name.to_ascii_lowercase();
        let Some((_, parent)) = name.split_once('.') else { return false };
        let family = format!("*.{parent}");
        if !self.families.contains(&family) {
            return false;
        }
        self.session_family.as_ref() != Some(&family) || self.session_hosts.contains(&name)
    }
}

/// The endpoint the proxy is given, for the port answered at.
pub fn endpoint(port: u16) -> String {
    format!("http://{}{PATH}", SocketAddr::from((Ipv4Addr::LOCALHOST, port)))
}

/// Answers at a loopback port from now on — the one `kept` names where it is free, else another, which it then
/// names — and returns it.
pub fn answer(kept: &Path, admitted: Arc<Mutex<Admitted>>) -> io::Result<u16> {
    let held = read_bounded(kept, 16)?.and_then(|bytes| String::from_utf8(bytes).ok()?.trim().parse::<u16>().ok());
    let listener = match held.map(|port| std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port))) {
        Some(Ok(listener)) => listener,
        _ => std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?,
    };
    let port = listener.local_addr()?.port();
    if held != Some(port) {
        write_private(kept, port.to_string().as_bytes())?;
    }
    listener.set_nonblocking(true)?;
    let listener = tokio::net::TcpListener::from_std(listener)?;
    let handler = move |request: Request<IncomingBody>, _: Peer| {
        let asked = (request.method() == Method::GET && request.uri().path() == PATH)
            .then(|| domain(request.uri().query().unwrap_or("")))
            .flatten();
        let admits = asked.is_some_and(|name| admitted.lock().unwrap_or_else(PoisonError::into_inner).admits(&name));
        async move {
            let mut response = Response::new(Body::empty());
            *response.status_mut() = if admits { StatusCode::OK } else { StatusCode::FORBIDDEN };
            response
        }
    };
    tokio::task::spawn_local(serve(Listener::Tcp(listener), ServerOptions::default(), handler, std::future::pending()));
    Ok(port)
}

/// The `domain` the proxy names in its query.
fn domain(query: &str) -> Option<String> {
    url::form_urlencoded::parse(query.as_bytes()).find(|(name, _)| name == "domain").map(|(_, value)| value.into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_host_is_admitted_of_a_family_in_force_and_a_session_host_only_while_served() {
        let admitted = Admitted {
            families: ["*.apps.lab.internal", "*.shop.lab.internal"].map(str::to_owned).into(),
            session_family: Some("*.apps.lab.internal".to_owned()),
            session_hosts: ["m7p2w4.apps.lab.internal", "8080-m7p2w4.apps.lab.internal"].map(str::to_owned).into(),
        };
        for name in ["m7p2w4.apps.lab.internal", "8080-M7P2W4.apps.lab.internal", "eu.shop.lab.internal"] {
            assert!(admitted.admits(name), "{name}");
        }
        for name in ["unknown.apps.lab.internal", "a.m7p2w4.apps.lab.internal", "apps.lab.internal", "x.other.internal", "lab"] {
            assert!(!admitted.admits(name), "{name}");
        }
        assert_eq!(domain("domain=m7p2w4.apps.lab.internal&x=1").as_deref(), Some("m7p2w4.apps.lab.internal"));
        assert_eq!(endpoint(20999), "http://127.0.0.1:20999/telo/on-demand");
    }

    #[tokio::test]
    async fn the_proxy_is_answered_whether_a_host_may_be_issued() {
        let local = tokio::task::LocalSet::new();
        local
            .run_until(async {
                let state = tempfile::tempdir().unwrap();
                let kept = state.path().join("ask.port");
                let admitted = Arc::new(Mutex::new(Admitted {
                    families: ["*.apps.lab.internal".to_owned()].into(),
                    session_family: Some("*.apps.lab.internal".to_owned()),
                    session_hosts: ["m7p2w4.apps.lab.internal".to_owned()].into(),
                }));
                let port = answer(&kept, Arc::clone(&admitted)).unwrap();
                assert_eq!(std::fs::read_to_string(&kept).unwrap(), port.to_string());
                let asked = |name: &str| {
                    let url = format!("{}?domain={name}", endpoint(port));
                    async move {
                        let client = telorun_http_transport::HttpClient::tcp(None, telorun_http_transport::EgressPolicy::open());
                        let request = Request::get(url).body(Body::empty()).unwrap();
                        client.send(request, telorun_http_transport::Deadlines::default()).await.unwrap().status().as_u16()
                    }
                };
                assert_eq!(asked("m7p2w4.apps.lab.internal").await, 200);
                assert_eq!(asked("unknown.apps.lab.internal").await, 403);
                admitted.lock().unwrap().session_hosts.clear();
                assert_eq!(asked("m7p2w4.apps.lab.internal").await, 403);
            })
            .await;
    }
}
