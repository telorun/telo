# Watch generation

`telo run --watch` builds a new kernel for every edit. A **watch generation** is the identity of one such kernel, handed to its controllers so what a controller serves to a long-lived client (an open browser page) can say which kernel it came from.

## 1. The fact

Every controller context carries `watchGeneration`: an opaque string, different for each kernel a watch session builds, and absent (`undefined`) in every other run — a plain `telo run`, `telo test`, a packaged application, an embedding host that sets none. A controller never parses it and compares it only for equality.

## 2. Who supplies it

The host builds the kernel and supplies the value with it (`KernelOptions.watchGeneration`). The CLI's watch loop supplies a fresh value per cycle, including a cycle whose load then fails; it supplies none outside `--watch`. The kernel carries the value to every controller context of that kernel and nothing else reads or derives it.

## 3. Children

A child application started through `ctx.runtime.run` inherits its parent's value, because the child is replaced exactly when the parent is. A parent with none gives its child none.

## 4. What reads it today

A controller that serves long-lived clients (an HTTP server's open pages, say `Acme.Server`) may read it to tell those clients that a new generation is serving. A kernel that does not carry the fact leaves `ctx.watchGeneration` undefined, which a reader treats as "not a watch run": there is no manifest surface to declare and no `requires:` floor.

## 5. Polyglot debt

`kernel/rust` and `cli/rust` host no `--watch`; they owe `watchGeneration` (the same context fact, supplied by the watch loop per kernel, inherited by children) once they do.
