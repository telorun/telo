/**
 * The named shapes one type reaches, each in the instance of its library the
 * reference naming it was written through.
 *
 * A library imported several times declares each of its shapes once per import,
 * all under one canonical id, and a reference says which it means by the alias
 * it is written with — not by the kind of the declaration holding it. So the
 * type is read reference by reference from where its document stands, each
 * document it enters standing where the reference naming it leads. Nothing is
 * guessed: a reference that names no one instance, where the instances differ,
 * leaves the whole type untold, as does one id met in two instances reading it
 * differently, since a validator holds one schema per id.
 *
 * Browser-safe.
 */
import { canonicalTypeSchemaId, isCompiledValue, parseCanonicalTypeSchemaId, parseTeloTypeRef, type ResourceManifest } from "@telorun/sdk";
import { isTaggedSentinel } from "@telorun/templating";
import { authoredSchemaRef } from "./authored-schema-refs.js";
import type { NameRequests } from "./declaration-requests.js";
import { importAliasPath, shapeOwnerFrom, type ImportTables, type Standing } from "./declarer-instance.js";
import { writtenShapeSchema } from "./derived-shape.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import type { ShapeClass } from "./named-shape-reader.js";
import type { Condition } from "./presence-condition.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { isResolvedReference, referenceBindingOf } from "./resolved-reference.js";
import { schemaReferenceParts, type NamedShapeLookup } from "./schema-reference.js";
import { MANIFEST_READING } from "./scoped-name-resolver.js";
import type { VaryingShapes } from "./varying-shapes.js";
import type { WorldReader } from "./world-reader.js";

export interface InstanceShapesInputs extends ImportTables {
  readonly varying: VaryingShapes;
  readonly read: WorldReader<Condition>;
  /** The declarations of a name, over every instance. */
  readonly declarationsOf: NameRequests["declarationsOf"];
  /** A named shape no configuration varies. */
  readonly shapeLookup: NamedShapeLookup;
}

const samePath = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((each, i) => each === b[i]);

export class InstanceShapes {
  private readonly held = new Map<string, { readonly path: readonly string[] | undefined; readonly shape: ShapeClass | undefined }>();
  private readonly entered = new Set<string>();
  private untold = false;

  constructor(private readonly inputs: InstanceShapesInputs) {}

  /** Whether every reference read so far names one reading of its shape. */
  get told(): boolean {
    return !this.untold;
  }

  /** Reads every reference `type`, written in a document standing at `at`,
   *  reaches. */
  readType(type: unknown, at: Standing): void {
    this.visit(type, at, false, new Set());
  }

  /** The class of `id`, a shape some configuration varies; for one no reference
   *  read names — the operand of a derived shape — as `holder` reads it. */
  classOf(id: string, holder: ResourceManifest): ShapeClass | undefined {
    const known = this.held.get(id);
    if (known) return known.shape;
    const shape = this.inputs.varying.classAt(id, holder, this.inputs.read);
    if (shape === null) this.untold = true;
    return shape ?? undefined;
  }

  /** Whether `declaration` is of the instance the references read name its shape
   *  in; true for a declaration of any other name. */
  names(declaration: ResourceManifest): boolean {
    const name = MANIFEST_READING.nameOf(declaration);
    const module = MANIFEST_READING.moduleOf(declaration);
    if (name === undefined || module === undefined) return true;
    return this.isOf(declaration, this.held.get(canonicalTypeSchemaId(module, name))?.path);
  }

  private isOf(declaration: ResourceManifest, path: readonly string[] | undefined): boolean {
    const own = MANIFEST_READING.importPathOf!(declaration);
    return own === undefined || path === undefined || samePath(own, path);
  }

  private visit(node: unknown, at: Standing, deriving: boolean, seen: Set<object>): void {
    if (node === null || typeof node !== "object" || isCompiledValue(node) || seen.has(node)) return;
    seen.add(node);
    const named = this.namedBy(node, at);
    if (named) return this.enter(named.id, named.at, deriving);
    if (isTaggedSentinel(node)) return;
    for (const child of Object.values(node)) this.visit(child, at, deriving, seen);
  }

