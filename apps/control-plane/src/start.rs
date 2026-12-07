//! Opening everything, serving, and stopping. No Node twin.

use std::future::Future;
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};
#[cfg(unix)]
use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

use telorun_http_transport::{serve, Listener};
use tokio::net::TcpListener;
#[cfg(unix)]
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::watch;
use url::Url;

use crate::agents::install::keep_own_release;
use crate::blobs::{BlobLocation, Blobs};
use crate::bounds::STOP_GRACE;
use crate::certificate_authority::{
    copy_installation_authority, ensure_installation_authority, is_publicly_certifiable,
};
use crate::config::Config;
use crate::dns::Resolver;
use crate::engine::Engine;
use crate::error::StartRefusal;
use crate::host::{Faults, Host, Limits, Polls, StudioSettings};
use crate::identity::dpop::ensure_nonces;
use crate::identity::issuer_keys::IssuerKeys;
use crate::identity::origins::FixedOrigins;
use crate::identity::signing_keys::signing_key;
use crate::identity::tokens::TokenHost;
use crate::local_target::{create_local, keep_enrollment, CreatedLocal};
use crate::maintenance::Maintenance;
use crate::mirror::Mirror;
use crate::model::telo_releases::ReleaseIndex;
use crate::outbound::{database_tls, network_egress, tls};
#[cfg(unix)]
use crate::platform;
#[cfg(unix)]
use crate::random::random_hex;
use crate::release_index::RegistryReleases;
use crate::sealing::data_keys::{is_sealed, DataKeys};
use crate::sealing::encryption_keys::{generated_keys, given_keys, EncryptionKeySettings};
use crate::sealing::sealing_key::ensure_sealing_key;
use crate::server::{answer, options};
use crate::store::open::{open_store, StoreSettings};
#[cfg(unix)]
use crate::store::private_directory;
use crate::store::{Clock, StateLock};
use telorun_http_transport::{EgressPolicy, HttpClient};
use telorun_oci_client::is_private_address;

use crate::in_write;

/// What a test replaces.
#[derive(Default)]
pub struct Replaced {
    pub clock: Option<Clock>,
    pub releases: Option<Arc<dyn ReleaseIndex>>,
    /// Which addresses an issuer may have.
    pub issuer_egress: Option<EgressPolicy>,
    /// Which addresses a registry and a source may have, over plain HTTP too.
    pub mirror_egress: Option<EgressPolicy>,
    /// Registries a test stands in for: each one's name, and the origin asked in its place.
    pub registry_stand_ins: Vec<(String, String)>,
    pub resolver: Option<Resolver>,
    pub faults: Faults,
}

pub struct ControlPlane {
    pub host: Arc<Host>,
    pub releases: Arc<dyn ReleaseIndex>,
    /// Kept for as long as the store is open.
    lock: Option<StateLock>,
}

/// Where content is kept, backups included: a bucket's certificate is held to the authorities of `SSL_CERT_FILE`
/// too.
pub fn open_blobs(config: &Config, location: &BlobLocation) -> Result<Blobs, StartRefusal> {
    let tls = tls(config.certificates.as_deref())?;
    let http = HttpClient::tcp(Some(tls.http1_only()), EgressPolicy::open());
    Ok(Blobs::open(location.clone(), http, &config.state_dir))
}

pub fn store_settings(config: &Config, clock: Option<Clock>) -> Result<StoreSettings, StartRefusal> {
    Ok(StoreSettings {
        state_dir: config.state_dir.clone(),
        database_url: config.database_url.clone(),
        backups: Arc::new(open_blobs(config, &config.backups)?),
        tls: database_tls(config.certificates.as_deref())?,
        clock,
    })
}

/// What every token of this control plane is for.
pub fn token_host(config: &Config) -> Result<TokenHost, StartRefusal> {
    let url = Url::parse(&config.address).map_err(|_| StartRefusal::other("the address is not a URL"))?;
    let vouched = url.scheme() == "http" || url.host_str().is_some_and(is_publicly_certifiable);
    Ok(TokenHost { address: config.address.clone(), vouched })
}

/// A Studio address nothing serves: one with Studio turned off, or a host of the control plane's own address.
fn refuse_unserved_studio(config: &Config) -> Result<(), StartRefusal> {
    let Some(studio) = config.studio_url.as_deref() else { return Ok(()) };
    if !config.studio_enabled {
        return Err(StartRefusal::new(
            "studio_url_unserved",
            format!(
                "TELO_CONTROL_PLANE_STUDIO_URL names {studio}, and TELO_CONTROL_PLANE_STUDIO_ENABLED is false: unset one of them"
            ),
        ));
    }
    let host_of = |address: &str| Url::parse(address).ok().and_then(|url| url.host_str().map(str::to_ascii_lowercase));
    if host_of(&config.address).is_some_and(|own| host_of(studio).as_deref() == Some(own.as_str())) {
        return Err(StartRefusal::new(
            "studio_url_unserved",
            format!(
                "TELO_CONTROL_PLANE_STUDIO_URL names {studio}, a host of the control plane's own address, where Studio \
                 is served anyway: unset it, or name another host"
            ),
        ));
    }
    Ok(())
}

