//! What the ledger holds beside what is wanted: the rule of generations. An item is applied exactly when
//! its generation is higher than the one held; what the desired state does not name is kept as it is. An
//! answer names what changed; an item stops being listed when one removes it, or when a listing is complete
//! without it. No Node twin.

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::rc::Rc;

use aws_lc_rs::digest::{digest, SHA256};
use serde::de::DeserializeOwned;
use serde::Serialize;
use telo_agent_protocol::{
    AbsentVolume, Desired, DesiredEnvironment, DesiredForward, DesiredKind, DesiredSession, DesiredShare,
    DesiredVolume, EnvironmentNames, Preparation, Relation,
};
use telorun_application_archive::to_hex;

use crate::bounds::TOMBSTONES;
use crate::ledger::{read_document, write_document, Held, Kind, Ledger, LedgerError};

/// An item of the desired state.
pub trait Item: Serialize + DeserializeOwned + Clone {
    const KIND: Kind;
    fn id(&self) -> &str;
    fn generation(&self) -> u64;
    /// Whether it is wanted at all.
    fn present(&self) -> bool;
    /// What it is called, for what has names.
    fn names(&self) -> Option<EnvironmentNames> {
        None
    }
    /// The environment it is of, for a volume.
    fn environment_id(&self) -> Option<&str> {
        None
    }
    /// The target an absent environment runs on now.
    fn moved_to(&self) -> Option<&str> {
        None
    }
}

impl Item for DesiredEnvironment {
    const KIND: Kind = Kind::Environment;

    fn id(&self) -> &str {
        match self {
            Self::Present(item) => &item.environment_id,
            Self::Absent(item) => &item.environment_id,
        }
    }

    fn generation(&self) -> u64 {
        match self {
            Self::Present(item) => item.generation,
            Self::Absent(item) => item.generation,
        }
    }

    fn present(&self) -> bool {
        matches!(self, Self::Present(_))
    }

    fn names(&self) -> Option<EnvironmentNames> {
        match self {
            Self::Present(item) => Some(item.names.clone()),
            Self::Absent(_) => None,
        }
    }

    fn moved_to(&self) -> Option<&str> {
        match self {
            Self::Present(_) => None,
            Self::Absent(item) => item.moved_to_target_id.as_deref(),
        }
    }
}

impl Item for DesiredForward {
    const KIND: Kind = Kind::Forward;

    fn id(&self) -> &str {
        match self {
            Self::Present(item) => &item.environment_id,
            Self::Absent(item) => &item.environment_id,
        }
    }

    fn generation(&self) -> u64 {
        match self {
            Self::Present(item) => item.generation,
            Self::Absent(item) => item.generation,
        }
    }

    fn present(&self) -> bool {
        matches!(self, Self::Present(_))
    }
}

impl Item for DesiredVolume {
    const KIND: Kind = Kind::Volume;

    fn environment_id(&self) -> Option<&str> {
        match self {
            Self::Present(item) => Some(&item.environment_id),
            Self::Absent(_) => None,
        }
    }

    fn id(&self) -> &str {
        match self {
            Self::Present(item) => &item.volume_id,
            Self::Absent(item) => &item.volume_id,
        }
    }

    fn generation(&self) -> u64 {
        match self {
            Self::Present(item) => item.generation,
            Self::Absent(item) => item.generation,
        }
    }

    fn present(&self) -> bool {
        matches!(self, Self::Present(_))
    }
}

impl Item for DesiredSession {
    const KIND: Kind = Kind::Session;

    fn id(&self) -> &str {
        DesiredSession::id(self)
    }

    fn generation(&self) -> u64 {
        DesiredSession::generation(self)
    }

    fn present(&self) -> bool {
        matches!(self, Self::Present(_))
    }
}

impl Item for DesiredShare {
    const KIND: Kind = Kind::Share;

    fn id(&self) -> &str {
        DesiredShare::id(self)
    }

    fn generation(&self) -> u64 {
        DesiredShare::generation(self)
    }

    fn present(&self) -> bool {
        matches!(self, Self::Present(_))
    }
}

impl Item for Preparation {
    const KIND: Kind = Kind::Preparation;

