import { closedContractLacks } from "./holder-members.js";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { isEntryOwned } from "./entry-ownership.js";
import type { AliasResolver } from "./alias-resolver.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { type DefResolver, effectiveContractField } from "./extends-resolution.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { reachSites, siteRefEntry, type ReachSite } from "./reference-reach.js";
import { holderPassedNames, slotHolderInputs } from "./derived-slots.js";
import { holderInputNames } from "./ref-slot.js";
import { restInputsLiveMember, restInputsLiveMessage } from "./rest-inputs-slot.js";
import { SCHEMA_NESTING_EXCEEDED, schemaNestingExceededMessage } from "./schema-validation.js";
import { declared as declaredJudgement, issuesOf, unfinishedOf, type Ask, type ComparisonVerdict, type Judgement, type ValueComparison } from "./schema-comparison.js";
import { type SignatureMismatch } from "./signature-substitution.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { isResolvedReference } from "./resolved-reference.js";
import { printedKindOf } from "./kind-spelling.js";

const SOURCE = "telo-analyzer";

/**
 * Phase 3 — static checks on declared invocation contracts.
 *
 * The runtime binds a contract to every instance and enforces it at dispatch;
 * these are the failures worth catching before anything runs, and the ones the
 * runtime cannot see at all (a declaration that is inert, an input nobody can
 * supply).
 *
 * Diagnostics:
 *  - CONTRACT_INPUTS_AT_RUN_SITE: a resource wired where it is started with
 *    `run()`, whose contract refuses `{}`.
 *  - CONTRACT_SLOT_INPUTS_UNSATISFIABLE: a resource wired where the consumer
 *    builds the arguments from the slot's kind alone, requiring inputs that kind
 *    does not declare.
 *
 * What a kind document's contract refuses of the kinds it extends is
 * `kind-contract-findings.ts`.
 *
 * Deliberately NOT diagnosed: an input that is neither `required:` nor
 * defaulted. It is indistinguishable from a genuinely optional one — a text-generation kind
 * takes `prompt` OR `messages`, and `system` is optional on purpose — so the
 * check fired ~40 times across the standard library on correct manifests with no
 * way for an author to record the intent. A warning that cannot be silenced on
 * correct code teaches people to ignore warnings.
 */

/** What the wiring rule asks of its host: the declaration a reference names and
 *  the contracts it reads, never a list of every declaration. */
export interface WiringHost {
  readonly resolveDef: DefResolver;
  /** The declaration a resolved reference written at `path` of the holder names. */
  targetOf(reference: { kind: string; name: string }, path: string): ResourceManifest | undefined;
  /** The input contract of `target` — or, undefined, of the kind `definition` alone. */
  contractOf(target: ResourceManifest | undefined, definition: ResourceDefinition | undefined): Record<string, any> | undefined;
}

/** The reference sites of `m` the wiring rule judges: every slot naming a kind
 *  whose `inputs:` pointer the author does not fill. */
export function wiringSites(schema: Record<string, any>, m: unknown): ReachSite[] {
  return reachSites(schema, m).filter((site) => site.refs.length > 0 && !site.refs.some((ref) => ref.slot.inputs !== undefined));
}

/**
 * Whether the rule can find anything at `site`, decided by the slot and the
 * kinds it accepts alone: a run site, a slot passing the rest as data, or one
 * whose holder or accepted kinds declare what is supplied.
 */
export function wiringSiteJudged(site: ReachSite, resolveDef: DefResolver): boolean {
  const entry = siteRefEntry(site);
  if (isRunOnlySlot(entry.refs, resolveDef)) return true;
  if (entry.restInputs === "data" || entry.inputType || entry.passes) return true;
  if ((slotHolderInputs(site)?.fed.length ?? 0) > 0) return true;
  return entry.refs.some((ref) => {
    const def = resolveDef(ref);
    const declared = def ? effectiveContractField(def, resolveDef, "inputType") : undefined;
    return declared !== undefined && declared !== null;
  });
}

