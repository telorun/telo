import { readOnce } from "./declaration-readings.js";
import { importerDefResolver, kindRole } from "./extends-resolution.js";
/**
 * RESOURCE RULES AS A RELATION GROUP: a kind's `x-telo-resource-rules` judged
 * per declaration, from the places its rules read and — by name — in the
 * declarations their `resolve:` pointers reach, never from the declaration
 * whole. The group's reader (`analyzer.ts`) finds the instance; this file is
 * its judge and the reports a run makes of what the judge found.
 *
 * A finding about the rule itself (it threw, or ran out of budget) and the
 * fact of whether a rule met anything to iterate ride as carriers: the run
 * that places an instance's findings turns them into one report per rule, as
 * the analysis does — `RuleFailureLedger` for the first, the unexercised
 * report for the second.
 *
 * Browser-safe.
 */
import { inFamily } from "./analysis-families.js";
import { isJudgementPeer, judgedWithheld, onlyRulesJudged } from "./judged-declaration.js";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { declarationReferences, isGraphDeclaration, nodeIdFor } from "./call-graph.js";
import type { ReachEnv } from "./reachable-walk.js";
import { stepBodiesOf } from "./step-bodies.js";
import type { DeclarationRequests } from "./declaration-requests.js";
import { reportRuleEvaluation } from "./cel-site-judgements.js";
import { governedCelEvalSites, type CelEvalSites } from "./eval-paths.js";
import type { DefResolver } from "./extends-resolution.js";
import { definitionInScope, moduleAliasScope } from "./module-alias-scope.js";
import { analyzerPeerBinder, analyzerWritingModules, type PeerBinder } from "./peer-binding.js";
import { withQuotedPath } from "./quoted-place.js";
import { RuleFailureLedger } from "./rule-condition.js";
import { RuleDeclarationViews, type ForwardedReference, type LocalReference } from "./rule-declaration-view.js";
import { resolvedReference, type ResolvedReference } from "./resolved-reference.js";
import type { RefSentinelTarget } from "./ref-sentinel-target.js";
import { markMintedSchemaRef } from "./authored-schema-refs.js";
import { RESOURCE_RULES_ANNOTATION, declaredResourceRules, readResourceRules, type ResourceRule } from "./resource-rule.js";
import type { RelationDoor, RelationFinding, DeclarationIdentity } from "./relation-sites.js";
import type { DeclarationTyping } from "./rule-failing-read.js";
import { writtenValueOf } from "./rule-shape-view.js";
import { isTypeKind } from "./type-field-schema.js";
import type { Ask } from "./schema-comparison.js";
import { ownKeywordSchema } from "./schema-judge.js";
import { shapeId } from "./definition-schema-store.js";
import { canonicalTypeSchemaId, parseCanonicalTypeSchemaId } from "@telorun/sdk";
import { importPathOf, importPathThrough, scopeReadAt } from "./scoped-name-resolver.js";
import {
  evaluateResourceRules,
  reportResourceRules,
  reportUnexercisedRule,
  ruleExercised,
  type CoReferrer,
  type CoDeclaredGroup,
  type CoReferrerGroup,
  type ResourceRuleDiagnostic,
} from "./validate-resource-rules.js";
import { compareCodePoints, type FindingOrder, type Place } from "./finding-order.js";
import { FALSE, type Condition, type ConditionSpace } from "./presence-condition.js";
import { kindSatisfies } from "./reference-kind-check.js";
import { declarationAddress } from "./scope-members.js";
import { declarerAtInstance } from "./declarer-instance.js";

const SOURCE = "telo-analyzer";

/** The code of a carrier: a report only the run that places the instance can
 *  settle. */
export const RESOURCE_RULE_REPORT = "RESOURCE_RULE_REPORT";

const SEVERITY = {
  error: DiagnosticSeverity.Error,
  warning: DiagnosticSeverity.Warning,
  information: DiagnosticSeverity.Information,
} as const;

/** A finding about a rule itself, or whether a rule met anything: the
 *  declaring kind and rule it is keyed by, and the report it stands for. */
export interface RuleReport {
  readonly type: "failure" | "exercise";
  /** The declaring kind and rule — what `RuleFailureLedger` and the exercise
   *  tally are keyed by. */
  readonly key: string;
  readonly rule: string;
  /** The declaring module, to anchor a failure at the import reaching it. */
  readonly module: string | undefined;
  readonly exercised?: boolean;
  readonly report: {
    readonly code: string;
    readonly severity: "error" | "warning" | "information";
    readonly message: string;
    readonly definition: { readonly kind: string; readonly name: string; readonly source: string | undefined };
    readonly path: string | undefined;
  };
}

