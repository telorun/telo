//! The agent: it reads what is wanted, hands it to the driver, and says what is. Everything it does it goes
//! on doing with the control plane away. No Node twin.

use std::cell::RefCell;
use std::future::Future;
use std::path::PathBuf;
use std::rc::Rc;

use std::collections::BTreeSet;

use telo_agent_protocol::{
    AgentRelease, Desired, DesiredKind, LogTail, Observed, Successor, TargetSettings, UpdatePolicy,
    EDGE_INTERMEDIATE_FEATURE,
};
use tokio::sync::Notify;
use tokio::task::JoinSet;
use tokio::time::{interval, sleep, MissedTickBehavior};

use crate::agent_state::{AgentState, SETTINGS};
use crate::bounds::RECONCILE;
use crate::config::{Config, Update};
use crate::control_plane::{connector, Backoff, CallError, ControlPlane};
use crate::driver::{Context, Driver, Opened, Replaced, Session, Surroundings};
use crate::drivers;
use crate::enrollment::{enrolled, TokenSource};
use crate::files::blocking;
use crate::machine::caddy::authority::{keep_chained, Chained};
use crate::error::Refusal;
use crate::holdings::Holdings;
use crate::identity::Identity;
use crate::ledger::LedgerError;
use crate::log_tails::Tails;
use crate::outbound::Trust;
use crate::preparations::Preparations;
use crate::random::random_hex;
use crate::reporting::Reporting;
use crate::state_lock::StateLock;
use crate::teardown::{self, Begun};
use crate::update::Updates;

pub const STATE: &str = "/var/lib/telo-agent";
const SETTINGS_BYTES: u64 = 256 * 1024;

#[derive(Clone)]
pub struct Options {
    pub state: PathBuf,
    pub tokens: TokenSource,
    /// `TELO_AGENT_DRIVER`.
    pub driver: Option<String>,
    pub config: Rc<Config>,
    /// `SSL_CERT_FILE`.
    pub certificates: Option<PathBuf>,
    pub replaced: Replaced,
    /// What `telo-studio-server` bundles, with which alone the host driver opens (`drivers::HOST`).
    pub host: Option<drivers::HostSeams>,
}

/// What opening finds: an agent to run, or a teardown begun before that is to be finished first.
pub enum Opening {
    Agent(Agent),
    /// The ledger holds a teardown begun: nothing else of the agent starts.
    TearingDown(StateLock),
    /// This release was run as the service of the one before and ended, whose service runs it now.
    HandedOver,
}

/// How a run of the agent ended.
pub enum Ran {
    /// What runs goes on running.
    Stopped,
    /// A teardown is in the ledger, to be done with nothing else of the agent running: the lock, where it is still
    /// held, and the command that handed it over.
    TearingDown { lock: Option<StateLock>, client: Option<crate::platform::local::Detached> },
}

pub struct Agent {
    /// What the next poll asks after: none at a start, which lists everything from the start.
    cursor: RefCell<Option<String>>,
    /// The tails a listing under way named.
    named_tails: RefCell<Option<BTreeSet<String>>>,
    driver: Rc<dyn Driver>,
    context: Context,
    identity: RefCell<Identity>,
    reporting: Rc<Reporting>,
    preparations: Rc<Preparations>,
    updates: Rc<Updates>,
    tails: Tails,
    options: Options,
    state: AgentState,
    /// A teardown is in the ledger.
    torn: Notify,
    /// The command that handed a teardown over, to be answered once it is done.
    handed_over: RefCell<Option<crate::platform::local::Detached>>,
    /// Kept for as long as the ledger is.
    lock: StateLock,
}

fn ledger(error: LedgerError) -> Refusal {
    Refusal::other(error.to_string())
}