    fn id(&self) -> &str {
        match self {
            Self::Present(item) => &item.id,
            Self::Absent(item) => &item.id,
        }
    }

    fn generation(&self) -> u64 {
        match self {
            Self::Present(item) => item.generation,
            Self::Absent(item) => item.generation,
        }
    }

    fn present(&self) -> bool {
        matches!(self, Self::Present(_))
    }
}

/// What is kept in memory of one item.
#[derive(Debug, Clone, PartialEq)]
pub struct Head {
    pub generation: u64,
    pub present: bool,
    pub relation: Relation,
    /// Whether the desired state names it.
    pub listed: bool,
    /// Whether the listing under way named it.
    named: bool,
    /// What an environment is called, as long as it is known.
    pub names: Option<EnvironmentNames>,
    /// The environment a present volume is of.
    pub environment_id: Option<String>,
    /// Where an absent environment runs now, as its item said; carried back in every report.
    pub moved_to: Option<String>,
    fingerprint: String,
}

/// How a held generation stands to a given one.
fn relation(held: u64, given: u64, same: bool) -> Relation {
    if given > held || (given == held && same) {
        Relation::Current
    } else {
        Relation::Ahead
    }
}

fn fingerprint(item: &impl Serialize) -> Result<String, LedgerError> {
    let bytes = serde_json::to_vec(item).map_err(|_| LedgerError("an item cannot be written".to_owned()))?;
    Ok(to_hex(digest(&SHA256, &bytes).as_ref()))
}

/// The items of one kind.
pub struct Heads(RefCell<BTreeMap<String, Head>>);

impl Heads {
    async fn load<T: Item>(ledger: &dyn Ledger) -> Result<Self, LedgerError> {
        let mut heads = BTreeMap::new();
        for id in ledger.ids(T::KIND).await? {
            let Some(held) = read_document::<Held<T>>(ledger, T::KIND, &id).await? else { continue };
            let head = Head {
                generation: held.generation,
                present: held.item.present(),
                // Nothing was read yet that names it.
                relation: Relation::Current,
                listed: false,
                named: false,
                names: held.item.names().or(held.names),
                environment_id: held.item.environment_id().map(str::to_owned),
                moved_to: held.item.moved_to().map(str::to_owned),
                fingerprint: held.fingerprint,
            };
            heads.insert(id, head);
        }
        Ok(Self(RefCell::new(heads)))
    }

    pub fn get(&self, id: &str) -> Option<Head> {
        self.0.borrow().get(id).cloned()
    }

    pub fn all(&self) -> Vec<(String, Head)> {
        self.0.borrow().iter().map(|(id, head)| (id.clone(), head.clone())).collect()
    }

    pub fn ids(&self) -> Vec<String> {
        self.0.borrow().keys().cloned().collect()
    }

    /// Applies what is newer than what is held, and answers the ids of it.
    async fn take<T: Item>(&self, ledger: &dyn Ledger, items: &[T]) -> Result<Vec<String>, LedgerError> {
        let mut changed = Vec::new();
        for item in items {
            let (id, given) = (item.id(), item.generation());
            let fingerprint = fingerprint(item)?;
            let held = self.get(id);
            let relation = held
                .as_ref()
                .map_or(Relation::Current, |head| relation(head.generation, given, head.fingerprint == fingerprint));
            let newer = held.as_ref().is_none_or(|head| given > head.generation);
            let names = item.names().or_else(|| held.as_ref().and_then(|head| head.names.clone()));
            if newer {
                let document = Held {
                    generation: given,
                    fingerprint: fingerprint.clone(),
                    item: item.clone(),
                    names: names.clone(),
                };
                write_document(ledger, T::KIND, id, &document).await?;
                changed.push(id.to_owned());
            }
            let mut heads = self.0.borrow_mut();
            let head = match held {
                Some(head) if !newer => Head { relation, listed: true, named: true, ..head },
                _ => Head {
                    generation: given,
                    present: item.present(),
                    relation,
                    listed: true,
                    named: true,
                    names,
                    environment_id: item.environment_id().map(str::to_owned),
                    moved_to: item.moved_to().map(str::to_owned),
                    fingerprint,
                },
            };
            heads.insert(id.to_owned(), head);
        }
        Ok(changed)
    }

