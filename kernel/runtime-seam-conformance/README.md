# Runtime link vectors

The runtime link between a kernel and a child process it started, frozen as data: every kernel that serves `ctx.runtime` through a child process reads `vectors.json` and carries or refuses each row identically. The rule is `kernel/specs/runtime-seam.md`; each payload's shape is its message's schema in `sdk/controller-protocol/messages/`.

## Format

`vectors.json` is `{ "valid": [ … ], "refused": [ … ], "transport": { … } }`.

- A `valid` row is `{ name, frames, settled? }`: one link's whole exchange in order, each frame `{ from, meta, data?, frame }` — the end that sends it (`parent` or `child`), its envelope, a `Channel.Data` chunk's bytes in hex, and the frame's bytes in hex. `settled` is how the parent settles the run once the child's process has ended: `exit` (`{ code, signal }`, how the process ended), `cut` (the output streams still held open once the drain bound passed, which the parent closed), with the row's `Runtime.Exited` and any error answer it gives a `Session.Hello` or a `Runtime.Run`, and what the run then answers — `exitCode`, `failure` (absent when none) and `stderr`, the text the parent appends after the child's own.
- A `refused` row is `{ name, receiver, frames, settled? }`: frames reaching `receiver` in order, the last of which it refuses, ending the link. A frame whose `from` is the receiver is one it sends itself, on which the refusal depends; a `Clock.Schedule` reaching a parent arms a timer on its clock. `settled` is how the parent settles the run whose frame it refused: the refusal is the run's failure unless the row's `Runtime.Exited` arrived first, whose report the run keeps, the refusal's rendering appended to `stderr`.

- `transport` pins how the link is opened: `addresses`, each `TELO_CHILD_LINK_ADDRESS` spelling with the path a child connects to (`\u0000` leading an abstract socket's name), or `refused`; `tokens`, each `TELO_CHILD_LINK_TOKEN` with the bytes, in hex, a child presents first, or `refused`; `prefaces`, connections opened in order to a parent's listener, each writing `sends` (hex, `{token}` standing for the listener's token) and ending its side when `ends`, each seeing its `outcome` — `verified` with the bytes the parent then reads (`received`), `closed` having been written nothing, or `unreachable` once the listener has closed — and `windows`, the outcome on Windows where it differs: a pipe name lives while any instance of it does, so there the listener refuses every later connection until the verified one closes. A connection that sends nothing stays open while the next one opens.

## Runners

- `kernel/nodejs/tests/runtime-seam-conformance.test.ts` — the Node kernel's link ends.
