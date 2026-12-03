//! The preparations this agent was given: one after the other, each stopped once its work is another's, and
//! what came of it kept until nobody asks any more. No Node twin.

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;

use serde::{Deserialize, Serialize};
use telo_deploy_agent_protocol::{
    fit_diagnostics, ApplicationContract, Diagnostic, Grant, ObservedPreparation, Outcome, Preparation,
    PreparationRefusal, PreparationStatus, PresentPreparation, StoredClosure,
};
use telorun_deploy_protocol::OutcomeCode;
use tokio::sync::Notify;
use tokio::time::sleep;

use crate::config::Config;
use crate::control_plane::Backoff;
use crate::driver::{outcome, Context, Driver, PreparationFailure, Prepared};
use crate::ledger::{read_document, write_document, Kind};

/// What came of a preparation.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Came {
    generation: u64,
    fencing_token: u64,
    closure: Option<StoredClosure>,
    contract: Option<ApplicationContract>,
    outcome: Option<Outcome>,
    #[serde(default)]
    diagnostics: Vec<Diagnostic>,
    #[serde(default)]
    refusals: Vec<PreparationRefusal>,
}

pub struct Preparations {
    driver: Rc<dyn Driver>,
    context: Context,
    config: Rc<Config>,
    /// What came of those that are listed, or is to.
    known: RefCell<BTreeMap<String, (PresentPreparation, Option<Came>)>>,
    /// Those given up before they came to anything, by the absent item's generation, said `canceled` while it
    /// is listed.
    canceled: RefCell<BTreeMap<String, (u64, PresentPreparation)>>,
    again: Notify,
}

impl Preparations {
    pub async fn load(driver: Rc<dyn Driver>, context: Context, config: Rc<Config>) -> Self {
        Self { driver, context, config, known: RefCell::default(), canceled: RefCell::default(), again: Notify::new() }
    }

    /// What is asked for changed, and is in the ledger.
    pub async fn take(&self) {
        let holdings = &self.context.holdings;
        let mut wanted = BTreeSet::new();
        let mut ended = BTreeMap::new();
        for (id, head) in holdings.preparations.all() {
            if !head.present || !head.listed {
                if !head.present && head.listed {
                    ended.insert(id, head.generation);
                }
                continue;
            }
            match holdings.preparation(&id).await {
                Ok(Some(Preparation::Present(item))) => {
                    wanted.insert(id.clone());
                    let known =
                        self.known.borrow().get(&id).is_some_and(|(held, _)| held.generation == item.generation);
                    if known {
                        continue;
                    }
                    let came = read_document::<Came>(holdings.ledger(), Kind::Outcome, &id).await;
                    let came = came.unwrap_or_else(|error| {
                        tracing::warn!(preparation = id, error = %error, "what came of a preparation is not known any more");
                        None
                    });
                    let came = came.filter(|came| came.generation == item.generation);
                    self.known.borrow_mut().insert(id, (item, came));
                }
                Ok(_) => {}
                Err(error) => {
                    tracing::error!(preparation = id, error = %error, "a preparation's record cannot be read")
                }
            }
        }
        let gone: Vec<_> = self.known.borrow().keys().filter(|id| !wanted.contains(*id)).cloned().collect();
        self.canceled.borrow_mut().retain(|id, _| ended.contains_key(id));
        for id in gone {
            let given_up = self.known.borrow_mut().remove(&id);
            if let (Some((item, None)), Some(generation)) = (given_up, ended.get(&id)) {
                self.canceled.borrow_mut().insert(id.clone(), (*generation, item));
            }
            if let Err(error) = holdings.ledger().remove(Kind::Outcome, &id).await {
                tracing::warn!(preparation = id, error = %error, "what came of a preparation is kept");
            }
        }
        self.again.notify_one();
    }

    fn is_wanted(&self, item: &PresentPreparation) -> bool {
        let known = self.known.borrow();
        known.get(&item.id).is_some_and(|(held, came)| held.generation == item.generation && came.is_none())
    }

    /// Resolves once an item is not this agent's to do any more.
    async fn until_unwanted(&self, item: &PresentPreparation) {
        while self.is_wanted(item) {
            self.again.notified().await;
        }
    }