/**
 * One referrer rule's verdict at one slot, as only the run placing it can
 * settle: a rule judges a referrer once however many of its slots reach the
 * resource (`once`) and stops at its first failure on one resource
 * (`subject`), and is exercised where it met a referrer. The diagnostics it
 * decides are written beside it, each marked with its `claim`.
 */
export interface ReferrerVerdict {
  readonly type: "referrer";
  readonly claim: string;
  /** Where the referrer writes the reference: the order verdicts settle in. */
  readonly at: Place;
  /** The resource and rule the verdict is about. */
  readonly subject: string;
  /** The referrer the verdict is the whole of; absent for a per-entry rule. */
  readonly once?: string;
  /** The exercise tally entry, for a rule of the entry's own modules. */
  readonly exercise?: { readonly key: string; readonly exercised: boolean; readonly violated: boolean };
  /** The rule's failure on this referrer. */
  readonly failure?: RuleReport;
  /** A defect found beside a violation that stands — a message hole that
   *  failed: reported once per rule, stopping nothing. */
  readonly defect?: RuleReport;
}

/** The scope a rule reads declarations in. */
export type RuleDoor = Pick<
  RelationDoor,
  "readings" | "defs" | "aliases" | "aliasesByModule" | "rootModules" | "libraries" | "requests" | "declared" | "moduleNames" | "subject" | "functions"
>;

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** The binder a rule resolves its references through, over the door's requests:
 *  one for a pass that holds each declaration whole. */
export function binderOf(door: RuleDoor): PeerBinder {
  return readOnce(door.readings, door.requests, "binder", () => binderOver(door));
}

function binderOver(door: RuleDoor): PeerBinder {
  const { defs, aliases, aliasesByModule, requests, libraries, rootModules } = door;
  const sites = new WeakMap<object, CelEvalSites | undefined>();
  const writing = analyzerWritingModules(rootModules, aliasesByModule, requests.names, libraries);
  const forwardedKind = (kind: string, owner: string): string | undefined =>
    kind.startsWith("Self.") ? `${owner}.${kind.slice("Self.".length)}` : aliasesByModule.get(owner)?.resolveKind(kind);
  /** `declaration`, named `target` from where it is written, as a resolved
   *  reference — a named shape's carrying its canonical id beside it, as
   *  canonicalization stamps a local one. */
  const referenceTo = (target: RefSentinelTarget, declaration: ResourceManifest, owner: string): ResolvedReference => {
    const kind = forwardedKind(declaration.kind as string, owner) ?? (declaration.kind as string);
    const reference = resolvedReference(kind, target.name, target.alias === undefined || target.alias === "Self" ? undefined : target.alias);
    const definition = definitionInScope(defs, declaration.kind as string, declaration.metadata, aliases, aliasesByModule);
    const declaredIn = (declaration.metadata as { module?: unknown } | undefined)?.module;
    if (kindRole(definition, (k) => defs.resolve(k)) !== "Telo.Type" || typeof declaredIn !== "string") return reference;
    const stamped = { ...reference, $ref: canonicalTypeSchemaId(declaredIn, String(declaration.metadata?.name)) };
    markMintedSchemaRef(stamped);
    return stamped;
  };
  const forwardedReference: ForwardedReference = (target, module, writer) => {
    const local = target.alias === undefined || target.alias === "Self";
    const owner = local ? module : writing.moduleForAlias(module, target.alias!);
    const instance = local ? importPathOf(writer) : importPathThrough(writer, target.alias!);
    const declaration = owner === undefined ? undefined : writing.declaredIn(owner, target.name, instance);
    if (!owner || !declaration || typeof declaration.kind !== "string") return undefined;
    return referenceTo(target, declaration, owner);
  };
  // A body entry's `!ref` names a sibling entry first, then what the module
  // reads the name as — the door's requests answer both.
  const localReference: LocalReference = (target, module, holder) => {
    if (target.indexes.length > 0) return undefined;
    const local = target.alias === undefined || target.alias === "Self";
    const owner = local ? module : aliases.moduleForAlias(target.alias!);
    const declaration =
      owner === undefined
        ? undefined
        : local
          ? requests.names.resolve(target.name, module, scopeReadAt(holder))
          : requests.names.inModule(target.name, owner, importPathThrough(holder as ResourceManifest, target.alias!));
    if (!owner || !declaration || typeof declaration.kind !== "string") return undefined;
    return referenceTo(target, declaration, owner);
  };
  const views = new RuleDeclarationViews(
    (declaration, module) => {
      const definition = definitionInScope(defs, declaration.kind, { module }, aliases, aliasesByModule) as unknown as ResourceDefinition | undefined;
      if (!definition) return undefined;
      if (!sites.has(definition)) sites.set(definition, governedCelEvalSites(definition, defs, defs.shapeLookup));
      return { sites: sites.get(definition) };
    },
    forwardedReference,
    forwardedKind,
    writing.isDependency,
    localReference,
  );
  return analyzerPeerBinder(
    defs,
    aliases,
    requests,
    (slotKinds, declarationKind) => slotKinds.some((target) => kindSatisfies(declarationKind, target, defs)),
    (declaration) => views.of(declaration),
    writing,
    reachEnvOf(door, writing.isDependency),
    (declaration) => {
      if (typeof declaration.kind !== "string") return undefined;
      const definition = definitionInScope(defs, declaration.kind, declaration.metadata, aliases, aliasesByModule);
      const module = (definition?.metadata as { module?: string } | undefined)?.module;
      return definition && module ? `${module}.${String(definition.metadata?.name)}` : undefined;
    },
  );
}

