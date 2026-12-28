---
slug: /build/http-apis
description: "Serve validated requests and typed responses, with documentation generated from the same declarations."
---

# HTTP APIs

An HTTP API in Telo is a server that mounts routers. A route declares what a
request must look like, which handler runs, and how the handler's result becomes
a response. Nothing is wired in code, so `telo check` types the whole path from
query string to response body before the server starts.

This one greets whoever asks:

```yaml
kind: Telo.Application
metadata: { name: GreetingApi, version: 1.0.0 }
imports: { Http: oci://ghcr.io/telorun/http-server@<version> }
targets: [!ref server]
ports:
  http: { env: PORT, protocol: http, default: 8080 }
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
  - request:
      path: /greet
      method: GET
      schema:
        query: { type: object, properties: { name: { type: string } }, required: [name] }
    handler:
      kind: Telo.Value
      inputType:
        kind: Telo.JsonSchema
        schema: { type: object, properties: { name: { type: string } }, required: [name] }
      outputType:
        kind: Telo.JsonSchema
        schema: { type: object, properties: { message: { type: string } }, required: [message] }
      value: { message: !cel "'Hello, ' + inputs.name + '!'" }
    inputs: { name: !cel "request.query.name" }
    returns:
      - status: 200
        content:
          application/json:
            body: { message: !cel "result.message" }
```

```bash
curl 'http://localhost:8080/v1/greet?name=World'
```

```json
{"message":"Hello, World!"}
```

```bash
curl 'http://localhost:8080/v1/greet?name=Telo'
```

```json
{"message":"Hello, Telo!"}
```

[Your first HTTP API](./first-http-api.md) builds it step by step.

## How it fits together

- **`Http.Server`** listens and mounts. It holds no routes. Each entry of
  `mounts:` puts something that can be mounted under a `path` prefix.
- **`Http.Api`** is a router: a list of `routes:`. A router stays a named document
  so that it can be mounted, tested on its own and mounted again elsewhere.
- **A route** is a `request:` matcher (`path`, `method`, optional `schema`), a
  `handler:`, the `inputs:` passed to it, and the `returns:` and `catches:` that
  turn its outcome into a response. Paths use `{id}` for a parameter.
- **A handler** is any operation: a `Telo.Value` for a shaped value, a
  [`Telo.Sequence`](./composing-behaviour.md) for several steps, or a kind from a
  module. It is written inline when one route uses it, and named when several do.

## Validate the request

`request.schema` takes a JSON Schema for each of `params`, `query`, `body`,
`headers` and `cookies`. A request that does not match is answered with a 400
before the handler runs, and the response names the field that was refused. The
same schema types `request.query.name` in CEL, so a misspelled field fails
`telo check` with `CEL_UNKNOWN_FIELD`.

A handler declares its own contract with `inputType:` and `outputType:`.
`inputs:` maps the request onto it, so the handler knows nothing about HTTP.

## Type the response

`returns:` is a list of responses, each a `status`, an optional `when:` condition
and a `content:` map keyed by media type. `result` is what the handler produced,
typed from its `outputType`. The first entry whose `when:` holds wins, and the
entry without `when:` is the last resort. A `schema:` beside `body:` documents the
response. Several media types in one entry are chosen by the request's `Accept`
header.

`telo check` refuses a `body` expression that reads a member the handler does not
declare, and at run time a handler result that does not match its `outputType`
fails with `ERR_OUTPUT_INVALID`.

## Turn failures into responses

A handler fails with a code: a `throw:` step, or a kind that declares the errors it
raises. `catches:` maps codes to responses, in the same shape as `returns:`, with
`error` and `problem` in scope. An entry with no `body:` under
`application/problem+json` sends the standard problem document, carrying the code,
the data and the display message.

`catches:` can be written on a route, on a router and on the server. A route's
entries are tried first, then the router's, then the server's, and a failure none
of them claims is a 500. `telo check` reports a code the handler can throw that no
list covers (`UNCOVERED_THROW_CODE`) and a code named that nothing can throw
(`UNDECLARED_THROW_CODE`).

A bookshop with a path parameter, a request body, a typed error and generated
documentation:

