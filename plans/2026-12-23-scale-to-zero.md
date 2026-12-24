---
status: done
priority: high
depends-on: []
packages: [packages/deploy-protocol, cli, docs]
refinement: ready
---

# Scale to zero: the deploy protocol and the CLI

## Problem

A deployed environment runs its instances all the time, even when it answers one request a day: a webhook receiver, an admin tool, a preview environment, a need provisioner called only when a claim changes. Every host pays their memory and processes for nothing. A deployer has no way to say "start this when someone connects, stop it when nobody has for a while", which Knative, KEDA, Azure Container Apps and Cloud Run all offer as scale to zero.

A host offering a free plan also needs to make scale to zero the rule rather than an option: every environment it hosts scales to zero and cannot be turned to always on, while the control plane's own admin (the tenant) cannot lift that.

This is the telo half: the deploy protocol's contract and the `telo deploy` commands. The agent's activator, the idle period, the cap's source in the agent's configuration, the drivers and Studio are `plans/2026-12-23-scale-to-zero.md` in telorun/platform, which builds on the telo release carrying this one.

## Constraints

None.

## Surface

**Added**

- `Scale.scaleToZero?` — boolean: turn scale to zero on or off in place; 422 `validation_failed` at `/body/scaleToZero` for `false` where `required` and `true` where `unavailable`.
- `Environment.scaleToZero` — the setting in force: true where `limits.scaleToZero` is `required`, false where `unavailable`, the stored value where `optional`.
- `Environment.scaledToZero` — true from when the last instance stopped for want of connections until an instance is ready again.
- `Environment.scaleErrorMessage`, `Environment.scaleErrorDetail` — string or null: why the scale or the start failed, a sentence and its own words (at most 1000 characters), beside `scaleErrorCode`.
- `Limits.scaleToZero` — string, known `required`, `optional`, `unavailable`, on every `Limits` (`PlacementOption`, `Environment`, `DefaultPlacement`).
- Deploy-protocol feature `scale.toZero` — advertises "scaling to zero", the request member `/body/scaleToZero` of `scale`; a host listing it lists `scale`.
- Outcome `version_not_wakeable` (side `app`) — a deployment outcome, a `scaleErrorCode`, and a 409 refusal of `scale`.
- CLI: `telo deploy scale [app] --scale-to-zero` / `--no-scale-to-zero`; the usage refusal `Nothing to change: give --replicas, --scale-to-zero or --no-scale-to-zero.`; the `scale` line's `scales to zero` / `always on`; `telo deploy status`'s sublines `state  scaled to zero`, `state  scales to zero when idle` and `scale  failing  <scaleErrorCode>` with the message and detail beneath; `telo deploy logs`'s `<app> is scaled to zero in <stage>.`; `scaleToZero`, `scaledToZero`, `scaleErrorMessage` and `scaleErrorDetail` in `telo deploy scale -o json`'s `environment`, and those with `scaleStatus` and `scaleErrorCode` on each stage of `telo deploy status -o json`.

**Changed**

- `Scale.replicas` — optional; a `Scale` names `replicas`, `scaleToZero` or both (400 `validation_failed` at `/body` for neither).
- `Environment.replicas` — "instances asked for while it runs; the instances a connection starts while scaled to zero".
- `Environment.readyReplicas` — 0 while scaled to zero.
- `Environment.scaleStatus` — "whether what runs is what was asked: `replicas` instances, none while scaled to zero; while scaled to zero, whether the last start on a connection failed".
- `Environment.health`, `Environment.healthCheckedAt` — keep the last observed value and its time while scaled to zero.
- `streamLogs` — 204 only when the environment is suspended or nothing is deployed there; scaled to zero it answers a stream.
- `scale` request — its refusals gain `version_not_wakeable`.
- `telo deploy scale` — `--replicas` is optional beside `--scale-to-zero`.

**Removed**

None.

## Vocabulary

None.

## Impact

