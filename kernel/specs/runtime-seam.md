---
description: "Spec: how a kernel serves ctx.runtime — a child manifest and a static check in the caller's process (isolation: none, the default) or in processes of their own (isolation: process) — the child command, the runtime link and its messages, process lifetime, and the shared cache rule"
---

# The runtime seam

## 0. Status and scope

This specification says how a kernel serves `ctx.runtime` (the SDK's `RuntimeSeam`, controller protocol §9.2): `run` starts a child manifest, `check` runs the static-analysis pass over one. **Isolation is the caller's requirement**: each call states `isolation` — `none`, the default, or `process` — and the kernel serves it through one of two runtimes behind one interface. The key words MUST, MUST NOT, SHOULD and MAY are to be read as RFC 2119 describes.

What a child is and what its caller sees — `RuntimeRun`'s streams, `ports`, `started`, `exitCode`, `failure`, `cancel` — is the SDK contract and controller protocol §9.2, unchanged here and the same under both isolations. This document fixes how a kernel delivers it: in its own process (§1), or in a process of the child's own — the process, the link, the messages on it (§2–§8) — and the rules that keep many processes sharing one cache and one machine (§9).

## 1. Choosing isolation

`RuntimeRunOptions.isolation` and `RuntimeCheckOptions.isolation` (the `isolation` member of `Runtime.Run` and `Runtime.Check`) take:

- `none` — absent means `none` — the child is a kernel of its own in the asking kernel's process, sharing its thread; a check runs on that thread.
- `process` — the child runs in an operating-system process of its own (§2–§8), a check in a checker process (§5).

A child in the caller's process starts in a fraction of a second and shares the caller's thread, heap and process-global state: a child whose analysis holds the thread for 20 s stalls every sibling beside it, and a child that patches a global, leaks a handle, crashes or runs out of memory takes its parent and siblings along. A child in a process of its own is isolated from all of that, and costs a process start — measured at about 1–3 s more per child on a CI runner — and the link's traffic. A worker thread was not offered as a third isolation: a crash, an out-of-memory or a native addon still ends the process, a single-file executable has no file for a worker to load, a worker cannot hold the parent's sockets, and it shares the environment.

The kernel MUST refuse an `isolation` outside the two with `ERR_INVALID_VALUE`, and `isolation: process` on a kernel whose host gave it no `KernelOptions.childCommand` (§2) with `ERR_CONTROLLER_HOST_INCOMPATIBLE`, naming `isolation: process` and `KernelOptions.childCommand` and offering `isolation: none`. `isolation: none` never needs a `childCommand`. The seam itself only chooses: it looks the requested isolation up among the kernel's runtimes — one for `none`, one for `process` only when the kernel has a `childCommand` — and delegates the call; every difference between the two lives in its runtime. A kernel's teardown cancels the children it started under either isolation that are still running (§8).

### A child in the caller's process

Under `isolation: none` the child is a second kernel built in the asking kernel's process, handed exactly what a child process receives in `Runtime.Run` (§4), so its observable contract does not depend on where it runs:

- **environment** — the caller's `env`, else the parent's without its host values and with its state directory replaced by the child's own (`<state dir>/apps/<path>`);
- **inputs** — the values supplied by name, with who supplied them and which resource runs the child, for a refusal naming them;
- **sources** — the parent's own chain of manifest sources, so the child resolves every URL exactly as its parent does;
- **clock** — the parent's clock itself: a clock the parent was given is handed over as it is, the host's real time as the parent's offset from it, and a clock start the child's environment names is read over it, so one tree reads one clock;
- **trace** — the span the child's boot run continues (§4's `traceParent`);
- **cache** — the parent's cache root and whether the child may write it: the child saves there what it read, by the parent's own rule (§9);
- **watch generation** — the parent's, and each later one the parent moves to (§4);
- **held sockets** — the parent's claim chain itself, in memory, with no relay;
- **child command** — the parent's, so the child's own `process` children run too;
- **checks** — the parent's process checks (§5): a child built in its parent's process hands its `isolation: process` checks to its parent.

The child's output reaches the caller as it is written, held at 256 unread chunks before its writes are no longer acknowledged, and its input is what the caller writes: **`stdin` yields bytes under either isolation**, never decoded text, so a controller reads one way wherever its application runs. A child's stdin is the UTF-8 of the text written, wherever the writes divide it: half a surrogate pair ending a write waits for the next one, and is U+FFFD when none follows. The child's output is decoded the same way, a character split over two of its writes arriving whole. A failed load or start renders its failure on the child's stderr (`formatRuntimeFailure`) and settles `ports`, `started`, `exitCode` and `failure` exactly as §4 settles a child process's report. **Cancel** ends the child's input, cancels its boot run and releases its idle wait, then waits for its teardown: a child stuck on the shared thread cannot be ended until it yields, which is the reason to choose `process`, where the 30 s kill applies. The output drain bound, `ERR_CHILD_PROCESS_EXITED` and the watchdog (§4, §8) belong to `process` alone: under `none` there is no process to observe.

A check under `isolation: none` loads the manifest with a fresh loader over the asking kernel's own chain of sources — inside a child process, the chain it mirrors from its parent (§7) — and analyses it as §5 does. It never crosses a link.

A reconcile of the child (§4) asks the same three questions, gets the same answers and refuses the same orders as over a link, with no frame between the two kernels.

## 2. Starting a child process

Sections 2–8 apply to `isolation: process`.

**The host names the command.** An embedding host gives the kernel `KernelOptions.childCommand`, `{ command, args }`: the command line that restarts the host's own program. A kernel without one refuses `isolation: process` with `ERR_CONTROLLER_HOST_INCOMPATIBLE` (§1) and serves `isolation: none` as before. A child kernel of either isolation is given its parent's, so its own children run too.

