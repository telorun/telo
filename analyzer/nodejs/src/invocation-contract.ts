import {
  CEL_SCALAR_FORMS,
  celScalarTypeOf,
  isLiveSlot,
  parseCanonicalTypeSchemaId,
  type ResourceDefinition,
  type ResourceManifest,
  scalarFormOfJsonType,
  type ScalarForm,
  celUint,
  valueTypeOf,
} from "@telorun/sdk";
import { appendConcreteKey, getRefIdentity } from "@telorun/sdk";
import { declaredShapeOf } from "./derived-shape.js";
import { answersCaller, entryPointOf } from "./role-roster.js";
import {
  LeadsBack,
  OpenNodes,
  resolveSchemaReference,
  ROOT_PATH,
  SharedPaths,
  walkDepthFirst,
  type DepthFirstVisit,
  type NamedShapeLookup,
  type NodeVisit,
  type PathId,
} from "./schema-reference.js";
import { currentCarveContext, reachBoundary } from "./schema-carve.js";
import { AliasResolver, moduleScopedDefResolver, type ModuleScopes } from "./alias-resolver.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { isResolvedReference } from "./resolved-reference.js";
import { referenceLookup, scopeReadAt } from "./scoped-name-resolver.js";
import type { ScopeSite } from "./scope-address.js";
import type { DeclarationRequests } from "./declaration-requests.js";
import type { DefinitionLookup } from "./definition-registry.js";
import {
  type ContractDirection,
  contractDeclarer,
  type DefResolver,
  effectiveContractField,
  kindRole,
} from "./extends-resolution.js";
import { recordDerived } from "./read-ledger.js";
import { READS_IDENTITY, type ReadPlace, type ReferentReads } from "./read-place.js";
import { projectionFromReads } from "./schema-projection.js";
import type { ConditionJudge } from "./schema-comparison.js";
import { valueDerivedSlot } from "./value-derived-contract.js";
import { membersSlotOf } from "./members-value-slot.js";
import { resolveRefIn } from "./schema-compat.js";
import { chainNodes, followToMark, markReach, type NodeReading, type NodeReadings } from "./schema-mark-reach.js";
import { isTypeKind, resolveTypeFieldToSchema } from "./type-field-schema.js";
import { resolveContractValueSchemas, valueSchemaFromReads, type ValueSchemaHost } from "./value-schema-slot.js";
import { namedContractShape, type NamedContractShape } from "./validate-value-schema-location.js";
import {
  projectionScopeOf,
  resolveSchemaProjections,
  type ProjectionFailure,
  type ProjectionModules,
} from "./schema-projection.js";

export type { ContractDirection };

/** The {@link ContractScope} the analyzer resolves invocation contracts in: kinds
 *  resolve in the module that declared the definition they were read off (so an
 *  `extends` chain crossing module boundaries re-scopes at every hop), and named
 *  `telo#Type` references resolve by name among `declarations`. `resolveIn`
 *  is the top-level entry point, where the kind was written by the READING
 *  module and there is no declaring definition yet. */
export function analyzerContractScope(
  defs: DefinitionLookup,
  aliases: AliasResolver,
  scopes: ModuleScopes,
  declarations: DeclarationRequests,
  conditions: ConditionJudge,
): ContractScope & { resolveIn(kind: string, module?: string): ResourceDefinition | undefined } {
  const resolve = moduleScopedDefResolver<ResourceDefinition>(defs, aliases, scopes);
  return {
    resolveDefinition: resolve,
    conditions,
    resolveIn: resolve.in,
    declarationsFor: () => declarations,
    projectionModules: projectionModules(defs, aliases, scopes),
    // The registry's lookup, so a walk reads a shape some configuration varies
    // as the key's environment holds it, as the validator does.
    shapes: defs.shapeLookup,
  };
}

/** How a projection hop reads the flattened set: which module an alias names,
 *  through the table of the module that wrote it; a declaration's reference
 *  sites, the ones Phase-5 injection substitutes; and each imported library's
 *  own declarations. */
export function projectionModules(
  defs: DefinitionLookup,
  aliases: AliasResolver,
  scopes: ModuleScopes,
): ProjectionModules {
  const byModule = scopes.aliasesByModule as Map<string, AliasResolver>;
  return {
    libraries: scopes.libraries,
    moduleForAlias(module, alias) {
      const table = moduleAliasScope({ module }, aliases, scopes.aliasesByModule);
      return "moduleForAlias" in table && typeof table.moduleForAlias === "function"
        ? (table as AliasResolver).moduleForAlias(alias)
        : undefined;
    },
    declaringModule(module, alias, name) {
      const table = moduleAliasScope({ module }, aliases, scopes.aliasesByModule);
      return "declaringModule" in table && typeof table.declaringModule === "function"
        ? (table as AliasResolver).declaringModule(alias, name)
        : undefined;
    },
    effectiveKind: (definition) => defs.effectiveKindOf(definition as ResourceDefinition),
    referenceSlots(declaration, module) {
      const view = { ...declaration, metadata: { ...declaration.metadata, module } };
      if (!defs.declaredReachOf(view as ResourceManifest, aliases, byModule)) return undefined;
      return defs
        .referenceSites(view as ResourceManifest, aliases, byModule, declaration)
        .filter((site) => site.refs.length > 0)
        .map((site) => site.path);
    },
  };
}

/**
 * The one answer to "what is this target's input / output schema".
 *
 * Both halves of Telo consume it: `telo check` validates call sites against it,
 * and the kernel binds it to the instance at creation. It lives here rather than
 * in the kernel because it must be browser-safe and because a second
 * implementation would drift — the same split already used for
 * `buildEvalPaths` / `evalPathCovers` and the redaction path parser. Before this
 * there were three one-hop lookups (the analysis registry's editor helpers, the
 * template-body `inputs` typing, the step-context definition fallback) and a
 * runtime that consulted only an explicitly-passed type ref, so static analysis
 * and dispatch could disagree about the very contract they were both checking.
 */

/** Where a resolved contract was declared. Instance-level declarations let one
 *  call site narrow a kind's contract (through an `outputType` field of its own);
 *  kind-level ones are the kind's own signature. */
export type ContractOrigin = "instance" | "kind";

export interface ResolvedContract {
  /** The JSON Schema a value is validated against. */
  schema: Record<string, any>;
  origin: ContractOrigin;
  /** The definition that declared it, when `origin` is `"kind"` — the scope its
   *  named type references resolved in, and what a diagnostic should name. */
  declaredBy?: ResourceDefinition;
}

