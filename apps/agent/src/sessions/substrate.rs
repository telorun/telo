//! One task per session, level-triggered: each step decides from the ledger (the item, and the record of what was
//! made and asked) and from what the workload shows, does it, and keeps what it did before anything depends on it,
//! so a restarted agent adopts what runs — it connects to the running front again and attaches from the last event
//! a report carrying it was answered — and no restart touches a run. No Node twin.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::net::SocketAddr;
use std::rc::{Rc, Weak};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use telo_agent_protocol::bounds::FRONT_EVENT_BYTES;
use telo_agent_protocol::{
    DesiredSession, FrontEvent, IoMode, ObservedFront, ObservedSessionAgent, ObservedSessionRoute, PresentSession,
    RunState, SessionAgent, SessionAgentProblem, SessionApp, SessionRun, SessionSealedFor, SessionState,
    FRONT_LIFETIME_SECONDS,
};
use tokio::sync::{Mutex, Notify};
use tokio::task::{spawn_local, JoinHandle};

use super::front::{self, DesiredAgent, DesiredApp, DesiredFront, Events, FromFront, Hello, Orders, GENERATION};
use super::routes::{SessionRoute, SessionRouter};
use super::{
    app_slot, FrontAt, SessionWorkloads, SlotAt, SlotMade, SlotWanted, WorkloadError, WorkloadSeen, WorkloadSpec,
    AGENT_SLOT, LIFETIME_OVER,
};
use crate::bounds::{FRONT_FIRST_PAUSE, FRONT_LONGEST_PAUSE, RECONCILE, SESSION_EVENTS_HELD};
use crate::driver::{Context, SessionView};
use crate::ledger::{read_document, write_document, Kind};
use crate::random::random_hex;

/// What the agent made of a session and asked of its front, kept in the ledger by the session's id.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    /// The workload there is.
    pub(crate) made: Option<Made>,
    /// How the workload of a lifetime ended, which nothing but another lifetime (a resume) or, for a failure, a
    /// higher generation of the item makes anew.
    pub(crate) ended: Option<Ended>,
    /// The front instance attached last, and the last seq of its events a report carrying them was answered.
    instance: Option<String>,
    answered: u64,
    /// What was asked of that instance, by app.
    pub(crate) asked: BTreeMap<String, Asked>,
    /// The port each app's kernel's debug stream is put on, kept for as long as the app is.
    inspect: BTreeMap<String, u16>,
    /// Where sessions share the machine's loopback: the port each of its runs listens on, by name
    /// (`SessionWorkloads::shared_ports`), kept for as long as what it is of.
    #[serde(default)]
    ports: BTreeMap<String, u16>,
}

/// The loopback ports the record of each session names: its front's listeners, then what its runs listen on.
pub async fn recorded_ports(ledger: &dyn crate::ledger::Ledger) -> Result<Vec<(String, Vec<u16>, Vec<u16>)>, String> {
    let mut recorded = Vec::new();
    for id in ledger.ids(Kind::SessionWorkload).await.map_err(ledger_error)? {
        let record: Option<Record> = read_document(ledger, Kind::SessionWorkload, &id).await.map_err(ledger_error)?;
        let Some(record) = record else { continue };
        let front = record.made.iter().flat_map(|made| [made.front.session.port(), made.front.control.port()]).collect();
        recorded.push((id, front, record.ports.values().copied().collect()));
    }
    Ok(recorded)
}

/// A session's record as the ledger holds it, for a look that asks nothing of a front.
pub async fn recorded(ledger: &dyn crate::ledger::Ledger, id: &str) -> Result<Option<Record>, String> {
    read_document(ledger, Kind::SessionWorkload, id).await.map_err(ledger_error)
}