```yaml
kind: Telo.Application
metadata: { name: BookApi, version: 1.0.0 }
imports: { Http: oci://ghcr.io/telorun/http-server@<version> }
targets: [!ref server]
ports:
  http: { env: PORT, protocol: http, default: 8080 }
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
openapi:
  info: { title: Book API, version: 1.0.0 }
mounts:
  - { path: /v1, mount: !ref books }
  - { path: /docs, mount: { kind: Http.Reference } }
---
kind: Http.Api
metadata: { name: books }
catches:
  - when: !cel "error.code == 'BOOK_NOT_FOUND'"
    status: 404
    content: { application/problem+json: {} }
routes:
  - request:
      path: "/books/{id}"
      method: GET
      schema:
        params: { type: object, properties: { id: { type: string } }, required: [id] }
    handler:
      kind: Telo.Sequence
      inputType:
        kind: Telo.JsonSchema
        schema: { type: object, properties: { id: { type: string } }, required: [id] }
      outputType:
        kind: Telo.JsonSchema
        schema: { type: object, properties: { title: { type: string } }, required: [title] }
      steps:
        - name: reject
          if: !cel "inputs.id != 'dune'"
          then:
            - name: missing
              throw:
                code: BOOK_NOT_FOUND
                message: !interpolate "no book ${{ inputs.id }}"
                displayMessage: That book is not in the catalogue.
      outputs: { title: Dune }
    inputs: { id: !cel "request.params.id" }
    returns:
      - status: 200
        content:
          application/json:
            schema: { type: object, properties: { title: { type: string } }, required: [title] }
            body: { title: !cel "result.title" }
  - request:
      path: /books
      method: POST
      schema:
        body: { type: object, properties: { title: { type: string, minLength: 1 } }, required: [title] }
    handler:
      kind: Telo.Value
      inputType:
        kind: Telo.JsonSchema
        schema: { type: object, properties: { title: { type: string } }, required: [title] }
      outputType:
        kind: Telo.JsonSchema
        schema: { type: object, properties: { title: { type: string } }, required: [title] }
      value: { title: !cel "inputs.title" }
    inputs: { title: !cel "request.body.title" }
    returns:
      - status: 201
        content:
          application/json:
            body: { title: !cel "result.title" }
```

```bash
curl http://localhost:8080/v1/books/dune
```

```json
{"title":"Dune"}
```

```bash
curl http://localhost:8080/v1/books/emma
```

```json
{"type":"about:blank","title":"Not Found","status":404,"detail":"That book is not in the catalogue.","code":"BOOK_NOT_FOUND"}
```

```bash
curl -X POST http://localhost:8080/v1/books -H 'content-type: application/json' -d '{"title":"Emma"}'
```

```json
{"title":"Emma"}
```

## Mount several things

A server takes any number of mounts: more than one router under different
prefixes, an MCP endpoint, static files. A mount entry takes `when:`, evaluated
once at startup, so a mount left out answers 404 as if it were never declared:

```yaml
mounts:
  - { path: /v1, mount: !ref books }
  - path: /docs
    mount: { kind: Http.Reference }
    when: !cel "variables.env != 'production'"
```

Here `env` is a variable of the application.

## Publish API documentation

`openapi:` on the server collects an OpenAPI document from every route, matcher
and response schema, and `Http.Reference` serves it: browse
`http://localhost:8080/docs/`, or fetch `/docs/openapi.json`
(`/docs/openapi.yaml` for YAML). A route's `operationId`, `summary`,
`description` and `tags` appear in it. Without the mount the document is collected
and nothing serves it, and a `Http.Reference` on a server without `openapi:` is a
`telo check` error.

## Ports and configuration

A server's port is declared once, under `ports:`, bound to an environment variable
and read as `ports.http`, so a host knows the exposed port without starting the
application. Anything else that differs between environments is a
[variable or secret](./configuration.md).

## Where next

- [Test it](../build/testing.md): a test is a manifest that runs the router.
- [Composing behaviour](./composing-behaviour.md): steps, branching and error
  handling inside a handler.
- [Databases](./talking-to-a-database.md): connections, statements and
  transactions.
- [The HTTP server module](https://hub.telo.run/module/oci/ghcr.io/telorun/http-server/):
  authentication and authorization, streaming responses, host routing, TLS,
  cookies and every field.