export interface ContractScope {
  /** Resolves a kind to its definition. Must be scoped to the module that
   *  DECLARED the definition being walked — `extends` aliases are lexical, so a
   *  chain crossing module boundaries re-scopes at each hop. */
  resolveDefinition: DefResolver;
  /**
   * The declarations a named `telo#Type` reference resolves among, given the
   * definition that DECLARED the type field.
   *
   * The parameter exists for a caller that keeps types per module. The analyzer
   * does not: its declarations are one flattened set where names are already
   * unique per module, so it ignores the argument. A caller holding several
   * scopes uses it to avoid resolving a bare name against the wrong module's
   * type of the same name.
   */
  declarationsFor(def: ResourceDefinition | undefined): DeclarationRequests;
  /** How a projection hop reads the flattened list's module stamps. Absent,
   *  every reference resolves by name alone. */
  projectionModules?: ProjectionModules;
  /** The named-shape lookup a schema walk crosses a canonical `$ref` through,
   *  where the declarations answer none (`DeclarationRequests.shapes`). */
  shapes?: NamedShapeLookup;
  /** How a conditional deciding a projected entry's modifier default judges
   *  the entry (see {@link ProjectionScope.conditions}). */
  readonly conditions: ConditionJudge;
}

/** The fallback for a target that declares no contract: anything goes. Not
 *  `additionalProperties: false` — an undeclared contract is an absence of a
 *  claim, not a claim of emptiness. */
export const PERMISSIVE_CONTRACT: Record<string, any> = {
  type: "object",
  additionalProperties: true,
};

/**
 * Resolve a dispatch target's contract, layering:
 *   1. the **instance manifest's** own `inputType:` / `outputType:` — per-call-site
 *      narrowing, opted into simply by the kind declaring the property;
 *   2. the **kind's** contract, resolved to the nearest declaration along
 *      `extends` (see {@link effectiveContractField} — nearest wins, no merge);
 *   3. undefined — the caller decides whether that means permissive.
 *
 * Returns undefined rather than {@link PERMISSIVE_CONTRACT} so a caller can tell
 * "declared nothing" from "declared anything", which the wiring rule and the
 * `run()` guard both need.
 */
export function resolveContract(
  direction: ContractDirection,
  manifest: Record<string, any> | undefined,
  definition: ResourceDefinition | undefined,
  scope: ContractScope,
  /** Collects declaration-derived slots that could not be projected. Omitted by
   *  every caller that only wants the schema; the one pass that REPORTS them
   *  passes an array. */
  projectionFailures?: ProjectionFailure[],
): ResolvedContract | undefined {
  const contract = declaredContract(direction, manifest, definition, scope, projectionFailures);
  recordDerived(manifest, direction, contract?.schema);
  return contract;
}

function declaredContract(
  direction: ContractDirection,
  manifest: Record<string, any> | undefined,
  definition: ResourceDefinition | undefined,
  scope: ContractScope,
  projectionFailures?: ProjectionFailure[],
): ResolvedContract | undefined {
  const own = manifest?.[direction];
  if (own !== undefined && own !== null) {
    const schema = resolveTypeFieldToSchema(own, scope.declarationsFor(definition), manifest);
    if (schema) {
      return {
        schema: declarationResolved(schema, manifest, scope, definition, projectionFailures),
        origin: "instance",
      };
    }
  }

  const declared = effectiveContractField(definition, scope.resolveDefinition, direction);
  if (declared === undefined || declared === null) return undefined;
  const declarer = contractDeclarer(definition, scope.resolveDefinition, direction);
  const schema = resolveTypeFieldToSchema(declared, scope.declarationsFor(declarer));
  if (!schema) return undefined;
  return {
    schema: declarationResolved(schema, manifest, scope, declarer, projectionFailures),
    origin: "kind",
    declaredBy: declarer,
  };
}

/**
 * A contract may be DECLARATION-derived, two ways: a node projecting the
 * declaration of a resource it references (`x-telo-schema-projection-from` — a
 * repository typing its rows from the table it reads), and a node held to a type
 * the declaration names (`x-telo-value-schema-from` — caller data typed by
 * whoever reads it). The manifest is in hand here and nowhere later, so this is
 * where both are resolved — for a kind-declared contract and an
 * instance-declared one alike, since either may carry one.
 */
function declarationResolved(
  schema: Record<string, any>,
  manifest: Record<string, any> | undefined,
  scope: ContractScope,
  declarer: ResourceDefinition | undefined,
  failures?: ProjectionFailure[],
): Record<string, any> {
  const host = valueSchemaHostOf(scope, declarer);
  const projected = resolveSchemaProjections(schema, manifest, host.scope, failures);
  return resolveContractValueSchemas(projected, manifest, host) as Record<string, any>;
}

/** What resolving a named shape reads from its host. */
export interface NamedShapeScope {
  /** The declarations a module-and-name lookup asks by name. */
  readonly declarations: DeclarationRequests;
  /** The holder's import table, and each imported library's own declarations. */
  readonly modules?: Pick<ProjectionModules, "declaringModule" | "libraries">;
}

/**
 * The ONE declaration a type field names, with its `extends` parents folded as
 * contract typing folds them — or undefined when the field holds its schema
 * itself, or names nothing.
 *
 * A named shape is identified by module and name, never by name across the
 * set: a reference stamped with a module-scoped id resolves in that module, an
 * alias-qualified one in the module `holder`'s own import table gives for the
 * alias, and an unqualified or `Self` one — a bare string included — in the
 * holder's module. A name that module does not declare contributes nothing.
 */
export function resolveNamedShape(
  typeField: unknown,
  holder: Record<string, any> | undefined,
  scope: NamedShapeScope,
): NamedContractShape | undefined {
  const named = namedContractShape(typeField);
  if (!named) return undefined;
  const stamped =
    typeField && typeof typeField === "object"
      ? parseCanonicalTypeSchemaId((typeField as Record<string, unknown>).$ref)
      : null;
  const holderMetadata = holder?.metadata as { module?: unknown; declaringModule?: unknown } | undefined;
  const holderModule =
    typeof holderMetadata?.declaringModule === "string"
      ? holderMetadata.declaringModule
      : typeof holderMetadata?.module === "string"
        ? holderMetadata.module
        : undefined;

  // Through the resolution seam: a bound reference where its binding locates
  // it, an alias in the module declaring the shape, a bare or `Self` name in the
  // holder's module — reading a scope member's scope first, whatever
  // module-level id the canonical pass stamped beside it.
  const written = !stamped || isResolvedReference(typeField);
  const lookup = referenceLookup(
    named,
    holderModule,
    (alias) => scope.modules?.declaringModule(holderModule, alias, named.name),
    written ? scopeReadAt(holder) : undefined,
  );
  if (lookup === undefined && !stamped) return undefined;
  let module = holderModule;
  let within: ScopeSite | undefined;
  if (lookup?.by === "bound") {
    module = lookup.module;
    within = lookup.within;
  } else if (stamped) {
    module = stamped.moduleName;
    if (lookup?.by === "scoped") within = lookup.within;
  } else if (lookup?.by === "imported") {
    module = lookup.module;
  } else if (lookup?.by === "scoped") {
    within = lookup.within;
  }
  const name = stamped?.typeName ?? named.name;

  const isShape = (candidate: Record<string, any> | undefined): boolean =>
    !!candidate &&
    isTypeKind(candidate.kind, scope.declarations) &&
    declaredShapeOf(candidate, scope.declarations) !== undefined;
  const names = scope.declarations.names;
  const member = names.scopeMember(name, within);
  const declared = member
    ? member
    : names
      .declarationsOf(name)
      .find((candidate) => {
        const metadata = candidate.metadata as { module?: unknown; declaringModule?: unknown };
        return (
          (metadata.module === module ||
            (module !== undefined && metadata.declaringModule === module)) &&
          isShape(candidate)
        );
      }) ??
    (module !== undefined
      ? (scope.modules?.libraries?.declaration(module, name) as Record<string, any> | undefined)
      : undefined);
  if (!isShape(declared)) return undefined;

  const schema = resolveTypeFieldToSchema(
    { schema: declaredShapeOf(declared, scope.declarations), extends: declared!.extends },
    scope.declarations,
    declared,
  );
  return schema ? { name: named.name, schema } : undefined;
}