/// More named origins than a session's front may be sent beside the listed and built-in ones.
fn refuse_too_many_origins(config: &Config) -> Result<(), StartRefusal> {
    match config.allowed_origins.len() > crate::bounds::ALLOWED_ORIGINS {
        true => Err(StartRefusal::other(
            format!("{} origins are allowed by the host, the most there may be is {}", config.allowed_origins.len(), crate::bounds::ALLOWED_ORIGINS),
        )),
        false => Ok(()),
    }
}

/// Opens everything, or refuses to: nothing listens yet.
pub async fn open(config: Config, replaced: Replaced) -> Result<ControlPlane, StartRefusal> {
    refuse_unserved_studio(&config)?;
    refuse_too_many_origins(&config)?;
    let encryption = EncryptionKeySettings {
        state_dir: config.state_dir.clone(),
        key: config.encryption_key.clone(),
        key_file: config.encryption_key_file.clone(),
        postgres: config.database_url.is_some(),
    };
    // Judged before anything is written to PostgreSQL: a store moved there keeps its key.
    let given = given_keys(&encryption)?;
    let settings = store_settings(&config, replaced.clock)?;
    let (store, lock) = open_store(&settings, given.as_ref()).await?.into_parts();
    let encryption = match given {
        Some(keys) => keys,
        None => generated_keys(&config.state_dir, is_sealed(&store).await?)?,
    };
    let encryption_key = encryption.first().id.clone();
    let keys = DataKeys::new(encryption);
    let rewrapped = keys.prepare(&store).await?;
    if rewrapped > 0 {
        tracing::info!(rewrapped, encryption_key, "data keys were rewrapped with the newest encryption key");
    }
    ensure_installation_authority(&store, &keys).await?;
    ensure_sealing_key(&store, &keys).await?;
    copy_installation_authority(&store, &keys, &config.state_dir.join("ca")).await?;
    let tokens = token_host(&config)?;
    let reserved = crate::edge_intermediates::reserve_control_plane_label(&store, &tokens).await?;
    let studio_reserved = match config.studio_url.as_deref() {
        Some(studio) => crate::edge_intermediates::reserve_first_label(&store, studio).await?,
        None => None,
    };
    if let Some((label, holder)) = reserved.or(studio_reserved) {
        return Err(StartRefusal::other(format!(
            "the first label of a host of the control plane's own ({label}) is held by {holder}: name another address or \
             Studio URL, or remove what holds it"
        )));
    }
    let held = crate::edge_intermediates::held_while_signing(&store, &tokens, config.studio_url.as_deref()).await?;
    if let Some(host) = held {
        return Err(StartRefusal::other(crate::edge_intermediates::host_held_message(&host)));
    }
    crate::model::edge_hosts::ensure_every(&store).await?;
    if let Some(local) = &config.local_target {
        match create_local(&store, &local.name, local.base_domain.as_deref()).await? {
            CreatedLocal::Created { id } => tracing::info!(target = %id, name = %local.name, "the local target was made"),
            CreatedLocal::There { .. } => {}
        }
    }
    let nonces = ensure_nonces(&store).await?;
    // The key access tokens are signed by is published before the first is issued.
    in_write!(&store, tx => signing_key(&tx, &keys).await.map(drop))?;
    let tls = tls(config.certificates.as_deref())?;
    let egress = replaced.issuer_egress.unwrap_or_else(network_egress);
    let plain_sources = replaced.mirror_egress.is_some();
    let (registries, sources) = match replaced.mirror_egress {
        Some(egress) => (egress.clone(), egress),
        None => (network_egress(), EgressPolicy::admitting(|address| !is_private_address(address))),
    };
    let registries = HttpClient::tcp(Some(tls.clone()), registries);
    let sources = HttpClient::tcp(Some(tls.clone()), sources);
    let name = config.display_name();
    let host = Host {
        tokens: token_host(&config)?,
        root: config.root().to_owned(),
        blobs: open_blobs(&config, &config.blobs)?,
        backups: open_blobs(&config, &config.backups)?,
        identity_http: HttpClient::tcp(Some(tls.clone()), egress.clone()),
        issuers: IssuerKeys::new(tls, egress),
        nonces,
        origins: FixedOrigins::new(&config.address, config.studio_url.clone(), config.allowed_origins.clone()),
        mirror: Mirror::new(
            registries.clone(),
            sources,
            plain_sources,
            replaced.registry_stand_ins,
            config.package_upstream.clone(),
        ),
        cache_max_bytes: config.cache_max_bytes,
        unreleased_images: config.unreleased_images,
        resolver: replaced.resolver.unwrap_or_else(Resolver::system),
        trusted_proxies: config.trusted_proxies,
        limits: Limits::default(),
        polls: Polls::default(),
        faults: replaced.faults,
        sessions: crate::host::SessionSettings {
            agent: config.session_agent,
            max_per_owner: config.max_sessions_per_owner,
        },
        shares: crate::host::ShareSettings {
            max_connected_per_owner: config.max_connected_shares_per_owner,
            max_bytes_per_second: config.max_share_bytes_per_second,
        },
        studio: StudioSettings { enabled: config.studio_enabled, url: config.studio_url },
        stopping: watch::channel(false).0,
        state_dir: config.state_dir,
        name,
        address: config.address,
        started_at: store.now(),
        store,
        keys,
    };
    let releases = replaced.releases.unwrap_or_else(|| Arc::new(RegistryReleases::new(registries)));
    Ok(ControlPlane { host: Arc::new(host), releases, lock })
}

