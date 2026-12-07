//! A session on this computer: its front (the session supervisor) as a contained child on loopback ports the
//! machine gives it, owning the session's processes itself, on the session's storage on the machine's own files.
//! It runs no slots and no session containers. No Node twin.

use std::path::PathBuf;
use std::rc::Rc;

use super::children::{end_of, Started};
use super::HostInstances;
use crate::bounds::PROXY_GRACE;
use crate::files::{blocking, private_directory, remove_tree, write_private};
use crate::instants::now;
use crate::machine::instances::{Done, End, EngineError, SeenState, SessionUnitSpec, SessionUnits};
use crate::machine::ports::LOOPBACK;
use crate::machine::subnets::Subnet;

impl HostInstances {
    fn front_directory(&self, id: &str) -> PathBuf {
        self.host.state.join("host").join("sessions").join(id)
    }

    /// The sessions there are records of.
    pub(super) fn recorded_sessions(&self) -> Vec<String> {
        let ids = super::list_names(&self.host.state.join("host").join("sessions"));
        ids.into_iter().filter(|id| self.front_directory(id).join("front.json").is_file()).collect()
    }

    async fn start_front(&self, spec: &SessionUnitSpec) -> Result<(), EngineError> {
        if self.host.fronts.runs(&spec.id) {
            return Ok(());
        }
        let directory = self.front_directory(&spec.id);
        let workspace = spec.storage.join("workspace");
        let arguments = vec!["supervisor".to_owned(), "front".to_owned(), "--workspace".to_owned(), workspace.display().to_string()];
        let record = serde_json::to_vec(&serde_json::json!({ "supervisor": spec.supervisor, "arguments": arguments }))
            .map_err(|error| EngineError::Refused(error.to_string()))?;
        let made = directory.clone();
        blocking(move || {
            remove_tree(&made)?;
            private_directory(&made)?;
            write_private(&made.join("front.json"), &record)?;
            std::fs::write(made.join("started"), b"")
        })
        .await
        .map_err(|error| EngineError::Unavailable(format!("a session's files cannot be written: {error}")))?;
        let started = Started { program: &spec.supervisor, arguments: &arguments, environment: &spec.environment, directory: &workspace };
        let ended = self.ended.borrow().clone();
        let id = spec.id.clone();
        self.host.fronts.start(&spec.id, started, &directory, Rc::new(move || {
            if let Some(ended) = &ended {
                ended(&id);
            }
        }))
    }

    fn seen_front(&self, id: &str) -> Option<SeenState> {
        let directory = self.front_directory(id);
        if self.host.fronts.runs(id) {
            return Some(SeenState::Running);
        }
        if !directory.join("front.json").is_file() {
            return None;
        }
        Some(SeenState::Ended(end_of(&directory).unwrap_or(End {
            at: now(),
            code: None,
            signal: None,
            reason: telo_agent_protocol::ExitReason::Unknown,
        })))
    }

    async fn stop_front(&self, id: &str) -> Result<(), EngineError> {
        // Its runs end with their own grace, which the front gives them as it is asked to end.
        self.host.fronts.stop(id, PROXY_GRACE).await?;
        self.host.fronts.forget(id).await?;
        let directory = self.front_directory(id);
        blocking(move || remove_tree(&directory)).await.map_err(|error| EngineError::Unavailable(error.to_string()))
    }
}

/// A session on loopback has no range: loopback is its whole network.
fn loopback() -> Subnet {
    Subnet::new(LOOPBACK, 32).unwrap_or_else(|_| unreachable!("32 bits are an IPv4 range"))
}

impl SessionUnits for HostInstances {
    fn start<'a>(&'a self, spec: &'a SessionUnitSpec) -> Done<'a, ()> {
        Box::pin(self.start_front(spec))
    }

    fn seen<'a>(&'a self, id: &'a str) -> Done<'a, Option<SeenState>> {
        Box::pin(std::future::ready(Ok(self.seen_front(id))))
    }

    fn stop<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(self.stop_front(id))
    }

    fn all(&self) -> Done<'_, Vec<(String, Subnet)>> {
        Box::pin(std::future::ready(Ok(self.recorded_sessions().into_iter().map(|id| (id, loopback())).collect())))
    }

    fn runtime_inside<'a>(&'a self, runtime: &'a str) -> Done<'a, String> {
        // The front runs on the machine's own files: a release is where it is kept.
        Box::pin(std::future::ready(Ok(runtime.to_owned())))
    }

    fn runtime_arguments(&self, runtime: &str) -> Vec<String> {
        self.host.telo.arguments_for(runtime).to_vec()
    }
}
