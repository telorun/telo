---
status: draft
priority: high
depends-on: []
packages: [packages/deploy-protocol, cli, docs]
refinement: not-ready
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
- `Environment.scaledToZero` — true while no instance runs because none was needed.
- `Limits.scaleToZero` — string, known `required`, `optional`, `unavailable`, on every `Limits` (`PlacementOption`, `Environment`, `DefaultPlacement`).
- Deploy-protocol feature `scale.toZero` — advertises "scaling to zero", the request member `/body/scaleToZero` of `scale`; a host listing it lists `scale`.
- Outcome `network_port_missing` (side `app`) — a deployment outcome, a `scaleErrorCode`, and a 409 refusal of `scale`.
- CLI: `telo deploy scale [app] --scale-to-zero` / `--no-scale-to-zero`; the usage refusal `Nothing to change: give --replicas, --scale-to-zero or --no-scale-to-zero.`; the `scale` line's `scales to zero` / `always on`; `telo deploy status`'s sublines `state  scaled to zero` and `scale  failing  <scaleErrorCode>`; `scaleToZero` and `scaledToZero` in `telo deploy scale -o json`'s `environment`, and `scaledToZero`, `scaleStatus` and `scaleErrorCode` on each stage of `telo deploy status -o json`.

**Changed**

- `Scale.replicas` — optional; a `Scale` names `replicas`, `scaleToZero` or both (400 `validation_failed` at `/body` for neither).
- `Environment.replicas` — "instances asked for while it runs; the instances a connection starts while scaled to zero".
- `Environment.readyReplicas` — 0 while scaled to zero.
- `Environment.scaleStatus` — "whether what runs is what was asked: `replicas` instances, none while scaled to zero, and whether the last start on a connection succeeded".
- `scale` request — its refusals gain `network_port_missing`.
- `DeploymentSpec.inputs` — its `ports` are typed: a list of `{ name, description, required, requiredWhen?, env, default?, arg, protocol, transport, exposure }`, the port entry of the deploy contract's build document, `transport` known `tcp`, `udp` and `exposure` known `network`, `local`; a host listing `scale.toZero` sets `inputs` on every deployment past `preparing`.
- `telo deploy scale` — `--replicas` is optional beside `--scale-to-zero`.

**Removed**

None.

## Vocabulary

None.

## Impact

**Performance:** None.
**Complexity:** one boolean on `Scale` and `Environment`, one state member, a three-value cap on `Limits`, typed declared ports on `DeploymentSpec`, one feature and one outcome code, and a short §9 rule set tying them to transitions, deployments, suspension and health, held by conformance vectors in Node and Rust; two CLI flags, a changed `scale` line and two `status` sublines.

## Solution

### The contract

`scaleToZero` is an environment setting changed in place through `scale`, as `replicas` is; the last write wins for each member separately. With it in force, the environment returns to zero instances after the host's **idle period** with no open TCP connection to any of its network ports, and the next connection starts `replicas` instances. The period is the host's and documented by it. The application binds `ports.X` as today and is not told it was started on demand — but scaling to zero stops its background work (timers, schedules, queue consumers) and loses in-process state, and UDP traffic neither wakes it nor keeps it running. The README and `docs/deploy/overview.md` say so.

Every host serves `Environment.scaleToZero`, `Environment.scaledToZero` and `Limits.scaleToZero`; one that does no scale to zero answers `false`, `false` and `unavailable`. The feature `scale.toZero` advertises the request member only; a client sends it only when it is listed. A host may force scale to zero (`required`) without listing the feature.

**Wakeable.** A version is wakeable when its declared ports (`inputs.ports` of its `DeploymentSpec`, now typed) include one with `transport` exactly `tcp` and `exposure` exactly `network`; the host's port assignment (`DeploymentSpec.ports`) is not read. A host listing `scale.toZero` sets `inputs` on every deployment past `preparing`; a version whose `inputs` is null, or holds no such port, is not wakeable. Scale to zero applies only to a wakeable version:

