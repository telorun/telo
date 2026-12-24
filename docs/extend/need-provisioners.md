---
sidebar_label: Need Provisioners
slug: /extend/need-provisioners
description: "Supply a need type of your own from a host without a host release: write an application that serves the three provisioner routes, supervise the server it makes things on, check it with a copyable test manifest, publish it and let a host admin register it as an offering."
---

# Writing a need provisioner

A [need type](./need-types.md) is declared by any module, so no host can ship a supplier for each
one. A **provisioner** is how whoever knows a product supplies it: an ordinary `Telo.Application`
that makes what the need type asks for (a queue and its login, a database and its role) when a
host calls it. A host's admin registers the provisioner's environment as an **offering**, and
every application declaring that need type is then supplied from it. Nothing in Telo's built-in
vocabulary marks a provisioner: what it supplies is what its `GET /v1/offering` answers.

This page uses an invented need type, `Acme.QueueAccess` (fields `url`, sensitive), and a
queue server `acme-queue`. The normative spec of the three calls is
[`packages/provisioner-protocol/README.md`](../../packages/provisioner-protocol/README.md); the
host's side, offerings and claims, is in [Providing needs](../guides/providing-needs.md).

## The shape of one

A provisioner is an application with:

- **one port of protocol `telo.run/provisioner+http`**, `transport: tcp`, `exposure: network`,
  that an `Http.Server` listens on, mounting an `Http.Api` with the three routes. The caller is
  the agent of the target that hosts the offering's environment, on that target's own network;
  the protocol carries no credentials, and no host ever routes such a port, so it is never
  public;
- the **workload** that makes things, when it has one: a server it supervises, or the objects of
  an operator it drives. Its own `exposure: network` ports are the ones `addresses` reports
  (below);
- **needs** of its own: durable storage for the workload, a generated secret for the
  passwords it derives.

| Route | Answers |
| --- | --- |
| `GET /v1/offering` | 200 `{ type: { module, name }, version, features, external }`: what it supplies. `module` is the location of the need type's module without version or pin, as `telo needs report` prints it. |
| `PUT /v1/claims/{claimId}` | 200 `{ internal: { <field>: <text> }, external: { <field>: <text> } \| null }` when the claim is ready, 202 `{ message }` while the work runs. |
| `DELETE /v1/claims/{claimId}` | 204 when it is gone **or was never there**, 202 `{ message }` while it is going. |

The values are keyed by the need type's field names, as text. `external` is the value set for
claimants on other targets, with an address the provisioner makes and knows (a load balancer it
creates); one that makes none answers `external: false` on its offering and `null` on claims.

## A complete provisioner

This one supervises `acme-queue`, a queue server shipped with it, and makes one queue and one
login per claim. Its `claimSecret` need gives it a secret to derive the claim's password from, so
a repeated `PUT` yields the same password.

