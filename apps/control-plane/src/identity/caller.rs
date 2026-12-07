//! Who a credential stands for. No Node twin.

use telorun_deploy_protocol::shapes::{Principal, PrincipalType, Role};

use super::{refresh_grants, tokens};
use crate::error::Failure;
use crate::store::Tx;

/// What a caller's credential is: a deploy token, or an account's sign-in (its refresh grant).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Credential {
    Token,
    SignIn,
}

#[derive(Debug, Clone)]
pub struct Caller {
    /// The deploy token's id, or the sign-in's refresh grant's.
    pub token_id: String,
    pub credential: Credential,
    pub principal: Principal,
    pub role: Role,
    /// The only projects reached; `None` for no such limit.
    pub projects: Option<Vec<String>>,
    /// The only stages in which it may do more than a viewer; `None` for no such limit.
    pub stages: Option<Vec<String>>,
    pub expires_at: Option<i64>,
}

impl Caller {
    pub fn reaches(&self, project: &str) -> bool {
        self.projects.as_ref().is_none_or(|projects| projects.iter().any(|id| id == project))
    }
}

/// Where a request came from, as the audit log says it.
#[derive(Debug, Clone, Default)]
pub struct Origin {
    pub client_address: Option<String>,
    pub user_agent: Option<String>,
}

/// What the host does by itself.
pub fn system() -> Principal {
    Principal { r#type: PrincipalType::System, id: "control-plane".to_owned(), name: None }
}

/// Whether a caller's credential still works, inside the transaction it is about to decide: a sign-in's grant must
/// live and its account still have a grant.
pub async fn still_works(tx: &Tx<'_>, credential: Credential, id: &str) -> Result<bool, Failure> {
    match credential {
        Credential::Token => tokens::is_living(tx, id).await,
        Credential::SignIn => refresh_grants::grant_of_sign_in(tx, id).await.map(|grant| grant.is_some()),
    }
}
