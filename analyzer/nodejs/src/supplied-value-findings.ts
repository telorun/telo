/**
 * The values a library types through a resource input
 * (`x-telo-value-schema-from` whose location crosses one), judged where the
 * input is supplied: their shape, and the variables of the addresses they hold.
 *
 * The library's own check types nothing past an input, since what stands there
 * is its importer's. So each library is read ONCE, over its own configurations,
 * for the values whose location stops at one of its inputs, each with what is
 * still to read past it; an import continues that reading in what it supplies.
 * One supplying its own library's input hands the value on to that library's
 * importer, so a value is typed by the declaration finally supplied and is
 * reported once, at the import of the entry's own modules supplying it. A
 * library is never analysed again for an import: the cost of one is its values
 * alone, and a library declaring no input, or holding no such value, is free.
 *
 * Each value holds under a condition of its library's own space; an import
 * carries it into the importer's through what the import says of the library's
 * dimensions, as `omitted-input-references.ts` does. What an import computes
 * decides none, so a refusal also names the library's configurations its value
 * holds in.
 *
 * Browser-safe.
 */
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { isCompiledValue } from "@telorun/sdk";
import { isExpansionSentinel, isTaggedSentinel } from "@telorun/templating";
import type { AliasResolver } from "./alias-resolver.js";
import type { AnalysisRegistry } from "./analysis-registry.js";
import { relocatePath } from "./choice-expansion.js";
import { readChoices } from "./choice-reading.js";
import { choiceScopeOf } from "./choice-scope.js";
import { expandUnion, isAlternatives, type ConditionedDeclaration } from "./conditioned-expansion.js";
import {
  ABSENT,
  assignmentKey,
  configurationUniverse,
  describeClauses,
  needDimensionKey,
  PRESENT,
  resourceInputDimension,
  type Assignment,
  type Dimension,
} from "./configuration-dimensions.js";
import type { VaryingShapeClasses } from "./definition-reference-reach.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { slotValueSites } from "./derived-slots.js";
import { readExpansionSites, type ExpansionSite } from "./expansion-sites.js";
import { heldEntryImports, suppliedInputAnchor, suppliedName, suppliesKind, type HeldEntryImport } from "./held-entry-imports.js";
import { suppliedInputMeaning } from "./input-requirements.js";
import { isKindDocument } from "./kind-declaration.js";
import { printedKindOf } from "./kind-spelling.js";
import { projectionModules } from "./invocation-contract.js";
import type { LibraryDeclarations } from "./library-declarations.js";
import { definitionInScope, moduleAliasScope } from "./module-alias-scope.js";
import type { ModuleDocuments } from "./module-documents.js";
import { isModuleKind } from "./module-kinds.js";
import { drawOutNamedInlines } from "./named-inline-declarations.js";
import { needSupplyOf } from "./need-type.js";
import { nestedDeclarationsOf, recordsBeneath, type NestedDeclaration } from "./nested-declarations.js";
import { optionViews } from "./option-views.js";
import { typedPathParamsProblems } from "./path-params-slot.js";
import { ConditionSpace, FALSE, TRUE, type Condition, type TranslationMeaning } from "./presence-condition.js";
import { importAnchoredDiagnostic } from "./reaching-import.js";
import { isResolvedReference, resolvedReference } from "./resolved-reference.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { isInjectedDeclaration, readResourceInputs, readSuppliedResources, type ResourceInput } from "./resource-input.js";
import { valueTypeRefusalCode } from "./schema-error-report.js";
import { judgePlan, resolveJudgement } from "./schema-judge.js";
import {
  inputCrossingsAt,
  suppliedValuesAt,
  type DeclarationValue,
  type InputCrossing,
  type ProjectionScope,
  type ProjectionTrail,
} from "./schema-projection.js";
import { SCHEMA_NESTING_EXCEEDED, schemaNestingExceededMessage } from "./schema-validation.js";
import { scopedImportIndex } from "./scoped-import-index.js";
import type { ScopeSite } from "./scope-address.js";
import { fieldsAt, ModuleUnion, type SettledModule } from "./settled-module.js";
import { templateBodyEntries } from "./template-body.js";
import { holdsTemplateConstructs } from "./template-definition-check.js";
import { parseKeys, pathText } from "./template-expansion.js";
import { nestedConsumerManifest } from "./template-forward.js";
import type { PassFinding } from "./union-passes.js";
import { valueSitesJudgement } from "./validate-value-schema.js";
import {
  reachedTypesOf,
  readValueSchemaLocations,
  valueSchemaSlotFields,
  valueSchemaSlots,
  whereHolding,
  type LocationCondition,
  type ValueSchemaMember,
  type ValueSchemaSlot,
} from "./value-schema-slot.js";

