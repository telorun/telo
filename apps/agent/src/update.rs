//! The agent's move to the control plane's release: verified by Telo's signature before anything of it is
//! run, never backwards, and begun beside this one, which goes on until the other has reached the control
//! plane. No Node twin.

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use telo_agent_protocol::{AgentRelease, ObservedUpdate, Outcome, UpdatePolicy, UpdateStatus};
use telorun_deploy_protocol::OutcomeCode;
use telorun_http_transport::{Deadlines, HttpClient};
use telorun_oci_client::{AsyncOciClient, OciEndpoint};
use telorun_release_signature::{
    current_release_keys, decide_version, serialize_envelope, verify_release, CurrentReleaseKeysOptions, EnvelopeInput,
    ReleasePayload, ReleaseProduct, ReleaseSignatureError, VerifyReleaseOptions, VersionDecision,
    RELEASE_KEYS_PAYLOAD_TYPE, RELEASE_PAYLOAD_TYPE,
};
use tokio::sync::Notify;
use tokio::time::{sleep, Instant};

use crate::agent_state::{AgentState, RELEASE_KEYS, UPDATE};
use crate::bounds::{ENVELOPE_BYTES, IMAGE_IDLE, UPDATE_AGAIN, UPDATE_WITHIN};
use crate::config::Update;
use crate::driver::{outcome, Context, Replacement, Successor};
use crate::error::Refusal;
use crate::files::{blocking, private_directory, remove_tree};
use crate::instants::{left, now};
use crate::relay::{Onward, Serving};
use crate::version;

const RECORD_BYTES: u64 = 64 * 1024;
/// Between looks at a successor that is starting.
const LOOK: Duration = Duration::from_secs(1);
/// What a successor that began to take over has for it, beyond what it had to reach the control plane.
const TAKING_OVER: Duration = Duration::from_secs(60);

/// What became of the last move, kept across it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Record {
    update: ObservedUpdate,
    /// Milliseconds since the epoch.
    at: i64,
}

pub struct Updates {
    state: AgentState,
    wanted: Update,
    replacement: Option<Rc<dyn Replacement>>,
    context: Context,
    release: RefCell<Option<AgentRelease>>,
    record: RefCell<Option<Record>>,
    other: Notify,
}

/// Why there is no move.
struct Failed(Outcome);

impl From<ReleaseSignatureError> for Failed {
    fn from(error: ReleaseSignatureError) -> Self {
        let message = "The agent's next release is not one it moves to.".to_owned();
        Self(Outcome { code: error.code.as_str().to_owned(), message, detail: Some(error.message) })
    }
}

fn failed(message: &str, detail: impl Into<String>) -> Failed {
    Failed(outcome(OutcomeCode::ApplyFailed, message, Some(detail.into())))
}

fn not_obtained(detail: impl std::fmt::Display) -> Failed {
    failed("The agent's next release could not be obtained.", detail.to_string())
}

const NOT_REPLACED: &str = "The agent's next release did not take its place, and this one goes on.";

impl Updates {
    pub async fn load(
        state: &AgentState,
        wanted: Update,
        replacement: Option<Rc<dyn Replacement>>,
        context: Context,
    ) -> Result<Self, Refusal> {
        let bytes = state.read(UPDATE, RECORD_BYTES).await?;
        let mut record: Option<Record> = bytes.and_then(|bytes| serde_json::from_slice(&bytes).ok());
        if let Some(record) = record.as_mut().filter(|record| record.update.version == version()) {
            // This is what was moved to.
            record.update = ObservedUpdate { status: UpdateStatus::Done, outcome: None, ..record.update.clone() };
        }
        let this = Self {
            state: state.clone(),
            wanted,
            replacement,
            context,
            release: RefCell::default(),
            record: RefCell::default(),
            other: Notify::new(),
        };
        if let Some(record) = record {
            this.keep(record).await;
        }
        Ok(this)
    }

    async fn keep(&self, record: Record) {
        let written = serde_json::to_vec(&record).map_err(|error| Refusal::other(error.to_string()));
        let written = match written {
            Ok(bytes) => self.state.write(UPDATE, &bytes).await,
            Err(refusal) => Err(refusal),
        };
        if let Err(error) = written {
            tracing::warn!(%error, "what became of an update is not kept");
        }
        *self.record.borrow_mut() = Some(record);
        self.context.changed.notify_one();
    }