**Performance:** None.
**Complexity:** one boolean on `Scale` and `Environment`, one state member, a failure's message and detail beside its code, a three-value cap on `Limits`, one feature and one outcome code, and a short §9 rule set tying them to transitions, deployments, suspension and health; vectors in Node and Rust hold the shapes, and `scale.toZero` checks in the conformance runner hold a live host to what shows without waiting out an idle period; two CLI flags, a changed `scale` line, three `status` sublines and one `logs` line.

## Solution

### The contract

`scaleToZero` is an environment setting changed in place through `scale`, as `replicas` is; the last write wins for each member separately. With it in force, the environment returns to zero instances after the host's **idle period** with no open TCP connection to any of its network ports, and the next connection starts `replicas` instances. The period is the host's and documented by it. The application binds `ports.X` as today and is not told it was started on demand — but scaling to zero stops its background work (timers, schedules, queue consumers) and loses in-process state, and UDP traffic neither wakes it nor keeps it running. The README and `docs/deploy/overview.md` say so.

Every host serves `Environment.scaleToZero`, `Environment.scaledToZero` and `Limits.scaleToZero`; one that does no scale to zero answers `false`, `false` and `unavailable`. The feature `scale.toZero` advertises the request member only; a client sends it only when it is listed. A host may force scale to zero (`required`) without listing the feature.

**The waking connection is held.** So is every other to those ports from when the last instances begin to stop until an instance is ready. Each is then passed to an instance with everything it sent, or closed when the start it waits for fails. How many are held at once is the host's, and so is how long its own edge waits for an answer; it documents both.

**Wakeable.** A version is wakeable when the application it holds declares at least one port with `transport` `tcp` and `exposure` `network`, as the deploy contract states them (§2.1). The host judges it from what it built or read; the host's port assignment (`DeploymentSpec.ports`) says nothing about it. A version whose declarations the host cannot read is not wakeable, and a host that reads no version's declarations serves `Limits.scaleToZero: unavailable`.

- **A deployment** of a version that is not wakeable, other than a `rollback`, fails with the outcome `version_not_wakeable` where scale to zero is in force and the environment's current version is wakeable or absent; what served before still serves. It is judged once, when the version's declarations are known and before anything is applied. A `rollback` is not judged: its version was already healthy in this environment.
- **Where the current version is itself not wakeable**, because a cap came later, a drain or a stage's move brought it onto a capped placement, or a rollback returned to it, it is never stopped: it runs and reports `scaleStatus: failing` with `scaleErrorCode: version_not_wakeable` until a wakeable version is current or scale to zero is off. Every deployment into it goes on, whatever its trigger, so it can be patched, restarted, rolled back and drained. A `scale` of its `replicas` is carried out, and one that fails is reported with its own code, message and detail; `version_not_wakeable` is what is reported while no other failure stands.
- **`scale` with `scaleToZero: true`** is 409 `version_not_wakeable` when it would turn the setting on while the current version is not wakeable. Where the setting is in force already the value is stored; with no current version it is accepted, and the first deployment is judged.

**Transitions.** Zero is entered only by idling out; leaving it is a start like a `replicas` increase.

- **Coming into force while running** (`scale` true, or a cap becoming `required`): it takes effect after the next idle period. Until then `scaledToZero` is false, `readyReplicas` the running count, `scaleStatus` `applied`.
- **Going out of force while at zero** (`scale` false, a cap becoming `unavailable`, or a cap lifting to `optional` over a stored false): `scaledToZero` turns false at once and `replicas` instances start — `scaleStatus` `pending` until ready, then `applied`, or `failing` with `rollout_failed`, `rollout_timeout` or `instance_start_failed`.

**State.**