    /// What the desired state does not name any more: kept as it is, and told `unlisted`.
    fn unlist(&self, id: &str) {
        if let Some(head) = self.0.borrow_mut().get_mut(id) {
            (head.listed, head.relation) = (false, Relation::Unlisted);
        }
    }

    fn begin_listing(&self) {
        for head in self.0.borrow_mut().values_mut() {
            head.named = false;
        }
    }

    /// A listing is complete: what it did not name is not listed.
    fn end_listing(&self) {
        for head in self.0.borrow_mut().values_mut().filter(|head| !head.named) {
            (head.listed, head.relation) = (false, Relation::Unlisted);
        }
    }

    /// Lets go of what was removed longest ago, past what is remembered of it. Generations are of their own
    /// id, so the order is of no account.
    async fn forget(&self, ledger: &dyn Ledger, kind: Kind) -> Result<(), LedgerError> {
        let gone: Vec<String> = {
            let heads = self.0.borrow();
            let removed = heads.iter().filter(|(_, head)| !head.present && !head.listed);
            let ids: Vec<_> = removed.map(|(id, _)| id.clone()).collect();
            let over = ids.len().saturating_sub(TOMBSTONES);
            ids.into_iter().take(over).collect()
        };
        for id in gone {
            ledger.remove(kind, &id).await?;
            self.0.borrow_mut().remove(&id);
        }
        Ok(())
    }
}

/// What changed with a desired state that was read.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Changed {
    pub environments: Vec<String>,
    pub volumes: Vec<String>,
    pub preparations: Vec<String>,
    pub forwards: Vec<String>,
    pub sessions: Vec<String>,
    pub shares: Vec<String>,
}

pub struct Holdings {
    ledger: Rc<dyn Ledger>,
    pub environments: Heads,
    pub volumes: Heads,
    pub preparations: Heads,
    pub forwards: Heads,
    pub sessions: Heads,
    pub shares: Heads,
    /// Whether a listing is under way.
    listing: Cell<bool>,
}

impl Holdings {
    pub async fn load(ledger: Rc<dyn Ledger>) -> Result<Self, LedgerError> {
        let environments = Heads::load::<DesiredEnvironment>(&*ledger).await?;
        let volumes = Heads::load::<DesiredVolume>(&*ledger).await?;
        let preparations = Heads::load::<Preparation>(&*ledger).await?;
        let forwards = Heads::load::<DesiredForward>(&*ledger).await?;
        let sessions = Heads::load::<DesiredSession>(&*ledger).await?;
        let shares = Heads::load::<DesiredShare>(&*ledger).await?;
        Ok(Self { ledger, environments, volumes, preparations, forwards, sessions, shares, listing: Cell::new(false) })
    }

    pub fn ledger(&self) -> &dyn Ledger {
        &*self.ledger
    }

    /// Takes one answer: what it names, what it removes, and, where it completes a listing, what that did not
    /// name.
    pub async fn take(&self, desired: &Desired) -> Result<Changed, LedgerError> {
        let kinds = [&self.environments, &self.volumes, &self.preparations, &self.forwards, &self.sessions, &self.shares];
        if desired.listing.is_some() && !self.listing.replace(true) {
            kinds.iter().for_each(|heads| heads.begin_listing());
        }
        // Volumes first: a deployment that mounts one is not applied before it. Forwards before environments:
        // a forward's route outranks an environment's at the same address.
        let volumes = self.volumes.take(&*self.ledger, &desired.volumes).await?;
        let forwards = self.forwards.take(&*self.ledger, &desired.forwards).await?;
        let changed = Changed {
            volumes,
            forwards,
            environments: self.environments.take(&*self.ledger, &desired.deployments).await?,
            preparations: self.preparations.take(&*self.ledger, &desired.preparations).await?,
            sessions: self.sessions.take(&*self.ledger, desired.sessions.as_deref().unwrap_or_default()).await?,
            shares: self.shares.take(&*self.ledger, desired.shares.as_deref().unwrap_or_default()).await?,
        };
        for removed in &desired.removed {
            match removed.kind {
                DesiredKind::Environment => self.environments.unlist(&removed.id),
                DesiredKind::Volume => self.volumes.unlist(&removed.id),
                DesiredKind::Preparation => self.preparations.unlist(&removed.id),
                DesiredKind::Forward => self.forwards.unlist(&removed.id),
                DesiredKind::Session => self.sessions.unlist(&removed.id),
                DesiredKind::Share => self.shares.unlist(&removed.id),
                DesiredKind::LogTail | DesiredKind::Check => {}
            }
        }
        if desired.listing.as_ref().is_some_and(|listing| listing.complete) {
            self.listing.set(false);
            kinds.iter().for_each(|heads| heads.end_listing());
        }
        self.environments.forget(&*self.ledger, Kind::Environment).await?;
        self.volumes.forget(&*self.ledger, Kind::Volume).await?;
        self.preparations.forget(&*self.ledger, Kind::Preparation).await?;
        self.forwards.forget(&*self.ledger, Kind::Forward).await?;
        self.sessions.forget(&*self.ledger, Kind::Session).await?;
        self.shares.forget(&*self.ledger, Kind::Share).await?;
        Ok(changed)
    }

