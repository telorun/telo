// A step's `invoke:`, which no reference reach holds: where one is written in a
// declaration, and what it may hold — a reference to a declared executable
// instance, or an inline declaration of one.

import type { ResourceManifest } from "@telorun/sdk";
import { isExpansionSentinel, isRefSentinel, isTaggedSentinel } from "@telorun/templating";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import type { AliasResolver } from "./alias-resolver.js";
import { isStandInDeclaration } from "./choice-expansion.js";
import type { DefinitionLookup } from "./definition-registry.js";
import { describeValue, writesNonTextKind } from "./document-kind-refusal.js";
import { messageLead } from "./declaration-label.js";
import { kindScopeOf, printedModuleName, quoteKind, quoteWrittenKind } from "./kind-spelling.js";
import { withQuotedPath } from "./quoted-place.js";
import { kindSatisfies, roleSlotMismatch } from "./reference-kind-check.js";
import { referenceSiteScopeOf } from "./reference-site-diagnostics.js";
import type { RelationDoor } from "./relation-sites.js";
import { isResolvedReference } from "./resolved-reference.js";
import { declaredScopes } from "./scope-declarations.js";
import { addressOf, importPathThrough, scopeSiteAtPath } from "./scoped-name-resolver.js";
import { resolveLocalRef, walkStepArray } from "./schema-walk.js";
import { readStepSlot } from "./step-slot.js";
import { parseKeys } from "./template-expansion.js";

const SOURCE = "telo-analyzer";

/** What a step's `invoke:` takes: the shared step grammar's slot kind. */
const STEP_INVOKE_KIND = "Telo.Executable";

/**
 * Where a step's `invoke:` is written in `holder` — step `invoke` references
 * (e.g. `Telo.Sequence` steps), each judged at its own relation site.
 *
 * A schema's reference reach stops at a step body — step `invoke` slots sit in
 * the shared step grammar, and reaching them would make Phase 5 inject live
 * instances there, breaking the invoke dispatch path (see
 * `reference-reach.ts`). A consequence is that the reference sites never hold
 * these slots, so a bad step invoke would pass `telo check` and only fail at
 * runtime. These sites cover exactly those slots, in two dimensions:
 *   - Existence: an `invoke: !ref <name>` that names a missing instance — or a
 *     *kind* instead of an exported instance (`!ref Acme.Stream`) — is a still-a-
 *     sentinel after Phase 2.5 resolution → `UNRESOLVED_REFERENCE` (runtime
 *     `ERR_RESOURCE_NOT_FOUND`).
 *   - Invokability: a resolved instance whose kind's `extends:` chain does not
 *     reach `Telo.Executable` → `REFERENCE_KIND_MISMATCH`, naming its role.
 *
 * Generic and topology-driven — it walks steps via the same step-slot
 * / `x-telo-topology-role` annotations `buildStepContextSchema` uses (through the
 * shared `walkStepArray`), so nested branches (then/else/do/catch/cases) are
 * covered and no `Telo.Sequence` field name is hardcoded.
 */
export function stepInvokePlaces(holder: Record<string, any>, defs: DefinitionLookup, aliases: AliasResolver): (string | number)[][] {
  if (typeof holder.kind !== "string") return [];
  const defSchema = defs.effectiveSchema(aliases.resolveKind(holder.kind) ?? holder.kind) as Record<string, any> | undefined;
  if (!defSchema?.properties) return [];
  const out: (string | number)[][] = [];
  for (const [fieldName, fieldSchema] of Object.entries(defSchema.properties as Record<string, any>)) {
    const invokeField = readStepSlot(fieldSchema)?.invoke;
    if (!invokeField) continue;
    const steps = holder[fieldName];
    if (!Array.isArray(steps)) continue;
    const stepItemSchema = resolveLocalRef(fieldSchema.items as Record<string, any> | undefined, defSchema);
    walkStepArray(steps, stepItemSchema, defSchema, fieldName, (s, stepPath) => {
      const invoke = s[invokeField];
      if (invoke === undefined || invoke === null) return;
      out.push(parseKeys(`${stepPath}.${invokeField}`));
    });
  }
  return out;
}

/** Why an object at a step's `invoke:` is neither a reference nor an inline
 *  declaration, or undefined when it is one — or a tag, judged as a tag. */
