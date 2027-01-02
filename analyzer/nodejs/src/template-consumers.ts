/**
 * A TEMPLATE BODY AS EACH CONSUMER EXPANDS IT, for `telo check`.
 *
 * Every declaration of the entry's own modules whose kind runs a template body
 * holding an expansion construct gets that body expanded by what the consumer
 * wrote, through the one expansion the kernel also runs at the instance's
 * `init()` (`template-consumer-expansion.ts`). This file is the analyzer's
 * seams: a reference resolved where its holder wrote it, and an
 * emitted item's forwarded value as a marker the forward views are built over.
 *
 * What the consumer is owed is reported where it wrote it: `REPEAT_COMPUTED`,
 * `BRANCH_UNDECIDABLE`, `REPEAT_NUMERIC_KEY`, `REPEAT_KEY_DUPLICATE`.
 *
 * Browser-safe.
 */
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import type { NamedShapeLookup } from "./schema-reference.js";
import { moduleScopedDefResolver, type AliasResolver } from "./alias-resolver.js";
import { listRequests } from "./declaration-requests.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { readExpansionSites, type ExpansionSite } from "./expansion-sites.js";
import { definitionAtInstance } from "./declarer-instance.js";
import type { ReadValue, WrittenExpression } from "./choice-reading.js";
import type { ModuleRead } from "./decision-reads.js";
import { controllerBearingAncestor, hasOwnControllerOrTemplate } from "./extends-resolution.js";
import { isForwardedDeclaration } from "./forwarded-declaration.js";
import { definitionInScope, moduleAliasScope } from "./module-alias-scope.js";
import { isModuleKind } from "./module-kinds.js";
import { isKindDocumentOrImport } from "./system-kinds.js";
import { namedShapeReading } from "./named-shape-reading.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { isResolvedReference } from "./resolved-reference.js";
import { isInjectedDeclaration } from "./resource-input.js";
import { declarationOf, resolveReferenceOutcome, type NameResolution } from "./reference-resolution.js";
import {
  createConsumerExpander,
  forwardMarker,
  selfForwardMarker,
  moduleOf,
  type ConsumerExpansion,
  type ConsumerLift,
  type HeldReport,
  type HeldTargets,
} from "./template-consumer-expansion.js";
import { holdsTemplateConstructs } from "./template-definition-check.js";
import type { AnalysisDiagnostic } from "./types.js";
import type { ViewBinding } from "./view-binding.js";
import { writerOfReference, type WrittenReferences } from "./written-references.js";

export type { ConsumerExpansion } from "./template-consumer-expansion.js";

export interface TemplateConsumers {
  /** The consumer's expanded runner body, by consumer. */
  readonly expansions: ReadonlyMap<ResourceManifest, ConsumerExpansion>;
  readonly diagnostics: readonly AnalysisDiagnostic[];
  /** Every expression a decision reads in a consumer's own values: the
   *  configuration reading takes their dimensions. */
  readonly reads: readonly WrittenExpression[];
  /** Each value refused as computed or undecided: what else is found there is
   *  its consequence. */
  readonly refused: readonly { readonly holder: ResourceManifest; readonly path: string }[];
  /** The refusals whose value no configuration decides. */
  readonly open: ReadonlySet<AnalysisDiagnostic>;
  /** LIFTED: every report, each where it holds relative to its consumer. */
  readonly held: readonly HeldReport[];
  /** LIFTED: every expansion whose `targets:` are judged. */
  readonly targets: readonly HeldTargets[];
  /** LIFTED: what the views expanded so far refuse, each about its view — and
   *  not where an earlier report says the same. */
  readonly ofViews: () => readonly HeldReport[];
  /** The body `holder` runs as it expands it: a consumer's expansion, or — for
   *  a view a body entry of one makes — that of the declaration the view is,
   *  whose refusals are {@link ofViews}. Nothing for a body holding no
   *  construct, or one no reading of `holder` decides. `standing` is the
   *  declaration a view stands for, as the body writes it: which instance of
   *  its module the runner is read in. */
  expansionOf(holder: ResourceManifest, runner: ResourceDefinition, standing?: ResourceManifest): ConsumerExpansion | undefined;
  /** What `holder` — a consumer, or a view a body entry of one makes — gives
   *  each expression `runner`'s body reads, read as the expansion reads it. */
  bindingOf(holder: ResourceManifest, runner: ResourceDefinition, standing?: ResourceManifest): ViewBinding;
}

