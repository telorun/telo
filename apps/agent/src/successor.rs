//! The next release of an agent, beside the one it follows: it reads what that one holds and changes nothing
//! of it until it has reached the control plane; then the other is told to end, and it takes its place. At
//! any instant, and after a kill at any, one of the two goes on. No Node twin.

use std::rc::Rc;

use tokio::time::{sleep, timeout, Instant};

use crate::agent::{Agent, Opening, Options};
use crate::agent_state::AgentState;
use crate::bounds::{FIRST_PAUSE, UPDATE_WITHIN};
use crate::control_plane::{connector, ControlPlane};
use crate::driver::{Opened, Replacement, Surroundings};
use crate::drivers;
use crate::error::Refusal;
use crate::holdings::Holdings;
use crate::identity::Identity;
use crate::outbound::Trust;
use crate::state_lock::StateLock;

/// Whose place it takes.
#[derive(Debug, Clone)]
pub struct Predecessor {
    pub id: String,
    pub name: String,
}

/// How long the one before has to let go of the ledger once it ended.
const LET_GO: std::time::Duration = std::time::Duration::from_secs(30);

fn other(why: String) -> Refusal {
    Refusal::other(why)
}

/// Takes the place of `predecessor`, or leaves it to go on.
pub async fn take_over(predecessor: &Predecessor, options: Options) -> Result<Opening, Refusal> {
    let faults = options.replaced.faults.clone();
    let state = AgentState::open(&options.state, &options.config, &options.replaced).await?;
    let opened = open_beside(&state, &options).await;
    let replacement = match &opened {
        Ok(opened) => opened.replacement.clone(),
        Err(_) => None,
    };
    let Some(replacement) = replacement else {
        // Nothing of the one before was touched, and it goes on.
        return Err(opened.err().unwrap_or_else(|| other("this is nothing that takes another's place".to_owned())));
    };
    if replacement.runs(&predecessor.id).await.map_err(other)?.is_none() {
        // It did before: this is an agent that starts again.
        replacement.take_place(&predecessor.id, &predecessor.name).await.map_err(other)?;
        return Agent::open(options, None).await;
    }
    if let Err(refusal) = synced(&state, &options, opened).await {
        return Err(restored(&*replacement, predecessor, refusal).await);
    }
    faults.reached("successor.synced").await;
    let taken = async {
        // From here on it is started again by itself, so that a kill is another try at this.
        replacement.persist(Some(&predecessor.id)).await.map_err(other)?;
        faults.reached("successor.persisted").await;
        replacement.stop(&predecessor.id).await.map_err(other)?;
        faults.reached("successor.stopped").await;
        let lock = lock(&state).await?;
        if !replacement.stays() {
            return Ok(Taken::Handed(lock));
        }
        Agent::open(options.clone(), Some(lock)).await.map(Taken::Opened)
    };
    match taken.await {
        Ok(Taken::Opened(agent)) => {
            faults.reached("successor.opened").await;
            replacement.take_place(&predecessor.id, &predecessor.name).await.map_err(other)?;
            tracing::info!(version = crate::version(), "this release took the place of the one before");
            Ok(agent)
        }
        Ok(Taken::Handed(lock)) => {
            faults.reached("successor.locked").await;
            let holds = async || state.running().await;
            let within = options.replaced.update_within.unwrap_or(UPDATE_WITHIN);
            match hand_over(&*replacement, predecessor, lock, holds, within, FIRST_PAUSE).await {
                Ok(()) => {
                    faults.reached("successor.handed_over").await;
                    tracing::info!(version = crate::version(), "the service the one before ran as runs this release");
                    Ok(Opening::HandedOver)
                }
                Err(refusal) => Err(restored(&*replacement, predecessor, refusal).await),
            }
        }
        Err(refusal) => Err(restored(&*replacement, predecessor, refusal).await),
    }
}

/// What took the one before's place.
enum Taken {
    /// This one, which holds the ledger.
    Opened(Opening),
    /// What the one before ran as, to be run as this release; this holds the ledger until it is.
    Handed(StateLock),
}

