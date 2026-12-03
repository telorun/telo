//! Every machine but the control plane's own, torn down before `uninstall` removes this one: each target's agent
//! is asked to remove everything, and waited for by one rule. No Node twin.

use std::time::Duration;

use serde_json::json;

use crate::bounds::{TEARDOWN_SILENCE, TEARDOWN_WAIT};
use crate::error::Failure;
use crate::identity::audit::{audit, Audited};
use crate::identity::caller::{system, Origin};
use crate::model::targets::ask_teardown;
use crate::store::Store;
use crate::{in_read, in_write, values};

/// A machine other than this one, as `uninstall` names it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Other {
    pub id: String,
    pub name: String,
    /// When its agent was heard from last; `None` for one that never enrolled.
    pub seen_at: Option<i64>,
}

/// How a machine ended a teardown it was asked for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Answer {
    pub name: String,
    /// It said it removed everything.
    pub removed: bool,
}

const OTHERS: &str = "SELECT t.id, t.name, a.last_seen_at, a.enrolled_at, t.deleted_at, t.teardown_answered_at \
                      FROM targets t LEFT JOIN agents a ON a.target_id = t.id WHERE t.local = 0 ORDER BY t.name";

/// Every target but the local one, deleted ones included: each is a machine.
pub async fn others(store: &Store) -> Result<Vec<Other>, Failure> {
    in_read!(store, tx => {
        let mut others = Vec::new();
        for mut row in tx.all(OTHERS, values![]).await? {
            let (last, enrolled): (Option<i64>, Option<i64>) = (row.take("last_seen_at")?, row.take("enrolled_at")?);
            others.push(Other { id: row.take("id")?, name: row.take("name")?, seen_at: last.or(enrolled) });
        }
        Ok(others)
    })
}

/// Asks every other machine to tear down; a deleted target's is already asked with its volumes.
pub async fn ask(store: &Store, purge: bool) -> Result<Vec<Other>, Failure> {
    in_write!(store, tx => {
        let rows = tx.all(OTHERS, values![]).await?;
        let mut asked = Vec::new();
        for mut row in rows {
            let (id, name): (String, String) = (row.take("id")?, row.take("name")?);
            let (last, enrolled): (Option<i64>, Option<i64>) = (row.take("last_seen_at")?, row.take("enrolled_at")?);
            if row.take::<Option<i64>>("deleted_at")?.is_none() {
                ask_teardown(&tx, &id, Some(purge)).await?;
            }
            asked.push(Other { id, name, seen_at: last.or(enrolled) });
        }
        let actor = system();
        let metadata = json!({ "purge": purge, "targets": asked.iter().map(|other| &other.name).collect::<Vec<_>>() });
        let entry = Audited { actor: &actor, action: "target.teardown_asked", target: None, project: None, metadata };
        audit(&tx, entry, &Origin::default()).await?;
        Ok(asked)
    })
}

/// Waits until every machine asked said it removed everything, or each that did not has been silent for
/// `TEARDOWN_SILENCE`, or `TEARDOWN_WAIT` passed, looking every `pause`; without `purge` the targets are then
/// asked for nothing again, so a control plane installed again over the kept store wants what it wanted before.
pub async fn settle(store: &Store, asked: &[Other], purge: bool, pause: Duration) -> Result<Vec<Answer>, Failure> {
    let began = store.now();
    loop {
        let (answers, waiting) = in_read!(store, tx => {
            let (mut answers, mut waiting) = (Vec::new(), false);
            for other in asked {
                let sql = "SELECT t.teardown_answered_at, a.last_seen_at, a.enrolled_at FROM targets t \
                           LEFT JOIN agents a ON a.target_id = t.id WHERE t.id = ?";
                let removed = match tx.get(sql, values![&other.id]).await? {
                    // A deleted target goes in the transaction that learned it was torn down.
                    None => true,
                    Some(mut row) => {
                        let answered: Option<i64> = row.take("teardown_answered_at")?;
                        let (last, enrolled): (Option<i64>, Option<i64>) =
                            (row.take("last_seen_at")?, row.take("enrolled_at")?);
                        let silent = last.or(enrolled).is_none_or(|seen| tx.now - seen >= TEARDOWN_SILENCE);
                        waiting |= answered.is_none() && !silent;
                        answered.is_some()
                    }
                };
                answers.push(Answer { name: other.name.clone(), removed });
            }
            Ok((answers, waiting))
        })?;
        if !waiting || store.now() - began >= TEARDOWN_WAIT {
            if !purge {
                forget(store, asked).await?;
            }
            return Ok(answers);
        }
        tokio::time::sleep(pause).await;
    }
}

async fn forget(store: &Store, asked: &[Other]) -> Result<(), Failure> {
    in_write!(store, tx => {
        for other in asked {
            let sql = "SELECT 1 AS found FROM targets WHERE id = ? AND deleted_at IS NULL";
            if tx.exists(sql, values![&other.id]).await? {
                ask_teardown(&tx, &other.id, None).await?;
            }
        }
        Ok(())
    })
}

/// What is run on a machine that did not answer, once it is on.
pub fn command_for(purge: bool) -> String {
    let purge = if purge { " --purge" } else { "" };
    format!(
        "sudo docker start telo-deploy-agent && sudo docker exec telo-deploy-agent /telo-deploy-agent teardown --yes{purge}"
    )
}