type Keys = readonly (string | number)[];

/** A value of a library whose type a resource input supplies. */
interface InputTypedValue {
  /** Where it holds, in the space it was read in. */
  readonly condition: Condition;
  /** Where it holds over the library holding it. */
  readonly home: { readonly library: LibraryConfigurations; readonly condition: Condition };
  /** The library holding it. */
  readonly module: string;
  /** The declaration holding it, as a message names it. */
  readonly label: string;
  /** That declaration, as a run holds the fields its slot reads. */
  readonly subject: ResourceManifest;
  readonly slot: ValueSchemaSlot;
  /** The member of the reached type its location names. */
  readonly member?: ValueSchemaMember;
  /** What its location asks for a type under. */
  readonly when?: readonly LocationCondition[];
  /** The input its location stops at, and what is left to read past it. */
  readonly crossing: InputCrossing;
  /** The import each library between its own and the reader was entered
   *  through. */
  readonly trail: ProjectionTrail;
  /** What each reference the value holds names in its library. */
  readonly named: ReadonlyMap<object, Record<string, any>>;
}

/** The configurations of one library. */
interface LibraryConfigurations {
  readonly space: ConditionSpace;
  readonly dimensions: ReadonlyMap<string, Dimension>;
}

/** What a library's own configurations hold of values typed by its inputs. */
interface LibraryInputValues extends LibraryConfigurations {
  /** Its inputs, each by its kind, canonical. */
  readonly inputs: ReadonlyMap<string, string>;
  readonly values: readonly InputTypedValue[];
}

/** What a reading of the imported libraries needs of the analysis around it. */
export interface LibraryValueScope {
  readonly registry: AnalysisRegistry;
  readonly documents: readonly ModuleDocuments[];
  readonly libraries: LibraryDeclarations;
  readonly scopeFieldsOf: (holder: ResourceManifest) => readonly string[];
  /** The importer's documents a library's choices are scoped by. */
  readonly importer: readonly ResourceManifest[];
  /** The named shapes some configuration of the analysis varies; absent, none. */
  readonly varying?: VaryingShapeClasses<Condition>;
}

/**
 * The values of every imported library typed through one of its resource
 * inputs: each library read once, when an import of it is first judged.
 */
export class LibraryValues {
  private readonly read = new Map<ModuleDocuments, LibraryInputValues>();
  private readonly active = new Set<ModuleDocuments>();
  private readonly slots = new Map<string, readonly ValueSchemaSlot[]>();

  constructor(private readonly scope: LibraryValueScope) {}

  /** Whether some imported library declares a resource input at all. */
  get some(): boolean {
    return this.scope.documents.some((library) => declaredInputs(library).length > 0);
  }

  /** What the library `entry` imports holds, when `entry` supplies an input of
   *  it a value is typed through. */
  suppliedBy(entry: ResourceManifest): LibraryInputValues | undefined {
    const { resolvedModule, resolvedSource } = entry.metadata as unknown as { resolvedModule?: string; resolvedSource?: string };
    if ((entry as { resources?: unknown }).resources === undefined) return undefined;
    const documents =
      this.scope.documents.find((library) => library.sourceId === resolvedSource) ??
      this.scope.documents.find((library) => library.module === resolvedModule);
    if (!documents) return undefined;
    const known = this.of(documents);
    return known && known.values.length > 0 ? known : undefined;
  }

  private of(documents: ModuleDocuments): LibraryInputValues | undefined {
    const known = this.read.get(documents);
    if (known) return known;
    const inputs = declaredInputs(documents);
    // A library reached again through itself is the import cycle's refusal.
    if (inputs.length === 0 || this.active.has(documents)) return undefined;
    this.active.add(documents);
    try {
      const { module } = documents;
      const { varying } = this.scope;
      const { defs, aliases, aliasesByModule } = this.tables(module);
      const read = () => {
        const manifests = this.withImportTargets(documents);
        return this.holdsCandidate(module, manifests)
          ? this.valuesOf(module, manifests)
          : { space: new ConditionSpace([]), dimensions: new Map<string, Dimension>(), values: [] };
      };
      const kinds = moduleAliasScope({ module }, aliases, aliasesByModule);
      const found: LibraryInputValues = {
        // A shape varies over the analysis's configurations, which the library's
        // own do not name: a slot is read wherever any of them declares it.
        ...(varying ? defs.withConditionedReach(varying, read) : read()),
        inputs: new Map(inputs.map(({ name, kind }) => [name, kinds.resolveKind(kind) ?? kind])),
      };
      this.read.set(documents, found);
      return found;
    } finally {
      this.active.delete(documents);
    }
  }

