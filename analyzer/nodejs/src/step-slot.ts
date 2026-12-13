/**
 * "Does this array hold steps, and where does a step keep what the analyzer
 * reads?" — one accessor, the `ref-slot.ts` / `zone-slot.ts` precedent.
 *
 * TWO SPELLINGS, one answer. A kind declares a step body by pointing its items
 * at the shared grammar (`$ref: "telo://manifest#/$defs/Step"`), which fragment
 * expansion stamps `x-telo-fragment: Step`, or by offering the invoke step as a
 * branch of its items' union (a boot list: `anyOf: [..., { $ref: …/InvokeStep }]`,
 * stamped `x-telo-fragment: InvokeStep`); the field names are then constants
 * of that grammar and nothing states them. Before the fragment existed the shape
 * was each kind's own, so the kind had to say where its dispatch ref, output
 * type and pure-value fields lived — `x-telo-step-context`. That annotation
 * stays READ, permanently: published artifacts carry it and no migration entry
 * can synthesize a `$ref` (the patch vocabulary writes scalars), so it has the
 * standing of the legacy `x-telo-ref` string form.
 *
 * The annotation WINS where both are present. A kind that spells its own shape
 * is describing its own manifest, and a stamp says only which grammar the items
 * point at.
 *
 * Browser-safe: no Node built-ins.
 */

import { resolveLocalRef } from "./manifest-navigation.js";
import { manifestFragmentOf } from "./manifest-schemas.js";

/** The name a step-bearing array's items carry once expanded. */
export const STEP_FRAGMENT = "Step";

/** The name an invoke-step branch of a step-bearing array's items carries. */
export const INVOKE_STEP_FRAGMENT = "InvokeStep";

/** Where a step keeps what the analyzer reads. */
export interface StepSlot {
  /** Field on a step naming the resource to dispatch. */
  invoke: string;
  /** Field on the INVOKED resource's manifest that narrows its result type.
   *  Absent for a composer that allows no per-instance narrowing. */
  outputType?: string;
  /** Field that produces a result without dispatching. Only a grammar with pure
   *  steps has one. */
  value?: string;
  /** Field naming each step, where the grammar requires every authored step
   *  to carry a name. */
  name?: string;
}

/** The shared grammar's own field names — constants, since the shape is no
 *  longer the kind's to choose. */
const STEP_FRAGMENT_SLOT: StepSlot = { invoke: "invoke", outputType: "outputType", value: "value", name: "name" };

/** The invoke step's — a grammar with no pure steps. */
const INVOKE_STEP_SLOT: StepSlot = { invoke: "invoke", outputType: "outputType" };

/** The step slot an array property declares, or undefined when it holds no
 *  steps. `fieldSchema` is the ARRAY's schema — the stamp sits on its `items`. */
export function readStepSlot(fieldSchema: unknown): StepSlot | undefined {
  if (!fieldSchema || typeof fieldSchema !== "object") return undefined;
  const declared = (fieldSchema as Record<string, unknown>)["x-telo-step-context"];
  if (declared && typeof declared === "object") {
    const { invoke, outputType, value } = declared as Record<string, unknown>;
    if (typeof invoke !== "string" || invoke.length === 0) return undefined;
    return {
      invoke,
      ...(typeof outputType === "string" ? { outputType } : {}),
      ...(typeof value === "string" ? { value } : {}),
    };
  }
  return sharedGrammarSlotOf(fieldSchema);
}

/** The slot of a step body of the SHARED grammar — items stamped `Step`, or a
 *  union with an invoke-step branch — never the legacy annotation's. */
function sharedGrammarSlotOf(fieldSchema: unknown): StepSlot | undefined {
  if (!fieldSchema || typeof fieldSchema !== "object") return undefined;
  const items = (fieldSchema as Record<string, unknown>).items;
  if (manifestFragmentOf(items) === STEP_FRAGMENT) return STEP_FRAGMENT_SLOT;
  if (!items || typeof items !== "object" || Array.isArray(items)) return undefined;
  const union = items as Record<string, unknown>;
  const offersInvokeStep = (["anyOf", "oneOf"] as const).some(
    (key) => Array.isArray(union[key]) && (union[key] as unknown[]).some((branch) => manifestFragmentOf(branch) === INVOKE_STEP_FRAGMENT),
  );
  return offersInvokeStep ? INVOKE_STEP_SLOT : undefined;
}

/** True when the property holds a step body. */
export function isStepSlot(fieldSchema: unknown): boolean {
  return readStepSlot(fieldSchema) !== undefined;
}

/** True when the property holds a step body of the shared grammar, whose own
 *  fragments decide what is evaluated beneath it. The legacy annotation is a
 *  region over its whole subtree instead, so it is none. */
export function isSharedStepBody(fieldSchema: unknown): boolean {
  if (!fieldSchema || typeof fieldSchema !== "object") return false;
  if ((fieldSchema as Record<string, unknown>)["x-telo-step-context"] !== undefined) return false;
  return sharedGrammarSlotOf(fieldSchema) !== undefined;
}

/** The invoke-step branch of a shared-grammar step list's items — the branch
 *  stamped `InvokeStep` — whose reference slots are what a new step dispatches
 *  through. `fieldSchema` is the ARRAY's schema, `root` the kind schema its
 *  local references resolve in. */
export function invokeStepBranchOf(
  fieldSchema: unknown,
  root: Record<string, any>,
): Record<string, any> | undefined {
  if (!isSharedStepBody(fieldSchema)) return undefined;
  const items = resolveLocalRef((fieldSchema as Record<string, any>).items, root);
  if (!items) return undefined;
  if (manifestFragmentOf(items) === INVOKE_STEP_FRAGMENT) return items;
  for (const key of ["oneOf", "anyOf"] as const) {
    if (!Array.isArray(items[key])) continue;
    for (const raw of items[key] as unknown[]) {
      const branch = resolveLocalRef(raw as Record<string, any>, root);
      if (manifestFragmentOf(branch) === INVOKE_STEP_FRAGMENT) return branch;
    }
  }
  return undefined;
}

/** The first `step<N>` no name in `taken` holds — the name a new step of a
 *  grammar that names its steps is written with. */
export function freshStepName(taken: ReadonlySet<string>): string {
  for (let i = taken.size + 1; ; i++) {
    const name = `step${i}`;
    if (!taken.has(name)) return name;
  }
}
