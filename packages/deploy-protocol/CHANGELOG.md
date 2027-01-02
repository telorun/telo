# Changelog

## 0.6.0 - 2027-01-02
### Added
* The address helpers are those of the new `@telorun/service-address`, so `InvalidAddressError` is one class whichever package it is imported from.

## 0.5.1 - 2026-12-29
### Fixed
* The published JavaScript holds no comment and is ASCII, so Node keeps it in memory at one byte per character; type declarations keep their documentation.

## 0.5.0 - 2026-12-26
### Added
* Breaking: every `Environment` and `Limits` carries the scale-to-zero members, and `Scale.replicas` is optional.

  - Where nothing scales to zero, answer `scaleToZero` and `scaledToZero` `false` on `Environment` and `scaleToZero: "unavailable"` on `Limits`.
  - Answer `scaleErrorMessage` and `scaleErrorDetail` on `Environment`: the sentence and its detail while `scaleStatus` is `failing`, else null.
  - Read `Scale.replicas` as optional (`Option<i64>` in Rust): a `Scale` names `replicas`, `scaleToZero` or both.
  - List `scale.toZero` to let a deployer change the setting, and refuse a version no connection can start as `version_not_wakeable`.
* Breaking: every `Environment` carries `needOfferings` and every `NeedValues` carries `offering`, for hosts that supply needs from offerings.

  - Without the features, answer `needOfferings: []` and `offering: null`.
  - Read `SetNeedValues.values` as optional: a request gives `values` or `offering`, and both or neither is 422 `validation_failed` at `/body`.
  - `needOfferings` adds the `need-offerings` requests, and `needClaims` lists and deletes the claims made from them.
  - New refusals `need_offering_exists`, `need_claim_exists` and `need_claim_attached`; new outcomes `need_claim_unavailable` and `claim_need_renamed`.
  - A deployment's trigger may be `claims`, and `purge` also deletes need claims.

## 0.4.0 - 2026-12-13
### Added
* A target states the capability machinePorts: whether a public address with no base domain is given a port of its machine. A machine says available, or unavailable behind the operator's own proxy; a Kubernetes cluster says unavailable, A cluster answers hosts only: give the target a base domain. Where it is unavailable the control plane gives no port of the machine and the address is unaddressed with that message, until the target has a base domain.
* Diagnostic gains optional file, line and column (all three or none, file relative to the version's tree); a runtime's binary artifacts cover every operating system of the signed release, libc for linux only.
* Editor sessions: the feature `sessions`; `Discovery.runner`, where a host serves the runner protocol; `Target.sessions` (`{ max, running }`) and `Target.isolated`; `updateTarget`'s `sessions: { max }`; `listTargetSessions` (`GET targets/{target}/sessions`), a target's sessions with each owner; the target capabilities `sessions` and `desktopHost`, and the outcome codes `sessions_unavailable` and `desktop_host_unavailable`.
* Environment.suspendedReason (requested, restored, finished), a resume row in the deployment table for an environment its target reports finished, and recorded_value_erased among resume's refusals.
* Target capability shares (whether a target routes the hosts of shared runs to a share relay) and its outcome code shares_unavailable.
* The vectors and the test host name the agent's Docker script as /agent/docker.sh and the agent's state directory as /var/lib/telo-agent.
* Token prefixes `tin_` (a set-password invite) and `trt_` (a refresh token), §3.4 for a host that is its own authorization server, and the refusal `origin_not_allowed` (403). An `oidc` trust may name no claim, matching every token of its issuer, and `projects: []`, reaching no project; a request that sent either was refused before.
* Version type `source` (`{ type: "source", digest }`): a workspace uploaded as a source archive through the archive routes under its own media type, built by the deployment's telo through deploy contract generation 2 and answered with `archive`, the application archive built from it; a promotion deploys that archive. A release without generation 2 is `telo_version_unsupported`, now also an outcome.
* Where a host's tokens name an authority of its own, `createTarget`, `updateTarget` and `drainTarget` refuse `422 validation_failed` a base domain equal to the host's own name for any target but the one of the machine the host runs on, at `/body/baseDomains/<i>`, `/body/defaultBaseDomain` or `/body/toTargetId`; a refusal vector pins it.

## 0.3.0 - 2026-12-07
### Added
* `TeloVersion` admits a build's unreleased identity, `X+unreleased`, which a host runs only from an unreleased image of its own and otherwise refuses as `telo_version_unsupported` with `minimum` null.

## 0.2.0 - 2026-12-05
### Added
* New package @telorun/deploy-protocol and its Rust crate telorun-deploy-protocol: the contract between a deploy client and a control plane. Its README specifies generation 1 — discovery, credentials and token formats, roles, features, errors, concurrency, idempotency, deployments, promotion between control planes, values, targets and event streams — beside a JSON Schema of every request and response, from which the types, the request table and the codes of both languages are rendered, the helpers both sides need, the validation of a request by that schema, and conformance vectors both run. The npm package also has a conformance runner (@telorun/deploy-protocol/conformance and the telo-deploy-conformance command) and an in-memory host of the ten required requests for testing a client; the crate holds the schema as static data, reads every body as a serde type, closed for a request and open for an answer, and does no I/O.