    /// Whether a listing is under way: what it has not named yet keeps what it was.
    pub fn listing(&self) -> bool {
        self.listing.get()
    }

    /// Notes that a volume is gone with its environment, as if it had been asked for.
    pub async fn forget_volume(&self, id: &str) -> Result<(), LedgerError> {
        let Some(head) = self.volumes.get(id) else { return Ok(()) };
        let absent = AbsentVolume { volume_id: id.to_owned(), generation: head.generation };
        let item = DesiredVolume::Absent(absent);
        let fingerprint = fingerprint(&item)?;
        let held = Held { generation: head.generation, fingerprint: fingerprint.clone(), item, names: None };
        write_document(&*self.ledger, Kind::Volume, id, &held).await?;
        let head = Head { present: false, environment_id: None, fingerprint, ..head };
        self.volumes.0.borrow_mut().insert(id.to_owned(), head);
        Ok(())
    }

    pub async fn environment(&self, id: &str) -> Result<Option<DesiredEnvironment>, LedgerError> {
        let held: Option<Held<DesiredEnvironment>> = read_document(&*self.ledger, Kind::Environment, id).await?;
        Ok(held.map(|held| held.item))
    }

    pub async fn volume(&self, id: &str) -> Result<Option<DesiredVolume>, LedgerError> {
        let held: Option<Held<DesiredVolume>> = read_document(&*self.ledger, Kind::Volume, id).await?;
        Ok(held.map(|held| held.item))
    }

    pub async fn forward(&self, id: &str) -> Result<Option<DesiredForward>, LedgerError> {
        let held: Option<Held<DesiredForward>> = read_document(&*self.ledger, Kind::Forward, id).await?;
        Ok(held.map(|held| held.item))
    }

    pub async fn session(&self, id: &str) -> Result<Option<DesiredSession>, LedgerError> {
        let held: Option<Held<DesiredSession>> = read_document(&*self.ledger, Kind::Session, id).await?;
        Ok(held.map(|held| held.item))
    }

    pub async fn share(&self, id: &str) -> Result<Option<DesiredShare>, LedgerError> {
        let held: Option<Held<DesiredShare>> = read_document(&*self.ledger, Kind::Share, id).await?;
        Ok(held.map(|held| held.item))
    }

    pub async fn preparation(&self, id: &str) -> Result<Option<Preparation>, LedgerError> {
        let held: Option<Held<Preparation>> = read_document(&*self.ledger, Kind::Preparation, id).await?;
        Ok(held.map(|held| held.item))
    }
}

#[cfg(test)]
mod tests {
    use telo_agent_protocol::{
        AbsentEnvironment, AbsentForward, KeyCurve, KeyType, Listing, PresentEnvironment, PresentVolume, Protocol,
        Removed, SealingKey, TargetSettings, VolumeAccess,
    };

    use super::*;
    use crate::ledger::MemoryLedger;
    use crate::machine::file_ledger::FileLedger;

    fn volume(generation: u64, size_mib: u64) -> DesiredVolume {
        DesiredVolume::Present(PresentVolume {
            volume_id: "vol_aaaaaaaaaa".into(),
            generation,
            environment_id: "env_aaaaaaaaaa".into(),
            need: None,
            access: VolumeAccess::Shared,
            size_mib,
            offering: None,
            copy: None,
        })
    }

