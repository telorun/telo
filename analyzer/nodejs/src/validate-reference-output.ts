/**
 * `REFERENCE_OUTPUT_MISMATCH` — a reference slot declaring `x-telo-ref`
 * `outputType:` names a target whose output contract cannot be that shape.
 *
 * A kind constraint says what a target IS, never what it RETURNS: a slot that
 * accepts `Telo.Executable` admits every sequence, and whether one returns the
 * shape the holder reads off it (a stream-concatenating kind pulls `output` from each
 * source) was known only when the holder dispatched it. The target's output
 * contract is resolved exactly as `steps.<name>.result` is typed — the target's
 * own `outputType`, then its kind's along `extends`, then the key set of a
 * value-derived `outputs:` map — and compared with the covariant comparator,
 * so only a DEFINITE mismatch reports and a target declaring no contract gives
 * no verdict (the holder's own runtime refusal stays the backstop there).
 *
 * Runs over the analyzed manifests after inline extraction, so an inline target
 * is checked like a named one; a generated name never reaches a message.
 *
 * Browser-safe: no Node built-ins.
 */
import { asking, declared, joinJudgements, type ComparisonVerdict, type ConditionJudge, type Judgement, type SchemaComparison } from "./schema-comparison.js";
import { judgedBy, judgeSchemaComparison } from "./schema-judge.js";
import { judgeWithoutShapes } from "./schema-validation.js";
import type { DeclarationRequests } from "./declaration-requests.js";
import type { ResourceManifest } from "@telorun/sdk";
import type { ResourceDefinition } from "@telorun/sdk";
import type { DefinitionRegistry, DefinitionLookup } from "./definition-registry.js";
import type { AliasResolver } from "./alias-resolver.js";
import {
  analyzerContractScope,
  resolveContract,
  unansweredSchema,
  type ContractScope,
} from "./invocation-contract.js";
import type { ReachSite } from "./reach-sites.js";
import type { RefOutputTo, RefSlot } from "./ref-slot.js";
import { valueDerivedContract } from "./value-derived-contract.js";
import { callSiteContext, type CallScopes } from "./validate-step-inputs.js";
import { isResolvedReference } from "./resolved-reference.js";
import { outputToComparison } from "./output-to-slot.js";
import { enclosingKeys, placeAt } from "./read-place.js";
import { printedKindOf } from "./kind-spelling.js";
import { isGeneratedDeclaration } from "./generated-name.js";

/**
 * What a target returns, resolved exactly as `steps.<name>.result` is typed:
 * the instance's own `outputType`, then its kind's along `extends`, then the
 * key set of a value-derived `outputs:` map. Undefined when none declares one —
 * an absence of a claim, which no check may read as a mismatch.
 */
export function producedOutputContract(
  target: Record<string, any> | undefined,
  definition: ResourceDefinition | undefined,
  scope: ContractScope,
  defs: DefinitionLookup,
): Record<string, any> | undefined {
  return (
    unansweredSchema(definition, scope.resolveDefinition) ??
    resolveContract("outputType", target, definition, scope)?.schema ??
    valueDerivedContract(
      target,
      defs.effectiveSchemaOf(definition) as Record<string, any> | undefined,
      "outputType",
    )
  );
}

/** Each mismatch is told from the slot's side: what the target's output lacks
 *  or holds against what this slot reads. */
const OUTPUT_ROLES = { source: "the target's output", target: "this slot" };

/** What a target producing `produced` is held to at `slot`: its output
 *  against the slot's `outputType` — none when the slot asks nothing of the
 *  result, or the target declares no output. */
export function referenceOutputComparison(slot: RefSlot, produced: Record<string, any> | undefined): SchemaComparison | undefined {
  if (!slot.outputType || !produced) return undefined;
  return { kind: "schema", source: { schema: produced }, target: { schema: slot.outputType }, roles: OUTPUT_ROLES };
}

/** A schema comparison's conflicts, each a definite mismatch. */
function issuesOfComparison(verdict: ComparisonVerdict): string[] {
  return verdict.verdict === "refuses" ? (verdict.conflicts ?? []).map((conflict) => conflict.message) : [];
}

/**
 * Why a target producing `produced` cannot fill `slot`: one line per definite
 * mismatch against the slot's `outputType`, empty when it can — or when the
 * slot asks nothing of the result, or the target declares no output. The one
 * verdict `telo check` and every editor affordance share.
 */
export function referenceOutputRefusal(
  slot: RefSlot,
  produced: Record<string, any> | undefined,
  defs: DefinitionLookup,
): string[] {
  const comparison = referenceOutputComparison(slot, produced);
  return comparison ? issuesOfComparison(judgeSchemaComparison(comparison, defs)) : [];
}

export interface ReferenceOutputIssue {
  /** Concrete path of the reference slot. */
  path: string;
  message: string;
}

/** How a target is named in a message: its declared name, or its kind alone
 *  when inline extraction generated the name. */
export function targetLabel(target: Record<string, any>): string {
  const metadata = target.metadata as { name?: string } | undefined;
  if (isGeneratedDeclaration(target) || typeof metadata?.name !== "string") {
    return `the inline ${printedKindOf(target)}`;
  }
  return `${printedKindOf(target)} '${metadata.name}'`;
}

export function collectReferenceOutputIssues(
  manifest: Record<string, any>,
  sites: readonly ReachSite[],
  types: DeclarationRequests,
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  scopes: CallScopes,
): ReferenceOutputIssue[] {
  const ctx = callSiteContext(manifest, types, defs, aliases, scopes, judgeWithoutShapes);
  return judgedBy(
    joinJudgements(sites.map((site) => referenceOutputIssuesAt(manifest, site, types, defs, aliases, scopes, judgeWithoutShapes, ctx.resolveTarget))),
    defs,
  ).flat();
}

