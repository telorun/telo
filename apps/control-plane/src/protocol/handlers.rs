//! Every request that is served, and what serves it. No Node twin.

use std::collections::BTreeMap;
use std::sync::Arc;

use serde::Serialize;
use serde_json::Value;
use telorun_deploy_protocol::{read_shape, ProblemCode, RequestDefinition, RequestId, Shape};
use telorun_http_transport::http::HeaderMap;
use telorun_http_transport::IncomingBody;

use super::message::Outgoing;
use super::pages::Page;
use super::refusal::Refusal;
use super::requests::{
    access, addresses, apps, archives, deployments, environments, events, identity, logs, operations, placements,
    projects, stages, targets, telo_releases, values, volumes,
};
use super::scope::Scope;
use crate::error::Failure;
use crate::host::Host;
use crate::identity::audit::{audit, Audited};
use crate::identity::caller::{Caller, Origin};
use crate::store::Tx;

/// One request, judged.
pub struct Call<'a> {
    pub host: &'a Arc<Host>,
    pub definition: &'static RequestDefinition,
    pub parameters: &'a BTreeMap<&'static str, String>,
    pub query: &'a [(String, String)],
    pub body: &'a Value,
    pub caller: &'a Caller,
    pub origin: &'a Origin,
    pub page: &'a Page,
    pub scope: Scope,
    /// What `If-Match` names, where it was sent.
    pub if_match: Option<i64>,
}

