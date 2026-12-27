import { RuntimeError, type ResourceDefinition, type ResourceManifest } from "@telorun/sdk";
import { MAPPING_ROOT, mappingPlaceOf } from "@telorun/analyzer";
import { recordKindScope } from "./controllers/resource-definition/declaring-context.js";
import { createTemplateController } from "./controllers/resource-definition/resource-template-controller.js";
import { executeReturnedChain } from "./effect-scope.js";
import type { EvaluationContext } from "./evaluation-context.js";
import type { ModuleContext } from "./module-context.js";
import type { ResourceContextImpl } from "./resource-context.js";
import { bodiesOf, recordMappedConsumer, type MappedConsumer } from "./template-body-contexts.js";
import { recordTextProvenance, textProvenanceOf } from "./text-records.js";

/**
 * What `mapper`'s `base:` writes inline, created and initialized for one
 * instance of the kind: the entries normalization drew out of the mapping
 * (`holdsMappingResources`), read as a template body's are — in the module that
 * wrote the mapping, over the instance's own `self` — in a context of their own.
 * They are live before the configuration holding them is created, and go when
 * that context is torn down, which a failure here does.
 */
export async function createMappedDeclarations(
  mapper: ResourceDefinition,
  /** The declared configuration, its references live, and the module spelling its kind. */
  self: Record<string, unknown>,
  spelledIn: ModuleContext,
  declared: ResourceManifest,
  ctx: ResourceContextImpl,
  consumer: Omit<MappedConsumer, "mapper">,
): Promise<EvaluationContext> {
  recordKindScope(self, spelledIn);
  const provenance = textProvenanceOf(declared);
  if (provenance) recordTextProvenance(self, provenance);
  const written = (mapper as { resources?: unknown[] }).resources!.filter((entry) => mappingPlaceOf(entry) !== MAPPING_ROOT);
  const definition = { ...mapper, resources: written } as Parameters<typeof createTemplateController>[0];
  const entries = await createTemplateController(definition, ctx).create!(self as unknown as ResourceManifest, ctx);
  const [body] = bodiesOf(entries) as unknown as EvaluationContext[];
  recordMappedConsumer(body!, { ...consumer, mapper });
  try {
    await executeReturnedChain(await entries!.init!(ctx), ctx.effects);
  } catch (error) {
    await undoMappedDeclarations([body!], error);
    throw error;
  }
  return body!;
}

/** Tear down what was created for a configuration that `failure` — or a
 *  creation deferred to a later pass — leaves without a resource. */
export async function undoMappedDeclarations(bodies: readonly EvaluationContext[], failure?: unknown): Promise<void> {
  const refused: unknown[] = [];
  for (const body of [...bodies].reverse()) await body.teardownResources().catch((error) => refused.push(error));
  if (refused.length === 0) return;
  const text = (error: unknown) => (error instanceof Error ? error.message : String(error));
  throw new RuntimeError(
    "ERR_EFFECT_RECOVERY_FAILED",
    `what a 'base:' mapping declares could not be torn down: ${refused.map(text).join("; ")}`,
    [...(failure === undefined ? [] : [failure]), ...refused].map((error) => ({ severity: "error" as const, message: text(error) })),
  );
}
