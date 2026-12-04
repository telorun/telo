import type { EvaluationContext } from "@telorun/sdk";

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

export function templateBodyOf(instance: unknown): EvaluationContext | undefined {
  return instance && typeof instance === "object" ? bodies.get(instance) : undefined;
}

/** The template instance whose body `context` is, if it is one. */
export function templateInstanceOf(context: unknown): object | undefined {
  return context && typeof context === "object" ? instances.get(context) : undefined;
}