  /** The library's documents, each import naming the module it reaches: a
   *  library's own are held as written. */
  private withImportTargets({ module, manifests }: ModuleDocuments): readonly ResourceManifest[] {
    const { defs, aliases, aliasesByModule } = this.tables(module);
    const modules = projectionModules(defs, aliases, { aliasesByModule, rootModules: new Set([module]) });
    return manifests.map((m) => {
      const { name, resolvedModule } = (m.metadata ?? {}) as { name?: unknown; resolvedModule?: unknown };
      if (m.kind !== "Telo.Import" || resolvedModule !== undefined || typeof name !== "string") return m;
      const target = modules.moduleForAlias(module, name);
      return target === undefined ? m : ({ ...m, metadata: { ...m.metadata, resolvedModule: target } } as ResourceManifest);
    });
  }

  /** Whether `manifests` write, in any option, a declaration of a kind holding
   *  a typed value, or an import handing on what a library types one by. */
  private holdsCandidate(module: string, manifests: readonly ResourceManifest[]): boolean {
    let found = manifests.some((m) => m.kind === "Telo.Definition" && this.basedSlots(m, module).length > 0);
    eachRecord(manifests, (record) => {
      if (found || typeof record.kind !== "string" || isResolvedReference(record)) return;
      found =
        record.kind === "Telo.Import"
          ? this.suppliedBy(record as unknown as ResourceManifest) !== undefined
          : this.slotsOf(record.kind, module).length > 0;
    });
    return found;
  }

  private basedSlots(definition: ResourceManifest, module: string): readonly ValueSchemaSlot[] {
    const { base, extends: parent } = definition as { base?: unknown; extends?: unknown };
    return base !== undefined && typeof parent === "string" ? this.slotsOf(parent, module) : [];
  }

  /** The value slots of the kind `kind` names in the scope of `module`. */
  private slotsOf(kind: string, module: string): readonly ValueSchemaSlot[] {
    const key = `${module}\0${kind}`;
    let known = this.slots.get(key);
    if (!known) {
      const { defs, aliases, aliasesByModule } = this.tables(module);
      const definition = definitionInScope<ResourceDefinition>(defs, kind, { module }, aliases, aliasesByModule);
      const schema = defs.effectiveSchemaOf(definition) as Record<string, any> | undefined;
      this.slots.set(key, (known = schema ? valueSchemaSlots(schema) : []));
    }
    return known;
  }

  private tables(module: string) {
    const ctx = this.scope.registry.forModule(module)._context();
    return {
      defs: ctx.definitions!,
      aliases: ctx.aliases!,
      aliasesByModule: ctx.aliasesByModule ?? new Map<string, AliasResolver>(),
    };
  }

  private valuesOf(
    module: string,
    manifests: readonly ResourceManifest[],
  ): LibraryConfigurations & { values: InputTypedValue[] } {
    const { scope } = this;
    const tables = this.tables(module);
    const sentinels = manifests.filter(isExpansionSentinel);
    const declarations = manifests.filter((m) => !sentinels.includes(m));
    const choices = readChoices(declarations, sentinels, choiceScopeOf(declarations, scope.registry.forModule(module), scope.importer));
    const dimensions = [...choices.dimensions, ...this.handedOnDimensions(manifests, choices.dimensions)];
    const space = new ConditionSpace(dimensions);
    const union = expandUnion(manifests, space, choices.branchConditions(space), undefined, true, choices.unreachable);
    drawOutNamedInlines(union, tables);
    const reading = new ModuleUnion(union, {
      ...tables,
      rootModules: new Set([module]),
      libraries: withoutModule(scope.libraries, module),
    });
    const library: LibraryConfigurations = { space, dimensions: new Map(dimensions.map((d) => [d.key, d])) };
    const values: InputTypedValue[] = [];
    for (const declaration of union.declarations) {
      if (declaration.condition === FALSE || declaration.unreachable) continue;
      const m = declaration.manifest;
      let own: OwnValue[] = [];
      if (m.kind === "Telo.Definition") own = this.bodyValues(reading, declaration, module, manifests);
      else if (!isKindDocument(m) && !isModuleKind(m.kind) && m.kind !== "Telo.Import" && !isInjectedDeclaration(m)) {
        own = this.declaredValues(reading, declaration, module);
      }
      values.push(...own.map((value) => ({ ...value, home: { library, condition: whereSupplied(library, value) }, trail: NO_TRAIL })));
    }
    // What a library it imports types by an input this one hands on.
    for (const entry of importsOf(reading, module, scope.scopeFieldsOf)) {
      values.push(
        ...supplies(reading, entry, this, TRUE, (supply) =>
          supply.crossings.map((crossing) => ({ ...supply.value, crossing, trail: supply.trail })),
        ).flatMap(({ condition, value }) => value.map((each) => ({ ...each, condition }))),
      );
    }
    return { ...library, values };
  }