/** What a holder reading a declaration's contract finds: its schema, and
 *  whether a contract is written at all — one is, and names no type that
 *  resolves here, where `written` stands without a `schema`. */
export interface ReadContract {
  readonly schema?: Record<string, any>;
  readonly written: boolean;
}

/** A {@link ValueSchemaHost} that also answers a declaration's contract. */
export interface ContractHost extends ValueSchemaHost {
  /** The `direction` contract of `declaration`, of the kind `definition`, as
   *  {@link resolveContract} binds it — `null` for the output of a role that
   *  answers nothing. Without a declaration, what the kind alone says. */
  contractOf(
    direction: ContractDirection,
    declaration: Record<string, any> | undefined,
    definition: ResourceDefinition | undefined,
  ): ReadContract;
}

/** {@link ContractHost.contractOf}, unrecorded in the read ledger: what is typed
 *  from it — the scope of an expression — is recorded whole. */
function readContract(
  direction: ContractDirection,
  declaration: Record<string, any> | undefined,
  definition: ResourceDefinition | undefined,
  scope: ContractScope,
): ReadContract {
  const unanswered = direction === "outputType" ? unansweredSchema(definition, scope.resolveDefinition) : undefined;
  const schema = unanswered ?? declaredContract(direction, declaration, definition, scope)?.schema;
  if (schema) return { schema, written: true };
  const written = declaration?.[direction] ?? effectiveContractField(definition, scope.resolveDefinition, direction);
  return { written: written !== undefined && written !== null };
}

/** How a declaration's contract, and an `x-telo-value-schema-from` location,
 *  are read in a contract scope: a location crosses references the way a
 *  projection hop does, a type field NAMING a shape resolves by
 *  {@link resolveNamedShape} with the declaration holding it as holder, and an
 *  inline or raw one through the general resolver. */
export function valueSchemaHostOf(
  scope: ContractScope,
  declarer?: ResourceDefinition,
): ContractHost {
  const declared = scope.declarationsFor(declarer);
  const declarations = projectionScopeOf(
    declared,
    (kind, declaration) =>
      scope.resolveDefinition(kind, declaration as ResourceDefinition | undefined) as
        | Record<string, any>
        | undefined,
    scope.conditions,
    scope.projectionModules,
  );
  const shapes: NamedShapeScope = { declarations: declared, modules: scope.projectionModules };
  // Each contract is read once per host, by the kind and the declaration.
  const contracts = new WeakMap<object, WeakMap<object, Partial<Record<ContractDirection, ReadContract>>>>();
  return {
    scope: declarations,
    typeSchemaOf: (value, holder) =>
      namedContractShape(value)
        ? resolveNamedShape(value, holder, shapes)?.schema
        : resolveTypeFieldToSchema(value, declared, holder),
    ...(declared.shapes ?? scope.shapes ? { shapes: declared.shapes ?? scope.shapes } : {}),
    contractOf(direction, declaration, definition) {
      const byDeclaration = definition && contracts.get(definition);
      const known = byDeclaration?.get(declaration ?? definition!)?.[direction];
      if (known) return known;
      const read = readContract(direction, declaration, definition, scope);
      if (definition) {
        const held = byDeclaration ?? new WeakMap<object, Partial<Record<ContractDirection, ReadContract>>>();
        if (!byDeclaration) contracts.set(definition, held);
        const key = declaration ?? definition;
        held.set(key, { ...held.get(key), [direction]: read });
      }
      return read;
    },
  };
}

/** What a caller holding a kind of `definition` reads as its answer where its
 *  role answers nothing — a task, a service, a mount — `null`, whatever its
 *  `outputType` says; undefined where the role answers or is not known. */
export function unansweredSchema(
  definition: ResourceDefinition | undefined,
  resolve: DefResolver,
): Record<string, any> | undefined {
  const role = definition ? kindRole(definition, resolve) : undefined;
  return role !== undefined && !answersCaller(entryPointOf(role)) ? { type: "null" } : undefined;
}

/** {@link resolveContract}, falling back to {@link PERMISSIVE_CONTRACT}. For
 *  callers that need a schema unconditionally (CEL context typing), as opposed
 *  to needing to know whether one was declared. */
export function resolveContractSchema(
  direction: ContractDirection,
  manifest: Record<string, any> | undefined,
  definition: ResourceDefinition | undefined,
  scope: ContractScope,
): Record<string, any> {
  return resolveContract(direction, manifest, definition, scope)?.schema ?? PERMISSIVE_CONTRACT;
}

type RefResolver = (ref: string) => Record<string, any> | undefined;

/**
 * What a `$ref` in a contract names, and the document its target's own `#…`
 * references resolve against: a named shape through `resolveRef`, a `#…` pointer
 * against the contract's own document — where a type reached by
 * `x-telo-value-schema-from` is carried (`resolveContractValueSchemas`), and
 * what a validator follows too; a pointer into a named shape as the shape is.
 * `document` is undefined once a walk has left the contract for a named shape,
 * whose own pointers are not followed.
 */
function contractRefTarget(
  ref: string,
  document: Record<string, any> | undefined,
  resolveRef?: RefResolver,
): { target: Record<string, any>; document: Record<string, any> | undefined } | undefined {
  const reached = resolveSchemaReference(ref, document, resolveRef);
  if (!reached) return undefined;
  return { target: reached.node, document: reached.shape === undefined ? document : undefined };
}

/**
 * A copy of `schema` with every `live`-typed node left unconstrained, for
 * validating a runtime value against.
 *
 * Live values travel in BOTH directions — an encoder kind declares a stream on
 * its `inputType` and lists it in `required`, and `Record.Stream`, `Ai`, `Tar`
 * and `Console` do the same — so a one-directional skip would walk a live
 * `Stream` with AJV on the hottest path in the runtime. That is the same defect
 * as `stripCompiledValues` walking a live `ResourceInstance` in a ref slot: a
 * live object in a declared slot is not data to be traversed.
 *
 * EXEMPTION IS A PROPERTY OF THE TYPE, not of a position. This used to neutralize
 * only a key it found in a `properties` map, so an array-OF-streams element was
 * reached and left constrained even though the walk descended into `items`.
 * Reading the exemption off the declared value type makes an item, a union branch
 * and a property the same case, and it is one rule instead of three.
 *
 * The exemption is from VALIDATION, never from TYPING: a live type's declared
 * arguments still travel through every schema-typing walk the analyzer performs.
 *
 * Structural (returns a new object, never mutates), and shared so the analyzer
 * and the kernel exempt the same set.
 *
 * A node standing open is not entered again, so how a node leading back to itself
 * is stripped turns on the way to it, and its answer is not kept. Any other node
 * meets none of the nodes open above it: it is stripped once per document it is
 * read in, and its copy is one object wherever it is reached, so nothing may
 * write into the copy.
 */
