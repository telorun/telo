---
status: draft
priority: high
depends-on: []
packages: [modules/app, modules/kubernetes, packages/deploy-protocol, cli, docs]
refinement: not-ready
---

# An app says which apps it calls, a stage can be moved, and a project is named by a person

## Problem

A stage (`staging`, `production`) is meant to host several apps of a project, such as a set of microservices. Three things are missing for that, and each needs Telo.

- **An app cannot say that it calls another.** A manifest can declare a need for a database or a public URL, but not for the app next to it. Microservices of one stage have to call each other at public URLs typed in as variables, which nothing checks.
- **A stage cannot be moved.** `updateStage` takes another placement "for environments created from now on; none moves", so a stage's apps end up spread over targets. Only draining a whole target moves them.
- **Projects get names nobody gave.** With no project on the host, `telo deploy --create` makes one named after the workspace's directory. That name then shows wherever the project does, long after other apps joined it. On a host whose only project is the `default` it was installed with, the first person's app lands there unasked.

This is the Telo half: the need type, the deploy protocol and the CLI. The control plane, its agents and Studio are `plans/2027-01-01-stages-host-apps-together.md` in telorun/platform, whose second part waits for the release that ships this. That plan depends on what this one makes possible, never on a name or a shape below: those are decided here.

## Constraints

None.

## Surface

**Added**