  /** The dimensions a library decides no choice of its own on but hands to a
   *  library it imports, whose choices they decide: without them the importer's
   *  value for one would be lost on the way. */
  private handedOnDimensions(manifests: readonly ResourceManifest[], own: readonly Dimension[]): Dimension[] {
    const document = manifests.find((m) => m.kind === "Telo.Library") as Record<string, any> | undefined;
    const known = new Set(own.map((d) => d.key));
    const out = new Map<string, Dimension>();
    for (const entry of writtenImports(manifests)) {
      for (const dimension of this.suppliedBy(entry)?.dimensions.values() ?? []) {
        if (dimension.input === "needs" || dimension.input === "resources") continue;
        const written = (entry as unknown as Record<string, Record<string, unknown> | undefined>)[dimension.input]?.[dimension.name];
        for (const { input, name } of inputChains(written)) {
          const key = dimension.projection === "member" ? `${input}.${name}.${dimension.member}` : `${input}.${name}`;
          if (known.has(key)) continue;
          const values = [...new Set([...(out.get(key)?.values ?? []), ...dimension.values])];
          out.set(key, { ...dimension, key, input, name, values, declaration: document?.[input]?.[name] ?? {} });
        }
      }
    }
    return [...out.values()];
  }

  /** The values `declaration` holds — its own, and those of each declaration
   *  written inside it: inline, or a scope member. */
  private declaredValues(reading: ModuleUnion, declaration: ConditionedDeclaration, module: string): OwnValue[] {
    const { union, tables } = reading;
    const { space } = union;
    const out: OwnValue[] = [];
    const holder = declaration.manifest;
    const holderLabel = labelOf(holder);
    const own = holder as unknown as Record<string, unknown>;
    if (this.mayHold(own, module)) {
      out.push(...this.subjectValues(reading, { record: own, holding: declaration.condition, label: holderLabel, holder: declaration }, module));
    }
    // Which record is a declaration a run holds, and under which name, is the
    // run's to say: read at one witness of the options on the way to it.
    const runs = new Map<string, ReadonlyMap<string, NestedDeclaration>>();
    const runAt = (assignment: Assignment): ReadonlyMap<string, NestedDeclaration> => {
      const key = assignmentKey(assignment);
      let known = runs.get(key);
      if (!known) {
        const projected = union.project(holder, assignment);
        const nested = nestedDeclarationsOf([projected.value as ResourceManifest], tables.defs, tables.aliases, tables.aliasesByModule);
        known = new Map(nested.map((n) => [pathText(parseKeys(relocatePath(pathText(n.keys), projected.places.mappings))), n]));
        runs.set(key, known);
      }
      return known;
    };
    for (const candidate of recordsBeneath(space, declaration, (record) => this.mayHold(record, module))) {
      if (candidate.dead || candidate.holding.condition === FALSE) continue;
      const place = pathText(candidate.written);
      const run = runAt(space.firstAssignment(candidate.holding.condition)!).get(place);
      if (!run) continue;
      const { value: record } = candidate;
      out.push(
        ...this.subjectValues(
          reading,
          {
            record,
            holding: candidate.holding.condition,
            label: run.via === "scope" ? labelOf(run.manifest) : `${printedKindOf(run.manifest)} at '${place}' of ${holderLabel}`,
            holder: declaration,
            nested: run,
          },
          module,
        ),
      );
    }
    return out;
  }

  private mayHold(record: Readonly<Record<string, unknown>>, module: string): boolean {
    return (
      typeof record.kind === "string" &&
      !isResolvedReference(record) &&
      this.slotsOf(record.kind, module).some((slot) => mayCross(record, slot))
    );
  }

  private subjectValues(
    reading: ModuleUnion,
    subject: {
      readonly record: Readonly<Record<string, unknown>>;
      readonly holding: Condition;
      readonly label: string;
      readonly holder: ConditionedDeclaration;
      readonly nested?: NestedDeclaration;
    },
    module: string,
  ): OwnValue[] {
    const { union } = reading;
    const { record, holder, nested } = subject;
    return this.slotsOf(record.kind as string, module).flatMap((slot) => {
      if (!mayCross(record, slot)) return [];
      const fields = ["kind", "metadata", ...valueSchemaSlotFields(slot)!.read];
      return reading.split(subject.holding, (settled, read) => {
        const written = fieldsAt(union, record, fields, read);
        const manifest = settled.declare(
          nested ? nestedConsumerManifest(written, holder.manifest, nested.name) : (written as unknown as ResourceManifest),
          nested?.scope,
          holder,
        );
        return crossingValues(manifest, slot, settled.host.scope);
      }).flatMap(({ condition, value }) => value.map((found) => ({ ...found, condition, module, label: subject.label })));
    });
  }