The kernel spawns `command ...args`:

- in the parent's working directory, never detached, hidden from any window system;
- with the host's real environment minus the host values (`KERNEL_HOST_VALUES`: the state directory, public URL template, secret seed, clock start, readiness address and the desktop host's values), plus `TELO_CHILD_LINK_ADDRESS` and `TELO_CHILD_LINK_TOKEN` (below);
- with three inherited descriptors and no other: `0`, `1` and `2`, the child's standard streams, each a pipe the parent holds. The **link** is a connection the child opens itself.

**Child mode is marked by the environment, never the command line**: a packaged application's argv belongs to the application. A host that finds `TELO_CHILD_LINK_ADDRESS` set runs its own process-wide setup and then calls the kernel's `runChildProcess({ childCommand })`, passing the number it resolves with to `process.exit`. `runChildProcess` removes both variables from its environment before anything else, so no program a controller spawns believes itself a child or is handed the link's address or token.

The values a child is run with — its environment, its inputs, its needs' fields, its secrets — cross only on the link, never in argv or the process environment.

### The link's address

Before it spawns a child, the parent creates a listener at a fresh address and waits until it listens; a parent that cannot create one settles the run as a child that could not be started (`ERR_CHILD_PROCESS_EXITED`). The parent chooses the address's form by its host, and the child dispatches on the scheme alone:

| Host | `TELO_CHILD_LINK_ADDRESS` | What the child connects to |
| --- | --- | --- |
| Windows | `npipe:\\.\pipe\telo-<32 hex>` | the named pipe `\\.\pipe\telo-<32 hex>`, whose first instance the parent created; a name already taken is retried with a fresh one |
| Linux | `unix-abstract:telo-<32 hex>` | the abstract socket `telo-<32 hex>` (its name led by a NUL byte), nothing on disk |
| any other POSIX host | `unix:<dir>/link` | the socket file `<dir>/link`, `<dir>` a fresh mode-0700 `telo-XXXXXX` directory under the temporary directory, or under `/tmp` when the path would exceed 103 bytes; the parent removes both when its listener closes |

`<32 hex>` is 16 random bytes in lowercase hex. `TELO_CHILD_LINK_TOKEN` is 32 random bytes, fresh for each child, as 64 lowercase hex characters. A child refuses an address of any other scheme, and a token of any other spelling, writing the variable's name to its stderr and exiting `1`.

1. The child connects once, from its link thread, and writes the token's 32 bytes, which it MAY follow at once with its `Session.Hello`.
2. **The parent writes nothing to a connection before its token verifies.** It reads at most 32 bytes from each connection it accepts before deciding: one that ends sooner, or presents another token (compared in constant time), is closed having been written nothing, and the parent logs its first refusal for a child once, at `warn`, as the event `telo.runtime.link_refused`.
3. Once a connection's token verifies, the parent closes its listener and every connection still pending. Every byte after the token is the carrier of §3. On Windows, where a pipe name lives as long as any instance of it — the verified connection's included — a later client would wait for a free instance rather than fail, so there the listener stays open until the verified connection closes, closing every connection it accepts meanwhile having written nothing.

Both ends of the link are non-inheritable: no program either process starts holds it. A child that cannot connect writes `The runtime link at <address> could not be opened: <reason>.` to its stderr and exits `1`; its parent settles it as any child that never says hello (§4).

## 3. The runtime link

The link carries the controller protocol's framed carrier (§3.1, §3.3: the frame, `MAX_FRAME_LENGTH`, the two frame classes) with its envelope (§3.2): `id`, `session`, `type`, `payload`, as typed-frame text. The link speaks generation `11`, the value of `sdk/controller-protocol/generation.json`.

- **The child mints even ids, the parent odd ones**, so a frame's id says whether it answers the receiver's request.
- **`Session.Hello` names no session.** The child sends it first, stating its generation; the parent answers, and refuses another generation with `ERR_CONTROLLER_HOST_INCOMPATIBLE`. Both ends are the same program, so a mismatch means the program changed on disk under a running parent.
- **One session per link**, which the parent names in its first request; every frame after the hello names it.
- **A frame the link refuses ends it** (controller protocol §3.5): an unknown message, one the sending end never sends, another session, an answer to no outstanding request, a `Channel.Data` whose length disagrees with its frame, a `Clock.*` message on a link whose `Runtime.Run` does not serve the parent's clock, a `Clock.Schedule` naming a timer still armed, a `Runtime.Run` stating an `isolation`, a `Runtime.Check` not stating `isolation: process` (below), a reconcile message out of its order and a `Watch.GenerationChanged` to a child given no generation (§4). The parent kills a child whose frame it refused, and settles its run with the refusal (§4).

The link carries these messages, each with the shape `sdk/controller-protocol/messages/` gives it:

| Message | Sent by | Answered |
| --- | --- | --- |
| `Session.Hello` | child | yes |
| `Runtime.Run` | parent | yes |
| `Runtime.Check` | parent to a checker; a run child to its parent | yes |
| `Runtime.Cancel` | parent | yes |
| `Runtime.PrepareReconcile` / `Runtime.ApplyReconcile` / `Runtime.DiscardReconcile` | parent to a run child | yes |
| `Watch.GenerationChanged` | parent to a run child | no |
| `Runtime.PortsResolved` | child | no |
| `Runtime.Started` | child | no |
| `Runtime.Exited` | child | no |
| `Manifest.Read` | child | yes |
| `Listener.Claim` | child | yes |
| `Listener.Release` | child | yes |
| `Listener.Accept` | parent | no |
| `Channel.Open` / `Channel.Data` / `Channel.Credit` / `Channel.Close` | either | no |
| `Clock.Moved` | parent | no |
| `Clock.Fired` | parent | no |
| `Clock.Schedule` | child | no |
| `Clock.Disarm` | child | no |

