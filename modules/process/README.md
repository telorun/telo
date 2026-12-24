# @telorun/process

`process` — run a program beside the application and keep it running: a database server, a
queue or any other daemon that ships as a binary.

## Kinds

- **`Process.Instance`** — one local program, supervised. It starts where the application
  starts it (`targets:`), counts as started once its ports accept connections, is started
  again after every exit, and leaves none of its child processes behind.

A program meant to finish — a setup command, a one-off script — is a `Shell.Command` of the
`shell` module instead.

## Example

```yaml
kind: Telo.Application
metadata: { name: Cache, version: 1.0.0 }
imports:
  Process: oci://ghcr.io/telorun/process@0.1.0
ports:
  redis: { env: REDIS_PORT, protocol: redis, transport: tcp, default: 6379 }
targets:
  - !ref redis
---
kind: Process.Instance
metadata: { name: redis }
program: /usr/local/bin/redis-server
args: [--port, !cel "string(ports.redis)"]
ports: { redis: !cel "ports.redis" }
```

A target listed after `redis` can connect to it with no retry.

## Fields

| Field | What it is | Omitted |
|---|---|---|
| `program` | The file to run, an absolute path: `!native-path` for one the module ships per platform, `!module-path` for a file of the module, or a path of the machine | required |
| `args` | Arguments, each passed as it is; no shell reads them | none |
| `env` | Variables laid over the application's environment; `null` removes an inherited one | none |
| `cwd` | The directory it starts in, an absolute path | the application's own |
| `ports` | The TCP ports it serves, by a name of your choice | ready as soon as it runs |
| `restart` | `initialDelay` and `maxDelay` between an exit and the next start | `1s` and `30s` |
| `stop` | `signal` (`TERM`, `INT`, `QUIT`, `KILL`) and the `grace` it has to exit | `TERM` and `10s` |

## Observed state

`resources.<name>.status` holds `pid` (null between an exit and the next start), `state`
(`starting`, `ready` or `exited`) and `restarts`, how many times the program was started again.

## Failure

`ERR_PROCESS_START_FAILED` fails the start when the program is missing or may not be
executed, when it exits before it was ready, and when something already serves one of its
ports. The message and `data` name the program and the port, or the exit code or signal and the
last line of standard error:

```text
bin/postgres exited with status 1 before it was ready: FATAL:  database files are incompatible with server
```

See [Supervising programs](docs/supervising-programs.md) for readiness, restarts, output,
the environment a program gets and how its processes are contained.