export interface TemplateConsumerInputs {
  /** The declarations whose consumers are expanded. */
  readonly manifests: readonly ResourceManifest[];
  /** What a reference a consumer's value holds resolves to. */
  readonly names: NameResolution;
  readonly registry: DefinitionRegistry;
  /** The named shapes a schema `$ref` names; the registry's when absent. */
  readonly shapes?: NamedShapeLookup;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
  readonly rootModules: ReadonlySet<string>;
  /** The value `source`, written in `holder`, has in the configuration being
   *  analysed, as the expansion's own `decidedValue` seam answers. */
  readonly decidedValue: (holder: ResourceManifest, source: string) => ReadValue | undefined;
  /** What `read`, one the body of `runner` makes of its own module's inputs or
   *  needs, finds there, as the expansion's own `decidedRead` seam answers. */
  readonly decidedRead: (runner: ResourceManifest, read: ModuleRead) => ReadValue | undefined;
  /** Whether a consumer's `targets:` are judged on its expansion (those of a
   *  dependency's template; the entry's own are judged at the definition). */
  readonly judgesTargets?: (runner: ResourceDefinition) => boolean;
  /** The modules whose consumers are expanded (default: `rootModules`). */
  readonly consumerModules?: ReadonlySet<string>;
  /** Only these consumers are expanded (default: every one of `manifests`). */
  readonly only?: ReadonlySet<ResourceManifest>;
  /** LIFTED: each consumer expanded over every configuration at once — its
   *  values the union's, every choice inside them an option node. */
  readonly lift?: ConsumerLift;
  /** A declaration as it is read past a reference, where that is not among
   *  `manifests`' own shapes. */
  readonly readDeclaration?: (declaration: ResourceManifest) => ResourceManifest;
  /** What a reference names where its holder wrote it, in every module
   *  instance — read in place of `names`, which holds the analysed modules'
   *  own alone. */
  readonly references?: WrittenReferences;
}