    async fn came(&self, version: &str, status: UpdateStatus, outcome: Option<Outcome>) {
        let failed = status == UpdateStatus::Failed;
        let update = ObservedUpdate { version: version.to_owned(), status, outcome };
        let same = self.record.borrow().as_ref().is_some_and(|record| record.update == update);
        if !same || failed {
            self.keep(Record { update, at: now() }).await;
        }
    }

    pub fn observed(&self) -> Option<ObservedUpdate> {
        self.record.borrow().as_ref().map(|record| record.update.clone())
    }

    /// Notes which release is the control plane's.
    pub fn take(&self, release: Option<&AgentRelease>) {
        if self.release.borrow().as_ref() != release {
            *self.release.borrow_mut() = release.cloned();
            self.other.notify_one();
        }
    }

    /// Moves to each release that is to be moved to, one after the other.
    pub async fn run(&self) {
        self.clear().await;
        loop {
            let release = self.release.borrow().clone();
            let pause = match release {
                None => None,
                Some(release) => self.consider(&release).await,
            };
            tokio::select! {
                () = self.other.notified() => {}
                () = async {
                    match pause {
                        Some(pause) => sleep(pause).await,
                        None => std::future::pending().await,
                    }
                } => {}
            }
        }
    }

    /// What an earlier move left: whoever runs this is the one that goes on.
    async fn clear(&self) {
        let Some(replacement) = &self.replacement else { return };
        let left = match replacement.successor().await {
            Ok(Some((_, said))) => said,
            Ok(None) => return,
            Err(why) => {
                tracing::warn!(why, "whether another release is beside this one is not known");
                return;
            }
        };
        if let Err(why) = replacement.remove_successor().await {
            tracing::warn!(why, "another release is beside this one still");
        }
        let update = self.observed().filter(|update| update.status == UpdateStatus::Running);
        if let Some(update) = update {
            let why = outcome(OutcomeCode::ApplyFailed, NOT_REPLACED, Some(left));
            self.came(&update.version, UpdateStatus::Failed, Some(why)).await;
        }
    }

    /// Moves to a release where that is to be; after how long it is looked at again.
    async fn consider(&self, release: &AgentRelease) -> Option<Duration> {
        match decide_version(Some(version()), &release.version) {
            Ok(VersionDecision::Same) => return None,
            Ok(VersionDecision::Newer) => {}
            Err(error) => {
                self.came(&release.version, UpdateStatus::Failed, Some(Failed::from(error).0)).await;
                return None;
            }
        }
        if self.wanted == Update::Manual || release.update == UpdatePolicy::Manual {
            self.came(&release.version, UpdateStatus::Held, None).await;
            return None;
        }
        let Some(replacement) = &self.replacement else {
            let why = "The agent is run by nothing that could run its next release beside it.";
            self.came(&release.version, UpdateStatus::Held, Some(outcome(OutcomeCode::ApplyFailed, why, None))).await;
            return None;
        };
        let before = self.record.borrow().clone();
        let before =
            before.filter(|of| of.update.version == release.version && of.update.status == UpdateStatus::Failed);
        if let Some(left) = before.and_then(|record| left(record.at, UPDATE_AGAIN)) {
            return Some(left);
        }
        tracing::info!(version = release.version, "moving to the control plane's release");
        self.came(&release.version, UpdateStatus::Running, None).await;
        // Where it works, this process is told to end in the middle of it.
        if let Err(Failed(why)) = self.move_to(release, &**replacement).await {
            let detail = why.detail.as_deref().unwrap_or_default();
            tracing::error!(code = why.code, detail, "this release goes on");
            self.came(&release.version, UpdateStatus::Failed, Some(why)).await;
        }
        Some(UPDATE_AGAIN)
    }

    async fn move_to(&self, release: &AgentRelease, replacement: &dyn Replacement) -> Result<(), Failed> {
        let payload = self.verified(release).await?;
        let successor = Successor::of(&payload).map_err(not_obtained)?;
        let started = replacement.start_successor(&self.context.session, &successor).await;
        started.map_err(|why| failed(NOT_REPLACED, why))?;
        let until = Instant::now() + UPDATE_WITHIN + TAKING_OVER;
        let why = loop {
            sleep(LOOK).await;
            match replacement.successor().await {
                Ok(None) => break "it was removed by somebody else".to_owned(),
                Ok(Some((false, said))) => break said,
                Ok(Some((true, said))) if Instant::now() >= until => break said,
                Ok(Some((true, _))) => {}
                // It may take the place meanwhile: what becomes of it is looked at again.
                Err(why) if Instant::now() >= until => break why,
                Err(_) => {}
            }
        };
        replacement.remove_successor().await.map_err(|why| failed(NOT_REPLACED, why))?;
        Err(failed(NOT_REPLACED, why))
    }