For `Session.Hello` and the `Runtime.*` messages the child is the kernel end and the parent the controller end, as in controller protocol §9.2; for the `Listener.*` and `Clock.*` messages the roles turn round, since the parent holds the sockets and the clock, which the child claims and is served (§4, §6); for a `Runtime.Check` a run child sends, the roles turn round (§5). A link refuses a `Runtime.Check` from a checker. A child's debug events do not cross.

A child process serves exactly one `Runtime.Run`, or any number of `Runtime.Check`s, one at a time.

**The link is the child's isolation.** The parent never writes `isolation` on the link's `Runtime.Run`, and a child refuses one that carries it (above). Every `Runtime.Check` on the link — the parent's to a checker, a run child's to its parent — is a process check and states `isolation: process`; a receiver refuses one stating anything else or nothing.

## 4. Running a manifest in a child process

`Runtime.Run` is controller protocol §9.2's message. `env` is always sent: the caller's, else the parent's environment without its host values and with its state directory replaced by the child's own (`<state dir>/apps/<path>`). Its `context` member carries what the child shares with the kernel that started it, and a controller never sends it:

- `clock` — the clock the child reads, so one application tree reads one clock unless the child's environment names a clock start of its own, which is read over it: `{ mode: "host", offsetMs }` when the parent reads the host's real time, possibly shifted by a clock start, the child reading its own host's real time shifted by `offsetMs`; else `{ mode: "served", now, monotonicNow }`, the parent's readings when it writes the run, its clock served from then on (below);
- `watchGeneration` — the parent's as the run is written, absent outside a watch run; each later one follows as `Watch.GenerationChanged` (below);
- `cache` — the root the parent resolved (`root`, absent when the parent resolved none) and whether the child may write it (`write`): a child runs in its parent's workspace, never derives a root of its own, and saves what it read to that one by its parent's own rule (§9);
- `suppliedBy` and `child` — who supplies the inputs and which resource runs the child (its kind, its name, the parent application's name and the `source:` it writes), for a refusal naming them;
- `listeners` — every socket the parent's claim chain holds (§6).

`traceParent` is the span the child's boot run continues, as a W3C carrier: the one the caller passed, else the span of the call being served when it asked; absent with tracing off or no span current, when the child roots a trace. A kernel starting a child process always writes the one it resolved.

The child answers at once with its run id, its session and `stdin` / `stdout` / `stderr`, which on the link name the process's own standard streams rather than channels. **A child's standard streams are its real descriptors**: the parent reads `stdout` and `stderr` as the run's streams and writes `stdin`, with the pipes' own backpressure — the parent holds at most 256 unread chunks of each before it stops reading, so a child nobody reads blocks on its writes; a cancel lifts the bound. A child outlives a broken `stdout` or `stderr`: what it writes there is lost, the first loss on `stdout` is logged once as `telo.stdout.reader_gone`, and its run ends as it would have. A controller's stray console write therefore lands in that run's stdout.

`Runtime.PortsResolved`, `Runtime.Started` and `Runtime.Exited` keep §9.2's shapes and order. A refused or failed child writes the rendering of its failure (`formatRuntimeFailure`, each source shown relative to the shared working directory) to its stderr before `Runtime.Exited`.

**`exitCode` settles once the process has exited, `Runtime.Exited` arrived or the process ended without it, the link closed, and each output stream ended or was cut.** A program the child started with its standard streams inherited can hold a pipe open after the child's process is gone, so after the process exit the parent waits for each pipe's end for at most **30 s** of reading: time it spends holding 256 unread chunks for a reader that is behind does not count, so nothing the child wrote is lost. A pipe still open then is closed by the parent; its stream ends after what was read, and the parent appends to the run's stderr, before any failure rendering, `The child application's process ended, but a program it started still held its <streams> open 30 s later, so the parent stopped reading <it|them>.` — `<streams>` being `stdout`, `stderr` or `stdout and stderr`. The run's exit code and failure are those it would have had.

A process that ends without `Runtime.Exited` — a crash, an out-of-memory, an external kill, a program that never says hello — fails with `ERR_CHILD_PROCESS_EXITED`, its message naming the exit code or signal, the rendering appended to its stderr; its exit code is the process's when non-zero, else `1`. A child whose frame the parent refused (§3) before it sent `Runtime.Exited` fails with `ERR_CONTROLLER_PROTOCOL_VIOLATION` instead, the link's refusal as its message, whether the frame came before or after the answer to `Runtime.Run`, rendered and given its exit code the same way; one that had already sent `Runtime.Exited` keeps its report, and the parent appends the refusal's rendering to the run's stderr. A refusal by the child's own end is the child going away, `ERR_CHILD_PROCESS_EXITED`. One the parent kept from running — its `Session.Hello` refused (`ERR_CONTROLLER_HOST_INCOMPATIBLE` for another generation), or its answer to `Runtime.Run` an error — fails with that refusal instead, rendered and given its exit code the same way. The first that applies settles the run: the `Runtime.Exited` report, unless the child was killed after the cancel grace; the parent's refusal of a frame; the refused `Session.Hello` or `Runtime.Run`; the process's exit.

**A child that never exits.** A child that sent `Runtime.Exited` and closed its link has finished, yet its process can still hang in its own exit, its watchdog (§8) gone with its link thread. A process that has not exited **5 s** after its link closed is killed by the parent, which logs `telo.runtime.exit_overdue` at `warn`; the run settles with what it reported.

**Cancel.** `cancel()` ends the child's input, sends `Runtime.Cancel` and waits for the process to end. A child whose process has not ended **30 s** after the cancel is killed, and unless it had already sent `Runtime.Exited` its failure is `ERR_CHILD_PROCESS_EXITED` ("did not finish its teardown within 30 s"); output a program it started still holds after its process ended is the drain's bound, not the grace's. `cancel()` resolves once the process has ended, and stays idempotent.

**The parent's time.** The parent's bounds — a child's cancel grace, the bound on its exit once it reported, its output drain, a checker's idle end and the grace a checker is given to end — are armed on the parent kernel's clock and measured on its monotonic timeline (`KernelOptions.clock`, the host's real time unless the embedding host gives another), so a host steering the kernel's time steers them with it. A child of such a kernel reads that clock too, served across the link, so every reading and timer of the child — its `ctx.now()`, a step's `timeout:`, a controller's timer — moves with the parent's, and a grandchild's with its parent's in turn. The watchdog of §8 runs on the child's real time: it must not depend on anything the child's own thread runs.

**A served clock.** A kernel whose clock is the host's real time, shifted or not, writes `host`; one given any other clock — a clock that stands still between the moves it announces (the SDK's `VirtualClock`) — writes `served` and, in the same synchronous step, subscribes the link to its moves. The child reads a mirror of the parent's two readings, never a round trip per read, which is exact because the clock changes only when it announces a move:

- `Clock.Moved` `{ now, monotonicNow }` — parent to child, the readings after each move the parent's clock announces: once per distinct instant, before any timer due at it fires. The child sets its mirror, then tells its own listeners, which pass the move on to its own children.
- `Clock.Schedule` `{ timer, due, background? }` — child to parent: `timer` a non-negative integer the child mints, unique on the link for its life and never reused; `due` the child's mirrored `monotonicNow` plus the delay, at least zero; `background` (default `false`) whether the child armed it as background — work nothing awaits. The parent arms `max(0, due − monotonicNow())` on its clock with the same `background`, so a timer armed on a reading the parent has since passed fires when the parent reaches its due, an overdue one as a timer armed for `0` would (on a `ManualClock`, at its next advance), and a host stepping the parent's clock counts the child's pending timers as its own pending work and never its background ones. The child's `schedule` returns its disarm at once, and holds its own process open while a pending timer it armed is still armed. A `Clock.Schedule` naming a timer still armed is refused (§3).
- `Clock.Disarm` `{ timer }` — child to parent; the parent ignores one that already fired or was disarmed.
- `Clock.Fired` `{ timer }` — parent to child, once the timer fell due; the child drops one it has disarmed meanwhile. It carries no readings: the `Clock.Moved` for its instant came first.

A link whose `Runtime.Run` wrote `host` carries none of the four, and a checker's none. When the link ends the parent disarms every timer the link armed, and the child's clock stands still. What a child's timer or listener throws leaves as a host timer's throw does, never as a refusal of the frame that moved the clock.

### Reconciling a running child

When a kernel reconciles (`kernel/docs/resource-lifecycle.md` §2.2), an edit to a child application's files replaces what it changed in the child, and leaves the resource that runs the child and everything else of its parent standing. The rule is the same under both isolations, and at every depth: a child reconciles its own children as it reconciles itself.

**Which children.** Those started by a resource whose kind, or a kind it extends, names its source with `x-telo-application-source`. A child any other resource started is left to that resource.

**The messages.** `Runtime.PrepareReconcile`, `Runtime.ApplyReconcile` and `Runtime.DiscardReconcile` (controller protocol §9.2), with one preparation under way or held at a time. These are refused with `ERR_CONTROLLER_PROTOCOL_VIOLATION`, ending a link (§3): a `Runtime.ApplyReconcile` while nothing is prepared; a `Runtime.PrepareReconcile` while one is outstanding or its preparation is held; any of the three sent by the child, or to a checker; a `Watch.GenerationChanged` on a link whose `Runtime.Run` named no `watchGeneration`. A `Runtime.DiscardReconcile` is always in order, and drops a preparation still under way as well.

**One cycle**, in every kernel of the tree:

1. The kernel loads and analyses its own files. A refusal there asks no child anything.
2. It plans what it replaces, then has every running child prepare whose holder — the resource that runs it — is not replaced, concurrently, at most one per available core; each child prepares its own children before it builds. A child answering `restartRequired` has its holder replaced. A `failure` refuses the cycle, once every child has answered: every refusal is reported in one error, each under its holder, the code that of the first in the order the children were started.
3. It plans again with those holders, builds its own replacements, and has a prepared child whose holder is now replaced discard. When a build fails, or the edit needs the whole application started anew, every prepared child discards.
4. It swaps, then has every child apply. A child that answers `failure` has its holder, and everything bound early to it, restarted with step 5.
5. It restarts what cannot stand twice. A failure here is `ERR_RECONCILE_FAILED`, the one that cannot be undone, and in a child the `failure` of its `Runtime.ApplyReconcile`.

On `Runtime.ApplyReconcile` a child plans once more. Unchanged, it swaps at once; when something read while it held its preparation binds more to what changes, it builds that first, and answers `failure`, having touched nothing, when that fails or needs the child started anew.

So until step 4 a refusal anywhere in the tree leaves every kernel of it serving what it served, and a sibling whose edit was valid drops what it built.

**A child that is not running** — some of its boot targets are not dispatched yet, or it has ended — is asked nothing. Its holder is replaced when a file the child was made of changed since the run was started: a file of one of its modules, the source of a local controller, or a file of an application it runs in turn, by the source the run was started with. Otherwise it is left alone, so a one-shot child does not run again. A run that ends before it answers is from then on such a child, also between the two phases. A kernel compares files only in a watch run, or from its first reconcile on; a child that had already ended by then in any other run is left alone.

**No bound of time.** An `init()` may be slow, and a parent waits for the answer. A child that is cancelled, that finishes or whose link ends discards what it holds before it unwinds, and so does one whose parent stops.

**Names.** A child's resource is named beneath the one that runs it: `<Kind>/<holder>/<name>`, one more `/` for each application entered, the kind as the child's manifest writes it and the holder placed as the parent names it (`Acme.Greeter/web/greet`, `Acme.Greeter/web/inner/greet`, `Acme.Greeter/Lib.web/greet` where an imported library holds `web`). A child started anew is named by its holder alone (`Acme.Runner/web`).

**The generation.** The three messages carry none. Once a cycle is complete the kernel its host reconciles moves to the new generation when anything was replaced or removed anywhere in the tree, and each kernel then hands it to every live child, over a link as `Watch.GenerationChanged` (`kernel/specs/watch-generation.md`).

## 5. Checking a manifest

A check under `isolation: none` runs in the asking kernel's process (§1). A check under `isolation: process` is a `Runtime.Check` answered by a **checker process**: one that answers checks one at a time, kept between them. **Only the root kernel keeps checker processes** — the kernel that was neither started over a runtime link nor built in another kernel's process by its runtime seam. A kernel started over a link sends its process checks to its parent over that link; a kernel built in its parent's process hands them to its parent in memory; a parent answers them exactly as it answers its own: from its checkers when it is the root, else by passing them on to its own parent. A whole application tree, whatever mix of in-process and process children it holds, therefore runs at most one checker per available core, however many children check. The root starts one only while a check is waiting and none is idle, ends each after **30 s** idle and every one at its teardown; an idle checker holds nothing that keeps the host alive. A checker that dies mid-check fails that check, wherever it was asked, with `ERR_CHILD_PROCESS_EXITED`; the next check starts a new one. A checker's own output is forwarded to the root's (controller protocol §3.6).

Under either isolation a check loads the manifest with a fresh loader over the asking kernel's chain of sources (a checker over the chain its parent mirrors, §7), analyses it exactly as `telo check` does, and answers the same diagnostics, in the same order, with the same codes, messages and locations as the parent's own analysis would. A diagnostic's `path` (and `origin.path`) is a concrete path in the manifest path grammar, `sdk/manifest-path/README.md` (`routes[0].handler`, `tokens["font.body"]`).

## 6. Held sockets

A child's server claims a held socket exactly as it would in its parent's process (controller protocol §9.4): first among the sockets its own kernel assigned for a port supplied `0` — which it binds itself — then along its parent's chain: the parent's assigned sockets, its ancestors', the host's. `Runtime.Run`'s `context.listeners` lists that chain, in order, so the child answers which socket a port resolves to without asking. A claim of a listed socket is a `Listener.Claim` the parent answers from its own claim chain — a grandchild's reaches its grandparent through its parent — and every connection is relayed as two `connection` channels, every datagram on two `datagram` channels, as bytes. A receiver grants 65536 bytes of credit when a channel opens and grants back what it consumes; a parent keeps at most 262144 bytes of datagrams a child has no credit for, and drops what would exceed it. When a child ends, the parent releases its claims and resets the connections it was serving.

## 7. Manifests: `Manifest.Read`

**A child process resolves no manifest of its own.** It mirrors its parent's chain of manifest sources, highest priority first — the host's injected sources, then the transports — one source per parent source, with exactly the optional operations that source has. Every operation is a `Manifest.Read` the parent answers from its own source, so a source the host holds in memory serves the child, the child resolves every URL exactly as its parent does, and a grandchild asks one level up. A check's reach-back for module files is the same. Controller bundles and other cache files are read from the shared cache root directly: that is the cache, not manifest resolution.

| `operation` | asks | answer |
| --- | --- | --- |
| `sources` | the chain | `sources`: each source's optional `operations` |
| `supports` | which source serves `url` | `index`, or null |
| `read` | source `index` reads `url` | `text`, canonical `source` and, when the manifest came out of a published artifact, `artifact`: `digest`, the `sha256:<hex>` digest of the OCI manifest this read reached, and `path`, the manifest's `/`-separated path in the manifest layer |
| `resolveRelative` | `relative` against `base` | `url` |
| `resolveRelativeImport` | an import inside the file `base` | `url`, or null |
| `expandGlob` | `patterns` against `base` | `urls` |
| `resolveOwnerOf` | the module owning `url` | `url`, or null |
| `entryAt` | what is at `relative` | `entry`: `file`, `directory` or null |
| `readHead` | the first `length` bytes | `head`, or null |
| `locate` | where `relative` is on the host | `location` |
| `listDirectory` | the entries of `relative` | `names`, or null |

`supports`, `resolveRelative` and `locate` are synchronous where a loader asks them, so the child **blocks** on their answer: its link is kept on a thread of its own, which reads the answer while the child's thread waits. The parent answers every `Manifest.Read` without asking the child anything. A source's refusal crosses as an error answer the child rebuilds: a source failure (`not-found`, `unreachable`, …) as `ERR_MANIFEST_READ_FAILED` with `data: { error: "source-failure", sourceFailure, location, status?, askedOf?, textProblem? }` (`textProblem`, carried only by `unreadable`, is `{ problem, value?, line?, column? }`: `problem` one of `utf-16`, `invalid-utf-8`, `control-character`, `value` the byte or character found, `line` and `column` 1-based, the column in UTF-16 units and not counting a leading byte order mark), a coded refusal under its own code with `data: { error: "coded" }`, anything else as `ERR_MANIFEST_READ_FAILED` with `data: { error: "uncoded" }` — so the child's loader reports an import it cannot read exactly as its parent's would.

**Readers share a download.** Every kernel and check of a process reads published manifests through one table, and a child process reads through its parent's, which answers it. Of reads of one ref, spelled exactly as requested, pin included, that overlap in time a kernel MUST download once and give every reader that download's outcome, its failure included. It MAY keep a completed read for later ones only when the ref carries a `#sha256-…` pin, which the text was verified against, and then with no moment between the download's end and the kept copy in which a reader would download again. It MUST NOT keep a failure, nor the answer of a ref without a pin, whose name may have moved by the next read. A reader that is cancelled ends no download others wait for.

## 8. Process lifetime

A child process never outlives the process that started it, and never stays a zombie. Each guarantee holds for run children and checker processes alike, and recursively for every grandchild. The last, a kernel's teardown ending its children, holds for children of both isolations; the rest concern processes.

- **The parent ends — any way.** A clean exit, an uncaught exception, `SIGKILL`, or an exit while its own thread is stuck: the operating system closes the parent's end of the link. When the link ends — the end of its stream or an error, from either side — the child starts its graceful teardown at once, and its link thread, which never waits on the child's own thread, kills the process **30 s** after the link ended, whatever ended it, unless it has exited by then; a child stuck in a synchronous loop ends too. An error ending the link ends it with that error as its cause, never as a clean close. The parent never closes a link while the child lives, except to end a child it is done with or one whose frame it refused. A child's own children see their links end when it ends, so a tree ends from the top down.
- **Signals belong to the parent.** A child process ignores `SIGINT`, `SIGTERM` and `SIGHUP`, so a terminal's interrupt reaching the whole process group stops only the root, which decides how its children end.
- **No descriptor outlives its owner.** A child inherits only its three standard streams, each pipe's child end closed in the parent right after the spawn. Its link is a connection it opened itself, non-inheritable at both ends, and the parent's listener accepts no second link once the token verifies (closed at once, or on Windows refusing every later connection until the link closes), so a link is held only by its parent and its child — never by a sibling, a grandchild or a program a controller spawns. A parent's death therefore reaches every child it started.
- **Every child is reaped.** The parent observes the exit of every process it spawned — one that crashed, was killed, was cancelled, or ended before its `Session.Hello` — and an idle checker that holds nothing open still has its exit observed while the parent lives.
- **A kernel's teardown ends its children.** A reconcile under way has the children it waits for cancelled at once, and what was prepared is dropped. After its resources have unwound, a kernel cancels every child application it started that is still running — in its own process or in one of the child's — ends every checker process, and waits for each to end — a child process within the 30 s grace. Where the parent cannot wait (`process.exit`), the first guarantee ends the child processes.

Bounds: a child whose thread runs ends as soon as its teardown completes; any child is killed at most **30 s** after its parent's process ended or after a cancel, and **5 s** after it reported its end and closed its link, and its run settles at most **30 s** of reading after its process exited.

## 9. The shared cache

Several processes — kernels of any language, their children, their checkers, on one machine or several sharing the volume — fill one `.telo/cache` at once. No process locks it, and no process changes a published entry in place. Every entry is one of two classes.

A **content entry**, a file or a directory, is named by a digest of everything it was built from, is immutable once published, and is published atomically: built whole under a name of the writing process's own beside its final name, then renamed into place. Two processes racing build from the same inputs, so whichever copy stands is the entry; a directory already in place is kept and the later copy discarded, and a reader that opened either keeps reading it whole. A duplicate cold build is accepted. A directory several sources contribute to — a module's layers, a dependency install — is one content entry named by the digest of the whole set; needing another set is another entry, never an addition to a published one.

An **index entry** records what a moving name — a tag, a mutable reference — reached when it was written: one file per name, naming a content entry, replaced whole by rename, the last writer winning, never read, modified and written back. A reader treats an index entry naming no published content entry as a miss.

A reader therefore sees an entry complete or not at all, and an entry in use never changes beneath it. A temporary left by a process that ended mid-write is never read, and is reclaimed with the cache.

Nothing a load or a check does removes or changes a published entry, with one exception: a **build family**, a directory of content entries that may also hold index entries, `<id>.index.json`, one per input, each a JSON object whose `key` names the content entry it reached. Each content entry carries a use mark, its modification time — metadata, not content. A writer about to replace an index entry first marks the content entry it supersedes as used now, then replaces the index entry; every running process marks each content entry of a family it uses when it takes it, and renews the mark once an hour while it runs; and after publishing into a family — replacing an index entry or placing a content entry — a writer reclaims every entry of that family that is not an index entry, that no index entry names and whose mark is older than 24 hours, by renaming it to a temporary name and then removing it. A failed mark or reclaim is reported as a warning and never fails the build. A cache the process cannot write is never marked or reclaimed. The families are `controller-src/` and `browser-src/`, a build per entry file, a `controller-src/` one named by the entry file's path and the bytes it built; `cargo/<backend>/libraries/`, a native library per crate, its index entry `<first 32 hex of SHA-256 over the crate directory's absolute path, symlinks resolved>.index.json` naming `sha256-<hex of the library's bytes>`, which holds `<library file name>` — and, for a process with no cache root, the same family under cargo's target directory as `telo-libraries/`; and `linked/`, which has no index entries.

**A cache root that cannot be written is read as it is.** One rule, read by every loader of the cache and by the layer store: a root that exists — else, for one that does not, its nearest existing ancestor — failing a write check with `EROFS` or `EACCES` is read-only; any other outcome is writable. A read-only root is read and never written, a miss is fetched, verified and used from memory, and the fact is said once per root per process at INFO through the caller's logger (attribute `telo.cache.dir`) — never as a process warning, so a prepared tree mounted read-only starts without one. A layer-store write that fails although the rule judged the root writable (no space, a race, a subdirectory's permissions) is reported, not raised: a warning `TELO_CACHE_WRITE_FAILED` naming the cache root, the operating-system cause and `TELO_CACHE_DIR`, through the caller's logger else the process warning channel, and the content is used from memory. A caller whose purpose is storing (`telo install`, `telo package`) refuses to treat what was not stored as stored.