/** Expand every consumer's runner body. */
export function readTemplateConsumers(inputs: TemplateConsumerInputs): TemplateConsumers {
  const { manifests, registry, aliases, aliasesByModule, rootModules } = inputs;
  const consumerModules = inputs.consumerModules ?? rootModules;
  const scopes = { aliasesByModule, rootModules };
  const resolveDef = moduleScopedDefResolver<ResourceDefinition>(registry, aliases, scopes);
  const { names } = inputs;
  const manifestsRead = new Set(manifests);
  const expansions = new Map<ResourceManifest, ConsumerExpansion>();
  const sitesByRunner = new Map<ResourceDefinition, Map<unknown, ExpansionSite>>();

  const expanderOf = (ofViews = false) => createConsumerExpander({
    ofViews,
    registry,
    ...(inputs.shapes ? { shapes: inputs.shapes } : {}),
    aliases,
    aliasesByModule,
    declarationAt: (value, at) => {
      // A dependency's declaration as written still holds the `!ref`.
      const reference = isResolvedReference(value) ? value : refSentinelTarget(value);
      if (!reference) return undefined;
      if (inputs.references) return inputs.references.named(value, at.holder)?.[0];
      const module = moduleOf(at.holder);
      const scope = moduleAliasScope(at.holder.metadata, aliases, aliasesByModule);
      const declaration = declarationOf(resolveReferenceOutcome(
        names,
        reference,
        module,
        (alias) => scope?.moduleForAlias(alias),
        undefined,
        at.holder,
      ));
      const writer = writerOfReference(value);
      return { declaration, module: declaration ? moduleOf(declaration) : undefined, ...(writer ? { writer } : {}) };
    },
    readDeclaration: inputs.readDeclaration ?? namedShapeReading(listRequests(manifests)),
    emitted: (value, instance, forward, self) =>
      forward ? forwardMarker(forward) : self ? selfForwardMarker(value, self) : value,
    decidedValue: (holder, source) => inputs.decidedValue(holder, source),
    decidedRead: inputs.decidedRead,
    runnerAt: (runner, standing) => definitionAtInstance(runner, standing, rootModules, registry, { aliases, aliasesByModule }),
    ...(inputs.lift ? { lift: inputs.lift } : {}),
    judgesTargets:
      inputs.judgesTargets ??
      ((runner) => {
        const module = moduleOf(runner as unknown as ResourceManifest);
        return module !== undefined && !rootModules.has(module);
      }),
  });

  const constructed = new Map<ResourceDefinition, boolean>();
  const holdsConstructs = (runner: ResourceDefinition): boolean => {
    let known = constructed.get(runner);
    if (known === undefined) constructed.set(runner, (known = holdsTemplateConstructs(runner as unknown as ResourceManifest)));
    return known;
  };
  const sitesOf = (runner: ResourceDefinition): Map<unknown, ExpansionSite> => {
    let sites = sitesByRunner.get(runner);
    if (!sites) {
      const reading = readExpansionSites([runner as unknown as ResourceManifest], [], registry, aliases, aliasesByModule, true);
      sites = new Map(reading.sites.filter((s) => s.refusal === undefined).map((s) => [s.value, s]));
      sitesByRunner.set(runner, sites);
    }
    return sites;
  };
  const expander = expanderOf();
  for (const consumer of manifests) {
    if (!isConsumer(consumer, consumerModules) || (inputs.only && !inputs.only.has(consumer))) continue;
    const definition = definitionInScope<ResourceDefinition>(
      registry,
      consumer.kind,
      consumer.metadata,
      aliases,
      aliasesByModule,
    );
    if (!definition || definition.kind !== "Telo.Definition") continue;
    // A `base:` child runs its parent's body over the mapping, which is no value
    // the consumer wrote at one place.
    if (!hasOwnControllerOrTemplate(definition) && (definition as { base?: unknown }).base != null) continue;
    const runner = hasOwnControllerOrTemplate(definition)
      ? definition
      : controllerBearingAncestor(definition, resolveDef);
    if (!runner || !holdsConstructs(runner)) continue;
    expansions.set(consumer, expander.expand(consumer, runner, sitesOf(runner)));
  }
  let viewExpander: ReturnType<typeof expanderOf> | undefined;
  const viewExpansions = new Map<ResourceManifest, Map<ResourceDefinition, ConsumerExpansion>>();
  const viewExpansionOf = (view: ResourceManifest, runner: ResourceDefinition, standing?: ResourceManifest): ConsumerExpansion => {
    let byRunner = viewExpansions.get(view);
    if (!byRunner) viewExpansions.set(view, (byRunner = new Map()));
    let expansion = byRunner.get(runner);
    if (!expansion) byRunner.set(runner, (expansion = (viewExpander ??= expanderOf(true)).expand(view, runner, sitesOf(runner), standing)));
    return expansion;
  };
  return {
    expansions,
    diagnostics: expander.records.diagnostics,
    reads: expander.records.reads,
    refused: expander.records.refused,
    open: expander.records.open,
    held: expander.records.held,
    targets: expander.records.targets,
    ofViews: () => viewExpander?.records.held ?? [],
    expansionOf: (holder, runner, standing) => {
      const known = expansions.get(holder);
      if (known || manifestsRead.has(holder) || !holdsConstructs(runner)) return known;
      const expansion = viewExpansionOf(holder, runner, standing);
      return expansion.refused && expansion.bound.length === 0 ? undefined : expansion;
    },
    bindingOf: (holder, runner, standing) => expander.binding(holder, runner, standing),
  };
}

function isConsumer(m: ResourceManifest, consumerModules: ReadonlySet<string>): boolean {
  if (typeof m.kind !== "string" || typeof m.metadata?.name !== "string") return false;
  if (isModuleKind(m.kind) || isKindDocumentOrImport(m)) return false;
  if (isForwardedDeclaration(m) || isInjectedDeclaration(m)) return false;
  const module = (m.metadata as { module?: unknown }).module;
  return typeof module !== "string" || consumerModules.has(module);
}
