/**
 * What a consumer's expansion of a template body refuses, over every
 * configuration at once: `REPEAT_COMPUTED`, `BRANCH_UNDECIDABLE`,
 * `REPEAT_NUMERIC_KEY`, `REPEAT_KEY_DUPLICATE`, and — where no refusal of the
 * same expansion holds — `TEMPLATE_TARGET_UNKNOWN` /
 * `TEMPLATE_TARGETS_CAPABILITY`. Each report the lifted expansion makes holds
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
  type Holding,
} from "./conditioned-expansion.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { aboutDeclaration } from "./placement.js";
import { FALSE, TRUE, type Condition } from "./presence-condition.js";
import type { EntryImport } from "./reaching-import.js";
import { placeByUnionKeysBy } from "./region-part.js";
import { consumerTargetProblems, reportLabel, type HeldReport, type HeldTargets } from "./template-consumer-expansion.js";
import type { TemplateConsumers } from "./template-consumers.js";
import { pathText } from "./template-expansion.js";

import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import type { DeadFinding, PassTable, ReadFinding } from "./union-passes.js";

type Keys = readonly (string | number)[];

const SOURCE = "telo-analyzer";

/** A consumer written inside a declaration of the union, and its union keys there. */
export interface NestedConsumer {
  readonly declaration: ConditionedDeclaration;
  readonly unionKeys: Keys;
}

/** An import of the entry's own modules, and where it is present. */
export interface HeldEntryImport extends EntryImport {
  readonly holding: Holding;
}

/** One library instance's own consumers, expanded over the entry's
 *  configurations through its import's binding. */
export interface LibraryExpansion {
  readonly expanded: TemplateConsumers;
  /** The entry's imports the instance is loaded through, in load order: in
   *  each configuration the first present reports. */
  readonly reaches: readonly LibraryReach[];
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
        diagnostic(code, `${reportLabel(named)}: ${text}`, identity.kind, identity.name, source, graph.relativePathBy(id, [...nested.unionKeys, ...keys], read)),
        id,
      );
    }
    const declaration = declarations.get(holder);
    const at = declaration && !declaration.declaredIn ? placeByUnionKeysBy(union, declaration, keys, read).at : keys;
    const meta = holder.metadata as { name?: unknown; source?: unknown } | undefined;
    return diagnostic(code, `${reportLabel(holder)}: ${text}`, holder.kind, meta?.name, meta?.source, pathText(at));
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
        if (report.open || !takenIn(report.holding, branch)) continue;
        const diagnostic = reach.anchored(report.code, report.text, report.at.holder, report.at.keys);
        dead.push({ branch, render: () => [diagnostic] });
      }
      for (const targets of library.expanded.targets) {
        if (targets.refusals.some((holding) => takenIn(holding, branch))) continue;
        dead.push({ branch, render: (read) => targetFindings(targets, read, (code, text) => reach.anchored(code, text, targets.consumer, [])) });
      }
    }
  }

  // Each library instance: what its expansion refuses holds where an import
  // it is loaded through is present, at the first present; one chained to an
  // open binding is the configuration reading's one refusal there.
  for (const library of inputs.libraries) {
    let earlier: Condition = FALSE;
    for (const reach of library.reaches) {
      const first = space.and(reach.holding.condition, space.not(earlier));
      earlier = space.or(earlier, reach.holding.condition);
      if (first === FALSE) continue;
      for (const report of library.expanded.held) {
        if (report.open) continue;
        const held = space.and(first, report.holding.condition);
        if (held === FALSE) continue;
        const diagnostic = reach.anchored(report.code, report.text, report.at.holder, report.at.keys);
        found.push({ held, render: () => [diagnostic] });
      }
      for (const targets of library.expanded.targets) {
        const refusedWhere = targets.refusals.reduce<Condition>((acc, h) => space.or(acc, h.condition), FALSE);
        const held = space.and(first, space.not(refusedWhere));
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
