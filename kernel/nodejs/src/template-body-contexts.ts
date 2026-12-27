import type { EvaluationContext, ResourceDefinition, ResourceManifest } from "@telorun/sdk";

/**
 * A template instance ↔ the child context its body's `resources:` entries are
 * registered in. The child hangs off the DEFINING module's context, so nothing
 * on the consumer's side leads to it; the co-referrer index reads the body's
 * entries through this record as declarations of the instance's own module,
 * and a prepared declaration finds its caller's consumer through it.
 *
 * Weak in both directions.
 */
const bodies = new WeakMap<object, EvaluationContext>();
const instances = new WeakMap<object, object>();

export function recordTemplateBody(instance: object, body: EvaluationContext): void {
  bodies.set(instance, body);
  instances.set(body, instance);
}

/** The contexts holding what was declared for `instance` alone: its template
 *  body's entries, and what each `base:` mapping of its kind writes inline. */
export function bodiesOf(instance: unknown): readonly EvaluationContext[] {
  if (!instance || typeof instance !== "object") return [];
  const own = bodies.get(instance);
  const mapped = mappedBodies.get(instance) ?? [];
  return own ? [own, ...mapped] : mapped;
}

/** The template instance whose body `context` is, if it is one. */
export function templateInstanceOf(context: unknown): object | undefined {
  return context && typeof context === "object" ? instances.get(context) : undefined;
}

/** The resource a `base:` mapping's own declarations are created for: they
 *  exist before its instance does. */
export interface MappedConsumer {
  /** The definition whose `base:` writes them. */
  readonly mapper: ResourceDefinition;
  readonly declaration: ResourceManifest;
  readonly context: EvaluationContext;
}

const mappedBodies = new WeakMap<object, readonly EvaluationContext[]>();
const mappedConsumers = new WeakMap<object, MappedConsumer>();

export function recordMappedConsumer(body: EvaluationContext, consumer: MappedConsumer): void {
  mappedConsumers.set(body, consumer);
}

export function mappedConsumerOf(context: object): MappedConsumer | undefined {
  return mappedConsumers.get(context);
}

export function recordMappedBodies(instance: object, held: readonly EvaluationContext[]): void {
  if (held.length > 0) mappedBodies.set(instance, held);
}