  /** The named shape `node` references, and where the document declaring it
   *  stands; undefined for a node referencing none. */
  private namedBy(node: object, at: Standing): { readonly id: string; readonly at: Standing } | undefined {
    const { $ref } = node as { $ref?: unknown };
    const shape = typeof $ref === "string" ? schemaReferenceParts($ref).shape : undefined;
    const stamped = shape !== undefined && parseCanonicalTypeSchemaId(shape) ? shape : undefined;
    const reference = refSentinelTarget(node) ?? (isResolvedReference(node) ? node : undefined);
    const bound = reference && referenceBindingOf(node);
    if (bound?.module !== undefined) {
      return { id: canonicalTypeSchemaId(bound.module, reference!.name), at: { module: bound.module, path: bound.importPath } };
    }
    const authored = shape === undefined ? null : parseTeloTypeRef((authoredSchemaRef(node) ?? shape).split("#")[0]);
    const alias = reference ? reference.alias : authored?.authority;
    const name = reference?.name ?? authored?.typeName ?? (stamped && parseCanonicalTypeSchemaId(stamped)!.typeName);
    if (name === undefined) return undefined;
    const module = stamped && parseCanonicalTypeSchemaId(stamped)!.moduleName;
    if (reference || alias !== undefined) {
      const owner = alias === undefined || alias === "Self" ? this.ownStanding(at) : shapeOwnerFrom(alias, name, at, this.inputs);
      // A shape folded from another module's names its aliases there.
      if (owner?.module !== undefined && (module === undefined || module === owner.module)) {
        return { id: canonicalTypeSchemaId(owner.module, name), at: owner };
      }
    }
    return module === undefined ? undefined : { id: stamped!, at: this.standingOf(module, at) };
  }

  /** `at`, its module named: the entry's own documents may carry no stamp. */
  private ownStanding(at: Standing): Standing {
    return at.module !== undefined ? at : { module: moduleAliasScope(undefined, this.inputs.aliases, this.inputs.aliasesByModule).moduleForAlias("Self"), path: at.path };
  }

  /** Where `module`, named by no alias, stands from `at`: through the one path
   *  of imports leading to it. */
  private standingOf(module: string, at: Standing): Standing {
    const own = this.ownStanding(at);
    if (module === own.module) return own;
    const { aliases, aliasesByModule } = this.inputs;
    const table = moduleAliasScope({ module: at.module }, aliases, aliasesByModule);
    const direct = table.aliasesFor(module).filter((each) => each !== "Self");
    const path = direct.length === 1 ? direct : direct.length === 0 && own.module !== undefined ? importAliasPath(own.module, module, aliasesByModule) : undefined;
    return { module, path: at.path && path && [...at.path, ...path] };
  }

  private enter(id: string, at: Standing, deriving: boolean): void {
    const key = JSON.stringify([id, at.path ?? null, deriving]);
    if (this.entered.has(key)) return;
    this.entered.add(key);
    const { varying, read, declarationsOf, shapeLookup } = this.inputs;
    let schema: Record<string, any> | undefined;
    if (varying.classes.classesOf(id)) {
      const shape = varying.classIn(id, at.path, read);
      const known = this.held.get(id);
      // A derived shape is folded once for every instance.
      if (shape === null || (known && known.shape?.index !== shape?.index) || (deriving && varying.several(id))) {
        this.untold = true;
        return;
      }
      if (!known) this.held.set(id, { path: at.path, shape });
      schema = shape?.schema;
    } else schema = shapeLookup(id);
    const { moduleName, typeName } = parseCanonicalTypeSchemaId(id)!;
    const declared = declarationsOf(typeName).filter((d) => MANIFEST_READING.moduleOf(d) === moduleName && this.isOf(d, at.path));
    if (declared.length === 0) this.visit(schema, at, deriving, new Set());
    for (const { metadata: _metadata, ...declaration } of declared) {
      const derives = writtenShapeSchema((declaration as { schema?: unknown }).schema) === undefined;
      this.visit(declaration, at, deriving || derives, new Set());
    }
  }
}
