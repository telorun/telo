---
sidebar_label: AWS Lambda
slug: /deploy/lambda
description: Package a Telo manifest as an AWS Lambda function — the managed and custom runtime bootstraps, handler kinds per event source, and the packaging flow.
---

# Deploying to AWS Lambda

One manifest is one Lambda artifact. The manifest declares which AWS event
sources the function accepts and what each handler does; the `aws/lambda`
module owns the AWS-facing transport.

This is the deployment shape for event-driven, scale-to-zero workloads. For a
long-running service, use the [Docker image](/deploy/docker) instead.

```yaml
imports:
  Lambda: oci://ghcr.io/telorun/aws/lambda@0.9.1
```

The module is published from the [connectors
repository](https://github.com/telorun/connectors), so it versions on its own
cadence — check the [hub](https://hub.telo.run/?q=Lambda.Function) for the
current version and the full field reference of every kind below, and pin what
you deploy. This page covers packaging and the AWS-side wiring.

## One function, several event sources

`Lambda.Function` is the AWS-facing transport: it represents the function (one
ARN), classifies each incoming event by shape, and dispatches it to whichever
handler matches. Each handler kind carries the matcher, inputs and response
contract of its own source.

| Kind | Capability | Event source |
| --- | --- | --- |
| `Lambda.Function` | `Telo.Service` | The function itself — required in every Lambda manifest. |
| `Lambda.HttpApi` | `Telo.Invocable` | API Gateway HTTP API v2 — routes, request matching, `returns:`/`catches:` rendering, CORS. |
| `Lambda.Sqs` | `Telo.Invocable` | SQS queue trigger, with the standard `batchItemFailures` partial-batch envelope. |
| `Lambda.Direct` | `Telo.Invocable` | Synchronous SDK invokes, Step Functions tasks, EventBridge Scheduler — the catch-all. |
| `Lambda.Handler` | abstract | The contract every concrete handler kind extends. |

Because dispatch is by event shape, one artifact can serve all three at once —
bind API Gateway, the SQS event-source mapping and direct invokes to the same
ARN:

```yaml
kind: Lambda.Function
metadata: { name: main }
handlers:
  - !ref webApi
  - !ref orderProcessor
  - !ref adminTools
```

A handler's `handler:` slot takes any `Telo.Invocable` or `Telo.Runnable`, so
the work itself is ordinary Telo — a `Telo.Sequence`, a `Telo.Value`, a `Crud`
resource — and is not Lambda-specific.

## Packaging

Two runtime models. The manifest is identical in both; what differs is which
bootstrap file you copy into the artifact root.

| AWS runtime | Bootstrap | When |
| --- | --- | --- |
| Managed Node (`nodejs20.x` / `nodejs24.x`) | `cp node_modules/@telorun/lambda/managed.mjs ./index.mjs`, then set the AWS handler to `index.handler` | Most cases. AWS owns the outer loop and calls the exported handler per invocation. |
| Custom (`provided.al2023`, container images) | `cp node_modules/@telorun/lambda/custom.mjs ./bootstrap && chmod +x ./bootstrap` | Containers, or anywhere you want control over the boot sequence. The function polls the AWS Runtime API itself. |

The full flow:

```bash
cd my-lambda
telo install ./telo.yaml                                  # bake controllers + imports into .telo/
cp node_modules/@telorun/lambda/managed.mjs ./index.mjs   # managed-runtime bootstrap
zip -r function.zip telo.yaml index.mjs .telo node_modules
```

`telo install` is not optional here: it materializes every controller and every
imported manifest into `.telo/` beside the manifest, so a cold start performs no
network I/O. Ship that directory inside the artifact.

**The bootstrap invokes the `Lambda.Function` named `main`.** Name your resource
`main`, as the worked examples do, or the invoke finds no resource. It is the
only convention the bootstrap hardcodes.

Test locally with the [AWS Lambda Runtime Interface Emulator](https://github.com/aws/aws-lambda-runtime-interface-emulator)
against a synthetic event payload for the source you are wiring.

## Cold starts

The kernel boots once per execution environment, not once per invocation:
`load()` and `boot()` run in the bootstrap, and each invoke only dispatches. To
keep that boot inside AWS's init budget, defer expensive resources — a resource
declared inside an `x-telo-scope` block is constructed on first use rather than
at boot.

## Environment, needs and the filesystem

The artifact is a Node process embedding the kernel, not the `telo` CLI: there are
no CLI flags, and nothing prompts — an input nothing supplies fails the init.
Lambda already runs the function unprivileged with the package directory read-only
and `/tmp` writable, so the container hardening in
[Running in production](/deploy/production#running-unprivileged) has no
counterpart here. The baked `.telo/` is read from the package; entries the kernel
would derive on top of it cannot be persisted there.

An application with `needs:` must get each required one from the function
configuration, as `telo needs report ./telo.yaml` lists them (run it at build
time): a `Telo.PublicUrl` takes the API Gateway URL in its `TELO_NEED_…`
variable, and a `Telo.DurableDirectory` takes the mount path of an EFS file
system. Execution environments run concurrently, so declare the directory
`access: shared`; the local `/tmp` is neither durable nor shared. See
[Providing needs](/learn/providing-needs). Every runtime-read variable is in
[Environment variables](/reference/environment-variables); `TELO_EGRESS` and
the registry settings only matter at `telo install` time in your build.

### Variables and secrets

Lambda environment variables bind exactly as anywhere else: declare
`variables:` / `secrets:` on the `Telo.Application` with an `env:` key, and set
them in the function configuration. Values resolve at load, so a missing
required one fails the init — visibly, at cold start, rather than at the first
request. See [Application environment variables](/reference/kernel/application-env-variables)
and [Security & supply chain](/deploy/security).

`ports:` has no meaning here — there is no inbound socket. API Gateway is the
listener.

## Worked examples

One manifest per source. Each is a complete `Telo.Application`; package and run
one as described above. The handlers are declared inline in the slot that uses
them, since nothing else refers to them.

### `Lambda.Direct` — the minimal setup

Synchronous SDK invokes, Step Functions tasks, EventBridge Scheduler events, or
any catch-all trigger. The raw event is mapped into the handler's inputs with
CEL.

```yaml
kind: Telo.Application
metadata: { name: LambdaDirectExample, version: 1.0.0 }
imports:
  Lambda: oci://ghcr.io/telorun/aws/lambda@0.12.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
targets:
  - !ref main
---
kind: Lambda.Direct
metadata: { name: greetDirect }
handler:
  kind: Telo.Value
  inputType:
    kind: Telo.JsonSchema
    schema: { type: object, properties: { name: { type: string } } }
  value:
    message: !cel "'Hello, ' + inputs.name + '!'"
inputs:
  name: !cel "event.name"
---
kind: Lambda.Function
metadata: { name: main }
handlers:
  - !ref greetDirect
```

### `Lambda.HttpApi` — routes, CORS and a structured 400

Two routes behind an API Gateway HTTP API v2 trigger. A thrown `ORDER_INVALID`
becomes a 400 with a structured body through the route's `catches:` block.

```yaml
kind: Telo.Application
metadata: { name: LambdaHttpApiExample, version: 1.0.0 }
requires: { telo: ">=0.128.0" }
imports:
  Lambda: oci://ghcr.io/telorun/aws/lambda@0.12.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
targets:
  - !ref main
---
kind: Lambda.HttpApi
metadata: { name: web }
cors: { origin: "*", methods: [GET, POST], allowedHeaders: [Content-Type] }
routes:
  - request: { method: GET, path: "/users/{id}" }
    handler:
      kind: Telo.Value
      inputType:
        kind: Telo.JsonSchema
        schema: { type: object, properties: { id: { type: string } } }
      value:
        message: !cel "'Hello, user ' + inputs.id + '!'"
    inputs:
      id: !cel "request.params.id"
    returns:
      - status: 200
        content:
          application/json:
            body: !cel "result"
  - request: { method: POST, path: "/orders" }
    handler:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema:
          type: object
          required: [body]
          properties:
            body:
              type: object
              properties: { sku: { type: string }, quantity: { type: integer } }
      steps:
        - name: complete
          if: !cel "!has(inputs.body.sku) || !has(inputs.body.quantity)"
          then:
            - name: incomplete
              throw: { code: ORDER_INVALID, displayMessage: An order needs a sku and a quantity. }
      outputs:
        orderId: !cel "'ord_' + uuidv4()"
        sku: !cel "inputs.body.sku"
        quantity: !cel "inputs.body.quantity"
    inputs:
      body: !cel "request.body"
    returns:
      - status: 201
        content:
          application/json:
            body: !cel "result"
    catches:
      - when: !cel "error.code == 'ORDER_INVALID'"
        status: 400
        content:
          application/json:
            body:
              error:
                code: !cel "error.code"
                message: !cel "error.message"
---
kind: Lambda.Function
metadata: { name: main }
handlers:
  - !ref web
```

### `Lambda.Sqs` — per-message retry reporting

With `partialBatchResponse: true` the handler answers `batchItemFailures`, so
AWS retries only the messages that failed. A message fails here when its body
has no `sku` key. `queue` and `batchSize` are informational: your AWS template
wires the event-source mapping, and the runtime does not consult them.

```yaml
kind: Telo.Application
metadata: { name: LambdaSqsExample, version: 1.0.0 }
imports:
  Lambda: oci://ghcr.io/telorun/aws/lambda@0.12.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
targets:
  - !ref main
---
kind: Lambda.Sqs
metadata: { name: orders }
queue:
  queueName: orders
  queueArn: arn:aws:sqs:us-east-1:000000000000:orders
batchSize: 10
partialBatchResponse: true
handler:
  kind: Telo.Value
  inputType:
    kind: Telo.JsonSchema
    schema:
      type: object
      required: [records]
      properties:
        records:
          type: array
          items:
            type: object
            properties: { messageId: { type: string }, body: { type: string } }
  outputType:
    kind: Telo.JsonSchema
    schema:
      type: object
      properties:
        batchItemFailures:
          type: array
          items: { type: object, properties: { itemIdentifier: { type: string } } }
  value:
    batchItemFailures: !cel >-
      inputs.records
        .filter(r, !r.body.matches('"sku"\\s*:'))
        .map(r, {'itemIdentifier': r.messageId})
inputs:
  records: !cel "event.Records"
---
kind: Lambda.Function
metadata: { name: main }
handlers:
  - !ref orders
```

### One function, three sources

One artifact (one ARN, one IAM role) serving API Gateway, an SQS event-source
mapping and direct invokes. Telo matches each incoming event against the
registered handlers by its shape and dispatches it; on the AWS side, bind API
Gateway and the SQS mapping to this function's ARN.

```yaml
kind: Telo.Application
metadata: { name: LambdaMultiKindExample, version: 1.0.0 }
imports:
  Lambda: oci://ghcr.io/telorun/aws/lambda@0.12.0#sha256-m6AEJNfJguLIFgbZuNmO06pdUathLclu3dMHpgqXreQ
targets:
  - !ref main
---
kind: Lambda.HttpApi
metadata: { name: web }
routes:
  - request: { method: GET, path: "/health" }
    handler:
      kind: Telo.Value
      value: { status: ok }
    inputs: {}
    returns:
      - status: 200
        content:
          application/json:
            body: !cel "result"
---
kind: Lambda.Sqs
metadata: { name: eventQueue }
queue: { queueName: app-events }
handler:
  kind: Telo.Value
  inputType:
    kind: Telo.JsonSchema
    schema: { type: object, required: [records], properties: { records: { type: array } } }
  value:
    batchItemFailures: []
inputs:
  records: !cel "event.Records"
---
kind: Lambda.Direct
metadata: { name: admin }
handler:
  kind: Telo.Value
  inputType:
    kind: Telo.JsonSchema
    schema: { type: object, properties: { caller: { type: string } } }
  value:
    pong: !cel "'caller' in inputs && inputs.caller != null ? inputs.caller : 'anonymous'"
inputs:
  caller: !cel "event.caller"
---
kind: Lambda.Function
metadata: { name: main }
handlers:
  - !ref web
  - !ref eventQueue
  - !ref admin
```

## See also

- [Deploy overview](/deploy) — choosing a deployment model.
- [Docker image](/deploy/docker) — the long-running alternative.
- [Running in production](/deploy/production) — signals, exit codes, health checks.
- [Upgrades & version skew](/deploy/upgrades) — keep the kernel the bootstrap embeds and the module pins together.
