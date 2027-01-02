/**
 * What a consumer's expansion of a template body refuses, over every
 * configuration at once: `REPEAT_COMPUTED`, `BRANCH_UNDECIDABLE`,
 * `REPEAT_NUMERIC_KEY`, `REPEAT_KEY_DUPLICATE`, and — where no refusal of the
 * same expansion holds — `TEMPLATE_TARGET_UNKNOWN` /
 * `REFERENCE_KIND_MISMATCH`. Each report the lifted expansion makes holds
 * where its consumer is declared and its own holding does; in each branch no
 * configuration takes, the expansion is read at the branch's witness. A
 * finding is rendered in the raw form a configuration's own finding takes —
 * about the declaration it names at its projected path, or about the
 * call-graph node of a consumer written inside another — and the union world
 * places it.
 *
 * Each instance of an imported library has its consumers expanded over the
 * entry's configurations through its own import's binding; what they refuse is
 * written at the entry's import reaching the instance — for a shared library
 * the first present of those it is loaded through — and holds where that
 * import is present and the report's own holding does.
 *
 * A templated entry of a template body is a consumer in turn: what its
 * expansion refuses of a value handed down to it is reported where that value
 * was written, unless an expansion further out reports the same there.
 *
 * Browser-safe.
 */
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import { reportPassBranch } from "./cel-site-judgements.js";
import type { UnreachableBranch } from "./choice-reading.js";
import type { ConditionedCallGraph } from "./conditioned-call-graph.js";
import {
  isAlternatives,
  takenAt,
  type ChoiceDecider,
  type ConditionedDeclaration,
  type ConditionedExpansion,
  type ConditionedView,
  type Holding,
} from "./conditioned-expansion.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { aboutDeclaration } from "./placement.js";
import { FALSE, TRUE, type Condition, type ConditionSpace } from "./presence-condition.js";
import { placeByUnionKeysBy } from "./region-part.js";
import { consumerTargetProblems, reportLead, type HeldReport, type HeldTargets, type Location } from "./template-consumer-expansion.js";
import type { TemplateConsumers } from "./template-consumers.js";
import { parseKeys, pathText } from "./template-expansion.js";
import { upstreamPathOf } from "./template-forward.js";

import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import type { DeadFinding, PassTable, ReadFinding } from "./union-passes.js";

type Keys = readonly (string | number)[];

const SOURCE = "telo-analyzer";

/** A consumer written inside a declaration of the union, and its union keys there. */
export interface NestedConsumer {
  readonly declaration: ConditionedDeclaration;
  readonly unionKeys: Keys;
}

/** One library instance's own consumers, expanded over the entry's
 *  configurations through its import's binding. */
export interface LibraryExpansion {
  readonly expanded: TemplateConsumers;
  /** The entry's imports the instance is loaded through, in load order: in
   *  each configuration the first present reports. */
  readonly reaches: readonly LibraryReach[];
  /** Where the library declares `consumer`. */
  declaredAt(consumer: ResourceManifest): Holding;
  /** Builds the views its consumers' bodies make, each a consumer in turn. */
  views(): readonly ExpandedView[];
  /** Whether `report` is this analysis's to make. */
  reports(report: HeldReport): boolean;
}

/** A forward view, as what its expansion refuses is placed by. */
export interface ExpandedView extends Pick<ConditionedView, "manifest" | "condition" | "links"> {
  readonly consumer: { readonly manifest: ResourceManifest };
  readonly upstream: { readonly manifest: ResourceManifest };
}

/** An entry import a library instance is loaded through. */
export interface LibraryReach {
  /** Where the import is present. */
  readonly holding: Holding;
  /** `text` about the place at `keys` of `holder`, written at that import. */
  anchored(code: string, text: string, holder: ResourceManifest, keys: Keys): AnalysisDiagnostic;
}

/** A refused value, as a cover reads it: where it is written, and where it holds. */
export interface HeldRefusal {
  readonly holder: ResourceManifest;
  readonly path: string;
  readonly condition: Condition;
}

export interface ConsumerExpansionPassInputs {
  readonly union: ConditionedExpansion;
  readonly graph: ConditionedCallGraph;
  readonly registry: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
  /** The entry's consumers expanded over every configuration at once. */
  readonly lifted: TemplateConsumers;
  /** Every consumer written inside a declaration of the union, by manifest. */
  readonly nested: ReadonlyMap<ResourceManifest, NestedConsumer>;
  readonly deadBranches: readonly UnreachableBranch[];
  /** The entry's consumers taken at `branch`'s witness, expanded there. */
  expandAt(branch: UnreachableBranch): TemplateConsumers;
  /** Each library instance the entry's imports reach. */
  readonly libraries: readonly LibraryExpansion[];
}

