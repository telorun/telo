//! Who a credential stands for. No Node twin.

use telorun_deploy_protocol::shapes::{Principal, PrincipalType, Role};

#[derive(Debug, Clone)]
pub struct Caller {
    pub token_id: String,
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
