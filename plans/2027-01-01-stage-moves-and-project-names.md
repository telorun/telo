---
status: done
priority: high
depends-on: []
packages: [packages/deploy-protocol, cli, docs]
refinement: not-ready
---

# A stage can be moved, and a project is named by a person

## Problem

A stage (`staging`, `production`) is meant to host several apps of a project, such as a set of microservices. Two things are missing for that, and each needs the deploy protocol and its CLI.

- **A stage cannot be moved.** `updateStage` takes another placement "for environments created from now on; none moves", so a stage's apps end up spread over targets. Only draining a whole target moves them.
- **Projects get names nobody gave.** With no project on the host, `telo deploy --create` makes one named after the workspace's directory. That name then shows wherever the project does, long after other apps joined it. On a host whose only project is the `default` it was installed with, the first person's app lands there unasked.

This is the deploy protocol and the CLI. The control plane, its agents and Studio are `plans/2027-01-01-stage-moves-and-project-names.md` in telorun/platform, which waits for the release that ships this. How the apps of a stage call each other is `2027-01-02-calls-between-apps.md`, which builds on this one.

## Constraints

None.

## Surface

**Added**

- Deploy protocol feature `stages.move`.
- `moveStage`, `POST stages/{stage}/move`, and its request shape `MoveStage`: a `placement` of kind `target` with its `targetId`, and no `namespace`.
- `listStageEnvironments`, `GET stages/{stage}/environments`.
- Deployment trigger `move`.
- Audit action `stage.moved`, with `toTargetId`.
- Problem code `stage_in_use` (409).
- CLI: `telo deploy stages move <stage> --target <target> [--no-wait]`.
- CLI prompts of a first `telo deploy`: `Which project should <app> go to?`, `Project name:` and `Short name (lowercase letters, digits and dashes):`.

**Changed**

- `telo deploy` with no project to use: a terminal asks for the name. Without a terminal only `--create --project <slug>` has one created; `--create` alone exits 1 with `ERR_DEPLOY_PROJECT_REQUIRED`.
- `telo deploy` at a terminal with no project linked or named: asks which project, where the host has several, or has one that does not hold the app and `--create` is not given.
- `telo deploy`'s question before it creates something: names the project an app goes to, and the slug of a new one.
- `telo deploy stages update --target`, naming another target: refused while an app is deployed in the stage, naming `stages move`.
- `createProject` with no `slug`, under a name that gives none (such as `日本`): 422 `validation_failed` at `/body/slug`.
- `updateStage` from one target to another: 409 `stage_in_use` while an environment of the stage that is not deleted has a deployment; otherwise its apps follow the stage. Another `namespace` on the same target does what it did: it is for apps added later, and none moves.
- `drainTarget`: a target that forwards addresses for apps moved off it may be drained to any target.
- `deleteTarget`: 409 `environment_exists` also while apps on more than one other target have addresses under one of its base domains.
- `Forward.record`: for a target that is not drained, the name itself, never `*.<base domain>`.

**Removed**

- The workspace's directory as the name of a new project, and `app` as the slug of a project whose name gives none.
- The 422 of `drainTarget` that ties a target to the one destination already running apps under its base domains.

## Vocabulary

None.

## Impact

- **Performance:** None.
- **Complexity:** Low in the CLI: one command and three prompts. Medium in the protocol and for every host: one feature with its twins and vectors, and addresses a target forwards long after a stage left it.

## Solution

### A stage moves on request

`moveStage` takes `{ placement }`, a target and no `namespace`, needs `admin` and `If-Match`, and answers 202 with the stage. On the stage's own target its namespace stays; on another it is the one the host gives where none is named. An app already on the target is not moved, whatever its namespace. A stage that is, or has an app, on a subscription is not moved: 404 `feature_unsupported`. The stage's placement changes at once, so new apps go there. Each app then moves as a drain moves one: its instances are ready at the destination before the old ones stop, except that an app with volumes stops for their last round, and one that cannot move is named and stays.

At most four apps move at a time, as in a drain.