fn ledger_error(error: crate::ledger::LedgerError) -> String {
    error.to_string()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Made {
    /// The lifetime it is of: the item's `createdAt`.
    pub(crate) created_at: String,
    token: String,
    pub(crate) front: FrontAt,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Ended {
    pub(crate) created_at: String,
    /// Of the item it ended under.
    pub(crate) generation: u64,
    pub(crate) why: Why,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Why {
    /// Its front's 6 h are over.
    Lifetime,
    /// Its front speaks a generation this agent does not.
    Generation(u64),
    /// It could not be made, or ended by itself.
    Failed(String),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Asked {
    /// The run asked for last, and whether it was asked to run.
    pub(crate) run: Option<(String, bool)>,
    /// The item's `reloads` a reload was asked for, or that was there when the app came to this front.
    reloads: u64,
}

/// A connection to a front.
struct Link {
    orders: Rc<Mutex<Orders>>,
    reader: JoinHandle<()>,
    /// The desired state sent on it last.
    sent: Option<Value>,
}

struct Tended {
    id: String,
    woken: Notify,
    record: RefCell<Record>,
    /// One write of the record at a time, of what it is when the write begins.
    keeping: Mutex<()>,
    view: RefCell<Option<SessionView>>,
    link: RefCell<Option<Link>>,
    /// The hello of the instance whose events are held, for as long as any is.
    hello: RefCell<Option<Hello>>,
    /// That instance's events no answered report carried yet, and the highest seq held or answered of it.
    events: RefCell<VecDeque<FrontEvent>>,
    last_seq: Cell<u64>,
    /// Room for another event.
    room: Notify,
    /// The apps the attached front said it has: a run is asked of an app only once it is there.
    front_apps: RefCell<BTreeSet<String>>,
    routes: RefCell<Vec<SessionRoute>>,
}

/// The first front generation that drives runs in slots apart from it and runs a session agent.
const SLOTS_GENERATION: u64 = 2;

/// Where a session's runs go, as its workload has them: by slot name, `None` where the front runs them itself.
type Slots = Option<BTreeMap<String, SlotMade>>;

/// The session agent the item names, as this substrate gives it to the front. An optional member: nothing of it
/// holds an app back or moves the session's state.
enum AgentGiven {
    /// Given: its command, its whole environment, and its slot (`None` in the front's own process).
    Run(Vec<String>, Map<String, Value>, Option<SlotAt>),
    /// Not given yet: its slot is being made.
    Pending(String),
    /// Not given, and why: tried again at the next reconcile.
    Problem(AgentProblem),
}

/// Why the agent is not given: `told` is the fixed sentence of its cause, the only part a report carries; `detail`
/// (the driver's or the system's own words) stays in this agent's log.
#[derive(Debug, Clone, PartialEq)]
struct AgentProblem {
    told: ObservedSessionAgent,
    detail: String,
}

fn agent_problem(code: SessionAgentProblem, told: &str, detail: impl Into<String>) -> AgentProblem {
    AgentProblem { told: ObservedSessionAgent { code, reason: told.to_owned() }, detail: detail.into() }
}

/// Where an app's slot is: its own, or the front's process.
fn app_at(slots: &Slots, name: &str) -> Option<SlotAt> {
    match slots.as_ref()?.get(name)? {
        SlotMade::At(at) => Some(at.clone()),
        SlotMade::Pending(_) | SlotMade::Failed(_) => None,
    }
}

/// The sessions of a driver.
pub struct Sessions {
    workloads: Rc<dyn SessionWorkloads>,
    router: Rc<dyn SessionRouter>,
    context: RefCell<Option<Context>>,
    tended: RefCell<BTreeMap<String, Rc<Tended>>>,
    me: Weak<Sessions>,
}

fn failed(error: WorkloadError) -> String {
    error.why().to_owned()
}

fn ledger(error: crate::ledger::LedgerError) -> String {
    error.to_string()
}

/// Whether a front made at `created_at` is past its lifetime now.
fn lifetime_over(created_at: &str) -> bool {
    let format = &time::format_description::well_known::Rfc3339;
    let Ok(created) = time::OffsetDateTime::parse(created_at, format) else { return false };
    let seconds = i64::try_from(FRONT_LIFETIME_SECONDS).unwrap_or(i64::MAX);
    created + time::Duration::seconds(seconds) <= time::OffsetDateTime::now_utc()
}

impl Sessions {
    pub fn new(workloads: Rc<dyn SessionWorkloads>, router: Rc<dyn SessionRouter>) -> Rc<Self> {
        Rc::new_cyclic(|me| Self {
            workloads,
            router,
            context: RefCell::default(),
            tended: RefCell::default(),
            me: Weak::clone(me),
        })
    }

    /// Begins the work: every session the ledger holds is adopted as it stands.
    pub async fn start(&self, context: Context) -> Result<(), String> {
        // What is present, and what is absent with a record left: its removal was not done.
        let recorded = context.holdings.ledger().ids(Kind::SessionWorkload).await.map_err(ledger)?;
        let heads = context.holdings.sessions.all().into_iter();
        let ids: Vec<String> = heads.filter(|(id, head)| head.present || recorded.contains(id)).map(|(id, _)| id).collect();
        *self.context.borrow_mut() = Some(context);
        for id in ids {
            self.tend(&id).await?;
        }
        Ok(())
    }

    /// Sessions whose items changed.
    pub async fn apply(&self, ids: &[String]) -> Result<(), String> {
        for id in ids {
            self.tend(id).await?;
        }
        Ok(())
    }

    pub fn reconcile(&self) {
        for tended in self.tended.borrow().values() {
            tended.woken.notify_one();
        }
    }

    /// Something of a session's workload changed by itself: its task looks at once.
    pub fn wake(&self, id: &str) {
        if let Some(tended) = self.tended.borrow().get(id) {
            tended.woken.notify_one();
        }
    }

    pub fn view(&self, id: &str) -> Option<SessionView> {
        let tended = self.tended.borrow().get(id).cloned()?;
        let mut view = tended.view.borrow().clone()?;
        // How a host stands is the router's to know, and changes without the session.
        let routed = tended.routes.borrow();
        for route in view.routes.iter_mut().filter(|route| routed.iter().any(|of| of.host == route.host)) {
            (route.state, route.reason) = self.router.status(&route.host);
        }
        drop(routed);
        // The events of an instance go with its hello, so the last ones of a front that ended still reach the
        // control plane.
        let events = tended.events.borrow();
        if view.front.is_none() && !events.is_empty() {
            view.front = tended.hello.borrow().as_ref().map(observed_front);
        }
        if view.front.is_some() {
            view.events = events.iter().cloned().collect();
        }
        Some(view)
    }

    /// A report carrying a session's events through `seq` of its front `instance` was answered.
    pub fn answered(&self, id: &str, instance: &str, seq: u64) {
        let Some(tended) = self.tended.borrow().get(id).cloned() else { return };
        if tended.hello.borrow().as_ref().is_none_or(|hello| hello.instance != instance) {
            return;
        }
        tended.events.borrow_mut().retain(|event| event.seq > seq);
        tended.room.notify_one();
        {
            let mut record = tended.record.borrow_mut();
            if record.instance.as_deref() != Some(instance) || record.answered >= seq {
                return;
            }
            record.answered = seq;
        }
        let Some(me) = self.me.upgrade() else { return };
        spawn_local(async move {
            if let Err(why) = me.keep(&tended).await {
                tracing::warn!(session = tended.id, why, "what of a session's events was answered cannot be kept");
            }
        });
    }

    /// Every session host and where it leads, of every session whose front runs.
    pub fn table(&self) -> Vec<SessionRoute> {
        let mut table: Vec<SessionRoute> =
            self.tended.borrow().values().flat_map(|tended| tended.routes.borrow().clone()).collect();
        table.sort();
        table
    }

    fn context(&self) -> Result<Context, String> {
        self.context.borrow().clone().ok_or_else(|| "the agent is nobody's yet".to_owned())
    }

    fn changed(&self) {
        if let Some(context) = self.context.borrow().as_ref() {
            context.changed.notify_one();
        }
    }

    /// Wakes a session's task, begun where there is none, its record read first.
    async fn tend(&self, id: &str) -> Result<(), String> {
        if let Some(tended) = self.tended.borrow().get(id) {
            tended.woken.notify_one();
            return Ok(());
        }
        let context = self.context()?;
        let record: Option<Record> =
            read_document(context.holdings.ledger(), Kind::SessionWorkload, id).await.map_err(ledger)?;
        let record = record.unwrap_or_default();
        let tended = Rc::new(Tended {
            id: id.to_owned(),
            woken: Notify::new(),
            last_seq: Cell::new(record.answered),
            record: RefCell::new(record),
            keeping: Mutex::default(),
            view: RefCell::default(),
            link: RefCell::default(),
            hello: RefCell::default(),
            events: RefCell::default(),
            room: Notify::new(),
            front_apps: RefCell::default(),
            routes: RefCell::default(),
        });
        // Another may have begun while the record was read.
        if self.tended.borrow().contains_key(id) {
            return Ok(());
        }
        self.tended.borrow_mut().insert(id.to_owned(), Rc::clone(&tended));
        let Some(me) = self.me.upgrade() else { return Ok(()) };
        spawn_local(me.run(tended));
        Ok(())
    }

    async fn run(self: Rc<Self>, tended: Rc<Tended>) {
        let mut pause = FRONT_FIRST_PAUSE;
        loop {
            let wait = match self.step(&tended).await {
                Ok(()) => {
                    pause = FRONT_FIRST_PAUSE;
                    RECONCILE
                }
                Err(why) => {
                    tracing::info!(session = tended.id, why, "a session is not as it is wanted yet");
                    let now = pause;
                    pause = (pause * 2).min(FRONT_LONGEST_PAUSE);
                    now
                }
            };
            self.changed();
            tokio::select! {
                () = tended.woken.notified() => {}
                () = tokio::time::sleep(wait) => {}
            }
        }
    }

    async fn keep(&self, tended: &Tended) -> Result<(), String> {
        let turn = tended.keeping.lock().await;
        let record = tended.record.borrow().clone();
        let context = self.context()?;
        let done = write_document(context.holdings.ledger(), Kind::SessionWorkload, &tended.id, &record).await;
        drop(turn);
        done.map_err(ledger)
    }

    fn show(&self, tended: &Tended, generation: u64, state: SessionState, message: Option<String>) {
        let view =
            SessionView { generation, state, message, front: None, events: Vec::new(), routes: Vec::new(), agent: None };
        *tended.view.borrow_mut() = Some(view);
        self.route(tended, Vec::new());
    }

    /// The hosts of a session, in the table handed to the router whole whenever it changes.
    fn route(&self, tended: &Tended, routes: Vec<SessionRoute>) {
        if *tended.routes.borrow() == routes {
            return;
        }
        *tended.routes.borrow_mut() = routes;
        self.router.apply(&self.table());
    }

    /// Ends the connection to a front, which stops nothing.
    fn unlink(&self, tended: &Tended) {
        let Some(link) = tended.link.borrow_mut().take() else { return };
        link.reader.abort();
        spawn_local(async move { link.orders.lock().await.close().await });
    }

    /// Ends a workload of the record, keeping how it ended.
    async fn end(&self, tended: &Tended, ended: Option<Ended>) -> Result<(), String> {
        self.unlink(tended);
        if tended.record.borrow().made.is_some() {
            self.workloads.stop(&tended.id).await.map_err(failed)?;
        }
        {
            let mut record = tended.record.borrow_mut();
            record.made = None;
            if ended.is_some() {
                record.ended = ended;
            }
        }
        self.keep(tended).await
    }

    async fn step(&self, tended: &Rc<Tended>) -> Result<(), String> {
        let context = self.context()?;
        let id = tended.id.as_str();
        let Some(item) = context.holdings.session(id).await.map_err(ledger)? else { return Ok(()) };
        let generation = item.generation();
        let present = match item {
            DesiredSession::Absent(_) => {
                if let Some(view) = tended.view.borrow_mut().as_mut().filter(|view| view.state == SessionState::Absent) {
                    view.generation = generation;
                    return Ok(());
                }
                self.unlink(tended);
                self.workloads.stop(id).await.map_err(failed)?;
                self.workloads.remove(id).await.map_err(failed)?;
                context.holdings.ledger().remove(Kind::SessionWorkload, id).await.map_err(ledger)?;
                *tended.record.borrow_mut() = Record::default();
                tended.events.borrow_mut().clear();
                *tended.hello.borrow_mut() = None;
                self.show(tended, generation, SessionState::Absent, None);
                return Ok(());
            }
            DesiredSession::Present(present) => present,
        };
        if present.suspended {
            self.end(tended, None).await?;
            self.show(tended, generation, SessionState::Suspended, None);
            return Ok(());
        }
        let ended = tended.record.borrow().ended.clone().filter(|ended| {
            ended.created_at == present.created_at && (!matches!(ended.why, Why::Failed(_)) || ended.generation >= generation)
        });
        if let Some(ended) = ended {
            self.end(tended, None).await?;
            match ended.why {
                Why::Failed(message) => self.show(tended, generation, SessionState::Failed, Some(message)),
                Why::Lifetime | Why::Generation(_) => self.show(tended, generation, SessionState::Suspended, None),
            }
            return Ok(());
        }
        // What each app runs on, had before its workload is made; one this target cannot run fails the session.
        let mut commands = BTreeMap::new();
        let apps = present.apps.iter().map(|app| (app_slot(&app.name), format!("Its app {}", app.name), &app.runtime));
        for (slot, what, runtime) in apps {
            match self.workloads.app_command(&context.session, runtime).await {
                Ok(command) => drop(commands.insert(slot, command)),
                Err(WorkloadError::Refused(why)) => {
                    let message = format!("{what} cannot run on this target: {why}");
                    let why = Why::Failed(message.clone());
                    self.end(tended, Some(Ended { created_at: present.created_at.clone(), generation, why })).await?;
                    self.show(tended, generation, SessionState::Failed, Some(message));
                    return Ok(());
                }
                Err(error) => return Err(failed(error)),
            }
        }
        // The agent's is had apart: what keeps it from running is its own state, and the apps run on.
        let mut agent_command = None;
        if let Some(agent) = &present.agent {
            let had = self.workloads.app_command(&context.session, &agent.runtime).await;
            agent_command = Some(had.map_err(|error| {
                let told = match error {
                    WorkloadError::Unavailable(_) => "Its telo cannot be had on this target now.",
                    WorkloadError::Refused(_) => "Its telo cannot be used on this target.",
                };
                agent_problem(SessionAgentProblem::AgentRuntimeUnavailable, told, error.why())
            }));
        }
        let made_for = tended.record.borrow().made.as_ref().map(|made| made.created_at.clone());
        if made_for.as_ref().is_some_and(|created_at| *created_at != present.created_at) {
            // A workload of an earlier lifetime goes; its storage stays.
            self.end(tended, None).await?;
            let inspect = std::mem::take(&mut tended.record.borrow_mut().inspect);
            *tended.record.borrow_mut() = Record { inspect, ..Record::default() };
            self.keep(tended).await?;
        }
        if tended.record.borrow().made.is_none() {
            if lifetime_over(&present.created_at) {
                let ended = Ended { created_at: present.created_at.clone(), generation, why: Why::Lifetime };
                self.end(tended, Some(ended)).await?;
                self.show(tended, generation, SessionState::Suspended, None);
                return Ok(());
            }
            self.show(tended, generation, SessionState::Starting, None);
            let token = random_hex::<16>().map_err(|refusal| refusal.message)?;
            let spec = WorkloadSpec { session_id: id, created_at: &present.created_at, token: &token };
            let front = match self.workloads.start(&spec).await {
                Ok(front) => front,
                Err(WorkloadError::Refused(why)) => {
                    let why = Why::Failed(format!("Its workload cannot be made: {why}"));
                    let ended = Ended { created_at: present.created_at.clone(), generation, why: why.clone() };
                    self.end(tended, Some(ended)).await?;
                    let Why::Failed(message) = why else { return Ok(()) };
                    self.show(tended, generation, SessionState::Failed, Some(message));
                    return Ok(());
                }
                Err(error) => return Err(failed(error)),
            };
            {
                let mut record = tended.record.borrow_mut();
                let made = Made { created_at: present.created_at.clone(), token, front };
                (record.made, record.instance, record.answered) = (Some(made), None, 0);
                record.asked.clear();
            }
            self.keep(tended).await?;
        }
        match self.workloads.seen(id).await.map_err(failed)? {
            WorkloadSeen::Running => {}
            WorkloadSeen::Ended(code) => {
                let why = match code {
                    Some(LIFETIME_OVER) => Why::Lifetime,
                    Some(code) => Why::Failed(format!("Its front ended by itself, with status {code}.")),
                    None => Why::Failed("Its front ended by itself.".to_owned()),
                };
                let ended = Ended { created_at: present.created_at.clone(), generation, why };
                self.end(tended, Some(ended)).await?;
                // Told on the next step, from what was kept.
                tended.woken.notify_one();
                return Ok(());
            }
            WorkloadSeen::Missing => {
                self.unlink(tended);
                tended.record.borrow_mut().made = None;
                self.keep(tended).await?;
                return Err("its workload is not there, and is made again".to_owned());
            }
        }
        if tended.link.borrow().is_none() {
            if let Some(ended) = self.link(tended, &context, generation, &present).await? {
                self.end(tended, Some(ended)).await?;
                self.show(tended, generation, SessionState::Suspended, None);
                return Ok(());
            }
        }
        let created_at = &present.created_at;
        let refused = |why: String| async move {
            let message = format!("Its workload cannot be made: {why}");
            let why = Why::Failed(message.clone());
            self.end(tended, Some(Ended { created_at: created_at.clone(), generation, why })).await?;
            self.show(tended, generation, SessionState::Failed, Some(message));
            Ok::<(), String>(())
        };
        if let Err(error) = self.share_ports(tended, &present).await {
            return match error {
                WorkloadError::Refused(why) => refused(why).await,
                error => Err(failed(error)),
            };
        }
        let spoken = tended.hello.borrow().as_ref().map_or(GENERATION, |hello| hello.generation);
        // What keeps the agent from its front, by the layer that knows: a front that runs none, a runtime not had,
        // secrets that do not open. Its slot is made only where nothing above keeps it.
        let agent = present.agent.as_ref().map(|agent| {
            if spoken < SLOTS_GENERATION {
                let detail = format!("its session's front speaks generation {spoken}");
                return Err(agent_problem(SessionAgentProblem::AgentStartFailed, "Its session's front cannot run an agent.", detail));
            }
            let command = agent_command.clone().unwrap_or_else(|| {
                Err(agent_problem(SessionAgentProblem::AgentRuntimeUnavailable, "Its telo was not asked for.", "its runtime was not asked for"))
            })?;
            let env = self.agent_env(tended, &context, &present, agent);
            Ok((command, env.map_err(|why| agent_problem(SessionAgentProblem::AgentStartFailed, "Its secrets could not be opened.", why))?))
        });
        let with_agent = matches!(agent, Some(Ok(_)));
        let slots = match self.slots(tended, &context, &present, with_agent).await {
            Ok(slots) => slots,
            Err(WorkloadError::Refused(why)) => return refused(why).await,
            Err(error) => return Err(failed(error)),
        };
        if let Some(made) = &slots {
            for app in &present.apps {
                match made.get(&app_slot(&app.name)) {
                    Some(SlotMade::At(_)) => {}
                    Some(SlotMade::Failed(WorkloadError::Refused(why))) => return refused(why.clone()).await,
                    Some(SlotMade::Failed(WorkloadError::Unavailable(why)) | SlotMade::Pending(why)) => return Err(why.clone()),
                    None => return Err(format!("its app {}'s slot is not made", app.name)),
                }
            }
        }
        if slots.as_ref().is_some_and(|slots| !slots.is_empty()) && spoken < SLOTS_GENERATION {
            // Its runs go nowhere a front of that generation reaches.
            let why = Why::Generation(spoken);
            self.end(tended, Some(Ended { created_at: present.created_at.clone(), generation, why })).await?;
            self.show(tended, generation, SessionState::Suspended, None);
            return Ok(());
        }
        let agent = agent.map(|wanted| match wanted {
            Err(problem) => AgentGiven::Problem(problem),
            Ok((command, env)) => match slots.as_ref().map(|slots| slots.get(AGENT_SLOT)) {
                None => AgentGiven::Run(command, env, None),
                Some(Some(SlotMade::At(at))) => AgentGiven::Run(command, env, Some(at.clone())),
                Some(Some(SlotMade::Pending(why))) => AgentGiven::Pending(why.clone()),
                Some(Some(SlotMade::Failed(error))) => {
                    let told = match error {
                        WorkloadError::Unavailable(_) => "It cannot be placed on this target now.",
                        WorkloadError::Refused(_) => "Its slot cannot be made on this target.",
                    };
                    AgentGiven::Problem(agent_problem(SessionAgentProblem::AgentStartFailed, told, error.why()))
                }
                Some(None) => {
                    let told = "Its slot cannot be made on this target.";
                    AgentGiven::Problem(agent_problem(SessionAgentProblem::AgentStartFailed, told, "its slot was not made"))
                }
            },
        });
        self.drive(tended, &context, &present, &commands, &slots, agent.as_ref()).await?;
        self.running(tended, &present, &slots, agent.as_ref());
        match agent {
            // Looked at again soon, the apps driven meanwhile.
            Some(AgentGiven::Pending(why)) => Err(format!("its agent's slot: {why}")),
            _ => Ok(()),
        }
    }

    /// Where sessions share the machine's loopback, the ports its runs listen on, in the record before anything
    /// uses one: kept where nothing else took one, another for each that something did.
    async fn share_ports(&self, tended: &Tended, present: &PresentSession) -> Result<(), WorkloadError> {
        let mut names = Vec::new();
        for app in &present.apps {
            names.extend(app.ports.iter().map(|port| super::app_port(&app.name, port.port)));
            names.push(super::inspect_port(&app.name));
        }
        if present.agent.is_some() {
            names.push(super::AGENT_PORT.to_owned());
        }
        let had = tended.record.borrow().ports.clone();
        let Some(given) = self.workloads.shared_ports(&tended.id, &had, &names) else { return Ok(()) };
        let given = given?;
        if given != had {
            tended.record.borrow_mut().ports = given;
            self.keep(tended).await.map_err(WorkloadError::Unavailable)?;
        }
        Ok(())
    }

    /// The number a run listens on for a declared `port`: its own where sessions share the machine's loopback.
    fn port_of(&self, tended: &Tended, name: &str, declared: u16) -> u16 {
        tended.record.borrow().ports.get(name).copied().unwrap_or(declared)
    }

    /// The session's slots apart from its front, made as its apps and, `with_agent`, its session agent want them.
    async fn slots(
        &self,
        tended: &Tended,
        context: &Context,
        present: &PresentSession,
        with_agent: bool,
    ) -> Result<Slots, WorkloadError> {
        let mut wanted = Vec::new();
        for app in &present.apps {
            let inspect = self.inspect_port(tended, present, &app.name).map_err(WorkloadError::Refused)?;
            let ports = app.ports.iter().map(|port| port.port).chain([inspect]).collect();
            wanted.push(SlotWanted { name: app_slot(&app.name), runtime: &app.runtime, ports, engine: true });
        }
        if let Some(agent) = present.agent.as_ref().filter(|_| with_agent) {
            wanted.push(SlotWanted { name: AGENT_SLOT.to_owned(), runtime: &agent.runtime, ports: vec![agent.port], engine: false });
        }
        self.workloads.slots(&context.session, &tended.id, &wanted).await
    }

    /// The session agent's whole environment: its own in the clear, its sealed secrets and token opened, and over
    /// them what the workload gives it.
    fn agent_env(
        &self,
        tended: &Tended,
        context: &Context,
        present: &PresentSession,
        agent: &SessionAgent,
    ) -> Result<Map<String, Value>, String> {
        let mut env = Map::new();
        for (name, value) in &agent.env {
            let value = value.as_str().map_or_else(|| value.to_string(), str::to_owned);
            env.insert(name.clone(), Value::String(value));
        }
        let session = &context.session;
        let sealed_for = SessionSealedFor::agent(&session.target_id, &present.session_id);
        let opened = session.keys.open_session_inputs(&sealed_for, &agent.sealed);
        let inputs = opened.map_err(|error| error.to_string())?;
        for (name, input) in inputs.values {
            env.insert(name, Value::String(input.value.to_string()));
        }
        for (name, value) in self.workloads.agent_values(&present.session_id, agent) {
            env.insert(name, Value::String(value));
        }
        let port = self.port_of(tended, super::AGENT_PORT, agent.port);
        env.insert(agent.port_env.clone(), Value::String(port.to_string()));
        Ok(env)
    }

    /// Connects to the front and attaches; how its workload is to end where this agent does not speak its
    /// generation.
    async fn link(
        &self,
        tended: &Rc<Tended>,
        context: &Context,
        generation: u64,
        present: &PresentSession,
    ) -> Result<Option<Ended>, String> {
        let Some(made) = tended.record.borrow().made.clone() else { return Err("it has no workload".to_owned()) };
        let (hello, mut orders, events) = front::connect(made.front.control, &made.token).await?;
        if !front::speaks(hello.generation, GENERATION) {
            orders.close().await;
            tracing::warn!(
                session = tended.id,
                front = hello.generation,
                own = GENERATION,
                "a session's front speaks a generation this agent does not: it is suspended, its storage kept"
            );
            let why = Why::Generation(hello.generation);
            return Ok(Some(Ended { created_at: present.created_at.clone(), generation, why }));
        }
        let same = tended.record.borrow().instance.as_deref() == Some(hello.instance.as_str());
        if !same && !tended.events.borrow().is_empty() {
            // A report carries the events of one front: those of the one before go first.
            orders.close().await;
            return Err("the events of its front before are not answered yet".to_owned());
        }
        if !same {
            // Another front: nothing was asked of it yet.
            let mut record = tended.record.borrow_mut();
            (record.instance, record.answered) = (Some(hello.instance.clone()), 0);
            record.asked.clear();
            drop(record);
            tended.events.borrow_mut().clear();
            tended.last_seq.set(0);
            self.keep(tended).await?;
        }
        orders.attach(hello.generation, tended.last_seq.get()).await?;
        *tended.front_apps.borrow_mut() = hello.apps.iter().cloned().collect();
        *tended.hello.borrow_mut() = Some(hello);
        let reader = spawn_local(read_front(Rc::downgrade(tended), events, Rc::clone(&context.changed)));
        let link = Link { orders: Rc::new(Mutex::new(orders)), reader, sent: None };
        *tended.link.borrow_mut() = Some(link);
        Ok(None)
    }

    /// Sends the front the desired state where it changed, then each run, stop and reload not asked yet.
    async fn drive(
        &self,
        tended: &Tended,
        context: &Context,
        present: &PresentSession,
        commands: &BTreeMap<String, Vec<String>>,
        slots: &Slots,
        agent: Option<&AgentGiven>,
    ) -> Result<(), String> {
        let slot_of = |name: &str| app_at(slots, name);
        let mut apps = Vec::new();
        for app in &present.apps {
            let command = commands.get(&app_slot(&app.name)).cloned().ok_or("an app's runtime is not had")?;
            let port = self.inspect_port(tended, present, &app.name)?;
            let slot = slot_of(&app_slot(&app.name));
            apps.push(DesiredApp { name: &app.name, entry: &app.entry, command, inspect_port: port, slot });
        }
        let agent = match (&present.agent, agent) {
            (Some(of), Some(AgentGiven::Run(command, env, slot))) => Some(DesiredAgent {
                name: &of.name,
                source: &of.source,
                port: self.port_of(tended, super::AGENT_PORT, of.port),
                command: command.clone(),
                env: env.clone(),
                slot: slot.clone(),
            }),
            _ => None,
        };
        tended.record.borrow_mut().inspect.retain(|name, _| present.apps.iter().any(|app| app.name == *name));
        let generation = tended.hello.borrow().as_ref().map_or(GENERATION, |hello| hello.generation);
        let desired = front::desired(&DesiredFront {
            generation,
            session_id: &present.session_id,
            owner: &present.owner,
            origin: &present.origin,
            issuer: &present.authority.issuer,
            keys: &present.authority.keys,
            origins: &present.authority.origins,
            reloads_per_minute: present.reloads_per_minute,
            apps,
            agent,
        });
        let (orders, sent) = {
            let link = tended.link.borrow();
            let link = link.as_ref().ok_or("its front's connection ended")?;
            (Rc::clone(&link.orders), link.sent.clone())
        };
        if sent.as_ref() != Some(&desired) {
            orders.lock().await.desired(&desired).await?;
            if let Some(link) = tended.link.borrow_mut().as_mut() {
                link.sent = Some(desired);
            }
            // An app left out is dropped by the front; one added is there once it says so.
            tended.front_apps.borrow_mut().retain(|name| present.apps.iter().any(|app| app.name == *name));
        }
        for app in &present.apps {
            if !tended.front_apps.borrow().contains(&app.name) {
                continue;
            }
            let asked = {
                let mut record = tended.record.borrow_mut();
                // An app new to this front is reloaded for none of what came before.
                let asked = record.asked.entry(app.name.clone()).or_insert(Asked { run: None, reloads: app.reloads });
                asked.clone()
            };
            if app.reloads > asked.reloads {
                orders.lock().await.reload(&app.name).await?;
                self.asked(tended, &app.name, |asked| asked.reloads = app.reloads).await?;
            }
            let Some(run) = &app.run else { continue };
            let wanted = (run.run_id.clone(), run.state == RunState::Running);
            if asked.run.as_ref() == Some(&wanted) {
                continue;
            }
            match run.state {
                RunState::Running => match self.run_env(tended, context, present, app, run) {
                    Ok(env) => {
                        let size = run.cols.zip(run.rows);
                        let order = front::run(&app.name, &run.run_id, &env, run.io == IoMode::Tty, size);
                        orders.lock().await.run(order).await?;
                    }
                    // It never runs: asked again it would not open either.
                    Err(why) => tracing::error!(session = tended.id, app = app.name, run = run.run_id, why, "a run is not started"),
                },
                RunState::Stopped => orders.lock().await.stop(&app.name, &run.run_id, run.grace_ms).await?,
            }
            self.asked(tended, &app.name, |asked| asked.run = Some(wanted.clone())).await?;
        }
        let gone = {
            let mut record = tended.record.borrow_mut();
            let before = record.asked.len();
            record.asked.retain(|name, _| present.apps.iter().any(|app| app.name == *name));
            before != record.asked.len()
        };
        if gone {
            self.keep(tended).await?;
        }
        Ok(())
    }

    async fn asked(&self, tended: &Tended, app: &str, change: impl FnOnce(&mut Asked)) -> Result<(), String> {
        if let Some(asked) = tended.record.borrow_mut().asked.get_mut(app) {
            change(asked);
        }
        self.keep(tended).await
    }

    /// A run's environment: its own, opened, and over it what the workload gives every run of the app.
    fn run_env(
        &self,
        tended: &Tended,
        context: &Context,
        present: &PresentSession,
        app: &SessionApp,
        run: &SessionRun,
    ) -> Result<Map<String, Value>, String> {
        let mut env = Map::new();
        if let Some(sealed) = &run.env {
            let session = &context.session;
            let sealed_for = SessionSealedFor::run(&session.target_id, &present.session_id, &run.run_id);
            let opened = session.keys.open_session_inputs(&sealed_for, sealed);
            let inputs = opened.map_err(|error| format!("its environment does not open here: {error}"))?;
            for (name, input) in inputs.values {
                env.insert(name, Value::String(input.value.to_string()));
            }
        }
        for (name, value) in self.workloads.host_values(&present.session_id, app) {
            env.insert(name, Value::String(value));
        }
        for port in &app.ports {
            let given = self.port_of(tended, &super::app_port(&app.name, port.port), port.port);
            env.insert(port.env.clone(), Value::String(given.to_string()));
        }
        Ok(env)
    }

    /// The port an app's debug stream is put on: the one it has, or the lowest no other app has and no port of
    /// the session's apps is declared at.
    fn inspect_port(&self, tended: &Tended, present: &PresentSession, app: &str) -> Result<u16, String> {
        let mut record = tended.record.borrow_mut();
        if let Some(port) = record.ports.get(&super::inspect_port(app)) {
            return Ok(*port);
        }
        if let Some(port) = record.inspect.get(app) {
            return Ok(*port);
        }
        let declared: BTreeSet<u16> = present.apps.iter().flat_map(|app| app.ports.iter().map(|port| port.port)).collect();
        let given: BTreeSet<u16> = record.inspect.values().copied().collect();
        let port = self
            .workloads
            .inspect_ports()
            .find(|port| !declared.contains(port) && !given.contains(port))
            .ok_or("no port is left for an app's debug stream")?;
        record.inspect.insert(app.to_owned(), port);
        Ok(port)
    }

    /// The view and the hosts of a session whose front runs: each app port and the session agent's port where its
    /// runs listen, its slot's address or else the front's.
    fn running(&self, tended: &Tended, present: &PresentSession, slots: &Slots, agent: Option<&AgentGiven>) {
        let (Some(made), Some(hello)) = (tended.record.borrow().made.clone(), tended.hello.borrow().clone()) else {
            return;
        };
        let address_of = |slot: &str| app_at(slots, slot).map_or(made.front.ports, |at| at.address.ip());
        let mut routes = vec![SessionRoute {
            host: present.host.clone(),
            upstream: made.front.session,
            session_id: present.session_id.clone(),
            port: None,
        }];
        for app in &present.apps {
            let address = address_of(&app_slot(&app.name));
            for port in &app.ports {
                let Some(host) = &port.host else { continue };
                let given = self.port_of(tended, &super::app_port(&app.name, port.port), port.port);
                routes.push(SessionRoute {
                    host: host.clone(),
                    upstream: SocketAddr::new(address, given),
                    session_id: present.session_id.clone(),
                    port: Some(port.port),
                });
            }
        }
        let mut problem = None;
        if let (Some(of), Some(given)) = (&present.agent, agent) {
            match given {
                AgentGiven::Run(_, _, slot) => routes.push(SessionRoute {
                    host: of.host.clone(),
                    upstream: SocketAddr::new(
                        slot.as_ref().map_or(made.front.ports, |at| at.address.ip()),
                        self.port_of(tended, super::AGENT_PORT, of.port),
                    ),
                    session_id: present.session_id.clone(),
                    port: Some(of.port),
                }),
                AgentGiven::Pending(_) => {}
                AgentGiven::Problem(given) => problem = Some(given.clone()),
            }
        }
        let told = tended.view.borrow().as_ref().and_then(|view| view.agent.clone());
        if let Some(given) = problem.as_ref().filter(|given| told.as_ref() != Some(&given.told)) {
            tracing::warn!(
                session = tended.id,
                code = given.told.code.as_str(),
                reason = given.told.reason,
                detail = given.detail,
                "a session runs without its agent"
            );
        }
        let observed: Vec<ObservedSessionRoute> = routes
            .iter()
            .map(|route| {
                let (state, reason) = self.router.status(&route.host);
                ObservedSessionRoute { host: route.host.clone(), port: route.port, state, reason }
            })
            .collect();
        self.route(tended, routes);
        let view = SessionView {
            generation: present.generation,
            state: SessionState::Running,
            message: None,
            front: Some(observed_front(&hello)),
            events: Vec::new(),
            routes: observed,
            agent: problem.map(|given| given.told),
        };
        *tended.view.borrow_mut() = Some(view);
    }
}

fn observed_front(hello: &Hello) -> ObservedFront {
    ObservedFront {
        generation: hello.generation,
        features: hello.features.clone(),
        instance: hello.instance.clone(),
        expires_at: hello.expires_at.clone(),
    }
}

/// Holds what a front sends: its events, for the control plane, until the connection ends. While as many are
/// held as the front itself keeps, nothing more is read.
async fn read_front(tended: Weak<Tended>, mut events: Events, changed: Rc<Notify>) {
    loop {
        let said = events.next().await;
        let Some(tended) = tended.upgrade() else { return };
        match said {
            Ok(FromFront::Event { seq, event }) => {
                if seq <= tended.last_seq.get() {
                    continue;
                }
                let bytes = serde_json::to_vec(&event).map_or(usize::MAX, |bytes| bytes.len());
                if bytes > FRONT_EVENT_BYTES {
                    tracing::warn!(session = tended.id, seq, bytes, "a front's event is larger than a report carries, and is not relayed");
                    tended.last_seq.set(seq);
                    continue;
                }
                while tended.events.borrow().len() >= SESSION_EVENTS_HELD {
                    tended.room.notified().await;
                }
                tended.last_seq.set(seq);
                // An app it is there with is one that runs may be asked of.
                let app = (event.get("type").and_then(Value::as_str) == Some("app"))
                    .then(|| event.get("app").and_then(Value::as_str).map(str::to_owned))
                    .flatten();
                if let Some(app) = app {
                    if tended.front_apps.borrow_mut().insert(app) {
                        tended.woken.notify_one();
                    }
                }
                tended.events.borrow_mut().push_back(FrontEvent { seq, event });
                changed.notify_one();
            }
            Ok(FromFront::Refused { app, run_id, code, message }) => {
                tracing::warn!(session = tended.id, app, run = run_id, code, message, "a session's front refused an order");
            }
            Ok(FromFront::Closed(code)) => {
                tracing::info!(session = tended.id, code, "a session's front ended its connection");
                drop(tended.link.borrow_mut().take());
                tended.woken.notify_one();
                return;
            }
            Err(why) => {
                tracing::warn!(session = tended.id, why, "a session's front said what it does not say; its connection is ended");
                drop(tended.link.borrow_mut().take());
                tended.woken.notify_one();
                return;
            }
        }
    }
}