    #[tokio::test]
    async fn only_a_higher_generation_changes_what_is_held_and_absence_removes_nothing() {
        let state = tempfile::tempdir().unwrap();
        let ledger = FileLedger::new(state.path());
        let heads = Heads::load::<DesiredVolume>(&ledger).await.unwrap();
        // Each as a listing of it alone.
        let changed = |items: Vec<DesiredVolume>| {
            let (heads, ledger) = (&heads, &ledger);
            async move {
                heads.begin_listing();
                let changed = !heads.take(ledger, &items).await.unwrap().is_empty();
                heads.end_listing();
                changed
            }
        };
        let relation = || heads.get("vol_aaaaaaaaaa").unwrap().relation;
        assert!(changed(vec![volume(2, 1)]).await);
        assert!(!changed(vec![volume(2, 1)]).await && relation() == Relation::Current);
        // Lower, and equal with another content, change nothing and are told.
        assert!(!changed(vec![volume(1, 9)]).await && relation() == Relation::Ahead);
        assert!(!changed(vec![volume(2, 9)]).await && relation() == Relation::Ahead);
        assert!(!changed(vec![]).await && relation() == Relation::Unlisted);
        assert!(changed(vec![volume(3, 9)]).await && relation() == Relation::Current);
        // What was removed does not come back by a late read, after a restart either.
        let absent = DesiredVolume::Absent(AbsentVolume { volume_id: "vol_aaaaaaaaaa".into(), generation: 5 });
        assert!(changed(vec![absent]).await);
        let heads = Heads::load::<DesiredVolume>(&ledger).await.unwrap();
        assert!(heads.take(&ledger, &[volume(4, 1)]).await.unwrap().is_empty());
        let head = heads.get("vol_aaaaaaaaaa").unwrap();
        assert_eq!((head.generation, head.present, head.relation), (5, false, Relation::Ahead));
    }

    fn answer(volumes: Vec<DesiredVolume>, listing: Option<bool>, removed: &[&str]) -> Desired {
        let removed = removed.iter().map(|id| Removed { kind: DesiredKind::Volume, id: (*id).into() }).collect();
        Desired {
            protocol: Protocol::TeloAgent,
            generation: 1,
            cursor: "1".into(),
            more: listing == Some(false),
            listing: listing.map(|complete| Listing { complete }),
            removed,
            features: Vec::new(),
            control_plane_ca: None,
            control_plane_sealing_key: SealingKey { kty: KeyType::Okp, crv: KeyCurve::X25519, x: "A".repeat(43) },
            release: None,
            settings: TargetSettings { generation: 1, values: serde_json::Map::new(), grants: Vec::new() },
            teardown: None,
            deployments: Vec::new(),
            volumes,
            preparations: Vec::new(),
            log_tails: Vec::new(),
            checks: Vec::new(),
            forwards: Vec::new(),
            session_base_domain: None,
            sessions: None,
            shares: None,
            edge_intermediate: None,
            edge_host: None,
            control_plane_hosts: None,
        }
    }

    fn of(id: &str, generation: u64) -> DesiredVolume {
        match volume(generation, 1) {
            DesiredVolume::Present(volume) => DesiredVolume::Present(PresentVolume { volume_id: id.into(), ..volume }),
            other => other,
        }
    }

    #[tokio::test]
    async fn an_answer_puts_its_volumes_then_its_forwards_in_the_ledger_before_its_environments() {
        let ledger = Rc::new(MemoryLedger::default());
        let holdings = Holdings::load(Rc::clone(&ledger) as Rc<dyn Ledger>).await.unwrap();
        let names = EnvironmentNames {
            project: "acme".into(),
            stage: "production".into(),
            app: "shop".into(),
            label: "shop-production-a1b2c3".into(),
        };
        let environment = PresentEnvironment {
            environment_id: "env_aaaaaaaaaa".into(),
            generation: 1,
            names,
            deployment: None,
            retained: Vec::new(),
            replicas: 1,
            suspended: false,
            routes: Vec::new(),
            hold_seconds: 30,
        };
        let mut desired = answer(vec![of("vol_aaaaaaaaaa", 1)], None, &[]);
        desired.deployments = vec![DesiredEnvironment::Present(environment)];
        let forward = AbsentForward { environment_id: "env_bbbbbbbbbb".into(), generation: 1 };
        desired.forwards = vec![DesiredForward::Absent(forward)];
        holdings.take(&desired).await.unwrap();
        let kinds: Vec<Kind> = ledger.written.borrow().iter().map(|(kind, _)| *kind).collect();
        assert_eq!(kinds, [Kind::Volume, Kind::Forward, Kind::Environment]);
    }

