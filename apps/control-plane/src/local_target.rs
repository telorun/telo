//! The target of the machine the control plane runs on: made once, at the start that names it
//! (`TELO_CONTROL_PLANE_LOCAL_TARGET`), and its agent's enrollment token kept valid in a file while it has no agent,
//! the file emptied once it has one: an empty file says the token is spent, a missing one says nothing.
//! No Node twin.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::json;
use telorun_deploy_protocol::shapes::{TargetGrant, TargetStatus, TargetUpdate};
use telorun_deploy_protocol::{IdKind, TokenKind};

use crate::bounds::{ENROLLMENT_LIFE, LOCAL_ENROLLMENT_EVERY, LOCAL_ENROLLMENT_LEFT};
use crate::certificate_authority::write;
use crate::error::Failure;
use crate::host::Host;
use crate::identity::audit::{audit, Audited};
use crate::identity::caller::{system, Origin};
use crate::identity::tokens::{hash_of_ours, issue_secret, TokenHost};
use crate::model::rows::TargetRow;
use crate::model::targets::set_base_domains;
use crate::random::{new_id, new_own_id};
use crate::store::records::{insert, select_one};
use crate::store::{Store, Tx};
use crate::{in_read, in_write, values};

/// Below the state directory: the one place the machine's agent reads its enrollment token from.
pub fn enrollment_token_file(state_dir: &Path) -> PathBuf {
    state_dir.join("run").join("enrollment-token")
}

/// What making the local target did.
#[derive(Debug, PartialEq, Eq)]
pub enum CreatedLocal {
    Created {
        id: String,
    },
    /// A target is local already; nothing was changed.
    There {
        id: String,
        name: String,
    },
}

/// Makes the machine's own target, unless one is local already: `prepare` granted, the base domain when one is
/// named.
pub async fn create_local(store: &Store, name: &str, base_domain: Option<&str>) -> Result<CreatedLocal, Failure> {
    create_local_hosting_sessions(store, name, base_domain, 0).await
}

/// [`create_local`], taking up to `sessions_max` sessions (`Target.sessions.max`): `telo-studio-server`'s own target.
pub async fn create_local_hosting_sessions(
    store: &Store,
    name: &str,
    base_domain: Option<&str>,
    sessions_max: i64,
) -> Result<CreatedLocal, Failure> {
    in_write!(store, tx => {
        if let Some(row) = local(&tx).await? {
            return Ok(CreatedLocal::There { id: row.id, name: row.name });
        }
        let base_domains: Vec<String> = base_domain.map(str::to_owned).into_iter().collect();
        let grants = [TargetGrant::Prepare];
        let row = TargetRow {
            id: new_id(IdKind::Target)?,
            name: name.to_owned(),
            driver: None,
            settings_json: "{}".to_owned(),
            settings_generation: 1,
            facts_json: None,
            grants_json: serde_json::to_string(&grants)?,
            update_mode: TargetUpdate::Automatic.as_str().to_owned(),
            status: TargetStatus::Unverified.as_str().to_owned(),
            checked_at: None,
            checks_json: None,
            test_requested_at: None,
            allowed_project_ids_json: None,
            default_base_domain: base_domains.first().cloned(),
            desired_revision: 1,
            desired_horizon: 0,
            complete_run: None,
            complete_since: None,
            resend_wanted: false,
            resend_run: None,
            resend_sequence: None,
            local: 1,
            deleted_at: None,
            teardown_purge: None,
            teardown_answered_at: None,
            drain_to_target_id: None,
            drain_started_at: None,
            drain_started_by_json: None,
            drain_attempt_at: None,
            sessions_max,
            version: 1,
            created_at: tx.now,
            updated_at: tx.now,
        };
        if tx.exists("SELECT 1 AS taken FROM targets WHERE name = ?", values![name]).await? {
            return Err(Failure::internal(format!("there is a target {name} already; name the machine's own another")));
        }
        insert(&tx, &row, "").await?;
        set_base_domains(&tx, &row.id, &base_domains).await?;
        crate::model::edge_hosts::ensure(&tx, &row.id).await?;
        let actor = system();
        let mut metadata = json!({ "name": row.name, "baseDomains": base_domains, "grants": grants, "local": true });
        if sessions_max > 0 {
            metadata["sessions"] = json!({ "max": sessions_max });
        }
        let entry =
            Audited { actor: &actor, action: "target.created", target: Some(("target", &row.id)), project: None, metadata };
        audit(&tx, entry, &Origin::default()).await?;
        Ok(CreatedLocal::Created { id: row.id })
    })
}

async fn local(tx: &Tx<'_>) -> Result<Option<TargetRow>, Failure> {
    select_one(tx, "WHERE local = 1", values![]).await
}

