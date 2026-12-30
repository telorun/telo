/**
 * The declarations of a union read at one point of its configurations, each
 * settled when a name first reaches it: the choices it holds decided, its
 * inline declarations drawn out, its scope members collected and its shape
 * references canonical, as a run at that point holds it. A reader asking for
 * one declaration decides that declaration's choices alone, never every choice
 * of the union. A named shape some configuration varies is read as the class it
 * takes there, its reference slots included.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import type { ChoiceDecider, ConditionedDeclaration, ConditionedExpansion } from "./conditioned-expansion.js";
import { listRequests, type DeclarationRequests, type NameRequests } from "./declaration-requests.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import type { HeldEntryImport } from "./held-entry-imports.js";
import { kindDocumentsAlong, type Standing } from "./declarer-instance.js";
import { derivedShapeReader } from "./derived-shape-reader.js";
import { InstanceShapes } from "./instance-shapes.js";
import { analyzerContractScope, valueSchemaHostOf } from "./invocation-contract.js";
import { isKindDocument } from "./kind-declaration.js";
import type { LibraryDeclarations } from "./library-declarations.js";
import { isModuleKind } from "./module-kinds.js";
import { normalizeInlineResources } from "./normalize-inline-resources.js";
import { FALSE, type Condition } from "./presence-condition.js";
import { resolveSchemaTypeRefs } from "./resolve-schema-type-refs.js";
import type { ScopeSite } from "./scope-address.js";
import { declarationContractOf, type DeclarationValue } from "./schema-projection.js";
import { collectScopeMembers, declarationAddress, declareInScope, scopesDeclaredBy } from "./scope-members.js";
import { importPathOf, MANIFEST_READING, ScopedNameResolver } from "./scoped-name-resolver.js";
import type { ScopedImportEntry } from "./scoped-import-index.js";
import { schemaReferenceParts, type NamedShapeLookup } from "./schema-reference.js";
import { judgeWithoutShapes } from "./schema-validation.js";
import { bodyDeclarationRequests } from "./template-body-lookup.js";
import type { ValueSchemaHost } from "./value-schema-slot.js";
import { shapesReadIn, type VaryingShapes } from "./varying-shapes.js";
import { splitByReads, type WorldReader } from "./world-reader.js";

/** The tables a union's kinds, aliases and library names resolve in. */
export interface ModuleTables {
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
  readonly rootModules: ReadonlySet<string>;
  readonly libraries?: LibraryDeclarations;
  /** The named shapes some configuration of the union varies; absent, none. */
  readonly varying?: VaryingShapes;
}

/** A union whose declarations are read point by point. */
export class ModuleUnion {
  private readonly byName = new Map<string, ConditionedDeclaration[]>();
  readonly kindDocuments: readonly ResourceManifest[];

  constructor(
    readonly union: ConditionedExpansion,
    readonly tables: ModuleTables,
  ) {
    const kinds: ResourceManifest[] = [];
    for (const declaration of union.declarations) {
      if (declaration.condition === FALSE || declaration.unreachable) continue;
      if (isKindDocument(declaration.manifest)) kinds.push(declaration.manifest);
      const name = declaration.manifest.metadata?.name;
      if (typeof name !== "string") continue;
      const list = this.byName.get(name);
      if (list) list.push(declaration);
      else this.byName.set(name, [declaration]);
    }
    this.kindDocuments = kinds;
  }

  named(name: string): readonly ConditionedDeclaration[] {
    return this.byName.get(name) ?? [];
  }

  /** `held` split by what `render` reads of the union there. */
  split<V>(
    held: Condition,
    render: (settled: SettledModule, read: WorldReader<Condition>) => V,
  ): { readonly condition: Condition; readonly value: V }[] {
    const { defs, varying } = this.tables;
    return splitByReads(this.union.space, held, (read) => {
      const reading = () => render(new SettledModule(this, read), read);
      if (!varying) return reading();
      const holds = (condition: Condition) => read.holds(condition);
      return defs.withDecidedReach(varying.classes, holds, reading, holds);
    });
  }
}

