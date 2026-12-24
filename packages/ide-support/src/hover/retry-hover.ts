import { retryForSites, type AnalysisRegistry, type AstDocument, type AstMap } from "@telorun/analyzer";
import { readRefScalar } from "../repeats/for-each.js";
import { docIdentity } from "../doc-identity.js";
import { scalarString } from "../completions/resolve-node.js";

/** The kind a step's `invoke:` calls: written inline, or named by a `!ref` to a
 *  resource of this manifest. A name through an import alias is another module's
 *  and is not resolved here. */
function kindAt(holder: AstMap, field: string, text: string, docs: AstDocument[]): string | undefined {
  const invoke = holder.entries.find((pair) => scalarString(pair.key) === field)?.value;
  if (invoke?.kind === "map") {
    return scalarString(invoke.entries.find((pair) => scalarString(pair.key) === "kind")?.value);
  }
  if (invoke?.kind !== "scalar") return undefined;
  const ref = readRefScalar(invoke, text);
  if (!ref || ref.alias !== undefined) return undefined;
  return docs.map(docIdentity).find((identity) => identity.name === ref.name)?.kind;
}

/**
 * Hover on a step's `retry` key: the codes the retry re-attempts for the call
 * the step makes, when its kind marks any. Read from the analyzer's effective
 * kind, so a kind that declares no hazard, or marks nothing, says nothing here.
 */
export function retryHover(
  step: AstMap | undefined,
  text: string,
  docs: AstDocument[],
  registry: AnalysisRegistry | undefined,
): string | undefined {
  if (!step || !registry) return undefined;
  const kind = kindAt(step, "invoke", text, docs);
  return kind ? repeatedAfter(kind, registry, "A retry re-attempts it") : undefined;
}

function repeatedAfter(kind: string, registry: AnalysisRegistry, subject: string): string | undefined {
  const codes = [...(registry.effectiveKind(kind)?.retryableCodes ?? [])];
  if (codes.length === 0) return undefined;
  return [
    `\`${kind}\` is not safe to repeat. ${subject} only after: ${codes.map((code) => `\`${code}\``).join(", ")}.`,
    "",
    "Any other failure ends the retry and is raised unchanged, unless the call carries a stable key or a safe value, which repeats every failure.",
  ].join("\n");
}

/**
 * Hover on a resource's own retry policy field, when its kind ties the policy
 * to a slot (`x-telo-retry-for`) and honours the marks: the codes it re-attempts
 * for the slot's target. A target that is not itself marked says nothing here,
 * even where it holds marked calls: only the target's own codes are read.
 */
export function policyHover(
  resource: AstMap | undefined,
  resourceKind: string | undefined,
  field: string,
  text: string,
  docs: AstDocument[],
  registry: AnalysisRegistry | undefined,
): string | undefined {
  if (!resource || !resourceKind || !registry) return undefined;
  const site = retryForSites(registry.effectiveKind(resourceKind)?.schema).find((s) => s.field === field);
  const honors = site?.retryFor.honorsRetryable;
  if (!site || !honors) return undefined;
  // `unless` withdraws the promise where that field is written.
  if (honors.unless && resource.entries.some((pair) => scalarString(pair.key) === honors.unless)) return undefined;
  const kind = kindAt(resource, site.retryFor.slot.slice(1), text, docs);
  return kind ? repeatedAfter(kind, registry, `This policy re-attempts \`${site.retryFor.slot.slice(1)}\``) : undefined;
}