/// What the file should hold now.
#[derive(Debug, PartialEq, Eq)]
enum Wanted {
    /// No file: no target is local.
    Nothing,
    /// An empty file: the local target's agent works, so any token kept for it is spent.
    Spent,
    /// The token it holds, which stays good long enough.
    Kept,
    Token(String),
}

/// The local target, and whether its agent works already.
async fn local_standing(tx: &Tx<'_>) -> Result<Option<(TargetRow, bool)>, Failure> {
    let Some(target) = local(tx).await? else { return Ok(None) };
    let working = "SELECT 1 AS found FROM agents WHERE target_id = ? AND first_used_at IS NOT NULL";
    let works = tx.exists(working, values![&target.id]).await?;
    Ok(Some((target, works)))
}

/// Whether the file holds no token, which says the one it held is spent.
fn spent(held: Option<&str>) -> bool {
    held.is_some_and(|text| text.trim().is_empty())
}

/// Whether the token the file holds may still enroll the target's agent for [`LOCAL_ENROLLMENT_LEFT`].
async fn holds_good(tx: &Tx<'_>, target: &TargetRow, tokens: &TokenHost, held: Option<&str>) -> Result<bool, Failure> {
    let Some(hash) = held.and_then(|text| hash_of_ours(text.trim(), TokenKind::Enrollment, &tokens.address)) else {
        return Ok(false);
    };
    let good = "SELECT 1 AS found FROM enrollments WHERE secret_hash = ? AND target_id = ? AND expires_at > ?";
    tx.exists(good, values![&hash, &target.id, tx.now + LOCAL_ENROLLMENT_LEFT]).await
}

/// Whether the file is as it should be: none where no target is local, empty where its agent works, else holding a
/// good token.
async fn settled(tx: &Tx<'_>, tokens: &TokenHost, held: Option<&str>) -> Result<bool, Failure> {
    match local_standing(tx).await? {
        None => Ok(held.is_none()),
        Some((_, true)) => Ok(spent(held)),
        Some((target, false)) => holds_good(tx, &target, tokens, held).await,
    }
}

/// A new token where the one held is not good. Nothing is deleted, so replicas never undo each other.
async fn wanted(tx: &Tx<'_>, tokens: &TokenHost, held: Option<&str>) -> Result<Wanted, Failure> {
    let target = match local_standing(tx).await? {
        None => return Ok(Wanted::Nothing),
        Some((_, true)) if spent(held) => return Ok(Wanted::Kept),
        Some((_, true)) => return Ok(Wanted::Spent),
        Some((target, false)) => target,
    };
    if holds_good(tx, &target, tokens, held).await? {
        return Ok(Wanted::Kept);
    }
    let secret = issue_secret(tx, TokenKind::Enrollment, tokens).await?;
    tx.run(
        "INSERT INTO enrollments (id, target_id, secret_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
        values![new_own_id("enr")?, &target.id, &secret.hash, tx.now, tx.now + ENROLLMENT_LIFE],
    )
    .await?;
    let actor = system();
    let entry = Audited {
        actor: &actor,
        action: "enrollment.created",
        target: Some(("target", &target.id)),
        project: None,
        metadata: json!({ "local": true }),
    };
    audit(tx, entry, &Origin::default()).await?;
    Ok(Wanted::Token(secret.token))
}

fn held(file: &Path) -> io::Result<Option<String>> {
    match std::fs::read_to_string(file) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// Puts the file as it should be, once.
pub async fn keep_enrollment_token(store: &Store, tokens: &TokenHost, state_dir: &Path) -> Result<(), Failure> {
    let file = enrollment_token_file(state_dir);
    let unreadable = |error: io::Error| Failure::internal(format!("{}: {error}", file.display()));
    let text = held(&file).map_err(unreadable)?;
    let current = text.as_deref();
    // Asked in a read first: an idle control plane writes nothing.
    let wanted = if in_read!(store, tx => settled(&tx, tokens, current).await)? {
        Wanted::Kept
    } else {
        in_write!(store, tx => wanted(&tx, tokens, current).await)?
    };
    match wanted {
        Wanted::Kept => Ok(()),
        Wanted::Nothing if text.is_none() => Ok(()),
        Wanted::Nothing => match std::fs::remove_file(&file) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(unreadable(error)),
            _ => Ok(()),
        },
        Wanted::Spent => write(&file, b"", 0o600).map_err(unreadable),
        Wanted::Token(token) => write(&file, format!("{token}\n").as_bytes(), 0o600).map_err(unreadable),
    }
}

/// At start and then every [`LOCAL_ENROLLMENT_EVERY`], until it is dropped.
pub async fn keep_enrollment(host: Arc<Host>) {
    loop {
        if let Err(failure) = keep_enrollment_token(&host.store, &host.tokens, &host.state_dir).await {
            tracing::error!(error = %failure, "the local agent's enrollment token cannot be kept");
        }
        tokio::time::sleep(LOCAL_ENROLLMENT_EVERY).await;
    }
}
