# I want to serve a small HTTP API

## What you'll see

A greeting route, `GET /v1/hello?name=World`, answering `{"greeting":"Hello World!!","nice":"WOW"}`. Telo opens the generated API reference at `/docs/` in your browser, where you can try the route.

## Run it

```
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/hello-api/telo.yaml
```

The server listens on port 8845 (set `PORT` to change it).

## Try this

1. Call the route: `curl 'http://localhost:8845/v1/hello?name=World'` returns the greeting. [The test](tests/serves-a-greeting.yaml) starts the app and checks status and body.
2. Leave `name` out: the request is refused with 400 before the handler runs. [Same test](tests/serves-a-greeting.yaml).

## How it works

A request to `/v1/hello` reaches `Http.Server`, which mounts the `Http.Api` at `/v1`. The route's request schema requires `name` in the query string, so a request without it is rejected there. The route passes `request.query.name` to the `sayHello` handler as its `inputs`. The handler is a `Telo.Value`, which returns a CEL-shaped value built from those inputs. The route's `returns:` block turns that `result` into the JSON body. A second mount, `Http.Reference` at `/docs`, renders the API reference from the server's `openapi:` block. A `Telo.OpenUrl` boot target opens it once the server is up, using the optional `site` need when a public address is supplied.

## Change it

- Add a `language` query parameter and make the greeting change with it.
- Add a second route and see it appear in `/docs/`.
- Move the port with `PORT=9000`.