- `scaledToZero` is true from when the last instance stopped for want of connections until an instance is ready again; it is false while suspended and where scale to zero is not in force. While it is true `readyReplicas` is 0, and `scaleStatus` is `applied` unless the last start failed.
- **A start on a connection changes no member until it ends.** Once an instance is ready, `scaledToZero` is false and any failure cleared; `scaleStatus` is `pending` until `replicas` are ready, then `applied`. A start that fails leaves `scaledToZero: true` with `scaleStatus: failing` and `rollout_failed`, `rollout_timeout` or `instance_start_failed`; the next connection tries again, and the failure stays through every retry until one succeeds. A `scale` answers the status as it stands. How often the host tries is the host's.
- **A failure says why.** While `scaleStatus` is `failing`, whatever failed, `scaleErrorMessage` is one complete sentence as in §8.4 and `scaleErrorDetail` what failed in its own words, withheld by the side of the code as there and null when the host has nothing to tell. Both are null otherwise.
- **Output.** `streamLogs` on an environment at zero answers 200: what the host still has of stopped instances, which may be nothing, then `end`; or, following, `live` and then the output of the instances the next connection starts. Following does not wake it. No host has to keep the output of stopped instances.
- **Suspension wins.** A suspended environment has `scaledToZero: false` and no connection wakes it; `resume` starts instances as today, which then idle out.
- **Every deployment starts instances.** Deploy, promote, rollback, redeploy, restart, a drain and a resume deployment wake a scaled-to-zero environment, roll out to `healthy` as today, then idle out. `scaledToZero` stays true until an instance of the deployment is ready, and after a failed one. Nothing is applied while at zero, so `healthy` always means it served.
- A `scale` changing only `replicas` while at zero changes the count a connection starts and wakes nothing.
- `health` keeps its last observed value while scaled to zero, `healthCheckedAt` that check's time.

### The cap

Where an environment runs caps the setting through `Limits`, as it caps `instances`, `cpuMillicores` and `memoryMiB`: `Limits.scaleToZero` is `required` (every environment there scales to zero), `optional` (the deployer chooses) or `unavailable` (the host or its agent cannot). A new environment stores `false`; under `required` it serves `true`. Where the cap comes from is the host's own: on a self-hosted control plane, the agent's configuration and the target's settings (the platform half).

- On `scale`, `false` where `required` and `true` where `unavailable` are 422 `validation_failed` at `/body/scaleToZero`.
- **An environment already there when its placement's cap changes follows it, without a refusal.** Its stored setting is never rewritten: `Environment.scaleToZero` serves the value in force, and lifting the cap brings back what was stored. The transitions above apply; a version that is not wakeable stays running and deployable.

### CLI