**Every load saves the manifests it read.** Once its graph is loaded — before anything is built from it, before the load is refused and before any input is asked for — a kernel files every manifest the load read over the network in the manifest cache: a root's load, a child's under either isolation, and a reconcile's alike, whether or not the load is then refused. A copy is filed by the artifact digest its own read reached (§7), never by one another read of the same tag reached. A load saves only to a root judged writable, with cache writes on; one that read everything from the cache or from disk writes nothing. A check loads no kernel and saves nothing. A manifest that could not be saved is the warning `TELO_CACHE_WRITE_FAILED` above, once per load, on the loading kernel's own log — a child's on the child's stderr — and never a failed run: it changes no `exitCode`, `failure`, `ports` or `started`.

**Linked bundles.** A JavaScript bundle a published content entry holds — a module's layer tree, a build of `controller-src/` — is imported from a **linked entry**, `<cache root>/linked/<32 hex>/`: the bundle's entry with the packages its bare imports resolve to (the realm names and one package per sibling library) in `node_modules/` beside the bundle. The bundles a load imports, with the sibling libraries each one's packages resolve to, form a graph; each strongly connected set of it is one linked entry holding every member's entry as `<32 hex>/<entry name>/`, so libraries that import each other are each imported from one file and run as one module scope. A package resolving to a member of its own set names it by a path relative to itself, one resolving to another set by that set's absolute path, so sets are published in dependency order; the name is the first 32 hex characters of SHA-256 over, for each member in name order, its entry name, then every generated file's path within the set and bytes. A bundle in a working copy is no member: its packages are written beside it in place. Every process holds each linked entry it imports from, directly or through another; `linked/` is a build family with no index entries.