/** What types each declaration a rule binds: its own kind, in the scope of the
 *  module that wrote it. */
export function declarationTypingOf(door: RuleDoor, ask: Ask): DeclarationTyping {
  const { defs, aliases, aliasesByModule } = door;
  return {
    schemaOf: (declaration) => {
      if (typeof declaration.kind !== "string") return undefined;
      const metadata = declaration.metadata as { module?: unknown } | undefined;
      const definition = definitionInScope(defs, declaration.kind, metadata, aliases, aliasesByModule);
      const schema = definition ? (defs.effectiveSchemaOf(definition) as Record<string, any> | undefined) : undefined;
      return schema && { schema, module: (definition!.metadata as { module?: string } | undefined)?.module };
    },
    // Which shape a reference names is the writer's alias scope's; what the
    // shape holds is a read the judge's driver answers.
    shapeOf: (ref, module) => {
      const id = shapeId(ref, module, moduleAliasScope({ module }, aliases, aliasesByModule));
      const schema = id === undefined ? undefined : ask.announcedShape(id);
      return schema && { schema, module: parseCanonicalTypeSchemaId(id!)!.moduleName };
    },
    refusedByOwnKeywords: (node, held) => {
      const value = writtenValueOf(held);
      return ownKeywordSchema(node, value) !== undefined && ask.compare({ kind: "value", value, schema: node, keywords: "own" }).verdict === "refuses";
    },
    isType: (kind) => isTypeKind(kind, door.requests),
  };
}

const probes = new WeakMap<object, Map<string, { readonly writer: object; readonly probe: ResourceManifest }>>();

/** `declaration` as a declaration of `kind` in the module `writer` wrote it in —
 *  one object per declaration, kind and writer, so its references are walked
 *  once. */
function probeOf(declaration: Record<string, unknown>, kind: string, writer: ResourceManifest): ResourceManifest {
  let byKind = probes.get(declaration);
  if (!byKind) probes.set(declaration, (byKind = new Map()));
  const known = byKind.get(kind);
  if (known && known.writer === writer) return known.probe;
  const metadata = (declaration.metadata ?? {}) as Record<string, unknown>;
  // An inline declaration is read as one of the module that wrote it.
  const probe = {
    ...declaration,
    kind,
    metadata: {
      ...(writer.metadata as Record<string, unknown> | undefined),
      ...metadata,
      name: typeof metadata.name === "string" ? metadata.name : `${String(writer.metadata?.name ?? "")}#inline`,
    },
  } as unknown as ResourceManifest;
  byKind.set(kind, { writer, probe });
  return probe;
}

/** What a `reachable:` walk reads of the registry: canonical kinds read in the
 *  scope of the module that wrote them, the assignable kinds, and each
 *  declaration's step `invoke:` slots from its references' own step walk. */
function reachEnvOf(door: RuleDoor, isDependency: (module: string) => boolean): ReachEnv {
  const { defs, aliases, aliasesByModule } = door;
  const descendants = new Map<string, ReadonlySet<string>>();
  return {
    canonicalKind: (declaration, writer) => {
      if (typeof declaration.kind !== "string") return undefined;
      const metadata = (declaration.metadata ?? writer.metadata) as { module?: unknown } | undefined;
      const definition = definitionInScope(defs, declaration.kind, metadata, aliases, aliasesByModule);
      return definition ? kindOf(definition) : undefined;
    },
    isKindOf: (candidate, ancestor) => {
      if (candidate === ancestor) return true;
      let below = descendants.get(ancestor);
      if (!below) descendants.set(ancestor, (below = new Set(defs.assignableKinds(ancestor).map(kindOf))));
      return below.has(candidate);
    },
    isDependency,
    stepSlotsOf: (declaration, kind, writer) => {
      const definition = defs.resolve(kind);
      const schema = definition ? (defs.effectiveSchemaOf(definition) as Record<string, any> | undefined) : undefined;
      if (!schema || stepBodiesOf(declaration, schema).length === 0) return [];
      const probe = probeOf(declaration, kind, writer);
      if (!isGraphDeclaration(probe)) return [];
      return declarationReferences(probe, defs, { aliases, aliasesByModule }).steps.flatMap((step) =>
        (step.refSlots ?? []).map((slot) => ({ path: slot.path, kinds: slot.kinds, uses: slot.uses })),
      );
    },
  };
}

