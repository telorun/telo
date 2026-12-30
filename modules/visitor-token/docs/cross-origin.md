# Calling from another origin

A widget served from another origin sends `Authorization`, so the server's `cors` must allow it:

```yaml
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
cors:
  origin: !cel "variables.widgetOrigins"
  methods: [GET, POST]
  allowedHeaders: [authorization, content-type]
  exposedHeaders: [retry-after]
mounts:
  - path: /issue
    mount: !ref visitorApi
    authentication: { anonymous: allow }
  - path: /support
    mount: !ref supportApi
    authentication:
      verifiers:
        - { verifier: !ref visitorVerifier, from: { kind: Http.FromAuthorization, schemes: [Visitor] } }
```

- `origin` lists the widget's origins.
- `allowedHeaders` includes `authorization`, or the browser's preflight refuses the request.
- `exposedHeaders` includes `retry-after`, so the widget can read it and back off after a 429 or a 503.

## Where the widget keeps its token

The widget keeps the token in its own storage, which a browser partitions per embedding site. A visitor on two host sites is therefore two visitors, each with its own subject and data.