```yaml
kind: Telo.Application
metadata: { name: QueueProvisioner, version: 0.1.0 }
imports:
  Http: oci://ghcr.io/telorun/http-server@<version>
  HttpClient: oci://ghcr.io/telorun/http-client@<version>
  Process: oci://ghcr.io/telorun/process@<version>
  Crypto: oci://ghcr.io/telorun/crypto@<version>
needs:
  claimSecret: { kind: Telo.GeneratedSecretKey, parameters: { bytes: 32, encoding: base64url } }
ports:
  queue: { env: QUEUE_PORT, protocol: amqp, transport: tcp, exposure: network, default: 5672 }
  provisioner: { env: PROVISIONER_PORT, protocol: telo.run/provisioner+http, transport: tcp, exposure: network, default: 8099 }
targets:
  - !ref server
  - !ref api
---
kind: Process.Instance
metadata: { name: server }
program: !module-path ./queue-server.mjs
args: [!cel "string(ports.queue)"]
ports:
  queue: !cel "ports.queue"
---
kind: Http.Server
metadata: { name: api }
listen:
  port: !cel "ports.provisioner"
mounts:
  - path: /v1
    mount: !ref protocol
---
kind: Http.Api
metadata: { name: protocol }
routes:
  - request: { path: /offering, method: GET }
    handler:
      kind: Telo.Value
      value:
        type: { module: oci://ghcr.io/acme/queue, name: QueueAccess }
        version: 3.1.0
        features: []
        external: false
    returns:
      - status: 200
        content: { application/json: { body: !cel "result" } }
  - request:
      path: /claims/{claimId}
      method: PUT
      schema:
        params: { type: object, required: [claimId], properties: { claimId: { type: string } } }
        body:
          type: object
          required: [addresses]
          properties:
            addresses:
              type: object
              required: [queue]
              properties:
                queue:
                  type: object
                  required: [host, port]
                  properties: { host: { type: string }, port: { type: integer } }
    handler:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema:
          type: object
          required: [claimId, host, port]
          properties: { claimId: { type: string }, host: { type: string }, port: { type: integer } }
      outputType:
        kind: Telo.JsonSchema
        schema:
          type: object
          required: [ready, url]
          properties: { ready: { type: boolean }, url: { type: string, x-telo-sensitive: true } }
      steps:
        - name: password
          invoke: { kind: Crypto.DeriveKey }
          inputs:
            secret: !cel "resources.claimSecret.key"
            info: !cel "inputs.claimId"
            length: 24
        - name: queue
          invoke: { kind: HttpClient.Request, method: PUT, throwOnHttpError: true }
          inputs:
            url: !interpolate "http://127.0.0.1:${{ ports.queue }}/queues/${{ inputs.claimId }}"
      outputs:
        ready: !cel "steps.queue.result.body.ready"
        url: !interpolate "amqp://${{ inputs.claimId }}:${{ steps.password.result.key }}@${{ inputs.host }}:${{ inputs.port }}/${{ inputs.claimId }}"
    inputs:
      claimId: !cel "request.params.claimId"
      host: !cel "request.body.addresses.queue.host"
      port: !cel "request.body.addresses.queue.port"
    returns:
      - when: !cel "!result.ready"
        status: 202
        headers: { Retry-After: "1" }
        content: { application/json: { body: { message: the queue is being made } } }
      - status: 200
        content: { application/json: { body: { internal: { url: !cel "result.url" }, external: null } } }
    catches:
      - status: 503
        headers: { Retry-After: "5" }
        content: { application/problem+json: {} }
  - request:
      path: /claims/{claimId}
      method: DELETE
      schema:
        params: { type: object, required: [claimId], properties: { claimId: { type: string } } }
    handler: { kind: HttpClient.Request, method: DELETE, throwOnHttpError: true }
    inputs:
      url: !interpolate "http://127.0.0.1:${{ ports.queue }}/queues/${{ request.params.claimId }}"
    returns:
      - { status: 204 }
    catches:
      - status: 503
        headers: { Retry-After: "5" }
        content: { application/problem+json: {} }
```

What each part does:

- **`addresses`.** The request's `addresses` gives, for each other `exposure: network` port of
  the provisioner's environment (here `queue`), where claimants on the hosting target reach it:
  `{ queue: { host, port } }`. The provisioner never builds that address from `ports.queue`,
  which is the number inside its own process. A schema on the request body, as above, makes a
  missing address a refusal rather than a value built from nothing.
- **A claim id is the name.** `claimId` matches `^[a-z][a-z0-9]{7,31}$`: at once a Kubernetes
  object name with room for a suffix, an unquoted SQL identifier and a URL user. The host mints
  it, never reuses it, and it is opaque: use it as it is for the queue, the login and the path,
  and derive no second name from it, since `DELETE` carries only the id.
- **Idempotent by claim id.** `PUT` is an upsert: the same request again is the poll, and a
  changed `need` or `addresses` binds again. A provisioner makes the queue only if it is not
  there, and answers the same values each time it is ready: the password comes from
  `Crypto.DeriveKey` over the secret with the claim id as `info`, never from `Crypto.Random`.
  `DELETE` answers 204 for an id it never made. At most one call per claim is in flight, and at
  most 4 per offering, so no lock is needed per claim.
- **A workload with `Process.Instance`.** `Process.Instance` is a `Telo.Service`, so it starts
  only because `targets:` lists it, and it holds the application open while it supervises. The
  start returns once every port under `ports` accepts a connection, and the program is started
  again after every exit. The port `queue` is read only by the instance, so a host or a test
  supplying it `0` gives it a free number the program binds itself. A server shipped as a
  per-platform build is `program: !native-path acme-queue/bin/acme-queue` over a `native:` entry;
  see [Native files](./native-files.md). The `process` module's
  documentation covers restarts, stopping and what is cleaned up.
- **First-time setup in `targets:`.** What the workload needs once, such as a data directory
  made by an initialization program, is a `Telo.Sequence` listed in `targets:` before the
  instance: `targets: [!ref setup, !ref server, !ref api]`. Build the data under another name and
  rename it into place, so a setup cut short is not taken for a finished one. A `Telo.DurableDirectory`
  need gives the directory.