impl Agent {
    /// Opens the machine's driver and ledger, and enrolls where this machine is nobody's yet. It is done on a
    /// `LocalSet`, as everything after it.
    /// `lock` is the ledger's, where whoever opens it has it already.
    pub async fn open(options: Options, lock: Option<StateLock>) -> Result<Opening, Refusal> {
        let state = AgentState::open(&options.state, &options.config, &options.replaced).await?;
        let lock = match lock {
            Some(lock) => lock,
            None => state.lock().await?,
        };
        let mut identity = Identity::load_or_create(&state).await?;
        let place = options.replaced.place.unwrap_or_else(drivers::Place::detect);
        let held = identity.enrolled.as_ref().map(|enrolled| (enrolled.target_name.as_str(), enrolled.driver.as_deref()));
        let named = drivers::chosen(options.driver.as_deref(), held, place)?;
        let surroundings = Surroundings {
            state: options.state.clone(),
            machine: identity.machine.clone(),
            config: Rc::clone(&options.config),
            replaced: options.replaced.clone(),
        };
        let Opened { driver, ledger: kept, replacement } = open_driver(&named, surroundings, options.host.as_ref()).await?;
        // A teardown begun before is finished before anything else, enrolling included.
        if teardown::begun(&*kept).await.map_err(ledger)?.is_some() {
            return Ok(Opening::TearingDown(lock));
        }
        let certificates = options.certificates.as_deref();
        let enrolled =
            enrolled(&state, &mut identity, &options.tokens, &options.config, certificates, driver.facts(), &named).await?;
        let trust = match &enrolled.certificates {
            Some(pem) => Trust::Pinned(pem.clone()),
            None => Trust::Public(options.certificates.clone()),
        };
        let http = connector(options.config.control_plane.as_ref(), &trust);
        let http = http.map_err(|error| Refusal::other(error.to_string()))?;
        let session = Rc::new(Session {
            control_plane: ControlPlane::new(&enrolled.control_plane, &enrolled.agent_id, &enrolled.secret, http),
            keys: enrolled.keys()?,
            target_id: enrolled.target_id.clone(),
        });
        let context = Context {
            holdings: Rc::new(Holdings::load(kept).await.map_err(ledger)?),
            session: Rc::clone(&session),
            changed: Rc::new(Notify::new()),
            settings: Rc::new(RefCell::new(read_settings(&state).await?)),
            session_base_domain: Rc::default(),
            edge_host: Rc::default(),
            control_plane_hosts: Rc::default(),
        };
        driver.start(context.clone()).await?;
        let preparations =
            Rc::new(Preparations::load(Rc::clone(&driver), context.clone(), Rc::clone(&options.config)).await);
        preparations.take().await;
        let run = random_hex::<16>()?;
        let updates = Rc::new(Updates::load(&state, options.config.update, replacement, context.clone()).await?);
        let reporting =
            Reporting::new(Rc::clone(&driver), context.clone(), Rc::clone(&preparations), Rc::clone(&updates), &state, run)
                .await;
        let reporting = Rc::new(reporting);
        tracing::info!(target = enrolled.target_name, control_plane = enrolled.control_plane, "running");
        Ok(Opening::Agent(Self {
            cursor: RefCell::default(),
            named_tails: RefCell::default(),
            tails: Tails::new(Rc::clone(&driver), session),
            driver,
            context,
            identity: RefCell::new(identity),
            reporting,
            preparations,
            updates,
            options,
            state,
            torn: Notify::new(),
            handed_over: RefCell::default(),
            lock,
        }))
    }

    /// Runs until `stopped`, or until a teardown is in the ledger. What it runs goes on running, but on the host
    /// driver, whose workloads end with the program: once `stopped`, its instances are stopped within their grace
    /// and its sessions' fronts with their storage kept (`Driver::quit`), and the next start makes them again.
    pub async fn run(self, stopped: impl Future<Output = ()>) -> Result<Ran, Refusal> {
        self.run_by(async move {
            stopped.await;
            None
        })
        .await
    }