    #[tokio::test]
    async fn a_listing_unlists_what_it_did_not_name_once_it_is_complete_and_a_removal_at_once() {
        let state = tempfile::tempdir().unwrap();
        let holdings = Holdings::load(Rc::new(FileLedger::new(state.path()))).await.unwrap();
        let listed = |id: &str| holdings.volumes.get(id).map(|head| (head.listed, head.relation));
        let (a, b) = ("vol_aaaaaaaaaa", "vol_bbbbbbbbbb");
        holdings.take(&answer(vec![of(a, 1), of(b, 1)], Some(true), &[])).await.unwrap();
        // A listing over two answers: what the first did not name is as it was until the second is done.
        holdings.take(&answer(vec![of(a, 1)], Some(false), &[])).await.unwrap();
        assert!(holdings.listing());
        assert_eq!(listed(b), Some((true, Relation::Current)));
        holdings.take(&answer(Vec::new(), Some(true), &[])).await.unwrap();
        assert_eq!((listed(a), listed(b)), (Some((true, Relation::Current)), Some((false, Relation::Unlisted))));
        // A delta names what changed, and a removal unlists at once; the ledger keeps what it holds.
        holdings.take(&answer(vec![of(b, 2)], None, &[a])).await.unwrap();
        assert_eq!((listed(a), listed(b)), (Some((false, Relation::Unlisted)), Some((true, Relation::Current))));
        assert_eq!(holdings.volumes.get(a).unwrap().generation, 1);
    }

    #[tokio::test]
    async fn a_session_is_held_by_its_generation_and_a_removal_unlists_it() {
        let state = tempfile::tempdir().unwrap();
        let holdings = Holdings::load(Rc::new(FileLedger::new(state.path()))).await.unwrap();
        let session = |generation: u64| -> DesiredSession {
            serde_json::from_value(serde_json::json!({ "state": "absent", "sessionId": "k3x9q2", "generation": generation }))
                .unwrap()
        };
        let mut desired = answer(Vec::new(), None, &[]);
        desired.sessions = Some(vec![session(2)]);
        assert_eq!(holdings.take(&desired).await.unwrap().sessions, ["k3x9q2"]);
        desired.sessions = Some(vec![session(1)]);
        assert!(holdings.take(&desired).await.unwrap().sessions.is_empty());
        let mut removal = answer(Vec::new(), None, &[]);
        removal.removed = vec![Removed { kind: DesiredKind::Session, id: "k3x9q2".into() }];
        holdings.take(&removal).await.unwrap();
        let head = holdings.sessions.get("k3x9q2").unwrap();
        assert_eq!((head.generation, head.listed, head.relation), (2, false, Relation::Unlisted));
        assert!(holdings.session("k3x9q2").await.unwrap().is_some());
    }

    #[tokio::test]
    async fn where_an_absent_environment_went_is_kept_across_a_start() {
        let state = tempfile::tempdir().unwrap();
        let holdings = Holdings::load(Rc::new(FileLedger::new(state.path()))).await.unwrap();
        let absent = AbsentEnvironment {
            environment_id: "env_aaaaaaaaaa".into(),
            generation: 3,
            purge: false,
            moved_to_target_id: Some("tgt_bbbbbbbbbb".into()),
        };
        let mut desired = answer(Vec::new(), None, &[]);
        desired.deployments = vec![DesiredEnvironment::Absent(absent)];
        holdings.take(&desired).await.unwrap();
        let again = Holdings::load(Rc::new(FileLedger::new(state.path()))).await.unwrap();
        assert_eq!(again.environments.get("env_aaaaaaaaaa").unwrap().moved_to.as_deref(), Some("tgt_bbbbbbbbbb"));
    }
}