    /// What a release is made of, once its signature was verified.
    async fn verified(&self, release: &AgentRelease) -> Result<ReleasePayload, Failed> {
        let (envelope, attached) = self.envelopes(&release.reference).await?;
        let accepted = self.state.read(RELEASE_KEYS, ENVELOPE_BYTES).await.map_err(not_obtained)?;
        let accepted = accepted.map(String::from_utf8).transpose().map_err(not_obtained)?;
        let keys = current_release_keys(CurrentReleaseKeysOptions {
            attached: attached.as_deref().map(EnvelopeInput::Text),
            accepted: accepted.as_deref().map(EnvelopeInput::Text),
            ..CurrentReleaseKeysOptions::default()
        })?;
        if let Some(learned) = &keys.learned {
            // Kept whatever becomes of the release that carried it.
            let text = serialize_envelope(learned);
            self.state.write(RELEASE_KEYS, text.as_bytes()).await.map_err(not_obtained)?;
        }
        let verified = verify_release(VerifyReleaseOptions {
            keys: &keys,
            release: EnvelopeInput::Text(&envelope),
            product: ReleaseProduct::ControlPlane,
            version: &release.version,
        })?;
        Ok(verified.release)
    }

    /// The two envelopes that lead a release's layers: read through the agent's own relay, a Unix socket.
    #[cfg(not(unix))]
    async fn envelopes(&self, _: &str) -> Result<(String, Option<String>), Failed> {
        Err(not_obtained("this platform has no Unix socket to read a release through"))
    }

    /// The two envelopes that lead a release's layers; which is which is what each says it is.
    #[cfg(unix)]
    async fn envelopes(&self, reference: &str) -> Result<(String, Option<String>), Failed> {
        let named = reference.strip_prefix("oci://").unwrap_or(reference);
        let (registry, named) = named.split_once('/').ok_or_else(|| not_obtained("its reference names no registry"))?;
        let (repository, tag) = named.rsplit_once(':').ok_or_else(|| not_obtained("its reference names no version"))?;
        let directory = self.state.path().join("release");
        let made = directory.clone();
        blocking(move || {
            remove_tree(&made)?;
            private_directory(&made)
        })
        .await
        .map_err(not_obtained)?;
        let socket = directory.join("sock");
        let serving = Serving::at(&socket, Onward::to(&self.context.session.control_plane)).map_err(not_obtained)?;
        let endpoint =
            OciEndpoint { origin: "http://agent".to_owned(), prefix: None, namespace: Some(registry.to_owned()) };
        let client = AsyncOciClient::new(HttpClient::unix(socket), registry, repository)
            .with_endpoint(endpoint)
            .with_credentials(Arc::new(|_: &str| None))
            .with_deadlines(Deadlines { idle: IMAGE_IDLE, ..Deadlines::default() });
        let of = |error: telorun_oci_client::OciError| not_obtained(error.message);
        let manifest = client.pull_manifest(tag).await.map_err(of)?;
        let (mut release, mut keys) = (None, None);
        for layer in manifest.layers.iter().take(2) {
            let mut blob = client.open_blob(&layer.digest).await.map_err(of)?;
            let mut bytes = Vec::new();
            while let Some(chunk) = blob.chunk().await.map_err(of)? {
                bytes.extend_from_slice(&chunk);
                if bytes.len() as u64 > ENVELOPE_BYTES {
                    return Err(not_obtained("an envelope of it is too large"));
                }
            }
            let text = String::from_utf8(bytes).map_err(not_obtained)?;
            let said: Value = serde_json::from_str(&text).unwrap_or_default();
            match said["payloadType"].as_str() {
                Some(RELEASE_PAYLOAD_TYPE) => release = Some(text),
                Some(RELEASE_KEYS_PAYLOAD_TYPE) => keys = Some(text),
                _ => {}
            }
        }
        drop(serving);
        blocking(move || remove_tree(&directory)).await.map_err(not_obtained)?;
        Ok((release.ok_or_else(|| not_obtained("what is published as it is no release"))?, keys))
    }
}
