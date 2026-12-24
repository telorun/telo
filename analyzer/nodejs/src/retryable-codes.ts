/**
 * `throws.codes.<CODE>.retryable: true` — the single reader. It promises that
 * after this failure nothing took effect, so calling again is safe, and that it
 * may succeed. A retry re-attempts a call of a kind declaring `repeated`
 * (`x-telo-violates-zone`) after such a failure alone.
 *
 * Per code along `extends`: a code marked on an ancestor stays marked, whatever
 * `throws:` block replaces the ancestor's. The marks count on a kind whose chain
 * declares `repeated`, and on any other mean nothing: every failure of it is
 * repeated already. An abstract may mark its codes whatever its hazard, since an
 * implementation may declare one.
 *
 * Both halves read it: `telo check` reports `THROWS_RETRYABLE_INVALID`, the
 * kernel refuses the definition at registration and reads the effective set once
 * there ({@link retryableCodes}, `EffectiveKind.retryableCodes`). Browser-safe.
 */
import type { ResourceDefinition } from "@telorun/sdk";
import { ancestorChain, kindRole, type DefResolver } from "./extends-resolution.js";
import { throwsDeclarerName, type ThrowsBlock } from "./throws-ceiling.js";
import { kindViolations } from "./zone-slot.js";

/** The codes a definition's own `throws:` marks, in the order it lists them. */
function ownMarks(def: ResourceDefinition): string[] {
  const codes = (def as unknown as { throws?: ThrowsBlock }).throws?.codes ?? {};
  return Object.entries(codes).flatMap(([code, entry]) => ((entry as { retryable?: unknown } | null)?.retryable === true ? [code] : []));
}

/** The codes after which an instance of `def` proves that nothing took effect:
 *  every one marked along `extends`, nearest first; none on a chain that
 *  declares no `repeated`. */
export function retryableCodes(def: ResourceDefinition, resolveDef: DefResolver): readonly string[] {
  const marked = new Set([def, ...ancestorChain(def, resolveDef)].flatMap(ownMarks));
  return marked.size > 0 && kindViolations(def, resolveDef).repeated !== undefined ? [...marked] : [];
}

/** The codes `def` marks with no `repeated` on its chain; none for an abstract,
 *  or where the chain does not resolve and so says nothing. */
export function misplacedRetryableCodes(def: ResourceDefinition, resolveDef: DefResolver): readonly string[] {
  if (def.kind !== "Telo.Definition") return [];
  const marked = ownMarks(def);
  if (marked.length === 0 || kindRole(def, resolveDef) === undefined) return [];
  return kindViolations(def, resolveDef).repeated === undefined ? marked : [];
}

export function throwsRetryableInvalidMessage(def: ResourceDefinition, codes: readonly string[]): string {
  return (
    `${def.kind} '${def.metadata?.name}': marks ${codes.map((code) => `'${code}'`).join(", ")} \`retryable: true\`, ` +
    `but neither '${throwsDeclarerName(def)}' nor a kind it extends declares \`x-telo-violates-zone: { repeated: <reason> }\`, ` +
    `so a retry already repeats every failure of it. Declare the hazard where a repeated call may take effect twice, or remove the mark.`
  );
}
