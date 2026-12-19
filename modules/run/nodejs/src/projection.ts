import {
  InvokeError,
  StepEngine,
  baseStepPath,
  decideValue,
  stepPath,
  turnStepPath,
  type InvokeContext,
  type ResourceContext,
  type Step,
} from "@telorun/sdk";
import { type CatchEntry, withCatches } from "./catches.js";
import { mapConcurrent, resolveConcurrency } from "./concurrency.js";

interface RunProjectionManifest {
  metadata: Record<string, string | number | boolean>;
  collection: unknown;
  concurrency?: unknown;
  inputs?: Record<string, unknown>;
  outputs?: unknown;
  catches?: CatchEntry[];
  steps: Step[];
}

/** Runs its `steps` body once per element of `collection` and collects each
 *  element's `outputs` (raw step map when `outputs` is omitted) into an array,
 *  preserving input order even under concurrency. Adds `item` / `index` /
 *  `items` to the body's CEL scope; `index` crosses as a BigInt — see the note
 *  in `loop.ts`. */
class RunProjection {
  private readonly engine: StepEngine;

  constructor(
    private readonly ctx: ResourceContext,
    private readonly resource: RunProjectionManifest,
  ) {
    this.engine = new StepEngine(ctx, { kind: "Projection", resourceName: String(resource.metadata.name) });
  }

  async init(): Promise<void> {
    this.engine.resolveInvokes(this.resource.steps);
  }

  /**
   * The invocation this run belongs to, forwarded to the step leaf: without it a
   * retry backoff has no cancellation token, since the kernel's dispatch gate
   * cannot see a wait spent inside the leaf.
   */
  async invoke(
    inputs: Record<string, unknown>,
    invokeCtx?: InvokeContext,
  ): Promise<unknown> {
    return this.execute(inputs ?? {}, invokeCtx);
  }

  private async execute(
    inputs: Record<string, unknown>,
    invokeCtx?: InvokeContext,
  ): Promise<unknown> {
    return withCatches(
      this.ctx,
      this.resource.catches,
      inputs,
      String(this.resource.metadata.name),
      async () => {
        // Journaled for the reason `Run.Iteration`'s collection is: re-derived on
        // a resume, element N can name a different item while the journal hands
        // its turn the result recorded for the old one.
        const items = await decideValue(
          this.ctx,
          invokeCtx,
          stepPath(baseStepPath(invokeCtx), "collection"),
          "collection",
          () => this.ctx.expandValue(this.resource.collection, { inputs }),
        );
        if (!Array.isArray(items)) {
          throw new InvokeError(
            "INVALID_COLLECTION",
            `Run.Projection "${this.resource.metadata.name}": collection did not resolve to an array`,
            { value: items },
          );
        }
        const concurrency = resolveConcurrency(
          this.ctx,
          this.resource.concurrency,
          inputs,
          `Run.Projection "${this.resource.metadata.name}"`,
        );
        return mapConcurrent(items, concurrency, async (item, index) => {
          const steps: Record<string, unknown> = {};
          const celIndex = BigInt(index);
          // Per-element prefix — see `Run.Iteration`: one prefix shared across
          // elements makes a durable replay skip every element but the first.
          await this.engine.executeSteps(
            this.resource.steps,
            steps,
            undefined,
            {
              inputs,
              item,
              index: celIndex,
              items,
            },
            invokeCtx,
            turnStepPath(invokeCtx, index),
            "/steps",
          );
          if (this.resource.outputs !== undefined) {
            return this.ctx.expandValue(this.resource.outputs, {
              steps,
              item,
              index: celIndex,
              items,
              inputs,
            });
          }
          return steps;
        });
      },
    );
  }
}

export function register(): void {}

export async function create(
  resource: RunProjectionManifest,
  ctx: ResourceContext,
): Promise<RunProjection> {
  return new RunProjection(ctx, resource);
}
