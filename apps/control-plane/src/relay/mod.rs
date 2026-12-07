//! The share relay (`telo-control-plane relay`): another role of the program over the one store. It holds the
//! tunnels of shared runs (`telo run --share`) and answers their visitors from them, never asking the store per
//! request; it writes the store only through the shares' model — registering itself at the address it listens on,
//! the fence of each tunnel, a renewal every `SHARE_LEASE_RENEWED_EVERY`, a clean close's release and each tunnel's
//! ports.

mod byte_rate;
pub mod control;
mod hosts;
mod tunnel;
mod visitors;

use std::collections::HashMap;
use std::future::Future;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use telorun_http_transport::{serve, Body, IncomingBody, Listener, Peer, Request, Response, ServerOptions};
use tokio::net::TcpListener;
use tokio::sync::mpsc;

use crate::bounds::{
    SHARE_LEASE_RENEWED_EVERY, STOP_GRACE, TUNNEL_CLOSE_GRACE, TUNNEL_GOAWAY_GRACE, TUNNEL_HELLO_WITHIN,
    TUNNEL_PING_EVERY, TUNNEL_SILENCE, VISITOR_ANSWER_WITHIN,
};
use crate::error::StartRefusal;
use crate::host::ShareSettings;
use crate::identity::dpop::{ensure_nonces, Nonces};
use crate::model::rows::TargetRow;
use crate::model::shares::{register_relay, release, renew, LeaseHold, Renewal};
use crate::store::records::select_one;
use crate::store::Store;
use crate::{in_read, in_write, values};

pub use tunnel::SUBPROTOCOL;

/// The relay's clocks: the protocol's and the control plane's bounds, which only a test shortens.
#[derive(Debug, Clone)]
pub struct RelayTimings {
    pub hello: Duration,
    pub ping: Duration,
    pub silence: Duration,
    pub goaway_grace: Duration,
    pub close_grace: Duration,
    pub answer_within: Duration,
    pub renew_every: Duration,
    /// How often a tunnel looks whether the store's clock has moved into the next DPoP nonce window.
    pub nonce_check: Duration,
}

impl Default for RelayTimings {
    fn default() -> Self {
        Self {
            hello: TUNNEL_HELLO_WITHIN,
            ping: TUNNEL_PING_EVERY,
            silence: TUNNEL_SILENCE,
            goaway_grace: TUNNEL_GOAWAY_GRACE,
            close_grace: TUNNEL_CLOSE_GRACE,
            answer_within: VISITOR_ANSWER_WITHIN,
            renew_every: SHARE_LEASE_RENEWED_EVERY,
            nonce_check: Duration::from_secs(1),
        }
    }
}

/// How a relay is started.
pub struct RelayOptions {
    /// Where it listens, an IP literal and a port: the address it registers, which its target's router dials.
    pub listen: SocketAddr,
    /// The target it serves, by id or name; `None` for the control plane's own machine's.
    pub target: Option<String>,
    pub timings: RelayTimings,
}

/// What a tunnel is told by the relay.
pub(crate) enum Command {
    /// Another run took the share over.
    Supersede,
    /// The share was deleted.
    Gone,
    /// The same run connected again: this socket is stale.
    Replaced,
    Shutdown,
}

/// A tunnel the relay holds a share's lease for.
struct Held {
    serial: u64,
    epoch: i64,
    commands: mpsc::UnboundedSender<Command>,
    route: Option<Arc<visitors::Route>>,
}

pub struct RelayHost {
    store: Store,
    /// The control plane's address: the audience and issuer of every tunnel's token.
    address: String,
    nonces: Nonces,
    shares: ShareSettings,
    relay_id: String,
    target_id: String,
    upstream: SocketAddr,
    timings: RelayTimings,
    serials: AtomicU64,
    held: Mutex<HashMap<String, Held>>,
    /// Renewals and releases, one at a time: a renewal in flight never extends a lease released meanwhile.
    writes: tokio::sync::Mutex<()>,
}

impl RelayHost {
    fn next_serial(&self) -> u64 {
        self.serials.fetch_add(1, Ordering::SeqCst)
    }

    fn held(&self) -> std::sync::MutexGuard<'_, HashMap<String, Held>> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// How long until `at` on the store's clock.
    fn until(&self, at: i64) -> Duration {
        Duration::from_millis(u64::try_from(at - self.store.now()).unwrap_or(0))
    }