  /** The values the body of the template definition `declaration` writes, in
   *  every option it writes: what a consumer's configuration decides is open
   *  here. A `base:` mapping is a configuration of the kind it extends. */
  private bodyValues(
    reading: ModuleUnion,
    declaration: ConditionedDeclaration,
    module: string,
    manifests: readonly ResourceManifest[],
  ): OwnValue[] {
    const definition = declaration.manifest;
    const { tables } = reading;
    const { defs, aliases, aliasesByModule } = tables;
    let sites: ReadonlyMap<object, ExpansionSite> = new Map();
    if (holdsTemplateConstructs(definition)) {
      const documents = [...manifests.filter((m) => isModuleKind(m.kind)), definition];
      sites = new Map(
        readExpansionSites(documents, [], defs, aliases, aliasesByModule, true).sites.flatMap((site) =>
          site.value && typeof site.value === "object" ? [[site.value, site] as const] : [],
        ),
      );
    }
    const out: OwnValue[] = [];
    for (const view of optionViews(definition, sites)) {
      const entries = templateBodyEntries(view.manifest).map(({ manifest, prefix }) => ({ prefix, manifest: bodyDeclaration(manifest, prefix, module) }));
      const { base, extends: parent } = view.manifest as { base?: unknown; extends?: unknown };
      if (typeof parent === "string" && base && typeof base === "object" && !Array.isArray(base) && !isTaggedSentinel(base)) {
        entries.push({ prefix: "base", manifest: bodyDeclaration({ ...base, kind: parent } as unknown as ResourceManifest, "base", module) });
      }
      if (entries.length === 0) continue;
      const nested = nestedDeclarationsOf(entries.map((entry) => entry.manifest), defs, aliases, aliasesByModule);
      const declared = [...entries.map((entry) => entry.manifest), ...nested.map((n) => n.manifest)];
      const subjects = [
        ...entries.map(({ manifest, prefix }) => ({ manifest, at: prefix })),
        ...nested.map((n) => ({ manifest: n.manifest, at: `${entries[n.top]!.prefix}.${pathText(n.keys)}` })),
      ];
      for (const { manifest, at } of subjects) {
        for (const slot of this.slotsOf(manifest.kind, module)) {
          if (!mayCross(manifest as unknown as Record<string, unknown>, slot)) continue;
          const label = `${printedKindOf(manifest)} at '${relocatePath(at, view.mappings)}' of ${labelOf(definition)}`;
          for (const { condition, value } of reading.split(declaration.condition, (settled) =>
            crossingValues(manifest, slot, settled.hostInBody(declared, module).scope),
          )) {
            out.push(...value.map((found) => ({ ...found, condition, module, label })));
          }
        }
      }
    }
    return out;
  }
}

const NO_TRAIL: ProjectionTrail = new Map();

/** Where a library holds `value`, given that the input typing it is supplied. */
function whereSupplied({ space, dimensions }: LibraryConfigurations, { condition, crossing }: OwnValue): Condition {
  const { key } = resourceInputDimension(crossing.input);
  return dimensions.has(key) ? space.restrict(condition, { [key]: PRESENT }) : condition;
}

/** A value a library's own document holds. */
type OwnValue = Omit<InputTypedValue, "home" | "trail">;

/** Every `Telo.Import` `manifests` write, in any option and at any depth. */
function writtenImports(manifests: readonly ResourceManifest[]): ResourceManifest[] {
  const out: ResourceManifest[] = [];
  eachRecord(manifests, (record) => {
    if (record.kind === "Telo.Import") out.push(record as unknown as ResourceManifest);
  });
  return out;
}

/** Each input `value` is, in any option it writes, a bare chain to. */
function inputChains(value: unknown): { input: "variables" | "secrets"; name: string }[] {
  const out: { input: "variables" | "secrets"; name: string }[] = [];
  eachRecord(value, (record) => {
    if (!isTaggedSentinel(record) || (record as { engine?: string }).engine !== "cel") return;
    const chain = /^(variables|secrets)\.([A-Za-z_][A-Za-z0-9_]*)$/.exec(String((record as { source?: unknown }).source).trim());
    if (chain) out.push({ input: chain[1] as "variables" | "secrets", name: chain[2]! });
  });
  return out;
}