/** `fields` of `record`, a record of `union`, as `read` decides each. */
export function fieldsAt(
  union: ConditionedExpansion,
  record: Readonly<Record<string, unknown>>,
  fields: readonly string[],
  read: ChoiceDecider,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    if (!Object.hasOwn(record, field)) continue;
    const projected = union.projectBy(record[field], read);
    if (projected.present) out[field] = projected.value;
  }
  return out;
}

/** Each named shape `schemas` reach that some configuration varies, by id, as
 *  `shapes` answers it. */
function varyingIn(
  schemas: readonly Record<string, any>[],
  varying: VaryingShapes,
  shapes: NamedShapeLookup,
): ReadonlyMap<string, Record<string, any>> {
  const held = new Map<string, Record<string, any>>();
  const seen = new Set<object>();
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    const { $ref } = value as { $ref?: unknown };
    const id = typeof $ref === "string" ? schemaReferenceParts($ref).shape : undefined;
    const schema = id === undefined ? undefined : shapes(id);
    if (schema && varying.classes.classesOf(id!)) held.set(id!, schema);
    visit(schema);
    for (const child of Object.values(value)) visit(child);
  };
  for (const schema of schemas) visit(schema);
  return held;
}

/** {@link ModuleUnion} at one point. */
export class SettledModule {
  private readonly settled = new Map<ConditionedDeclaration, ResourceManifest>();
  private readonly drawnOut = new Map<string, ResourceManifest[]>();
  private readonly members: ResourceManifest[] = [];
  private readonly scopes = new ScopedNameResolver<ResourceManifest>([], MANIFEST_READING);
  /** The declaration a reader stands in, read whole once it asks a scope. */
  private enclosing: ConditionedDeclaration | undefined;
  private readonly requests: DeclarationRequests;
  private readonly contracts: Parameters<typeof derivedShapeReader>[0];
  /** How a location written in the module is read there. */
  readonly host: ValueSchemaHost;

  constructor(
    private readonly module: ModuleUnion,
    private readonly read: WorldReader<Condition>,
  ) {
    const { defs, aliases, aliasesByModule, rootModules, libraries, varying } = module.tables;
    const requests: DeclarationRequests = {
      ...listRequests([...module.kindDocuments]),
      names: this.names(),
      derivedShapes: defs.derivedShapeLookup,
    };
    const scope = { defs, aliases, aliasesByModule, rootModules: new Set(rootModules), ...(libraries ? { libraries } : {}) };
    this.contracts = scope;
    const derived = derivedShapeReader(scope, requests);
    this.requests = {
      ...requests,
      derivedShapeOf: varying
        ? (declaration) => derivedShapeReader(scope, { ...this.requests, shapes: this.shapesIn(declaration) })(declaration)
        : derived,
    };
    this.host = this.hostOver(this.requests);
  }

  /** `read` of the type the value `found` names, each named shape it reaches
   *  as the instance its reference names has it: given how the type is read, and
   *  what runs a validation of `schemas`, taken from it, with those shapes
   *  registered. Undefined where nothing written tells which instance of a
   *  library imported several times a reference names. */
  readingType<T>(
    found: DeclarationValue,
    read: (host: ValueSchemaHost, judging: <R>(schemas: readonly Record<string, any>[], judge: () => R) => R) => T,
  ): T | undefined {
    const { defs, varying, aliases, aliasesByModule } = this.module.tables;
    if (!varying) return read(this.host, (_, judge) => judge());
    const { names } = this.requests;
    const shapes = new InstanceShapes({
      varying,
      aliases,
      aliasesByModule,
      read: this.read,
      declarationsOf: names.declarationsOf,
      shapeLookup: defs.shapeLookup,
    });
    const { type, at } = this.typeOf(found);
    shapes.readType(type, at);
    if (!shapes.told) return undefined;
    const holder = (found.declaration ?? found.holder) as ResourceManifest;
    const lookup: NamedShapeLookup = (id) => (varying.classes.classesOf(id) ? shapes.classOf(id, holder)?.schema : defs.shapeLookup(id));
    const requests: DeclarationRequests = {
      ...this.requests,
      names: { ...names, declarationsOf: (name) => names.declarationsOf(name).filter((d) => shapes.names(d)) },
      shapes: lookup,
      derivedShapeOf: (declaration) => derivedShapeReader(this.contracts, requests)(declaration),
    };
    const answer = read(this.hostOver(requests), (schemas, judge) => varying.holding(varyingIn(schemas, varying, lookup), judge));
    return shapes.told ? answer : undefined;
  }