    /// The tunnel holds the share at `epoch` now; false where a newer epoch is held here, and it is superseded.
    fn connected(&self, share: &str, serial: u64, epoch: i64, commands: mpsc::UnboundedSender<Command>) -> bool {
        let mut held = self.held();
        if let Some(before) = held.get(share) {
            if before.epoch > epoch {
                return false;
            }
            let _ = before.commands.send(if before.epoch == epoch { Command::Replaced } else { Command::Supersede });
        }
        held.insert(share.to_owned(), Held { serial, epoch, commands, route: None });
        true
    }

    /// Visitors may be sent through the tunnel.
    fn routable(&self, share: &str, serial: u64, route: Arc<visitors::Route>) {
        if let Some(held) = self.held().get_mut(share).filter(|held| held.serial == serial) {
            held.route = Some(route);
        }
    }

    /// No new visitor is sent through it.
    fn unroutable(&self, share: &str, serial: u64) {
        if let Some(held) = self.held().get_mut(share).filter(|held| held.serial == serial) {
            held.route = None;
        }
    }

    /// Another run holds the share: its lease is no longer this tunnel's.
    fn superseded(&self, share: &str, serial: u64) {
        let mut held = self.held();
        if held.get(share).is_some_and(|held| held.serial == serial) {
            held.remove(share);
        }
    }

    /// It ended; whether it held the share's lease.
    fn ended(&self, share: &str, serial: u64) -> bool {
        let mut held = self.held();
        let was = held.get(share).is_some_and(|held| held.serial == serial);
        if was {
            held.remove(share);
        }
        was
    }

    fn route_of(&self, share: &str) -> Option<Arc<visitors::Route>> {
        self.held().get(share).and_then(|held| held.route.clone())
    }

    async fn release(&self, share: &str, epoch: i64) {
        let _turn = self.writes.lock().await;
        let hold = LeaseHold { share_id: share.to_owned(), epoch };
        if let Err(failure) = in_write!(&self.store, tx => release(&tx, &hold).await) {
            tracing::error!(share, error = %failure, "a share's lease could not be released; it lapses");
        }
    }

    /// The relay's own lease and every lease it holds, in one write; a share deleted or taken over meanwhile is
    /// told to its tunnel.
    async fn renew(&self) {
        let _turn = self.writes.lock().await;
        let holds: Vec<LeaseHold> = self
            .held()
            .iter()
            .map(|(share, held)| LeaseHold { share_id: share.clone(), epoch: held.epoch })
            .collect();
        let (upstream, target, relay) = (self.upstream, self.target_id.clone(), self.relay_id.clone());
        let renewed = in_write!(&self.store, tx => {
            register_relay(&tx, upstream, &target).await?;
            renew(&tx, &relay, &holds).await
        });
        let renewals = match renewed {
            Ok(renewals) => renewals,
            Err(failure) => {
                tracing::error!(shares = holds.len(), error = %failure, "the share leases could not be renewed; they lapse unless a later renewal lands");
                return;
            }
        };
        let held = self.held();
        for (hold, renewal) in renewals {
            let Some(tunnel) = held.get(&hold.share_id).filter(|held| held.epoch == hold.epoch) else { continue };
            match renewal {
                Renewal::Renewed => {}
                Renewal::Gone => drop(tunnel.commands.send(Command::Gone)),
                Renewal::EpochMoved => drop(tunnel.commands.send(Command::Supersede)),
            }
        }
    }
}

/// A relay registered and listening, not yet serving.
pub struct Relay {
    host: Arc<RelayHost>,
    listener: TcpListener,
}

/// A relay's address is the one its target's router dials: an unspecified one names none.
pub fn refuse_unspecified(listen: SocketAddr) -> Result<(), StartRefusal> {
    match listen.ip().is_unspecified() {
        true => Err(StartRefusal::other(format!(
            "--address {} is every address: name the one this machine's router reaches the relay at",
            listen.ip()
        ))),
        false => Ok(()),
    }
}

