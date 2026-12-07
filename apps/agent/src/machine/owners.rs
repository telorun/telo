//! The users workloads run as. Each workload — an environment, a preparation — has one uid, and the gid of
//! the same number, from the range its machine's driver names, for as long as anything of it is there; the
//! ledger keeps who has which. No Node twin.

use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use telo_agent_protocol::DesiredVolume;

use super::instances::EngineError;
use super::Machine;
use crate::files::blocking;
use crate::instants::now;
use crate::ledger::{read_document, write_document, Kind, LedgerError};

/// The uids of Telo's workloads: 0x70000000 and the 65 535 after it, which systemd's table of uid ranges
/// (`UIDS-GIDS.md`) gives to nobody — above the containers' ranges, which end at 1879048191, and below the
/// foreign range, which begins at 2147352576.
pub const TELO_UIDS: UidRange = UidRange { first: 1_879_048_192, count: 65_536 };

/// The ledger's one document of them.
pub const OWNERS_DOCUMENT: &str = "machine";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UidRange {
    pub first: u32,
    pub count: u32,
}

impl UidRange {
    pub fn last(&self) -> u32 {
        self.first.saturating_add(self.count.saturating_sub(1))
    }

    pub fn holds(&self, uid: u32) -> bool {
        uid >= self.first && uid <= self.last()
    }

    fn all(&self) -> impl Iterator<Item = u32> {
        self.first..=self.last()
    }
}

/// What a workload is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Workload {
    Environment,
    Preparation,
    Session,
}

impl Workload {
    fn as_str(self) -> &'static str {
        match self {
            Self::Environment => "environment",
            Self::Preparation => "preparation",
            Self::Session => "session",
        }
    }
}

/// What a workload's uid is kept under: its kind and its id.
pub fn key(workload: Workload, id: &str) -> String {
    format!("{}:{id}", workload.as_str())
}

/// The workload a key names.
pub fn workload_of(key: &str) -> Option<(Workload, &str)> {
    let (kind, id) = key.split_once(':')?;
    let workload = [Workload::Environment, Workload::Preparation, Workload::Session].into_iter().find(|of| of.as_str() == kind)?;
    Some((workload, id))
}

/// What of the uids the machine names otherwise: its users, its groups, and the subordinate ranges handed to
/// its users.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Taken {
    users: BTreeSet<u32>,
    groups: BTreeSet<u32>,
    /// `(first, count)`.
    subordinate: Vec<(u32, u32)>,
}

impl Taken {
    /// The user database and the subordinate ranges under `etc`; a file that is not there names nothing.
    pub fn read(etc: &Path) -> io::Result<Self> {
        let read = |name: &str| match std::fs::read_to_string(etc.join(name)) {
            Ok(text) => Ok(text),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(String::new()),
            Err(error) => Err(error),
        };
        Ok(Self::of(&read("passwd")?, &read("group")?, &read("subuid")?, &read("subgid")?))
    }

    pub fn of(passwd: &str, group: &str, subuid: &str, subgid: &str) -> Self {
        let third = |text: &str| -> BTreeSet<u32> {
            text.lines().filter_map(|line| line.split(':').nth(2)?.trim().parse().ok()).collect()
        };
        let ranges = |text: &str| -> Vec<(u32, u32)> {
            let range = |line: &str| {
                let mut fields = line.split(':').skip(1);
                Some((fields.next()?.trim().parse().ok()?, fields.next()?.trim().parse().ok()?))
            };
            text.lines().filter_map(range).collect()
        };
        let mut subordinate = ranges(subuid);
        subordinate.extend(ranges(subgid));
        Self { users: third(passwd), groups: third(group), subordinate }
    }

    fn of_database(&self, uid: u32) -> bool {
        self.users.contains(&uid) || self.groups.contains(&uid)
    }

    fn subordinate(&self, uid: u32) -> bool {
        self.subordinate.iter().any(|(first, count)| uid >= *first && u64::from(uid) < u64::from(*first) + u64::from(*count))
    }

    pub fn covers(&self, uid: u32) -> bool {
        self.of_database(uid) || self.subordinate(uid)
    }
}

/// A uid let go, and when.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Released {
    pub uid: u32,
    pub at: i64,
}

/// Who has which uid.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Owners {
    held: BTreeMap<String, u32>,
    /// Let go, the earliest first.
    released: Vec<Released>,
}

impl Owners {
    pub fn of(&self, key: &str) -> Option<u32> {
        self.held.get(key).copied()
    }

    pub fn keys(&self) -> Vec<String> {
        self.held.keys().cloned().collect()
    }