- **Progress** is `listStageEnvironments` (`viewer`): every app in the stage with its `move`, in the shape a drain lists it, kept until the next move.
- **Again and back.** The same request tries the blocked ones again. Naming another target, the old one included, cancels what has neither switched nor stopped for its volumes, and moves everything there. What is past that finishes first and counts as bound to the target it was going to meanwhile. Naming the stage's own target gathers a stage that is spread.
- **When the stage's target is drained,** the stage names the drain's destination, and what the move has not finished, the blocked ones included, goes there instead by the stage's move. What already runs on the drained target is moved by the drain. A drain of the target apps come from leaves the ones still to move to the stage's move and takes only what ends blocked. A drain's move already going to the target `moveStage` names becomes the stage's, and stopping the drain leaves it running.
- **Addresses do not change.** Whoever holds a base domain answers every address under it and forwards those that run elsewhere; a drain hands that duty over with the base domains. `listForwards` shows the forwards, so a host serving `stages.move` serves `targets.drain` too. Deleting a target gives each of its base domains to the one target running apps under it, which then forwards the rest. Where several do, the deletion is refused `environment_exists`, naming those apps; draining the target to any of them, which has nothing left to move, hands the base domains over.
- **Volumes and need claims** go as in a drain. The whole request is refused `need_offering_exists` while an app to be moved holds a need offering. Deleted apps that can be restored stay where they are.
- **`updateStage`** refuses another target with `stage_in_use` while an environment of the stage that is not deleted has a deployment, whatever came of it, on every host serving `stages.move`. Any other host may refuse it so. Otherwise its apps follow the stage, except deleted ones that can be restored. To or from a subscription it does what it did: new apps go there and none moves. Another `namespace` on the same target is still for apps added later.

`telo deploy stages move` follows the move until nothing moves by itself, and exits 1 while an app is blocked. With `--no-wait` it returns once the move has begun.

### A person names a project

| Situation | What `telo deploy` does |
| --- | --- |
| A project is linked or named by `--project` | uses it; one named that does not exist is created with that name and slug, after the question at a terminal or with `--create` anywhere |
| Terminal, no project on the host, with or without `--create` | asks `Project name:` with no default, again on an empty answer; a name that gives no slug is followed by `Short name …` |
| Terminal, one project, which holds the app | uses it, as today |
| Terminal, one project, which does not hold the app | asks `Which project should todo go to?`: that project or `a new project` |
| Terminal, one project, `--create` | uses it and asks nothing |
| Terminal, several projects, with or without `--create` | asks `Which project should todo go to?`: every project by its slug, then `a new project` |
| No terminal, one project | as today |
| No terminal, several projects, with or without `--create` | exits 1 with `ERR_DEPLOY_PROJECT_REQUIRED`, naming them, as today |
| No terminal, no project on the host and none named | exits 1 with `ERR_DEPLOY_PROJECT_REQUIRED` and creates nothing |

A project holds the app when the command finds it there as it does today: by `--name`, else the `oci` repository, else the recorded path, else the only app of that name. Only a host's one project is asked. `a new project` is offered where the credential may create one; where it may not, one project is used with today's confirmation. A marker that sends the stage to a control plane of its own and names no project there never has one chosen for it: a terminal asks, and without a terminal the command exits 1 with `ERR_DEPLOY_PROJECT_REQUIRED`.

A name that is no slug is given to `telo deploy projects create`, with `--slug` where wanted.

### Docs and release

- The deploy protocol's README, with schema, both twins and vectors for `stages.move`.
- The guide on deploying from CI, and the diagnostics page for `ERR_DEPLOY_PROJECT_REQUIRED`.
- The benefits ledger: a stage is moved to other machines by one command, its addresses unchanged.
- One changelog fragment per unit and kind.

## Examples

### The first deployments of a project

Before, on a host with no project, in a directory `my-laptop-stuff`:

```console
$ telo deploy ./todo --create
healthy  dpl_4f1kQz8Xw2LrT6vNcB3m5p
$ telo deploy projects list
my-laptop-stuff  prj_7Hq2ZkV9sYb4WnE1tRc6Jd  my-laptop-stuff  admin
```

After, at a terminal:

