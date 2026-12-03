//! `scenarios.json`, against an in-memory host that holds no more than the scenarios ask for and answers
//! by the crate's own table, guards and problems.

use std::collections::BTreeMap;

use serde_json::{json, Map, Value};
use telorun_deploy_protocol::shapes::{CreateDeployment, Promote, UpdateApp, VersionChoice, WriteVariables};
use telorun_deploy_protocol::*;

type Answer = Result<(u16, Value), ProblemDocument>;

#[derive(Default)]
struct Host {
    features: Vec<String>,
    made: u8,
    app: Value,
    environments: Vec<Value>,
    deployments: Vec<Value>,
    revision: u64,
    /// By path and key: the body it was used with, and the deployment it made.
    keys: BTreeMap<String, (Value, String)>,
}

struct Request<'a> {
    parameters: BTreeMap<&'static str, String>,
    headers: &'a Map<String, Value>,
    body: Value,
}

fn refused<T>(code: ProblemCode) -> Result<T, ProblemDocument> {
    Err(problem(code))
}

fn read<T: Shape>(body: &Value) -> Result<T, ProblemDocument> {
    read_shape(body.clone()).map_err(|found| {
        let errors = found.into_iter().map(|Violation { pointer, message }| shapes::ProblemError {
            pointer: format!("/body{pointer}"),
            code: "invalid".into(),
            message,
        });
        problem(ProblemCode::ValidationFailed).with_errors(errors.collect())
    })
}

impl Host {
    fn new(features: &[String]) -> Self {
        let mut host = Host { features: features.to_vec(), ..Host::default() };
        let (project, app) = (host.id(IdKind::Project), host.id(IdKind::App));
        host.app = json!({ "id": app, "projectId": project, "name": "Shop", "version": 1 });
        for _ in 0..2 {
            let id = host.id(IdKind::Environment);
            host.environments.push(json!({ "id": id, "currentDeploymentId": null }));
        }
        host
    }

    fn id(&mut self, kind: IdKind) -> String {
        self.made += 1;
        id_from(kind, &[self.made; 16])
    }

    /// The rules of every request, around the few a scenario asks for.
    fn handle(&mut self, method: &str, path: &str, headers: &Map<String, Value>, body: Option<Value>) -> Answer {
        let Some(MatchedRequest { request, parameters }) = match_request(method, path) else {
            return refused(ProblemCode::NotFound);
        };
        let features: Vec<&str> = self.features.iter().map(String::as_str).collect();
        let missing = missing_features(request.id, body.as_ref(), &[], &features);
        // A version of a type that is not served has a refusal of its own.
        if let Some(feature) = missing.into_iter().find(|feature| *feature != Feature::Archives) {
            return Err(problem(ProblemCode::FeatureUnsupported).with_extension("feature", feature.as_str()));
        }
        let header = |name: &str| headers.get(name).and_then(Value::as_str);
        let expected = match (request.if_match, header("If-Match")) {
            (IfMatch::None, _) | (IfMatch::Optional, None) => None,
            (IfMatch::Required, None) => return refused(ProblemCode::PreconditionRequired),
            (_, Some(tag)) => match version_of_etag(tag) {
                Some(version) => Some(version),
                None => return refused(ProblemCode::VersionMismatch),
            },
        };
        let key = match (request.idempotency_key, header("Idempotency-Key")) {
            (IdempotencyKey::None, _) | (IdempotencyKey::Honoured, None) => None,
            (_, Some(key)) if is_idempotency_key(key) => Some(format!("{path} {key}")),
            _ => return refused(ProblemCode::IdempotencyKeyRequired),
        };
        let request_id = request.id;
        let request = Request { parameters, headers, body: body.unwrap_or_else(|| json!({})) };
        let Some(key) = key else { return self.answer(request_id, &request, expected) };
        if let Some((body, deployment)) = self.keys.get(&key) {
            if *body != request.body {
                return refused(ProblemCode::IdempotencyKeyReused);
            }
            return Ok((202, self.deployment(deployment)?.clone()));
        }
        let (status, answer) = self.answer(request_id, &request, expected)?;
        self.keys.insert(key, (request.body, answer["id"].as_str().unwrap().to_owned()));
        Ok((status, answer))
    }

    fn answer(&mut self, id: RequestId, request: &Request<'_>, expected: Option<u64>) -> Answer {
        let environment = request.parameters.get("environment");
        match id {
            RequestId::CreateDeployment => {
                let body: CreateDeployment = read(&request.body)?;
                let VersionChoice::Oci(version) = body.version else {
                    return refused(ProblemCode::VersionTypeUnsupported);
                };
                self.deploy(environment.unwrap(), json!({ "trigger": "deploy", "version": version.version }))
            }
            RequestId::Promote => {
                let Promote { source_environment_id, source_deployment_id, .. } = read(&request.body)?;
                let source = self.environments.iter().find(|one| one["id"] == source_environment_id.as_str()).unwrap();
                let current = source["currentDeploymentId"].clone();
                if current != source_deployment_id.as_str() {
                    let changed = problem(ProblemCode::SourceDeploymentChanged);
                    return Err(changed.with_extension("currentDeploymentId", current));
                }
                let promoted = json!({ "trigger": "promote", "sourceDeploymentId": current });
                self.deploy(environment.unwrap(), promoted)
            }
            RequestId::ListDeployments => {
                let of = environment.unwrap().as_str();
                let items: Vec<_> = self.deployments.iter().filter(|one| one["environmentId"] == of).collect();
                Ok((200, json!({ "items": items, "nextCursor": null })))
            }
            RequestId::GetDeployment => {
                let at = self.deployment(&request.parameters["deployment"])?.clone();
                self.step(&request.parameters["deployment"]);
                Ok((200, at))
            }
            RequestId::UpdateApp => {
                let body: UpdateApp = read(&request.body)?;
                assert!(!request.headers.is_empty());
                let version = self.app["version"].as_u64().unwrap();
                if expected != Some(version) {
                    return Err(problem(ProblemCode::VersionMismatch).with_extension("currentVersion", version));
                }
                self.app["version"] = (version + 1).into();
                self.app["name"] = body.name.into();
                Ok((200, self.app.clone()))
            }
            RequestId::WriteVariables => {
                read::<WriteVariables>(&request.body)?;
                if expected.is_some_and(|expected| expected != self.revision) {
                    return refused(ProblemCode::VersionMismatch);
                }
                self.revision += 1;
                Ok((200, json!({ "revision": self.revision, "configurationChanged": null })))
            }
            other => panic!("no scenario asks for {other}"),
        }
    }