/** The canonical kind `m` is declared as, when a rule of the kind `declaring`
 *  coded as `rule` judges it — its kind or a descendant inheriting its rules. */
function judgedKind(
  door: RuleDoor,
  m: ResourceManifest,
  rule: ResourceRule,
  declaring: string,
  ruleDef: DefResolver,
): string | undefined {
  const declared = door.declared({ identityOnly: true, kind: m.kind, metadata: (m.metadata ?? {}) as Record<string, unknown> });
  if (declared.status !== "ok") return undefined;
  const holds = declaredResourceRules(declared.definition, ruleDef).some(
    (group) => kindOf(group.declarer) === declaring && group.rules.some((each) => each.code === rule.code),
  );
  return holds ? (declared.resolvedKind ?? m.kind) : undefined;
}

/** The groups a `coReferrers:` rule binds, built once per (declaring kind and
 *  rule, slot, target) for every request set — one per analysis, or per key. */
const coReferrerGroupsOf = new WeakMap<DeclarationRequests, Map<string, readonly CoReferrer[]>>();

const kindOf = (definition: ResourceDefinition): string => {
  const module = (definition.metadata as { module?: string } | undefined)?.module;
  return module ? `${module}.${definition.metadata?.name}` : String(definition.metadata?.name);
};

/**
 * The declarations a rule of `declarer` judges that reach a target through a
 * slot: the target's referrers through exactly that slot whose kind is judged
 * by that rule — the declaring kind, or a descendant inheriting its rules.
 */
function coReferrerGroups(door: RuleDoor, declarer: ResourceDefinition, ruleDef: DefResolver): CoReferrerGroup {
  let cache = coReferrerGroupsOf.get(door.requests);
  if (!cache) coReferrerGroupsOf.set(door.requests, (cache = new Map()));
  const groups = cache;
  const declaring = kindOf(declarer);
  const judged = new Map<string, string | null>();
  // The canonical kind `m` is judged as when `rule` judges it — the binder
  // reads it so, whichever module's aliases spell it.
  const judgedAs = (m: ResourceManifest, rule: ResourceRule): string | undefined => {
    // A kind is spelled in its declaring module's aliases; a judgement's peer
    // is judged where another forwarded declaration is not.
    const key = `${(m.metadata as { module?: string } | undefined)?.module ?? ""}\0${m.kind}\0${rule.code}\0${isJudgementPeer(m)}`;
    const known = judged.get(key);
    if (known !== undefined) return known ?? undefined;
    const kind = judgedKind(door, m, rule, declaring, ruleDef);
    judged.set(key, kind ?? null);
    return kind;
  };
  // A view's copy of a declaration its consumer wrote inline is that declaration, which is in the set itself.
  const isCopy = (m: ResourceManifest): boolean => {
    const at = door.requests.writtenIn?.(m);
    return at !== undefined && door.requests.forwardedFrom?.(at.manifest, at.path) !== undefined;
  };
  return (rule, self, target, slot) => {
    if (isCopy(self)) return [];
    const key = `${declaring}#${rule.code}\0${slot}\0${nodeIdFor(target)}`;
    let group = groups.get(key);
    if (!group) {
      const seen = new Set<ResourceManifest>();
      const found: CoReferrer[] = [];
      for (const referrer of door.requests.referrersOf(target)) {
        if (referrer.path !== slot || seen.has(referrer.manifest) || isCopy(referrer.manifest)) continue;
        const kind = judgedAs(referrer.manifest, rule);
        if (kind === undefined) continue;
        seen.add(referrer.manifest);
        found.push({ manifest: referrer.manifest, kind });
      }
      groups.set(key, (group = found));
    }
    const own = nodeIdFor(self);
    return group.filter((other) => nodeIdFor(other.manifest) !== own && !judgedWithheld(other.manifest));
  };
}

/** The sets a `coDeclared:` rule binds, built once per (declaring kind and
 *  rule, module) for every request set. */
const coDeclaredGroupsOf = new WeakMap<DeclarationRequests, Map<string, readonly { key: string; member: CoReferrer }[]>>();