- `scale` with `scaleToZero: true` while the current version is not wakeable is 409 `network_port_missing`. With no current version it is accepted; the first deployment is judged.
- A deployment of a version that is not wakeable into an environment where scale to zero is in force fails with the outcome `network_port_missing`; what served before still serves.
- An environment where scale to zero came into force by a later cap and whose current version is not wakeable is never stopped: it runs and reports `scaleStatus: failing` with `scaleErrorCode: network_port_missing` until the version is wakeable or scale to zero is off.

**Transitions.** Zero is entered only by idling out; leaving it is a start like a `replicas` increase.

- **Coming into force while running** (`scale` true, or a cap becoming `required`): it takes effect after the next idle period. Until then `scaledToZero` is false, `readyReplicas` the running count, `scaleStatus` `applied`.
- **Going out of force while at zero** (`scale` false, a cap becoming `unavailable`, or a cap lifting to `optional` over a stored false): `scaledToZero` turns false at once and `replicas` instances start — `scaleStatus` `pending` until ready, then `applied`, or `failing` with `rollout_failed`, `rollout_timeout` or `instance_start_failed`.

**State.**

- `scaledToZero` is true exactly while scale to zero is in force, a current deployment exists, the environment is not suspended and no instance runs because none was needed. `readyReplicas` is then 0 and `scaleStatus` `applied`: zero instances is what was asked.
- **Suspension wins.** A suspended environment has `scaledToZero: false` and no connection wakes it; `resume` starts instances as today, which then idle out.
- **Every deployment starts instances.** Deploy, promote, rollback, redeploy, restart, a drain and a resume deployment wake a scaled-to-zero environment, roll out to `healthy` as today, then idle out. Nothing is applied while at zero, so `healthy` always means it served.
- A `scale` changing only `replicas` while at zero changes the count a connection starts and wakes nothing.
- `health` keeps its last observed value while scaled to zero, `healthCheckedAt` that check's time.
- A start on a connection that fails leaves `scaledToZero: true` with `scaleStatus: failing` and `rollout_failed`, `rollout_timeout` or `instance_start_failed`; the next connection tries again, and only the next successful start clears it — a `scale` answers the status as it stands. How often the host tries is the host's.

### The cap

Where an environment runs caps the setting through `Limits`, as it caps `instances`, `cpuMillicores` and `memoryMiB`: `Limits.scaleToZero` is `required` (every environment there scales to zero), `optional` (the deployer chooses) or `unavailable` (the host or its agent cannot). A new environment stores `false`; under `required` it serves `true`. Where the cap comes from is the host's own: on a self-hosted control plane, the agent's configuration and the target's settings (the platform half).

- On `scale`, `false` where `required` and `true` where `unavailable` are 422 `validation_failed` at `/body/scaleToZero`.
- **An environment already there when its placement's cap changes follows it, without a refusal.** Its stored setting is never rewritten: `Environment.scaleToZero` serves the value in force, and lifting the cap brings back what was stored. The transitions above apply; a version that is not wakeable stays running.

### CLI

`telo deploy scale shop-admin -s production --scale-to-zero` turns it on, `--no-scale-to-zero` off; `--replicas` may stand beside either, and giving none of the three is a usage refusal (exit 2) that sends nothing. Against a host not listing `scale.toZero` the flag fails before sending, `ERR_DEPLOY_FEATURE_UNSUPPORTED`. A refusal by the host is printed as the host answers it. The `scale` line is `replicas <N>  scales to zero | always on  <scaleStatus>[  <code>]`. `telo deploy status` prints `state  scaled to zero` beneath a stage while `scaledToZero`, where it prints `state  suspended` for a suspended one, and after it `scale  failing  <scaleErrorCode>` while `scaleStatus` is `failing` (a failed `replicas` change included; nothing for `pending`); under `-o json` every stage carries `scaledToZero`, `scaleStatus` and `scaleErrorCode` as the host served them.

### Documentation and release

