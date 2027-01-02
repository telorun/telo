/**
 * What the template bodies an application's declarations run need of what its
 * imports bind openly: each such open read, where a choice, a splice key or a
 * repeat's source some expansion reaches depends on it. The binding is then
 * refused once (`ChoiceReading.bindingRefusal`); an open value no reached
 * decision needs is refused nowhere.
 *
 * A body is read for each declaration running it: the entry's own, each library
 * instance's own, and every entry an expanded body declares, at any depth — each
 * expanded by what it holds, an expression an outer body writes there read in
 * the expansion writing it. A kind constructing its parent through `base:` runs
 * the parent for what the mapping gives it. Only what an expansion takes is read
 * on, and a kind already being expanded on the way is not entered again.
 *
 * Browser-safe.
 */
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { isCompiledValue } from "@telorun/sdk";
import { isExpansionSentinel, isTaggedSentinel } from "@telorun/templating";
import type { AliasResolver } from "./alias-resolver.js";
import type { WrittenExpression } from "./choice-reading.js";
import { holdingOf, isAlternatives, meet, type Holding } from "./conditioned-expansion.js";
import { definitionAtInstance, kindDocumentsAlong } from "./declarer-instance.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { readExpansionSites, type ExpansionSite } from "./expansion-sites.js";
import { hasOwnControllerOrTemplate } from "./extends-resolution.js";
import type { OpenRead } from "./open-reads.js";
import { FALSE, type Condition } from "./presence-condition.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import type { NamedShapeLookup } from "./schema-reference.js";
import { importPathOf } from "./scoped-name-resolver.js";
import {
  createConsumerExpander,
  moduleOf,
  type BodyWriter,
  type ConsumerLift,
} from "./template-consumer-expansion.js";
import { TEMPLATE_BODY_FIELDS, type LoopInstance } from "./template-expansion.js";

/** A declaration that runs, where it does. */
export interface RunningDeclaration {
  readonly manifest: ResourceManifest;
  readonly holding: Holding;
}

/** An open read some reached decision depends on, and where. */
export interface NeededRead {
  readonly open: OpenRead;
  readonly condition: Condition;
}

export interface OpenBodyReadInputs {
  readonly registry: DefinitionRegistry;
  readonly shapes: NamedShapeLookup;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
  readonly rootModules: ReadonlySet<string>;
  /** What a declaration no body wrote is read by. */
  readonly lift: Pick<ConsumerLift, "space" | "declarationsAt" | "valueOutcomes" | "readOutcomes" | "undecidedAt" | "everyOption">;
  /** The declarations that run, what each writes inside itself among them. */
  readonly running: Iterable<RunningDeclaration>;
  /** Documents each running with every declaration it writes, at any depth. */
  readonly documents: Iterable<RunningDeclaration>;
}

/** An entry as the body declaring it writes it. */
interface WrittenEntry {
  readonly writer: BodyWriter;
  /** The entries of the same body, by name. */
  readonly siblings: ReadonlyMap<string, readonly RunningDeclaration[]>;
}