/** `visit` for every object of `value` as written, an expansion's branches
 *  included, an expression not entered. */
function eachRecord(value: unknown, visit: (record: Record<string, unknown>) => void, seen = new Set<object>()): void {
  if (value === null || typeof value !== "object" || isCompiledValue(value) || seen.has(value)) return;
  seen.add(value);
  if (!Array.isArray(value)) visit(value as Record<string, unknown>);
  if (isTaggedSentinel(value) && !isExpansionSentinel(value)) return;
  for (const child of Object.values(value)) eachRecord(child, visit, seen);
}

const declaredInputs = (library: ModuleDocuments): ResourceInput[] =>
  readResourceInputs(library.manifests.find((m) => m.kind === "Telo.Library"));

const labelOf = (m: ResourceManifest): string => `${printedKindOf(m)}/${String(m.metadata?.name)}`;

/** An entry of a template body as a declaration of the module writing it; one
 *  going by no literal name, by its place. */
function bodyDeclaration(entry: ResourceManifest, prefix: string, module: string): ResourceManifest {
  const name = (entry.metadata as { name?: unknown } | undefined)?.name;
  return { ...entry, metadata: { ...entry.metadata, name: typeof name === "string" ? name : prefix, module } } as ResourceManifest;
}

/** `libraries` without `module`'s own documents, which its union holds as its
 *  configurations decide them. */
function withoutModule(libraries: LibraryDeclarations, module: string): LibraryDeclarations {
  return {
    holds: (name) => libraries.holds(name),
    document: (of) => (of === module ? undefined : libraries.document(of)),
    declaration: (of, name) => (of === module ? undefined : libraries.declaration(of, name)),
    isInput: (of, name) => libraries.isInput(of, name),
    importOf: (of, alias) => (of === module ? undefined : libraries.importOf(of, alias)),
  };
}

/** Whether a location of `slot` may leave `record`: it writes a value there,
 *  and at the location's first field something a reference can be read in — for
 *  a location that is that field alone, a reference. */
function mayCross(record: Readonly<Record<string, unknown>>, slot: ValueSchemaSlot): boolean {
  const fields = valueSchemaSlotFields(slot);
  if (!fields || record[fields.value] === undefined) return false;
  return (readValueSchemaLocations(slot.from) ?? []).some((location) => {
    if ("invalid" in location) return false;
    const start = record[location.segments[0]!];
    if (start === undefined || start === null || typeof start !== "object") return false;
    return location.segments.length > 1 || isAlternatives(start) || isResolvedReference(start) || refSentinelTarget(start) !== undefined;
  });
}

/** What `manifest` holds at `slot` for each location stopping at an input. */
function crossingValues(
  manifest: ResourceManifest,
  slot: ValueSchemaSlot,
  scope: ProjectionScope,
): Pick<InputTypedValue, "subject" | "slot" | "member" | "when" | "crossing" | "named">[] {
  const crossed = (readValueSchemaLocations(slot.from) ?? []).flatMap((location) =>
    "invalid" in location
      ? []
      : inputCrossingsAt(manifest as Record<string, any>, location.segments, scope).map((crossing) => ({
          crossing,
          ...(location.member ? { member: location.member } : {}),
          ...(location.when ? { when: location.when } : {}),
        })),
  );
  if (crossed.length === 0) return [];
  const { value: field } = valueSchemaSlotFields(slot)!;
  const named = new Map<object, Record<string, any>>();
  const subject = {
    ...manifest,
    [field]: withNamedReferences((manifest as unknown as Record<string, unknown>)[field], manifest, scope, named),
  } as ResourceManifest;
  return crossed.map((each) => ({ ...each, subject, slot, named }));
}

/** `value` with each reference in it as a run holds it — the kind and the name
 *  it resolves to — and what each names gathered in `named`. */
function withNamedReferences(
  value: unknown,
  holder: ResourceManifest,
  scope: ProjectionScope,
  named: Map<object, Record<string, any>>,
): unknown {
  if (value === null || typeof value !== "object" || isCompiledValue(value)) return value;
  const target = refSentinelTarget(value);
  if (target || isResolvedReference(value)) {
    const found = scope.resolveManifest(value, holder as Record<string, any>);
    if (!found || !("manifest" in found)) return value;
    const reference = target ? resolvedReference(String(found.manifest.kind), target.name, target.alias, target.indexes) : value;
    named.set(reference, found.manifest);
    return reference;
  }
  if (isTaggedSentinel(value)) return value;
  if (Array.isArray(value)) return value.map((item) => withNamedReferences(item, holder, scope, named));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withNamedReferences(item, holder, scope, named)]));
}

