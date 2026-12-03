//! The fake agent, against a control plane of a few lines that keeps what it was told.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use telo_deploy_agent_protocol::fake_agent::{FakeAgent, FakeAgentOptions, Scripted};
use telo_deploy_agent_protocol::*;
use telorun_application_archive::{ArchiveEvent, ArchiveReader, Sha2Sha256, UnpackOptions};
use telorun_deploy_protocol::{
    encode_base64url, encode_token, problem, ProblemCode, TokenContent, TokenKind, PROBLEM_MEDIA_TYPE,
};
use telorun_http_transport::http::header::{AUTHORIZATION, CONTENT_TYPE, RANGE};
use telorun_http_transport::http::StatusCode;
use telorun_http_transport::{
    serve, Body, EgressPolicy, HttpClient, IncomingBody, Listener, Request, Response, ServerOptions,
};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tokio::time::{sleep, timeout};

#[derive(Default)]
struct ControlPlane {
    token: String,
    address: String,
    enrolled: Option<EnrollRequest>,
    desired: Option<Desired>,
    observed: Vec<Observed>,
    batches: Vec<LogBatch>,
    closures: Vec<(String, String, Vec<u8>)>,
    /// Answers the next poll with `rate_limited`.
    busy: bool,
    /// Answers the next report with `resendAll`.
    resend: bool,
    revoked: bool,
}

const SECRET: &str = "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc";
const ARCHIVE: &[u8] = b"an archive's bytes";

fn digest(letter: &str) -> String {
    format!("sha256:{}", letter.repeat(64))
}

fn answer(status: u16, body: impl serde::Serialize) -> Response<Body> {
    let body = serde_json::to_vec(&body).unwrap();
    Response::builder().status(status).header(CONTENT_TYPE, "application/json").body(Body::from(body)).unwrap()
}

fn refusal(code: ProblemCode) -> Response<Body> {
    let mut response = answer(code.info().status[0], problem(code));
    response.headers_mut().insert(CONTENT_TYPE, PROBLEM_MEDIA_TYPE.parse().unwrap());
    response
}

type Shared = Arc<Mutex<ControlPlane>>;

async fn handle(plane: Shared, request: Request<IncomingBody>) -> Response<Body> {
    let (head, body) = request.into_parts();
    let path = head.uri.path().strip_prefix(AGENT_PATH).unwrap();
    let (definition, parameters) = match_agent_request(head.method.as_str(), path).unwrap();
    let header = |name: &str| head.headers.get(name).map(|value| value.to_str().unwrap().to_owned());
    let authorization = header(AUTHORIZATION.as_str());
    let allowed = match definition.credential {
        AgentCredential::EnrollmentToken => authorization == Some(format!("Bearer {}", plane.lock().unwrap().token)),
        AgentCredential::Agent => {
            parse_agent_authorization(authorization.as_deref()) == Some(("agt_0000000001".into(), SECRET.into()))
        }
        // The fake agent asks for neither.
        AgentCredential::EnrollmentTokenOrAgent | AgentCredential::Anonymous => false,
    };
    if !allowed || plane.lock().unwrap().revoked {
        return refusal(ProblemCode::Unauthorized);
    }
    let range = header(RANGE.as_str());
    let (token, given) = (parse_fencing_token(header(FENCING_TOKEN_HEADER).as_deref()), header(CLOSURE_DIGEST_HEADER));
    let after = head.uri.query().map(str::to_owned);
    let limit = definition.body_bytes.unwrap_or(1 << 20) as u64;
    let body = body.read_to_end(limit).await.unwrap();
    match definition.id {
        AgentRequestId::Enroll => {
            let mut plane = plane.lock().unwrap();
            let asked = read_enroll_request(&body).unwrap();
            check_sealing_key(&asked.sealing_key).unwrap();
            plane.enrolled = Some(asked);
            answer(
                201,
                json!({
                    "agentId": "agt_0000000001", "secret": SECRET, "target": { "id": "tgt_0000000001", "name": "eu-1" },
                    "controlPlane": plane.address, "generations": { "highest": 1, "lowest": 1 }, "features": [],
                }),
            )
        }
        AgentRequestId::Desired => {
            if std::mem::take(&mut plane.lock().unwrap().busy) {
                return refusal(ProblemCode::RateLimited);
            }
            for _ in 0..20 {
                let desired = plane.lock().unwrap().desired.clone();
                // Anything but the cursor of what it holds is answered with all of it, a listing.
                if let Some(desired) = desired {
                    if after != Some(format!("after={}", desired.cursor)) {
                        return answer(200, desired);
                    }
                }
                sleep(Duration::from_millis(10)).await;
            }
            Response::builder().status(StatusCode::NO_CONTENT).body(Body::empty()).unwrap()
        }
        AgentRequestId::Observed => {
            let observed = read_observed(&body).unwrap();
            let mut plane = plane.lock().unwrap();
            let revision = plane.desired.as_ref().map_or("r-0".into(), |desired| desired.cursor.clone());
            if plane.observed.last().is_some_and(|last| last.run == observed.run && last.sequence >= observed.sequence)
            {
                return refusal(ProblemCode::VersionMismatch);
            }
            plane.observed.push(observed);
            let resend = std::mem::take(&mut plane.resend);
            answer(200, json!({ "revision": revision, "features": [], "resendAll": resend }))
        }
        AgentRequestId::LogBatches => {
            let batch = read_log_batch(&body).unwrap();
            let next = batch.sequence + 1;
            plane.lock().unwrap().batches.push(batch);
            answer(200, json!({ "next": next, "stop": false }))
        }
        AgentRequestId::GetArchive => {
            assert_eq!(parameters["digest"], digest("e"));
            match range {
                None => Response::new(Body::from(ARCHIVE.to_vec())),
                Some(range) => {
                    let from: usize = range.strip_prefix("bytes=").unwrap().strip_suffix('-').unwrap().parse().unwrap();
                    let body = Body::from(ARCHIVE[from..].to_vec());
                    Response::builder().status(StatusCode::PARTIAL_CONTENT).body(body).unwrap()
                }
            }
        }
        AgentRequestId::GetClosure
        | AgentRequestId::InstallScript
        | AgentRequestId::AgentImage
        | AgentRequestId::PutVolumeCopyChunk
        | AgentRequestId::GetVolumeCopyChunk => refusal(ProblemCode::NotFound),
        AgentRequestId::PutClosure => {
            assert_eq!(token, Some(2));
            let (key, given) = (parameters["key"].clone(), given.unwrap());
            let mut reader = ArchiveReader::<Sha2Sha256>::new(UnpackOptions {
                expected_digest: given.clone(),
                links: true,
                bounds: None,
            });
            let mut input = &body[..];
            while reader.next_event(&mut input).unwrap() != ArchiveEvent::NeedInput {}
            reader.finish().unwrap();
            plane.lock().unwrap().closures.push((key.clone(), given.clone(), body.to_vec()));
            answer(201, json!({ "key": key, "digest": given, "stored": true }))
        }
    }
}