`telo deploy scale shop-admin -s production --scale-to-zero` turns it on, `--no-scale-to-zero` off; `--replicas` may stand beside either, and giving none of the three is a usage refusal (exit 2, printed after the command's usage) that sends nothing. Against a host not listing `scale.toZero` the flag fails before sending, `ERR_DEPLOY_FEATURE_UNSUPPORTED`. A refusal by the host is printed as the host answers it. The `scale` line is `replicas <N>  scales to zero | always on  <scaleStatus>[  <code>]`.

`telo deploy status` prints at most one `state` line beneath a stage, the first that applies: a suspended one's as today; `state  scaled to zero` while `scaledToZero`; `state  scales to zero when idle` while `scaleToZero` is on and `scaleStatus` is not `failing`. After it, while `scaleStatus` is `failing` (a failed `replicas` change included; nothing for `pending`), comes `scale  failing  <scaleErrorCode>`, with the message and then each line of the detail beneath it, indented two further. Under `-o json` every stage carries `scaleToZero`, `scaledToZero`, `scaleStatus`, `scaleErrorCode`, `scaleErrorMessage` and `scaleErrorDetail` as the host served them, null where the app is not in the stage.

`telo deploy logs` on an environment at zero prints `<app> is scaled to zero in <stage>.` on stderr before the stream.

### Documentation and release

- The deploy-protocol README: the §4 feature row and its implication sentence; the §6 sentence on outcome codes that are also refusals names `version_not_wakeable` on `scale`, as does the `scale` request row; the §8.4 outcome row (`version_not_wakeable`, side `app`, "The version is not wakeable (§9), and its environment scales to zero, so no connection could start it."; sentence "Nothing can start this app on demand: it declares no TCP port open to the network."); a §8.1 sentence that a deployment into a scaled-to-zero environment starts its instances; the §9 rules above; the `streamLogs` row and the 204 lines of §16; the member tables, with the values a host without the feature answers.
- `cloud-parity`, the schema and the conformance vectors: a `Scale` with only `scaleToZero`; an empty `Scale` (400); `false` under `required` and `true` under `unavailable` (422); `true` under `optional` on a running environment (200, `scaledToZero: false`); `true` with no current version (200); a stored `false` served `true` under `required`, and `false` again once `optional`; the 409 `version_not_wakeable`; an `Environment` scaled to zero; `false` at zero (`pending`, then `failing` with `rollout_failed`); a suspended one with scale to zero in force (`scaledToZero: false`); one after a failed start (`failing`, `rollout_failed`, with its message and detail); a capped environment running a version that is not wakeable (`failing`, `version_not_wakeable`, `scaledToZero: false`); and an `Environment` from a host without the feature (`false`, `false`, `unavailable`).
- The conformance runner gains `scale.toZero` checks against a live host, on its scratch environment: where `optional`, `true` answers `scaleToZero: true` with `scaledToZero: false`, and the stored value is put back; where `required`, `false` is refused at `/body/scaleToZero`. The package's in-memory full host serves the feature so the checks run in its own tests.
- `docs/deploy/overview.md`: a short section on scale to zero, the flags, a placement's cap, the `status` sublines, that a request arriving at zero waits for the start (and that a proxy in front may give up sooner), that output from before an idle-out is not kept so what is worth keeping goes to a log sink, what a worker already running does when its placement becomes capped, that a release adding a TCP port makes it scale to zero and `telo deploy rollback` returns it to running always on, and what stops with the instances, linking the platform's page for host behaviour.
- `docs/authoring-primer.md` only if it describes `telo deploy scale`.
- Benefits ledger, under **Telo itself**: **Scale to zero** — `telo deploy scale --scale-to-zero` runs an environment only while connections arrive and holds the one that wakes it until the app is ready, with no manifest change; its background work stops while it is at zero.
- An `Added` fragment via `telo release add` for `packages/deploy-protocol` and for `cli`.

### Verify

- The conformance vectors pass in Node and Rust, and the runner's `scale.toZero` checks pass against the in-memory full host under `optional` and under `required`.
- `telo deploy scale --scale-to-zero` sends `{ "scaleToZero": true }`, `--no-scale-to-zero` sends `false`, none of the three flags exits 2 with nothing sent, and against a stub host without the feature the CLI fails before sending.
- Against a stub host refusing `false` at `/body/scaleToZero`, `--no-scale-to-zero` prints the refusal and exits 1.
- Against a stub host, `telo deploy status` prints `state  scaled to zero` at zero, `state  scales to zero when idle` while awake with the setting on, nothing extra where it is off, and only the suspension while suspended; `failing` / `rollout_failed` at zero prints `state  scaled to zero` and the `scale` line with its message and a two-line detail; `failing` while awake prints the `scale` lines alone; `pending` prints no `scale` line; `-o json` carries the six members on every stage.
- `telo deploy logs` against a scaled-to-zero stub prints `<app> is scaled to zero in <stage>.`, not `runs nowhere`, and exits 0.

## Decisions

- **A boolean with a host-owned period, not a number of seconds.** Established systems converge on a minimum count of 0 with the idle period left to the platform (Cloud Run fixes it; Knative sets it cluster-wide), and on a switch beside the count (KEDA `idleReplicaCount`, Fly.io `auto_stop_machines`). A per-environment period loses: nothing in the Problem needs it, and it brings a nullable maximum, lowering arithmetic and an above-maximum refusal; it can be added later as an optional member. `minReplicas: 0` loses: Telo's `replicas` is a fixed count, so a minimum has only two meaningful values.
- **A deployment setting, not manifest vocabulary.** Trading cold starts for idle cost is the operator's choice, as min-instances is in Cloud Run; the manifest stays as it is.
- **Set through `scale` only, not at creation.** `scale` straight after creating an environment, or before its first deployment, does the same.
- **Scaled to zero is `applied`, not a status of its own**: it is the state asked for, and `scaledToZero` tells it apart.
- **Zero is reached only by idling out.** Stopping at once on `scale` loses: it cuts open connections on every change.
- **The cap is a placement limit.** A control-plane-wide setting loses: it cannot differ per placement, so a tenant's own machine would be capped too, and it is a second mechanism beside `Limits`.
- **Existing environments follow a changed cap, not reported over the limit**: reporting them would leave a downgraded host's environments always on until each is redeployed, and a cap that skips existing environments is not the host's rule. A version that cannot be woken keeps running and says so, since stopping it is an outage nothing can repair, and stays deployable: refusing its next version would block a fix or a rotated secret while the old build runs on, and save the host nothing. Never refusing loses: a capped placement would take new always-on workers. Refusing a rollback loses: a worker that once gained a TCP port could never run always on there again, while exempting it admits nothing the host had not admitted before.
- **The members are always served; the feature gates the request.** Optional members lose: every client would read two encodings of one state.
- **Only the host judges wakeable, from the declarations it already holds.** Publishing the declared ports to clients, in `DeploymentSpec.inputs` or in `DeploymentSpec.ports`, loses: no client reads them, and the copy is a second source of one fact.
- **A start under way is not shown.** A `pending` at every start loses: an app that keeps failing would flip between `pending` and `failing`, and `status` would hide the failure half the time.
- **The waking connection is held, not refused.** Refusing it and letting the client retry loses: a TCP reset says nothing of trying again, many webhook senders do not, and for an app called once a day it would be every request. Leaving it to the host loses: nobody could tell in advance whether an app may scale to zero.
- **A failed start leaves a sentence and its detail, not a log.** Requiring hosts to keep stopped instances' output loses: where the platform drops it with the instance, each host would run a log store, and a log sink does that already. The code alone loses: a start that failed for a passing reason would leave nothing saying why. One `{ code, message, detail }` object loses: `scaleErrorCode` exists, and the code would be stated twice.
- **`status` shows the setting and a failing scale.** Leaving it to `telo deploy scale` loses: that is a write, so a deployer could see the setting, a failed start or an unwakeable app only by changing something, and one whose placement became capped would learn it when the app's timers stop. Printing every non-`applied` status loses: `pending` resolves itself.
- **No rule names a need type.** A desktop app is decided by the same wakeable rule and by what its placement reports.
- **A failed start on a connection reuses the rollout outcomes**: `rollout_failed`, `rollout_timeout` and `instance_start_failed` already mean it.

## Examples

Before, `telo deploy scale` takes only a count:

```console
$ telo deploy scale shop-admin -s production --replicas 2
shop-admin · production
replicas 2  applied
```

After — turning it on, then off, and the refusals (the usage refusal follows the command's usage, left out here):

```console
$ telo deploy scale shop-admin -s production --scale-to-zero
shop-admin · production
replicas 2  scales to zero  applied

$ telo deploy scale shop-admin -s production --replicas 1 --no-scale-to-zero
shop-admin · production
replicas 1  always on  pending

$ telo deploy scale shop-admin -s production
Nothing to change: give --replicas, --scale-to-zero or --no-scale-to-zero.
$ echo $?
2

$ telo deploy scale shop-worker -s production --scale-to-zero
shop-worker · production
error  https://cp.acme.dev: Version 2.1.0 declares no TCP port open to the network.  version_not_wakeable

$ telo deploy scale shop-admin -s free --no-scale-to-zero
shop-admin · free
error  https://cp.acme.dev: The setting is refused. (scaleToZero: this placement scales every environment to zero)  validation_failed

$ telo deploy scale shop-admin -s laptop --scale-to-zero
shop-admin · laptop
error  https://cp.acme.dev: The setting is refused. (scaleToZero: this placement cannot scale an environment to zero)  validation_failed

$ telo deploy scale shop-admin -s production --scale-to-zero --control-plane https://deploy.acme.dev
shop-admin · production
error  https://deploy.acme.dev does not serve scale.toZero (scaling to zero); nothing was sent.  ERR_DEPLOY_FEATURE_UNSUPPORTED
```

What a deployer reads afterwards — awake, idle, a start that failed on a connection, and a worker on a free placement that capped it later:

```console
$ telo deploy status shop-admin
shop-admin · workspace: commit 4f2a9c1, telo 0.149.0

STAGE                 RUNS                          STATE
production (default)  commit 4f2a9c1, telo 0.149.0  up to date
                        state  scales to zero when idle

$ telo deploy status shop-admin
shop-admin · workspace: commit 4f2a9c1, telo 0.149.0

STAGE                 RUNS                          STATE
production (default)  commit 4f2a9c1, telo 0.149.0  up to date
                        state  scaled to zero

$ telo deploy logs shop-admin -s production
shop-admin · production
shop-admin is scaled to zero in production.

$ telo deploy status shop-admin
shop-admin · workspace: commit 4f2a9c1, telo 0.149.0

STAGE                 RUNS                          STATE
production (default)  commit 4f2a9c1, telo 0.149.0  up to date
                        state  scaled to zero
                        scale  failing  rollout_failed
                          The app's instances keep exiting (exit code 1).
                          Error: connect ECONNREFUSED 10.0.3.7:5432

$ telo deploy status shop-worker --all-stages
shop-worker · workspace: commit 9b1e07d, telo 0.149.0

STAGE                 RUNS                          STATE
production (default)  commit 9b1e07d, telo 0.149.0  up to date
free                  commit 9b1e07d, telo 0.149.0  up to date
                        scale  failing  version_not_wakeable
                          Nothing can start this app on demand: it declares no TCP port open to the network.

$ telo deploy scale shop-admin -s production --replicas 2
shop-admin · production
replicas 2  scales to zero  failing  rollout_failed

$ telo deploy scale shop-admin -s production --scale-to-zero -o json 2>/dev/null
{"ok":true,"controlPlane":"https://cp.acme.dev","project":{"id":"prj_shop","slug":"shop"},"stage":{"id":"stg_prod","slug":"production"},"app":{"id":"app_admin","slug":"shop-admin"},"environment":{"id":"env_prod","replicas":2,"readyReplicas":0,"scaleToZero":true,"scaledToZero":true,"scaleStatus":"failing","scaleErrorCode":"rollout_failed","scaleErrorMessage":"The app's instances keep exiting (exit code 1).","scaleErrorDetail":"Error: connect ECONNREFUSED 10.0.3.7:5432"}}

$ telo deploy status shop-admin -o json | jq -c '.stages[] | {stage: .stage.slug, scaleToZero, scaledToZero, scaleStatus, scaleErrorCode, scaleErrorMessage, scaleErrorDetail}'
{"stage":"production","scaleToZero":true,"scaledToZero":true,"scaleStatus":"failing","scaleErrorCode":"rollout_failed","scaleErrorMessage":"The app's instances keep exiting (exit code 1).","scaleErrorDetail":"Error: connect ECONNREFUSED 10.0.3.7:5432"}
```

Deploying a new worker into a free placement ends in a failed deployment; the last lines it prints:

```console
$ telo deploy ./workers/mail-worker -s free 2>&1 | tail -n 2
failed  dep_52
  Nothing can start this app on demand: it declares no TCP port open to the network.  version_not_wakeable
```

The wire, turning it on while it runs on a placement where it is optional:

```http
POST /deploy/v1/environments/env_prod/scale
Content-Type: application/json

{ "scaleToZero": true }
```

```http
HTTP/1.1 200 OK
Content-Type: application/json

{
  "id": "env_prod",
  "projectId": "prj_shop",
  "appId": "app_admin",
  "stageId": "stg_prod",
  "protected": false,
  "placement": { "kind": "target", "targetId": "tgt_main", "namespace": null, "name": "main", "provider": null },
  "limits": {
    "instances": { "min": 1, "max": 10 },
    "cpuMillicores": { "min": 1, "max": 4000 },
    "memoryMiB": { "min": 1, "max": 8192 },
    "scaleToZero": "optional"
  },
  "storage": { "offerings": [], "sizeGib": null, "totalGib": null },
  "label": "shop-admin-prod",
  "url": "https://shop-admin-prod.acme.dev",
  "replicas": 2,
  "readyReplicas": 2,
  "cpuMillicores": 250,
  "memoryMiB": 256,
  "timeouts": { "startSeconds": 300, "drainSeconds": 10, "stopSeconds": 60 },
  "suspended": false,
  "suspendedReason": null,
  "health": "healthy",
  "healthCheckedAt": "2026-12-23T09:14:02Z",
  "scaleToZero": true,
  "scaledToZero": false,
  "scaleStatus": "applied",
  "scaleErrorCode": null,
  "scaleErrorMessage": null,
  "scaleErrorDetail": null,
  "currentDeploymentId": "dep_41",
  "latestDeploymentId": "dep_41",
  "configurationChanged": null,
  "deletedAt": null,
  "restorableUntil": null,
  "version": 7,
  "createdAt": "2026-11-02T10:00:00Z",
  "updatedAt": "2026-12-23T09:30:11Z"
}
```

After the idle period, `getEnvironment` answers the same with `"readyReplicas": 0` and `"scaledToZero": true`.

Its output then, where the host kept none of the stopped instances' — 204 before this:

```http
GET /deploy/v1/environments/env_prod/logs?follow=false
Accept: text/event-stream
```

```http
HTTP/1.1 200 OK
Content-Type: text/event-stream

data: {"type":"end","code":"complete","message":"That is all."}

```

Refused under a cap, and for a version nothing can wake:

```http
POST /deploy/v1/environments/env_free/scale
Content-Type: application/json

{ "scaleToZero": false }
```

```http
HTTP/1.1 422 Unprocessable Content
Content-Type: application/problem+json

{
  "type": "about:blank",
  "title": "The request is refused for what it says.",
  "status": 422,
  "code": "validation_failed",
  "detail": "The setting is refused.",
  "errors": [{ "pointer": "/body/scaleToZero", "code": "validation_failed", "message": "this placement scales every environment to zero" }]
}
```

```http
POST /deploy/v1/environments/env_worker/scale
Content-Type: application/json

{ "scaleToZero": true }
```

```http
HTTP/1.1 409 Conflict
Content-Type: application/problem+json

{
  "type": "about:blank",
  "title": "Nothing can start this app on demand.",
  "status": 409,
  "code": "version_not_wakeable",
  "detail": "Version 2.1.0 declares no TCP port open to the network."
}
```

A `Scale` naming nothing:

```http
POST /deploy/v1/environments/env_prod/scale
Content-Type: application/json

{}
```

```http
HTTP/1.1 400 Bad Request
Content-Type: application/problem+json

{
  "type": "about:blank",
  "title": "The request is malformed.",
  "status": 400,
  "code": "validation_failed",
  "detail": "The request is malformed.",
  "errors": [{ "pointer": "/body", "code": "validation_failed", "message": "names neither replicas nor scaleToZero" }]
}
```

A placement that requires it, as `listPlacements` answers it:

```json
{
  "placement": { "kind": "target", "targetId": "tgt_free", "namespace": null, "name": "free", "provider": null },
  "limits": {
    "instances": { "min": 1, "max": 1 },
    "cpuMillicores": { "min": 1, "max": 1000 },
    "memoryMiB": { "min": 1, "max": 256 },
    "scaleToZero": "required"
  },
  "defaults": { "replicas": 1, "cpuMillicores": 250, "memoryMiB": 256 },
  "storage": { "offerings": [], "sizeGib": null, "totalGib": null },
  "allowedNamespaces": [],
  "isDefault": true
}
```

One of a host that does no scale to zero, which serves `unavailable` on every `Limits`:

```json
{
  "placement": { "kind": "target", "targetId": "tgt_laptop", "namespace": null, "name": "laptop", "provider": null },
  "limits": {
    "instances": { "min": 1, "max": 1 },
    "cpuMillicores": { "min": 1, "max": 4000 },
    "memoryMiB": { "min": 1, "max": 4096 },
    "scaleToZero": "unavailable"
  },
  "defaults": { "replicas": 1, "cpuMillicores": 250, "memoryMiB": 256 },
  "storage": { "offerings": [], "sizeGib": null, "totalGib": null },
  "allowedNamespaces": [],
  "isDefault": true
}
```
