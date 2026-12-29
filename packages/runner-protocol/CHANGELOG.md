# Changelog

## 0.5.1 - 2026-12-29
### Fixed
* The published JavaScript holds no comment and is ASCII, so Node keeps it in memory at one byte per character; type declarations keep their documentation.

## 0.5.0 - 2026-12-20
### Added
* The README says a client applies openUrlPort to URLs printed in a run's output, linking a loopback one only at a port the run has an endpoint for.
* The session origin's route event and refusals are specified.
  - A `route` event omits `port` and `app` for the session origin, and a `running` status with a `sessionUrl` is sent only once that origin is routed.
  - The README names the session-origin refusals that mean not served now: 404 unknown_app, 404 host_unrouted and 502 upstream_unreachable, asked again later and never an ending.

## 0.4.0 - 2026-12-13
### Added
* A request body that fails its schema — a member missing, of the wrong type or unknown, or a body that is not JSON — is 400 validation_failed, naming every failing member by JSON pointer, judged before any meaning refusal; invalid_config is only a refused session config. node_modules, .telo and .git as any path segment are outside the workspace contract in every direction: a read, write or delete naming one is 400 invalid_path and a change set holding one is refused whole (this breaks clients that read or wrote those paths through the workspace routes), pinned by new workspace vectors.
* A session agent change no longer ends a run, and the running status's `agent` endpoint is present only while the front reports the agent running.
* A session's agent is an optional member of its session. The `running` status gains `agentStatus` (`{ state: starting | available | unavailable, restarts, code?, reason?, ended? }`), present exactly when the session names an agent, with the codes `agent_port_conflict`, `agent_runtime_unavailable`, `agent_start_failed`, `agent_exited` and `agent_unanswered`; its `agent` endpoint is present exactly while that is `available`. `PUT /v1/sessions/:id/agent` answers `202` while an app declares the agent's port or its telo cannot be had, and starts the agent it already names afresh; `PUT /v1/sessions/:id/apps` no longer refuses an app declaring the agent's port, and the refusal `400 agent_port_conflict` is gone.
* A session's front accepts each DPoP proof once: a proof it took before is 401 invalid_dpop_proof ("the DPoP proof was used before"). Each nonce remembers the proofs it took while it is accepted and is rotated early once it took 4096, so a flood of proofs keeps the front's memory bounded and costs a client in flight at most one use_dpop_nonce retry; outside that window a proof is refused by its nonce. The control plane's own proofs stay judged by nonce alone.
* A share's tunnel at `tunnelUrl` speaks tunnel generation 2 (`telo-share-2`); its secondary hosts are those its run announces in the tunnel's `ports` message, at most 64 hosts per share.
* Refusals are RFC 9457 application/problem+json, the deploy protocol's Problem: type, title, status, code, optional detail and errors with pointers beginning /body, /query/<name> or /path/<parameter>. This breaks every client that reads error and message: read code and detail instead; session_exists (sessionId), telo_version_unavailable and terms_required (terms) are Problem extensions, and the byte channel's in-band refusal carries code instead of error. Adds the front's refusals payload_too_large (413, bodies are bounded at 64 MiB), storage_full (507), workspace_failed and ticket_failed (500), use_dpop_nonce and upgrade_required.
* Session model: a running status carries sessionUrl and sessionFeatures, and the workspace routes, io-tickets, the byte channel and GET /v1/sessions/:id/apps/:app/debug are served at that origin; refusals session_target_missing, session_target_unavailable and overloaded; a port mapping requires env (a request without it is now refused); the debug event leaves the session event stream; a control plane serves /v1 at /runner/v1 with account owners and DPoP-only challenges; a workspace vector set (vectors/workspace.json) pins the tree, change-set and read rules, with node_modules, .telo and .git excluded by contract.
* `sessionUrl` and an endpoint's `url` are written as the session's edge answers: with `:<port>` where that is not 443, and `http://<session id>.localhost:<port>` on a loopback edge. A token for a session origin, and a proof's `htu`, carry that port; `http` only for a host of the client's own computer.
* Shares are specified for a control plane: a share id is 12 of a-z and 0-9, the templates and tunnel URL are under the share target's base domain, and the routes refuse 400 validation_failed, 401, 403 origin_not_allowed, 404 not_found, 404 feature_unsupported, 409 share_target_unavailable (new) and 429 too_many_shares, each detail saying what to do; the route table and vectors/problems.json carry them. Breaking: an unknown, deleted or another owner's share answers 404 not_found, and share_not_found is gone.
* The resume-secret credential is removed: no Authorization Bearer secret for a session, no resumeSecret in the create answer, no POST /v1/sessions/:id/owner, no resume_secret_on_create or identity_required. An owner of a session is always an identity (DPoP). Breaking for a client that held sessions by a secret.

## 0.3.0 - 2026-12-07
### Added
* A /v1 session port mapping now carries the application protocol as `protocol` (`http`, `https`, `grpc`, `mqtt`, ...) with required `transport` (`tcp` | `udp`) and `exposure` (`network` | `local`); a mapping without them is still read with the old meaning (its `protocol` as the transport, `tcp` meaning `http`, exposure `network`). This changes what `protocol` means for implementers of the contract.

## 0.2.0 - 2026-12-05
### Added
* `openUrlPort(url)`, the port of the app's own machine a URL names: the rule deciding the `port` and `reach` of an `openUrl` event, which the README now states.
* The `openUrl` event gains `reach: "public"`: the URL is an address this runner serves the session on, `port` is the port behind it, and a client opens it as written. `reach` is decided once every port change announced before the request is routed or has failed, or 10 seconds have passed since it was announced, judged then by what is served. A client treats a `reach` it does not know as `external`.

## 0.1.1 - 2026-11-29
### Fixed
* The README says how a run that went away with its workload is reported, and that the workspace routes answer 409 session_busy while the workload is being removed or replaced.

## 0.1.0 - 2026-11-22
### Added
* New package: the runner's client-facing /v1 contract — a normative README, runner-protocol-schema.json holding every request, response, event and error shape, and matching TypeScript types — including the share routes (features.shares, POST/GET /v1/shares, DELETE /v1/shares/{id}), whose name and application are at most 512 characters. The README links the share tunnel's protocol spec. It has no dependencies.