/** The key one declaration of a module is told apart by: a scope member by its
 *  place, anything else by module and name — so the copies an analysis holds of
 *  one declaration (an isolated library imported twice) are one. */
const declarationKeyOf = (m: ResourceManifest): string =>
  declarationAddress(m)?.key ?? JSON.stringify([(m.metadata as { module?: unknown } | undefined)?.module, m.metadata?.name]);

/**
 * The declarations a rule of `declarer` judges in the module declaring `self`,
 * `self` left out: each declaration of the module whose kind is the declaring
 * kind or a descendant inheriting its rules. An analysis-only view binds none
 * and is in no set, since the runtime attributes what it stands for to the
 * module defining its template.
 */
export function coDeclaredGroups(door: RuleDoor, declarer: ResourceDefinition, ruleDef: DefResolver): CoDeclaredGroup {
  let cache = coDeclaredGroupsOf.get(door.requests);
  if (!cache) coDeclaredGroupsOf.set(door.requests, (cache = new Map()));
  const groups = cache;
  const declaring = kindOf(declarer);
  return (rule, self) => {
    const module = (self.metadata as { module?: unknown } | undefined)?.module;
    if (typeof module !== "string") return [];
    const own = door.declared({ identityOnly: true, kind: self.kind, metadata: (self.metadata ?? {}) as Record<string, unknown> });
    if (own.status === "ok" && own.analysisOnly) return [];
    const key = `${declaring}#${rule.code}\0${module}`;
    let group = groups.get(key);
    if (!group) {
      const seen = new Set<string>();
      const found: { key: string; member: CoReferrer }[] = [];
      for (const m of door.requests.declaredInModule(module)) {
        const at = declarationKeyOf(m);
        if (seen.has(at)) continue;
        const kind = judgedKind(door, m, rule, declaring, ruleDef);
        if (kind === undefined) continue;
        seen.add(at);
        found.push({ key: at, member: { manifest: m, kind } });
      }
      groups.set(key, (group = found));
    }
    const ownKey = declarationKeyOf(self);
    return group.filter((each) => each.key !== ownKey && !judgedWithheld(each.member.manifest)).map((each) => each.member);
  };
}

function ruleDiagnostic(report: ResourceRuleDiagnostic): AnalysisDiagnostic {
  const diagnostic: AnalysisDiagnostic = {
    severity: SEVERITY[report.severity],
    code: report.code,
    source: SOURCE,
    message: report.message,
    data: {
      resource: { kind: report.manifest.kind, name: report.manifest.metadata?.name as string },
      filePath: (report.manifest.metadata as { source?: string } | undefined)?.source,
      path: report.path,
      rule: report.rule,
      ...report.limit,
    },
  };
  return report.path === undefined ? diagnostic : withQuotedPath(diagnostic, report.quotes ?? report.path);
}

/** A rule report as a carrier holds it, reported at `owner`. */
function describedAt(owner: ResourceManifest, report: ResourceRuleDiagnostic): RuleReport["report"] {
  return {
    code: report.code,
    severity: report.severity,
    message: report.message,
    definition: { kind: owner.kind, name: owner.metadata?.name as string, source: (owner.metadata as { source?: string } | undefined)?.source },
    path: report.path,
  };
}

/** The reports a declaration's kind makes of it: each violation and skip, and
 *  the carriers of a rule's failure and of whether each rule the entry
 *  declares met anything to iterate. Each rule is judged as its DECLARER's —
 *  the kind along `extends` that wrote it: its conditions call that kind's
 *  module, and a defect in it is that kind's. */