- Need type `App.ApplicationAccess`, exported by the `app` module: parameters `application` (the callee's `metadata.name`), `port` (a key of its `ports:`) and `protocol` (what the caller speaks to it, `http` when left out); field `url`.
- Deploy protocol feature `applicationAccess`.
- `appId` in `setNeed`, beside `values` and `offering`: the app chosen for the need.
- `NeedValues.appId`: the app chosen, or null.
- `DeploymentSpec.needs[].appId`: the app the deployment was given, or null.
- `appId` in the audit entry of `need.set`.
- Outcome code `application_access_unavailable` (side `app`).
- Deploy protocol feature `stages.move`.
- `moveStage`, `POST stages/{stage}/move`, and its request shape `MoveStage`: a `placement` of kind `target` with its `targetId`, and no `namespace`.
- `listStageEnvironments`, `GET stages/{stage}/environments`.
- Deployment trigger `move`.
- Audit action `stage.moved`, with `toTargetId`.
- Problem code `stage_in_use` (409).
- CLI: `telo deploy needs set <app> <need> --to-app <app>`.
- CLI: `telo deploy stages move <stage> --target <target> [--no-wait]`.
- CLI prompts of a first `telo deploy`: `Which project should <app> go to?`, `Project name:` and `Short name (lowercase letters, digits and dashes):`.

**Changed**

- `telo deploy` with no project to use: a terminal asks for the name. Without a terminal only `--create --project <slug>` has one created; `--create` alone exits 1 with `ERR_DEPLOY_PROJECT_REQUIRED`.
- `telo deploy` at a terminal with no project linked or named: asks which project, where the host has several, or has one that does not hold the app and `--create` is not given.
- `telo deploy`'s question before it creates something: names the project an app goes to, and the slug of a new one.
- `telo deploy needs list`: shows the chosen app.
- `telo deploy stages update --target`, naming another target: refused once an app was deployed in the stage, naming `stages move`.
- `createProject` with no `slug`, under a name that gives none (such as `日本`): 422 `validation_failed` at `/body/slug`.
- `updateStage` from one target to another: 409 `stage_in_use` once an app was deployed in the stage; before that, its apps follow the stage. Another `namespace` on the same target does what it did: it is for apps added later, and none moves.
- `drainTarget`: a target that forwards addresses for apps moved off it may be drained to any target.
- `deleteTarget`: 409 `environment_exists` also while apps on more than one other target have addresses under one of its base domains.
- `Forward.record`: for a target that is not drained, the name itself, never `*.<base domain>`.
- The descriptions of `Kubernetes.NamespaceAccess` and its page: the rights are in a namespace that holds nothing but what the app makes, not necessarily the one it runs in.

**Removed**

- The workspace's directory as the name of a new project, and `app` as the slug of a project whose name gives none.
- The 422 of `drainTarget` that ties a target to the one destination already running apps under its base domains.

## Vocabulary

None.

## Impact

- **Performance:** None.
- **Complexity:** Low in the module and the CLI: one need type, one command, one flag, three prompts. Medium in the protocol and for every host: two features with their twins and vectors, apps that must move as a group, and addresses a target forwards long after a stage left it.

## Solution

### A private call is a declared need

The caller names the app and the port, and reads `url` as it reads any other need. `url` is a `Telo.Url`, `<protocol>://<host>:<port>`, with no path and no credentials. Under `telo run` its variable is set by hand.

**Who may be called.** Any TCP port with `exposure: network` of an app in the same stage, except a `telo.run/provisioner+http` one. Where the target keeps apps apart, only an app that declared the call is let through; a host documents the targets that do not. `protocol` is a bare service name (`http`, `grpc`), never `tcp` or `udp`, and becomes the scheme of `url`. A port declared as `acme.example/sync+http` is called with `http`; one declared as `acme.example/sync` cannot be called.

**Which app is meant.** The one of that name in the same project that is in the caller's stage. A workspace app's name is its `source.name`; an `oci` app's is the application name of its current deployment, so one never deployed has to be chosen. `telo deploy needs set --to-app` chooses where the name does not settle it. Values set for the need win over both. The choice belongs to the app in that stage and is not copied by a promotion, as with an offering.

**The address exists before the callee runs.** It belongs to the callee's app in the stage and the port's name, and stays the same while the callee is on that target: through its deployments, a changed port number, a scale and a suspension. So two apps may call each other, and a set of apps is promoted into a stage in any order. The caller does not wait for the callee.

**What is checked.** A deployment that takes values as they are now (deploy, promote, redeploy, and a resume that does) reads the choice, else the name, and is held to the table. Where the callee has a current deployment, the named port must be open to the network over TCP, with a `protocol` equal to the parameter or ending in `+<parameter>`. A deployment that repeats recorded values is not held to it.

| Case | The caller's deployment |
| --- | --- |
| No app of that name in the stage, or several | fails `inputs_missing`, naming them |
| The app is settled and cannot be called: gone, not in the stage, on another target, or the port is missing, not open to the network over TCP, or speaks another protocol | fails `application_access_unavailable`, naming app and port |
| Either of these, for a need the app can run without, its app not chosen by hand | goes on with the need left out, its `appId` null |
| Later the callee drops the port or is deleted | is not touched: calls fail until it is back. The next deployment with values of now ends as above; one that repeats recorded values goes on |

**What is recorded.** A deployment records the app it was given (`appId`), never the address. One that takes its values as recorded (a rollback, a restart, a changed address or claim, the resume of an app its user closed, a drain, a move) uses the recorded app, leaves out a need that was left out, and forms the address then. It does not judge the callee, so an app whose callee dropped the port or was deleted can still be restarted, given a new credential and moved. Where the callee is not on the caller's target, because it was deleted or runs elsewhere, `url` is the address it would have there: nothing answers at it, and it is never another app's.

**How a host knows the type.** By the need's type in `telo needs report`: module `oci://ghcr.io/telorun/app`, name `ApplicationAccess`, compared as text. The protocol package exports the pair in both twins. On a host with the feature, `telo deploy` neither asks for the need's `url` nor warns that it is missing; on any other it asks, as for every need.

It is not a need claim: there is no provisioner, no admin and nothing kept after a detach.

### A stage moves on request

`moveStage` takes `{ placement }`, a target and no `namespace`, needs `admin` and `If-Match`, and answers 202 with the stage. On the stage's own target its namespace stays; on another it is the one the host gives where none is named. An app already on the target is not moved, whatever its namespace. A stage that is, or has an app, on a subscription is not moved: 404 `feature_unsupported`. The stage's placement changes at once, so new apps go there. Each app then moves as a drain moves one: its instances are ready at the destination before the old ones stop, except that an app with volumes stops for their last round, and one that cannot move is named and stays.

At most four apps are copied or brought up at a time, here and in a drain. One that only waits for its group takes no place, so a group of any size completes; it shows as `moving` until the group switches.

- **Apps joined by calls move as one**, in a stage's move and in a drain. The group is the apps on one target whose current deployments name each other, directly or through others, idle ones included and deleted ones not. They switch together once all are healthy at the destination. First every volume of the group is copied once, while all its apps serve. Then the apps without volumes are brought up. Once those are healthy, or where there are none, the apps with volumes stop, within the same limit of four, for the last round and their start. Until that stop the old instances serve and answer each other as before; an instance already started at the destination gets no public request before the switch, and its calls to an app not there yet fail. From the stop until the switch, calls to the stopped apps fail and their public requests wait as in any drain. Where one fails, all stay, still answering each other: an app that had stopped starts again where it was, with what it wrote at the destination copied back. The failed one is blocked with its own error, the others with `application_access_unavailable`. Once one app of a group has stopped, the group finishes or goes back, and is no longer canceled.
- **Progress** is `listStageEnvironments` (`viewer`): every app in the stage with its `move`, in the shape a drain lists it, kept until the next move.
- **Again and back.** The same request tries the blocked ones again. Naming another target, the old one included, cancels what has neither switched nor stopped for its volumes, and moves everything there. Naming the stage's own target gathers a stage that is spread.
- **Addresses do not change.** Whoever holds a base domain answers every address under it and forwards those that run elsewhere; a drain hands that duty over with the base domains. `listForwards` shows the forwards, so a host serving `stages.move` serves `targets.drain` too. Deleting a target gives each of its base domains to the one target running apps under it, which then forwards the rest. Where several do, the deletion is refused `environment_exists`, naming those apps; draining the target to any of them, which has nothing left to move, hands the base domains over.
- **Volumes and need claims** go as in a drain. The whole request is refused `need_offering_exists` while an app to be moved holds a need offering. Deleted apps that can be restored stay where they are.
- **`updateStage`** refuses another target with `stage_in_use` once an app was deployed in the stage, on every host serving `stages.move`. Any other host may refuse it so. To or from a subscription it does what it did: new apps go there and none moves. Another `namespace` on the same target is still for apps added later.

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

### Namespace access

A host may run every app of a stage in one namespace, where rights would let an app read its neighbours' Secrets. So the description of `Kubernetes.NamespaceAccess` and its page stop saying that the app has the namespace it runs in to itself.

### Docs and release

- The deploy protocol's README, with schema, both twins and vectors for the two features.
- The `app` module's description and README; its `requires:` floor from `telo release floor`.
- The guide on providing needs, the guide on deploying from CI, the diagnostics page for `ERR_DEPLOY_PROJECT_REQUIRED`, and the namespace access page.
- The benefits ledger: an app calls its neighbour at an address the host supplies.
- One changelog fragment per unit and kind.

## Examples

### Two apps that call each other

`todo/telo.yaml`:

```yaml
kind: Telo.Application
metadata: { name: Todo, version: 1.0.0 }
imports:
  App: oci://ghcr.io/telorun/app@0.13.0
  Http: oci://ghcr.io/telorun/http-server@0.53.0
  HttpClient: oci://ghcr.io/telorun/http-client@0.30.0
targets: [!ref server]
ports:
  http: { env: PORT, protocol: http, default: 8080 }
needs:
  billing:
    kind: App.ApplicationAccess
    parameters: { application: Billing, port: http }
  site: { kind: Telo.PublicUrl, optional: true, parameters: { port: http } }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - { path: /v1, mount: !ref api }
---
kind: Http.Api
metadata: { name: api }
routes:
  - request: { path: /completed, method: GET }
    handler:
      kind: Telo.Value
      value: { count: 12 }
    returns:
      - status: 200
        content:
          application/json:
            body: { count: !cel "result.count" }
  - request: { path: /balance, method: GET }
    handler:
      kind: HttpClient.Request
      client:
        kind: HttpClient.Client
        baseUrl: !cel "string(resources.billing.url)"
      url: /v1/balance
      method: GET
      throwOnHttpError: true
    returns:
      - status: 200
        content:
          application/json:
            schema: { type: object, properties: { amount: { type: integer } }, required: [amount] }
            body: { amount: !cel "result.body.amount" }
```

`billing/telo.yaml`, which bills by what `Todo` completed:

```yaml
kind: Telo.Application
metadata: { name: Billing, version: 1.0.0 }
imports:
  App: oci://ghcr.io/telorun/app@0.13.0
  Http: oci://ghcr.io/telorun/http-server@0.53.0
  HttpClient: oci://ghcr.io/telorun/http-client@0.30.0
targets: [!ref server]
ports:
  http: { env: PORT, protocol: http, default: 8081 }
needs:
  todo:
    kind: App.ApplicationAccess
    parameters: { application: Todo, port: http, protocol: http }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - { path: /v1, mount: !ref api }
---
kind: Http.Api
metadata: { name: api }
routes:
  - request: { path: /balance, method: GET }
    handler:
      kind: HttpClient.Request
      client:
        kind: HttpClient.Client
        baseUrl: !cel "string(resources.todo.url)"
      url: /v1/completed
      method: GET
      throwOnHttpError: true
    returns:
      - status: 200
        content:
          application/json:
            schema: { type: object, properties: { amount: { type: integer } }, required: [amount] }
            body: { amount: !cel "int(result.body.count) * 5" }
```

`protocol` is written where the port speaks something else, such as `protocol: grpc`. Under `telo run` each address is a variable:

```console
$ TELO_NEED_TODO__URL=http://localhost:8080 telo run ./billing
$ TELO_NEED_BILLING__URL=http://localhost:8081 telo run ./todo
$ curl http://localhost:8080/v1/balance
{"amount":60}
```

`telo check` holds the parameters to the type. With `parameters: { app: Billing, port: http }`, and then with `protocol: tcp`:

```console
$ telo check ./todo
todo/telo.yaml:13:5  error  Need 'billing': parameters do not satisfy need type 'App.ApplicationAccess' — must have required property 'application'.  NEED_PARAMETERS_INVALID
$ telo check ./todo
todo/telo.yaml:13:63  error  Need 'billing': parameters do not satisfy need type 'App.ApplicationAccess' — at 'protocol': must NOT be valid.  NEED_PARAMETERS_INVALID
```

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
failed  dpl_4f1kQz8Xw2LrT6vNcB3m5p
  The app needs values its environment does not set.  inputs_missing
  billing: no app named Billing is in production
$ telo deploy ./billing
Create at https://deploy.acme.example: app 'billing' in project 'acme'? [y/N] y
healthy  dpl_9sVb3NcX7mKq1RtY5wZe2L
$ telo deploy ./todo
healthy  dpl_2LpW8xTg6QnJ4vHd9Ck3Ya
```

`Billing` finds `Todo` although no deployment of `Todo` was healthy yet. In a stage added later both apps exist from the start, so neither order fails.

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

### Choosing the app

Two apps of the stage are named `Billing`:

```console
$ telo deploy ./todo
failed  dpl_6RmC1yUf8KsA3bGj7Xh4Dv
  The app needs values its environment does not set.  inputs_missing
  billing: billing-eu and billing-us are both named Billing; choose one
$ telo deploy needs set todo billing --to-app billing-eu
  saved billing: app billing-eu
$ telo deploy ./todo
healthy  dpl_5TnE9zWi2PqF7cMk4Vb8Ls
$ telo deploy needs list todo
billing  app billing-eu
```

The app chosen has no such port in the version it runs:

```console
$ telo deploy ./todo
failed  dpl_8HdG4aRo6JxU1eNp3Ty9Kw
  An app this one is joined to by a private call is not available.  application_access_unavailable
  billing: Billing has no port http open to the network
```

On the wire:

```http
PUT /deploy/v1/environments/env_3KfP7sLm9QwX2vBn5RtZ8c/needs/billing HTTP/1.1
Content-Type: application/json

{ "appId": "app_6YhT4jDk1NcV8xGr3MpS7b" }

HTTP/1.1 200 OK
Content-Type: application/json

{
  "need": "billing",
  "fields": [],
  "offering": null,
  "appId": "app_6YhT4jDk1NcV8xGr3MpS7b",
  "updatedAt": "2027-01-10T09:00:00.000Z",
  "updatedBy": { "type": "user", "id": "usr_1QaZ5wSx9EdC3rFv7TgB2y", "name": "Ada" }
}
```

An app that is unknown, or of another project:

```http
PUT /deploy/v1/environments/env_3KfP7sLm9QwX2vBn5RtZ8c/needs/billing HTTP/1.1
Content-Type: application/json

{ "appId": "app_0ZzY9xXw8VvU7tTs6RrQ5p" }

HTTP/1.1 422 Unprocessable Content
Content-Type: application/problem+json

{
  "type": "about:blank",
  "title": "Validation failed",
  "status": 422,
  "code": "validation_failed",
  "detail": "The project has no such app.",
  "errors": [{ "pointer": "/body/appId", "code": "unknown", "message": "The project has no such app." }]
}
```

`appId` beside `values` or `offering` is the same refusal at `/body`. The CLI refuses it before anything is sent, and refuses a host without the feature by name:

```console
$ telo deploy needs set todo billing --to-app billing-eu --offering postgres
Give the need's fields, --offering or --to-app, not more than one.
$ echo $?
2
$ telo deploy needs set todo billing --to-app billing-eu --control-plane https://old.acme.example
error  https://old.acme.example does not serve applicationAccess (calls between the apps of a stage); nothing was sent.  ERR_DEPLOY_FEATURE_UNSUPPORTED
```

A host serving both features lists them in the `features` of its discovery document: `"applicationAccess"`, `"stages.move"`, and `"targets.drain"` with the second. The member `spec.needs` of `todo`'s next deployment holds the app it was given, and no address:

```json
[{ "need": "billing", "fields": [], "appId": "app_6YhT4jDk1NcV8xGr3MpS7b" }]
```

The choice in the audit log:

```json
{
  "id": "aud_4RfV5tGb6YhN7uJm8IkO9l",
  "at": "2027-01-10T09:00:00.000Z",
  "actor": { "type": "user", "id": "usr_1QaZ5wSx9EdC3rFv7TgB2y", "name": "Ada" },
  "action": "need.set",
  "target": { "type": "environment", "id": "env_3KfP7sLm9QwX2vBn5RtZ8c" },
  "projectId": "prj_7Hq2ZkV9sYb4WnE1tRc6Jd",
  "clientAddress": null,
  "userAgent": null,
  "metadata": { "need": "billing", "offering": null, "appId": "app_6YhT4jDk1NcV8xGr3MpS7b" }
}
```

### Moving a stage

Before, the obvious command succeeds and moves nothing:

```console
$ telo deploy stages update production --target eu-2
1. production  Production  target eu-2
```

After, it is refused once an app was deployed there, and the stage is moved. `Billing` does not fit at first, so `Todo`, which is joined to it, stays too; `reports` calls neither:

```console
$ telo deploy stages update production --target eu-2
error  An app was deployed in the stage, so its placement is changed by moving it.  stage_in_use
  telo deploy stages move production --target eu-2
$ telo deploy stages move production --target eu-2
  production moves to eu-2; each app serves where it is until it runs there
  billing · production  blocked capacity_exceeded There is no room for this where the environment runs. (512 MiB asked, 128 MiB free)
  reports · production  moved
  todo · production  blocked application_access_unavailable An app this one is joined to by a private call is not available. (stays with billing, which could not be moved)
Some apps could not be moved and serve where they were: free what they name, then run telo deploy stages move production --target eu-2 again.
$ echo $?
1
```

Once the machine of `eu-2` has room, the same command moves the two together:

```console
$ telo deploy stages move production --target eu-2
  production moves to eu-2; each app serves where it is until it runs there
  billing · production  moved
  reports · production
  todo · production  moved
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

Both stages ran on `eu-1`, whose base domain `eu.acme.example` their addresses are under. They answer as before, forwarded by `eu-1`. Before, `eu-1` could be drained only to the one target running apps under its base domains. Now it may go to either, and is not deleted while two targets could inherit the domain:

```console
$ telo deploy targets delete eu-1
error  Apps on several targets have addresses under eu.acme.example, a base domain of this target.  environment_exists
  telo deploy targets drain eu-1
$ telo deploy targets drain eu-1 --to eu-2
  draining to eu-2: 0 left, 0 moving, 0 blocked, 2 addresses forwarding
Point these records at eu-2 (203.0.113.20), then delete eu-1:
  *.eu.acme.example  (https://todo-production-m4p7r1.eu.acme.example, https://todo-staging-t8w2c5.eu.acme.example)
  telo deploy targets delete eu-1
```

On the wire, the request and then the first app of the stage while `Billing` is blocked:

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

`updateStage` with another target, once an app was deployed:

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

- Both twins pass the vectors of the two features, and of the changed `updateStage`, `createProject`, `drainTarget` and `deleteTarget`; `updateStage` from an ended subscription to a target is accepted.
- `telo check` takes the need with `protocol: grpc` and without one, and refuses an unknown parameter, `tcp`, `udp` and `acme.example/sync+http`.
- Vectors: an optional need is left out with no app of the name and with several, and fails once its app was chosen and is gone; a restart and a `claims` deployment go on with a deleted callee and with one that dropped the port; `updateStage` takes another `namespace` on the same target after a deployment, and `moveStage` refuses a `namespace`.
- The two manifests above answer each other under `telo run` with the two variables set.
- Against a host with the feature, `telo deploy ./todo` at a terminal asks nothing about `billing`; against one without it, it asks for the `url`.
- Each session above prints what it shows. A deploy with `--create` alone on an empty host exits 1 and creates nothing; a pipeline on a host with one project is unchanged. Each row of the table of projects has a test.
- A host without a feature is refused by name before anything is sent.
- `telo deploy stages move` interrupted half way leaves a move that finishes by itself.

What only a host can show is verified by the platform's plan: a caller still reaching its callee after a changed port number, a rollback or a move; a group of six moving whole; a group with two volumes finishing, and one going back; no app of a group started at the destination before every volume was copied once; and a caller of a deleted app taking a rotated credential and being drained.

## Decisions

- **The type is the `app` module's.** The kernel interprets nothing in it, and `Kubernetes.NamespaceAccess` already shows a host supplying a module's type. `Telo.PublicUrl` is an app's own public address and cannot carry a second meaning.
- **Declared, not a name typed into code.** A host whose apps share no network has no DNS name to offer, and a declared call can be checked, and limited to those who made it where the target keeps apps apart.
- **The caller states the protocol.** The callee's own is unknown until it is deployed, and the address must exist before. Requiring a deployed callee instead would force an order on every new stage, and two apps calling each other could never start.
- **No key on the callee.** Consent would have to be written into every app that is called, published ones included, which a project that owns both apps does not need.
- **The app is recorded, not the address.** A recorded address is dead after the callee moves, and redeploying callers on every change would restart them for nothing.
- **Only deployments with values of now judge the callee.** A restart, a new credential or a drain of a working app must not fail because of another app.
- **`telo check` does not verify the callee's port.** The version deployed decides it, not the checkout.
- **A missing callee is named, not created.** `telo deploy` deploys one application; creating others would make apps whose values nobody was asked for.
- **`moveStage` instead of a changed `updateStage`.** An older client that changes a placement was promised that nothing moves. `updateStage` refuses with a code of its own: `placement_required` says the target cannot be used, and a client would offer another.
- **Groups instead of calls forwarded between targets.** Moved one by one, a blocked app would be parted from its callers until somebody noticed. Targets share no network, and a second path for private traffic would be kept for good to serve minutes of a move.
- **Forwarded addresses instead of new ones.** New default addresses would break bookmarks, callbacks and custom domains at a routine move.
- **Only targets are moved.** A subscription has no forwards, base domains or volume copies to move by. `placement` leaves room for one.
- **`--create` does not name a project.** It answers whether to create, never where, and a name somebody has to live with is not implied by it.

## What people notice

A pipeline that creates its project with `--create` alone adds `--project <slug>`. One that names its project, or deploys to a host with one project, changes nothing. One whose marker sends a stage to another control plane without a project there adds `--project`. Whoever changed a stage's target with `stages update` uses `stages move`.
