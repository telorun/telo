//! Deployments: asked for and read. No Node twin.

use serde_json::{json, Value};
use telorun_deploy_protocol::shapes::{
    ArchiveVersion, CreateDeployment, DeploymentPage, OciVersion, SourceVersion, Trigger, Version, VersionChoice,
};
use telorun_deploy_protocol::ProblemCode;

use crate::error::Failure;
use crate::host::Host;
use crate::mirror::unreleased::{is_unreleased, runs_unreleased, RUNS_NONE};
use crate::model::apps::{check_source_path, mismatch};
use crate::bounds::SOURCE_CONTRACT;
use crate::mirror::releases::held_contracts;
use crate::model::archives::{archive_of, source_archive_of};
use crate::model::deployments::{
    deployment_views, deployment_with_spec, implied_runtime, origin_of, provenance_of,
    record_deployment, takes_deployments, NewDeployment, ValuesOf,
};
use crate::model::rows::{AppRow, DeploymentRow};
use crate::model::telo_releases::{is_below, minimum_telo};
use crate::protocol::handlers::{Answer, Call};
use crate::protocol::refusal::Refusal;
use crate::store::records::{by_id, select};
use crate::store::Tx;
use crate::values;

pub const KERNELS: [&str; 1] = ["node"];

/// What an archive, or where its source lies, says of another app than the one it is deployed as.
fn check_source(app: &AppRow, application: Option<&str>, path: Option<&str>) -> Result<(), Refusal> {
    let other_name = application.is_some() && application != app.source_name.as_deref();
    let other_path = path.is_some() && app.source_path.is_some() && path != app.source_path.as_deref();
    if other_name || other_path {
        let message = "The version is of another source than the app's: it looks moved or renamed.";
        return Err(mismatch(message, &[app]));
    }
    Ok(())
}

