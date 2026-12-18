import {
  deriveContext,
  executeInvokeStep,
  getRefIdentity,
  predicateResult,
  type BootTarget,
  type InlineInvokeTarget,
  type InvokeContext,
  type InvokeStep,
  type InvokeStepContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { isResolvedReference } from "@telorun/analyzer";
import type { EvaluationContext } from "./evaluation-context.js";
import type { DispatchCaller } from "./failure-location.js";
import { recordDispatchExit } from "./failure-trace.js";

/** A boot entry whose ref slot Phase-5 injection already replaced with the live
 *  instance. Distinguished from a structural `{kind, name}` ref by its `run()`. */
function isRunnableInstance(value: unknown): value is ResourceInstance {
  return !!value && typeof value === "object" && typeof (value as { run?: unknown }).run === "function";
}

/** Cycle-safe serialization for diagnostics: a live instance may be cyclic. */
function safeStringify(value: unknown): string {
  const seen = new WeakSet<object>();
  return JSON.stringify(value, (_key, val) => {
    if (val && typeof val === "object") {
      if (seen.has(val)) return "[Circular]";
      seen.add(val);
    }
    return val;
  });
}

/**
 * Starts boot entries in order through `context`'s run path — an Application's
 * `targets:` and a `Telo.Target`'s, one grammar. An instance is started at most
 * once per kernel: an entry reaching one already started (its `run()` pending
 * or returned) continues without running it again. An inline invoke step is a
 * call, never a start, so it dispatches every time. A failing entry stops the
 * ones after it.
 */
export async function startBootEntries(
  context: EvaluationContext,
  entries: readonly BootTarget[],
  caller: DispatchCaller,
  ctx: InvokeContext,
): Promise<void> {
  const steps: Record<string, unknown> = {};
  // The run's own context, carrying only the per-dispatch place of the inputs
  // the leaf sends.
  const dispatchCtx = (sent: InvokeContext | undefined): InvokeContext =>
    sent?.inputsAt === undefined && sent?.calledAt === undefined
      ? ctx
      : deriveContext(ctx, {
          ...(sent.inputsAt === undefined ? {} : { inputsAt: sent.inputsAt }),
          ...(sent.calledAt === undefined ? {} : { calledAt: sent.calledAt }),
        });
  const stepCtx: InvokeStepContext = {
    expandValue: (value, scope) => context.expandWith(value, scope),
    invoke: (kind, name, inputs, options?: { ctx?: InvokeContext }) =>
      context.invoke(kind, name, inputs, dispatchCtx(options?.ctx), caller),
    invokeResolved: (kind, name, instance, inputs, sent) =>
      context.invokeResolved(kind, name, instance, inputs, dispatchCtx(sent), caller),
    resolveImportedInstance: (alias, name) => context.resolveImportedInstance(alias, name),
    clock: context.clock.shifted,
  };
  // A pre-resolved entry goes through the instrumented chokepoint, labelled by
  // the `!ref` identity the kernel stamped at injection.
  const startResolved = async (inst: ResourceInstance, kind: string, name: string) => {
    if (context.hasStarted(inst)) return;
    await context.runResolved(kind, name, inst, ctx);
  };
  const startNamed = async (name: string) => {
    const inst = context.resourceInstances.get(name)?.instance;
    if (inst && context.hasStarted(inst)) return;
    await context.run(name, ctx);
  };
  const startImported = async (alias: string, name: string) => {
    const inst = context.resolveImportedInstance(alias, name);
    if (!inst || typeof inst.run !== "function") {
      throw new Error(`Boot target '${alias}.${name}' is not a runnable exported instance`);
    }
    await startResolved(inst, getRefIdentity(inst as object)?.kind ?? "", name);
  };
  const startInstance = (inst: ResourceInstance, fallbackName: string) => {
    const id = getRefIdentity(inst as object);
    return startResolved(inst, id?.kind ?? "", id?.name ?? fallbackName);
  };

  for (let i = 0; i < entries.length; i++) {
    // An entry dispatched through the invoke chokepoint is framed there, as a
    // caller; a started entry is framed here, at its place in `targets:`.
    let dispatched = false;
    try {
      const target = entries[i]!;
      if (typeof target === "string") {
        await startNamed(target);
        continue;
      }
      // A bare `!ref` is injected as the live instance, which for a
      // `Telo.Sequence` exposes both `run()` and `invoke()`: only a structural
      // `{ invoke: <ref>, inputs }` spec (no `run`) is an inline invoke step.
      if (!isRunnableInstance(target) && "invoke" in target && target.invoke !== undefined) {
        // Spread, so every field the dispatch-site shape carries is forwarded.
        const step: InvokeStep = {
          ...(target as InlineInvokeTarget),
          name: target.name ?? `Target${i}`,
          invoke: target.invoke,
        };
        dispatched = true;
        await executeInvokeStep(step, stepCtx, {
          steps,
          invokeCtx: ctx,
          site: `targets[${i}]`,
          inputsAt: `/targets/${i}/inputs`,
          calledAt: `/targets/${i}`,
        });
        continue;
      }
      if ("ref" in target && target.ref != null) {
        if (
          target.when === undefined ||
          predicateResult(context.expandWith(target.when, { steps }), `targets[${i}].when`)
        ) {
          const ref = target.ref as unknown;
          if (isRunnableInstance(ref)) {
            await startInstance(ref, `target[${i}]`);
          } else {
            const r = ref && typeof ref === "object" ? (ref as { name: string; alias?: string }) : undefined;
            if (r && typeof r.alias === "string" && r.alias !== "Self") await startImported(r.alias, r.name);
            else await startNamed(typeof ref === "string" ? ref : r!.name);
          }
        }
        continue;
      }
      // Phase-5 injection resolves a bare `!ref` into the live instance before
      // boot; the structural ref forms remain when injection left them in place.
      if (isRunnableInstance(target)) {
        await startInstance(target, `target[${i}]`);
        continue;
      }
      const bare = isResolvedReference(target) ? target : undefined;
      if (bare && bare.alias !== undefined && bare.alias !== "Self") {
        await startImported(bare.alias, bare.name);
        continue;
      }
      if (bare) {
        await startNamed(bare.name);
        continue;
      }
      throw new Error(`Unrecognized target shape at index ${i}: ${safeStringify(target)}`);
    } catch (err) {
      if (!dispatched) {
        recordDispatchExit(err, () => context.failureGraph?.(), undefined, caller, `/targets/${i}`, (identity) =>
          context.moduleNameOf(identity),
        );
      }
      throw err;
    }
  }
}