export function resourceRuleFindings(
  identity: DeclarationIdentity,
  door: RuleDoor,
  ask: Ask,
  /** How a message names a declaration, where not as `<kind>/<name>`. */
  named?: (manifest: ResourceManifest) => string | undefined,
): RelationFinding[] {
  const declared = door.declared(identity);
  if (declared.status !== "ok") return [];
  const { defs, aliases } = door;
  const ruleDef: DefResolver = importerDefResolver(defs, aliases);
  const only = onlyRulesJudged();
  const groups = declaredResourceRules(declared.definition, ruleDef).flatMap(({ declarer, rules }) => {
    const judged = only ? rules.filter((rule) => only.has(rule.code)) : rules;
    return judged.length > 0 ? [{ declarer, rules: judged }] : [];
  });
  if (groups.length === 0) return [];
  const definition = declared.definition as unknown as ResourceManifest;
  const module = (definition.metadata as { module?: string } | undefined)?.module;
  const subject = door.subject();
  // The kind as its declaring module's aliases resolve it, which a judgement's
  // library peer cannot be read by through the analysed modules' aliases.
  const subjectKind = declared.resolvedKind ?? subject.kind;
  reportRuleEvaluation("resourceRules");
  const binder = binderOf(door);
  const out: RelationFinding[] = [];
  const definitionName = definition.metadata?.name as string;
  for (const group of groups) {
    const declarer = group.declarer as unknown as ResourceManifest;
    const declarerModule = (declarer.metadata as { module?: string } | undefined)?.module;
    const declarerName = declarer.metadata?.name as string;
    const declarerIdentity = { identityOnly: true as const, kind: declarer.kind, metadata: (declarer.metadata ?? {}) as Record<string, unknown> };
    const findings = evaluateResourceRules(
      subject,
      group.rules,
      door.moduleNames(declarerIdentity),
      // Its calls reach the instance of its module the resource reaches.
      door.functions(declarerAtInstance(declarer, subject, door.rootModules, door.aliases, door.aliasesByModule)),
      binder,
      subjectKind,
      coReferrerGroups(door, group.declarer, ruleDef),
      declarationTypingOf(door, ask),
      coDeclaredGroups(door, group.declarer, ruleDef),
    );
    for (const report of reportResourceRules(subject, declarer, findings, !declarerModule || door.rootModules.has(declarerModule), named)) {
      if (report.evaluationFailure) {
        out.push({
          diagnostic: ruleCarrier(subject, {
            type: "failure",
            key: `resource\u0000${declarerModule ?? ""}.${declarerName}`,
            rule: report.rule,
            module: declarerModule,
            report: describedAt(declarer, report),
          }),
          judgedAt: "",
        });
        continue;
      }
      out.push({ diagnostic: ruleDiagnostic(report), judgedAt: report.path ?? "" });
    }
  }
  // The rules the entry declares itself are tallied: a rule that met nothing
  // to iterate on any resource of its kind is one nothing proved.
  if (!module || door.rootModules.has(module)) {
    for (const rule of readResourceRules((definition as Record<string, unknown>).schema)) {
      out.push({
        diagnostic: ruleCarrier(subject, {
          type: "exercise",
          key: `${module}.${definitionName}#${rule.code}`,
          rule: rule.code,
          module,
          exercised: ruleExercised(subject, rule, binder, subjectKind),
          report: describedAt(definition, reportUnexercisedRule(definition, rule)),
        }),
        judgedAt: "",
      });
    }
  }
  return out;
}

/** Where a carrier's verdict marks a diagnostic it decides. */
export const RULE_CLAIM = "ruleClaim";

/** A carrier of `report`, about `subject`. */
export function ruleCarrier(subject: ResourceManifest, report: RuleReport | ReferrerVerdict, path?: string): AnalysisDiagnostic {
  return {
    severity: DiagnosticSeverity.Hint,
    code: RESOURCE_RULE_REPORT,
    source: SOURCE,
    message: "",
    data: {
      resource: { kind: subject.kind, name: subject.metadata?.name as string },
      filePath: (subject.metadata as { source?: string } | undefined)?.source,
      ...(path === undefined ? {} : { path }),
      ruleReport: report,
    },
  };
}

/**
 * What one run makes of the rule carriers its instances' findings hold: a
 * failing rule once per declaring kind, anchored at the `imports:` entry that
 * brought the kind in when it is a dependency's, a referrer rule's verdict on
 * a referrer once, and — once the run is over — the rules no instance of it
 * exercised: a resource rule's tallied by its instances, a referrer rule's
 * wherever a resource of its kind was seen.
 */
export class RuleReports {
  private readonly ledger = new RuleFailureLedger();
  private readonly tally = new Map<string, { exercised: boolean; report: RuleReport }>();
  private readonly referrerTally = new Map<string, { exercised: boolean; seen?: { order: number; report: AnalysisDiagnostic } }>();
  private readonly claims = new Map<string, boolean>();
  private readonly judged = new Set<string>();
  private readonly stopped = new Set<string>();

  constructor(
    private readonly anchorOf: (module: string) => { filePath?: string; path: string } | undefined,
    private readonly order: FindingOrder,
  ) {}

  /** `diagnostics` with each carrier replaced by what it stands for, and each
   *  diagnostic a referrer verdict claims kept only where the verdict holds. */
  settle(diagnostics: readonly AnalysisDiagnostic[]): AnalysisDiagnostic[] {
    return this.settleGroups([diagnostics])[0]!;
  }