  /** Whether the input contract calls of `declaration` are read against is told
   *  here ({@link readingType}). */
  tellsInputs(declaration: ResourceManifest): boolean {
    const contract = declarationContractOf(declaration as Record<string, any>, "inputType", this.host.scope);
    return !contract || this.readingType(contract, () => true) === true;
  }

  /** The type `found` names as it is written, and where the document writing it
   *  stands: for one a kind declares, along the `extends:` of the declaration it
   *  was read for. */
  private typeOf({ value, holder, declaration, at }: DeclarationValue): { readonly type: unknown; readonly at: Standing } {
    if (!declaration) return { type: value, at: this.standingOf(holder) };
    const { defs } = this.module.tables;
    for (const each of kindDocumentsAlong(declaration as ResourceManifest, this.standingOf(declaration), defs, this.module.tables)) {
      if ((each.definition as unknown) !== holder) continue;
      return { type: (at !== undefined && (each.document as unknown as Record<string, unknown>)[at]) || value, at: each.standing };
    }
    return { type: value, at: { module: MANIFEST_READING.moduleOf(holder as ResourceManifest), path: undefined } };
  }

  private standingOf(declaration: Record<string, any>): Standing {
    const module = MANIFEST_READING.moduleOf(declaration as ResourceManifest);
    const own = module === undefined || this.module.tables.rootModules.has(module);
    return { module, path: importPathOf(declaration) ?? (own ? [] : undefined) };
  }

  /** Every named shape as `holder` reads it here. */
  shapesIn(holder: Record<string, any>): NamedShapeLookup {
    const { defs, varying } = this.module.tables;
    return varying ? shapesReadIn(varying, defs, holder as ResourceManifest, this.read) : defs.shapeLookup;
  }

  /** How a location a template body entry writes is read: a sibling of
   *  `entries` first. */
  hostInBody(entries: readonly ResourceManifest[], module: string | undefined): ValueSchemaHost {
    return this.hostOver(bodyDeclarationRequests(this.requests, entries, module));
  }

  /** `written`, a declaration of the module built by its reader, as a run
   *  holds it, declared in `scope` when `within` holds it in one. */
  declare(written: ResourceManifest, scope?: ScopeSite, within?: ConditionedDeclaration): ResourceManifest {
    const manifest = this.asRun(written);
    declareInScope(manifest, scope);
    if (scope) this.enclosing = within;
    return manifest;
  }

  /** The declaration `declaration` is here, whole. */
  whole(declaration: ConditionedDeclaration): ResourceManifest {
    let known = this.settled.get(declaration);
    if (!known) {
      const { manifest } = declaration;
      const projected = this.module.union.projectBy(manifest, this.read).value as ResourceManifest;
      known = isKindDocument(manifest) || isModuleKind(manifest.kind) ? projected : this.asRun(projected);
      this.settled.set(declaration, known);
    }
    return known;
  }

  /** The import `entry` here, with the resources it supplies; undefined where
   *  its scope does not hold it. */
  importAt(entry: HeldEntryImport): ResourceManifest | undefined {
    if (entry.scoped) return this.scopedImport(entry.scoped);
    const written = entry.manifest as unknown as Record<string, unknown>;
    return fieldsAt(this.module.union, written, ["kind", "metadata", "resources"], this.read) as unknown as ResourceManifest;
  }