    /// As [`Agent::run`], where the owner that asks to stop also names the instant the whole quit is over by:
    /// each instance and front is stopped within the smaller of its grace and the time left, and what still
    /// lives then is ended.
    pub async fn run_by(self, stopped: impl Future<Output = Option<std::time::Instant>>) -> Result<Ran, Refusal> {
        let handovers = teardown::listen(self.state.path())?;
        let agent = Rc::new(self);
        let mut tasks = JoinSet::new();
        tasks.spawn_local({
            let agent = Rc::clone(&agent);
            async move { agent.take_handovers(handovers).await }
        });
        tasks.spawn_local({
            let agent = Rc::clone(&agent);
            async move { agent.poll().await }
        });
        tasks.spawn_local({
            let agent = Rc::clone(&agent);
            async move { agent.report().await }
        });
        tasks.spawn_local({
            let agent = Rc::clone(&agent);
            async move { agent.reconcile().await }
        });
        tasks.spawn_local({
            let preparations = Rc::clone(&agent.preparations);
            async move {
                preparations.run().await;
                Ok(())
            }
        });
        tasks.spawn_local({
            let updates = Rc::clone(&agent.updates);
            async move {
                updates.run().await;
                Ok(())
            }
        });
        tokio::select! {
            deadline = stopped => {
                // Nothing of the agent's work goes on beside the quit.
                drop(tasks);
                agent.driver.quit(deadline).await;
                Ok(Ran::Stopped)
            }
            () = agent.torn.notified() => {
                // Nothing of what ran goes on beside the teardown, which opens the driver anew: what this one runs
                // itself (This computer's children) ends now.
                drop(tasks);
                agent.driver.quit(Some(std::time::Instant::now())).await;
                tokio::task::yield_now().await;
                let client = agent.handed_over.borrow_mut().take();
                let lock = Rc::try_unwrap(agent).ok().map(|agent| agent.lock);
                Ok(Ran::TearingDown { lock, client })
            }
            // A loop that supervises never ends by itself: it panicked, or met what it cannot go on with.
            ended = tasks.join_next() => match ended {
                Some(Ok(Err(refusal))) => Err(refusal),
                _ => Err(Refusal::other("a part of the agent ended, and the agent with it")),
            },
        }
    }

    /// Takes a teardown the command hands over: it is in the ledger before the command is answered anything.
    async fn take_handovers(&self, listener: crate::platform::local::Listener) -> Result<(), Refusal> {
        let (purge, client) = teardown::handed_over(&listener).await;
        let ends_agent = Begun { purge, tell: false, ends_agent: true };
        teardown::begin(self.context.holdings.ledger(), ends_agent).await.map_err(ledger)?;
        *self.handed_over.borrow_mut() = Some(client);
        self.torn.notify_one();
        std::future::pending().await
    }

    async fn reconcile(&self) -> Result<(), Refusal> {
        let mut ticks = interval(RECONCILE);
        ticks.set_missed_tick_behavior(MissedTickBehavior::Delay);
        loop {
            ticks.tick().await;
            self.driver.reconcile();
        }
    }

    async fn poll(&self) -> Result<(), Refusal> {
        let mut backoff = Backoff::default();
        loop {
            let after = self.cursor.borrow().clone();
            match self.context.session.control_plane.desired(after.as_deref()).await {
                Ok(None) => backoff.reset(),
                // Each answer is applied as it arrives; one with `more` is followed by the next at once.
                Ok(Some(desired)) => {
                    backoff.reset();
                    let cursor = desired.cursor.clone();
                    self.take(desired).await?;
                    *self.cursor.borrow_mut() = Some(cursor);
                }
                Err(CallError::Superseded(successor)) => self.superseded(successor, &mut backoff).await,
                Err(error) => self.paused(&error, &mut backoff, "what is wanted cannot be read").await,
            }
        }
    }

    /// The control plane serves a generation this agent does not speak: it moves to the release that does, from
    /// the download route that no generation changes, or says that it waits for its operator.
    async fn superseded(&self, successor: Successor, backoff: &mut Backoff) {
        if self.options.config.update == Update::Manual {
            tracing::error!(
                version = successor.version,
                "the control plane serves a generation of the agent protocol this agent does not speak, and the \
                 agent is set to update by hand: run the install line of this machine again to move it to release {}",
                successor.version
            );
        } else {
            tracing::warn!(version = successor.version, "the control plane serves another generation: moving to its release");
            let update = UpdatePolicy::Automatic;
            self.updates.take(Some(&AgentRelease { version: successor.version, reference: successor.reference, update }));
        }
        sleep(backoff.next(None)).await;
    }