/// Puts this release where the one before runs from, lets go of the ledger, starts it and waits for it to hold
/// the ledger: from then on the one before is not kept, and this one ends. Where it holds nothing within
/// `within` the one before's program is put back and started, and this says why it was not done.
async fn hand_over(
    replacement: &dyn Replacement,
    predecessor: &Predecessor,
    lock: StateLock,
    holds: impl AsyncFn() -> Result<bool, Refusal>,
    within: std::time::Duration,
    pause: std::time::Duration,
) -> Result<(), Refusal> {
    // Where this fails nothing was put in place.
    replacement.hand_over(&predecessor.id).await.map_err(other)?;
    drop(lock);
    let started = replacement.start(&predecessor.id).await.map_err(other);
    let until = Instant::now() + within;
    let held = async {
        started?;
        loop {
            if holds().await? {
                return Ok(());
            }
            if Instant::now() >= until {
                return Err(other("the release in the service's place did not take the ledger in time".to_owned()));
            }
            sleep(pause).await;
        }
    };
    match held.await {
        Ok(()) => replacement.take_place(&predecessor.id, &predecessor.name).await.map_err(other),
        Err(refusal) => {
            let back = async {
                replacement.stop(&predecessor.id).await?;
                replacement.give_back(&predecessor.id).await
            };
            match back.await {
                Ok(()) => Err(refusal),
                Err(why) => Err(other(format!("{refusal}; and the release before it is not put back: {why}"))),
            }
        }
    }
}

/// Has the one before go on, and says why.
async fn restored(replacement: &dyn Replacement, predecessor: &Predecessor, refusal: Refusal) -> Refusal {
    let restoring = async {
        replacement.start(&predecessor.id).await?;
        replacement.persist(None).await
    };
    match restoring.await {
        Ok(()) => refusal,
        Err(why) => Refusal::other(format!("{refusal}; and the release before it is not started again: {why}")),
    }
}

/// Opens what there is without its lock: nothing is written by it.
async fn open_beside(state: &AgentState, options: &Options) -> Result<Opened, Refusal> {
    let identity = Identity::load(state).await?;
    let identity = identity.ok_or_else(|| other("there is no agent here to take the place of".to_owned()))?;
    let recorded = identity.enrolled.and_then(|enrolled| enrolled.driver);
    if recorded.as_deref() == Some(drivers::HOST) {
        // It has no `Replacement`: this computer's agent is a part of telo-studio-server, and moves with it.
        let why = "This computer's agent moves with telo-studio-server, and takes no other release's place.";
        return Err(Refusal::new("driver_unavailable", why));
    }
    let surroundings = Surroundings {
        state: options.state.clone(),
        machine: identity.machine,
        config: Rc::clone(&options.config),
        replaced: options.replaced.clone(),
    };
    drivers::open_named(recorded.as_deref().unwrap_or(drivers::ENROLLED_BEFORE), surroundings).await
}

/// Reads everything the one before holds, and the desired state, once.
async fn synced(state: &AgentState, options: &Options, opened: Result<Opened, Refusal>) -> Result<(), Refusal> {
    let opened = opened?;
    let until = Instant::now() + options.replaced.update_within.unwrap_or(UPDATE_WITHIN);
    let failed = |error: crate::ledger::LedgerError| other(error.to_string());
    Holdings::load(opened.ledger).await.map_err(failed)?;
    let identity = Identity::load(state).await?.and_then(|identity| identity.enrolled);
    let enrolled = identity.ok_or_else(|| other("this machine is no target's agent".to_owned()))?;
    enrolled.keys()?;
    let trust = match &enrolled.certificates {
        Some(pem) => Trust::Pinned(pem.clone()),
        None => Trust::Public(options.certificates.clone()),
    };
    let mut why = "nothing was tried".to_owned();
    while let Some(left) = until.checked_duration_since(Instant::now()).filter(|left| !left.is_zero()) {
        let http = connector(options.config.control_plane.as_ref(), &trust);
        let http = http.map_err(|error| other(error.to_string()))?;
        let control_plane = ControlPlane::new(&enrolled.control_plane, &enrolled.agent_id, &enrolled.secret, http);
        match timeout(left, control_plane.desired(None)).await {
            Ok(Ok(_)) => return Ok(()),
            Ok(Err(error)) => why = error.to_string(),
            Err(_) => why = "nothing answered in time".to_owned(),
        }
        sleep(FIRST_PAUSE).await;
    }
    Err(other(format!("the control plane was not reached: {why}")))
}