  /** The scoped import `entry` as its scope holds it here, declared in it. */
  private scopedImport(entry: ScopedImportEntry): ResourceManifest | undefined {
    const top = this.whole(entry.declaration as ConditionedDeclaration);
    for (const holder of [top, ...this.members]) {
      if (holder.metadata?.name !== entry.place.holder) continue;
      for (const scope of scopesDeclaredBy(holder)) {
        if (scope.path !== entry.place.field) continue;
        const member = (scope.declarations as readonly (ResourceManifest | undefined)[]).find(
          (d) => d?.kind === "Telo.Import" && d.metadata?.name === entry.place.alias,
        );
        const address = declarationAddress(holder);
        if (!member || !address) continue;
        const module = (holder.metadata as { module?: unknown }).module;
        const declared = { ...member, metadata: { ...member.metadata, module } } as unknown as ResourceManifest;
        declareInScope(declared, { holder: address, field: scope.path });
        return declared;
      }
    }
    return undefined;
  }

  private hostOver(requests: DeclarationRequests): ValueSchemaHost {
    const { defs, aliases, aliasesByModule, rootModules, libraries } = this.module.tables;
    return valueSchemaHostOf(
      analyzerContractScope(
        defs,
        aliases,
        { aliasesByModule, rootModules, ...(libraries ? { libraries } : {}) },
        requests,
        judgeWithoutShapes,
      ),
    );
  }

  private asRun(written: ResourceManifest): ResourceManifest {
    const { defs, aliases, aliasesByModule } = this.module.tables;
    const [manifest, ...drawn] = normalizeInlineResources([written], defs, aliases, aliasesByModule);
    for (const each of drawn) {
      // Drawn out of a declaration read in part and whole, it is one declaration.
      const known = this.drawnOut.get(each.metadata.name as string) ?? [];
      const same = known.some((d) => MANIFEST_READING.moduleOf(d) === MANIFEST_READING.moduleOf(each));
      if (!same) this.drawnOut.set(each.metadata.name as string, [...known, each]);
    }
    const members = collectScopeMembers([manifest!, ...drawn], (d) => defs.referenceSites(d, aliases, aliasesByModule)).analysed;
    for (const { declaration, site } of members) this.scopes.declareScope(site, [declaration]);
    this.members.push(...members.map((member) => member.declaration));
    resolveSchemaTypeRefs([manifest!, ...drawn, ...members.map((member) => member.declaration)], aliases, aliasesByModule, defs);
    return manifest!;
  }

  private names(): NameRequests {
    const declarationsOf = (name: string): readonly ResourceManifest[] => [
      ...this.module
        .named(name)
        .filter((declaration) => this.read.taken(declaration))
        .map((declaration) => this.whole(declaration)),
      ...(this.drawnOut.get(name) ?? []),
    ];
    const scopeMember = (name: string, within: ScopeSite | undefined): ResourceManifest | undefined => {
      if (!within) return undefined;
      const { enclosing } = this;
      this.enclosing = undefined;
      if (enclosing) this.whole(enclosing);
      return this.scopes.scopeMember(name, within);
    };
    const moduleLevel = (name: string) => new ScopedNameResolver(declarationsOf(name), MANIFEST_READING);
    const locate: NameRequests["locate"] = (name, fromModule, within, accept) => {
      if (scopeMember(name, within)) return this.scopes.locate(name, fromModule, within, accept);
      return moduleLevel(name).locate(name, fromModule, undefined, accept);
    };
    return {
      declarationsOf,
      scopeMember,
      locate,
      resolve: (name, fromModule, within, accept) => locate(name, fromModule, within, accept)?.declaration,
      inModule: (name, module, importPath) => moduleLevel(name).inModule(name, module, importPath),
    };
  }
}
