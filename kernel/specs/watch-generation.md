# Watch generation

`telo run --watch` serves one running application across edits. A **watch generation** is the identity of one watch cycle: the value a controller serving long-lived clients (an open browser page) hands them so they can tell that something they were served has since been rebuilt.

## 1. The fact

Every controller context carries `watchGeneration`: an opaque string, different for each watch cycle that built a new kernel or rebuilt at least one resource, a child application's included, and absent (`undefined`) in every other run — a plain `telo run`, `telo test`, a packaged application, an embedding host that sets none. A controller never parses it and compares it only for equality. Every read answers the current value, so a reader never holds a stale one. It stays a plain string: an observable object would make a module written before this page render it as text and reload pages in a loop.

## 2. Who supplies it

The host supplies it. A host that builds a new kernel passes the value with it (`KernelOptions.watchGeneration`). A host that reconciles the running kernel passes the candidate with the call, and the kernel adopts and announces it only when the reconcile rebuilt or removed at least one resource, in it or in an application it runs, at any depth: a cycle that rebuilt nothing — a comment-only save — or was refused keeps the current value and announces nothing, so a no-op save never discards page state. The CLI's watch loop supplies a fresh value with each kernel it builds and with each reconcile it calls; it supplies none outside `--watch`. Nothing else reads or derives it.

A kernel built outside a watch run never moves to a generation: a candidate offered to it is ignored and nothing is announced.

## 3. Hearing about a move

A controller serving long-lived clients subscribes once, in `run()`, with `ctx.onWatchGenerationChanged(listener)`. It returns the function that stops the subscription, which the caller places in the resource's effect chain so the resource's unwinding unsubscribes. The kernel calls each listener once per move with the new generation, in subscription order, after the reconcile has completed — a listener reading `ctx.watchGeneration` there reads the new value.

- A listener that throws is logged against its resource (`telo.watch_generation.listener_failed`) and does not stop the others.
- A listener unsubscribed while a delivery runs is not called by it.
- A kernel older than the member lacks it; a controller guards on its absence and serves as it would under a kernel that never moves.

Across the controller protocol the same fact is the `Watch.GenerationChanged` notification (`kernel/specs/controller-protocol.md` §9.6), sent after `Session.Open` and again after a move. A carrier whose protocol generation does not define it is handed no generation, so its controllers read `undefined` ("not a watch run"), a server there offers no live reload and a native controller there restarts nothing across saves.

## 4. Children

A child application started through `ctx.runtime.run` begins with its parent's current value. Afterwards it never decides one itself. The kernel the host reconciles decides for the tree: once its cycle is complete, and when any kernel of the tree replaced something, it moves, tells its own listeners, and tells every live child — one the cycle replaced nothing in, and one it started anew, included — which does the same for its own children. So one cycle has one generation across the tree, and a page of an application the edit never touched reloads once with the others. A child process is told with `Watch.GenerationChanged` on its runtime link, a notification: it may still answer the previous value for the moment between the cycle's end and the message's arrival. A child started while a cycle moved the generation is told the new one as it is adopted. The messages that reconcile a child (`kernel/specs/runtime-seam.md` §4) carry no generation. A parent with none gives its child none, and the runtime link refuses one sent to such a child.

## 5. What reads it today

A server of long-lived clients (say `Acme.Server`) subscribes: it marks what it serves with the current generation, and on each move tells every client still connected, which reloads when the generation differs from its page's. There is no manifest surface to declare and no `requires:` floor.

## 6. Polyglot debt

`kernel/rust` and `cli/rust` host no `--watch`; they owe `watchGeneration`, `ctx.onWatchGenerationChanged` (`sdk/rust` as a listener on its context) and `Watch.GenerationChanged`, to a controller and to a child application alike, once they do. The napi backend runs on generation `3`, which defines no such message: its native controllers read `watchGeneration` as absent until it speaks generation `11`.