export interface ConsumerExpansionPass {
  readonly table: PassTable;
  /** Each value refused, where it holds: what else is found there is its consequence. */
  readonly refused: readonly HeldRefusal[];
  /** Each value refused in a branch no configuration takes. */
  readonly deadRefused: ReadonlyMap<UnreachableBranch, readonly HeldRefusal[]>;
}

export function consumerExpansionPass(inputs: ConsumerExpansionPassInputs): ConsumerExpansionPass {
  const { union, graph } = inputs;
  const { space } = union;
  const declarations = new Map<ResourceManifest, ConditionedDeclaration>(union.declarations.map((d) => [d.manifest, d]));
  for (const [manifest, nested] of inputs.nested) declarations.set(manifest, nested.declaration);
  // Each graph node written inside a declaration, by that declaration and its union keys.
  const views = new Map(union.views.map((view) => [view.manifest, view]));
  const nodes = new Map<ConditionedDeclaration, Map<string, string>>();
  for (const node of graph.nodes) {
    if (node.keys.length === 0) continue;
    let byKeys = nodes.get(node.declaration);
    if (!byKeys) nodes.set(node.declaration, (byKeys = new Map()));
    if (!byKeys.has(pathText(node.keys))) byKeys.set(pathText(node.keys), node.id);
  }

  /** `text` about the place at union keys `keys` of `holder`, in the raw form
   *  a configuration's own finding takes where `read` decides each choice. */
  const raw = (code: string, text: string, holder: ResourceManifest, keys: Keys, read: ChoiceDecider): AnalysisDiagnostic => {
    const nested = inputs.nested.get(holder);
    const within = nested?.declaration.declaredIn;
    const id = nested && within ? nodes.get(within)?.get(pathText(nested.unionKeys)) : undefined;
    if (nested && within && id !== undefined) {
      const identity = graph.identityBy(id, read);
      const named = { ...holder, metadata: { ...holder.metadata, name: identity.name } } as ResourceManifest;
      const source = (identity.manifest.metadata as { source?: unknown } | undefined)?.source;
      return aboutDeclaration(
        diagnostic(code, `${reportLead(named)}${text}`, identity.kind, identity.name, source, graph.relativePathBy(id, [...nested.unionKeys, ...keys], read)),
        id,
      );
    }
    const declaration = declarations.get(holder) ?? views.get(holder);
    const at = declaration && !declaration.declaredIn ? placeByUnionKeysBy(union, declaration, keys, read).at : keys;
    const meta = holder.metadata as { name?: unknown; source?: unknown } | undefined;
    return diagnostic(code, `${reportLead(holder)}${text}`, holder.kind, meta?.name, meta?.source, pathText(at));
  };

  const found: ReadFinding[] = [];
  const refused: HeldRefusal[] = [];
  for (const report of inputs.lifted.held) {
    const consumer = declaredOf(report.consumer);
    const held = space.and(consumer.condition, report.holding.condition);
    if (held === FALSE) continue;
    found.push({ held, render: (read) => [raw(report.code, report.text, report.at.holder, report.at.keys, read)] });
    if (report.refusal) refused.push(refusalOf(report, declarations, held));
  }
  for (const { report, held, keys, written } of reportsOfViews(inputs.lifted, views, space)) {
    found.push({ held, render: (read) => [raw(report.code, report.text, report.at.holder, keys, read)] });
    if (report.refusal) refused.push(refusalOf({ ...report, at: written }, declarations, held));
  }
  for (const targets of inputs.lifted.targets) {
    const consumer = declaredOf(targets.consumer);
    const refusedWhere = targets.refusals.reduce<Condition>((acc, h) => space.or(acc, h.condition), FALSE);
    const held = space.and(consumer.condition, space.not(refusedWhere));
    if (held === FALSE) continue;
    found.push({ held, render: (read) => targetFindings(targets, read, (code, text) => raw(code, text, targets.consumer, [], read)) });
  }

  const dead: DeadFinding[] = [];
  const deadRefused = new Map<UnreachableBranch, HeldRefusal[]>();
  for (const branch of inputs.deadBranches) {
    reportPassBranch("consumerExpansion", branch);
    const expanded = inputs.expandAt(branch);
    const inBranch: HeldRefusal[] = [];
    for (const report of expanded.held) {
      dead.push({ branch, render: (read) => [raw(report.code, report.text, report.at.holder, report.at.keys, read)] });
      if (report.refusal) inBranch.push(refusalOf(report, declarations, TRUE));
    }
    for (const targets of expanded.targets) {
      if (targets.refusals.length > 0) continue;
      dead.push({ branch, render: (read) => targetFindings(targets, read, (code, text) => raw(code, text, targets.consumer, [], read)) });
    }
    if (inBranch.length > 0) deadRefused.set(branch, inBranch);
    for (const library of inputs.libraries) {
      const reach = library.reaches.find((r) => takenIn(r.holding, branch));
      if (!reach) continue;
      for (const report of library.expanded.held) {
        if (!library.reports(report) || !takenIn(report.holding, branch) || !takenIn(library.declaredAt(report.consumer), branch)) continue;
        const diagnostic = reach.anchored(report.code, report.text, report.at.holder, report.at.keys);
        dead.push({ branch, render: () => [diagnostic] });
      }
      for (const targets of library.expanded.targets) {
        if (targets.refusals.some((holding) => takenIn(holding, branch)) || !takenIn(library.declaredAt(targets.consumer), branch)) continue;
        dead.push({ branch, render: (read) => targetFindings(targets, read, (code, text) => reach.anchored(code, text, targets.consumer, [])) });
      }
    }
  }

  // Each library instance: what its expansion refuses holds where an import
  // it is loaded through is present, at the first present; a value of its own
  // no configuration decides is the library's own check's.
  for (const library of inputs.libraries) {
    let earlier: Condition = FALSE;
    const ofViews = reportsOfViews(library.expanded, new Map(library.views().map((view) => [view.manifest, view])), space);
    for (const reach of library.reaches) {
      const first = space.and(reach.holding.condition, space.not(earlier));
      earlier = space.or(earlier, reach.holding.condition);
      if (first === FALSE) continue;
      for (const report of library.expanded.held) {
        if (!library.reports(report)) continue;
        const held = space.and(first, report.holding.condition);
        if (held === FALSE) continue;
        const diagnostic = reach.anchored(report.code, report.text, report.at.holder, report.at.keys);
        found.push({ held, render: () => [diagnostic] });
      }
      for (const { report, held: where, written } of ofViews) {
        const held = space.and(first, where);
        if (held === FALSE) continue;
        const diagnostic = reach.anchored(report.code, report.text, written.holder, written.keys);
        found.push({ held, render: () => [diagnostic] });
      }
      for (const targets of library.expanded.targets) {
        const refusedWhere = targets.refusals.reduce<Condition>((acc, h) => space.or(acc, h.condition), FALSE);
        const held = space.and(space.and(first, library.declaredAt(targets.consumer).condition), space.not(refusedWhere));
        if (held === FALSE) continue;
        found.push({ held, render: (read) => targetFindings(targets, read, (code, text) => reach.anchored(code, text, targets.consumer, [])) });
      }
    }
  }
  return { table: { found, dead }, refused, deadRefused };

  /** Where `consumer` is declared. */
  function declaredOf(consumer: ResourceManifest): ConditionedDeclaration {
    const declaration = declarations.get(consumer);
    if (!declaration) {
      throw new Error(`internal: the lifted expansion holds a consumer ${String(consumer.kind)}/${String(consumer.metadata?.name)} the union declares nowhere.`);
    }
    return declaration;
  }

  /** Whether `holding` is taken in `branch`, read at its witness. */
  function takenIn(holding: Holding, branch: UnreachableBranch): boolean {
    return takenAt(space, holding.condition, holding.path, branch.baseline, branch.forcing);
  }

  /** The `targets:` problems of an expansion's body as `read` decides it. */
  function targetFindings(
    targets: HeldTargets,
    read: ChoiceDecider,
    at: (code: string, text: string) => AnalysisDiagnostic,
  ): AnalysisDiagnostic[] {
    return liftedTargetProblems(targets, read, inputs.registry, inputs.aliases, inputs.aliasesByModule).map((problem) =>
      at(problem.code, problem.text),
    );
  }
}