    /// Does what is asked for, for as long as the agent runs.
    pub async fn run(&self) {
        let mut backoff = Backoff::default();
        loop {
            let next = self.known.borrow().values().find(|(_, came)| came.is_none()).map(|(item, _)| item.clone());
            let Some(item) = next else {
                self.again.notified().await;
                continue;
            };
            if !self.context.may_prepare(&self.config) {
                if !self.config.honours(&Grant::Prepare) {
                    let why = "The target's agent does not prepare versions.";
                    self.keep(&item, Err(refused(why))).await;
                    continue;
                }
                // The grant arrives with the settings, or the work is another's.
                self.again.notified().await;
                continue;
            }
            let work = self.driver.prepare(&item);
            let done = tokio::select! {
                done = work => Some(done),
                () = self.until_unwanted(&item) => None,
            };
            match done {
                None => backoff.reset(),
                Some(Err(failure)) if failure.again => {
                    tracing::warn!(
                        preparation = item.id,
                        detail = failure.outcome.detail.as_deref().unwrap_or_default(),
                        "a preparation is tried again"
                    );
                    let pause = backoff.next(None);
                    tokio::select! {
                        () = sleep(pause) => {}
                        () = self.until_unwanted(&item) => {}
                    }
                }
                Some(done) => {
                    backoff.reset();
                    self.keep(&item, done).await;
                }
            }
        }
    }

    async fn keep(&self, item: &PresentPreparation, done: Result<Prepared, PreparationFailure>) {
        let (generation, fencing_token) = (item.generation, item.fencing_token);
        let came = match done {
            Ok(Prepared { closure, contract }) => Came {
                generation,
                fencing_token,
                closure: Some(closure),
                contract: Some(contract),
                outcome: None,
                diagnostics: Vec::new(),
                refusals: Vec::new(),
            },
            Err(PreparationFailure { outcome, diagnostics, refusals, .. }) => Came {
                generation,
                fencing_token,
                closure: None,
                contract: None,
                outcome: Some(*outcome),
                diagnostics,
                refusals,
            },
        };
        let written = write_document(self.context.holdings.ledger(), Kind::Outcome, &item.id, &came).await;
        if let Err(error) = written {
            // It is told all the same; a restart does it again, which changes nothing that is stored.
            tracing::warn!(preparation = item.id, error = %error, "what came of a preparation is not kept");
        }
        if let Some((_, held)) = self.known.borrow_mut().get_mut(&item.id) {
            *held = Some(came);
        }
        self.context.changed.notify_one();
    }

    pub fn observed(&self) -> Vec<ObservedPreparation> {
        let known = self.known.borrow();
        let observed = known.values().map(|(item, came)| match came {
            None => ObservedPreparation {
                id: item.id.clone(),
                generation: item.generation,
                fencing_token: item.fencing_token,
                status: PreparationStatus::Running,
                closure: None,
                contract: None,
                outcome: None,
                diagnostics: Vec::new(),
                refusals: Vec::new(),
            },
            Some(came) => ObservedPreparation {
                id: item.id.clone(),
                generation: came.generation,
                fencing_token: came.fencing_token,
                status: match came.outcome {
                    None => PreparationStatus::Succeeded,
                    Some(_) => PreparationStatus::Failed,
                },
                closure: came.closure.clone(),
                contract: came.contract.clone(),
                outcome: came.outcome.clone(),
                diagnostics: fitted(came).0,
                refusals: fitted(came).1,
            },
        });
        let canceled = self.canceled.borrow();
        let canceled = canceled.iter().map(|(id, (generation, item))| ObservedPreparation {
            id: id.clone(),
            generation: *generation,
            fencing_token: item.fencing_token,
            status: PreparationStatus::Canceled,
            closure: None,
            contract: None,
            outcome: None,
            diagnostics: Vec::new(),
            refusals: Vec::new(),
        });
        observed.chain(canceled).collect()
    }
}

/// What a report carries of a preparation's diagnostics and refusals: the first that fit.
fn fitted(came: &Came) -> (Vec<Diagnostic>, Vec<PreparationRefusal>) {
    let (mut diagnostics, mut refusals) = (came.diagnostics.clone(), came.refusals.clone());
    fit_diagnostics(&mut diagnostics, &mut refusals);
    (diagnostics, refusals)
}

fn refused(why: &str) -> PreparationFailure {
    PreparationFailure {
        outcome: Box::new(outcome(OutcomeCode::PreparationFailed, why, None)),
        diagnostics: Vec::new(),
        refusals: Vec::new(),
        again: false,
    }
}
