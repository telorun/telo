# telo-sessions

The Rust session model: the directory's pure rules (`directory`, linked by the control plane — what a session's requests may say, its app set, where it is placed, its hosts, and what its front's events and open requests become on the runner protocol's stream), and the `supervisor` executable and the library behind it. The supervisor has two roles, each driven over a protocol of its own ([`specs/supervisor-protocol.md`](specs/supervisor-protocol.md)):

- **The front** (`supervisor front`, Part B) — one per session, inside its workload. It serves the session origin's routes itself (the workspace over the session directory, `io-tickets` and the byte channel, each app's debug stream) under access tokens it verifies against the control plane's keys, owns the session's processes through one app slot per app — in its own process, or an app container's supervisor it drives over the slot protocol — and runs the session agent through a slot of its own, restarting it, projects runs from the kernel debug stream, and passes its agent only projected events and raw open-URL requests.
- **The app slot** (`supervisor`, Part A) — runs one app process at a time on a fresh pty or on pipes and reports how it ended. An app container's main process serves it over a WebSocket, with a loopback port forward beside it, to a front's remote slot; a front drives its local slots in process with the same messages.

## Rules

- **No Node twin.** The supervisor runs inside workloads with no runtime in them, so it is one statically linked executable, and every file in `src/` says so in its header.
- **Links no telo runtime.** The front knows `telo run`'s arguments and the kernel's lifecycle events by name, nothing more.
- **One crypto library: aws-lc.** It verifies ES256 and does every SHA-256; its C is the only C in the tree, built by the target's C compiler as the agent's image does, and no pure-Rust signature or cipher crate may join it. `pnpm run check:native-dependencies` holds both.
- **One platform seam** (`src/platform/`): process control and terminals (`process_unix.rs` openpty and process groups, `process_windows.rs` ConPTY), no-follow file access with atomic replace (`fs_unix.rs`, `fs_windows.rs`) and randomness. Nothing above it names an OS. Each run is contained by `telo-process-containment` (`packages/process-containment`): a Job Object per run on Windows, and on Linux and macOS a keeper — the supervisor's own executable re-run as `supervisor keep-children` — that ends every run's group once the supervisor is gone, however it ended.
- **Unversioned.** `publish = false`, version `0.0.0`, under the repository's root licence. It ships inside the build that carries it; what two halves agree on is a protocol generation.

## Building

```sh
cargo build --locked -p telo-sessions
```

The release build delivered into Linux workloads is static, for `x86_64` or `aarch64`:

```sh
cargo build --release --locked -p telo-sessions --target <x86_64|aarch64>-unknown-linux-musl
```

The executable is `target/<triple>/release/supervisor`.

- **Natively in `rust:alpine`** the musl target is the host and links statically as it is: `docker run --rm -v "$PWD":/src -w /src rust:alpine cargo build --release --locked -p telo-sessions --target x86_64-unknown-linux-musl`.
- **Cross-linking from a glibc host:** `rustup target add <triple>`, then set `CARGO_TARGET_<TRIPLE>_LINKER=rust-lld` (the triple upper-cased, `-` as `_`).

The front builds for macOS and Windows as well (`cargo check -p telo-sessions --target aarch64-apple-darwin`, `--target x86_64-pc-windows-msvc`; aws-lc needs a C toolchain for the target, and NASM on Windows); the slot role serves its protocol on Linux only.

## Tests

`cargo test -p telo-sessions` runs:

- unit tests (`src/`): the directory's rules (request shapes refused by pointer, the app-set refusals, placement's choice and `session_target_missing`'s message, a port read back from its origin, the open-URL classification, the front's events and the `agent` event read closed), nonces, `htu` normalization, tickets, the SSE reader's bound, the output ring, bearer tokens, a slot's reattachment asking again what it missed, the session agent's bounded log lines, its restart pause and port-probe cadence on a clock the test moves, Windows command-line quoting;
- `tests/workspace_vectors.rs` — the runner protocol's `vectors/workspace.json` against the front's workspace, and a symlink out of the workspace, and a write finding no room as `507 storage_full`;
- `tests/front_routes.rs` — origin admission, the byte channel's ticket, access tokens, proofs and nonces, against an in-process front driven by `FakeAgent`;
- `tests/front_refusals.rs` — a refusal as an `application/problem+json` naming members by pointer, and a body past 64 MiB as `413`;
- `tests/front_debug.rs` — a run's debug stream relayed from a fake inspect endpoint, projected into run events and replayed from a cursor;
- `tests/local_slot.rs` — a `tty` run on a real pty (`isatty`, resize) and `streams` keeping stdout and stderr apart;
- `tests/front_runs.rs` — a run sent in the burst of the desired state that adds its app is reported running and ended;
- `tests/remote_slot.rs` — the slot role of the built executable on loopback as an app container: a `tty` run on its pty with resize and stdin, `streams`, and through a front a run in the desired state's burst, its debug stream through the port forward projected into runs, ports and open requests, a reload, a stop, and a slot replaced under a live run;
- `tests/session_agent.rs` — the session agent available once its port answers, with no restart; restarted after a doubling pause when killed, an app's run going on; at once on a changed member without touching an app's run; stopped by `null`; and nothing it printed in any event;
- `tests/front_vectors.rs` — this front generation's vectors, the codec and the exchanges against the built executable (the generation before is checked to be kept);
- `tests/front_lifetime.rs` — the 6 h lifetime, at start and while running;
- `tests/slot_vectors.rs` — the slot protocol's vectors against the built executable.

