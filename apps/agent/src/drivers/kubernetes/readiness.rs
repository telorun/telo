//! The agent's readiness in its pod: `GET /readyz` on port 8090, which the chart's readiness probe asks. Ready is
//! started, its settings valid, the cluster's API server reached, its control plane answered at this agent's
//! generation, and the Lease held or being waited for — never "holds the Lease", so a second agent, the next release
//! that a rollout surges beside the one it replaces, is ready while it waits. A local task looks every
//! `CLUSTER_READY_LOOK` and the answer is what it saw last. No Node twin.

use std::cell::Cell;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::{Arc, Mutex, PoisonError};

use telorun_http_transport::http::{Method, StatusCode};
use telorun_http_transport::{serve, Body, IncomingBody, Listener, Peer, Request, Response, ServerOptions};
use tokio::net::TcpListener;
use tokio::task::JoinHandle;
use tokio::time::Instant;

use super::api::Cluster;
use super::secret_store::SecretStore;
use crate::agent_state::IDENTITY;
use crate::bounds::{CLUSTER_READY_ASK_AGAIN, CLUSTER_READY_LOOK};
use crate::config::Config;
use crate::control_plane::{connector, CallError, ControlPlane};
use crate::driver::Faults;
use crate::identity::Identity;
use crate::outbound::Trust;

pub const READINESS_PORT: u16 = 8090;
pub const READINESS_PATH: &str = "/readyz";

/// Where the agent stands with the Lease.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Leased {
    Not,
    Waiting,
    Held,
}

/// What a look saw.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Looked {
    pub settings: Result<(), String>,
    pub cluster: Result<(), String>,
    pub control_plane: Result<(), String>,
    pub lease: Leased,
}

/// Ready, or each reason it is not.
pub fn verdict(looked: &Looked) -> Result<(), Vec<String>> {
    let lease = match looked.lease {
        Leased::Not => Err("the Lease is neither held nor waited for".to_owned()),
        Leased::Waiting | Leased::Held => Ok(()),
    };
    let reasons: Vec<String> = [&looked.settings, &looked.cluster, &looked.control_plane, &lease]
        .into_iter()
        .filter_map(|part| part.as_ref().err().cloned())
        .collect();
    if reasons.is_empty() {
        Ok(())
    } else {
        Err(reasons)
    }
}

/// What the readiness answers by: the namespace whose records hold the identity, and the configuration.
pub struct Sources {
    pub cluster: Rc<Cluster>,
    pub namespace: String,
    pub collection: &'static str,
    pub settings: Result<(), String>,
    pub config: Rc<Config>,
    /// `SSL_CERT_FILE`.
    pub certificates: Option<PathBuf>,
}

pub struct Readiness {
    lease: Rc<Cell<Leased>>,
    looking: JoinHandle<()>,
}

impl Drop for Readiness {
    fn drop(&mut self) {
        self.looking.abort();
    }
}

impl Readiness {
    /// Answers at `listener` from now on, and looks.
    pub fn start(listener: TcpListener, sources: Sources) -> Self {
        let answer: Arc<Mutex<Result<(), Vec<String>>>> = Arc::new(Mutex::new(Err(vec!["nothing was looked at yet".to_owned()])));
        let read = Arc::clone(&answer);
        let handler = move |request: Request<IncomingBody>, _: Peer| {
            let said = read.lock().unwrap_or_else(PoisonError::into_inner).clone();
            let (status, text) = match (request.method() == Method::GET && request.uri().path() == READINESS_PATH, said) {
                (false, _) => (StatusCode::NOT_FOUND, String::new()),
                (true, Ok(())) => (StatusCode::OK, "ready\n".to_owned()),
                (true, Err(reasons)) => (StatusCode::SERVICE_UNAVAILABLE, format!("{}\n", reasons.join("\n"))),
            };
            async move {
                let mut response = Response::new(Body::from(text));
                *response.status_mut() = status;
                response
            }
        };
        tokio::task::spawn_local(serve(Listener::Tcp(listener), ServerOptions::default(), handler, std::future::pending()));
        let lease = Rc::new(Cell::new(Leased::Not));
        let looking = tokio::task::spawn_local(look(sources, Rc::clone(&lease), answer));
        Self { lease, looking }
    }

    pub fn leased(&self, lease: Leased) {
        self.lease.set(lease);
    }
}

async fn look(sources: Sources, lease: Rc<Cell<Leased>>, answer: Arc<Mutex<Result<(), Vec<String>>>>) {
    let mut control_plane: Result<(), String> = Err("the control plane was not asked yet".to_owned());
    let mut asked: Option<Instant> = None;
    let reader = SecretStore::unopened(Rc::clone(&sources.cluster), &sources.namespace, "", "", Faults::default());
    loop {
        let cluster = match sources.cluster.get("/version").await {
            Ok(_) => Ok(()),
            Err(error) => Err(format!("the cluster's API server is not reached: {}", error.why())),
        };
        // Once it answered at this generation, it did.
        if control_plane.is_err() && asked.is_none_or(|at| at.elapsed() >= CLUSTER_READY_ASK_AGAIN) {
            asked = Some(Instant::now());
            control_plane = ask(&sources, &reader).await;
        }
        let looked = Looked { settings: sources.settings.clone(), cluster, control_plane: control_plane.clone(), lease: lease.get() };
        *answer.lock().unwrap_or_else(PoisonError::into_inner) = verdict(&looked);
        tokio::time::sleep(CLUSTER_READY_LOOK).await;
    }
}

/// Asks the control plane the identity names whether it serves this agent's generation.
async fn ask(sources: &Sources, reader: &SecretStore) -> Result<(), String> {
    let bytes = reader.read(sources.collection, IDENTITY).await.map_err(|why| format!("the identity cannot be read: {why}"))?;
    let identity = bytes.ok_or("the agent is not enrolled yet")?;
    let identity = Identity::parse(&identity).map_err(|why| format!("{IDENTITY} {why}"))?;
    let enrolled = identity.enrolled.ok_or("the agent is not enrolled yet")?;
    let trust = match &enrolled.certificates {
        Some(pem) => Trust::Pinned(pem.clone()),
        None => Trust::Public(sources.certificates.clone()),
    };
    let http = connector(sources.config.control_plane.as_ref(), &trust);
    let http = http.map_err(|error| format!("the control plane cannot be asked: {error}"))?;
    let asking = ControlPlane::new(&enrolled.control_plane, &enrolled.agent_id, &enrolled.secret, http);
    match asking.desired(None).await {
        Ok(_) => Ok(()),
        Err(CallError::Superseded(release)) => Err(format!(
            "the control plane serves another generation of the agent's protocol, that of release {}",
            release.version
        )),
        Err(error) => Err(format!("the control plane did not answer: {error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_standby_that_waits_for_the_lease_is_ready_and_each_reason_it_is_not_is_said() {
        let ready = Looked { settings: Ok(()), cluster: Ok(()), control_plane: Ok(()), lease: Leased::Waiting };
        assert_eq!(verdict(&ready), Ok(()));
        assert_eq!(verdict(&Looked { lease: Leased::Held, ..ready.clone() }), Ok(()));
        let not = Looked {
            settings: Err("kubernetes.namespaceRole names no ClusterRole".into()),
            cluster: Ok(()),
            control_plane: Err("the control plane serves another generation".into()),
            lease: Leased::Not,
        };
        assert_eq!(
            verdict(&not),
            Err(vec![
                "kubernetes.namespaceRole names no ClusterRole".to_owned(),
                "the control plane serves another generation".to_owned(),
                "the Lease is neither held nor waited for".to_owned(),
            ])
        );
    }
}
