# Supervising programs

## Ready

A `Process.Instance` is started by the application's `targets:` (or a sequence's), never by
loading the application. The start returns once **every** port under `ports` accepts a TCP
connection on the loopback interface, over IPv4 or IPv6, while the program still runs. With no
`ports` it returns as soon as the program runs.

Each port must be free beforehand: one that already accepts a connection is another program's,
and would make this one look ready before it is. The start fails naming it.

There is no timeout of its own. A program that neither listens nor exits is bounded by whatever
starts the application, or by the `timeout:` of a boot target.

### Ports supplied `0`

A program binds its port itself, so an application port that only the program reads may be
supplied `0`: it is given a free number, and the program is told it.

```yaml
ports:
  queue: { env: QUEUE_PORT, protocol: amqp, transport: tcp, default: 0 }
---
kind: Process.Instance
metadata: { name: queue }
program: !native-path rabbitmq/sbin/rabbitmq-server
env: { RABBITMQ_NODE_PORT: !cel "string(ports.queue)" }
ports: { amqp: !cel "ports.queue" }
```

An application that runs this one as an `App.Instance` supplies the `0` to it
(`ports: { queue: 0 }`) and reads `status.ports.queue`. Forwarding its own `0` port is refused
with `ERR_PORT_LISTENER_UNDECLARED`, since that port is a socket it already holds.

## Restarts

Once the program was ready it is started again after **every** exit, status 0 included, for as
long as the instance runs. The first delay is `restart.initialDelay`; it doubles with each exit
in a row up to `restart.maxDelay`, and starts over once the program stayed ready for
`maxDelay`. An `initialDelay` longer than `maxDelay` is refused.

Each exit is logged as a warning with its code or signal. The application keeps running through
the delay, with `status.state` at `exited`. A start that fails during a restart — a port taken
in the meantime, an exit before it is ready — is one more exit, tried again after the next delay.

An exit before the program was **first** ready is a wrong setting, which a restart would only
hide: the start fails with `ERR_PROCESS_START_FAILED` and nothing is tried again.

## Set up before the first start

What a program needs once — a data directory, a configuration file — is a sequence listed before
it. Build under another name and rename, so a setup cut short is not taken for a finished one:

```yaml
targets:
  - !ref setup
  - !ref server
```

## Stopping

When the application stops, the program is sent `stop.signal` and has `stop.grace` to exit.
Only the program itself is sent it, so a server winds its own workers down. Whatever is left of
its tree once it exited, or once the grace is over, is killed. `signal: KILL` skips the request.

Windows has no signals. `TERM`, `INT` and `QUIT` each send a break (CTRL+BREAK) to the program's
console, which its child processes share; after `grace` the tree is terminated.

## No process left behind

Every process the program started ends with it, and all of them end with the application —
when it stops, when it fails, and when it is killed with no chance to clean up. A small script
in a process of its own waits for the application to stop, crash or be killed, and then ends the
tree. It runs before the program does.

| System | What the tree is | Needs |
|---|---|---|
| Linux, macOS | the program's session, every descendant, and every process that inherited the `TELO_PROCESS_TREE_…` variable the program is started with | `/bin/sh`, `grep` and `sleep`; `tr` and `xargs` on Linux; `ps` on macOS |
| Windows | every process of the job object the program is placed in | Windows PowerShell 5.1, allowed to compile a type |

On Linux and macOS a process escapes only when it does all of this: leaves the program's session,
outlives its parent and drops the inherited variable. macOS also hides the environment of the
programs that ship with it, so one of those escapes by the first two. A program run in the
foreground does neither.

A daemon that puts itself in the background looks like one that exited: its launcher ends, and
the rest of its tree is ended with it. Run it in the foreground (`--foreground`, `-D`,
`daemonize no`).

## Environment

The program inherits the application's environment, as a command of `Shell.LocalHost` does:
`PATH`, `HOME` and every other variable the application was started with, except the ones that
supply its needs. `env` is laid over it, and `null` removes an inherited variable:

```yaml
env:
  PGDATA: !cel "string(resources.data.path.joinPath('pgdata'))"
  PGPASSWORD: !cel "secrets.password"
  AWS_SECRET_ACCESS_KEY: null
```

## Output

Each line the program writes is one log record at `info`, its `stream` attribute `stdout` or
`stderr`. Lines are logged under the resource's name, so the application's `logging:` block
levels and routes them.

The application's secrets and the sensitive fields of its needs are replaced by `[redacted]` in
these lines, in the last line of standard error that a failed start reports, and in its `data`.
A secret under five characters is replaced only where it is the whole line, since it would occur
in unrelated text. A value the program derives from a secret — an encoding of it, a part of it —
is its own text and is not recognised.

`args` are visible to every user of the machine who lists its processes. Pass a secret through
`env`.
