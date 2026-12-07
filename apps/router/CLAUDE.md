# telo-router — guide

`README.md` is the spec: flags, routing, the control protocol, the handover, the build. Sustainable Use.

- **It knows hosts and upstreams, nothing else.** Its one in-repo dependency is `telorun-http-transport`; nothing from the agent, the sessions crate or the control plane, and nothing that changes per release. HTTP is the transport's: a gap there (as `Upgrade` was) is filled in the transport, never with a server of the router's own.
- **Its bytes are a function of its sources.** Version fixed at `0.0.0`, never written by a release; no embedded version or timestamp; `scripts/build.sh` is the build the agent embeds. It is released as part of `apps/agent`'s payload (`telo-workspace.yaml`), so a change here ships a fragment on `apps/agent`.
- **No C, no `unsafe`.** Fd passing is rustix's; `pnpm run check:native-dependencies` lists it with nothing allowed.
- **Unix behind `cfg(unix)`**: Unix sockets, the handover and `Faults`. Windows has loopback listening and stdio control only; check with `cargo check -p telo-router --all-targets --target x86_64-pc-windows-msvc` and `--target aarch64-apple-darwin`.
- **The protocol changes with its vectors** (`vectors/control.json`), which the agent's encoder runs too. A new message or code is a new `generation`. The token line of TCP control is a transport preamble before the protocol, not a message: it changes no generation.
- **TCP control is only ever served behind its token**: constant-time compare, a bad or missing token closes the connection unread, and only an authenticated connection replaces the one before. A router without `--take-over` binds `--listen` only once it holds its first table, on every driver.
- Tests: `tests/control.rs` (vectors), `tests/proxy.rs` (the handler on loopback), `tests/router.rs` (Unix: a whole router, control replacement, handovers), `tests/tcp.rs` (TCP control and its token, listening after the first table). A test client that loops must yield and record failures in bounded form: a refused connect returns at once.