    /// The uid of `key`: the one it has; else `kept`, the owner of what is left of it from before, where that
    /// is free; else one never given; else the one let go longest ago that is free.
    pub fn give(&mut self, key: &str, range: UidRange, taken: &Taken, kept: Option<u32>) -> Result<u32, String> {
        if let Some(uid) = self.of(key) {
            return Ok(uid);
        }
        let holders: BTreeSet<u32> = self.held.values().copied().collect();
        let free = |uid: u32| range.holds(uid) && !holders.contains(&uid) && !taken.covers(uid);
        let released: BTreeSet<u32> = self.released.iter().map(|of| of.uid).collect();
        let given = kept
            .filter(|uid| free(*uid))
            .or_else(|| range.all().find(|uid| free(*uid) && !released.contains(uid)))
            .or_else(|| self.released.iter().map(|of| of.uid).find(|uid| free(*uid)));
        let Some(uid) = given else { return Err(self.full(range, taken)) };
        self.released.retain(|of| of.uid != uid);
        self.held.insert(key.to_owned(), uid);
        Ok(uid)
    }

    /// Lets go of what `key` has.
    pub fn release(&mut self, key: &str, at: i64) -> Option<u32> {
        let uid = self.held.remove(key)?;
        self.released.retain(|of| of.uid != uid);
        self.released.push(Released { uid, at });
        Some(uid)
    }

    /// Why none is left: what holds each of the range.
    fn full(&self, range: UidRange, taken: &Taken) -> String {
        let held = self.held.values().filter(|uid| range.holds(**uid)).count();
        let database = range.all().filter(|uid| taken.of_database(*uid)).count();
        let subordinate = range.all().filter(|uid| !taken.of_database(*uid) && taken.subordinate(*uid)).count();
        format!(
            "every one of the {} uids from {} is taken: {held} by workloads here, {database} by the user database \
             (/etc/passwd, /etc/group) and {subordinate} by subordinate ranges (/etc/subuid, /etc/subgid)",
            range.count, range.first
        )
    }
}

/// Where the machine's user database is.
const ETC: &str = "/etc";

fn unavailable(why: impl std::fmt::Display) -> EngineError {
    EngineError::Unavailable(why.to_string())
}

impl Machine {
    /// The uid a workload runs as, given to it the first time it is asked for and kept in the ledger before
    /// it is answered; this program's own where the driver names no range.
    pub(crate) async fn owner(&self, workload: Workload, id: &str) -> Result<u32, EngineError> {
        let Some(range) = self.instances.uids() else { return Ok(crate::platform::effective_user()) };
        let key = key(workload, id);
        if let Some(uid) = self.owners.borrow().of(&key) {
            return Ok(uid);
        }
        let turn = self.owner_turn.lock().await;
        if let Some(uid) = self.owners.borrow().of(&key) {
            return Ok(uid);
        }
        let kept = match workload {
            Workload::Environment => self.kept_owner(id).await,
            Workload::Session => self.kept_session_owner(id).await,
            Workload::Preparation => None,
        };
        let taken = blocking(|| Taken::read(Path::new(ETC))).await.map_err(unavailable)?;
        let mut owners = self.owners.borrow().clone();
        let uid = owners.give(&key, range, &taken, kept).map_err(EngineError::Refused)?;
        let holdings = self.holdings()?;
        write_document(holdings.ledger(), Kind::Owners, OWNERS_DOCUMENT, &owners).await.map_err(unavailable)?;
        *self.owners.borrow_mut() = owners;
        drop(turn);
        Ok(uid)
    }

    /// The uid of the environment a volume belongs to.
    pub(crate) async fn volume_owner(&self, volume_id: &str) -> Result<u32, EngineError> {
        let holdings = self.holdings()?;
        match holdings.volume(volume_id).await.map_err(unavailable)? {
            Some(DesiredVolume::Present(volume)) => self.owner(Workload::Environment, &volume.environment_id).await,
            _ => Err(EngineError::Refused(format!("{volume_id} is no volume of this target"))),
        }
    }

    /// The owner of what is left of an environment from before the ledger kept its uid: a volume of it, kept
    /// through a teardown.
    async fn kept_owner(&self, environment_id: &str) -> Option<u32> {
        let holdings = self.holdings().ok()?;
        let of_it = holdings.volumes.all().into_iter();
        let of_it = of_it.filter(|(_, head)| head.present && head.environment_id.as_deref() == Some(environment_id));
        let paths: Vec<PathBuf> = of_it.map(|(id, _)| self.volumes.path(&id)).collect();
        let found = blocking(move || {
            let owner = |path: &PathBuf| std::fs::symlink_metadata(path).ok().filter(|found| found.is_dir());
            Ok(paths.iter().find_map(|path| owner(path).map(|found| crate::platform::owner_of(&found).0)))
        });
        found.await.ok().flatten()
    }