- The deploy-protocol README: the §4 feature row and its implication sentence; the §6 problem row for `network_port_missing` (409) and the `scale` request row's refusals; the §8.4 outcome row (`network_port_missing`, side `app`, "No port of the version is known to be a network TCP port, and its environment scales to zero, so no connection could start it."; sentence "Nothing can start this app on demand: it declares no network port."); a §8.1 sentence that a deployment into a scaled-to-zero environment starts its instances; the §9 rules above; the member tables, with the values a host without the feature answers.
- The schema types `DeploymentSpec.inputs.ports`, and the existing vector holding `inputs.ports` as an object becomes a list with one `tcp` / `network` port.
- `cloud-parity`, the schema and the conformance vectors: a `Scale` with only `scaleToZero`; an empty `Scale` (400); `false` under `required` and `true` under `unavailable` (422); `true` under `optional` on a running environment (200, `scaledToZero: false`); `true` with no current version (200); a stored `false` served `true` under `required`, and `false` again once `optional`; the 409 `network_port_missing` on a version with no network port, on a `tcp` / `local`-only one and on one whose `inputs` is null; an `Environment` scaled to zero; `false` at zero (`pending`, then `failing` with `rollout_failed`); a suspended one with scale to zero in force (`scaledToZero: false`); one after a failed start (`failing`, `rollout_failed`); a capped environment running a UDP-only version (`failing`, `network_port_missing`, `scaledToZero: false`); and an `Environment` from a host without the feature (`false`, `false`, `unavailable`).
- `docs/deploy/overview.md`: a short section on scale to zero, the flags, a placement's cap, the `status` sublines, and what stops with the instances, linking the platform's page for host behaviour.
- `docs/authoring-primer.md` only if it describes `telo deploy scale`.
- Benefits ledger, under **Telo itself**: **Scale to zero** — `telo deploy scale --scale-to-zero` runs an environment only while connections arrive, with no manifest change; its background work stops while it is at zero.
- An `Added` fragment via `telo release add` for `packages/deploy-protocol` and for `cli`.

### Verify

- The conformance vectors pass in Node and Rust.
- `telo deploy scale --scale-to-zero` sends `{ "scaleToZero": true }`, `--no-scale-to-zero` sends `false`, none of the three flags exits 2 with nothing sent, and against a stub host without the feature the CLI fails before sending.
- Against a stub host refusing `false` at `/body/scaleToZero`, `--no-scale-to-zero` prints the refusal and exits 1.
- `telo deploy status` prints `state  scaled to zero` against a stub host's scaled-to-zero `Environment`, and nothing extra while it runs; one reporting `failing` / `rollout_failed` at zero prints both `state  scaled to zero` and `scale  failing  rollout_failed`; `pending` prints no `scale` line; `-o json` carries `scaleStatus` and `scaleErrorCode` on every stage.
- Against a stub host, `scale` true on a running environment answers `scaledToZero: false` and later reads `true`; `scale` false at zero answers `pending`, then `applied`; a deployment into a scaled-to-zero environment ends `healthy`, then the environment reads `scaledToZero: true` again.

## Decisions

- **A boolean with a host-owned period, not a number of seconds.** Established systems converge on a minimum count of 0 with the idle period left to the platform (Cloud Run fixes it; Knative sets it cluster-wide), and on a switch beside the count (KEDA `idleReplicaCount`, Fly.io `auto_stop_machines`). A per-environment period loses: nothing in the Problem needs it, and it brings a nullable maximum, lowering arithmetic and an above-maximum refusal; it can be added later as an optional member. `minReplicas: 0` loses: Telo's `replicas` is a fixed count, so a minimum has only two meaningful values.
- **A deployment setting, not manifest vocabulary.** Trading cold starts for idle cost is the operator's choice, as min-instances is in Cloud Run; the manifest stays as it is.
- **Set through `scale` only, not at creation.** `scale` straight after creating an environment, or before its first deployment, does the same.
- **Scaled to zero is `applied`, not a status of its own**: it is the state asked for, and `scaledToZero` tells it apart.
- **Zero is reached only by idling out.** Stopping at once on `scale` loses: it cuts open connections on every change.
- **The cap is a placement limit.** A control-plane-wide setting loses: it cannot differ per placement, so a tenant's own machine would be capped too, and it is a second mechanism beside `Limits`.
- **Existing environments follow a changed cap, not reported over the limit**: reporting them would leave a downgraded host's environments always on until each is redeployed, and a cap that skips existing environments is not the host's rule. A version that cannot be woken keeps running and says so, since stopping it is an outage nothing can repair.
- **The members are always served; the feature gates the request.** Optional members lose: every client would read two encodings of one state.
- **Wakeable is read from the version's declared ports, typed.** Adding `transport` and `exposure` to the host's port assignment (`DeploymentSpec.ports`) loses: the declared fact would then live in two members a host fills independently.
- **`status` shows a failing scale.** Leaving it to `telo deploy scale` loses: that is a write, so a deployer could see a failed start or an unwakeable app only by changing something. Printing every non-`applied` status loses: `pending` resolves itself.
- **No rule names a need type.** A desktop app is decided by the same wakeable rule and by what its placement reports.
- **A failed start on a connection reuses the rollout outcomes**: `rollout_failed`, `rollout_timeout` and `instance_start_failed` already mean it.

