//! The one error shape every Telo Cloud, runner and control plane command
//! rejects with. The webview branches on `code`; `message` is for the user.

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CloudError {
    pub code: &'static str,
    pub message: String,
}

impl CloudError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }

    pub fn identity_provider_unreachable(message: impl Into<String>) -> Self {
        Self::new("identity_provider_unreachable", message)
    }

    pub fn api_unreachable(message: impl Into<String>) -> Self {
        Self::new("api_unreachable", message)
    }

    pub fn authorization_denied(message: impl Into<String>) -> Self {
        Self::new("authorization_denied", message)
    }

    /// A silent authorization (`prompt=none`) the user has to take part in.
    pub fn interaction_required(message: impl Into<String>) -> Self {
        Self::new("interaction_required", message)
    }

    pub fn not_signed_in(message: impl Into<String>) -> Self {
        Self::new("not_signed_in", message)
    }

    pub fn authorization_timeout(message: impl Into<String>) -> Self {
        Self::new("authorization_timeout", message)
    }

    pub fn authorization_failed(message: impl Into<String>) -> Self {
        Self::new("authorization_failed", message)
    }

    pub fn invalid_request(message: impl Into<String>) -> Self {
        Self::new("invalid_request", message)
    }

    pub fn credential_store(message: impl Into<String>) -> Self {
        Self::new("credential_store", message)
    }

    pub fn control_plane_unreachable(message: impl Into<String>) -> Self {
        Self::new("control_plane_unreachable", message)
    }

    /// The address answers, but not as a control plane Studio signs in to.
    pub fn not_a_control_plane(message: impl Into<String>) -> Self {
        Self::new("not_a_control_plane", message)
    }

    /// No usable sign-in is held for the control plane.
    pub fn sign_in_required(message: impl Into<String>) -> Self {
        Self::new("sign_in_required", message)
    }

    /// The proof was signed with another key than the sign-in is bound to.
    pub fn key_mismatch(message: impl Into<String>) -> Self {
        Self::new("key_mismatch", message)
    }

    pub fn local_data(message: impl Into<String>) -> Self {
        Self::new("local_data", message)
    }

    /// The editor gave the request up: aborted, or its body cancelled.
    pub fn aborted(message: impl Into<String>) -> Self {
        Self::new("aborted", message)
    }
}