Unix-only tests (those that run `/bin/sh`) are `#[cfg(unix)]`. The `test-support` feature exports `front::test_support`: `FakeAgent` (the agent's side of a control connection), `TestIssuer` (a control plane's signing key), `TestHolder` (a DPoP key holder) and `start_front` (a front in this process).

## Vectors

`vectors/slot/` pins the slot protocol, generation 2; `vectors/front/<generation>/` pins each front protocol generation an agent may speak (the spec's § 18): `2`, the front's, and `1`, kept for an agent that still speaks it. A change to a vector is a change to the protocol, so the spec changes with it.

**`slot/messages.json`** — `{ generation, runner, supervisor, portForward }`, each side `{ valid, invalid }` for the messages that side SENDS:

- a `valid` entry is `{ name, message }`: the sender encodes it as written, and the receiver accepts it. Runner messages are encoded by the runner's codec and accepted by the supervisor's; supervisor messages are encoded by the supervisor's and decoded to the same object by the runner's.
- an `invalid` entry is `{ name, text, close }`: the raw text frame, and the close code the receiver answers it with (`4426` for a `hello` of another generation, `4400` for anything else).

`portForward` is the query of a port forward: a `valid` entry `{ name, port, query }` is what the runner asks for `port` with and the supervisor reads back as it; an `invalid` entry `{ name, query, close }` (`query` `null` for none) is refused with `close`.

**`slot/output-frames.json`** — `{ valid, invalid }`. A `valid` entry is `{ name, seq, stream, payloadHex, frameHex }` (`stream` is `tty`, `stdout` or `stderr`): encoding `seq`, `stream` and the payload gives `frameHex`, and decoding `frameHex` gives them back. An `invalid` entry is `{ name, frameHex }`, a frame the reader refuses.

**`slot/exchanges.json`** — `{ workspace, exchanges }`. `workspace` maps relative paths to file contents, written into a fresh `--workspace` directory per exchange. Each exchange is `{ name, steps }`, run against a freshly started supervisor whose token is the runner's to present. A step acts on the connection its `on` names (`main` when absent):

| Step | Does |
|---|---|
| `{ connect: <name>, token: "valid" \| "wrong" \| "none", forward?: <query> }` | Opens a connection under that name, with the supervisor's token, another one, or none. With `forward` it is a port forward with that query (`"port=$<label>"` takes the port recorded under the label), whose binary frames are raw bytes. |
| `{ listen: <label>, serve: "echo" \| { flood: <n> } }` | Listens on a free `127.0.0.1` port, recorded under the label: `echo` writes back what each connection sends; `flood` writes `n` bytes of the flood pattern (byte `i` is `i % 251`) to each, then ends it. |
| `{ freePort: <label> }` | Records a `127.0.0.1` port nothing listens on. |
| `{ expectListenerClosed: <label> }` | Every connection that listener accepted has ended. |
| `{ sendBytes: <text> }` | Sends the text's UTF-8 bytes as a binary frame on a port forward. |
| `{ expectBytes: { text } \| { flood: <n> } }` | The forward's next bytes are the text, or `n` bytes of the flood pattern. |
| `{ pauseReading: <ms>, expectUnfinished?: <label> }` | Reads nothing from the connection for that long; `expectUnfinished` names a flood listener that must not have written every byte by then. |
| `{ send: <message> }` | Sends the message as a text frame. A string value `"$<label>"` anywhere in it is replaced by the seq recorded under that label. |
| `{ sendText: <text> }` | Sends the text as it is. |
| `{ sendStdin: <text> }` | Sends the text's UTF-8 bytes as a binary frame. |
| `{ expect: <message>, ignore?: [<field>…] }` | The next text frame equals the message, once each `ignore` field — which must be present — is removed. Output frames arriving first are kept for `expectOutput`. |
| `{ expectOutput: { stream, text \| contains, firstSeq? }, record?: <label> }` | The output kept for that stream, joined, equals `text` or contains `contains`. `firstSeq` is the seq its first frame must carry, a number or `"$<label>+1"`; `record` keeps the last frame's seq under the label. The kept output is then cleared. |
| `{ expectClose: <code> }` | The connection closes with that code; anything before it is skipped. |
| `{ expectSilence: <ms> }` | Nothing arrives for that long. |
| `{ close: <name> }` | Closes that connection normally. |
| `{ wait: <ms> }` | Waits. |
| `{ signalSupervisor: "SIGTERM" \| "SIGINT" }` | Signals the supervisor process. |
| `{ expectSupervisorExit: <status> }` | The supervisor exits with that status. |

A step's `withinMs` bounds how long it waits (5000 by default). Across a connection, every output frame's seq must be one more than the one before.