struct Running {
    plane: Shared,
    _stop: oneshot::Sender<()>,
}

async fn started() -> Running {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let content = TokenContent {
        kind: TokenKind::Enrollment,
        address: address.clone(),
        ca: None,
        secret: encode_base64url(&[7; 32]),
    };
    let token = encode_token(&content).unwrap();
    let plane = Arc::new(Mutex::new(ControlPlane { token, address, ..ControlPlane::default() }));
    let (stop, stopped) = oneshot::channel::<()>();
    let of = Arc::clone(&plane);
    let handler = move |request, _| handle(Arc::clone(&of), request);
    tokio::spawn(serve(Listener::Tcp(listener), ServerOptions::default(), handler, async move {
        let _ = stopped.await;
    }));
    Running { plane, _stop: stop }
}

impl Running {
    async fn agent(&self) -> FakeAgent {
        let token = self.plane.lock().unwrap().token.clone();
        let client = HttpClient::tcp(None, EgressPolicy::open());
        FakeAgent::enroll(client, &token, FakeAgentOptions::default()).await.unwrap()
    }

    /// The desired state of the vectors, sealed to the agent, changed by `change`.
    fn want(&self, revision: &str, change: impl FnOnce(&mut Value)) {
        let mut plane = self.plane.lock().unwrap();
        let vectors: Value = serde_json::from_str(include_str!("../conformance/documents.json")).unwrap();
        let mut desired = vectors["documents"]["desired"].clone();
        let key = plane.enrolled.as_ref().unwrap().sealing_key.clone();
        let sealed_for = SealedFor {
            target_id: "tgt_0000000001",
            environment_id: "env_0000000001",
            deployment_id: "dpl_0000000001",
        };
        let input = Input { value: "sk_live_1234".into(), secret: true };
        let inputs = Inputs { values: [("STRIPE_KEY".to_owned(), input)].into() };
        desired["cursor"] = revision.into();
        desired["listing"] = json!({ "complete": true });
        desired["removed"] = json!([]);
        desired["deployments"][0]["deployment"]["inputs"] =
            serde_json::to_value(seal_inputs(&key, &sealed_for, &inputs).unwrap()).unwrap();
        change(&mut desired);
        plane.desired = Some(read_desired(desired.to_string().as_bytes()).unwrap());
    }