An entry whose integrity is re-derived on every read and no longer verifies is never removed or replaced by the reader that finds it: the reader fetches and verifies the content itself, places it in a directory of its own, uses it for its run, removes it when the process ends, and warns naming the corrupt entry for an operator to remove. Content that does not verify is refused as before, and nothing is touched. A file a module's `sources:` stages into its own directory follows the same rule: fetched under a name of the process's own, checked against its pin, renamed into place.

**The manifest cache's layout.** Under `<cache root>/manifests/` every moving name has one index entry in one transport-neutral index, `index/<name file>`: `<name file>` is the first 32 lowercase hex characters of SHA-256 over the name's UTF-8 bytes followed by `.json`, and the entry's bytes are exactly `{"name":<name>,"digest":"sha256:<hex>"}` — no whitespace, the keys in that order, each string escaped as JSON requires and nothing else (`"`, `\` and U+0000–U+001F, the latter as `\b` `\t` `\n` `\f` `\r` or `\u00xx` in lowercase hex; `/` and non-ASCII characters written as themselves) — followed by one `\n`. A reader ignores an entry whose `name` is not the one it asked for or whose `digest` is not `sha256:` and 64 lowercase hex characters. The names are:

- an OCI tag: `oci://<host>/<repo>@<tag>`, naming the OCI manifest digest the tag reached;
- a manifest read over HTTP: the URL it is read from — the URL as requested when it contains `.yaml`, else that URL followed by `/telo.yaml` — without its `#sha256-…` pin, naming the SHA-256 of the copy's bytes;
- a file of a module read over HTTP: `sha256:<hex> <file URL>`, `<hex>` the SHA-256 of the module's manifest bytes and one space between, naming the SHA-256 of the file's bytes.