  /**
   * {@link settle} over several lists at once. The carriers of every list are
   * decided together, in the order they are written — a verdict that failed
   * stops the later ones on its resource, and the first failure of a rule is
   * the one reported — and only then is each list read: a carrier's own
   * replacement and every claimed diagnostic kept or dropped by what was
   * decided, in the list's order.
   */
  settleGroups(groups: readonly (readonly AnalysisDiagnostic[])[]): AnalysisDiagnostic[][] {
    const carriers: AnalysisDiagnostic[] = [];
    for (const group of groups) for (const d of group) if (carrierOf(d)) carriers.push(d);
    const replaced = new Map<AnalysisDiagnostic, AnalysisDiagnostic[]>();
    const carrierText = (d: AnalysisDiagnostic): string => {
      const found = carrierOf(d)!;
      return found.type === "referrer" ? found.claim : `${found.key}\0${found.rule}`;
    };
    const ordered = carriers
      .map((d, index) => ({ d, index }))
      .sort((a, b) => this.order.compare(a.d, b.d) || compareCodePoints(carrierText(a.d), carrierText(b.d)) || a.index - b.index);
    for (const { d } of ordered) replaced.set(d, this.decide(carrierOf(d)!));
    return groups.map((group) => {
      const out: AnalysisDiagnostic[] = [];
      for (const diagnostic of group) {
        const data = diagnostic.data as { [RULE_CLAIM]?: string } | undefined;
        const claim = data?.[RULE_CLAIM];
        if (claim !== undefined) {
          if (!this.claims.get(claim)) continue;
          const { [RULE_CLAIM]: _claim, ...rest } = data as Record<string, unknown>;
          out.push({ ...diagnostic, data: rest as typeof diagnostic.data });
          continue;
        }
        const replacement = replaced.get(diagnostic);
        if (replacement) out.push(...replacement);
        else if (!carrierOf(diagnostic)) out.push(diagnostic);
      }
      return out;
    });
  }

  /**
   * {@link settleGroups} over findings each holding under a condition: the
   * carriers decided in the order they are written, each where no earlier one
   * decided otherwise, and every claimed diagnostic kept where its verdict
   * held. `exercised` is where an instance of each resource rule was settled.
   */
  settleConditioned<T extends { readonly diagnostic: AnalysisDiagnostic; readonly condition: Condition }>(
    findings: readonly T[],
    space: ConditionSpace,
  ): { diagnostic: AnalysisDiagnostic; condition: Condition; from: T }[] {
    const carrierText = (d: AnalysisDiagnostic): string => {
      const found = carrierOf(d)!;
      return found.type === "referrer" ? found.claim : `${found.key}\0${found.rule}`;
    };
    const ordered = findings
      .map((f, index) => ({ f, index }))
      .filter(({ f }) => carrierOf(f.diagnostic) !== undefined)
      .sort((a, b) => this.order.compare(a.f.diagnostic, b.f.diagnostic) || compareCodePoints(carrierText(a.f.diagnostic), carrierText(b.f.diagnostic)) || a.index - b.index);
    const ledger = new Map<string, Condition>();
    const stopped = new Map<string, Condition>();
    const judged = new Map<string, Condition>();
    const claims = new Map<string, Condition>();
    const out: { diagnostic: AnalysisDiagnostic; condition: Condition; from: T }[] = [];
    const failure = (found: RuleReport, condition: Condition, from: T): void => {
      const key = `${found.key}\u0000${found.rule}`;
      const before = ledger.get(key) ?? FALSE;
      ledger.set(key, space.or(before, condition));
      const held = space.and(condition, space.not(before));
      if (held === FALSE) return;
      for (const diagnostic of this.failureDiagnostics(found)) out.push({ diagnostic, condition: held, from });
    };
    for (const { f } of ordered) {
      const found = carrierOf(f.diagnostic)!;
      if (found.type === "exercise") {
        this.exercised.set(found.key, space.or(this.exercised.get(found.key) ?? FALSE, f.condition));
        continue;
      }
      if (found.type !== "referrer") {
        failure(found, f.condition, f);
        continue;
      }
      claims.set(found.claim, space.and(claims.get(found.claim) ?? FALSE, space.not(f.condition)));
      let held = space.and(f.condition, space.not(stopped.get(found.subject) ?? FALSE));
      if (found.once !== undefined) {
        const before = judged.get(found.once) ?? FALSE;
        judged.set(found.once, space.or(before, held));
        held = space.and(held, space.not(before));
      }
      if (held === FALSE) continue;
      if (found.failure) {
        stopped.set(found.subject, space.or(stopped.get(found.subject) ?? FALSE, held));
        failure(found.failure, held, f);
      } else {
        claims.set(found.claim, space.or(claims.get(found.claim) ?? FALSE, held));
        if (found.defect) failure(found.defect, held, f);
      }
    }
    for (const f of findings) {
      if (carrierOf(f.diagnostic)) continue;
      const data = f.diagnostic.data as { [RULE_CLAIM]?: string } | undefined;
      const claim = data?.[RULE_CLAIM];
      if (claim === undefined) {
        out.push({ diagnostic: f.diagnostic, condition: f.condition, from: f });
        continue;
      }
      const held = space.and(f.condition, claims.get(claim) ?? FALSE);
      if (held === FALSE) continue;
      const { [RULE_CLAIM]: _claim, ...rest } = data as Record<string, unknown>;
      out.push({ diagnostic: { ...f.diagnostic, data: rest as typeof f.diagnostic.data }, condition: held, from: f });
    }
    return out;
  }