```console
$ telo deploy ./todo
Project name: Acme
Create at https://deploy.acme.example: project 'Acme' (acme) with stage 'production', app 'todo' and write deploy: into telo-workspace.yaml? [Y/n] y
healthy  dpl_4f1kQz8Xw2LrT6vNcB3m5p
$ telo deploy ./billing
Create at https://deploy.acme.example: app 'billing' in project 'acme'? [y/N] y
healthy  dpl_9sVb3NcX7mKq1RtY5wZe2L
```

A name that gives no slug:

```console
$ telo deploy ./todo
Project name: 日本
Short name (lowercase letters, digits and dashes): nihon
Create at https://deploy.acme.example: project '日本' (nihon) with stage 'production', app 'todo' and write deploy: into telo-workspace.yaml? [Y/n] y
```

On a host that holds only the project it was installed with:

```console
$ telo deploy ./todo
Which project should todo go to?
  1) default
  2) a new project
Choose 1–2: 2
Project name: Acme
Create at https://deploy.acme.example: project 'Acme' (acme) with stage 'production', app 'todo' and write deploy: into telo-workspace.yaml? [Y/n] y
```

In a pipeline, on a host with no project:

```console
$ telo deploy ./billing --create
error  Nothing was created: no project is named for https://deploy.acme.example. Name one with --project <slug>, and pass --create to have it created.  ERR_DEPLOY_PROJECT_REQUIRED
$ echo $?
1
$ telo deploy ./billing --create --project acme
healthy  dpl_9sVb3NcX7mKq1RtY5wZe2L
```

### Moving a stage

Before, the obvious command succeeds and moves nothing:

```console
$ telo deploy stages update production --target eu-2
1. production  Production  target eu-2
```

After, it is refused while an app is deployed there, and the stage is moved. `billing` does not fit at first, so it stays where it was:

```console
$ telo deploy stages update production --target eu-2
error  An app was deployed in the stage, so its placement is changed by moving it.  stage_in_use
  telo deploy stages move production --target eu-2
$ telo deploy stages move production --target eu-2
  production moves to eu-2; each app serves where it is until it runs there
  billing · production  blocked capacity_exceeded There is no room for this where the environment runs. (512 MiB asked, 128 MiB free)
  reports · production  moved
  todo · production  moved
Some apps could not be moved and serve where they were: free what they name, then run telo deploy stages move production --target eu-2 again.
$ echo $?
1
```

Once the machine of `eu-2` has room, the same command moves the one that stayed:

```console
$ telo deploy stages move production --target eu-2
  production moves to eu-2; each app serves where it is until it runs there
  billing · production  moved
  reports · production
  todo · production
$ telo deploy stages move production --target eu-2
  everything in production already runs on eu-2
$ telo deploy stages move staging --target eu-3 --no-wait
  staging moves to eu-3; each app serves where it is until it runs there
```

A stage holding an app that serves a need offering is refused whole, and nothing moves:

```console
$ telo deploy stages move platform --target eu-2
error  An app in the stage holds a need offering, so the stage is not moved.  need_offering_exists
```

A host without the feature is refused by name, before anything is sent. One that has it lists `"stages.move"` and `"targets.drain"` in the `features` of its discovery document:

```console
$ telo deploy stages move production --target eu-2 --control-plane https://old.acme.example
error  https://old.acme.example does not serve stages.move (moving a stage to another target); nothing was sent.  ERR_DEPLOY_FEATURE_UNSUPPORTED
```

Both stages ran on `eu-1`, whose base domain `eu.acme.example` their addresses are under. They answer as before, forwarded by `eu-1`. Before, `eu-1` could be drained only to the one target running apps under its base domains. Now it may go to either, and is not deleted while two targets could inherit the domain:

```console
$ telo deploy targets delete eu-1 --yes
error  Apps on several targets have addresses under eu.acme.example, a base domain of this target.  environment_exists
  telo deploy targets drain eu-1
$ telo deploy targets drain eu-1 --to eu-2
  draining to eu-2: 0 left, 0 moving, 0 blocked, 2 addresses forwarding
Point these records at eu-2 (203.0.113.20), then delete eu-1:
  *.eu.acme.example  (https://todo-production-m4p7r1.eu.acme.example, https://todo-staging-t8w2c5.eu.acme.example)
  telo deploy targets delete eu-1
```