The copies are content entries. An artifact's manifests sit under the OCI manifest digest, `oci/<host>/<repo…>/sha256-<hex>/` (`module-artifact.md` §6.3), and a tag reaches them only through its index entry. A manifest read over HTTP sits under the digest of its bytes, `url/<host>/<path…>/sha256-<hex>/<file>` (the `<path…>/<file>` its URL names, `telo.yaml` appended to a URL that names no YAML file, a URL with a query keeping its disambiguating suffix), each `include:` partial beside it at its path relative to the manifest; a pinned import reaches its copy directly through the digest its pin states, and an unpinned one through the index entry for its URL, which each write of a copy replaces after the copy; a partial is reached only through its manifest's copy. A module's home is named by its ref as written, never by a digest: `oci/<host>/<repo…>/<tag>/` for a tag, `url/<host>/<path…>/` for a URL. `<host>`, each segment of `<repo…>` and `<path…>`, `<tag>` and `<file>` are segments of the ref as written — a URL's serialized host (its port kept, a default port dropped by the URL parser) and serialized path segments, `<file>` with its query suffix added first; an OCI host, repository component and tag as parsed — each encoded, on every OS, by one rule applied to its UTF-8 bytes in order: a byte in `a-z 0-9 - . _` is written as itself and every other byte, `A-Z` and `%` included, as `%` and two uppercase hex digits; every `.` ending the segment as `%2E`; an empty segment as a lone `%`; a result beginning with `.`, spelled exactly `sha256-` and 64 lowercase hex characters, or whose part before its first `.` is a Windows device name (`con`, `prn`, `aux`, `nul`, `com0`–`com9`, `lpt0`–`lpt9`) has its first character written as its `%XX` escape; and a result longer than 128 bytes becomes its first 64 bytes, cut before an escape they would split, then `~`, the first 32 lowercase hex characters of SHA-256 over the segment's unencoded bytes, then the result's final `.<ext>` when it has one of at most 16 bytes (`oci://localhost:5000/acme/agent@1.0.0` has its home at `oci/localhost%3A5000/acme/agent/1.0.0/`). A digest is written `sha256-<hex>`; the layout's own names, paths inside a module (a partial's path relative to its manifest, a file's under `.files/sha256-<hex>/`) and index names are never encoded. Below `oci/` and `url/` every name the layout itself owns starts with `.` or is `sha256-<64 hex>`, which no encoded segment is, and a name the layout adds there keeps that shape. A file of a module read over HTTP is fetched on first use into `<module home>/.files/sha256-<hex of its bytes>/<relative path>` and reached through its index entry, so every later load of the same manifest — pinned or not — reuses it, a changed manifest fetches its files again, and a process keeps the entry it resolved. A module read over HTTP with no cache root keeps its files in a scratch directory private to the user laid out the same way: the scratch directory holds the index, each module's home beneath it. `kernel/cache-layout-conformance/vectors.json` pins every name, entry and path above, the segment encoding, a libraries family's index entries, the names of linked entries, and the layer tree names of `module-artifact.md` §5.