  /** Where an instance of each resource rule was settled by {@link settleConditioned}. */
  readonly exercised = new Map<string, Condition>();

  private decide(found: RuleReport | ReferrerVerdict): AnalysisDiagnostic[] {
    if (found.type === "referrer") return this.referrerVerdict(found);
    if (found.type === "exercise") {
      const known = this.tally.get(found.key);
      if (known) known.exercised ||= found.exercised === true;
      else this.tally.set(found.key, { exercised: found.exercised === true, report: found });
      return [];
    }
    return this.failure(found);
  }

  /** A resource of a kind declaring the referrer rule tallied at `key` holds
   *  in the run: the rule is unexercised, reported as `report`, unless a
   *  referrer exercises it. */
  seen(key: string, order: number, report: AnalysisDiagnostic): void {
    const known = this.referrerTally.get(key);
    if (known) known.seen ??= { order, report };
    else this.referrerTally.set(key, { exercised: false, seen: { order, report } });
  }

  /** The unexercised report of every tallied rule no instance exercised. */
  unexercised(): AnalysisDiagnostic[] {
    const referrer = [...this.referrerTally.values()]
      .filter((each) => !each.exercised && each.seen)
      .sort((a, b) => a.seen!.order - b.seen!.order)
      .map((each) => each.seen!.report);
    return inFamily("ruleAbsence", [...[...this.tally.values()].filter((each) => !each.exercised).map((each) => ruleReportDiagnostic(each.report)), ...referrer]);
  }

  private referrerVerdict(found: ReferrerVerdict): AnalysisDiagnostic[] {
    const exercise = (exercised: boolean): void => {
      if (!found.exercise) return;
      const known = this.referrerTally.get(found.exercise.key);
      if (known) known.exercised ||= exercised;
      else this.referrerTally.set(found.exercise.key, { exercised });
    };
    exercise(found.exercise?.exercised === true);
    this.claims.set(found.claim, false);
    if (this.stopped.has(found.subject)) return [];
    if (found.once !== undefined) {
      if (this.judged.has(found.once)) return [];
      this.judged.add(found.once);
    }
    if (found.failure) {
      this.stopped.add(found.subject);
      return this.failure(found.failure);
    }
    this.claims.set(found.claim, true);
    // A rule that violated plainly ran, whatever its peer set held.
    exercise(found.exercise?.violated === true);
    return found.defect ? this.failure(found.defect) : [];
  }

  private failure(found: RuleReport): AnalysisDiagnostic[] {
    if (!this.ledger.first(found.key, found.rule)) return [];
    return this.failureDiagnostics(found);
  }

  private failureDiagnostics(found: RuleReport): AnalysisDiagnostic[] {
    const anchor = found.module ? this.anchorOf(found.module) : undefined;
    return [
      anchor
        ? {
            severity: SEVERITY[found.report.severity],
            code: found.report.code,
            source: SOURCE,
            message: found.report.message,
            data: { filePath: anchor.filePath, path: anchor.path, rule: found.rule },
          }
        : ruleReportDiagnostic(found),
    ];
  }
}

function carrierOf(d: AnalysisDiagnostic): RuleReport | ReferrerVerdict | undefined {
  const found = (d.data as { ruleReport?: RuleReport | ReferrerVerdict } | undefined)?.ruleReport;
  return d.code === RESOURCE_RULE_REPORT ? found : undefined;
}

/** A rule's report at the declaration of the kind declaring it. */
export function ruleReportDiagnostic(found: RuleReport): AnalysisDiagnostic {
  const { report } = found;
  const diagnostic: AnalysisDiagnostic = {
    severity: SEVERITY[report.severity],
    code: report.code,
    source: SOURCE,
    message: report.message,
    data: {
      resource: { kind: report.definition.kind, name: report.definition.name },
      filePath: report.definition.source,
      path: report.path,
      rule: found.rule,
    },
  };
  return report.path === undefined ? diagnostic : withQuotedPath(diagnostic, report.path);
}

export { RESOURCE_RULES_ANNOTATION };