export function withLiveValuesSkipped(
  schema: Record<string, any>,
  /** Resolves a `$ref` to the schema it names. Required to see through the
   *  reference form the runtime deliberately KEEPS intact for its validator: a
   *  contract written as `{ $ref: "telo:mod/Type" }` has none of its own
   *  properties, so a walk that cannot follow the reference exempts nothing and
   *  the live value is traversed after all. */
  resolveRef?: (ref: string) => Record<string, any> | undefined,
): Record<string, any> {
  interface Strip {
    readonly node: unknown;
    readonly document: Record<string, any> | undefined;
  }
  interface Frame extends Strip {
    readonly node: object;
    readonly steps: Generator<Strip, unknown, any>;
  }
  const frames: Frame[] = [];
  const open = new Set<object>();
  const nodes = new SharedPaths<unknown>();
  const placeOf = ({ node, document }: Strip): PathId => nodes.extend(nodes.extend(ROOT_PATH, node), document);
  const stripped = new Map<PathId, unknown>();
  /** What each node the walk can reach leads to, in every document it is read in,
   *  whether what it references stands open or not. By the node alone, as `open`
   *  is: one object is met open whichever document it was read in. */
  const readEdges = (): Map<object, object[]> => {
    const edges = new Map<object, object[]>();
    const read = new Set<PathId>();
    const pending: Strip[] = [{ node: schema, document: schema }];
    for (let at = pending.pop(); at; at = pending.pop()) {
      const { node, document } = at;
      if (!node || typeof node !== "object" || isLiveSlot(node) || read.has(placeOf(at))) continue;
      read.add(placeOf(at));
      const { $ref: ref, properties, $defs, items, allOf, anyOf, oneOf } = node as Record<string, any>;
      const followed = typeof ref === "string" ? contractRefTarget(ref, document, resolveRef) : undefined;
      const beneath = Array.isArray(node)
        ? node
        : [...Object.values(properties ?? {}), ...Object.values($defs ?? {}), items, allOf, anyOf, oneOf];
      const next: Strip[] = beneath.map((child) => ({ node: child, document }));
      if (followed) next.push({ node: followed.target, document: followed.document });
      const to = edges.get(node) ?? [];
      edges.set(node, to);
      for (const child of next) {
        if (!child.node || typeof child.node !== "object") continue;
        to.push(child.node);
        pending.push(child);
      }
    }
    return edges;
  };
  let edges: Map<object, object[]> | undefined;
  const leadsBack = new LeadsBack<object>();

  function* strip({ node, document }: Strip & { readonly node: object }): Generator<Strip, unknown, any> {
    if (Array.isArray(node)) {
      const items: unknown[] = [];
      for (const item of node) items.push(yield { node: item, document });
      return items.some((item, index) => item !== node[index]) ? items : node;
    }
    const schema = node as Record<string, any>;

    // Follow a whole-document reference to SEE the annotations behind it, but
    // return the original node when nothing behind it was stripped. Substituting
    // the resolved target unconditionally would break schema identity — the
    // compiled-validator cache is keyed on it — and would move the target out of
    // the document whose `$defs` its own internal `$ref`s resolve against.
    const followed = typeof schema.$ref === "string" ? contractRefTarget(schema.$ref, document, resolveRef) : undefined;
    if (followed && (followed.target === schema || !open.has(followed.target))) {
      const { target } = followed;
      const behind = yield { node: target, document: followed.document };
      if (behind === target) return schema;
      const { $ref: _ref, ...siblings } = schema;
      return Object.keys(siblings).length > 0 ? { ...behind, ...siblings } : behind;
    }

    // A live value one level down (a property, an item, a branch, a nested
    // object) is as live as one at the root, and walking it with AJV is the same
    // defect.
    //
    // `properties` and `$defs` are MAPS of schemas, not schemas — descending into
    // them as if they were would visit nothing, since a map has none of the
    // keywords this walk looks for.
    let changed = false;
    const result: Record<string, any> = { ...schema };
    for (const key of ["properties", "$defs"] as const) {
      const map = schema[key] as Record<string, any> | undefined;
      if (!map || typeof map !== "object") continue;
      let mapChanged = false;
      const next: Record<string, any> = {};
      for (const [name, child] of Object.entries(map)) {
        next[name] = yield { node: child, document };
        if (next[name] !== child) mapChanged = true;
      }
      if (mapChanged) {
        result[key] = next;
        changed = true;
      }
    }
    for (const key of ["items", "allOf", "anyOf", "oneOf"] as const) {
      const child = schema[key];
      if (child === undefined) continue;
      const next = yield { node: child, document };
      if (next !== child) {
        result[key] = next;
        changed = true;
      }
    }
    return changed ? result : schema;
  }

  /** The answer for a node where it is known, or its frame opened. */
  const enter = (strips: Strip): unknown => {
    const { node, document } = strips;
    if (!node || typeof node !== "object") return node;
    if (!Array.isArray(node)) {
      if (open.has(node)) return node;
      // The one rule. An empty schema leaves the node DECLARED but unconstrained,
      // rather than deleted: deleting a property would force `additionalProperties:
      // false` open, and a closed contract would stop rejecting unknown keys the
      // moment it grew a stream — trading one exemption for a hole across the whole
      // shape. `required` is untouched for the same reason: a live value IS present,
      // it is only not walked.
      if (isLiveSlot(node as Record<string, any>)) return {};
      const known = stripped.get(placeOf(strips));
      if (known !== undefined) return known;
      open.add(node);
    }
    frames.push({ node, document, steps: strip({ node, document }) });
    return undefined;
  };

  let answer = enter({ node: schema, document: schema });
  for (let at = frames.at(-1); at; at = frames.at(-1)) {
    const next = at.steps.next(answer);
    if (!next.done) {
      answer = enter(next.value);
      continue;
    }
    answer = next.value;
    frames.pop();
    if (Array.isArray(at.node)) continue;
    open.delete(at.node);
    edges ??= readEdges();
    if (!leadsBack.answer(at.node, (node) => node, (node) => edges!.get(node) ?? [])) stripped.set(placeOf(at), answer);
  }
  return answer as Record<string, any>;
}

/** One visit of a walk over a contract, at the path its node stands at. */
interface ContractVisit extends NodeVisit {
  readonly path: PathId;
  readonly document: Record<string, any> | undefined;
}

