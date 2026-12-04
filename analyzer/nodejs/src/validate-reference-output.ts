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
import type { DeclarationRequests } from "./declaration-requests.js";
import type { ResourceManifest } from "@telorun/sdk";
import type { ResourceDefinition } from "@telorun/sdk";
import type { DefinitionRegistry } from "./definition-registry.js";
import type { AliasResolver } from "./alias-resolver.js";
import {
  analyzerContractScope,
  resolveContract,
  type ContractScope,
} from "./invocation-contract.js";
import type { ReachSite } from "./reference-reach.js";
import type { RefSlot } from "./ref-slot.js";
import { checkSchemaCompatibility } from "./schema-compat.js";
import { valueDerivedContract } from "./value-derived-contract.js";
import { callSiteContext, type CallScopes } from "./validate-step-inputs.js";
import { isResolvedReference } from "./resolved-reference.js";
import { outputToRefusal } from "./output-to-slot.js";
import { enclosingKeys, placeAt } from "./read-place.js";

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
  defs: DefinitionRegistry,
): Record<string, any> | undefined {
  return (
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

/**
 * Why a target producing `produced` cannot fill `slot`: one line per definite
 * mismatch against the slot's `outputType`, empty when it can — or when the
 * slot asks nothing of the result, or the target declares no output. The one
 * verdict `telo check` and every editor affordance share.
 */
export function referenceOutputRefusal(
  slot: RefSlot,
  produced: Record<string, any> | undefined,
  defs: DefinitionRegistry,
): string[] {
  if (!slot.outputType || !produced) return [];
  const { compatible, issues } = checkSchemaCompatibility(
    produced,
    slot.outputType,
    (id) => defs.schemaForId(id),
    OUTPUT_ROLES,
  );
  return compatible ? [] : issues;
}

export interface ReferenceOutputIssue {
  /** Concrete path of the reference slot. */
  path: string;
  message: string;
}

/** How a target is named in a message: its declared name, or its kind alone
 *  when inline extraction generated the name. */
export function targetLabel(target: Record<string, any>): string {
  const metadata = target.metadata as { name?: string; xTeloOrigin?: unknown } | undefined;
  if (metadata?.xTeloOrigin !== undefined || typeof metadata?.name !== "string") {
    return `the inline ${String(target.kind)}`;
  }
  return `${String(target.kind)} '${metadata.name}'`;
}

export function collectReferenceOutputIssues(
  manifest: Record<string, any>,
  sites: readonly ReachSite[],
  types: DeclarationRequests,
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  scopes: CallScopes,
): ReferenceOutputIssue[] {
  const ctx = callSiteContext(manifest, types, defs, aliases, scopes);
  return sites.flatMap((site) => referenceOutputIssuesAt(manifest, site, types, defs, aliases, scopes, ctx.resolveTarget));
}

/** {@link collectReferenceOutputIssues} for one site of `manifest`, its target
 *  resolved by `resolveTarget` as written at the site. */
export function referenceOutputIssuesAt(
  manifest: Record<string, any>,
  site: ReachSite,
  types: DeclarationRequests,
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  scopes: CallScopes,
  resolveTarget: (reference: Record<string, any>, path?: string) => Record<string, any> | undefined,
): ReferenceOutputIssue[] {
  const out: ReferenceOutputIssue[] = [];
  const contractScope = analyzerContractScope(defs, aliases, scopes, types);
  const readingModule = (manifest.metadata as { module?: string } | undefined)?.module;
  const ref = site.data;
  if (!ref || typeof ref !== "object" || Array.isArray(ref)) return out;
  const reference = ref as Record<string, any>;
  if (typeof reference.kind !== "string") return out;
  const reported = new Set<string>();
  for (const { slot } of site.refs) {
    if (!slot.outputType) continue;
    const target = isResolvedReference(reference) ? resolveTarget(reference, site.path) : reference;
    if (!target) continue;
    const definition = contractScope.resolveIn(reference.kind, readingModule);
    const issues = referenceOutputRefusal(
      slot,
      producedOutputContract(target, definition, contractScope, defs),
      defs,
    );
    if (issues.length === 0) continue;
    const message =
      `${targetLabel(target)} does not return what this slot reads from it. The slot requires ` +
      `an output of ${JSON.stringify(slot.outputType)}; its declared output contract disagrees: ` +
      `${issues.join("; ")}.`;
    if (reported.has(message)) continue;
    reported.add(message);
    out.push({ path: site.path, message });
  }
  return out;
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
  defs: DefinitionRegistry,
  aliases: AliasResolver,
  scopes: CallScopes,
  resolveTarget: (reference: Record<string, any>, path?: string) => Record<string, any> | undefined,
): ReferenceOutputIssue[] {
  const out: ReferenceOutputIssue[] = [];
  const source = site.data;
  if (!isResolvedReference(source) || !isResolvedReference(sibling)) return out;
  const contractScope = analyzerContractScope(defs, aliases, scopes, types);
  const readingModule = (manifest.metadata as { module?: string } | undefined)?.module;
  const sourceTarget = resolveTarget(source as Record<string, any>, site.path);
  const siblingTarget = resolveTarget(sibling as Record<string, any>, siblingPath);
  if (!sourceTarget || !siblingTarget) return out;
  const sourceDefinition = contractScope.resolveIn((source as Record<string, any>).kind, readingModule);
  const siblingDefinition = contractScope.resolveIn((sibling as Record<string, any>).kind, readingModule);
  const produced = producedOutputContract(sourceTarget, sourceDefinition, contractScope, defs);
  const consumed = resolveContract("inputType", siblingTarget, siblingDefinition, contractScope)?.schema;
  const reported = new Set<string>();
  for (const { slot } of site.refs) {
    if (!slot.outputTo) continue;
    const issues = outputToRefusal(produced, consumed, slot.outputTo, (id) => defs.schemaForId(id));
    if (issues.length === 0) continue;
    const at = slot.outputTo.from !== undefined ? ` at '${slot.outputTo.from}'` : "";
    const message =
      `${targetLabel(sourceTarget)} produces${at} what ${targetLabel(siblingTarget)} at '${siblingPath}' cannot take as ` +
      `its '${slot.outputTo.member}' input: ${issues.join("; ")}.`;
    if (reported.has(message)) continue;
    reported.add(message);
    out.push({ path: site.path, message });
  }
  return out;
}