## Examples

Before, `telo deploy scale` takes only a count:

```console
$ telo deploy scale shop-admin -s production --replicas 2
replicas 2  applied
```

After — turning it on, then off, and the refusals:

```console
$ telo deploy scale shop-admin -s production --scale-to-zero
replicas 2  scales to zero  applied

$ telo deploy scale shop-admin -s production --replicas 1 --no-scale-to-zero
replicas 1  always on  pending

$ telo deploy scale shop-admin -s production
Nothing to change: give --replicas, --scale-to-zero or --no-scale-to-zero.
$ echo $?
2

$ telo deploy scale shop-worker -s production --scale-to-zero
error  Nothing can start this app on demand: it declares no network port.  network_port_missing

$ telo deploy scale shop-admin -s free --no-scale-to-zero
error  scaleToZero: this placement scales every environment to zero  validation_failed

$ telo deploy scale shop-admin -s laptop --scale-to-zero
error  scaleToZero: this placement cannot scale an environment to zero  validation_failed

$ telo deploy scale shop-admin -s production --scale-to-zero --control-plane https://deploy.acme.dev
error  https://deploy.acme.dev does not serve scale.toZero (scaling to zero); nothing was sent.  ERR_DEPLOY_FEATURE_UNSUPPORTED
```

What a deployer reads afterwards — idle, a start that failed on a connection, and a worker on a free placement that capped it later:

```console
$ telo deploy status shop-admin
shop-admin · workspace: commit 4f2a9c1, telo 0.149.0

STAGE                 RUNS                          STATE
production (default)  commit 4f2a9c1, telo 0.149.0  up to date
                        state  scaled to zero

$ telo deploy status shop-admin
shop-admin · workspace: commit 4f2a9c1, telo 0.149.0

STAGE                 RUNS                          STATE
production (default)  commit 4f2a9c1, telo 0.149.0  up to date
                        state  scaled to zero
                        scale  failing  rollout_failed

$ telo deploy status shop-worker --all-stages
shop-worker · workspace: commit 9b1e07d, telo 0.149.0

STAGE                 RUNS                          STATE
production (default)  commit 9b1e07d, telo 0.149.0  up to date
free                  commit 9b1e07d, telo 0.149.0  up to date
                        scale  failing  network_port_missing

$ telo deploy scale shop-admin -s production --replicas 2
replicas 2  scales to zero  failing  rollout_failed

$ telo deploy scale shop-admin -s production --scale-to-zero -o json
{"ok":true,"controlPlane":"https://cp.acme.dev","project":{"id":"prj_shop","slug":"shop"},"stage":{"id":"stg_prod","slug":"production"},"app":{"id":"app_admin","slug":"shop-admin"},"environment":{"id":"env_prod","replicas":2,"readyReplicas":0,"scaleToZero":true,"scaledToZero":true,"scaleStatus":"failing","scaleErrorCode":"rollout_failed"}}
```

Deploying a worker with no network port into a free placement:

```console
$ telo deploy ./workers/shop-worker -s free
error  Nothing can start this app on demand: it declares no network port.  network_port_missing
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
  "detail": "This placement scales every environment to zero.",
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
  "code": "network_port_missing",
  "detail": "Version 2.1.0 declares no network TCP port."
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