    fn last(&self) -> Observed {
        self.plane.lock().unwrap().observed.last().unwrap().clone()
    }

    fn status(&self) -> Option<DeploymentProgress> {
        Some(self.environment("env_0000000001")?.deployment?.status)
    }

    /// An environment as the last report that carried it said.
    fn environment(&self, id: &str) -> Option<ObservedEnvironment> {
        let plane = self.plane.lock().unwrap();
        let carried = plane.observed.iter().rev().flat_map(|observed| &observed.environments);
        carried.into_iter().find(|one| one.environment_id == id).cloned()
    }

    fn preparation(&self) -> ObservedPreparation {
        let plane = self.plane.lock().unwrap();
        plane.observed.iter().rev().find_map(|observed| observed.preparations.first().cloned()).unwrap()
    }
}

#[tokio::test]
async fn it_prepares_deploys_and_sends_output() {
    let running = started().await;
    let mut agent = running.agent().await;
    agent.script().lock().unwrap().output = vec!["key sk_live_1234".into()];
    running.want("r-1", |_| {});
    assert!(agent.poll().await.unwrap());
    assert!(!agent.poll().await.unwrap());
    let inputs = agent.opened_inputs("env_0000000001").unwrap().unwrap();
    assert_eq!(&*inputs.values["STRIPE_KEY"].value, "sk_live_1234");

    for expected in [DeploymentProgress::Applying, DeploymentProgress::Progressing, DeploymentProgress::Healthy] {
        agent.step().await.unwrap();
        assert_eq!(running.status(), Some(expected));
    }
    let observed = running.last();
    assert_eq!(observed.revision.as_deref(), Some("r-1"));
    let serving = running.environment("env_0000000001").unwrap();
    assert_eq!((serving.relation.clone(), serving.instances.len()), (Relation::Current, 1));
    assert_eq!(serving.serving.as_ref().unwrap().closure_digest, digest("b"));
    // Absent before it ever ran here, with no names to tell it by: there is nothing to say of it.
    assert!(running.environment("env_0000000002").is_none());
    assert_eq!(running.plane.lock().unwrap().observed.iter().map(|one| one.checks.len()).sum::<usize>(), 1);

    let preparation = &running.preparation();
    assert_eq!(preparation.status, PreparationStatus::Succeeded);
    let closure = preparation.closure.as_ref().unwrap();
    let stored = running.plane.lock().unwrap().closures.clone();
    assert_eq!(stored.len(), 1);
    assert_eq!((&stored[0].0, &stored[0].1), (&closure.key, &closure.digest));
    assert_eq!(agent.get_archive(&digest("e"), 3).await.unwrap(), &ARCHIVE[3..]);
    assert_eq!(agent.get_closure(&digest("a"), 0).await.unwrap_err().code(), Some("not_found"));

    agent.print("env_0000000001", "later").unwrap();
    agent.step().await.unwrap();
    let batches = running.plane.lock().unwrap().batches.clone();
    assert_eq!(batches.iter().map(|batch| batch.sequence).collect::<Vec<_>>(), [0, 1]);
    let LogEntry::Line(line) = &batches[0].entries[0] else { panic!() };
    assert_eq!(line.content, LogContent::Text(LogText { text: "key [redacted]".into() }));
    assert!(matches!(batches[0].entries[1], LogEntry::Live(_)));
}

#[tokio::test]
async fn it_fails_what_its_script_says_and_keeps_what_the_ledger_holds() {
    let running = started().await;
    let mut agent = running.agent().await;
    let outcome =
        Outcome { code: "rollout_failed".into(), message: "It ended before it was healthy.".into(), detail: None };
    let failing = Scripted::Fails(outcome.clone());
    agent.script().lock().unwrap().deployments = failing.clone();
    agent.script().lock().unwrap().preparations = failing;
    running.want("r-1", |_| {});
    agent.poll().await.unwrap();
    for _ in 0..3 {
        agent.step().await.unwrap();
    }
    let deployment = running.environment("env_0000000001").unwrap().deployment.unwrap();
    assert_eq!((deployment.status, deployment.outcome.as_ref()), (DeploymentProgress::Failed, Some(&outcome)));
    assert_eq!(running.preparation().outcome, Some(outcome));
    assert!(running.plane.lock().unwrap().closures.is_empty());

    // A control plane restored from a backup: one environment at a lower generation, the other unknown.
    running.want("r-2", |desired| {
        desired["deployments"][0]["generation"] = 3.into();
        desired["deployments"].as_array_mut().unwrap().pop();
    });
    agent.poll().await.unwrap();
    agent.step().await.unwrap();
    let ahead = running.environment("env_0000000001").unwrap();
    assert_eq!((ahead.relation.clone(), ahead.generation), (Relation::Ahead, 12));
    assert_eq!(ahead.held.as_ref().unwrap().deployment.as_ref().unwrap().id, "dpl_0000000001");
    // Above what it reported it follows again.
    running.want("r-3", |desired| desired["deployments"][0]["generation"] = 13.into());
    agent.poll().await.unwrap();
    agent.step().await.unwrap();
    assert_eq!(running.environment("env_0000000001").unwrap().relation, Relation::Current);

    // A repeat of a report it sent is refused, and a restart begins another run.
    let sequence = running.last().sequence;
    agent.restarted().unwrap();
    agent.step().await.unwrap();
    assert!(running.last().sequence < sequence);
}