## 10. Error codes

| code | raised when |
| --- | --- |
| `ERR_INVALID_VALUE` | `isolation` is neither `none` nor `process` |
| `ERR_CONTROLLER_HOST_INCOMPATIBLE` | `isolation: process` asked of a kernel with no `childCommand`; a child speaks another generation |
| `ERR_CHILD_PROCESS_EXITED` | a child's process ended without `Runtime.Exited` and without the parent refusing its frame, did not finish its teardown within 30 s of a cancel, or could not be started; a checker ended before answering, wherever the check was asked |
| `ERR_MANIFEST_READ_FAILED` | a manifest source of the parent refused an operation (§7); also what a load is refused with when its entry manifest cannot be read, a child's `failure.code` included, where it carries no `data` |
| `ERR_CONTROLLER_PROTOCOL_VIOLATION` | an end refused a frame (§3), or a message reconciling an in-process child came out of its order (§4); a run whose child's frame the parent refused before `Runtime.Exited` settles with it |

`ERR_CONTROLLER_HOST_INCOMPATIBLE` for a missing `childCommand` has no static twin: whether a host can start a process is a fact of the host, which `telo check` cannot see. An `isolation` value outside the two is `SCHEMA_VIOLATION` statically, on every kind typing its field with `telo://manifest#/$defs/RuntimeIsolation`.