/** What a view's expansion refuses: about the view at `keys`, and about the
 *  value its consumer wrote at `written` — the consumer itself, for what a body
 *  wrote. */
interface ViewReport {
  readonly report: HeldReport;
  readonly held: Condition;
  readonly keys: Keys;
  readonly written: Location;
}

/**
 * What the views of `expanded`'s consumers refuse, each where it holds: a value
 * the run settles is the run's, and a place an expansion further out reports
 * under the same code is that one's.
 */
function reportsOfViews(expanded: TemplateConsumers, views: ReadonlyMap<ResourceManifest, ExpandedView>, space: ConditionSpace): ViewReport[] {
  const claimed = new Map<string, Condition>();
  const claim = (code: string, { holder, keys }: Location, held: Condition): Condition => {
    const meta = holder.metadata as { name?: unknown; source?: unknown } | undefined;
    const key = JSON.stringify([code, meta?.name, meta?.source, pathText(keys)]);
    const known = claimed.get(key) ?? FALSE;
    claimed.set(key, space.or(known, held));
    return space.and(held, space.not(known));
  };
  for (const report of expanded.held) claim(report.code, report.at, report.holding.condition);
  return expanded.ofViews().flatMap((report): ViewReport[] => {
    const view = views.get(report.consumer);
    if (!view || (report.open && !report.unsettled)) return [];
    const handed = report.at.holder === report.consumer ? handedFrom(view, report.at.keys, views) : report.at;
    const held = claim(report.code, handed ?? { holder: report.consumer, keys: [] }, space.and(view.condition, report.holding.condition));
    if (held === FALSE) return [];
    return [{ report, held, keys: handed ? report.at.keys : [], written: handed ?? { holder: view.consumer.manifest, keys: [] } }];
  });
}