/** The imports `module` writes over its union, scoped ones included. */
function importsOf(
  reading: ModuleUnion,
  module: string,
  scopeFieldsOf: LibraryValueScope["scopeFieldsOf"],
): HeldEntryImport[] {
  const { union } = reading;
  return heldEntryImports(union, new Set([module]), scopedImportIndex(union.declarations, scopeFieldsOf, union.space));
}

/** One value of an imported library, read past the input an import supplies. */
interface Supply {
  readonly value: InputTypedValue;
  /** What the location reaches in the importing module, and the inputs of that
   *  module it stops at in turn. */
  readonly reached: readonly DeclarationValue[];
  readonly crossings: readonly InputCrossing[];
  /** The import, as it stands where it is read. */
  readonly entry: ResourceManifest;
  /** {@link InputTypedValue.trail} with the import entered here. */
  readonly trail: ProjectionTrail;
  readonly importer: SettledModule;
}

/** What `render` says of each value of the library `entry` imports, wherever
 *  within `within` the import supplies the input typing it and the library, as
 *  that import settles its choices, holds it. */
function supplies<V>(
  importer: ModuleUnion,
  entry: HeldEntryImport,
  libraries: LibraryValues,
  within: Condition,
  render: (supply: Supply) => readonly V[],
): { readonly condition: Condition; readonly value: readonly V[] }[] {
  const { union } = importer;
  const { space } = union;
  const library = libraries.suppliedBy(entry.manifest);
  const held = space.and(entry.holding.condition, within);
  if (!library || held === FALSE) return [];
  const written = entry.manifest as unknown as Record<string, unknown>;
  const { resolvedModule } = entry.manifest.metadata as unknown as { resolvedModule: string };
  const keys = new Set(space.dimensions.map((d) => d.key));
  return library.values.flatMap((value) =>
    importer.split(held, (settled, read): readonly V[] => {
      const manifest = settled.importAt(entry);
      const supplied = manifest && suppliedDeclaration(importer, settled, manifest, value.crossing.input);
      if (!supplied || !suppliesKind(supplied, library.inputs.get(value.crossing.input)!, importer.tables)) return [];
      const meaningOf = (key: string) =>
        importMeaning(library.dimensions.get(key)!, library.inputs, manifest, (block) => union.projectBy(written[block], read).value, keys);
      if (value.condition !== TRUE && !read.holds(library.space.translate(value.condition, space, meaningOf))) return [];
      const { values, crossings } = suppliedValuesAt(manifest, value.crossing, settled.host.scope);
      const trail = new Map(value.trail).set(resolvedModule, manifest);
      const asking = whereHolding(value.subject as Record<string, any>, value.when, values, settled.host, trail);
      const reached = asking ? values.filter((found) => asking.has(found)) : values;
      if (reached.length === 0 && crossings.length === 0) return [];
      return render({ value, reached, crossings, entry: manifest, trail, importer: settled });
    }),
  );
}

/** The declaration `entry` supplies for `input`; for an input of the importing
 *  library handed on, the one standing for it there. */
function suppliedDeclaration(
  importer: ModuleUnion,
  settled: SettledModule,
  entry: ResourceManifest,
  input: string,
): ResourceManifest | undefined {
  const found = settled.host.scope.resolveManifest(readSuppliedResources(entry)[input], entry);
  if (!found || "ambiguous" in found) return undefined;
  if ("manifest" in found) return found.manifest as ResourceManifest;
  return importer.named(found.input).find(({ manifest }) => isInjectedDeclaration(manifest))?.manifest;
}

/** What an import says of its library's `dimension`: a resource input's
 *  presence is whether it supplies one, a need handed on is the importer's own,
 *  and a variable or a secret reads as {@link suppliedInputMeaning} reads it. */
function importMeaning(
  dimension: Dimension,
  inputs: ReadonlyMap<string, string>,
  entry: ResourceManifest,
  blockOf: (block: string) => unknown,
  keys: ReadonlySet<string>,
): TranslationMeaning | undefined {
  if (dimension.input === "resources") {
    return inputs.has(dimension.name) ? { fact: Object.hasOwn(readSuppliedResources(entry), dimension.name) ? PRESENT : ABSENT } : undefined;
  }
  if (dimension.input !== "needs") return suppliedInputMeaning(dimension, blockOf(dimension.input), keys);
  const [name, ...below] = dimension.needPath ?? [];
  if (name === undefined || below.length > 0) return undefined;
  const needs = blockOf("needs");
  const written = needs && typeof needs === "object" ? (needs as Record<string, unknown>)[name] : undefined;
  if (written === undefined) return undefined;
  const supply = needSupplyOf(written);
  if (supply.form === "whole" && supply.target.alias === undefined) {
    const key = needDimensionKey([supply.target.name], dimension.field, dimension.member);
    if (keys.has(key)) return { key };
  }
  return undefined;
}