## 11. Conformance

`kernel/runtime-seam-conformance/vectors.json` holds whole exchanges a link carries — a run, a check, a check whose `Manifest.Read` answers an `artifact`, a check a run child sends up, a cancel, a relayed connection, a refused generation and the run it settles, a run settled after its output was cut, a served clock moving twice in one advance with a timer firing between, an overdue `Clock.Schedule` fired at the parent's next advance, a `Clock.Disarm` received after its timer fired and a `Clock.Fired` received after its timer was disarmed, and a reconcile prepared and applied, one refused, and one prepared and discarded — and the frames a receiver refuses, a checker's `Runtime.Check` among them, a link `Runtime.Run` stating an isolation, a run child's `Runtime.Check` stating another isolation than `process`, a `Clock.Schedule` naming a timer still armed, a `Clock.*` message on a link whose clock is the host's, a reconcile message out of its order, from the child or to a checker, a `Watch.GenerationChanged` to a child given no generation, a frame refused after the run was answered and the run it settles, and a frame refused after `Runtime.Exited` and the run it settles. Each runtime's link ends carry and refuse every row identically, and settle every run a row settles identically. Its `transport` rows pin the link's transport (§2): the three address spellings and the path each names, and addresses a child refuses; the bytes a child presents for a given `TELO_CHILD_LINK_TOKEN`, and tokens it refuses; and the prefaces a parent's listener answers — a token followed at once by a frame, a connection ending short of the token, another token, a stranger left waiting when the child connects, and a second connection after one verified.

## 12. Polyglot debt

`kernel/rust` serves no runtime seam and reconciles nothing. A Rust kernel serving one owes `isolation: none` as a second kernel on its own runtime, its checks run off its async runtime's worker threads so a check never holds the runtime, the manifests every load read saved to the shared cache by the digest its own read reached (§9), the shared read of §7, and either serves `isolation: process` over the same link or refuses it with `ERR_CONTROLLER_HOST_INCOMPATIBLE`. Serving `process` it owes: re-entering its own executable when it finds `TELO_CHILD_LINK_ADDRESS`; the three listeners of §2 (a first-instance named pipe that stays open refusing while its link lives, an abstract socket, a socket file in a private directory) and the child's connector, both ends non-inheritable; the watchdog on a thread of its own, armed by the link's end; the blocking `Manifest.Read` operations and the `artifact` member of a `read` answer; the 30 s drain bound on a child's output after its process exited, its clock stopped while a reader is behind, and the parent's bounds on its kernel's clock, plus the served clock (§4) — a `VirtualClock` twin in its SDK, the four `Clock.*` messages and the parent's settlement of a run whose frame it refused; checker processes kept by the root kernel alone, a child kernel handing its process checks to its parent and a parent passing on or answering a run child's `Runtime.Check`; and the same wire, proven by the vectors of §11. Hosting a watch run, it owes under both isolations the reconcile of a running child (§4): the three messages with their order and refusals, the cycle over its children, the files a child that is not running is compared by, the names, the located refusals, and `Watch.GenerationChanged` to every live child.