async fn version_of(tx: &Tx<'_>, app: &AppRow, choice: VersionChoice, path: Option<&str>) -> Result<Version, Failure> {
    match choice {
        VersionChoice::Archive(choice) => {
            let Some(archive) = archive_of(tx, &app.project_id, &choice.digest).await? else {
                let refusal = Refusal::new(ProblemCode::ArchiveMissing);
                let refusal = refusal.detail("Upload the archive and send the request again.");
                return Err(refusal.with("digest", choice.digest).into());
            };
            check_source(app, Some(&archive.application_name), path)?;
            Ok(Version::Archive(ArchiveVersion { digest: choice.digest }))
        }
        VersionChoice::Source(choice) => {
            if source_archive_of(tx, &app.project_id, &choice.digest).await?.is_none() {
                if archive_of(tx, &app.project_id, &choice.digest).await?.is_some() {
                    let detail = "The project holds an application archive of that digest, not a source archive.";
                    return Err(Refusal::new(ProblemCode::VersionUnavailable).detail(detail).into());
                }
                let refusal = Refusal::new(ProblemCode::ArchiveMissing);
                let refusal = refusal.detail("Upload the source archive and send the request again.");
                return Err(refusal.with("digest", choice.digest).into());
            }
            check_source(app, None, path)?;
            Ok(Version::Source(SourceVersion { digest: choice.digest, archive: None }))
        }
        VersionChoice::Oci(choice) => {
            let needed =
                || Refusal::unprocessable("/body/version/ref", "is needed: the app names no repository of its own");
            let r#ref = choice.r#ref.or_else(|| app.source_ref.clone()).ok_or_else(needed)?;
            check_source(app, None, path)?;
            let digest = choice.version.starts_with("sha256:").then(|| choice.version.clone());
            Ok(Version::Oci(OciVersion { r#ref, version: choice.version, digest, integrity: choice.integrity }))
        }
    }
}

pub async fn create(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let (app, environment) = (call.scope.app()?, call.scope.environment()?);
    let body: CreateDeployment = call.body()?;
    takes_deployments(environment)?;
    let path = body.provenance.as_ref().and_then(|provenance| provenance.path.clone());
    if let Some(path) = &path {
        check_source_path(path, "/body/provenance/path")?;
    }
    let version = version_of(tx, app, body.version, path.as_deref()).await?;
    let runtime = match body.runtime {
        Some(runtime) => Some((runtime.telo, runtime.kernel.unwrap_or_else(|| KERNELS[0].to_owned()))),
        None => implied_runtime(tx, environment).await?,
    };
    let required = || Refusal::new(ProblemCode::TeloVersionRequired).detail("Name the telo to deploy on.");
    let (telo, kernel) = runtime.ok_or_else(required)?;
    check_runtime(tx, &call.host, &telo, &kernel).await?;
    if matches!(version, Version::Source(_)) {
        check_builds(tx, &telo).await?;
    }
    let metadata = json!({
        "environmentId": environment.id,
        "trigger": Trigger::Deploy.as_str(),
        "version": version,
        "telo": telo,
    });
    let deployment = NewDeployment {
        trigger: Trigger::Deploy,
        version,
        telo,
        kernel,
        runtime_json: None,
        provenance: body.provenance.map(provenance_of),
        origin: body.origin.map(origin_of),
        source_deployment_id: None,
        values: ValuesOf::Now,
        created_by: &call.caller.principal,
    };
    let row = record_deployment(tx, &call.host.keys, environment, deployment).await?;
    call.audited(tx, "deployment.created", ("deployment", &row.id), metadata).await?;
    Ok(answer(tx, call, &row).await?.created(row.id))
}

/// Holds a runtime a request names to what there is to run on: a release, or `X+unreleased` where this control
/// plane runs one.
pub async fn check_runtime(
    tx: &Tx<'_>,
    host: &Host,
    telo: &str,
    kernel: &str,
) -> Result<(), Failure> {
    if !KERNELS.contains(&kernel) {
        let message = format!("is none of {}", KERNELS.join(", "));
        return Err(Refusal::unprocessable("/body/runtime/kernel", &message).into());
    }
    if is_unreleased(telo) {
        if runs_unreleased(host) {
            return Ok(());
        }
        let refusal = Refusal::new(ProblemCode::TeloVersionUnsupported).detail(RUNS_NONE);
        return Err(refusal.with("minimum", Value::Null).into());
    }
    if let Some(minimum) = minimum_telo(tx).await?.filter(|minimum| is_below(telo, minimum)) {
        let detail = format!("The lowest telo this control plane runs is {minimum}.");
        let refusal = Refusal::new(ProblemCode::TeloVersionUnsupported).detail(detail);
        return Err(refusal.with("minimum", minimum).into());
    }
    Ok(())
}

/// Refuses a source on a release known to answer no generation that builds one; one not known yet is judged
/// while the deployment is resolved, before anything is built.
pub async fn check_builds(tx: &Tx<'_>, telo: &str) -> Result<(), Failure> {
    let Some(contracts) = held_contracts(tx, telo).await? else { return Ok(()) };
    if contracts.contains(&SOURCE_CONTRACT) {
        return Ok(());
    }
    let detail = format!("telo {telo} answers no deploy contract that builds a source (generation {SOURCE_CONTRACT}).");
    Err(Refusal::new(ProblemCode::TeloVersionUnsupported).detail(detail).with("minimum", Value::Null).into())
}

pub async fn answer(tx: &Tx<'_>, call: &Call<'_>, row: &DeploymentRow) -> Result<Answer, Failure> {
    Answer::of(&deployment_with_spec(tx, &call.host.keys, row).await?)
}

pub async fn again(tx: &Tx<'_>, call: &Call<'_>, id: &str) -> Result<Option<Answer>, Failure> {
    match by_id::<DeploymentRow>(tx, id).await? {
        Some(row) => Ok(Some(answer(tx, call, &row).await?)),
        None => Ok(None),
    }
}

pub async fn list(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let mut rest = "WHERE environment_id = ?".to_owned();
    let mut values = values![&call.scope.environment()?.id];
    if let Some(after) = call.page.after_number() {
        rest.push_str(" AND sequence < ?");
        values.push(after.into());
    }
    rest.push_str(" ORDER BY sequence DESC LIMIT ?");
    values.push(call.page.asked().into());
    let mut rows: Vec<DeploymentRow> = select(tx, &rest, values).await?;
    let next_cursor = call.page.cut(&mut rows, |row| vec![row.sequence.into()]);
    let items = deployment_views(tx, &rows).await?;
    Answer::of(&DeploymentPage { items, next_cursor })
}

pub async fn get(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    answer(tx, call, call.scope.deployment()?).await
}