/**
 * The wiring rule: whether a ref slot may hold a resource whose input contract
 * differs from the slot's declared kind.
 *
 * `extends` decides which resources a slot ACCEPTS; it never carried the
 * dispatch contract. What matters per slot is whether the caller can supply the
 * target's arguments at all:
 *
 *  - the slot's declared kind declares no `inputType` and is not a run site →
 *    nothing to violate, accept;
 *  - a slot at the site declares an `inputs:` pointer → the author supplies the
 *    arguments and can see both sides, so the call site check covers it;
 *  - the consumer's controller builds the arguments and knows only the slot's
 *    kind → the wired resource must not require anything that kind does not
 *    declare, because nothing could ever supply it;
 *  - the slot declares `restInputs: data` → what the holder does not pass
 *    arrives per call as data, so nothing is unsatisfiable, but every such
 *    member must be serializable (`SCHEMA_NOT_SERIALIZABLE`).
 *
 * The run-site case is the same rule with an empty argument set: a `run()`
 * dispatch passes nothing at all, so a target requiring any input can never be
 * satisfied there. Both are keyed on declared capability and declared contracts,
 * never on a kind's name.
 */
export function refSlotWiringFindings(m: ResourceManifest, site: ReachSite, host: WiringHost, ask: Ask): Judgement<AnalysisDiagnostic[]> {
  /** What the slot's references find, in order: a finding, or a run site's contract held to `{}`. */
  const parts: (AnalysisDiagnostic | RunSiteCheck)[] = [];
  const diagnostics = parts as AnalysisDiagnostic[];
  const name0 = m.metadata?.name as string | undefined;
  if (!name0 || site.refs.length === 0 || site.refs.some((ref) => ref.slot.inputs !== undefined)) return diagnostics;
  const { resolveDef } = host;
  const filePath = (m.metadata as { source?: string } | undefined)?.source;
  const resource = { kind: m.kind, name: name0 };
  const entry = siteRefEntry(site);
  const holder = slotHolderInputs(site);
  // A holder declaring what it passes itself supplies exactly those members,
  // and a sibling's `outputTo` the member it fills.
  const declared = entry.inputType || entry.passes
    ? holderInputNames(entry)
    : slotDeclaredInputs(entry.refs, resolveDef, host);
  const fed = holder?.fed.map(({ member }) => member) ?? [];
  const slotDeclares = declared === undefined && fed.length === 0 ? undefined : [...new Set([...(declared ?? []), ...fed])];
  // A `passes` key a slot kind's closed contract refuses is the kind's own
  // refusal; the call sites are judged once it is fixed.
  if (
    entry.passes &&
    Object.keys(entry.passes).some((member) =>
      entry.refs.some((kind) => closedContractLacks(effectiveContractField(resolveDef(kind, m as never), resolveDef, "inputType"), member, ask.shape)),
    )
  ) {
    return diagnostics;
  }
  const runSite = isRunOnlySlot(entry.refs, resolveDef);
  // The inputs the holder does not pass arrive per call as data.
  const rest = entry.restInputs === "data" && !runSite;
  if (!runSite && !rest && slotDeclares === undefined) return diagnostics;

  const path = site.path;
  for (const name of referencedNames(site.data)) {
    // Scoped to the declaring module: a resource of the same name in another
    // module is a different resource, and checking against its contract would
    // report on something the author never wired.
    const target = host.targetOf(name, path);
    if (!target) continue;
    const targetDef = resolveDef(target.kind, target as unknown as ResourceDefinition);
    const targetSchema = host.contractOf(target, targetDef);
    // A run is the contract applied to `{}` with defaults filled, as the kernel
    // binds it: whatever it still refuses can never be started there.
    if (runSite) {
      if (targetSchema) {
        const label = `${printedKindOf(m)}/${resource.name}`;
        parts.push({
          comparison: { kind: "value", value: {}, schema: targetSchema, defaults: "creation" },
          phrase: (verdict) => {
            const unfinished = unfinishedOf(verdict);
            if (unfinished) {
              return {
                severity: DiagnosticSeverity.Error,
                code: SCHEMA_NESTING_EXCEEDED,
                source: SOURCE,
                message: schemaNestingExceededMessage(label, `the call \`run()\` makes of '${name.name}' at '${path}'`, unfinished),
                data: { resource, filePath, path },
              };
            }
            const issues = issuesOf(verdict);
            if (issues.length === 0) return undefined;
            return {
              severity: DiagnosticSeverity.Error,
              code: "CONTRACT_INPUTS_AT_RUN_SITE",
              source: SOURCE,
              message:
                `${label}: '${name.name}' is wired at '${path}', which starts it with \`run()\` — ` +
                `a dispatch whose inputs are its contract applied to \`{}\` — but its contract refuses \`{}\`: ` +
                `${issues.map((issue) => issue.message).join("; ")}. Invoke it from a step instead, or let the ` +
                `contract accept an empty call.`,
              data: { resource, filePath, path },
            };
          },
        });
      }
      continue;
    }
    if (rest) {
      const live = targetSchema && restInputsLiveMember(targetSchema, [...holderInputNames(entry), ...fed], ask.shape);
      if (live) {
        diagnostics.push({
          severity: DiagnosticSeverity.Error,
          code: "SCHEMA_NOT_SERIALIZABLE",
          source: SOURCE,
          message: `${printedKindOf(m)}/${resource.name}: ${restInputsLiveMessage(name.name, path, live)}`,
          data: { resource, filePath, path },
        });
      }
      continue;
    }
    const targetRequired = requiredInputsOf(targetSchema);
    if (!targetRequired || targetRequired.length === 0) continue;

    const unsatisfiable = targetRequired.filter((key) => !(slotDeclares ?? []).includes(key));
    if (unsatisfiable.length === 0) continue;

    diagnostics.push({
      severity: DiagnosticSeverity.Error,
      code: "CONTRACT_SLOT_INPUTS_UNSATISFIABLE",
      source: SOURCE,
      message:
        (entry.inputType || entry.passes) && holder
          ? `${printedKindOf(m)}/${resource.name}: '${name.name}' is wired at '${path}', whose holder passes only ` +
            `${list(holderPassedNames(holder)) || "nothing"} itself, ` +
            `but its contract requires ${list(unsatisfiable)}. Nothing could supply them.`
          : `${printedKindOf(m)}/${resource.name}: '${name.name}' is wired at '${path}', where the consumer builds the ` +
            `arguments from the slot's declared kind alone, but its contract requires ${list(unsatisfiable)} ` +
            `which that kind does not declare. Nothing could supply them.`,
      data: { resource, filePath, path },
    });
  }
  const runs = parts.filter((part): part is RunSiteCheck => "comparison" in part);
  if (runs.length === 0) return diagnostics;
  return declaredJudgement(
    runs.map((run) => run.comparison),
    (verdicts) => {
      let next = 0;
      return parts.flatMap((part) => {
        if (!("comparison" in part)) return [part];
        const found = part.phrase(verdicts[next++]!);
        return found ? [found] : [];
      });
    },
  );
}

