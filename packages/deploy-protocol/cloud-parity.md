# Telo Cloud's routes

Every deploy route of Telo Cloud's API and the request of the [protocol](./README.md) it becomes, so that a client of the protocol loses nothing when Telo Cloud serves it. Cloud's paths are below `/api/v1/accounts/{account}`, or `/api/v1` where they name no account; the account is the path of the address (`https://console.telo.cloud/acme`) and appears in no request. Each vector is the example of that name in [`conformance/requests.json`](./conformance/requests.json).

<!-- begin parity -->

| Telo Cloud | Protocol | Feature | Vector | Difference |
| --- | --- | --- | --- | --- |
| `GET /principal` | `getAccess` `GET access` | required | `get-access-per-project` | `role` is null and each project gives its own; permissions of the account are what its requests answer. |
| `GET /features` | `discover` `GET /.well-known/telo-deploy` | required | `discover` | What an account may use is what the host advertises at the account's address. |
| `GET /audit-log` | `listAudit` `GET audit` | `audit` | `list-audit` |  |
| `GET /projects` | `listProjects` `GET projects` | required | `list-projects` |  |
| `POST /projects` | `createProject` `POST projects` | `projects.create` | `create-project-placed` | Its repository and registry name are set through Cloud's own API. |
| `GET /projects/{project}` | `getProject` `GET projects/{project}` | `projects.create` | `get-project` |  |
| `PATCH /projects/{project}` | `updateProject` `PATCH projects/{project}` | `projects.create` | `update-project` |  |
| `DELETE /projects/{project}` | `deleteProject` `DELETE projects/{project}` | `projects.create` | `delete-project` |  |
| `GET /project-placements` | `listProjectPlacements` `GET project-placements` | `projects.create` | `list-project-placements` |  |
| `GET /default-placement` | `getDefaultPlacement` `GET default-placement` | `defaultPlacement` | `get-default-placement` |  |
| `PUT /default-placement` | `setDefaultPlacement` `PUT default-placement` | `defaultPlacement` | `set-default-placement` |  |
| `DELETE /default-placement` | `clearDefaultPlacement` `DELETE default-placement` | `defaultPlacement` | `clear-default-placement` |  |
| `GET /projects/{project}/placements` | `listPlacements` `GET projects/{project}/placements` | `stages.create` | `list-placements` |  |
| `GET /projects/{project}/stages` | `listStages` `GET projects/{project}/stages` | required | `list-stages` |  |
| `POST /projects/{project}/stages` | `createStage` `POST projects/{project}/stages` | `stages.create` | `create-stage-subscription` |  |
| `PUT /projects/{project}/stages/order` | `setStageOrder` `PUT projects/{project}/stages/order` | `stages.order` | `set-stage-order` | Takes `If-Match` with the project's version. |
| `GET /projects/{project}/stages/{stage}` | `getStage` `GET stages/{stage}` | `stages.create` | `get-stage` | Addressed by the stage alone. |
| `PATCH /projects/{project}/stages/{stage}` | `updateStage` `PATCH stages/{stage}` | `stages.create` | `update-stage` |  |
| `DELETE /projects/{project}/stages/{stage}` | `deleteStage` `DELETE stages/{stage}` | `stages.create` | `delete-stage` |  |
| `GET /projects/{project}/apps` | `listApps` `GET projects/{project}/apps` | required | `list-apps` |  |
| `POST /projects/{project}/apps` | `createApp` `POST projects/{project}/apps` | `apps.create` | `create-app-oci` | An app of a module of the project is made by publishing the module, through Cloud's own API. |
| `GET /projects/{project}/apps/{app}` | `getApp` `GET apps/{app}` | `apps.create` | `get-app` |  |
| `PATCH /projects/{project}/apps/{app}` | `updateApp` `PATCH apps/{app}` | `apps.create` | `update-app-moved` | A source that is fixed is `app_source_mismatch`. |
| `DELETE /projects/{project}/apps/{app}` | `deleteApp` `DELETE apps/{app}` | `apps.create` | `delete-app-purged` | Destroyed at once: `restorableUntil` is null; refused as `environment_exists` while one runs. |
| `GET /projects/{project}/apps/{app}/environments` | `listEnvironments` `GET apps/{app}/environments` | `apps.create` | `list-environments-deleted` |  |
| `POST /projects/{project}/apps/{app}/environments` | `createEnvironment` `POST apps/{app}/environments` | `apps.create` | `create-environment` |  |
| `GET /projects/{project}/environments/{env}` | `getEnvironment` `GET environments/{environment}` | required | `get-environment-changed-unnamed` | `configChangedSinceDeploy` is `configurationChanged`, its lists empty. |
| `PATCH /projects/{project}/environments/{env}` | `updateEnvironment` `PATCH environments/{environment}` | `resources` | `update-environment` | Cloud fixes the timeouts: `Environment.timeouts` is null. |
| `DELETE /projects/{project}/environments/{env}` | `deleteEnvironment` `DELETE environments/{environment}` | `apps.create` | `delete-environment` |  |
| `POST /projects/{project}/environments/{env}/restore` | `restoreEnvironment` `POST environments/{environment}/restore` | `restore` | `restore-environment` |  |
| `GET /projects/{project}/deployment-state` | `getDeploymentState` `GET projects/{project}/deployment-state` | `deploymentState` | `get-deployment-state` |  |
| `GET /projects/{project}/environments/{env}/deployments` | `listDeployments` `GET environments/{environment}/deployments` | required | `list-deployments` |  |
| `POST /projects/{project}/environments/{env}/deployments` | `createDeployment` `POST environments/{environment}/deployments` | required | `deploy-oci` | `{ version }` is `{ type: "oci", version }`, `ref` the app's. |
| `GET /projects/{project}/deployments/{dep}` | `getDeployment` `GET deployments/{deployment}` | required | `get-deployment` | `kernelImage` is the image artifact of `runtime`; `config` is `spec.variables`; `promotedFromId` and `rollbackOfId` are `sourceDeploymentId`. |
| `POST /projects/{project}/deployments/{dep}/cancel` | `cancelDeployment` `POST deployments/{deployment}/cancel` | `cancel` | `cancel-deployment` |  |
| `GET /projects/{project}/deployments/{dep}/events` | `streamDeploymentEvents` `GET deployments/{deployment}/events` | `events` | `stream-deployment-events` |  |
| `POST /projects/{project}/environments/{env}/promote` | `promote` `POST environments/{environment}/promote` | `promote` | `promote` | `sourceDeploymentId` is required. |
| `POST /projects/{project}/environments/{env}/rollback` | `rollback` `POST environments/{environment}/rollback` | `rollback` | `rollback-named` |  |
| `POST /projects/{project}/environments/{env}/redeploy` | `redeploy` `POST environments/{environment}/redeploy` | `redeploy` | `redeploy` |  |
| `POST /projects/{project}/environments/{env}/restart` | `restart` `POST environments/{environment}/restart` | `restart` | `restart` |  |
| `POST /projects/{project}/environments/{env}/suspend` | `suspend` `POST environments/{environment}/suspend` | `suspend` | `suspend` |  |
| `POST /projects/{project}/environments/{env}/resume` | `resume` `POST environments/{environment}/resume` | `suspend` | `resume` |  |
| `POST /projects/{project}/environments/{env}/scale` | `scale` `POST environments/{environment}/scale` | `scale` | `scale` | `replicas` is optional beside `scaleToZero`, which needs the feature `scale.toZero`; a `Scale` naming neither is 400 `validation_failed`. |
| `GET /projects/{project}/environments/{env}/logs` | `streamLogs` `GET environments/{environment}/logs` | `logs` | `stream-logs` |  |
| `GET /projects/{project}/environments/{env}/config` | `listVariables` `GET environments/{environment}/variables` | `variables` | `list-variables` |  |
| `GET /projects/{project}/environments/{env}/config/{key}` | `listVariables` `GET environments/{environment}/variables` | `variables` | `list-variables-named` | `?name=`. |
| `PUT /projects/{project}/environments/{env}/config/{key}` | `writeVariables` `PATCH environments/{environment}/variables` | `variables` | `set-variables` | `set`, for any number of names at once. |
| `DELETE /projects/{project}/environments/{env}/config/{key}` | `writeVariables` `PATCH environments/{environment}/variables` | `variables` | `unset-variable-erased` | `unset`, for any number of names at once. |
| `GET /projects/{project}/environments/{env}/needs` | `listNeeds` `GET environments/{environment}/needs` | `needs` | `list-needs` |  |
| `GET /projects/{project}/environments/{env}/needs/{need}` | `getNeed` `GET environments/{environment}/needs/{need}` | `needs` | `get-need` | Answers the `offering` a need names, null for values of its own. |
| `PUT /projects/{project}/environments/{env}/needs/{need}` | `setNeed` `PUT environments/{environment}/needs/{need}` | `needs` | `set-need` | Takes `offering` instead of `values`, with the feature `needOfferings`; both is 422 `validation_failed` at `/body`. |
| `DELETE /projects/{project}/environments/{env}/needs/{need}` | `unsetNeed` `DELETE environments/{environment}/needs/{need}` | `needs` | `unset-need` |  |
| `GET /projects/{project}/environments/{env}/addresses` | `listAddresses` `GET environments/{environment}/addresses` | `addresses` | `list-addresses` |  |
| `PUT /projects/{project}/environments/{env}/addresses/{need}` | `setAddress` `PUT environments/{environment}/addresses/{need}` | `addresses` | `set-address` | `refusals` is `errors`, each entry's `code` the reason. |
| `GET /projects/{project}/environments/{env}/domains` | `listDomains` `GET environments/{environment}/domains` | `domains` | `list-domains` |  |
| `POST /projects/{project}/environments/{env}/domains` | `createDomain` `POST environments/{environment}/domains` | `domains` | `create-domain` | `assign` assigns it once it is verified. |
| `GET /projects/{project}/environments/{env}/domains/{domain}` | `getDomain` `GET environments/{environment}/domains/{domain}` | `domains` | `get-domain` |  |
| `DELETE /projects/{project}/environments/{env}/domains/{domain}` | `deleteDomain` `DELETE environments/{environment}/domains/{domain}` | `domains` | `delete-domain` |  |
| `POST /projects/{project}/environments/{env}/domains/{domain}/verify` | `verifyDomain` `POST environments/{environment}/domains/{domain}/verify` | `domains` | `verify-domain` |  |
| `GET /projects/{project}/environments/{env}/domains/{domain}/connect` | `connectDomain` `GET environments/{environment}/domains/{domain}/connect` | `domains` | `connect-domain` |  |
| `GET /projects/{project}/environments/{env}/volumes` | `listVolumes` `GET environments/{environment}/volumes` | `volumes` | `list-volumes` |  |
| `PUT /projects/{project}/environments/{env}/volumes/by-need/{need}` | `setVolume` `PUT environments/{environment}/volumes/by-need/{need}` | `volumes` | `set-volume` |  |
| `DELETE /projects/{project}/environments/{env}/volumes/{volume}` | `deleteVolume` `DELETE environments/{environment}/volumes/{volume}` | `volumes` | `delete-volume` |  |
| `POST /projects/{project}/environments/{env}/volumes/{volume}/move` | `moveVolume` `POST environments/{environment}/volumes/{volume}/move` | `volumes.move` | `move-volume` |  |
| `GET /projects/{project}/volumes` | `listProjectVolumes` `GET projects/{project}/volumes` | `volumes` | `list-project-volumes` |  |
| `GET /projects/{project}/environments/{env}/need-claims` | `listNeedClaims` `GET environments/{environment}/need-claims` | `needClaims` | `list-need-claims` | New with the feature `needClaims`; Cloud serves it at the protocol's own path. |
| `DELETE /projects/{project}/environments/{env}/need-claims/{claim}` | `deleteNeedClaim` `DELETE environments/{environment}/need-claims/{claim}` | `needClaims` | `delete-need-claim` | New with the feature `needClaims`; Cloud serves it at the protocol's own path. |
| `GET /projects/{project}/need-claims` | `listProjectNeedClaims` `GET projects/{project}/need-claims` | `needClaims` | `list-project-need-claims` | New with the feature `needClaims`; Cloud serves it at the protocol's own path. |
| `GET /target-drivers` | `listTargets` `GET targets` | `targets` | `list-targets-drivers` | `drivers` of the first page. |
| `GET /target-drivers/{driver}/setup` | `listTargets` `GET targets` | `targets` | `list-targets` | `setup` and `requirements` of the driver. |
| `GET /targets` | `listTargets` `GET targets` | `targets` | `list-targets` |  |
| `POST /targets` | `createTarget` `POST targets` | `targets` | `create-target-direct` | `config` is `settings`. |
| `GET /targets/{t}` | `getTarget` `GET targets/{target}` | `targets` | `get-target` |  |
| `PATCH /targets/{t}` | `updateTarget` `PATCH targets/{target}` | `targets` | `update-target` | `capacity` is what a hosting tier is backed by, set through Cloud's own API. |
| `DELETE /targets/{t}` | `deleteTarget` `DELETE targets/{target}` | `targets` | `delete-target` |  |
| `POST /targets/{t}/test` | `testTarget` `POST targets/{target}/test` | `targets` | `test-target` |  |
| `POST /targets/{t}/agent-enrollment` | `createEnrollment` `POST targets/{target}/enrollments` | `targets` | `create-enrollment` | `command` is an entry of `commands`. |
| `DELETE /targets/{t}/agent` | `revokeAgent` `DELETE targets/{target}/agent` | `targets` | `revoke-agent` |  |
| `GET /base-domains` | `listBaseDomains` `GET base-domains` | `baseDomains` | `list-base-domains` |  |
| `POST /base-domains` | `createBaseDomain` `POST base-domains` | `baseDomains` | `create-base-domain` |  |
| `GET /base-domains/{domain}` | `getBaseDomain` `GET base-domains/{baseDomain}` | `baseDomains` | `get-base-domain` |  |
| `DELETE /base-domains/{domain}` | `deleteBaseDomain` `DELETE base-domains/{baseDomain}` | `baseDomains` | `delete-base-domain` |  |
| `POST /base-domains/{domain}/verify` | `verifyBaseDomain` `POST base-domains/{baseDomain}/verify` | `baseDomains` | `verify-base-domain` |  |
| `GET /need-offerings` | `listNeedOfferings` `GET need-offerings` | `needOfferings` | `list-need-offerings` | New with the feature `needOfferings`; Cloud serves it at the protocol's own path. |
| `POST /need-offerings` | `createNeedOffering` `POST need-offerings` | `needOfferings` | `create-need-offering` | New with the feature `needOfferings`; Cloud serves it at the protocol's own path. |
| `GET /need-offerings/{offering}` | `getNeedOffering` `GET need-offerings/{offering}` | `needOfferings` | `get-need-offering` | New with the feature `needOfferings`; Cloud serves it at the protocol's own path. |
| `PATCH /need-offerings/{offering}` | `updateNeedOffering` `PATCH need-offerings/{offering}` | `needOfferings` | `update-need-offering-closed` | New with the feature `needOfferings`; Cloud serves it at the protocol's own path. |
| `DELETE /need-offerings/{offering}` | `deleteNeedOffering` `DELETE need-offerings/{offering}` | `needOfferings` | `delete-need-offering` | New with the feature `needOfferings`; Cloud serves it at the protocol's own path. |