/** The visit of `node` at `path`, or none where it is no schema. */
function contractVisit(
  paths: SharedPaths<unknown>,
  node: unknown,
  path: PathId,
  document: Record<string, any> | undefined,
): ContractVisit[] {
  return node && typeof node === "object" ? [{ node, path, document, place: paths.extend(path, document) }] : [];
}

/** The node of `visit` read with what the `$ref` it writes names, its own keywords
 *  winning, and the document that lies in; undefined where that is nothing, or
 *  stands open. */
function referencedContractNode(
  { node, document }: Pick<ContractVisit, "node" | "document">,
  resolveRef: RefResolver | undefined,
  hold: DepthFirstVisit["hold"],
): { s: Record<string, any>; document: Record<string, any> | undefined } | undefined {
  const s = node as Record<string, any>;
  if (typeof s.$ref !== "string" || (!resolveRef && !s.$ref.startsWith("#"))) return { s, document };
  const followed = contractRefTarget(s.$ref, document, resolveRef);
  if (!followed || (followed.target !== node && !hold(followed.target))) return undefined;
  return { s: { ...followed.target, ...s, $ref: undefined }, document: followed.document };
}

/** Every property path in `schema` that can receive a `default:` — the paths a
 *  defaults pass may write to, and therefore exactly how far the caller's inputs
 *  must be copied before AJV's `useDefaults` runs. A flat shallow copy would not
 *  do: `useDefaults` writes at every level it finds a default, so a nested
 *  default would mutate the structure the caller still holds. Bounded by the
 *  schema's defaults rather than by the size of the payload. Each path once, where
 *  the walk first meets it. */
export function defaultBearingPaths(
  schema: Record<string, any>,
  /** See {@link withLiveValuesSkipped} — a contract kept in `$ref` form
   *  declares its defaults behind the reference, and a walk that cannot follow
   *  it would report none, leaving the caller's data shared where a fill lands. */
  resolveRef?: (ref: string) => Record<string, any> | undefined,
): string[][] {
  const paths = new SharedPaths<unknown>();
  const bearing = new Set<PathId>();
  walkDepthFirst(contractVisit(paths, schema, ROOT_PATH, schema)[0]!, (visit, reading) => {
    const entered = referencedContractNode(visit, resolveRef, reading.hold);
    if (!entered) return undefined;
    const { s, document } = entered;
    const { path } = visit;
    if ("default" in s && path !== ROOT_PATH) bearing.add(path);
    return [
      ...Object.entries((s.properties ?? {}) as Record<string, unknown>).flatMap(([key, child]) =>
        contractVisit(paths, child, paths.extend(path, key), document),
      ),
      ...contractBranches(s).flatMap((child) => contractVisit(paths, child, path, document)),
      ...contractVisit(paths, s.items, paths.extend(path, "[]"), document),
    ];
  });
  return [...bearing].map((path) => paths.segments(path) as string[]);
}

/** The branches of a node's compositions, in the order the walks read them. */
const contractBranches = (s: Record<string, any>): unknown[] =>
  (["allOf", "anyOf", "oneOf"] as const).flatMap((key) => (Array.isArray(s[key]) ? s[key] : []));

/**
 * Whether a contract reaches a slot of a value type declaring `members` (`Telo.Url`)
 * anywhere — properties, items, map values, union and intersection branches, through
 * `$ref`. A contract that does is one whose arguments are built from text or an object
 * of members when they cross it.
 */
export function reachesMembersSlot(
  schema: Record<string, any>,
  resolveRef?: (ref: string) => Record<string, any> | undefined,
): boolean {
  const paths = new SharedPaths<unknown>();
  let reached = false;
  walkDepthFirst(contractVisit(paths, schema, ROOT_PATH, schema)[0]!, (visit, reading) => {
    const entered = referencedContractNode(visit, resolveRef, reading.hold);
    if (!entered) return undefined;
    const { s, document } = entered;
    if (membersSlotOf(s)) {
      reached = true;
      reading.end();
      return undefined;
    }
    return [
      ...Object.values((s.properties ?? {}) as Record<string, unknown>),
      ...Object.values((s.patternProperties ?? {}) as Record<string, unknown>),
      s.additionalProperties,
      s.items,
      ...contractBranches(s),
    ].flatMap((child) => contractVisit(paths, child, ROOT_PATH, document));
  });
  return reached;
}

/**
 * `value` with every `default:` the contract declares filled in where the value
 * leaves the property out — what the kernel's binding hands the target, so a
 * call site is judged on the arguments the target will receive. Defaults are
 * read where a validator fills them: off a property's own schema (a `default`
 * beside a `$ref` counts, one on the node the `$ref` names does not), under
 * `properties`, inside list items and through `allOf`; the descent into values
 * that are present follows a `$ref`. Copy-on-write; `onFill` names each path a
 * default was written at.
 *
 * A part of the contract several ways lead to at one value is read there again only
 * where something it reads was written since it was last read and wrote nothing, or
 * where it leads back to itself.
 */