/// Registers a relay of the target `options` names at the address it listens on, or refuses to start: the address
/// must be an IP literal its target's router dials, never an unspecified one, and a named target must exist.
pub async fn open_relay(
    store: Store,
    address: String,
    shares: ShareSettings,
    options: RelayOptions,
) -> Result<Relay, StartRefusal> {
    refuse_unspecified(options.listen)?;
    let target = match &options.target {
        Some(named) => {
            let sql = "WHERE (id = ? OR name = ?) AND deleted_at IS NULL ORDER BY id LIMIT 1";
            let found: Option<TargetRow> = in_read!(&store, tx => select_one(&tx, sql, values![named, named]).await)?;
            found.ok_or_else(|| StartRefusal::other(format!("there is no target {named}; name one with --target")))?
        }
        None => {
            let sql = "WHERE local = 1 AND deleted_at IS NULL LIMIT 1";
            let found: Option<TargetRow> = in_read!(&store, tx => select_one(&tx, sql, values![]).await)?;
            found.ok_or_else(|| {
                StartRefusal::other("this control plane has no target of its own machine; name the target the relay serves with --target <target>")
            })?
        }
    };
    let nonces = ensure_nonces(&store).await?;
    let listener = TcpListener::bind(options.listen)
        .await
        .map_err(|error| StartRefusal::other(format!("{} cannot be listened on: {error}", options.listen)))?;
    let upstream = listener.local_addr().map_err(|error| StartRefusal::other(format!("the relay's address: {error}")))?;
    let target_id = target.id.clone();
    let relay_id = in_write!(&store, tx => register_relay(&tx, upstream, &target_id).await)?;
    tracing::info!(relay = relay_id, target = target.name, upstream = %upstream, "the share relay is registered");
    let host = RelayHost {
        store,
        address,
        nonces,
        shares,
        relay_id,
        target_id,
        upstream,
        timings: options.timings,
        serials: AtomicU64::new(0),
        held: Mutex::new(HashMap::new()),
        writes: tokio::sync::Mutex::new(()),
    };
    Ok(Relay { host: Arc::new(host), listener })
}

impl Relay {
    /// The address it listens on and registered.
    pub fn upstream(&self) -> SocketAddr {
        self.host.upstream
    }

    /// Its id among the target's relays.
    pub fn id(&self) -> &str {
        &self.host.relay_id
    }

    /// Serves until `stop` resolves: then every tunnel closes `1001` and the leases it held lapse.
    pub async fn serve(self, stop: impl Future<Output = ()>) {
        let host = Arc::clone(&self.host);
        let renewing = Renewing(tokio::spawn({
            let host = Arc::clone(&host);
            async move {
                let mut every = tokio::time::interval(host.timings.renew_every);
                every.tick().await;
                loop {
                    every.tick().await;
                    host.renew().await;
                }
            }
        }));
        let options = ServerOptions {
            // A visitor's body is streamed to the run, never held.
            body_bytes: u64::MAX,
            shutdown_grace: STOP_GRACE,
            ..ServerOptions::default()
        };
        let handler = {
            let host = Arc::clone(&host);
            move |request, _: Peer| answer(Arc::clone(&host), request)
        };
        let stopping = async {
            stop.await;
            renewing.0.abort();
            for held in host.held().values() {
                let _ = held.commands.send(Command::Shutdown);
            }
        };
        serve(Listener::Tcp(self.listener), options, handler, stopping).await;
        if let Ok(host) = Arc::try_unwrap(host) {
            host.store.close().await;
        }
    }
}

/// The renewal, ended with the relay however it ends: a relay that went renews nothing.
struct Renewing(tokio::task::JoinHandle<()>);

impl Drop for Renewing {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// One request: a share's tunnel at its endpoint, else a visitor of a share whose tunnel is held here.
async fn answer(host: Arc<RelayHost>, request: Request<IncomingBody>) -> Response<Body> {
    let Some(named) = hosts::request_host(request.headers()) else { return visitors::no_share_here() };
    if let (Some(share), true) = (hosts::tunnel_path_share(request.uri().path()), hosts::visitor_host_share(&named).is_none())
    {
        let share = share.to_owned();
        return tunnel::upgrade(host, request, named, share).await;
    }
    let Some(share) = hosts::visitor_host_share(&named) else { return visitors::no_share_here() };
    let Some(route) = host.route_of(share) else { return visitors::not_connected() };
    let Some(port) = route.port_of(&named) else { return visitors::port_not_shared() };
    visitors::forward(route, request, &named, port, host.timings.answer_within).await
}