impl Call<'_> {
    pub fn body<T: Shape>(&self) -> Result<T, Failure> {
        read_shape(self.body.clone()).map_err(|found| Refusal::violations(found, "/body").into())
    }

    pub fn parameter(&self, name: &str) -> Result<&str, Failure> {
        let value = self.parameters.get(name).map(String::as_str);
        value.ok_or_else(|| Failure::internal(format!("the request has no parameter {name}")))
    }

    pub fn query(&self, name: &str) -> Option<&str> {
        self.query.iter().find(|(known, _)| known == name).map(|(_, value)| value.as_str())
    }

    pub fn asks(&self, flag: &str) -> bool {
        self.query(flag) == Some("true")
    }

    /// Holds the request to the version it was made against.
    pub fn expect_version(&self, current: i64) -> Result<(), Refusal> {
        match self.if_match {
            Some(version) if version != current => {
                Err(Refusal::new(ProblemCode::VersionMismatch).with("currentVersion", current))
            }
            _ => Ok(()),
        }
    }

    /// Records the change in the transaction that makes it.
    pub async fn audited(
        &self,
        tx: &Tx<'_>,
        action: &'static str,
        target: (&'static str, &str),
        metadata: Value,
    ) -> Result<(), Failure> {
        let project = self.scope.project().ok().map(|project| project.id.as_str());
        self.audited_in(tx, action, target, project, metadata).await
    }

    pub async fn audited_in(
        &self,
        tx: &Tx<'_>,
        action: &'static str,
        target: (&'static str, &str),
        project: Option<&str>,
        metadata: Value,
    ) -> Result<(), Failure> {
        let entry = Audited { actor: &self.caller.principal, action, target: Some(target), project, metadata };
        audit(tx, entry, self.origin).await
    }
}

/// What a handler answers: the first status of its request, and no body, where it says nothing else.
#[derive(Default)]
pub struct Answer {
    pub status: Option<u16>,
    pub body: Option<Vec<u8>>,
    pub version: Option<i64>,
    /// What a creating request created.
    pub created: Option<String>,
}

impl Answer {
    pub fn none() -> Self {
        Self::default()
    }

    pub fn of(body: &impl Serialize) -> Result<Self, Failure> {
        Ok(Self { body: Some(serde_json::to_vec(body)?), ..Self::default() })
    }

    pub fn version(mut self, version: i64) -> Self {
        self.version = Some(version);
        self
    }

    pub fn created(mut self, id: impl Into<String>) -> Self {
        self.created = Some(id.into());
        self
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Read,
    /// May run again: its handler asks its transaction and nothing else.
    Write,
    /// Outside a transaction, for what asks the network; one that writes first does so as a write does, its
    /// `Idempotency-Key` included, and commits before the network is asked.
    Check,
    /// Outside a transaction, for a body that is streamed.
    Stream,
}

macro_rules! handlers {
    (
        read { $($read:ident => $read_by:path),* $(,)? }
        write { $($write:ident => $write_by:path $(, again $again_by:path)?);* $(;)? }
        check { $($check:ident => $check_by:path $({ written $written_by:path, again $written_again:path })?),* $(,)? }
        stream { $($stream:ident => $stream_by:path),* $(,)? }
    ) => {
        /// How a request is served; `None` for one that is not.
        pub fn mode_of(id: RequestId) -> Option<Mode> {
            match id {
                $(RequestId::$read => Some(Mode::Read),)*
                $(RequestId::$write => Some(Mode::Write),)*
                $(RequestId::$check => Some(Mode::Check),)*
                $(RequestId::$stream => Some(Mode::Stream),)*
                _ => None,
            }
        }

        pub async fn read(id: RequestId, tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
            match id {
                $(RequestId::$read => Box::pin($read_by(tx, call)).await,)*
                _ => Err(unserved(id)),
            }
        }

        pub async fn write(id: RequestId, tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
            match id {
                $(RequestId::$write => Box::pin($write_by(tx, call)).await,)*
                $($(RequestId::$check => Box::pin($written_by(tx, call)).await,)?)*
                _ => Err(unserved(id)),
            }
        }

        /// Whether a check writes first, in a transaction of its own.
        pub fn writes_first(id: RequestId) -> bool {
            match id {
                $($(RequestId::$check => { let _ = $written_by; true })?)*
                _ => false,
            }
        }

        /// What a creating request created, as it is now; `None` when it is gone.
        pub async fn again(id: RequestId, tx: &Tx<'_>, call: &Call<'_>, created: &str) -> Result<Option<Answer>, Failure> {
            match id {
                $($(RequestId::$write => Box::pin($again_by(tx, call, created)).await,)?)*
                $($(RequestId::$check => Box::pin($written_again(tx, call, created)).await,)?)*
                _ => Err(unserved(id)),
            }
        }

        /// `written` is what a check that writes first wrote.
        pub async fn check(id: RequestId, call: &Call<'_>, written: Option<Answer>) -> Result<Outgoing, Failure> {
            match id {
                $(RequestId::$check => Box::pin($check_by(call, written)).await,)*
                _ => Err(unserved(id)),
            }
        }

        pub async fn stream(
            id: RequestId,
            call: &Call<'_>,
            source: IncomingBody,
            headers: &HeaderMap,
        ) -> Result<Outgoing, Failure> {
            match id {
                $(RequestId::$stream => Box::pin($stream_by(call, source, headers)).await,)*
                _ => Err(unserved(id)),
            }
        }
    };
}

fn unserved(id: RequestId) -> Failure {
    Failure::internal(format!("{id} has no handler"))
}

handlers! {
    read {
        GetAccess => access::get,
        Lookup => access::lookup,
        ListAudit => access::audit,
        ListProjects => projects::list,
        GetProject => projects::get,
        ListProjectPlacements => projects::placements,
        ListStages => stages::list,
        GetStage => stages::get,
        ListPlacements => stages::placements,
        ListApps => apps::list,
        GetApp => apps::get,
        GetDeploymentState => apps::state,
        ListEnvironments => environments::list,
        GetEnvironment => environments::get,
        ListDeployments => deployments::list,
        GetDeployment => deployments::get,
        ListVariables => values::list_variables,
        ListNeeds => values::list_needs,
        GetNeed => values::get_need,
        HeadArchive => archives::head,
        ListTeloVersions => telo_releases::list,
        ListTargets => targets::list,
        GetTarget => targets::get,
        ListTargetEnvironments => targets::environments,
        ListForwards => targets::forwards,
        ListTargetSessions => targets::sessions,
        ListAddresses => addresses::list,
        ListDomains => addresses::list_domains,
        GetDomain => addresses::get_domain,
        ConnectDomain => addresses::connect_domain,
        ListBaseDomains => addresses::list_base_domains,
        GetBaseDomain => addresses::get_base_domain,
        ListVolumes => volumes::list,
        ListProjectVolumes => volumes::list_of_project,
        GetDefaultPlacement => placements::get,
        ListTokens => identity::list_tokens,
        ListTrusts => identity::list_trusts,
    }
    write {
        CreateProject => projects::create, again projects::again;
        UpdateProject => projects::update;
        DeleteProject => projects::delete;
        CreateStage => stages::create, again stages::again;
        UpdateStage => stages::update;
        DeleteStage => stages::delete;
        SetStageOrder => stages::reorder;
        SetDefaultStage => stages::set_default_stage;
        CreateApp => apps::create, again apps::again;
        UpdateApp => apps::update;
        DeleteApp => apps::delete;
        RestoreApp => apps::restore;
        CreateEnvironment => environments::create, again environments::again;
        UpdateEnvironment => environments::update;
        DeleteEnvironment => environments::delete;
        RestoreEnvironment => environments::restore;
        Scale => environments::scale;
        Suspend => environments::suspend;
        Resume => environments::resume;
        CreateDeployment => deployments::create, again deployments::again;
        Promote => operations::promote, again deployments::again;
        Rollback => operations::rollback, again deployments::again;
        Redeploy => operations::redeploy, again deployments::again;
        Restart => operations::restart, again deployments::again;
        CancelDeployment => operations::cancel;
        SetAddress => addresses::set;
        DeleteDomain => addresses::delete_domain;
        CreateBaseDomain => addresses::create_base_domain, again addresses::base_domain_again;
        VerifyBaseDomain => addresses::verify_base_domain;
        DeleteBaseDomain => addresses::delete_base_domain;
        SetVolume => volumes::set;
        DeleteVolume => volumes::delete;
        MoveVolume => volumes::r#move;
        WriteVariables => values::write_variables;
        SetNeed => values::set_need;
        UnsetNeed => values::unset_need;
        CreateTarget => targets::create, again targets::again;
        UpdateTarget => targets::update;
        DeleteTarget => targets::delete;
        TestTarget => targets::test;
        RevokeAgent => targets::revoke;
        DrainTarget => targets::drain;
        UndrainTarget => targets::undrain;
        SetDefaultPlacement => placements::set;
        ClearDefaultPlacement => placements::clear;
        CreateToken => identity::create_token;
        RevokeToken => identity::revoke_token;
        CreateTrust => identity::create_trust, again identity::trust_again;
        DeleteTrust => identity::delete_trust;
    }
    check {
        VerifyDomain => addresses::verify_domain,
        CreateEnrollment => targets::check_enrolled { written targets::enroll, again targets::enroll_again },
        CreateDomain => addresses::check_created_domain { written addresses::create_domain, again addresses::domain_again },
    }
    stream {
        StreamDeploymentEvents => events::follow,
        StreamLogs => logs::follow,
        PutArchive => archives::put,
        GetArchive => archives::get,
    }
}