export function openBodyReads(inputs: OpenBodyReadInputs): {
  readonly needed: readonly NeededRead[];
  /** Every expression of a declaration no body wrote a decision reads. */
  readonly reads: readonly WrittenExpression[];
} {
  const { registry, aliases, aliasesByModule, rootModules, lift } = inputs;
  const { space } = lift;
  const tables = { aliases, aliasesByModule };
  const entries = new WeakMap<ResourceManifest, WrittenEntry>();
  /** The elements an expression of an emitted item reads its bindings from. */
  const instances = new WeakMap<object, LoopInstance>();
  const expander = createConsumerExpander({
    registry,
    shapes: inputs.shapes,
    aliases,
    aliasesByModule,
    declarationAt: () => undefined,
    readDeclaration: (declaration) => declaration,
    emitted: (value) => value,
    decidedValue: () => undefined,
    decidedRead: () => undefined,
    runnerAt: (runner, standing) => definitionAtInstance(runner, standing, rootModules, registry, tables),
    judgesTargets: () => false,
    lift: {
      ...lift,
      declarationsAt: (value, at, consumer) => {
        const target = refSentinelTarget(value);
        const named = target && (target.alias === undefined || target.alias === "Self") ? entries.get(at.holder)?.siblings.get(target.name) : undefined;
        return named
          ? named.map(({ manifest, holding }) => ({ declaration: manifest, module: moduleOf(manifest), holding }))
          : lift.declarationsAt(value, at, consumer);
      },
      computedAt: (holder, node, rest, presence) => {
        const source = (node as { source?: unknown }).source;
        const entry = entries.get(holder);
        return entry && typeof source === "string" ? entry.writer.partOf(source, instances.get(node as object) ?? [], rest, presence) : undefined;
      },
      emitted: (value, instance) => {
        const copy = Object.assign(Object.create(Object.getPrototypeOf(value)) as object, value);
        instances.set(copy, instance);
        return copy;
      },
      writtenAt: () => [],
    },
  });
  const sitesByRunner = new Map<ResourceDefinition, ReadonlyMap<unknown, ExpansionSite>>();
  const sitesOf = (runner: ResourceDefinition) => {
    let sites = sitesByRunner.get(runner);
    if (!sites) {
      const { sites: read } = readExpansionSites([runner as unknown as ResourceManifest], [], registry, aliases, aliasesByModule, true);
      sitesByRunner.set(runner, (sites = new Map(read.filter((s) => s.refusal === undefined).map((s) => [s.value, s]))));
    }
    return sites;
  };

  const needed: NeededRead[] = [];
  /** Reads what `manifest` runs where `holding` holds; `within` the kinds being
   *  expanded on the way to it. */
  const run = (manifest: ResourceManifest, holding: Holding, within: ReadonlySet<ResourceDefinition>): void => {
    const module = moduleOf(manifest);
    const own = module === undefined || rootModules.has(module);
    const at = { module, path: importPathOf(manifest) ?? (own ? [] : undefined) };
    for (const { definition, document, standing } of kindDocumentsAlong(manifest, at, registry, tables)) {
      const base = (document as { base?: unknown }).base;
      const runs = hasOwnControllerOrTemplate(document);
      if (!runs && (base === null || typeof base !== "object")) continue;
      if (within.has(definition)) return;
      const inside = new Set(within).add(definition);
      const metadata = { module: standing.module, ...(standing.path && standing.path.length > 0 ? { importPath: [...standing.path] } : {}) };
      if (!runs) {
        const mapped = { ...(base as object), kind: (document as { extends?: string }).extends, metadata: { name: manifest.metadata?.name, ...metadata } } as unknown as ResourceManifest;
        runEntries([mapped], metadata, expander.writerOf(manifest, definition), holding, inside);
        return;
      }
      if (!TEMPLATE_BODY_FIELDS.some((field) => (document as unknown as Record<string, unknown>)[field] !== undefined)) return;
      const expanded = expander.expand(manifest, definition, sitesOf(definition));
      for (const { open, holding: where } of expanded.bound) {
        const condition = space.and(holding.condition, where.condition);
        if (condition !== FALSE) needed.push({ open, condition });
      }
      const body = expanded.expansion.definition as unknown as Record<string, unknown>;
      runEntries(
        TEMPLATE_BODY_FIELDS.map((field) => body[field]),
        metadata,
        expander.writerOf(manifest, definition, expanded.located),
        holding,
        inside,
      );
      return;
    }
  };
  /** Runs every declaration `values`, written by `writer` in the module
   *  `metadata` names, hold. */
  const runEntries = (
    values: readonly unknown[],
    metadata: Record<string, unknown>,
    writer: BodyWriter | undefined,
    within: Holding,
    chain: ReadonlySet<ResourceDefinition>,
  ): void => {
    const siblings = new Map<string, RunningDeclaration[]>();
    const found: RunningDeclaration[] = [];
    const visit = (value: unknown, holding: Holding): void => {
      if (isAlternatives(value)) {
        for (const option of value.options) {
          const held = meet(space, holding, holdingOf(option));
          if (option.present && held.condition !== FALSE) visit(option.value, held);
        }
        return;
      }
      if (value === null || typeof value !== "object" || isTaggedSentinel(value) || isCompiledValue(value) || isExpansionSentinel(value)) return;
      if (Array.isArray(value)) {
        for (const item of value) visit(item, holding);
        return;
      }
      const record = value as Record<string, unknown>;
      if (typeof record.kind === "string") {
        const entry = { ...record, metadata: { ...(record.metadata as object | undefined), ...metadata } } as unknown as ResourceManifest;
        if (writer) entries.set(entry, { writer, siblings });
        found.push({ manifest: entry, holding });
        const { name } = entry.metadata as { name?: unknown };
        if (typeof name === "string") siblings.set(name, [...(siblings.get(name) ?? []), { manifest: entry, holding }]);
      }
      for (const [key, field] of Object.entries(record)) if (key !== "metadata") visit(field, holding);
    };
    for (const value of values) visit(value, within);
    for (const { manifest, holding } of found) run(manifest, holding, chain);
  };

  for (const { manifest, holding } of inputs.running) if (holding.condition !== FALSE) run(manifest, holding, new Set());
  for (const { manifest, holding } of inputs.documents) {
    if (holding.condition === FALSE) continue;
    const { module, importPath } = manifest.metadata as { module?: unknown; importPath?: unknown };
    runEntries([manifest], { module, ...(importPath !== undefined ? { importPath } : {}) }, undefined, holding, new Set());
  }
  return { needed, reads: expander.records.reads };
}
