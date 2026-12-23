# App

Run another Telo application as a resource of this one. `App.Instance` starts the application at `source`, supplies its declared inputs by name, reports its ports and exit code as observed state, and shuts it down when the scope that declared it ends.

## Why use this

- **Applications cannot be imported** — an application is a root, run directly. Running one is how a manifest reaches another manifest, and it is the only way to test the file a user actually copies.
- **Supervise several as one** — three copies of the same application, each with its own identity and port, declared in one file and started together.
- **Test a server without restructuring it** — declare the child in a `Telo.Sequence`'s `with:` block; it is listening before the first step and gone after the last one, so the port is free again and the run exits on its own.
- **Inputs by name, checked before anything runs** — you supply `variables` / `secrets` / `ports` / `needs` under the names the child declares, never the environment variables it binds them to. `telo check` follows `source` to the child's manifest and refuses a name it does not declare, a value its declaration refuses and a source that is not an application.
- **Any free port, read back typed** — `ports: { http: 0 }` has the child take a free port, and `status.ports.http` reads the number it got. `telo check` types `status.ports` from the child's own `ports:`, so a misspelled port name is caught before the test runs.
- **Storage of its own** — a child's durable directory and other needs are supplied under `needs:`, as a `!ref` handed over whole or as the need type's fields, ahead of its environment and host values; a test gives each child it starts its own directory. Under a parent with `TELO_HOST_STATE_DIR`, a child's directories are answered beneath `<state dir>/apps/<path>` (`apps/web`, `apps/Admin.web`).
- **In this process, or a process of its own** — a child runs as a kernel of its own in this application's process by default; `isolation: process` gives it an operating-system process of its own, so a child that hangs, runs out of memory or crashes ends alone.
- **Edited while it runs** — under `telo run --watch` an edit to a child's files replaces what changed inside the child, which keeps its connections and state; one mistake anywhere leaves every application serving what it served.
- **A child never asks** — only the root asks for a missing input; a child's is refused when it starts, naming the instance and whether to supply it under the instance or declare it on the root.

## Kinds

| Kind | Purpose |
| --- | --- |
| `App.Instance` | Another application, started when this resource runs and stopped when its scope ends. |
| `App.SendLine`, `App.ReadUntil`, `App.End` | Talk to the child through its channel (re-exported from `channel`, so no second import). |

## Example

```yaml
kind: Telo.Sequence
metadata: { name: test }
with:
  - kind: App.Instance
    metadata: { name: api }
    source: ../telo.yaml
    ports: { http: 0 }
targets:
  - !ref api
steps:
  - name: call
    invoke: { kind: HttpClient.Request, method: GET }
    inputs:
      url: !interpolate "http://127.0.0.1:${{ resources.api.status.ports.http }}/v1/echo?say=hello"
```

## Reference

- [`App.Instance`](docs/instance.md)