    fn deployment(&self, id: &str) -> Result<&Value, ProblemDocument> {
        self.deployments.iter().find(|one| one["id"] == id).ok_or_else(|| problem(ProblemCode::NotFound))
    }

    fn deploy(&mut self, environment: &str, part: Value) -> Answer {
        for queued in self.deployments.iter_mut().filter(|one| one["environmentId"] == environment) {
            if queued["status"] == "queued" {
                queued["status"] = "superseded".into();
            }
        }
        let mut deployment =
            json!({ "id": self.id(IdKind::Deployment), "environmentId": environment, "status": "queued" });
        for (name, value) in part.as_object().unwrap() {
            deployment[name] = value.clone();
        }
        self.deployments.push(deployment.clone());
        Ok((202, deployment))
    }

    fn step(&mut self, id: &str) {
        let deployment = self.deployments.iter_mut().find(|one| one["id"] == id).unwrap();
        let next = match deployment["status"].as_str() {
            Some("queued") => "resolving",
            Some("resolving") => "healthy",
            _ => return,
        };
        deployment["status"] = next.into();
        if next == "healthy" {
            let of = deployment["environmentId"].clone();
            let environment = self.environments.iter_mut().find(|one| one["id"] == of).unwrap();
            environment["currentDeploymentId"] = id.into();
        }
    }
}

/// Every `$name` of the texts, filled in.
fn filled(value: &Value, saved: &BTreeMap<String, Value>) -> Value {
    match value {
        Value::String(text) => {
            let mut text = text.clone();
            for (name, value) in saved.iter().rev() {
                let value = value.as_str().map_or_else(|| value.to_string(), str::to_owned);
                text = text.replace(&format!("${name}"), &value);
            }
            text.into()
        }
        Value::Array(items) => items.iter().map(|item| filled(item, saved)).collect(),
        Value::Object(members) => {
            Value::Object(members.iter().map(|(name, value)| (name.clone(), filled(value, saved))).collect())
        }
        other => other.clone(),
    }
}

#[test]
fn scenarios() {
    let scenarios: Vec<Value> = serde_json::from_str(include_str!("../../conformance/scenarios.json")).unwrap();
    assert!(!scenarios.is_empty());
    for scenario in scenarios {
        let features: Vec<String> = serde_json::from_value(scenario["features"].clone()).unwrap_or_default();
        let mut host = Host::new(&features);
        let mut saved = BTreeMap::from([
            ("environment".to_owned(), host.environments[0]["id"].clone()),
            ("other".to_owned(), host.environments[1]["id"].clone()),
            ("app".to_owned(), host.app["id"].clone()),
            ("project".to_owned(), host.app["projectId"].clone()),
        ]);
        for (at, step) in scenario["steps"].as_array().unwrap().iter().enumerate() {
            let place = format!("{} step {at}", scenario["name"]);
            let id: RequestId = step["request"].as_str().unwrap().parse().unwrap();
            let parameters = filled(&step["parameters"], &saved);
            let parameters: Vec<_> = parameters
                .as_object()
                .unwrap()
                .iter()
                .map(|(name, value)| (name.as_str(), value.as_str().unwrap()))
                .collect();
            const BASE: &str = "https://telo.example.com/deploy/v1";
            let url = request_url(BASE, id, &parameters, &[]).unwrap();
            let headers = filled(step.get("headers").unwrap_or(&json!({})), &saved);
            let body = step.get("body").map(|body| filled(body, &saved));
            let path = url.strip_prefix(BASE).unwrap();
            let answer = host.handle(id.definition().method, path, headers.as_object().unwrap(), body);
            let (status, body) = match answer {
                Ok(answer) => answer,
                Err(refusal) => (refusal.problem.status as u16, serde_json::to_value(refusal).unwrap()),
            };

            let expect = &step["expect"];
            assert_eq!(expect["status"], status, "{place}: {body}");
            if status >= 400 {
                assert_eq!(body["code"], expect["code"], "{place}");
            }
            for members in ["body", "problem"] {
                for (pointer, value) in expect[members].as_object().into_iter().flatten() {
                    assert_eq!(body.pointer(pointer), Some(&filled(value, &saved)), "{place}{pointer}");
                }
            }
            for (pointer, value) in expect["not"].as_object().into_iter().flatten() {
                assert_ne!(body.pointer(pointer), Some(&filled(value, &saved)), "{place}{pointer}");
            }
            if let Some(count) = expect["count"].as_u64() {
                assert_eq!(body["items"].as_array().unwrap().len() as u64, count, "{place}");
            }
            for (name, pointer) in step["save"].as_object().into_iter().flatten() {
                saved.insert(name.clone(), body.pointer(pointer.as_str().unwrap()).unwrap().clone());
            }
        }
    }
}