<!-- end parity -->

## Codes

Cloud's codes and the ones of the protocol. Both sets are open: a host may answer a code of its own, and a client acts on the status.

<!-- begin parity-codes -->

| Telo Cloud | Protocol |
| --- | --- |
| `session_required`, `invalid_token` | `unauthorized` |
| `insufficient_permission`, `insufficient_role`, `entitlement_required` | `insufficient_role` |
| `slug_unavailable`, `resource_exists` | `slug_taken` |
| `stage_order_conflict`, `version_mismatch` | `version_mismatch` |
| `target_in_use`, `target_attached_to_tier`, `environments_running`, `environment_exists` | `environment_exists` |
| `no_rollback_candidate`, `invalid_rollback_target` | `rollback_candidate_missing` |
| `source_has_no_deployment`, `no_current_deployment` | `current_deployment_missing` |
| `invalid_promotion_source` | `promotion_source_invalid` |
| `placement_required`, `placement_not_usable`, `target_not_ready`, `subscription_ended` | `placement_required` |
| `source_is_project_module`, `source_fixed` | `app_source_mismatch` |
| `source_not_accessible`, `version_not_published`, `source_unresolvable` | `version_unavailable` (as an outcome, `import_unreachable`) |
| `invalid_config_key` | `variable_reserved` (`variable_name_invalid` for one that is no name; as an outcome, `inputs_invalid`) |
| `config_limit_exceeded`, `invalid_need`, `invalid_offering`, `invalid_stage`, `managed_by_stage`, `volume_too_small`, `volume_shrink`, `volume_access_mismatch`, `volume_not_expandable`, `volume_offering_fixed` | `validation_failed` (422) |
| `domain_exists`, `domain_taken`, `domain_limit_reached` | `address_in_use` (`capacity_exceeded` for a limit) |
| `base_domain_exists`, `base_domain_taken`, `base_domain_in_use`, `routing_in_use` | `base_domain_in_use` |
| `volume_attached`, `volume_need_taken` | `volume_attached` |
| `need_not_found` | `not_found` |
| `target_not_agent_reached` | `feature_unsupported` |
| `storage_unavailable`, `storage_offering_required` | `storage_unavailable` |
| `storage_single_writer` | `storage_single_writer` |
| `volume_need_renamed` | `volume_need_renamed` |
| `need_offering_exists` | `need_offering_exists` |
| `need_claim_exists` | `need_claim_exists` |
| `need_claim_attached` | `need_claim_attached` |
| `need_claim_unavailable` | `need_claim_unavailable` |
| `claim_need_renamed` | `claim_need_renamed` |
| `tier_limit_exceeded`, `tier_capacity_exhausted`, `stage_limit_reached`, `volume_limit_exceeded`, `resource_limit_reached`, `address_limit_exceeded` | `capacity_exceeded` |
| `needs_unmet` | `inputs_missing` |
| `needs_conflict` | `inputs_invalid` |
| `needs_report_pending`, `needs_report_unavailable` | `preparation_failed` |
| `target_address_forbidden`, `target_unreachable`, `tier_unavailable` | `target_unreachable` |
| `apply_failed` | `apply_failed` |
| `instance_start_failed` | `instance_start_failed` |
| `rollout_failed`, `release_outdated` | `rollout_failed` |
| `rollout_timeout` | `rollout_timeout` |
| `routing_unavailable`, `addresses_not_fixed` | `routing_unavailable` |
| `logs_unavailable` | no refusal: `streamLogs` answers 204 |
| `log_stream_limit_reached`, `rate_limited` | `rate_limited` |
| `overloaded` | `overloaded` |
| `dns_unavailable` | `internal_error` (503, or `lastCheck.code`) |
| `identity_provider_unavailable`, `directory_resyncing`, `agent_install_unavailable` | `internal_error` (503) |

<!-- end parity-codes -->

## Outside

What a hosted platform does besides deploying has no request in the protocol and stays in Cloud's own API:

- hosting tiers, subscriptions and billing (`/tiers…`, `/catalog/tiers…`, `/subscriptions…`, `/provider`); a subscription is only named, as a placement
- repositories (`/projects/{project}/repository…`, `/repository-authorizations…`, `/repository-providers…`)
- publications and the registry (`/projects/{project}/modules…`, `/projects/{project}/publications…`, `/registry/…`)
- accounts and organisations (`/orgs…`, `/principal/accounts…`): the protocol has none
- Cloud's member routes (`/projects/{project}/members…`): a project's members and invitations are the protocol's (feature `members`), with requests of their own
- sessions of the browser and of the editor (`/session…`, `/runners…`)
