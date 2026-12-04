import { pointerSegments, type DeclarationCrossing, type MappedReference } from "@telorun/analyzer";
import {
  RuntimeError,
  type EvaluationContext as IEvaluationContext,
  type PreparedDeclaration,
  type ResourceManifest,
} from "@telorun/sdk";
import { declarationScopeOf } from "./declaration-scope.js";
import { crossedDeclarationOf, crossReferences, type WrittenScope } from "./reference-crossing.js";
import { EvaluationContext } from "./evaluation-context.js";
import { outermostDeclarationOf } from "./instance-declaration.js";
import { templateInstanceOf } from "./template-body-contexts.js";

/**
 * `ctx.prepareDeclaration`'s runtime half: where the caller's declaration of
 * record is, how its reference mapping is read, and the handles a kernel holds
 * until each is released. The judgement and the evaluation are the kernel's
 * (`Kernel.prepareDeclaration`).
 */

/** The handles a kernel holds, each until it is released. */
export class PreparedDeclarations {
  private readonly live = new Set<PreparedDeclaration>();

  get size(): number {
    return this.live.size;
  }

  add(handle: PreparedDeclaration): void {
    this.live.add(handle);
  }

  delete(handle: PreparedDeclaration): void {
    this.live.delete(handle);
  }
}

/** One entry of the caller's mapping: where in the document, and the caller's
 *  pointer it is filled from. */
export interface ReferenceMapping {
  readonly at: readonly string[];
  readonly pointer: string;
}

/** The mapping, read; a malformed one refuses the call. */
export function readReferenceMapping(label: string, references: unknown): ReferenceMapping[] {
  if (references === undefined) return [];
  if (references === null || typeof references !== "object" || Array.isArray(references)) {
    throw new RuntimeError("ERR_INVALID_VALUE", `${label}: 'references' must be a map of JSON Pointers.`);
  }
  return Object.entries(references as Record<string, unknown>).map(([key, value]) => {
    const at = pointerSegments(key);
    if (at === undefined || at.length === 0) {
      throw new RuntimeError(
        "ERR_INVALID_VALUE",
        `${label}: reference key '${key}' is not a JSON Pointer to a place inside the document.`,
      );
    }
    if (typeof value !== "string" || !value.startsWith("/")) {
      throw new RuntimeError(
        "ERR_INVALID_VALUE",
        `${label}: reference '${key}' maps to ${JSON.stringify(value)}, which is not a JSON Pointer into this resource's declaration.`,
      );
    }
    return { at, pointer: value };
  });
}

/** The caller's declaration of record, as the load's crossing holds it, and
 *  the pointer to the caller inside it (a scope member is held by its holder). */
export interface CallerRecord {
  readonly start: ResourceManifest;
  readonly prefix: readonly string[];
}

/** Where a caller's declaration of record is, by the contexts its resource was
 *  created in: a scope run under its holder, a template body under the
 *  consumer, anything else in its module instance. */