On the wire, the request and then the first app of the stage while `billing` is blocked:

```http
POST /deploy/v1/stages/stg_2WsX6cRf8VbG4nHy1JmK9p/move HTTP/1.1
If-Match: "4"
Content-Type: application/json

{ "placement": { "kind": "target", "targetId": "tgt_5TgB9yHn3UjM7kLo1PqA4z" } }

HTTP/1.1 202 Accepted
ETag: "5"
Content-Type: application/json

{
  "id": "stg_2WsX6cRf8VbG4nHy1JmK9p",
  "projectId": "prj_7Hq2ZkV9sYb4WnE1tRc6Jd",
  "name": "Production",
  "slug": "production",
  "position": 1,
  "isDefault": true,
  "protected": false,
  "placement": { "kind": "target", "targetId": "tgt_5TgB9yHn3UjM7kLo1PqA4z", "namespace": null, "name": "eu-2", "provider": null },
  "version": 5,
  "createdAt": "2027-01-10T09:00:00.000Z",
  "updatedAt": "2027-01-12T14:00:00.000Z"
}
```

```http
GET /deploy/v1/stages/stg_2WsX6cRf8VbG4nHy1JmK9p/environments?limit=1 HTTP/1.1

HTTP/1.1 200 OK
Content-Type: application/json

{
  "items": [
    {
      "environment": {
        "id": "env_8NjM2kIo6LpQ4aZw1SxE7d",
        "projectId": "prj_7Hq2ZkV9sYb4WnE1tRc6Jd",
        "appId": "app_6YhT4jDk1NcV8xGr3MpS7b",
        "stageId": "stg_2WsX6cRf8VbG4nHy1JmK9p",
        "protected": false,
        "placement": { "kind": "target", "targetId": "tgt_1QwE5rTy9UiO3pAs7DfG2h", "namespace": null, "name": "eu-1", "provider": null },
        "limits": { "instances": { "min": 1, "max": 20 }, "cpuMillicores": { "min": 50, "max": 8000 }, "memoryMiB": { "min": 128, "max": 16384 }, "scaleToZero": "optional" },
        "storage": { "offerings": [], "sizeGib": { "min": 1, "max": 1024 }, "totalGib": null },
        "needOfferings": [],
        "label": "billing-production-k3x9q2",
        "url": null,
        "replicas": 1,
        "readyReplicas": 1,
        "cpuMillicores": 1000,
        "memoryMiB": 512,
        "timeouts": { "startSeconds": 300, "drainSeconds": 10, "stopSeconds": 60 },
        "suspended": false,
        "suspendedReason": null,
        "health": "healthy",
        "healthCheckedAt": "2027-01-12T14:01:00.000Z",
        "scaleToZero": false,
        "scaledToZero": false,
        "scaleStatus": "applied",
        "scaleErrorCode": null,
        "scaleErrorMessage": null,
        "scaleErrorDetail": null,
        "currentDeploymentId": "dpl_9sVb3NcX7mKq1RtY5wZe2L",
        "latestDeploymentId": "dpl_3XcV7bNm1KjH5gFd9SaP2q",
        "configurationChanged": null,
        "deletedAt": null,
        "restorableUntil": null,
        "version": 3,
        "createdAt": "2027-01-10T09:00:00.000Z",
        "updatedAt": "2027-01-12T14:01:00.000Z"
      },
      "project": { "id": "prj_7Hq2ZkV9sYb4WnE1tRc6Jd", "name": "Acme", "slug": "acme", "defaultStageId": "stg_2WsX6cRf8VbG4nHy1JmK9p", "role": "admin", "version": 1, "createdAt": "2027-01-10T09:00:00.000Z", "updatedAt": "2027-01-10T09:00:00.000Z" },
      "app": { "id": "app_6YhT4jDk1NcV8xGr3MpS7b", "projectId": "prj_7Hq2ZkV9sYb4WnE1tRc6Jd", "name": "Billing", "slug": "billing", "source": { "type": "workspace", "path": "billing", "name": "Billing" }, "deletedAt": null, "restorableUntil": null, "version": 1, "createdAt": "2027-01-10T09:00:00.000Z", "updatedAt": "2027-01-10T09:00:00.000Z" },
      "stage": { "id": "stg_2WsX6cRf8VbG4nHy1JmK9p", "projectId": "prj_7Hq2ZkV9sYb4WnE1tRc6Jd", "name": "Production", "slug": "production", "position": 1, "isDefault": true, "protected": false, "placement": { "kind": "target", "targetId": "tgt_5TgB9yHn3UjM7kLo1PqA4z", "namespace": null, "name": "eu-2", "provider": null }, "version": 5, "createdAt": "2027-01-10T09:00:00.000Z", "updatedAt": "2027-01-12T14:00:00.000Z" },
      "move": {
        "status": "blocked",
        "deployment": { "id": "dpl_3XcV7bNm1KjH5gFd9SaP2q", "trigger": "move", "status": "failed", "version": { "type": "archive", "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }, "runtime": null, "provenance": null, "errorCode": "capacity_exceeded", "createdAt": "2027-01-12T14:00:00.000Z", "finishedAt": "2027-01-12T14:01:00.000Z" },
        "error": { "code": "capacity_exceeded", "message": "There is no room for this where the environment runs.", "detail": "512 MiB asked, 128 MiB free", "diagnostics": [] }
      }
    }
  ],
  "nextCursor": "c_2"
}
```