- **A route that calls an operation with `throws:`** needs a `catches:` entry, or `telo check`
  refuses it with `UNCOVERED_THROW_CODE`. The one above answers 503 for every failure of the
  queue server, which a host retries. `throwOnHttpError: true` is what makes a 4xx or 5xx of the
  queue server a failure; without it the `DELETE` route would answer 204 for a queue that is still
  there.

`queue-server.mjs`, the stand-in for `acme-queue` the manifest supervises:

```js
#!/usr/bin/env node
// queue-server.mjs <port>: a queue broker that makes each queue in two calls.
//   PUT    /queues/<name>  202 {ready:false} while it makes the queue, 200 {ready:true} after
//   DELETE /queues/<name>  204, whether the queue existed or not
import { createServer } from "node:http";

const port = Number(process.argv[2]);
const queues = new Map();

createServer((request, response) => {
  const name = new URL(request.url, "http://localhost").pathname.replace(/^\/queues\//, "");
  response.setHeader("content-type", "application/json");
  if (request.method === "DELETE") {
    queues.delete(name);
    response.statusCode = 204;
    response.end();
  } else if (request.method === "PUT" && !queues.get(name)) {
    queues.set(name, true);
    response.statusCode = 202;
    response.end(JSON.stringify({ ready: false }));
  } else {
    response.end(JSON.stringify({ ready: true }));
  }
}).listen(port);
```

## 202, 503 and retries

The host calls again by the answer:

| Answer | The host |
| --- | --- |
| 200 / 204, as the call's answer | done |
| 202 | the claim is `pending`; `PUT` again after the wait |
| 408, 429, 5xx, a refused or reset connection, a timeout | the same: transient |
| any other 4xx | a **refusal**: the claim is `failing` with the `detail` of an `application/problem+json` body as its message, and is tried again at a changed request, else at the next deployment of the offering's environment, else every 10 minutes |

The wait after a failure in a row is 5 seconds, doubling to 60, and a `Retry-After` is honoured
within that range. Each call is bounded at 30 seconds; a timeout is an unknown outcome and the
same request is sent again.

- **Answer 202 while the work runs**, with a `message` that says what is happening. The retry is
  the poll: the next `PUT` for the same claim finds the work further along.
- **Answer 202 or 503 while starting, never a 4xx.** A 4xx is a refusal, and a claim refused is
  tried again only at a changed request, at the next deployment, or every 10 minutes. The manifest above listens only after its server
  accepts connections, so a call before that is a refused connection, which is transient. A
  provisioner that listens first answers 503 until its workload is up.
- **A need it cannot supply is a 422** with a problem whose `detail` names why (a feature it
  lacks, a parameter beyond what it gives); the host shows it as the claim's message.
- A response body is at most 64 KiB and a field value at most 32 KiB. Ignore request members you
  do not know: within `/v1` members are only added.

A host sends `PUT` again when `need` or `addresses` differ from the request last answered 200,
and once after each deployment of the offering's environment; a ready claim is otherwise not
called.

## Checking a provisioner

Run this test manifest against your provisioner. It starts the provisioner as a child with every
port supplied `0` and every need given by its fields, then plays what a host does: reads the
offering, makes a claim (calling again while it answers 202), makes it again and requires the
same values, removes it (calling again while it answers 202), and removes an id it never made.