export interface SuppliedValueInputs {
  /** The entry's own modules, and the imports they write. */
  readonly importer: ModuleUnion;
  readonly entries: readonly HeldEntryImport[];
  readonly values: LibraryValues;
  /** The configurations kept. */
  readonly universe: Condition;
}

/** Every value an imported library types by what the entry's own modules
 *  supply, refused where it does not hold: at `resources.<input>` of the
 *  supplying import, whatever the library's origin. */
export function suppliedValueFindings(inputs: SuppliedValueInputs): PassFinding[] {
  const { importer, universe } = inputs;
  const { defs } = importer.tables;
  return inputs.entries.flatMap((entry) => {
    const refused = supplies(importer, entry, inputs.values, universe, (supply) => {
      const { value, importer: settled, trail } = supply;
      const { input } = value.crossing;
      const supplied = `with '${suppliedName(readSuppliedResources(supply.entry)[input])}' supplied as resource input '${input}'`;
      return supply.reached.flatMap(
        (found) =>
          settled.readingType(found, (host, judging) => {
            const types = reachedTypesOf([found], value.member, host);
            if (types.length === 0) return [];
            return judging(types.map((type) => type.schema), () => valueProblems(value, types, trail, settled.host.scope, defs));
          }) ?? [],
      ).map(({ code, message }) => ({ code, input, module: value.module, home: value.home, message: `${supplied}, ${message}` }));
    });
    // One refusal of values several branches of the library hold is reported
    // once, naming them all.
    const merged = new Map<string, (typeof refused)[number]["value"][number] & { readonly condition: Condition }>();
    for (const { condition, value } of refused) {
      for (const each of value) {
        const key = JSON.stringify([condition, each.code, each.module, each.input, each.message]);
        const { library, condition: held } = merged.get(key)?.home ?? { ...each.home, condition: FALSE };
        merged.set(key, { ...each, condition, home: { library, condition: library.space.or(held, each.home.condition) } });
      }
    }
    return [...merged.values()].map(({ code, input, module, home, message, condition }) => ({
      condition,
      diagnostic: importAnchoredDiagnostic(code, module, suppliedInputAnchor(entry, input), `${whereHeld(home)}${message}`, null),
    }));
  });
}

/** `where its variables.mode is broken, ` — the configurations of its library a
 *  value holds in, which a label over the importer's cannot say; nothing for one
 *  holding in all of them. */
function whereHeld({ library, condition }: InputTypedValue["home"]): string {
  const { space } = library;
  const dimensions = [...library.dimensions.values()];
  const universe = configurationUniverse(space, dimensions);
  const held = space.and(condition, universe);
  if (held === universe) return "";
  return `where its ${describeClauses(space.cover(held, universe), dimensions).join(", or where its ")}, `;
}

/** What the value refuses of its types: its shape, then its addresses. */
function valueProblems(
  value: InputTypedValue,
  types: ReturnType<typeof reachedTypesOf>,
  trail: ProjectionTrail,
  scope: ProjectionScope,
  defs: DefinitionRegistry,
): { code: string; message: string }[] {
  const subject = value.subject as Record<string, any>;
  const sites = slotValueSites(subject, value.slot, types);
  const { issues, unfinished } = resolveJudgement(valueSitesJudgement(subject, sites), (plan) => judgePlan(plan, defs), defs);
  const addresses = typedPathParamsProblems(subject, {
    external: (ref) => defs.schemaForId(ref),
    declarationOf: (written) => {
      const known = written !== null && typeof written === "object" ? value.named.get(written) : undefined;
      if (known) return known;
      const found = scope.resolveManifest(written, subject, trail);
      return found && "manifest" in found ? found.manifest : undefined;
    },
    typedValues: () => sites,
  });
  return [
    ...unfinished.map((each) => ({
      code: SCHEMA_NESTING_EXCEEDED,
      message: schemaNestingExceededMessage(value.label, `'${each.path}'`, each.unfinished),
    })),
    ...issues.map((issue) => ({ code: valueTypeRefusalCode(issue) ?? "SCHEMA_VIOLATION", message: `${value.label}: ${issue.message}` })),
    ...addresses.map((problem) => ({ code: problem.code, message: `${value.label}: ${problem.message}` })),
  ];
}