async fn lock(state: &AgentState) -> Result<StateLock, Refusal> {
    let until = Instant::now() + LET_GO;
    loop {
        match timeout(until.saturating_duration_since(Instant::now()), state.lock()).await {
            Ok(Ok(lock)) => return Ok(lock),
            Ok(Err(refusal)) if Instant::now() >= until => return Err(refusal),
            Ok(Err(_)) => sleep(FIRST_PAUSE).await,
            Err(_) => return Err(other(format!("the release before did not let go of {} in time", state.place()))),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};
    use std::path::Path;
    use std::time::Duration;

    use super::*;
    use crate::driver::Session;
    use crate::Work;

    /// Says what it was asked, in order, and fails where told to.
    #[derive(Default)]
    struct Recording {
        calls: RefCell<Vec<String>>,
        fails: &'static str,
    }

    impl Recording {
        fn did(&self, call: &str) -> Work<'_, Result<(), String>> {
            self.calls.borrow_mut().push(call.to_owned());
            let failed = self.fails == call;
            Box::pin(std::future::ready(if failed { Err(format!("{call} failed")) } else { Ok(()) }))
        }
    }

    impl Replacement for Recording {
        fn start_successor<'a>(&'a self, _: &'a Session, _: &'a crate::driver::Successor) -> Work<'a, Result<(), String>> {
            self.did("start_successor")
        }
        fn successor(&self) -> Work<'_, Result<Option<(bool, String)>, String>> {
            Box::pin(std::future::ready(Ok(None)))
        }
        fn remove_successor(&self) -> Work<'_, Result<(), String>> {
            self.did("remove_successor")
        }
        fn runs<'a>(&'a self, _: &'a str) -> Work<'a, Result<Option<bool>, String>> {
            Box::pin(std::future::ready(Ok(Some(true))))
        }
        fn persist<'a>(&'a self, _: Option<&'a str>) -> Work<'a, Result<(), String>> {
            self.did("persist")
        }
        fn stop<'a>(&'a self, _: &'a str) -> Work<'a, Result<(), String>> {
            self.did("stop")
        }
        fn start<'a>(&'a self, _: &'a str) -> Work<'a, Result<(), String>> {
            self.did("start")
        }
        fn take_place<'a>(&'a self, _: &'a str, _: &'a str) -> Work<'a, Result<(), String>> {
            self.did("take_place")
        }
        fn stays(&self) -> bool {
            false
        }
        fn hand_over<'a>(&'a self, _: &'a str) -> Work<'a, Result<(), String>> {
            self.did("hand_over")
        }
        fn give_back<'a>(&'a self, _: &'a str) -> Work<'a, Result<(), String>> {
            self.did("give_back")
        }
        fn remove_itself<'a>(&'a self, _: &'a Path, _: bool) -> Work<'a, Result<(), String>> {
            self.did("remove_itself")
        }
    }

    fn predecessor() -> Predecessor {
        Predecessor { id: "telo-agent.service".to_owned(), name: "telo-agent.service".to_owned() }
    }

    async fn handed(replacement: &Recording, holds_after: Option<u32>) -> Result<(), Refusal> {
        let directory = tempfile::tempdir().unwrap();
        let lock = StateLock::try_acquire(directory.path()).unwrap().unwrap();
        let asked = Cell::new(0u32);
        let holds = async || {
            asked.set(asked.get() + 1);
            Ok(holds_after.is_some_and(|after| asked.get() > after))
        };
        let (within, pause) = (Duration::from_millis(200), Duration::from_millis(10));
        hand_over(replacement, &predecessor(), lock, holds, within, pause).await
    }

    #[tokio::test]
    async fn a_release_that_takes_the_ledger_is_kept_and_the_one_before_is_let_go() {
        let replacement = Recording::default();
        handed(&replacement, Some(2)).await.unwrap();
        assert_eq!(*replacement.calls.borrow(), ["hand_over", "start", "take_place"]);
    }

    #[tokio::test]
    async fn a_release_that_never_takes_the_ledger_is_taken_out_again_and_the_one_before_goes_on() {
        let replacement = Recording::default();
        let refusal = handed(&replacement, None).await.unwrap_err();
        assert!(refusal.to_string().contains("did not take the ledger"), "{refusal}");
        assert_eq!(*replacement.calls.borrow(), ["hand_over", "start", "stop", "give_back"]);
    }

    #[tokio::test]
    async fn a_release_that_cannot_be_put_in_place_changes_nothing() {
        let replacement = Recording { fails: "hand_over", ..Recording::default() };
        handed(&replacement, Some(0)).await.unwrap_err();
        assert_eq!(*replacement.calls.borrow(), ["hand_over"]);
    }
}
