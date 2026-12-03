use crate::generated::shapes::Deployment;

/// A deployment is over exactly when it says when; a status a client does not know decides nothing.
pub fn is_finished(deployment: &Deployment) -> bool {
    deployment.finished_at.is_some()
}