export function callerRecord(
  crossing: DeclarationCrossing,
  context: IEvaluationContext,
  declaration: ResourceManifest,
  importPathOf: (context: IEvaluationContext) => readonly string[],
): CallerRecord | undefined {
  const name = declaration.metadata?.name;
  if (typeof name !== "string" || !(context instanceof EvaluationContext)) return undefined;
  if (context.scopeHolders.length > 0) {
    const holderName = context.scopeHolders[context.scopeHolders.length - 1]!;
    const field = context.scopeField;
    const holderContext = context.parent;
    const holder = holderContext instanceof EvaluationContext
      ? outermostDeclarationOf(holderContext.resourceInstances.get(holderName)?.instance)
      : undefined;
    if (!field || !holderContext || !holder) return undefined;
    const outer = callerRecord(crossing, holderContext, holder, importPathOf);
    if (!outer) return undefined;
    const members = valueAt(outer.start, [...outer.prefix, field]);
    const index = Array.isArray(members)
      ? members.findIndex((m) => (m as { metadata?: { name?: unknown } } | null)?.metadata?.name === name)
      : -1;
    return index < 0 ? undefined : { start: outer.start, prefix: [...outer.prefix, field, String(index)] };
  }
  const instance = templateInstanceOf(context);
  if (instance) {
    const consumer = outermostDeclarationOf(instance);
    const consumerContext = consumer ? declarationScopeOf(consumer) : undefined;
    if (!consumer || !(consumerContext instanceof EvaluationContext)) return undefined;
    const outer = callerRecord(crossing, consumerContext, consumer, importPathOf);
    if (!outer) return undefined;
    // A consumer held inside its record (a scope member) is a declaration of record itself.
    const held = outer.prefix.length > 0 ? valueAt(outer.start, outer.prefix) : outer.start;
    if (held === null || typeof held !== "object" || Array.isArray(held)) return undefined;
    const start = crossing.bodyEntry(held as ResourceManifest, [name]);
    return start ? { start, prefix: [] } : undefined;
  }
  const module = (declaration.metadata as { module?: unknown }).module;
  if (typeof module !== "string") return undefined;
  const importPath = importPathOf(context);
  const start = crossing.declarationBound({
    name,
    bound: { module, ...(importPath.length > 0 ? { importPath } : {}) },
  });
  return start ? { start, prefix: [] } : undefined;
}

/** Each mapped reference answered by the crossing from the caller's record. */
export function mappedReferences(
  label: string,
  kind: string,
  crossing: DeclarationCrossing,
  record: CallerRecord,
  mapping: readonly ReferenceMapping[],
): { at: readonly string[]; fill: MappedReference }[] {
  const prefix = record.prefix.map((key) => `/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");
  return mapping.map(({ at, pointer }) => {
    const answer = crossing.cross(record.start, prefix + pointer);
    if (answer.kind === "malformed") {
      throw new RuntimeError("ERR_INVALID_VALUE", `${label}: reference '${pointer}': ${answer.reason}.`);
    }
    if (answer.kind === "nothing") {
      return {
        at,
        fill: {
          unresolved: `'${pointer}' of ${kind} '${String(record.start.metadata?.name)}' reaches no declaration to fill this slot with.`,
        },
      };
    }
    return { at, fill: { reference: answer.reference } };
  });
}

/**
 * The declarations the stored document's call targets name, keyed by the
 * reference object each mapping placed: each crossed from the caller's own
 * declaration along its pointer and resolved where the reference reached was
 * written, as Phase-5 injection and the creation-time decoding resolve it.
 * Undefined for a pointer that reaches none.
 */
export function mappedTargets(
  mapping: readonly ReferenceMapping[],
  document: unknown,
  caller: { readonly declaration: ResourceManifest | undefined; readonly context: IEvaluationContext },
  readDeclaration: (declaration: ResourceManifest) => ResourceManifest,
): Map<object, ResourceManifest | undefined> {
  const targets = new Map<object, ResourceManifest | undefined>();
  const scope = caller.context as unknown as WrittenScope;
  for (const { at, pointer } of mapping) {
    const placed = valueAt(document, at);
    if (!placed || typeof placed !== "object") continue;
    const keys = pointerSegments(pointer);
    const crossed = keys ? crossReferences(caller.declaration, keys, scope, readDeclaration, caller.declaration) : undefined;
    targets.set(placed, crossed ? crossedDeclarationOf(crossed, scope) : undefined);
  }
  return targets;
}

/** The value at `keys` beneath `root`, undefined where nothing is. */
export function valueAt(root: unknown, keys: readonly string[]): unknown {
  let at = root;
  for (const key of keys) {
    if (Array.isArray(at)) at = at[Number(key)];
    else if (at && typeof at === "object") at = (at as Record<string, unknown>)[key];
    else return undefined;
  }
  return at;
}
