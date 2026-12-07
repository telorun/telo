//! The RoleBinding `agent` the agent puts in each namespace it makes: its own ServiceAccount bound to the ClusterRole
//! `kubernetes.namespaceRole` (`<helm release>-namespace`, which the chart ships and never binds), so the agent holds
//! what it does inside a namespace only in its own namespaces. A namespace is set up in order: made under
//! `restricted`, this binding, then its watches. A refusal (403) in one of its own namespaces puts the binding there
//! again. No Node twin.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::rc::Rc;

use serde_json::{json, Value};
use tokio::time::Instant;

use super::api::{ApiError, Cluster, Resource};
use super::MACHINE_LABEL;
use crate::bounds::CLUSTER_BINDING_REPAIR_PAUSE;

/// The RoleBinding's name, in every namespace the agent makes.
pub const BINDING: &str = "agent";
const ACCOUNT_PREFIX: &str = "system:serviceaccount:";

/// The agent's own ServiceAccount.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Subject {
    pub namespace: String,
    pub name: String,
}

/// The ServiceAccount the agent's requests are made as, as the API server says.
pub async fn subject(cluster: &Cluster) -> Result<Subject, String> {
    let review = json!({ "apiVersion": "authentication.k8s.io/v1", "kind": "SelfSubjectReview" });
    let answer = cluster.post("/apis/authentication.k8s.io/v1/selfsubjectreviews", &review).await;
    let answer = answer.map_err(|error| format!("who the agent's account is cannot be asked: {}", error.why()))?;
    let user = answer["status"]["userInfo"]["username"].as_str().unwrap_or_default();
    let account = user.strip_prefix(ACCOUNT_PREFIX).and_then(|account| account.split_once(':'));
    match account {
        Some((namespace, name)) if !namespace.is_empty() && !name.is_empty() => {
            Ok(Subject { namespace: namespace.to_owned(), name: name.to_owned() })
        }
        _ => Err(format!("the agent runs as {user:?}, which is no ServiceAccount: it binds its namespaces' role to its own")),
    }
}

/// The RoleBinding `agent` of `namespace`.
pub fn role_binding(namespace: &str, subject: &Subject, role: &str, machine: Option<&str>) -> Value {
    let mut binding = json!({
        "apiVersion": "rbac.authorization.k8s.io/v1", "kind": "RoleBinding",
        "metadata": { "name": BINDING, "namespace": namespace },
        "roleRef": { "apiGroup": "rbac.authorization.k8s.io", "kind": "ClusterRole", "name": role },
        "subjects": [{ "kind": "ServiceAccount", "name": subject.name, "namespace": subject.namespace }],
    });
    if let Some(machine) = machine {
        binding["metadata"]["labels"] = json!({ MACHINE_LABEL: machine });
    }
    binding
}

pub struct Bindings {
    cluster: Rc<Cluster>,
    subject: Subject,
    role: String,
    machine: Option<String>,
    owns: Box<dyn Fn(&str) -> bool>,
    /// When a refusal last put the binding in each namespace.
    repaired: RefCell<BTreeMap<String, Instant>>,
}

impl Bindings {
    /// `owns` tells the agent's own namespaces, the only ones a refusal is repaired in.
    pub fn new(
        cluster: Rc<Cluster>,
        subject: Subject,
        role: &str,
        machine: Option<&str>,
        owns: impl Fn(&str) -> bool + 'static,
    ) -> Rc<Self> {
        Rc::new(Self {
            cluster,
            subject,
            role: role.to_owned(),
            machine: machine.map(str::to_owned),
            owns: Box::new(owns),
            repaired: RefCell::default(),
        })
    }

    pub fn subject(&self) -> &Subject {
        &self.subject
    }

    pub fn role(&self) -> &str {
        &self.role
    }

    pub fn owns(&self, namespace: &str) -> bool {
        (self.owns)(namespace)
    }

    fn binding(&self, namespace: &str) -> Value {
        role_binding(namespace, &self.subject, &self.role, self.machine.as_deref())
    }

    /// Puts the binding where it is not as it is to be. It is read first, so a namespace set up before is written
    /// nothing; one the agent may not read in yet is one it is not bound in.
    pub async fn ensure(&self, namespace: &str) -> Result<(), ApiError> {
        let wanted = self.binding(namespace);
        match self.cluster.read(&Resource::role_bindings(), Some(namespace), BINDING).await {
            Ok(Some(there)) if there["roleRef"] == wanted["roleRef"] && there["subjects"] == wanted["subjects"] => Ok(()),
            Ok(_) => self.apply(namespace).await,
            Err(error) if error.is_forbidden() => self.apply(namespace).await,
            Err(error) => Err(error),
        }
    }