/** A run site's contract held to `{}`, and what its verdict says. */
interface RunSiteCheck {
  readonly comparison: ValueComparison;
  readonly phrase: (verdict: ComparisonVerdict) => AnalysisDiagnostic | undefined;
}

const list = (keys: string[]): string => keys.map((k) => `'${k}'`).join(", ");

/** The inputs a consumer can supply knowing only the slot — the UNION of every
 *  accepted kind's declared inputs.
 *
 *  Union rather than the first match: a slot accepting several kinds may see any
 *  of them, and a name any accepted kind declares is one a consumer could
 *  plausibly supply. Taking the first kind's contract would make the check
 *  depend on the order `anyOf` branches happen to be written in. Undefined when
 *  no accepted kind declares a contract at all — the "nothing to violate" case. */
function slotDeclaredInputs(refs: string[], resolveDef: DefResolver, host: WiringHost): string[] | undefined {
  let seen: Set<string> | undefined;
  for (const ref of refs) {
    const def = resolveDef(ref);
    if (!def) continue;
    const schema = host.contractOf(undefined, def);
    if (!schema) continue;
    seen ??= new Set<string>();
    for (const key of Object.keys((schema.properties ?? {}) as Record<string, unknown>)) {
      seen.add(key);
    }
  }
  return seen ? [...seen] : undefined;
}

/** True when every kind a slot accepts is started rather than invoked — the
 *  capabilities whose dispatch verb is `run()`, which passes no arguments.
 *  Keyed on the declared capability, so a user-defined abstract resolves the
 *  same way a built-in does. */
function isRunOnlySlot(refs: string[], resolveDef: DefResolver): boolean {
  if (refs.length === 0) return false;
  return refs.every((ref) => {
    const def = resolveDef(ref);
    const capability = def?.capability ?? ref;
    return capability === "Telo.Runnable" || capability === "Telo.Service";
  });
}

/** The input names a contract makes mandatory. Undefined means "no contract
 *  declared" — distinct from an empty list, which means "declared, requires
 *  nothing". */