The audit entry of the move:

```json
{
  "id": "aud_7UjM8iKo9LpA1qSw2EdF3g",
  "at": "2027-01-12T14:00:00.000Z",
  "actor": { "type": "user", "id": "usr_1QaZ5wSx9EdC3rFv7TgB2y", "name": "Ada" },
  "action": "stage.moved",
  "target": { "type": "stage", "id": "stg_2WsX6cRf8VbG4nHy1JmK9p" },
  "projectId": "prj_7Hq2ZkV9sYb4WnE1tRc6Jd",
  "clientAddress": null,
  "userAgent": null,
  "metadata": { "toTargetId": "tgt_5TgB9yHn3UjM7kLo1PqA4z" }
}
```

What `eu-1` forwards for `todo` after the move, while it is not drained. `record` names that address alone; before, it was `*.eu.acme.example`, which still has to lead the other stages to `eu-1`:

```http
GET /deploy/v1/targets/tgt_1QwE5rTy9UiO3pAs7DfG2h/forwards HTTP/1.1

HTTP/1.1 200 OK
Content-Type: application/json

{
  "items": [
    {
      "environmentId": "env_3KfP7sLm9QwX2vBn5RtZ8c",
      "project": { "id": "prj_7Hq2ZkV9sYb4WnE1tRc6Jd", "name": "Acme", "slug": "acme", "defaultStageId": "stg_2WsX6cRf8VbG4nHy1JmK9p", "role": "admin", "version": 1, "createdAt": "2027-01-10T09:00:00.000Z", "updatedAt": "2027-01-10T09:00:00.000Z" },
      "app": { "id": "app_2BvC3xZa4SdF5gHj6KlQ7w", "projectId": "prj_7Hq2ZkV9sYb4WnE1tRc6Jd", "name": "Todo", "slug": "todo", "source": { "type": "workspace", "path": "todo", "name": "Todo" }, "deletedAt": null, "restorableUntil": null, "version": 1, "createdAt": "2027-01-10T09:00:00.000Z", "updatedAt": "2027-01-10T09:00:00.000Z" },
      "stage": { "id": "stg_2WsX6cRf8VbG4nHy1JmK9p", "projectId": "prj_7Hq2ZkV9sYb4WnE1tRc6Jd", "name": "Production", "slug": "production", "position": 1, "isDefault": true, "protected": false, "placement": { "kind": "target", "targetId": "tgt_5TgB9yHn3UjM7kLo1PqA4z", "namespace": null, "name": "eu-2", "provider": null }, "version": 5, "createdAt": "2027-01-10T09:00:00.000Z", "updatedAt": "2027-01-12T14:00:00.000Z" },
      "address": "https://todo-production-m4p7r1.eu.acme.example",
      "record": "todo-production-m4p7r1.eu.acme.example",
      "resolvesHere": true,
      "checkedAt": "2027-01-12T14:05:00.000Z",
      "error": null
    }
  ],
  "nextCursor": null
}
```

