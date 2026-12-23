import type { InvokeContext } from "./cancellation.js";
import type { Invocable } from "./capabilities/invokable.js";
import type { ModuleContext } from "./module-context.js";
import { isKindRef, refSentinelTarget, type KindRef } from "./ref.js";
import { resolveRefInstance, type RefResolveContext } from "./resolve-ref-instance.js";
import { getRefIdentity, type ResourceInstance } from "./resource-instance.js";

/** The context a decorator kind composes to dispatch its wrapped target. */
export interface DispatchContext extends RefResolveContext {
  invokeResolved<TInputs>(
    kind: string,
    name: string,
    instance: ResourceInstance,
    inputs: TInputs,
    ctx?: InvokeContext,
  ): Promise<unknown>;
  readonly moduleContext: ModuleContext;
  /**
   * Normalize a slot value to a {@link KindRef}: a `!ref` sentinel, an inline
   * definition, or an already-normalized ref. Optional only so a caller holding
   * a hand-built context still satisfies the interface — supply it whenever the
   * slot can hold a value Phase 2.5 did not rewrite, which is every slot inside
   * an `x-telo-scope` array.
   */
  ensureKindRef?(value: unknown): KindRef;
  /**
   * A resource context's own resolution, which hands a reference still in its
   * slot — read from `create()` — over as the slot's `use` says. Optional for the
   * reason {@link ensureKindRef} is.
   */
  resolveRef?<T>(
    value: unknown,
    guard: (candidate: unknown) => candidate is T,
    describe: () => string,
    expects?: string,
  ): T;
}

/**
 * Resolve a decorator's `invoke:` field to a live resource and return a thunk
 * that dispatches it through the traced chokepoint. The field is either a
 * Phase-5-injected instance or a raw `{ kind, name, alias }` ref resolved
 * against the module context. Resolution is eager (fail-fast on a bad ref);
 * dispatch is deferred, so a caller can run it synchronously (Cache.View) or
 * detached (Run.Detach). `describe` labels the error with the owning resource.
 * The thunk's optional second argument seeds the dispatch's {@link InvokeContext}
 * (e.g. a decorator-owned cancellation scope); when omitted the ambient
 * invocation context applies unchanged.
 *
 * The target is anything a step's `invoke:` accepts, and the kernel enters it
 * as a step does — through its role's entry point, an operation's `invoke()` or
 * a task's `run()` — refusing anything else at dispatch.
 */
export function resolveInvocableDispatcher(
  field: unknown,
  ctx: DispatchContext,
  describe: () => string,
): (inputs: Record<string, unknown>, invokeCtx?: InvokeContext) => Promise<unknown> {
  // An injected instance carries the identity the kernel stamped at creation, so
  // it is never a declaration — handing one to `ensureKindRef` reads it as an
  // inline declaration missing its `kind`, a message pointing at nothing the
  // author wrote.
  // A `!ref` inside an `x-telo-scope` array is never rewritten by Phase 2.5, so it
  // arrives as the raw sentinel — which has no `name` and would otherwise fail with
  // a message pointing nowhere. `ensureKindRef` is the same rescue `ctx.resolveRef`
  // performs; both resolution paths have to normalize, or a slot works only
  // depending on which one its kind happens to use.
  const slot = () => `${describe()}: 'invoke'`;
  const target =
    ctx.resolveRef && (isDispatchable(field) || isKindRef(field) || refSentinelTarget(field))
      ? ctx.resolveRef(field, isDispatchable, slot, "Telo.Executable")
      : resolveRefInstance(
          ctx.ensureKindRef && field !== null && typeof field === "object" && !isDispatchable(field)
            ? ctx.ensureKindRef(field)
            : field,
          ctx,
          isDispatchable,
          slot,
          "Telo.Executable",
        );
  const id = getRefIdentity(target);
  // An anonymous instance — one assembled in code — is called directly, as a
  // step assembled in code calls one.
  if (!id) return (inputs, invokeCtx) => (target as Invocable).invoke(inputs, invokeCtx);
  return (inputs, invokeCtx) => ctx.invokeResolved(id.kind, id.name, target, inputs, invokeCtx);
}

/** What can be dispatched: an instance the kernel created (it carries the
 *  identity stamped at creation), which the kernel enters through its role's
 *  entry point, or an anonymous one assembled in code exposing `invoke()`. */
function isDispatchable(value: unknown): value is ResourceInstance {
  if (value === null || typeof value !== "object") return false;
  return getRefIdentity(value) !== undefined || typeof (value as Partial<Invocable>).invoke === "function";
}