/** {@link collectReferenceOutputIssues} for one site of `manifest`, its target
 *  resolved by `resolveTarget` as written at the site. */
export function referenceOutputIssuesAt(
  manifest: Record<string, any>,
  site: ReachSite,
  types: DeclarationRequests,
  defs: DefinitionLookup,
  aliases: AliasResolver,
  scopes: CallScopes,
  /** How a projected contract's conditional modifier default judges an entry. */
  conditions: ConditionJudge,
  resolveTarget: (reference: Record<string, any>, path?: string) => Record<string, any> | undefined,
): Judgement<ReferenceOutputIssue[]> {
  const contractScope = analyzerContractScope(defs, aliases, scopes, types, conditions);
  const readingModule = (manifest.metadata as { module?: string } | undefined)?.module;
  const ref = site.data;
  if (!ref || typeof ref !== "object" || Array.isArray(ref)) return [];
  const reference = ref as Record<string, any>;
  if (typeof reference.kind !== "string") return [];
  const compared: { target: Record<string, any>; slot: RefSlot; comparison: SchemaComparison }[] = [];
  for (const { slot } of site.refs) {
    if (!slot.outputType) continue;
    const target = isResolvedReference(reference) ? resolveTarget(reference, site.path) : reference;
    if (!target) continue;
    const definition = contractScope.resolveIn(reference.kind, readingModule);
    const comparison = referenceOutputComparison(slot, producedOutputContract(target, definition, contractScope, defs));
    if (comparison) compared.push({ target, slot, comparison });
  }
  return declared(
    compared.map((each) => each.comparison),
    (verdicts) => {
      const out: ReferenceOutputIssue[] = [];
      const reported = new Set<string>();
      compared.forEach(({ target, slot }, index) => {
        const issues = issuesOfComparison(verdicts[index]!);
        if (issues.length === 0) return;
        const message =
          `${targetLabel(target)} does not return what this slot reads from it. The slot requires ` +
          `an output of ${JSON.stringify(slot.outputType)}; its declared output contract disagrees: ` +
          `${issues.join("; ")}.`;
        if (reported.has(message)) return;
        reported.add(message);
        out.push({ path: site.path, message });
      });
      return out;
    },
  );
}

/** The keys of the sibling slot `outputTo` names from the slot at `keys`. */
export function outputToTargetKeys(keys: readonly (string | number)[], pointer: string): (string | number)[] {
  return [...placeAt(enclosingKeys(keys), pointer)];
}

/**
 * `x-telo-ref` `outputTo` at one site of `manifest`: the value at `from` in
 * the source's declared output (the whole output without one), null removed, against the member it fills of the input contract of
 * the target the sibling slot holds — one message per slot when they cannot
 * fit. `sibling` is the value the sibling slot holds; both references are
 * resolved by `resolveTarget` as written at their own places.
 */
export function outputToIssuesAt(
  manifest: Record<string, any>,
  site: ReachSite,
  sibling: unknown,
  siblingPath: string,
  types: DeclarationRequests,
  defs: DefinitionLookup,
  aliases: AliasResolver,
  scopes: CallScopes,
  /** How a projected contract's conditional modifier default judges an entry. */
  conditions: ConditionJudge,
  resolveTarget: (reference: Record<string, any>, path?: string) => Record<string, any> | undefined,
): Judgement<ReferenceOutputIssue[]> {
  const source = site.data;
  if (!isResolvedReference(source) || !isResolvedReference(sibling)) return [];
  const contractScope = analyzerContractScope(defs, aliases, scopes, types, conditions);
  const readingModule = (manifest.metadata as { module?: string } | undefined)?.module;
  const sourceTarget = resolveTarget(source as Record<string, any>, site.path);
  const siblingTarget = resolveTarget(sibling as Record<string, any>, siblingPath);
  if (!sourceTarget || !siblingTarget) return [];
  const sourceDefinition = contractScope.resolveIn((source as Record<string, any>).kind, readingModule);
  const siblingDefinition = contractScope.resolveIn((sibling as Record<string, any>).kind, readingModule);
  const produced = producedOutputContract(sourceTarget, sourceDefinition, contractScope, defs);
  const consumed = resolveContract("inputType", siblingTarget, siblingDefinition, contractScope)?.schema;
  // The input contract's root, and the output along `from`, are read across
  // the references naming them.
  return asking((ask) => {
    const compared: { outputTo: RefOutputTo; refusal?: string; comparison?: SchemaComparison }[] = [];
    for (const { slot } of site.refs) {
      if (!slot.outputTo) continue;
      const judged = outputToComparison(produced, consumed, slot.outputTo, ask.shape);
      if (judged) compared.push({ outputTo: slot.outputTo, ...judged });
    }
    const comparisons = compared.flatMap((each) => (each.comparison ? [each.comparison] : []));
    return declared(comparisons, (verdicts) => {
      const out: ReferenceOutputIssue[] = [];
      const reported = new Set<string>();
      let next = 0;
      for (const { outputTo, refusal, comparison } of compared) {
        const issues = comparison ? issuesOfComparison(verdicts[next++]!) : [refusal!];
        if (issues.length === 0) continue;
        const at = outputTo.from !== undefined ? ` at '${outputTo.from}'` : "";
        const message =
          `${targetLabel(sourceTarget)} produces${at} what ${targetLabel(siblingTarget)} at '${siblingPath}' cannot take as ` +
          `its '${outputTo.member}' input: ${issues.join("; ")}.`;
        if (reported.has(message)) continue;
        reported.add(message);
        out.push({ path: site.path, message });
      }
      return out;
    });
  });
}