export function stepInvokeShapeProblem(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  if (isTaggedSentinel(value) || isExpansionSentinel(value) || isResolvedReference(value as Record<string, unknown>)) return undefined;
  const kind = (value as { kind?: unknown }).kind;
  if (typeof kind === "string") return undefined;
  return (
    "must be `!ref <name>` or an inline declaration `{ kind: <Kind>, … }`; it is " +
    (writesNonTextKind(value) ? `a mapping whose 'kind' is ${describeValue(kind)}.` : "a mapping with no 'kind'.")
  );
}

/**
 * What the step invoke at `path` of `holder` holds: a reference to a declared
 * instance of an executable kind, or an inline declaration of one. A reference
 * into an import this analysis did not load is skipped rather than
 * false-flagged, as at a reference slot.
 */
export function stepInvokeFindings(holder: ResourceManifest, value: unknown, path: string, door: RelationDoor): AnalysisDiagnostic[] {
  const { defs, aliases } = door;
  const resource = { kind: holder.kind, name: holder.metadata?.name as string };
  const filePath = (holder.metadata as { source?: string } | undefined)?.source;
  const found = (code: string, message: string): AnalysisDiagnostic[] => [
    withQuotedPath({ severity: DiagnosticSeverity.Error, code, source: SOURCE, message, data: { resource, filePath, path } }, path),
  ];
  if (isRefSentinel(value)) {
    // An unresolved `!ref` is a miss: a real instance would have resolved to
    // `{kind, name}` in Phase 2.5.
    const refName = value.source;
    const dot = refName.indexOf(".");
    const aliasPrefix = dot > 0 ? refName.slice(0, dot) : undefined;
    const sites = referenceSiteScopeOf(door);
    if (aliasPrefix && aliasPrefix !== "Self" && aliases.hasAlias(aliasPrefix)) {
      const module = aliases.moduleForAlias(aliasPrefix);
      // Partial single-file analysis (import not loaded) — skip to avoid a false miss.
      if (module && !door.moduleLoaded(module)) return [];
      // An export a choice nothing decides stands in for is judged once its
      // choice is decided.
      if (module && isStandInDeclaration(sites.exportedIn(refName.slice(dot + 1), module, importPathThrough(holder, aliasPrefix)))) {
        return [];
      }
      return found(
        "UNRESOLVED_REFERENCE",
        `${messageLead(holder, resource.name)}step invoke at '${path}' → '${refName}' is not an exported instance of module '${module === undefined ? aliasPrefix : printedModuleName(module)}' (reference a declared instance, not a kind)`,
      );
    }
    const localName = aliasPrefix === "Self" ? refName.slice(dot + 1) : refName;
    const address = addressOf(holder);
    const within = address ? scopeSiteAtPath(address, declaredScopes(defs.referenceSites(holder, aliases)), path) : undefined;
    if (sites.resolveLocal(localName, (holder.metadata as { module?: string } | undefined)?.module, within)) return [];
    return found("UNRESOLVED_REFERENCE", `${messageLead(holder, resource.name)}step invoke at '${path}' → resource '${localName}' not found`);
  }
  // Resolved `{kind, name}` (or an inline `{kind, …}` definition) — the
  // instance exists, and is held to the step slot's kind by the one acceptance
  // rule every reference slot reads.
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const shape = stepInvokeShapeProblem(value);
  if (shape) {
    return found("INVALID_REFERENCE", `${messageLead(holder, resource.name)}the step invoke at '${path}' ${shape}`);
  }
  const kind = (value as Record<string, unknown>).kind;
  if (typeof kind !== "string") return [];
  const resolved = aliases.resolveKind(kind) ?? kind;
  if (kindSatisfies(resolved, STEP_INVOKE_KIND, defs)) return [];
  // A place the reference reach also holds (a boot entry's `invoke:`) is held
  // to its slot's kind there, once.
  if (defs.referenceSites(holder, aliases, door.aliasesByModule).some((site) => site.path === path)) return [];
  const scope = kindScopeOf(holder);
  return found(
    "REFERENCE_KIND_MISMATCH",
    `${messageLead(holder, resource.name)}reference at '${path}' → ` +
      roleSlotMismatch(quoteWrittenKind(kind, scope), defs.effectiveKind(resolved)?.role, [STEP_INVOKE_KIND], (k) => quoteKind(k, scope)),
  );
}