```yaml
kind: Telo.Application
metadata: { name: ProvisionerTest, version: 1.0.0 }
imports:
  App: oci://ghcr.io/telorun/app@<version>
  HttpClient: oci://ghcr.io/telorun/http-client@<version>
  Timer: oci://ghcr.io/telorun/timer@<version>
  Assert: oci://ghcr.io/telorun/assert@<version>
targets:
  - !ref test
---
kind: HttpClient.Request
metadata: { name: call }
---
kind: Telo.Sequence
metadata: { name: test }
with:
  - kind: App.Instance
    metadata: { name: provisioner }
    source: ../telo.yaml
    ports: { queue: 0, provisioner: 0 }
    needs: { claimSecret: { key: cHJvdmlzaW9uZXItdGVzdC1jbGFpbS1zZWNyZXQtMzI } }
targets:
  - !ref provisioner
steps:
  - name: request
    value:
      base: !interpolate "http://127.0.0.1:${{ resources.provisioner.status.ports.provisioner }}/v1"
      body:
        need: { path: jobs, version: ">=3.0.0", features: [], parameters: {} }
        addresses: { queue: { host: 127.0.0.1, port: !cel "resources.provisioner.status.ports.queue" } }
  - name: offering
    invoke: !ref call
    inputs: { url: !interpolate "${{ steps.request.result.base }}/offering", method: GET }
  - name: made
    invoke: !ref call
    inputs: { url: !interpolate "${{ steps.request.result.base }}/claims/ctest0001", method: PUT, body: !cel "steps.request.result.body" }
  - name: untilMade
    while: !cel "steps.made.result.status == 202"
    maxIterations: 120
    do:
      - { name: pause, invoke: { kind: Timer.Delay }, inputs: { duration: 1s } }
      - name: made
        invoke: !ref call
        inputs: { url: !interpolate "${{ steps.request.result.base }}/claims/ctest0001", method: PUT, body: !cel "steps.request.result.body" }
  - name: again
    invoke: !ref call
    inputs: { url: !interpolate "${{ steps.request.result.base }}/claims/ctest0001", method: PUT, body: !cel "steps.request.result.body" }
  - name: removed
    invoke: !ref call
    inputs: { url: !interpolate "${{ steps.request.result.base }}/claims/ctest0001", method: DELETE }
  - name: untilRemoved
    while: !cel "steps.removed.result.status == 202"
    maxIterations: 120
    do:
      - { name: rest, invoke: { kind: Timer.Delay }, inputs: { duration: 1s } }
      - name: removed
        invoke: !ref call
        inputs: { url: !interpolate "${{ steps.request.result.base }}/claims/ctest0001", method: DELETE }
  - name: neverMade
    invoke: !ref call
    inputs: { url: !interpolate "${{ steps.request.result.base }}/claims/ctest0002", method: DELETE }
  - name: verify
    invoke: { kind: Assert.Equals }
    inputs:
      actual:
        type: !cel "steps.offering.result.body.type"
        made: !cel "steps.made.result.status"
        again: !cel "steps.again.result.body == steps.made.result.body"
        removed: !cel "steps.removed.result.status"
        neverMade: !cel "steps.neverMade.result.status"
      expected:
        type: { module: oci://ghcr.io/acme/queue, name: QueueAccess }
        made: 200
        again: true
        removed: 204
        neverMade: 204
```

Fill it with your provisioner's own:

- **`source`**: the path to your application's manifest;
- **`ports`**: one entry per `ports:` key of your provisioner, each `0`; the test reads the
  numbers back from `status.ports`;
- **`needs`**: one entry per `needs:` key, each the need type's fields: `{ key: … }` for a
  `Telo.GeneratedSecretKey`, `{ password: … }` for a `Telo.GeneratedPassword`, `{ path: … }` for a
  `Telo.DurableDirectory`;
- **`need`** and **`addresses`** of the request: the need your claimants declare, with its
  `version`, `features` and `parameters`, and an address for each other `exposure: network`
  port;
- **`expected.type`**: the need type your provisioner supplies.

It fails when the offering answers another type, when the claim is not made, when a second `PUT`
answers another value set (a password drawn at random for each call), when `DELETE` does not
answer 204 once the claim is gone, or when an id never made is not 204.

## Publishing and registering

1. **Publish** the application so a host can deploy it by reference:
   `telo publish oci://ghcr.io/acme/queue-provisioner ./telo.yaml` (see
   [Distributing an application](../guides/distributing-an-application.md)). Pin the versions of what
   it imports like any application.
2. **Deploy** it into an environment of any project, as any application: `telo deploy
   ./queue-provisioner -s production`. The environment must declare exactly one
   `telo.run/provisioner+http` port.
3. A host's **admin registers** that environment as an offering:
   `telo deploy offerings create queue queue-provisioner -s production --allow-project acme`.
   The host reads `GET /v1/offering`; once it answers, the offering is available and supplies a
   need of that type, wherever the claimant declares it, to the projects it is open to.
   Applications that need nothing more declare `Acme.QueueAccess` and no longer ask a person for
   its values. [Providing needs](../guides/providing-needs.md) covers how a host chooses between
   offerings and how claims are detached and deleted.

The type is fixed at the first answer: a later deployment of the provisioner answering another
makes the offering unavailable, so keep the need type and `module` location stable across
versions, and the `version` of what it runs honest, since a claimant's `version:` range is
checked against it.
