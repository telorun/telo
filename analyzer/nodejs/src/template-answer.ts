/**
 * What a template definition hands on unchanged between its caller and the
 * entry its `invoke:` / `provide:` dispatches to: with no `result:` that entry's
 * answer, and with no `inputs:` beside an `invoke:` the caller's own inputs. Each
 * is held to the contract the kernel validates it against — the answer to the
 * kind's output contract (`ERR_OUTPUT_INVALID`), the inputs, which the kind's
 * input contract admitted, to the entry's (`ERR_INPUT_INVALID`).
 *
 * A conflict between the two contracts refuses, whatever one call passes. An
 * answer conflicts by a member the kind requires that the entry's contract,
 * naming others, does not; by one the entry always carries that the kind does not
 * allow; or by a type both state differently. One the entry only may carry is
 * left to the call. The kind's input contract promises its callers every value it
 * admits, so an optional member conflicts as well, and so does one the entry
 * requires that a caller may leave out. Where either side declares no contract
 * there is no verdict: a kind naming no inputs promises none, and whatever its
 * caller passes is refused, if at all, by the entry.
 *
 * Browser-safe. No Rust twin: the Rust analyzer has no template-target stage.
 */
import { dispatchedBodyEntry, type DerivedSlotContext, type DispatchedBodyEntry } from "./derived-slots.js";
import { resolveContract, type ContractDirection, type ResolvedContract } from "./invocation-contract.js";
import { recordingReads } from "./read-ledger.js";
import type { SchemaComparison } from "./schema-comparison.js";
import { REPRESENTATIVE_KEY } from "./template-definition-check.js";
import { producedOutputContract } from "./validate-reference-output.js";
import type { ResourceDefinition } from "@telorun/sdk";

export type AnsweringSlot = "invoke" | "provide";

export interface TemplateHandOver {
  /** What is handed on. */
  readonly of: "answer" | "inputs";
  /** The entry dispatched to: its kind as written, and its name. */
  readonly kind: string;
  readonly name: string;
  /** The kind's own side of the hand-over. */
  readonly contract: ResolvedContract;
  readonly comparison: SchemaComparison;
}

/** What `definition`'s `slot` hands on, each held to the contract it meets. Read
 *  for a finding alone, so the definition records no read of either contract. */
export function templateHandOversAt(
  definition: Record<string, any>,
  slot: AnsweringSlot,
  ctx: DerivedSlotContext,
): TemplateHandOver[] {
  return recordingReads(undefined, () =>
    [answerAt(definition, slot, ctx), slot === "invoke" ? inputsAt(definition, ctx) : undefined].filter((each) => each !== undefined),
  );
}

const written = (value: unknown): boolean => value !== undefined && value !== null;

/** Whether only a consumer decides the entry's own `direction` contract, which
 *  replaces its kind's. */
function consumerDecides({ entry, definition, scope }: DispatchedBodyEntry, direction: ContractDirection): boolean {
  return written(entry?.[direction]) && resolveContract(direction, entry, definition, scope)?.origin !== "instance";
}

/** The answer handed on where no `result:` maps it. */
function answerAt(definition: Record<string, any>, slot: AnsweringSlot, ctx: DerivedSlotContext): TemplateHandOver | undefined {
  if (written(definition.result)) return undefined;
  const dispatched = dispatchedBodyEntry(definition, slot, "outputType", ctx);
  if (!dispatched || consumerDecides(dispatched, "outputType")) return undefined;
  const { kind, name, entry, scope } = dispatched;
  const produced = producedOutputContract(entry, dispatched.definition, scope, ctx.defs);
  // Which keys a repeat emits into the entry's value is the consumer's to decide.
  if (!produced || Object.hasOwn(produced.properties ?? {}, REPRESENTATIVE_KEY)) return undefined;
  const contract = resolveContract("outputType", undefined, definition as unknown as ResourceDefinition, scope);
  if (!contract) return undefined;
  return {
    of: "answer",
    kind,
    name,
    contract,
    comparison: {
      kind: "schema",
      source: { schema: produced },
      target: { schema: contract.schema },
      roles: { source: `the answer of '${name}'`, target: "the contract" },
      options: { targetFillsDefaults: true, targetRefusesUndeclared: true },
    },
  };
}

/** The caller's inputs an `invoke:` hands on where no `inputs:` is written. */
function inputsAt(definition: Record<string, any>, ctx: DerivedSlotContext): TemplateHandOver | undefined {
  if (written(definition.inputs)) return undefined;
  const dispatched = dispatchedBodyEntry(definition, "invoke", "inputType", ctx);
  if (!dispatched || consumerDecides(dispatched, "inputType")) return undefined;
  const { kind, name, entry, scope } = dispatched;
  const taken = resolveContract("inputType", entry, dispatched.definition, scope);
  const contract = resolveContract("inputType", undefined, definition as unknown as ResourceDefinition, scope);
  if (!taken || !contract) return undefined;
  return {
    of: "inputs",
    kind,
    name,
    contract,
    comparison: {
      kind: "schema",
      source: { schema: contract.schema },
      target: { schema: taken.schema },
      roles: { source: "what the kind takes", target: `'${name}'` },
      options: { targetFillsDefaults: true, targetRefusesUndeclared: true, everySourceValue: true },
    },
  };
}