export function withContractDefaults(
  value: unknown,
  schema: Record<string, any>,
  resolveRef?: (ref: string) => Record<string, any> | undefined,
  onFill?: (path: string) => void,
): unknown {
  /** One place in the value, kept while the walk returns to it. */
  interface Position {
    readonly path: string;
    readonly pointer: string;
    readonly beneath: Map<string | number, Position>;
    /** How often what stands here was written into, and how often where a node read before may see it. */
    written: number;
    seen: number;
    /** The one node what stands here was read against, or that there are several. */
    readBy: PathId | "several" | undefined;
    /** Each node read here that wrote nothing, and `seen` as it was. */
    readonly settled: Map<PathId, number>;
  }
  interface Fill {
    readonly data: unknown;
    readonly node: unknown;
    readonly document: Record<string, any> | undefined;
    readonly at: Position;
  }
  interface Frame extends Fill {
    readonly node: object;
    readonly read: PathId;
    readonly depth: number;
    readonly written: number;
    steps: Generator<Fill, unknown, any>;
    /** How deep the least deep node stands that was met again at or beneath this one. */
    closes: number;
  }
  const frames: Frame[] = [];
  const open = new OpenNodes<object, Frame>();
  const nodes = new SharedPaths<unknown>();
  const readAs = (node: unknown, document: unknown): PathId => nodes.extend(nodes.extend(ROOT_PATH, node), document);
  const position = (path: string, pointer: string): Position => ({
    path,
    pointer,
    beneath: new Map(),
    written: 0,
    seen: 0,
    readBy: undefined,
    settled: new Map(),
  });

  // The containers this walk made, written into again rather than copied — unless a door
  // records what stands at its boundaries as the walk passes them.
  const made = currentCarveContext() ? undefined : new Set<object>();
  const owned = <T extends object>(container: T): T => {
    if (made?.has(container)) return container;
    const copy = (Array.isArray(container) ? [...container] : { ...container }) as T;
    made?.add(copy);
    return copy;
  };

  /** What stands at `key` of `out` read against `node`, `next` where it is filled, and `out` with the answer. */
  function* member(
    out: object,
    key: string | number,
    next: unknown,
    node: unknown,
    document: Record<string, any> | undefined,
    at: Position,
    beneath: Position,
  ): Generator<Fill, object, any> {
    const { written: before, seen } = beneath;
    const filled = yield { data: next, node, document, at: beneath };
    const held = (out as Record<string | number, unknown>)[key];
    if (filled === held && beneath.written === before) return out;
    at.written++;
    // A node read here before sees a member it found missing, or one it read whose own members it would
    // see; a boundary's stand-in reads whatever its fill names, so in a door every write is seen.
    if (!made || beneath.seen !== seen || (held === undefined && beneath.readBy === "several")) at.seen++;
    if (filled === held) return out;
    const written = owned(out) as Record<string | number, unknown>;
    written[key] = filled;
    return written;
  }
  /** The place `key` of `at`, read against `node`. */
  const placeBeneath = (
    at: Position,
    key: string | number,
    node: unknown,
    document: Record<string, any> | undefined,
  ): Position => {
    let beneath = at.beneath.get(key);
    if (!beneath) {
      beneath =
        typeof key === "number"
          ? position(`${at.path}[${key}]`, `${at.pointer}/${key}`)
          : position(appendConcreteKey(at.path, key), `${at.pointer}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`);
      at.beneath.set(key, beneath);
    }
    const read = readAs(node, document);
    beneath.readBy = beneath.readBy === undefined || beneath.readBy === read ? read : "several";
    return beneath;
  };

  function* fill(frame: Frame): Generator<Fill, unknown, any> {
    const { at } = frame;
    const entered = referencedContractNode(frame, resolveRef, (target) => {
      const opened = open.enteredWith(target);
      if (opened) frame.closes = Math.min(frame.closes, opened.depth);
      return !opened;
    });
    if (!entered) return frame.data;
    const { s, document } = entered;
    // A boundary's stand-in in a door filling its fill: written where the
    // validator reaches it, before what the node holds beside it.
    let out = reachBoundary(s, frame.data, at.pointer, value);
    if (out !== frame.data) {
      at.written++;
      at.seen++;
    }
    if (Array.isArray(s.allOf)) {
      for (const part of s.allOf) out = yield { data: out, node: part, document, at };
    }

    const properties = s.properties as Record<string, unknown> | undefined;
    if (properties && isPlainRecord(out)) {
      for (const [key, child] of Object.entries(properties)) {
        const beneath = placeBeneath(at, key, child, document);
        let next = (out as Record<string, unknown>)[key];
        if (next === undefined) {
          // The property's OWN schema, as a validator reads it: a default on the
          // node a `$ref` names is not the property's.
          if (!child || typeof child !== "object" || !("default" in child)) continue;
          onFill?.(beneath.path);
          next = structuredClone((child as Record<string, unknown>).default);
        }
        out = yield* member(out as object, key, next, child, document, at, beneath);
      }
    }
    if (s.items && !Array.isArray(s.items) && Array.isArray(out)) {
      for (let index = 0; index < (out as unknown[]).length; index++) {
        const item = (out as unknown[])[index];
        out = yield* member(out as object, index, item, s.items, document, at, placeBeneath(at, index, s.items, document));
      }
    }
    return out;
  }

  /** What stands there where the node adds nothing to it, or its frame opened. */
  const enter = ({ data, node, document, at }: Fill): unknown => {
    if (!node || typeof node !== "object") return data;
    const opened = open.enteredWith(node);
    if (opened) {
      const from = frames.at(-1)!;
      from.closes = Math.min(from.closes, opened.depth);
      return data;
    }
    const read = readAs(node, document);
    if (at.settled.get(read) === at.seen) return data;
    const frame: Frame = { data, node, document, at, read, depth: frames.length, written: at.written, steps: undefined!, closes: Infinity };
    frame.steps = fill(frame);
    open.enter(node, frame);
    frames.push(frame);
    return undefined;
  };

  let answer = enter({ data: value, node: schema, document: schema, at: position("", "") });
  for (let frame = frames.at(-1); frame; frame = frames.at(-1)) {
    const next = frame.steps.next(answer);
    if (!next.done) {
      answer = enter(next.value);
      continue;
    }
    answer = next.value;
    frames.pop();
    open.leave(frame.node);
    if (frame.closes > frame.depth && frame.at.written === frame.written) frame.at.settled.set(frame.read, frame.at.seen);
    const from = frames.at(-1);
    if (from) from.closes = Math.min(from.closes, frame.closes);
  }
  return answer;
}