    /// Waits before something is asked again; for good, where it is not to be asked.
    async fn paused(&self, error: &CallError, backoff: &mut Backoff, what: &'static str) {
        match error.again() {
            Some(pause) => {
                tracing::warn!(why = %error, "{what}");
                sleep(backoff.next(pause)).await;
            }
            None if matches!(error, CallError::Unauthorized) => {
                tracing::error!(
                    "the control plane knows this agent no more: what runs goes on running, and nothing further is \
                     asked. A new enrollment token makes this machine an agent again."
                );
                std::future::pending::<()>().await;
            }
            None => {
                tracing::error!(why = %error, "{what}");
                sleep(backoff.next(None)).await;
            }
        }
    }

    async fn take(&self, desired: Desired) -> Result<(), Refusal> {
        if let Some(asked) = &desired.teardown {
            // Nothing else of the answer is applied, now or after a start.
            let asked = Begun { purge: asked.purge, tell: true, ends_agent: true };
            teardown::begin(self.context.holdings.ledger(), asked).await.map_err(ledger)?;
            tracing::info!(purge = asked.purge, "the control plane asks this machine to remove everything it put here");
            self.torn.notify_one();
            return std::future::pending().await;
        }
        let changed = self.context.holdings.take(&desired).await.map_err(ledger)?;
        if self.context.settings.borrow().as_ref() != Some(&desired.settings) {
            keep_settings(&self.state, &desired.settings).await?;
            *self.context.settings.borrow_mut() = Some(desired.settings.clone());
        }
        // Every answer to an agent with the feature `sessions` names it, where the target has one.
        let base_domain_changed = *self.context.session_base_domain.borrow() != desired.session_base_domain;
        if base_domain_changed {
            *self.context.session_base_domain.borrow_mut() = desired.session_base_domain.clone();
        }
        let edge_host_changed = *self.context.edge_host.borrow() != desired.edge_host;
        if edge_host_changed {
            *self.context.edge_host.borrow_mut() = desired.edge_host.clone();
        }
        // Every answer to the agent of the control plane's own target names them; another's, none.
        let hosts = Some(desired.control_plane_hosts.clone().unwrap_or_default());
        let control_plane_hosts_changed = *self.context.control_plane_hosts.borrow() != hosts;
        if control_plane_hosts_changed {
            *self.context.control_plane_hosts.borrow_mut() = hosts;
        }
        self.trust(desired.control_plane_ca.as_deref()).await?;
        self.keep_chained(&desired).await;
        // Read, and kept, before it is said to have been.
        self.reporting.take(&desired).await;
        self.driver.features(&desired.features);
        self.driver.apply(&changed);
        // What is routed for each (the session hosts' route, the edge's own, the control plane's) follows it now,
        // not at the next tick.
        if edge_host_changed || base_domain_changed || control_plane_hosts_changed {
            self.driver.reconcile();
        }
        self.preparations.take().await;
        self.updates.take(desired.release.as_ref());
        self.take_tails(&desired);
        self.context.changed.notify_one();
        Ok(())
    }

    /// Opens the tails an answer names, ends those it removes, and once a listing is complete, those it did not
    /// name.
    fn take_tails(&self, desired: &Desired) {
        let mut named = self.named_tails.borrow_mut();
        if desired.listing.is_some() && named.is_none() {
            *named = Some(BTreeSet::new());
        }
        if let Some(named) = named.as_mut() {
            named.extend(desired.log_tails.iter().map(|tail| tail_id(tail).to_owned()));
        }
        let mut ended: BTreeSet<String> = desired
            .removed
            .iter()
            .filter(|removed| removed.kind == DesiredKind::LogTail)
            .map(|removed| removed.id.clone())
            .collect();
        if desired.listing.as_ref().is_some_and(|listing| listing.complete) {
            let named = named.take().unwrap_or_default();
            ended.extend(self.tails.open().into_iter().filter(|id| !named.contains(id)));
        }
        self.tails.take(&desired.log_tails, &ended);
    }