function requiredInputsOf(schema: Record<string, any> | undefined): string[] | undefined {
  if (!schema) return undefined;
  return Array.isArray(schema.required) ? (schema.required as string[]) : [];
}

/** The `{kind, name}` references a site holds — one, or each item of a list. */
function referencedNames(value: unknown): { kind: string; name: string }[] {
  const out: { kind: string; name: string }[] = [];
  for (const item of Array.isArray(value) ? value : [value]) {
    // A reference carries the resolved-reference marker. An inline invoke step
    // (`{ name, invoke, inputs }`) is no reference to a resource called after
    // the step: that `name` labels the step, and the step is an invoke site anyway.
    if (isResolvedReference(item)) out.push(item);
  }
  return out;
}

/** A signature mismatch as the sentence a diagnostic carries, and the path it
 *  anchors at, against the kind whose signature it fails to stand in for. */
export function describeSignatureMismatch(
  mismatch: SignatureMismatch,
  requiredName: string,
): { path: string; text: string } {
  switch (mismatch.kind) {
    case "returns":
      return {
        path: "returns.schema",
        text:
          `\`returns\` replaces the result declared by '${requiredName}' with a shape that cannot ` +
          `stand in for it — ${mismatch.issues.join("; ")}.`,
      };
    case "requires-more":
      return {
        path: "params",
        text:
          `\`params\` requires ${mismatch.required} argument(s) while '${requiredName}' requires only ` +
          `${mismatch.requires}, so a call written against that kind need not supply them.`,
      };
    case "accepts-fewer":
      return {
        path: "params",
        text:
          `\`params\` accepts ${mismatch.accepts} argument(s) while '${requiredName}' requires ` +
          `${mismatch.required}, so a call written against that kind passes more than this ` +
          `signature admits.`,
      };
    case "parameter":
      return {
        path: `params[${mismatch.index}].schema`,
        text:
          `parameter '${mismatch.name}' does not accept the argument '${requiredName}' declares at the ` +
          `same position — ${mismatch.issues.join("; ")}.`,
      };
    case "parameter-name":
      return {
        path: `params[${mismatch.index}].name`,
        text:
          `parameter '${mismatch.name}' is named '${mismatch.expected}' by '${requiredName}', and a ` +
          `holder calls the function with the names '${requiredName}' declares.`,
      };
  }
}

/**
 * CONTRACT_INPUTS_SCHEMA_FORM: `inputs:` on a resource once meant "a JSON Schema
 * property map" on the run kinds. It is values everywhere else, and now means
 * values everywhere — so a leftover map against a kind that declares no `inputs`
 * property is a migration the author has not finished, not an unknown field. The
 * verdict reads the declaration's own `inputs` and its kind's schema alone.
 */
export function leftoverInputsSchemaFindings(
  m: ResourceManifest,
  registry: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
  rootModules: ReadonlySet<string>,
): AnalysisDiagnostic[] {
  if (!isEntryOwned(m, rootModules)) return [];
  const name = m.metadata?.name as string | undefined;
  if (!name || m.kind === "Telo.Definition" || m.kind === "Telo.Abstract") return [];
  const scope = moduleAliasScope(m.metadata, aliases, aliasesByModule);
  const definition = registry.resolve(m.kind) ?? registry.resolve(scope.resolveKind(m.kind) ?? m.kind);
  if (!definition) return [];
  const value = (m as unknown as Record<string, unknown>).inputs;
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const kindSchema = registry.effectiveSchemaOf(definition) as Record<string, any> | undefined;
  const properties = (kindSchema?.properties ?? {}) as Record<string, unknown>;
  if ("inputs" in properties) return [];
  if (!("inputType" in properties)) return [];
  const resource = { kind: m.kind, name };
  const filePath = (m.metadata as { source?: string } | undefined)?.source;
  return [{
    severity: DiagnosticSeverity.Error,
    code: "CONTRACT_INPUTS_SCHEMA_FORM",
    source: SOURCE,
    message:
      `${printedKindOf(m)}/${resource.name}: \`inputs:\` no longer declares an input contract — it always means ` +
      `values now. Move the property map to \`inputType:\` (a \`Telo.JsonSchema\` shape, a named type ` +
      `reference, or an inline schema).`,
    data: { resource, filePath, path: "inputs" },
  }];
}