#[tokio::test]
async fn it_runs_until_stopped_and_tries_again() {
    let running = started().await;
    let mut agent = running.agent().await;
    let script = agent.script();
    script.lock().unwrap().deployments = Scripted::Waits;
    running.plane.lock().unwrap().busy = true;
    running.want("r-1", |_| {});
    let (stop, stopped) = oneshot::channel::<()>();
    let agent = tokio::spawn(async move {
        agent.run(async move { drop(stopped.await) }).await.unwrap();
        agent
    });
    let reaches = |wanted: DeploymentProgress| async {
        let wanted = Some(wanted);
        while running.status() != wanted {
            sleep(Duration::from_millis(5)).await;
        }
    };
    timeout(Duration::from_secs(10), reaches(DeploymentProgress::Progressing)).await.unwrap();
    script.lock().unwrap().deployments = Scripted::Succeeds;
    timeout(Duration::from_secs(10), reaches(DeploymentProgress::Healthy)).await.unwrap();
    stop.send(()).unwrap();
    let mut agent = agent.await.unwrap();

    // A credential that is not valid any more ends it.
    running.plane.lock().unwrap().revoked = true;
    let refused = agent.run(std::future::pending()).await.unwrap_err();
    assert_eq!(refused.code(), Some("unauthorized"));
}

#[tokio::test]
async fn it_reports_what_changed_and_everything_in_a_pass() {
    let running = started().await;
    let mut agent = running.agent().await;
    running.want("r-1", |_| {});
    agent.poll().await.unwrap();
    // A start carries everything, and marks the pass it began at.
    agent.report().await.unwrap();
    let first = running.last();
    assert_eq!((first.environments.len(), first.volumes.len(), first.preparations.len()), (1, 2, 1));
    assert_eq!(first.complete_since, Some(1));
    // Nothing changed: a report of nothing, the pass it made named still.
    agent.report().await.unwrap();
    let idle = running.last();
    assert!(idle.environments.is_empty() && idle.volumes.is_empty() && idle.preparations.is_empty());
    assert_eq!(idle.complete_since, Some(1));
    // One change is one item.
    agent.step().await.unwrap();
    assert!(running.last().environments.iter().all(|one| one.environment_id == "env_0000000001"));
    // Asked to, it carries everything again and marks that pass.
    running.plane.lock().unwrap().resend = true;
    agent.report().await.unwrap();
    agent.report().await.unwrap();
    let again = running.last();
    assert_eq!((again.environments.len(), again.volumes.len()), (1, 2));
    assert_eq!(again.complete_since, Some(again.sequence));
}

#[tokio::test]
async fn it_tears_down_reports_once_and_forgets_who_it_is() {
    let running = started().await;
    let mut agent = running.agent().await;
    running.want("r-1", |_| {});
    agent.poll().await.unwrap();
    agent.step().await.unwrap();
    // Nothing else of the answer asking for it is applied.
    running.want("r-2", |desired| {
        desired["teardown"] = json!({ "purge": true });
        desired["deployments"][0]["generation"] = 13.into();
    });
    agent.poll().await.unwrap();
    assert_eq!(agent.teardown(), Some(&Teardown { purge: true }));
    agent.step().await.unwrap();
    let told = running.last();
    assert_eq!(told.teardown, Some(Teardown { purge: true }));
    assert!(told.environments.is_empty() && told.volumes.is_empty() && told.preparations.is_empty());
    assert!(agent.gone());
    let reports = running.plane.lock().unwrap().observed.len();
    agent.run(std::future::pending()).await.unwrap();
    assert_eq!(running.plane.lock().unwrap().observed.len(), reports);

    // An answer lost, and the control plane let the target go: a 401 is the teardown's end too.
    let running = started().await;
    let mut agent = running.agent().await;
    running.want("r-1", |desired| desired["teardown"] = json!({ "purge": false }));
    agent.poll().await.unwrap();
    running.plane.lock().unwrap().revoked = true;
    assert_eq!(agent.step().await.unwrap_err().code(), Some("unauthorized"));
    assert!(agent.gone());
}