    /// Puts the binding, as after its namespace was made.
    pub async fn apply(&self, namespace: &str) -> Result<(), ApiError> {
        match self.cluster.apply(&Resource::role_bindings(), &self.binding(namespace)).await {
            Ok(_) => Ok(()),
            Err(ApiError::Answered { status: 422, reason, message }) => {
                Err(self.bound_elsewhere(namespace, reason, message).await)
            }
            Err(error) => Err(error),
        }
    }

    /// A binding the API server refused to change: where it binds another role, a binding's role never changes, so
    /// the agent was installed under another Helm release name, whose namespace role it binds.
    async fn bound_elsewhere(&self, namespace: &str, reason: String, message: String) -> ApiError {
        let there = self.cluster.read(&Resource::role_bindings(), Some(namespace), BINDING).await;
        let bound = there.ok().flatten().and_then(|there| there["roleRef"]["name"].as_str().map(str::to_owned));
        let message = match bound.filter(|bound| *bound != self.role) {
            Some(bound) => format!(
                "the RoleBinding {BINDING} of {namespace} binds ClusterRole {bound}, not {}, and the role a binding binds \
                 never changes: the agent was installed under another Helm release name before. Install the chart under \
                 the release name it was first installed with — it stays the same for the life of the install ({message})",
                self.role
            ),
            None => message,
        };
        ApiError::Answered { status: 422, reason, message }
    }

    /// The agent was refused in `namespace`: where it is one of its own, its binding is put again, at most once
    /// each `CLUSTER_BINDING_REPAIR_PAUSE`, so a refusal the binding does not cure writes nothing in a loop. Whether
    /// it was, so that what was refused is tried again.
    pub async fn repair(&self, namespace: &str) -> bool {
        if !self.owns(namespace) {
            return false;
        }
        let recent = self.repaired.borrow().get(namespace).is_some_and(|at| at.elapsed() < CLUSTER_BINDING_REPAIR_PAUSE);
        if recent {
            return false;
        }
        self.repaired.borrow_mut().insert(namespace.to_owned(), Instant::now());
        match self.apply(namespace).await {
            Ok(()) => {
                tracing::warn!(namespace, "the agent was refused in a namespace of its own: its RoleBinding is put there again");
                true
            }
            Err(error) => {
                tracing::warn!(namespace, why = error.why(), "the agent's RoleBinding cannot be put again");
                false
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::fake_cluster::FakeCluster;
    use super::*;

    #[tokio::test]
    async fn a_binding_of_another_release_s_role_says_the_release_name_is_the_install_s_for_life() {
        let fake = FakeCluster::start().await;
        let cluster = fake.cluster();
        fake.put(&Resource::namespaces(), None, json!({ "metadata": { "name": "telo-state" } }));
        let subject = Subject { namespace: "telo-agent".into(), name: "telo-agent".into() };
        let before = Bindings::new(Rc::clone(&cluster), subject.clone(), "telo-agent-namespace", Some("m1"), |_| true);
        before.apply("telo-state").await.unwrap();
        let again = Bindings::new(Rc::clone(&cluster), subject, "acme-agent-namespace", Some("m1"), |_| true);
        let refused = again.ensure("telo-state").await.unwrap_err();
        assert_eq!(refused.status(), Some(422));
        let said = refused.why();
        assert!(
            said.starts_with(
                "the API server answered 422: the RoleBinding agent of telo-state binds ClusterRole telo-agent-namespace, \
                 not acme-agent-namespace, and the role a binding binds never changes: the agent was installed under \
                 another Helm release name before. Install the chart under the release name it was first installed with"
            ),
            "{said}"
        );
    }

    #[tokio::test]
    async fn the_agent_binds_its_role_to_its_own_service_account_and_runs_as_nothing_else() {
        let fake = FakeCluster::start().await;
        let cluster = fake.cluster();
        let subject = subject(&cluster).await.unwrap();
        assert_eq!(subject, Subject { namespace: "telo-agent".into(), name: "telo-agent".into() });
        fake.set_user("kubernetes-admin");
        let refused = super::subject(&cluster).await.unwrap_err();
        assert_eq!(refused, "the agent runs as \"kubernetes-admin\", which is no ServiceAccount: it binds its namespaces' role to its own");
    }
}
