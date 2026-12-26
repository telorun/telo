# API reference docs

`Http.Server` describes itself: declaring `openapi:` collects an OpenAPI document
from every mounted route's request and response schemas. `Http.Reference` is what
serves that document — a `Telo.Mount` like any other, attached under the prefix
you give it.

```yaml
kind: Http.Server
metadata: { name: server }
listen:
  port: !cel "ports.http"
openapi:
  info:
    title: Todo API
    version: 1.0.0
mounts:
  - path: /v1
    mount: !ref api
  - path: /docs
    mount: { kind: Http.Reference }
```

Four routes appear under the mount's prefix:

| Path | Serves |
| --- | --- |
| `/docs/` | the browsable reference page |
| `/docs/js/scalar.js` | the page's script — Scalar's browser bundle |
| `/docs/openapi.json` | the OpenAPI document, JSON |
| `/docs/openapi.yaml` | the OpenAPI document, YAML |

## The document's version

The document is OpenAPI 3.2.0 for every server declaring `openapi:`, whatever
routes it holds, because a `QUERY` route is listed under its path item's `query`
key and that operation exists only from 3.2. A reader limited to 3.1 or earlier
cannot read it. A server restricting mounts by host lists, for each host, only
the operations that host reaches, `query` included. The page renders a `QUERY`
operation like any other, listed as `QUERY /path` with its method badge.

## What a response documents

Each status lists exactly the media types the route's `returns:` declares under
`content:`, each with the `schema` written beside it: a `text/plain` response is
documented as `text/plain`, and a status offering both `application/json` and
`text/html` lists both. A media type with no `schema` is listed without one, and
entries answering the same status are merged, the first schema of a media type
kept.

## Where the page's script comes from

The page is rendered by [Scalar](https://github.com/scalar/scalar), and its
browser bundle ships inside this module rather than being fetched from a CDN, so
the page works offline. It is a 5 MB file in the module's `assets` layer, which
an application that declares no `Http.Reference` never downloads. Each declared
reference checks at startup, whether or not its mount is gated in, that the file is
there — a missing one fails the start — and streams it from disk with its
`Content-Length` on each request, holding none of it in memory.

In a source checkout the bundle is not committed: the first reference to start
fetches it from the npm release of `@scalar/api-reference`, verified
against the `sha256` pinned in the module's `sources:` block, and later runs read
the staged copy. When it cannot be fetched or does not match its pin, the
reference fails at startup with `ERR_MODULE_FILES_UNAVAILABLE` naming the URL.

## Why the document and the page are separate

The document is collected server-wide — a route's schema is read as it registers,
so collection has to be in place before any mount attaches. The page is just a
reader of that document, and where it lives is an application decision. Keeping
them apart is what makes the prefix yours, and what makes leaving the docs out of
a deployment a one-line change rather than a fork of the server.

A reference mounted on a server that declares no `openapi:` block is a
`telo check` error — reported on the *server*, at the mount slot that reaches the
reference, because that is the resource whose author can fix it:

```
app.yaml:35:5  error  Http.Server/server at 'mounts[1].mount': required by
Http.Reference — mounts an Http.Reference, but declares no `openapi:` block, …
REFERRER_RULE_VIOLATED
```

`Http.Reference` declares that as a [referrer
rule](https://telo.run/extend/referrer-rules): the requirement is the mount's, so
the server needs no knowledge of which mounts need what. The controller keeps its
own guard, so the same mistake reached through a path `telo check` never saw
still fails at startup, before the port is bound, rather than serving an empty
page.

## Leaving the docs out of production

A mount entry takes `when:`, evaluated once at startup with the rest of the
server's configuration. A mount left out registers nothing at all, so its prefix
answers 404 exactly as if it had never been declared:

```yaml
variables:
  env:
    env: APP_ENV
    type: string
    default: development
---
kind: Http.Server
# …
mounts:
  - path: /v1
    mount: !ref api
  - path: /docs
    mount: { kind: Http.Reference }
    when: !cel "variables.env != 'production'"
```

`when:` is general — it belongs to the mount entry, not to this kind, so an admin
router or a debug endpoint is gated the same way.

The gate is about reachability, not about what ships: the resource is still
created and initialized — reading the page's script — and the module's code is
still in the artifact. What changes is that nothing is routed to it.

## Options

| Field | Purpose |
| --- | --- |
| `title` | Browser page title. Defaults to the API title from the server's `openapi.info`. |
| `theme` | Colour preset for the reference page. |

## Behind a proxy

The document's `servers[]` entry follows the server's own configuration — the
per-request forwarded origin behind a trusted proxy (`trustProxy`, or
`trustForwardedHeaders: true`), else the relative `/`. See §5 of the module README
for the full table. The per-request rewrite is applied by whichever reference
mount serves the document, since that is the side that knows its path.

## On a server answering several hosts

The document lists exactly the routes the requesting host reaches: the routes of
the mounts whose `hostnames` name it, and of the mounts naming no `hostnames`. A
reference mounted for the site and the admin address hands each the operations
that host can call, and neither sees the other's. See
[Routing by host](host-routing.md).