`moveStage` for a stage that has an app on a subscription:

```http
POST /deploy/v1/stages/stg_9PoI8uYt7ReW6qAs5DfG4h/move HTTP/1.1
If-Match: "2"
Content-Type: application/json

{ "placement": { "kind": "target", "targetId": "tgt_5TgB9yHn3UjM7kLo1PqA4z" } }

HTTP/1.1 404 Not Found
Content-Type: application/problem+json

{
  "type": "about:blank",
  "title": "Feature unsupported",
  "status": 404,
  "code": "feature_unsupported",
  "feature": null,
  "detail": "The stage has apps on a subscription, and only apps on a target are moved."
}
```

`updateStage` with another target, while an app is deployed:

```http
PATCH /deploy/v1/stages/stg_2WsX6cRf8VbG4nHy1JmK9p HTTP/1.1
If-Match: "4"
Content-Type: application/json

{ "placement": { "kind": "target", "targetId": "tgt_5TgB9yHn3UjM7kLo1PqA4z" } }

HTTP/1.1 409 Conflict
Content-Type: application/problem+json

{
  "type": "about:blank",
  "title": "Stage in use",
  "status": 409,
  "code": "stage_in_use",
  "detail": "An app was deployed in the stage, so its placement is changed by moving it.",
  "errors": [{ "pointer": "/body/placement", "code": "stage_in_use", "message": "An app was deployed in the stage, so its placement is changed by moving it." }]
}
```

`createProject` with a name that gives no slug:

```http
POST /deploy/v1/projects HTTP/1.1
Idempotency-Key: 5f0c9a52-6f0e-4b5e-9a53-0d9d6a1f7c11
Content-Type: application/json

{ "name": "日本" }

HTTP/1.1 422 Unprocessable Content
Content-Type: application/problem+json

{
  "type": "about:blank",
  "title": "Validation failed",
  "status": 422,
  "code": "validation_failed",
  "detail": "The name gives no slug; send one.",
  "errors": [{ "pointer": "/body/slug", "code": "required", "message": "The name gives no slug; send one." }]
}
```

## Verify

- Both twins pass the vectors of `stages.move`, and of the changed `updateStage`, `createProject`, `drainTarget` and `deleteTarget`; `updateStage` from an ended subscription to a target is accepted, as is another `namespace` on the same target after a deployment; `moveStage` refuses a `namespace`.
- Each session above prints what it shows. A deploy with `--create` alone on an empty host exits 1 and creates nothing; a pipeline on a host with one project is unchanged. Each row of the table of projects has a test.
- A host without the feature is refused by name before anything is sent.
- `telo deploy stages move` interrupted half way leaves a move that finishes by itself.

What only a host can show is verified by the platform's plan: every address of a moved stage answering as before, and an app with volumes that fails at the destination serving again where it was.

## Decisions

- **`moveStage` instead of a changed `updateStage`.** An older client that changes a placement was promised that nothing moves. `updateStage` refuses with a code of its own: `placement_required` says the target cannot be used, and a client would offer another.
- **Forwarded addresses instead of new ones.** New default addresses would break bookmarks, callbacks and custom domains at a routine move.
- **Only targets are moved.** A subscription has no forwards, base domains or volume copies to move by. `placement` leaves room for one.
- **`--create` does not name a project.** It answers whether to create, never where, and a name somebody has to live with is not implied by it.

## What people notice

A pipeline that creates its project with `--create` alone adds `--project <slug>`. One that names its project, or deploys to a host with one project, changes nothing. One whose marker sends a stage to another control plane without a project there adds `--project`. Whoever changed a stage's target with `stages update` uses `stages move`.