    /// Verifies the control plane by what it named itself over a connection that was verified.
    async fn trust(&self, certificates: Option<&str>) -> Result<(), Refusal> {
        let mut identity = self.identity.borrow().clone();
        let Some(enrolled) = identity.enrolled.as_mut() else { return Ok(()) };
        if enrolled.certificates.as_deref() == certificates {
            return Ok(());
        }
        let trust = match certificates {
            Some(pem) => Trust::Pinned(pem.to_owned()),
            None => Trust::Public(self.options.certificates.clone()),
        };
        let local = self.options.config.control_plane.as_ref();
        match connector(local, &trust) {
            Ok(http) => {
                enrolled.certificates = certificates.map(str::to_owned);
                identity.store(&self.state).await?;
                *self.identity.borrow_mut() = identity;
                self.context.session.control_plane.replace(http);
                tracing::info!("the control plane is verified by other certificates from now on");
            }
            Err(error) => tracing::error!(why = %error, "the certificates the control plane names cannot be used"),
        }
        Ok(())
    }

    /// Keeps what the control plane says of the authority its tokens pin where the machine's edge reads it, and has
    /// a change put in force at once. Its own machine's edge signs by the control plane's authority itself.
    async fn keep_chained(&self, desired: &Desired) {
        if self.options.config.control_plane.is_some() {
            return;
        }
        let pins = desired.control_plane_ca.is_some()
            && desired.features.iter().any(|feature| feature == EDGE_INTERMEDIATE_FEATURE);
        let said = pins.then(|| Chained { intermediate: desired.edge_intermediate.clone() });
        let state = self.options.state.clone();
        match blocking(move || keep_chained(&state, said.as_ref())).await {
            Ok(true) => self.driver.reconcile(),
            Ok(false) => {}
            Err(error) => tracing::error!(why = %error, "what the control plane says of its authority cannot be kept"),
        }
    }

    async fn report(&self) -> Result<(), Refusal> {
        let mut backoff = Backoff::default();
        let send = async |observed: &Observed| match self.context.session.control_plane.observed(observed).await {
            Ok(answer) => {
                backoff.reset();
                Some(answer)
            }
            Err(error) => {
                self.paused(&error, &mut backoff, "what runs cannot be reported").await;
                None
            }
        };
        self.reporting.run(send).await.map_err(ledger)
    }
}

/// The driver `named`: the host driver only with what `telo-studio-server` bundles (`Options.host`), any other by
/// its registration.
pub(crate) async fn open_driver(
    named: &str,
    surroundings: Surroundings,
    host: Option<&drivers::HostSeams>,
) -> Result<Opened, Refusal> {
    match (host, named) {
        (Some(seams), drivers::HOST) => drivers::open_host(surroundings, seams.clone()).await,
        _ => drivers::open_named(named, surroundings).await,
    }
}

fn tail_id(tail: &LogTail) -> &str {
    match tail {
        LogTail::Present(item) => &item.id,
        LogTail::Absent(item) => &item.id,
    }
}

async fn read_settings(state: &AgentState) -> Result<Option<TargetSettings>, Refusal> {
    let Some(bytes) = state.read(SETTINGS, SETTINGS_BYTES).await? else { return Ok(None) };
    let failed = || Refusal::other(format!("{SETTINGS} of {} does not read", state.place()));
    serde_json::from_slice(&bytes).map(Some).map_err(|_| failed())
}

async fn keep_settings(state: &AgentState, settings: &TargetSettings) -> Result<(), Refusal> {
    let bytes = serde_json::to_vec(settings).map_err(|error| Refusal::other(error.to_string()))?;
    state.write(SETTINGS, &bytes).await
}