/** Where the consumer of `view` wrote the value it holds at `keys`; undefined
 *  for one a body on the way wrote. */
function handedFrom(view: ExpandedView, keys: Keys, views: ReadonlyMap<ResourceManifest, ExpandedView>): Location | undefined {
  let path = pathText(keys);
  let holder = view.manifest;
  for (let at: ExpandedView | undefined = view; at; at = views.get(holder)) {
    const from = upstreamPathOf(at.links, path, "");
    if (from === undefined) return undefined;
    path = from;
    holder = at.upstream.manifest;
  }
  return { holder, keys: parseKeys(path) };
}

/** The `targets:` problems of a lifted expansion's body as `read` decides it. */
function liftedTargetProblems(
  targets: HeldTargets,
  read: ChoiceDecider,
  registry: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
): { readonly code: string; readonly text: string }[] {
  return consumerTargetProblems(registry, aliases, aliasesByModule, targets.runner as ResourceDefinition, decidedTargets(targets.definition, read));
}

/** A refused value's cover: where the report is written in its holder's
 *  document — a consumer written inside a declaration covered at that one. */
function refusalOf(
  report: HeldReport,
  declarations: ReadonlyMap<ResourceManifest, ConditionedDeclaration>,
  condition: Condition,
): HeldRefusal {
  return { holder: declarations.get(report.at.holder)?.declaredIn?.manifest ?? report.at.holder, path: pathText(report.at.written ?? report.at.keys), condition };
}

/** What `targets:` problems read of a lifted body — its `targets:`, `run:` and
 *  each `resources:` entry's kind and name — with each choice decided by `read`. */
function decidedTargets(definition: ResourceManifest, read: ChoiceDecider): ResourceManifest {
  const body = definition as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = { ...body };
  for (const field of ["targets", "run"]) {
    const value = decided(body[field], read, true);
    if (value.present) out[field] = value.value;
    else delete out[field];
  }
  const resources = decided(body.resources, read, false);
  if (resources.present && Array.isArray(resources.value)) {
    out.resources = resources.value.map((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
      const copy: Record<string, unknown> = { ...(entry as Record<string, unknown>) };
      for (const field of ["kind", "metadata"]) {
        const value = decided(copy[field], read, true);
        if (value.present) copy[field] = value.value;
        else delete copy[field];
      }
      return copy;
    });
  } else if (!resources.present) delete out.resources;
  return out as unknown as ResourceManifest;
}

/** `value` with its choices decided by `read`: every one beneath it when
 *  `deep`, else those on the way to it and to each item of a list. */
function decided(value: unknown, read: ChoiceDecider, deep: boolean): { present: boolean; value?: unknown } {
  while (isAlternatives(value)) {
    const option = value.options.find((o) => read.taken(o));
    if (!option?.present) return { present: false };
    value = option.value;
  }
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const item of value) {
      const r = deep ? decided(item, read, true) : settled(item, read);
      if (r.present) items.push(r.value);
    }
    return { present: true, value: items };
  }
  if (deep && value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const record: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(value)) {
      const r = decided(field, read, true);
      if (r.present) record[key] = r.value;
    }
    return { present: true, value: record };
  }
  return { present: true, value };
}

/** `value` with the choices on the way to it decided by `read`. */
function settled(value: unknown, read: ChoiceDecider): { present: boolean; value?: unknown } {
  while (isAlternatives(value)) {
    const option = value.options.find((o) => read.taken(o));
    if (!option?.present) return { present: false };
    value = option.value;
  }
  return { present: true, value };
}

function diagnostic(code: string, message: string, kind: unknown, name: unknown, source: unknown, path: string): AnalysisDiagnostic {
  return {
    severity: DiagnosticSeverity.Error,
    code,
    source: SOURCE,
    message,
    data: {
      resource: { kind, name },
      ...(typeof source === "string" ? { filePath: source } : {}),
      path,
    },
  };
}