    pub(super) async fn load_owners(&self) -> Result<(), LedgerError> {
        let holdings = self.holdings().map_err(|error| LedgerError(error.why().to_owned()))?;
        let owners: Option<Owners> = read_document(holdings.ledger(), Kind::Owners, OWNERS_DOCUMENT).await?;
        *self.owners.borrow_mut() = owners.unwrap_or_default();
        Ok(())
    }

    /// Lets go of the uid of each workload nothing is left of: no item names it, no volume of it is held, and
    /// none of its instances is there.
    pub(super) async fn release_owners(&self) -> Result<(), EngineError> {
        let keys = self.owners.borrow().keys();
        if keys.is_empty() {
            return Ok(());
        }
        let holdings = self.holdings()?;
        let ledger = holdings.ledger();
        let seen = self.instances.seen(None).await?;
        let runs = ledger.ids(Kind::Run).await.map_err(unavailable)?;
        let preparations = ledger.ids(Kind::Preparation).await.map_err(unavailable)?;
        let volumes = holdings.volumes.all();
        let sessions = self.session_ids().await?;
        for key in keys {
            let Some((workload, id)) = workload_of(&key) else { continue };
            let held = match workload {
                Workload::Environment => {
                    holdings.environments.get(id).is_some()
                        || runs.iter().any(|run| run == id)
                        || volumes.iter().any(|(_, head)| head.environment_id.as_deref() == Some(id))
                        || seen.iter().any(|instance| instance.environment_id == id)
                }
                Workload::Preparation => {
                    preparations.iter().any(|preparation| preparation == id)
                        || self.preparation_subnets.borrow().contains_key(id)
                }
                Workload::Session => {
                    holdings.sessions.get(id).is_some_and(|head| head.present) || sessions.contains(id)
                }
            };
            if held {
                continue;
            }
            self.instances.released(workload, id).await?;
            let turn = self.owner_turn.lock().await;
            let mut owners = self.owners.borrow().clone();
            owners.release(&key, now());
            write_document(ledger, Kind::Owners, OWNERS_DOCUMENT, &owners).await.map_err(unavailable)?;
            *self.owners.borrow_mut() = owners;
            drop(turn);
        }
        Ok(())
    }

    /// Why there is no uid for another workload, where there is none.
    pub(super) async fn uids_left(&self) -> Option<String> {
        let range = self.instances.uids()?;
        match blocking(|| Taken::read(Path::new(ETC))).await {
            Ok(taken) => self.owners.borrow().clone().give("check:", range, &taken, None).err(),
            Err(error) => Some(format!("the user database cannot be read: {error}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RANGE: UidRange = UidRange { first: 100, count: 4 };

    #[test]
    fn a_workload_keeps_its_uid_and_one_let_go_is_given_again_last_the_earliest_first() {
        let mut owners = Owners::default();
        let none = Taken::default();
        let a = owners.give("environment:a", RANGE, &none, None).unwrap();
        assert_eq!(a, 100);
        assert_eq!(owners.give("environment:a", RANGE, &none, None).unwrap(), 100);
        assert_eq!(owners.give("environment:b", RANGE, &none, None).unwrap(), 101);
        owners.release("environment:b", 1);
        owners.release("environment:a", 2);
        // Never given first, then let go longest ago.
        assert_eq!(owners.give("preparation:c", RANGE, &none, None).unwrap(), 102);
        assert_eq!(owners.give("preparation:d", RANGE, &none, None).unwrap(), 103);
        assert_eq!(owners.give("environment:e", RANGE, &none, None).unwrap(), 101);
        assert_eq!(owners.give("environment:f", RANGE, &none, None).unwrap(), 100);
        let full = owners.give("environment:g", RANGE, &none, None).unwrap_err();
        assert!(full.contains("4 by workloads here"), "{full}");
    }

    #[test]
    fn what_the_machine_names_is_skipped_and_a_kept_owner_is_taken_where_free() {
        let taken = Taken::of("ana:x:100:100::/home/ana:/bin/sh\n", "staff:x:101:\n", "ana:102:1\n", "");
        let mut owners = Owners::default();
        assert_eq!(owners.give("environment:a", RANGE, &taken, None).unwrap(), 103);
        let full = owners.give("environment:b", RANGE, &taken, None).unwrap_err();
        assert!(full.contains("2 by the user database") && full.contains("1 by subordinate ranges"), "{full}");
        let mut owners = Owners::default();
        assert_eq!(owners.give("environment:a", RANGE, &Taken::default(), Some(102)).unwrap(), 102);
        // Held already, or outside the range: another.
        assert_eq!(owners.give("environment:b", RANGE, &Taken::default(), Some(102)).unwrap(), 100);
        assert_eq!(owners.give("environment:c", RANGE, &Taken::default(), Some(7)).unwrap(), 101);
        assert_eq!(workload_of(&key(Workload::Preparation, "p_1")), Some((Workload::Preparation, "p_1")));
    }
}
