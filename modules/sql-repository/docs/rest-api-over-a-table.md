---
description: "Build a REST API over one table with no hand-written SQL: repository kinds as route handlers, request validation that keeps bad values out, and CEL mapping the request in and the rows out."
sidebar_label: A REST API over a table
---

# A REST API over one table

This is a feedback API whose routes are yours to design but whose queries are plain table access. `SqlRepository.Create` and `SqlRepository.Read` are the route handlers: CEL maps `request.*` into their inputs and `result.rows` back out, and there is no SQL anywhere past the table declaration.

> Examples assume the modules are imported under the aliases shown. Kind references follow your own aliases.

```yaml
kind: Telo.Application
metadata: { name: FeedbackApi, version: 1.0.0 }
imports:
  Http: oci://ghcr.io/telorun/http-server@<version>
  SQLite: oci://ghcr.io/telorun/sqlite@<version>
  SqlRepository: oci://ghcr.io/telorun/sql-repository@<version>
ports: { http: { env: PORT, protocol: http, default: 8844 } }
variables:
  dbFile:
    env: DB_FILE
    type: string
    x-telo-type: { name: Telo.HostPath, entry: file }
    default: feedback.db
targets:
  - !ref migrate
  - !ref server
---
kind: SQLite.Connection
metadata: { name: db }
file: !cel "variables.dbFile"
---
kind: SQLite.Table
metadata: { name: feedback }
table: feedback
columns:
  id: { type: integer, primaryKey: true, identity: always }
  text: { type: text, nullable: false }
  source: { type: text }
  rating: { type: integer, nullable: false }
  created_at: { type: text, defaultExpression: "datetime('now')" }
---
kind: SQLite.Schema
metadata: { name: migrate }
connection: !ref db
tables:
  - !ref feedback
---
# One repository resource per operation, not per route.
kind: SqlRepository.Read
metadata: { name: readFeedback }
connection: !ref db
table: !ref feedback
---
kind: Http.Server
metadata: { name: server }
listen:
  port: !cel "ports.http"
openapi: { info: { title: Feedback API, version: 1.0.0 } }
mounts:
  - path: /v1
    mount: !ref feedbackRoutes
  - { path: /docs, mount: { kind: Http.Reference } }
---
kind: Http.Api
metadata: { name: feedbackRoutes }
routes:
  - request:
      path: /feedback
      method: POST
      schema:
        body:
          type: object
          additionalProperties: false
          required: [text, rating]
          properties:
            text: { type: string, minLength: 1 }
            source: { type: string }
            rating: { type: integer, minimum: 1, maximum: 5 }
    handler:
      kind: SqlRepository.Create
      connection: !ref db
      table: !ref feedback
    inputs:
      data:
        text: !cel "request.body.text"
        source: !cel "has(request.body.source) ? request.body.source : 'unknown'"
        rating: !cel "request.body.rating"
    returns:
      - status: 201
        content: { application/json: { body: { ok: true, message: Feedback received } } }

  - request: { path: /feedback, method: GET }
    handler: !ref readFeedback
    inputs: { filters: {} }
    returns:
      - status: 200
        content:
          application/json:
            body: !cel "result.rows"

  - request:
      path: /feedback/{id}
      method: GET
      schema:
        params: { type: object, properties: { id: { type: integer } }, required: [id] }
    handler: !ref readFeedback
    inputs:
      filters:
        id: !cel "request.params.id"
    returns:
      - status: 200
        when: !cel "size(result.rows) > 0"
        content:
          application/json:
            body: !cel "result.rows[0]"
      - status: 404
        content: { application/json: { body: { ok: false, message: Not found } } }
```

```bash
telo run ./telo.yaml
curl -X POST localhost:8844/v1/feedback \
  -H 'content-type: application/json' \
  -d '{"text":"the docs are great","source":"web","rating":5}'
curl localhost:8844/v1/feedback
curl localhost:8844/v1/feedback/1
```

## How it works

- **The table is declared, not scripted.** `SQLite.Table` states the columns and `SQLite.Schema` creates them when the application starts (it is the first boot target), so a fresh database file is ready for the first request. The repository kinds take the table by `!ref`, so a misspelled table is a `telo check` error.
- **One repository resource per operation, not per route.** `readFeedback` serves both the list and the by-id route: the `filters:` differ at the call site. `SqlRepository.Create` is used by one route, so it is written inline there.
- **The request schema is the validation.** A rating outside 1 to 5 is refused with a 400 before the handler runs, so it never reaches the database.
- **CEL does the mapping.** `data` is built from `request.body`, a missing `source` defaults to `unknown`, and a `GET` returns `result.rows` (the list) or `result.rows[0]` (one record, with a 404 rung when no row matched). The path parameter is typed `integer` in the route's `schema`, so `filters.id` is an integer.
- **`/docs` shows the API.** The server declares `openapi:` and mounts `Http.Reference`, so the routes are browsable without writing a document.

## When to reach for something else

This shape fits routes you design over plain table access. For the whole REST surface generated from a declared collection, use `Crud.Api`; for joins, aggregates or anything beyond equality filters, use `Sql.Query` or `Sql.Selection`, as described in the [README](../README.md#when-to-use-it).
