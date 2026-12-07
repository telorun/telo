//! What a volume copy's Job runs (`copy`, the agent's image, no account token, the volume's claim at `/volume`):
//! one step of the copy as the agent's record left it, the same steps a machine runs (`machine/copies.rs`) over the
//! claim's `files/` and the copy's records in `copy/` beside it. Its chunks go to the control plane through the
//! relay, which sends on only this copy's chunk reads or writes, under the agent's credential; the Job presents its
//! own token (`Bearer`, the Secret named as its Job). Each record the step keeps is put to the relay first
//! (`RECORD_PATH`), which the agent writes to its ledger before it answers, so the ledger is what a Job killed
//! anywhere left, and the next Job goes on from it and from the records on the claim. `forget` empties `copy/`.
//! A hidden command of the program. No Node twin.

use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use serde::{Deserialize, Serialize};
use telo_agent_protocol::{CopyRole, VolumeCopy};
use telorun_http_transport::http::header::{AUTHORIZATION, CONTENT_TYPE};
use telorun_http_transport::http::{Method, StatusCode};
use telorun_http_transport::{Body, Deadlines, EgressPolicy, HttpClient, Request};

use super::cluster_relay::RECORD_PATH;
use super::preparation_steps::{admitted, StepError};
use crate::bounds::{COPY_RECORD_PAUSE, COPY_RECORD_WITHIN};
use crate::control_plane::ControlPlane;
use crate::machine::copies::{empty, on_thread, receive, send, take, CopyRecord, CopySide, Next};
use crate::machine::copy_send::{CopyFiles, CopyLimits};
use crate::platform::effective_user;

/// Where a copy Job mounts its volume's claim, and the claim's two directories.
pub const VOLUME: &str = "/volume";
/// Where a copy Job reads its token: the key `token` of the Secret named as its Job, mounted read-only.
pub const TOKEN_DIRECTORY: &str = "/var/run/telo/copy";
pub const TOKEN_FILE: &str = "/var/run/telo/copy/token";

/// One step of a copy: the copy its volume's item names, and the agent's record of this side, as it was when the
/// Job was made.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyStep {
    pub copy: VolumeCopy,
    pub record: Option<CopyRecord>,
}

/// What a Job puts to the relay: a record to keep, and the point the agent reaches once it kept it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct KeptRecord {
    pub record: CopyRecord,
    pub point: Option<String>,
}

/// The claim's directories below where it is mounted.
pub fn directories(volume: &Path) -> (PathBuf, PathBuf) {
    use super::objects::{VOLUME_COPY_RECORDS, VOLUME_FILES};
    (volume.join(VOLUME_FILES), volume.join(VOLUME_COPY_RECORDS))
}

/// A copy Job's side: the claim, and the agent's relay.
struct JobSide {
    root: PathBuf,
    files: CopyFiles,
    plane: Rc<ControlPlane>,
    relay: String,
    token: String,
    http: HttpClient,
    /// The record as it was kept last.
    kept: RefCell<CopyRecord>,
}

impl CopySide for JobSide {
    type Plane = Rc<ControlPlane>;

    fn root(&self) -> PathBuf {
        self.root.clone()
    }

    fn files(&self) -> CopyFiles {
        self.files.clone()
    }

    fn plane(&self) -> Result<Rc<ControlPlane>, String> {
        Ok(Rc::clone(&self.plane))
    }

    /// Everything a pod writes is its own user's, the one the volume's instances run as.
    async fn owner(&self) -> Result<u32, String> {
        Ok(effective_user())
    }

    async fn keep(&self, _: &VolumeCopy, record: &CopyRecord, point: Option<&'static str>) -> Result<(), String> {
        let kept = KeptRecord { record: record.clone(), point: point.map(str::to_owned) };
        let body = serde_json::to_vec(&kept).map_err(|error| error.to_string())?;
        let until = tokio::time::Instant::now() + COPY_RECORD_WITHIN;
        loop {
            let request = Request::builder()
                .method(Method::PUT)
                .uri(format!("http://{}{RECORD_PATH}", self.relay))
                .header(AUTHORIZATION, format!("Bearer {}", self.token))
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from(body.clone()))
                .map_err(|error| error.to_string())?;
            let said = match self.http.send(request, Deadlines::default()).await {
                Ok(answer) if answer.status() == StatusCode::NO_CONTENT => break,
                // Another answer is the agent's refusal of this record, which another try does not change.
                Ok(answer) if answer.status() != StatusCode::SERVICE_UNAVAILABLE => {
                    return Err(format!("the agent refused the copy's record: {}", answer.status()));
                }
                Ok(answer) => format!("the relay answered {}", answer.status()),
                Err(error) => format!("the relay is not reached: {}", error.message),
            };
            if tokio::time::Instant::now() > until {
                return Err(format!("the agent did not keep the copy's record: {said}"));
            }
            tokio::time::sleep(COPY_RECORD_PAUSE).await;
        }
        *self.kept.borrow_mut() = record.clone();
        Ok(())
    }

    async fn reached(&self, _: &'static str) {}

    fn verified(&self) {}
}

/// `telo-agent copy --volume <path> --relay <address:port> --token-file <path> --step <json>`: the step, to its end.
/// A sender sends the round its item named once; a receiver takes chunks until it verified that round, or until
/// what it was refused. Anything that may go better another time is `Unavailable`, for a new Job.
pub async fn copy(volume: &Path, relay: &str, token: &str, step: CopyStep) -> Result<(), StepError> {
    admitted(relay).await?;
    let (root, records) = directories(volume);
    let made = (root.clone(), records.clone());
    on_thread(move || {
        std::fs::create_dir_all(&made.0)?;
        std::fs::create_dir_all(&made.1)
    })
    .await
    .and_then(|done| done)
    .map_err(|error| StepError::Unavailable(format!("the volume's directories cannot be made: {error}")))?;
    let http = HttpClient::tcp(None, EgressPolicy::open());
    let side = JobSide {
        root,
        files: CopyFiles::new(&records, CopyLimits::default()),
        plane: Rc::new(ControlPlane::bearer(&format!("http://{relay}"), token, http.clone())),
        relay: relay.to_owned(),
        token: token.to_owned(),
        http,
        kept: RefCell::default(),
    };
    let copy = step.copy;
    let record = take(&side, &copy, step.record).await.map_err(StepError::Unavailable)?;
    *side.kept.borrow_mut() = record;
    loop {
        let record = side.kept.borrow().clone();
        let next = match copy.role {
            CopyRole::Send => send(&side, &copy, record).await,
            _ => receive(&side, &copy, record).await,
        };
        match next.map_err(StepError::Unavailable)? {
            Next::Now => {}
            Next::Wait(_) | Next::Done => return Ok(()),
        }
    }
}

/// `telo-agent copy --volume <path> --forget`: what a copy left on the claim goes; the volume itself stays.
pub async fn forget(volume: &Path) -> Result<(), StepError> {
    let (_, records) = directories(volume);
    on_thread(move || empty(&records))
        .await
        .and_then(|done| done)
        .map_err(|error| StepError::Unavailable(format!("what the copy left cannot be removed: {error}")))
}
