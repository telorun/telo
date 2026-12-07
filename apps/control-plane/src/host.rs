//! What a request is answered from. No Node twin.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError, Weak};

use tokio::sync::{watch, Notify, Semaphore};

use crate::blobs::Blobs;
use crate::bounds::{
    AGENT_BODIES_BYTES, DOWNLOADS, EXCHANGE_BODIES_BYTES, FOLLOWERS, JSON_BODIES_BYTES, LOG_FOLLOWERS, PASSWORD_HASHES,
    UPLOADS,
};
use crate::dns::Resolver;
use crate::error::Failure;
use crate::identity::client_address::TrustedProxies;
use crate::identity::dpop::Nonces;
use crate::identity::issuer_keys::IssuerKeys;
use crate::identity::origins::FixedOrigins;
use crate::identity::tokens::TokenHost;
use crate::mirror::Mirror;
use crate::sealing::data_keys::DataKeys;
use crate::store::Store;

pub struct Host {
    pub address: String,
    /// What people see this control plane called.
    pub name: String,
    /// The path of the address, without a slash at its end.
    pub root: String,
    pub store: Store,
    /// When it began to serve: nobody could be heard from before.
    pub started_at: i64,
    pub blobs: Blobs,
    /// Where backups are put.
    pub backups: Blobs,
    pub state_dir: std::path::PathBuf,
    pub keys: DataKeys,
    pub tokens: TokenHost,
    pub issuers: IssuerKeys,
    /// The identity provider's endpoints are asked through it, held as an issuer's are.
    pub identity_http: telorun_http_transport::HttpClient,
    pub nonces: Nonces,
    pub origins: FixedOrigins,
    pub mirror: Mirror,
    pub cache_max_bytes: u64,
    /// The images `X+unreleased` is run by; none but in a build with the feature `unreleased-runtime`.
    pub unreleased_images: Vec<String>,
    pub resolver: Resolver,
    pub trusted_proxies: TrustedProxies,
    pub limits: Limits,
    pub polls: Polls,
    pub faults: Faults,
    pub sessions: SessionSettings,
    pub shares: ShareSettings,
    pub studio: StudioSettings,
    /// `true` once it stops: what is held open ends.
    pub stopping: watch::Sender<bool>,
}

impl Host {
    /// Resolves once the program stops.
    pub async fn stopped(&self) {
        let mut stopping = self.stopping.subscribe();
        // The sender is this host's own, so it outlives whoever waits.
        let _ = stopping.wait_for(|stopping| *stopping).await;
    }
}

/// What its configuration says of editor sessions.
#[derive(Debug, Clone, Default)]
pub struct SessionSettings {
    /// The co-resident session agent every session is offered.
    pub agent: Option<crate::session_agent::SessionAgentConfig>,
    /// The most running sessions one account holds across every target.
    pub max_per_owner: Option<u64>,
}

/// What its configuration says of shares.
#[derive(Debug, Clone, Default)]
pub struct ShareSettings {
    /// The most shares one account holds connected at once; `None` for as many as it keeps.
    pub max_connected_per_owner: Option<u64>,
    /// Bytes per second a share's tunnel carries each way, which the relay shapes it to; `None` for no shaping.
    pub max_bytes_per_second: Option<u64>,
}

/// Where Studio's web build is served, if anywhere.
#[derive(Debug, Clone)]
pub struct StudioSettings {
    /// Off, every path of it answers the page saying how Studio desktop connects.
    pub enabled: bool,
    /// The origin it is served at where that is another than the control plane's own; at the control plane's own
    /// host every path of it is then redirected there.
    pub url: Option<String>,
}

impl StudioSettings {
    /// The host Studio is served at apart from the control plane's, lowercase.
    pub fn host(&self) -> Option<String> {
        let url = url::Url::parse(self.url.as_deref()?).ok()?;
        url.host_str().map(str::to_ascii_lowercase)
    }
}

/// What is done at once, of work that holds memory or a transfer.
pub struct Limits {
    pub uploads: Arc<Semaphore>,
    pub downloads: Arc<Semaphore>,
    /// Bytes of JSON bodies in flight.
    pub json_bytes: Arc<Semaphore>,
    /// Bytes of the exchanges' bodies in flight.
    pub exchange_bytes: Arc<Semaphore>,
    /// Bytes of agents' bodies in flight.
    pub agent_bytes: Arc<Semaphore>,
    /// Event streams that are followed, and those of them that are of logs.
    pub followers: Arc<Semaphore>,
    pub log_followers: Arc<Semaphore>,
    /// Passwords hashed at once.
    pub password_hashes: Arc<Semaphore>,
}

impl Default for Limits {
    fn default() -> Self {
        let of = |permits| Arc::new(Semaphore::new(permits));
        Self {
            uploads: of(UPLOADS),
            downloads: of(DOWNLOADS),
            json_bytes: of(JSON_BODIES_BYTES),
            exchange_bytes: of(EXCHANGE_BODIES_BYTES),
            agent_bytes: of(AGENT_BODIES_BYTES),
            followers: of(FOLLOWERS),
            log_followers: of(LOG_FOLLOWERS),
            password_hashes: of(PASSWORD_HASHES),
        }
    }
}

/// The one poll of each agent that is held: another of the same agent ends it.
#[derive(Default)]
pub struct Polls(Arc<Mutex<HashMap<String, Weak<Notify>>>>);

impl Polls {
    pub fn begin(&self, agent: &str) -> PollTurn {
        let replaced = Arc::new(Notify::new());
        let mut held = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(before) =
            held.insert(agent.to_owned(), Arc::downgrade(&replaced)).and_then(|before| before.upgrade())
        {
            before.notify_one();
        }
        PollTurn { polls: Arc::clone(&self.0), agent: agent.to_owned(), replaced }
    }
}

pub struct PollTurn {
    polls: Arc<Mutex<HashMap<String, Weak<Notify>>>>,
    agent: String,
    replaced: Arc<Notify>,
}

impl PollTurn {
    pub async fn replaced(&self) {
        self.replaced.notified().await;
    }
}

impl Drop for PollTurn {
    fn drop(&mut self) {
        let mut held = self.polls.lock().unwrap_or_else(PoisonError::into_inner);
        if held.get(&self.agent).is_some_and(|of| of.ptr_eq(&Arc::downgrade(&self.replaced))) {
            held.remove(&self.agent);
        }
    }
}

/// Where a test stops the program in the middle of its work. Nothing does otherwise.
#[derive(Clone, Default)]
pub struct Faults(Option<Arc<dyn Fn(&'static str) -> bool + Send + Sync>>);

impl Faults {
    pub fn stopping_where(at: impl Fn(&'static str) -> bool + Send + Sync + 'static) -> Self {
        Self(Some(Arc::new(at)))
    }

    pub fn reached(&self, point: &'static str) -> Result<(), Failure> {
        match &self.0 {
            Some(stops) if stops(point) => Err(Failure::internal(format!("stopped at {point}"))),
            _ => Ok(()),
        }
    }
}