impl ControlPlane {
    /// Serves until `stop` resolves, and lets what is in flight end.
    pub async fn serve(self, listeners: Vec<Listener>, stop: impl Future<Output = ()>) -> Result<(), StartRefusal> {
        self.serve_by(listeners, async move {
            stop.await;
            Instant::now() + STOP_GRACE
        })
        .await
    }

    /// As [`Open::serve`], where whoever asks to stop also names the instant the stop is over by: requests in
    /// flight are given until then, and what is left is cut off.
    pub async fn serve_by(self, listeners: Vec<Listener>, stop: impl Future<Output = Instant>) -> Result<(), StartRefusal> {
        let maintenance = Maintenance::new(Arc::clone(&self.host), Arc::clone(&self.releases))?;
        let engine = Engine::new(Arc::clone(&self.host))?;
        // Dropped with this, they stop where they are.
        let mut working = tokio::task::JoinSet::new();
        working.spawn(async move { maintenance.run().await });
        working.spawn(async move { engine.run().await });
        working.spawn(keep_enrollment(Arc::clone(&self.host)));
        working.spawn(keep_own_release(Arc::clone(&self.host)));
        let (stopping, stopped) = watch::channel(false);
        let mut serving = tokio::task::JoinSet::new();
        for listener in listeners {
            let (host, mut stopped) = (Arc::clone(&self.host), stopped.clone());
            let handler = move |request, peer| answer(Arc::clone(&host), request, peer);
            serving.spawn(serve(listener, options(), handler, async move {
                // The sender outlives every listener; gone, it is stopped too.
                let _ = stopped.wait_for(|stopped| *stopped).await;
            }));
        }
        let mut deadline = None;
        let ended = tokio::select! {
            by = stop => {
                deadline = Some(by);
                Ok(())
            }
            // None ends by itself, so one that does has panicked.
            _ = working.join_next() => Err(StartRefusal::other("maintenance, working on deployments, keeping the local enrollment or the own release, ended")),
            _ = serving.join_next() => Err(StartRefusal::other("a listener ended")),
        };
        stopping.send_replace(true);
        self.host.stopping.send_replace(true);
        working.shutdown().await;
        let stopped = async {
            while let Some(shutdown) = serving.join_next().await {
                if let Ok(shutdown) = shutdown {
                    tracing::info!(cut_off = shutdown.cut_off, "a listener stopped");
                }
            }
        };
        match deadline {
            Some(by) => {
                if tokio::time::timeout_at(tokio::time::Instant::from_std(by), stopped).await.is_err() {
                    tracing::warn!("the stop's deadline came: what is still served is cut off");
                    serving.abort_all();
                }
            }
            None => stopped.await,
        }
        if let Ok(host) = Arc::try_unwrap(self.host) {
            host.store.close().await;
        }
        drop(self.lock);
        ended
    }
}

/// Every interface, at a port: whoever may connect is the network's to say.
pub async fn tcp_listener(port: u16) -> Result<Listener, StartRefusal> {
    let dual = SocketAddr::from((Ipv6Addr::UNSPECIFIED, port));
    let listener = match TcpListener::bind(dual).await {
        Ok(listener) => listener,
        // A machine without IPv6.
        Err(_) => TcpListener::bind(SocketAddr::from((Ipv4Addr::UNSPECIFIED, port)))
            .await
            .map_err(|error| StartRefusal::other(format!("port {port} cannot be listened on: {error}")))?,
    };
    Ok(Listener::Tcp(listener))
}

/// The socket the machine's proxy and its agent dial: `0660`, in place at once, whatever was there before.
/// `None` where another control plane answers on it, as a replica on a shared directory. Unix only: a
/// platform without Unix sockets listens on TCP alone.
#[cfg(unix)]
pub async fn unix_listener(socket: &Path) -> Result<Option<Listener>, StartRefusal> {
    let failed =
        |error: std::io::Error| StartRefusal::other(format!("{} cannot be listened on: {error}", socket.display()));
    let directory = socket.parent().unwrap_or(Path::new("/"));
    if !directory.exists() {
        private_directory(directory).map_err(failed)?;
        // Those of the socket's group reach it.
        platform::set_mode(directory, 0o750).map_err(failed)?;
    }
    if UnixStream::connect(socket).await.is_ok() {
        tracing::info!(socket = %socket.display(), "another control plane listens on the socket");
        return Ok(None);
    }
    let temporary = socket.with_extension(random_hex()?);
    let listener = UnixListener::bind(&temporary).map_err(failed)?;
    platform::set_mode(&temporary, 0o660).map_err(failed)?;
    std::fs::rename(&temporary, socket).map_err(failed)?;
    Ok(Some(Listener::Unix(listener)))
}