function isPlainRecord(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Every path in `schema` the author marked `x-telo-sensitive: true` — the
 *  values a trace payload must carry as `[redacted]` rather than verbatim.
 *
 *  It exists because making a credential a dispatched `Telo.Operation` turns its
 *  material into an invoke OUTPUT, and invoke inputs and outputs ride the debug
 *  wire on every call under `--inspect` — which is every watch session. The
 *  kernel's substring scrubbing does not reach them: it has one call site, the
 *  resource-Created event's properties.
 *
 *  Declared by the kind that OWNS the contract, so the kernel names no kind and
 *  any module opts in — the `x-telo-eval` shape. Exempting "an HTTP credential
 *  result" directly would be kind-knowledge in the kernel, and would stop at
 *  that one kind while the same token surfaces wherever else a contract carries
 *  it.
 *
 *  Bounded by the schema's declarations exactly as {@link defaultBearingPaths}
 *  is: a contract marking nothing walks nothing at dispatch. The key is kept and
 *  only the value replaced, per the logging spec §14 — a payload that silently
 *  loses a key reads as a value that was never produced. Each path once, where the
 *  walk first meets it.
 *
 *  A `$ref` is followed wherever it leads — a document-local `$defs` entry, a named
 *  shape — and holds together with what is written beside it, each read in the document
 *  it is written in: a mark either of them writes is read. */
export function sensitivePaths(
  schema: Record<string, any>,
  resolveRef?: (ref: string) => Record<string, any> | undefined,
  /** Collects every schema node, as written, whose own mark the walk reached —
   *  how `telo check` tells a mark a contract reads from one nothing does. */
  reached?: Set<object>,
): string[][] {
  const paths = new SharedPaths<unknown>();
  const sensitive = new Set<PathId>();
  const reach = markReach(schema, resolveRef, "x-telo-sensitive");
  const readings: NodeReadings = new Map();
  const told = new Set<NodeReading>();
  interface MarkVisit extends ContractVisit {
    readonly document: Record<string, any>;
    /** Whether the node is what a `$ref` names, its marks read where that is written. */
    readonly referenced: boolean;
  }
  const visit = (node: unknown, path: PathId, document: Record<string, any>, referenced = false): MarkVisit[] =>
    reach(node, document)
      ? contractVisit(paths, node, path, document).map((at) => ({
          ...at,
          document,
          value: document,
          referenced,
          place: referenced ? paths.extend(at.place as PathId, referenced) : at.place,
        }))
      : [];

  /** Lists the mark `visit`'s node reads, if any; whether the walk stops at it. */
  const stops = ({ node, path, document, referenced }: MarkVisit): boolean => {
    if (referenced) return false;
    const reading = followToMark(node, document, resolveRef, readings);
    // A live value is never walked into, stripped or not.
    if (isLiveSlot(reading.said)) return true;

    // A marked node is redacted WHOLE, so there is nothing below it to mark:
    // descending would emit paths into a value that is already gone. The EMPTY
    // path is legal and means the whole value — a contract whose entire output
    // is the secret is the simplest shape there is, and refusing it silently
    // (which `path.length > 0` did) left exactly that case unredacted.
    if (reading.said["x-telo-sensitive"] !== true) return false;
    if (reached) for (const o of chainNodes(reading, told)) if ((o as any)["x-telo-sensitive"] === true) reached.add(o);
    sensitive.add(path);
    return true;
  };
  const beneath = ({ node, path, document }: MarkVisit): MarkVisit[] => {
    const s = node as Record<string, any>;
    const target = resolveRefIn(s, document, resolveRef);
    const { additionalProperties, patternProperties } = s;
    // A map whose VALUES are secrets — `additionalProperties: {x-telo-sensitive}`
    // — is the shape a headers or query bag takes, and it carries no property
    // names to walk. `{}` is the wildcard segment, the `[]` precedent one axis
    // over.
    const values = paths.extend(path, "{}");
    return [
      ...(target.schema === s && target.root === document ? [] : visit(target.schema, path, target.root, true)),
      ...Object.entries((s.properties ?? {}) as Record<string, unknown>).flatMap(([key, child]) => visit(child, paths.extend(path, key), document)),
      ...visit(additionalProperties, values, document),
      ...(patternProperties && typeof patternProperties === "object"
        ? Object.values(patternProperties).flatMap((child) => visit(child, values, document))
        : []),
      ...contractBranches(s).flatMap((child) => visit(child, path, document)),
      ...visit(s.items, paths.extend(path, "[]"), document),
    ];
  };

  const [start] = visit(schema, ROOT_PATH, schema);
  if (!start) return [];
  // A node met open is read as well, and only not descended into again.
  walkDepthFirst(start, (at) => (stops(at) ? undefined : beneath(at)), stops);
  return [...sensitive].map((path) => paths.segments(path) as string[]);
}

/** The scalar form a declared node's value takes at runtime. `int64`, `uint64`
 *  and `double` are the JSON scalars whose runtime representation is NOT decided
 *  by the value that arrives: a CEL integer is a BigInt, a CEL uint an
 *  a branded `uint` and a CEL double a JS number, and each is `typeof "number" |
 *  "bigint"` away from what a declaration says it is. Everything else — string,
 *  boolean, object, array, and every `instance` value type — is already its own
 *  representation, so it is not listed and never rewritten. */
export type DeclaredScalarForm = ScalarForm;

export interface DeclaredScalarPath {
  readonly path: string[];
  readonly form: DeclaredScalarForm;
}

/** Every path in `schema` whose declared type fixes a scalar representation —
 *  the leaves a value must carry in that form for the contract to be TRUE, not
 *  merely to pass.
 *
 *  A declared shape says what the value IS, the same service a JSON Schema gives
 *  an HTTP response serializer. Telo's CEL layer takes it literally:
 *  `jsonSchemaToCelType` maps `integer` to CEL `int` and `number` to `double`,
 *  and a CEL int IS a BigInt — so a controller handing back a plain JS number at
 *  an `integer` slot makes the declaration a lie that surfaces nowhere until an
 *  expression composes it, as `result.n + 1` type-checking statically and then
 *  dying at dispatch with `no such overload: dyn<double> + int`.
 *
 *  A VALUE TYPE is read through the same rule rather than beside it: a `json`
 *  representation refines a JSON type and contributes its `base` (so
 *  `Telo.TcpPort` is an `int64` slot), while an `instance` representation
 *  REPLACES the JSON layer — a byte buffer and a stream handle are already their
 *  own representation, nothing converts to them, and the walk stops there rather
 *  than descending into a value that is not a plain container. A `json` type
 *  declaring a `celType` contributes that instead (`Telo.Uint64` is a `uint64`
 *  slot).
 *
 *  Bounded by the schema's declarations rather than by the size of the payload,
 *  exactly as {@link defaultBearingPaths} is: a contract declaring no such
 *  scalar walks nothing at dispatch. A union counts when it names exactly one of
 *  the two — `["integer", "null"]` is still the integer branch, while
 *  `["integer", "number"]` fixes nothing and is left alone. A map's values are
 *  the `*` segment, emitted only for an object declaring no names or patterns.
 *
 *  A path is listed once per form it is fixed in, where the walk LAST meets it:
 *  the forms of one path are applied in turn, so of two branches fixing it in two
 *  the last is what the value is left in. */
export function declaredScalarPaths(
  schema: Record<string, any>,
  resolveRef?: (ref: string) => Record<string, any> | undefined,
): DeclaredScalarPath[] {
  const paths = new SharedPaths<unknown>();
  const last = new Map<PathId, { readonly path: PathId; readonly form: DeclaredScalarForm }>();

  // Read backwards, a node after what it leads to and that from its end: what is
  // met first is what a walk forwards meets last.
  walkDepthFirst(contractVisit(paths, schema, ROOT_PATH, schema)[0]!, function* (visit, reading) {
    const entered = referencedContractNode(visit, resolveRef, reading.hold);
    if (!entered) return;
    const { s, document } = entered;
    const { path } = visit;

    const entry = valueTypeOf(s);
    // An `instance` representation replaces the JSON layer: it is its own
    // representation, so there is nothing to normalize to and nothing below it
    // that is a plain container to walk.
    if (entry && entry.representation === "instance") return;

    // A map's values: only where no declared name or pattern could claim a key
    // with another schema, since a path names no exceptions.
    if (!s.properties && !s.patternProperties) yield* contractVisit(paths, s.additionalProperties, paths.extend(path, "*"), document);
    yield* contractVisit(paths, s.items, paths.extend(path, "[]"), document);
    for (const child of contractBranches(s).reverse()) yield* contractVisit(paths, child, path, document);
    for (const [key, child] of Object.entries((s.properties ?? {}) as Record<string, unknown>).reverse()) {
      yield* contractVisit(paths, child, paths.extend(path, key), document);
    }

    // A `json` value type is read through the CEL type it carries — its
    // `celType`, else its base's — so `Telo.Uint64` is a uint slot.
    const celType = entry ? celScalarTypeOf(entry) : undefined;
    const form =
      celType !== undefined ? CEL_SCALAR_FORMS[celType]?.form : scalarFormOf(s.type);
    if (form && path !== ROOT_PATH) last.set(paths.extend(path, form), { path, form });
  });
  return [...last.values()].reverse().map(({ path, form }) => ({ path: paths.segments(path) as string[], form }));
}

/**
 * `value` with every leaf normalized to the representation its declaration
 * names, copied along the containers above each one so the producer's own object
 * is not rewritten under it.
 *
 * A declared shape says what the value IS, not only what it must pass — the same
 * service a JSON Schema gives an HTTP response serializer. Telo's CEL layer
 * takes the declaration literally: `integer` types as CEL `int` and a CEL int is
 * a BigInt, so a controller handing back a plain JS number at an `integer` slot
 * makes the contract a lie that surfaces nowhere until an expression composes it
 * — `result.n + 1` type-checking statically and then dying at dispatch with
 * `no such overload: dyn<double> + int`. Normalizing at the boundary that
 * already knows the declared shape closes it for every kind at once, instead of
 * once per module after each report.
 *
 * Only an EXACT conversion is performed: an integral number becomes an int64,
 * and a BigInt becomes a double only when the round-trip is lossless. A
 * fractional number at an integer slot, a string, a null, a magnitude no double
 * can hold — all are left exactly as they arrived, so a value that genuinely
 * violates the contract is still rejected rather than quietly repaired into
 * something that passes, and a 64-bit integer is never truncated to reach a
 * `number` slot.
 *
 * Here rather than in the kernel because the analyzer evaluates a function body
 * a rule condition calls, and must hand it arguments exactly as the kernel does.
 */
export function normalizeDeclaredScalars(
  value: unknown,
  paths: readonly DeclaredScalarPath[],
): unknown {
  if (paths.length === 0 || !value || typeof value !== "object") return value;
  let out: unknown = value;
  for (const { path, form } of paths) out = normalizeAlong(out, path, form);
  return out;
}

function normalizeAlong(
  node: unknown,
  segments: readonly string[],
  form: DeclaredScalarForm,
): unknown {
  // A live resource is no declared value to read a scalar of.
  if (!node || typeof node !== "object" || getRefIdentity(node)) return node;
  const [head, ...rest] = segments;

  if (head === "[]") {
    if (!Array.isArray(node)) return node;
    let changed = false;
    const next = node.map((item) => {
      const value = rest.length === 0 ? asForm(item, form) : normalizeAlong(item, rest, form);
      if (value !== item) changed = true;
      return value;
    });
    return changed ? next : node;
  }

  if (head === "*") {
    if (Array.isArray(node)) return node;
    const map = node as Record<string, unknown>;
    let copy: Record<string, unknown> | undefined;
    for (const [key, child] of Object.entries(map)) {
      const next = rest.length === 0 ? asForm(child, form) : normalizeAlong(child, rest, form);
      if (next === child) continue;
      copy ??= { ...map };
      copy[key] = next;
    }
    return copy ?? node;
  }

  const container = node as Record<string, unknown>;
  if (!(head! in container)) return node;
  const child = container[head!];
  const next = rest.length === 0 ? asForm(child, form) : normalizeAlong(child, rest, form);
  if (next === child) return node;
  // Copy-on-write, and only once a leaf actually moved: a producer may hand back
  // an object it retains (a cached record, a live config), and rewriting it in
  // place would change what it holds.
  const copy: Record<string, unknown> = Array.isArray(container)
    ? ([...container] as unknown as Record<string, unknown>)
    : { ...container };
  copy[head!] = next;
  return copy;
}

function asForm(value: unknown, form: DeclaredScalarForm): unknown {
  if (form === "int64") {
    return typeof value === "number" && Number.isInteger(value) ? BigInt(value) : value;
  }
  if (form === "uint64") {
    // Exact only, as for int64: a fractional number, and anything outside the
    // unsigned range, arrives unchanged.
    const integral =
      typeof value === "bigint"
        ? value
        : typeof value === "number" && Number.isSafeInteger(value)
          ? BigInt(value)
          : undefined;
    return integral !== undefined && CEL_SCALAR_FORMS.uint!.range!.accepts(integral)
      ? celUint(integral)
      : value;
  }
  if (typeof value !== "bigint") return value;
  const asNumber = Number(value);
  // Lossless only. Past the safe range a double cannot hold the integer.
  return BigInt(asNumber) === value ? asNumber : value;
}

function scalarFormOf(declared: unknown): DeclaredScalarForm | undefined {
  if (typeof declared === "string") return scalarFormOfJsonType(declared)?.form;
  if (!Array.isArray(declared)) return undefined;
  const integer = declared.includes("integer");
  const number = declared.includes("number");
  // A union naming both fixes nothing — either representation satisfies it, so
  // rewriting one into the other would be a choice the declaration never made.
  if (integer === number) return undefined;
  return scalarFormOfJsonType(integer ? "integer" : "number")?.form;
}

/**
 * What typing a value by `manifest`'s `direction` contract reads of the
 * declaration: the instance's own field and what it names — a type by its
 * identity, a named shape whole — and, where the instance's own contract or
 * the one its kind declares (`kindContract`, the field resolved along
 * `extends`) derives a part of the contract from the declaration it binds to,
 * what each such derivation reads, `definition` being the definition the
 * declaration's kind resolves to and `projectionDeclarer` the document
 * declaring that kind's projection.
 */
export function contractReads(
  direction: ContractDirection,
  manifest: Record<string, any>,
  kindContract: unknown,
  definition: Record<string, any> | undefined,
  projectionDeclarer: Record<string, any> | undefined,
): ReadPlace[] {
  const out: ReadPlace[] = [{ kind: "reference", keys: [direction], transitive: false, reads: READS_IDENTITY }];
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    const node = value as Record<string, any>;
    const annotated = { node, at: [], item: [], delegate: () => [], definition, schema: undefined, projectionDeclarer };
    if (node["x-telo-schema-projection-from"] !== undefined) {
      out.push(...projectionFromReads({ ...annotated, value: node["x-telo-schema-projection-from"] }));
    }
    if (node["x-telo-value-schema-from"] !== undefined) {
      out.push(...valueSchemaFromReads({ ...annotated, value: node["x-telo-value-schema-from"] }));
    }
    for (const field of Object.values(node)) visit(field);
  };
  visit(manifest[direction]);
  visit(kindContract);
  return out;
}

/** Where a declaration a CEL site's typing reaches through a reference is
 *  read: what a dispatch to it is typed by — its contracts, a type each names
 *  by its identity, a named shape whole, and the value slot its kind derives
 *  an output contract from. */
export const dispatchReads: ReferentReads = (referent) => {
  const slot = valueDerivedSlot(referent.schema, "outputType");
  return [
    { kind: "reference", keys: ["outputType"], transitive: false, reads: READS_IDENTITY },
    { kind: "reference", keys: ["inputType"], transitive: false, reads: READS_IDENTITY },
    ...(slot ? [{ kind: "value" as const, keys: slot }] : []),
  ];
};

/** Whether a contract field holds a node typed from the declaration it binds
 *  to: a projection, or a value held to a type the declaration names. */
export function derivesFromDeclaration(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(derivesFromDeclaration);
  for (const [key, field] of Object.entries(value)) {
    if (key === "x-telo-schema-projection-from" || key === "x-telo-value-schema-from") return true;
    if (derivesFromDeclaration(field)) return true;
  }
  return false;
}
