//! The next release of an agent, beside the one it follows: it reads what that one holds and changes nothing
//! of it until it has reached the control plane; then the other is told to end, and it takes its place. At
//! any instant, and after a kill at any, one of the two goes on. No Node twin.

use std::rc::Rc;

use tokio::time::{sleep, timeout, Instant};

use crate::agent::{Agent, Opening, Options};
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
    let opened = open_beside(&options).await;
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
    if let Err(refusal) = synced(&options, opened).await {
        return Err(restored(&*replacement, predecessor, refusal).await);
    }
    faults.reached("successor.synced").await;
    let taken = async {
        // From here on it is started again by itself, so that a kill is another try at this.
        replacement.persist(Some(&predecessor.id)).await.map_err(other)?;
        faults.reached("successor.persisted").await;
        replacement.stop(&predecessor.id).await.map_err(other)?;
        faults.reached("successor.stopped").await;
        let lock = lock(&options).await?;
        Agent::open(options.clone(), Some(lock)).await
    };
    match taken.await {
        Ok(agent) => {
            faults.reached("successor.opened").await;
            replacement.take_place(&predecessor.id, &predecessor.name).await.map_err(other)?;
            tracing::info!(version = crate::version(), "this release took the place of the one before");
            Ok(agent)
        }
        Err(refusal) => Err(restored(&*replacement, predecessor, refusal).await),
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
async fn open_beside(options: &Options) -> Result<Opened, Refusal> {
    let identity = Identity::read(&options.state)?;
    let identity = identity.ok_or_else(|| other("there is no agent here to take the place of".to_owned()))?;
    let surroundings = Surroundings {
        state: options.state.clone(),
        machine: identity.machine,
        config: Rc::clone(&options.config),
        replaced: options.replaced.clone(),
    };
    drivers::open(surroundings).await
}

/// Reads everything the one before holds, and the desired state, once.
async fn synced(options: &Options, opened: Result<Opened, Refusal>) -> Result<(), Refusal> {
    let opened = opened?;
    let until = Instant::now() + options.replaced.update_within.unwrap_or(UPDATE_WITHIN);
    let failed = |error: crate::ledger::LedgerError| other(error.to_string());
    Holdings::load(opened.ledger).await.map_err(failed)?;
    let identity = Identity::read(&options.state)?.and_then(|identity| identity.enrolled);
    let enrolled = identity.ok_or_else(|| other("this machine is no target's agent".to_owned()))?;
    enrolled.keys()?;
    let trust = match &enrolled.certificates {
        Some(pem) => Trust::Pinned(pem.clone()),
        None => Trust::Public(options.certificates.clone()),
    };
    let mut why = "nothing was tried".to_owned();
    while let Some(left) = until.checked_duration_since(Instant::now()).filter(|left| !left.is_zero()) {
        let http = connector(&enrolled.control_plane, options.config.control_plane.as_ref(), &trust);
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

async fn lock(options: &Options) -> Result<StateLock, Refusal> {
    let until = Instant::now() + LET_GO;
    loop {
        match StateLock::acquire(&options.state) {
            Ok(lock) => return Ok(lock),
            Err(refusal) if Instant::now() >= until => return Err(refusal),
            Err(_) => sleep(FIRST_PAUSE).await,
        }
    }
}
