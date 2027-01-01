/**
 * **Every value a resource writes at a slot whose schema comes from elsewhere,
 * paired with that schema** — the single reader of those sites.
 *
 * A kind's own `schema:` types most of a resource. Four shapes of site it does
 * not type, because what the value must be is declared by ANOTHER document:
 *
 *  - a call's argument map — a step's `inputs:` beside its `invoke:`, the map a
 *    reference slot names through its `x-telo-ref` `inputs:` pointer (an HTTP
 *    route, an Application's inline boot target), and a template definition's
 *    top-level `inputs:` — typed by the target's input contract;
 *  - an `x-telo-schema-from` slot, typed by another kind's schema (resolved in
 *    `schema-from-sites.ts`, where its anchor's refusals are worded);
 *  - an `x-telo-value-schema-from` slot, typed by a type the resource declares.
 *
 * `telo check` validates each site against the schema resolved here, and the
 * kernel decodes the plain-encoded literals at each one when it creates the
 * resource, through the same enumeration — so the two halves read one value at
 * one site against one schema. Browser-safe; resolution the host alone can
 * answer (which declaration a name means, which manifests hold named types) is
 * supplied by the caller.
 */
import { listRequests, type DeclarationRequests } from "./declaration-requests.js";
import { isCompiledValue, type ResourceDefinition, type ResourceManifest } from "@telorun/sdk";
import { isTaggedSentinel } from "@telorun/templating";
import type { AliasResolver } from "./alias-resolver.js";
import type { DefinitionLookup } from "./definition-registry.js";
import type { ConditionJudge } from "./schema-comparison.js";
import { judgeWithoutShapes } from "./schema-validation.js";
import {
  analyzerContractScope,
  resolveContract,
  valueSchemaHostOf,
  type ContractDirection,
  type ContractScope,
  type ResolvedContract,
} from "./invocation-contract.js";
import { assignConcretePath, getRefIdentity, navigateConcretePath } from "@telorun/sdk";
import { visitManifest } from "./manifest-visitor.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { enclosingProperty, fedMembers, siteRefEntry, type FedMember, type ReachSite } from "./reach-sites.js";
import { holderInputNames } from "./ref-slot.js";
import { readArgumentMapDefault, stepArgumentMapOf, type ArgumentMapDefault } from "./argument-map-default.js";
import { withCanonicalBodySchemaIds, withCanonicalRefSentinels } from "./resolve-schema-type-refs.js";
import { isSchemaFromSite, schemaFromSites } from "./schema-from-sites.js";
import { resolveLocalRef, walkStepArray } from "./schema-walk.js";
import { readStepSlot } from "./step-slot.js";
import { dispatchTargetOf } from "./template-body.js";
import { bodyDeclarationRequests, bodyEntryDeclarations } from "./template-body-lookup.js";
import type { LibraryDeclarations } from "./library-declarations.js";
import { isKindDocument } from "./kind-declaration.js";
import { resolveTypeFieldToSchema } from "./type-field-schema.js";
import {
  describeValueSchemaLocation,
  keyedMapAt,
  keyedMapSchema,
  memberNameAt,
  memberTypeOf,
  resolveScopeValues,
  valueSchemaSlots,
  valueSchemaTypes,
  type ValueSchemaHost,
  type ValueSchemaReach,
  type ValueSchemaSlot,
} from "./value-schema-slot.js";
import { isResolvedReference, resolvedReference } from "./resolved-reference.js";

/** What resolving a site needs from its host. */
export interface DerivedSlotContext {
  readonly defs: DefinitionLookup;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
  readonly rootModules: ReadonlySet<string>;
  /** Each imported library's own declarations, which a projected contract's
   *  hop may reach. */
  readonly libraries?: LibraryDeclarations;
  /** The declarations a named type resolves against. */
  readonly types: DeclarationRequests;
  /** The declaration a `{kind, name, alias?}` reference written at `path` of
   *  the context's resource names, or undefined. */
  resolveTarget(ref: Record<string, any>, path?: string): Record<string, any> | undefined;
  /** How a projected contract's conditional modifier default judges an entry. */
  readonly conditions: ConditionJudge;
}

/** A call's argument map and the target it is for. */
export interface CallSite {
  /** How the argument map was found: a step body, a reference slot's `inputs:`
   *  pointer, or a template definition's top-level `inputs:`. */
  readonly origin: "step" | "slot" | "template";
  /** Concrete path of the argument map. */
  readonly path: string;
  /** Concrete path of the reference to the target, where one is written. */
  readonly reference?: string;
  readonly values: Record<string, any>;
  /** The target reference as written, or `{ kind }` for a template's dispatch. */
  readonly invoke: Record<string, any>;
  readonly invokedManifest: Record<string, any> | undefined;
  readonly invokedDefinition: ResourceDefinition | undefined;
  /** The target's input contract; undefined when it declares none. */
  readonly contract: ResolvedContract | undefined;
  /** The step itself and its item schema — only a step declares a re-attempt. */
  readonly step?: { readonly value: Record<string, any>; readonly schema: Record<string, any> };
  /** Set where no argument map is written: `values` is the `default:` its
   *  property declares, and `path` the reference — the slot, or the step's
   *  invoke field — since no map exists to point at. */
  readonly omitted?: { readonly inputsPath: string };
  /** Set where the slot's `completedWhen` sibling holds `true`: the target
   *  obtains every input the map leaves unbound, so none is missing. */
  readonly completed?: true;
  /** Set where the slot declares `restInputs: data`: what neither the holder
   *  nor the map supplies arrives per call as data, so none is missing, and
   *  each such member must be serializable. Carries the slot's concrete path. */
  readonly restInputs?: { readonly slotPath: string };
  /** Set where the holder passes arguments itself — the slot declares
   *  `inputType`, or a sibling slot's `outputTo` fills a member — beside the
   *  map, and the slot's concrete path. */
  readonly holder?: SlotHolderInputs;
}

/** The arguments a reference slot's holder passes its target itself. */
export interface SlotHolderInputs {
  /** The slot's `inputType`, a schema naming each member under `properties`. */
  readonly inputType?: Record<string, any>;
  /** The slot's `passes`: members the holder passes from its own data. */
  readonly passes?: Record<string, unknown>;
  /** The members a sibling slot's `outputTo` fills with its target's output,
   *  where that sibling holds a value. */
  readonly fed: readonly FedMember[];
  /** The concrete path of the reference slot. */
  readonly slotPath: string;
}

/** What the holder of `site`'s slot passes its target itself, or undefined for
 *  a slot declaring no `inputType` that no sibling holding a value feeds
 *  through its `outputTo`. */
export function slotHolderInputs(site: ReachSite): SlotHolderInputs | undefined {
  if (site.refs.length === 0) return undefined;
  const { inputType, passes } = siteRefEntry(site);
  const fed: FedMember[] = [];
  for (const ref of site.refs) {
    for (const each of fedMembers(ref, site.holder)) {
      if (!fed.some((known) => known.member === each.member && known.from === each.from)) fed.push(each);
    }
  }
  if (!inputType && !passes && fed.length === 0) return undefined;
  return { ...(inputType ? { inputType } : {}), ...(passes ? { passes } : {}), fed, slotPath: site.path };
}

/** The slot's concrete path where it declares `restInputs: data`. */
export function slotRestInputs(site: ReachSite): { slotPath: string } | undefined {
  return site.refs.length > 0 && siteRefEntry(site).restInputs === "data" ? { slotPath: site.path } : undefined;
}

/** Every member a slot's holder passes itself, by name. */
export function holderPassedNames(holder: SlotHolderInputs): string[] {
  const names = holderInputNames(holder);
  for (const { member } of holder.fed) if (!names.includes(member)) names.push(member);
  return names;
}

/** An `x-telo-value-schema-from` slot and the type it must satisfy. */
export interface ValueSchemaSite {
  readonly path: string;
  readonly value: unknown;
  readonly schema: Record<string, any>;
  /** The resource field naming the type. */
  readonly from: string;
  /** Every place of the resource naming it, a location's `*` segments resolved. */
  readonly askedAt: readonly string[];
}

/** One site, reduced to what decoding needs: the value, its schema, and how to
 *  put a replaced value back. */
export interface DerivedSlot {
  readonly path: string;
  readonly value: unknown;
  readonly schema: Record<string, any>;
  replace(next: unknown): void;
}

function contractScopeOf(ctx: DerivedSlotContext) {
  return analyzerContractScope(
    ctx.defs,
    ctx.aliases,
    { aliasesByModule: ctx.aliasesByModule, rootModules: ctx.rootModules, libraries: ctx.libraries },
    ctx.types,
    ctx.conditions,
  );
}

export function callSiteAt(
  origin: CallSite["origin"],
  path: string,
  values: Record<string, any>,
  invoke: Record<string, any>,
  manifest: Record<string, any>,
  ctx: DerivedSlotContext,
  step?: CallSite["step"],
  omitted?: CallSite["omitted"],
): CallSite {
  const scope = contractScopeOf(ctx);
  const readingModule = (manifest.metadata as { module?: string } | undefined)?.module;
  const invokedKind = typeof invoke.kind === "string" ? invoke.kind : undefined;
  const invokedManifest = isResolvedReference(invoke) ? ctx.resolveTarget(invoke, path) : invoke;
  const invokedDefinition = invokedKind ? scope.resolveIn(invokedKind, readingModule) : undefined;
  return {
    origin,
    path,
    values,
    invoke,
    invokedManifest,
    invokedDefinition,
    contract: resolveContract("inputType", invokedManifest, invokedDefinition, scope),
    ...(step ? { step } : {}),
    ...(omitted ? { omitted } : {}),
  };
}

/** One step item of a step body, with what reading its call needs. */
export interface StepItem {
  readonly path: string;
  readonly value: Record<string, any>;
  readonly itemSchema: Record<string, any>;
  /** The field holding its target, and the one holding its arguments. */
  readonly invokeField: string;
  readonly inputsField: string;
  /** What the argument-map property declares about an omitted map. */
  readonly inputsDefault: ArgumentMapDefault;
}

/** Every step item of `manifest`'s step bodies whose item schema declares an
 *  argument map: the invoke field the step slot names, and whichever sibling
 *  declares `x-telo-topology-role: inputs`. */
export function stepItemsOf(manifest: Record<string, any>, defSchema: Record<string, any>): StepItem[] {
  const out: StepItem[] = [];
  const props = defSchema.properties as Record<string, any> | undefined;
  if (!props) return out;
  for (const [fieldName, fieldSchema] of Object.entries(props)) {
    const slot = readStepSlot(fieldSchema);
    if (!slot) continue;
    const steps = manifest[fieldName];
    if (!Array.isArray(steps)) continue;
    const itemSchema = resolveLocalRef(fieldSchema.items as Record<string, any> | undefined, defSchema);
    if (!itemSchema) continue;
    const map = stepArgumentMapOf(itemSchema, defSchema);
    if (!map) continue;
    const inputsDefault = readArgumentMapDefault(map.property);
    walkStepArray(steps, itemSchema, defSchema, fieldName, (step, path) => {
      out.push({ path, value: step, itemSchema, invokeField: slot.invoke, inputsField: map.field, inputsDefault });
    });
  }
  return out;
}

/** The call a step item makes: its argument map against its target — or, where
 *  it writes none, the default its property declares, reported at the invoke
 *  field. Undefined where it names no target, writes a map that is no object, or
 *  omits one whose property declares no literal default. */
export function stepCallSiteOf(item: StepItem, manifest: Record<string, any>, ctx: DerivedSlotContext): CallSite | undefined {
  const invoke = item.value[item.invokeField];
  const values = item.value[item.inputsField];
  // A live resource a template handed on is no declaration to read a contract from.
  if (!invoke || typeof invoke !== "object" || getRefIdentity(invoke)) return undefined;
  const step = { value: item.value, schema: item.itemSchema };
  const inputsPath = `${item.path}.${item.inputsField}`;
  if (values === undefined) {
    if (!("default" in item.inputsDefault)) return undefined;
    return callSiteAt("step", `${item.path}.${item.invokeField}`, structuredClone(item.inputsDefault.default), invoke, manifest, ctx, step, {
      inputsPath,
    });
  }
  if (!values || typeof values !== "object" || Array.isArray(values)) return undefined;
  return { ...callSiteAt("step", inputsPath, values, invoke, manifest, ctx, step), reference: `${item.path}.${item.invokeField}` };
}

/** Every step's argument map, found through the step grammar. */
export function stepCallSites(
  manifest: Record<string, any>,
  defSchema: Record<string, any>,
  ctx: DerivedSlotContext,
): CallSite[] {
  return stepItemsOf(manifest, defSchema).flatMap((item) => stepCallSiteOf(item, manifest, ctx) ?? []);
}

/** Every argument map a reference slot names through its `x-telo-ref` `inputs:`
 *  pointer, relative to the object enclosing the slot. */
export function slotCallSites(
  manifest: Record<string, any>,
  sites: readonly ReachSite[],
  ctx: DerivedSlotContext,
): CallSite[] {
  const out: CallSite[] = [];
  for (const site of sites) {
    const inputsPath = slotInputsPath(site);
    if (inputsPath === undefined) continue;
    const invoke = site.data;
    if (!invoke || typeof invoke !== "object" || Array.isArray(invoke)) continue;
    const values = navigateConcretePath(manifest, inputsPath);
    const completed = slotCompleted(site, manifest);
    const holder = slotHolderInputs(site);
    const restInputs = slotRestInputs(site);
    let call: CallSite | undefined;
    if (values === undefined) call = omittedSlotCallSite(site, manifest, ctx);
    else if (values && typeof values === "object" && !Array.isArray(values)) {
      call = callSiteAt("slot", inputsPath, values as Record<string, any>, invoke as Record<string, any>, manifest, ctx);
    }
    if (!call) continue;
    out.push({ ...call, ...(completed ? { completed } : {}), ...(holder ? { holder } : {}), ...(restInputs ? { restInputs } : {}) });
  }
  return out;
}

/** The concrete path of the sibling a reference slot's `completedWhen` names,
 *  relative to the object enclosing the slot; undefined for a slot naming
 *  none. */
export function slotCompletedWhenPath(site: ReachSite): string | undefined {
  if (site.refs.length === 0) return undefined;
  const completedWhen = siteRefEntry(site).completedWhen;
  const pointer = completedWhen ? pointerSegments(completedWhen) : undefined;
  if (!pointer) return undefined;
  const enclosing = site.path.slice(0, Math.max(0, site.path.lastIndexOf(".")));
  return [enclosing, ...pointer].filter(Boolean).join(".");
}

/** `true` where the sibling a slot's `completedWhen` names holds a literal
 *  `true` in `manifest`; anything else there — absent, `false`, an
 *  expression — completes nothing. */
function slotCompleted(site: ReachSite, manifest: Record<string, any>): true | undefined {
  const path = slotCompletedWhenPath(site);
  return path !== undefined && navigateConcretePath(manifest, path) === true ? true : undefined;
}

/** What the property a reference slot's `inputs:` pointer names declares about
 *  an omitted map, read against the object enclosing the slot; undefined for a
 *  slot pairing none. */
export function slotArgumentMapDefault(site: ReachSite): ArgumentMapDefault | undefined {
  for (const ref of site.refs) {
    if (ref.slot.inputs === undefined) continue;
    const property = enclosingProperty(ref, ref.slot.inputs);
    return property && readArgumentMapDefault(property);
  }
  return undefined;
}

/** The call a reference slot writing no argument map makes: the default its
 *  property declares — `{}` beside a holder's own arguments where it declares
 *  none — reported at the slot. Undefined where the slot pairs no map, holds no
 *  reference, or neither a literal default nor a holder supplies the call. */
export function omittedSlotCallSite(
  site: ReachSite,
  manifest: Record<string, any>,
  ctx: DerivedSlotContext,
): CallSite | undefined {
  const inputsPath = slotInputsPath(site);
  const invoke = site.data;
  if (inputsPath === undefined || !invoke || typeof invoke !== "object" || Array.isArray(invoke)) return undefined;
  const reading = slotArgumentMapDefault(site);
  // A holder passing arguments of its own calls with only those where the
  // author writes no map and its property declares no default.
  const values =
    reading && "default" in reading
      ? structuredClone(reading.default)
      : slotHolderInputs(site)
        ? {}
        : undefined;
  if (values === undefined) return undefined;
  const holder = slotHolderInputs(site);
  const call = callSiteAt("slot", site.path, values, invoke as Record<string, any>, manifest, ctx, undefined, {
    inputsPath,
  });
  return holder ? { ...call, holder } : call;
}

/** The concrete path of the argument map a reference slot names through its
 *  `x-telo-ref` `inputs:` pointer, relative to the object enclosing the slot;
 *  undefined for a slot naming none. */
export function slotInputsPath(site: ReachSite): string | undefined {
  if (site.refs.length === 0) return undefined;
  const inputs = siteRefEntry(site).inputs;
  if (!inputs) return undefined;
  const pointer = pointerSegments(inputs);
  if (!pointer) return undefined;
  const enclosing = site.path.slice(0, Math.max(0, site.path.lastIndexOf(".")));
  return [enclosing, ...pointer].filter(Boolean).join(".");
}

/** A JSON Pointer naming a sibling FIELD path. An array index is not a field,
 *  so a pointer carrying one names nothing this can resolve. */
function pointerSegments(pointer: string): string[] | undefined {
  if (!pointer.startsWith("/")) return undefined;
  const segments = pointer
    .slice(1)
    .split("/")
    .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
  return segments.every((s) => s.length > 0 && !/^\d+$/.test(s)) ? segments : undefined;
}

/** The `resources:` entry a template definition's dispatch slot names, as the
 *  template creates it: in the defining module, its references read through the
 *  body's lookup, so a contract its kind derives from it names what the
 *  kernel's child context does. */
export interface DispatchedBodyEntry {
  readonly kind: string;
  readonly name: string;
  /** Its own `direction` contract in canonical form. */
  readonly entry: Record<string, any> | undefined;
  readonly definition: ResourceDefinition | undefined;
  /** The scope its contracts resolve in. */
  readonly scope: ContractScope;
}

export function dispatchedBodyEntry(
  manifest: Record<string, any>,
  slot: "invoke" | "provide",
  direction: ContractDirection,
  ctx: DerivedSlotContext,
): DispatchedBodyEntry | undefined {
  const target = dispatchTargetOf(manifest, slot);
  if (!target) return undefined;
  const scope = contractScopeOf(ctx);
  const module = (manifest.metadata as { module?: string } | undefined)?.module;
  // The entry is authoring data, so a named shape in its contract is still a
  // `!ref`; it is read in the canonical form a registered resource carries.
  const aliases = moduleAliasScope(manifest.metadata, ctx.aliases, ctx.aliasesByModule);
  const siblings = bodyEntryDeclarations(manifest, module);
  const written = target.entry && withCanonicalBodySchemaIds(target.entry, module, aliases);
  return {
    kind: target.kind,
    name: target.name,
    entry: written && {
      ...written,
      metadata: { ...written.metadata, module },
      [direction]: withCanonicalRefSentinels(written[direction], module, (alias, name) => aliases?.declaringModule(alias, name)),
    },
    definition: scope.resolveIn(target.kind, module),
    scope: {
      ...scope,
      declarationsFor: (def: ResourceDefinition | undefined) =>
        bodyDeclarationRequests(scope.declarationsFor(def), siblings, module),
    },
  };
}

/**
 * A template definition's top-level `inputs:`, against the input contract of
 * whatever its `invoke:` / `provide:` dispatches to.
 *
 * The sanctioned spelling is a `!ref` naming a `resources:` entry, which is
 * still a sentinel on a definition (`resolveRefSentinels` skips these
 * documents), so it is resolved the one way a dispatch slot ever is —
 * {@link dispatchTargetOf} — and the ENTRY's own declaration is the contract's
 * first layer, exactly as it is when the kernel dispatches to it. The deprecated
 * `{kind, name}` object form resolves through the kind alone, as it always has.
 */
export function templateCallSite(
  manifest: Record<string, any>,
  ctx: DerivedSlotContext,
): CallSite | undefined {
  if (manifest.kind !== "Telo.Definition") return undefined;
  const values = manifest.inputs;
  if (!values || typeof values !== "object" || Array.isArray(values)) return undefined;
  const scope = contractScopeOf(ctx);
  const module = (manifest.metadata as { module?: string } | undefined)?.module;

  for (const slot of ["invoke", "provide"] as const) {
    const dispatched = dispatchedBodyEntry(manifest, slot, "inputType", ctx);
    if (!dispatched) continue;
    return {
      origin: "template",
      path: "inputs",
      values,
      invoke: resolvedReference(dispatched.kind, dispatched.name),
      invokedManifest: dispatched.entry,
      invokedDefinition: dispatched.definition,
      contract: resolveContract("inputType", dispatched.entry, dispatched.definition, dispatched.scope),
    };
  }

  const dispatch = [manifest.invoke, manifest.provide].find(
    (d) => d && typeof d === "object" && !Array.isArray(d) && typeof d.kind === "string",
  ) as Record<string, any> | undefined;
  if (!dispatch) return undefined;
  const definition = scope.resolveIn(dispatch.kind, module);
  return {
    origin: "template",
    path: "inputs",
    values,
    invoke: { kind: dispatch.kind },
    invokedManifest: undefined,
    invokedDefinition: definition,
    contract: resolveContract("inputType", undefined, definition, scope),
  };
}

/** What reading a value slot's location needs: the manifests a named type
 *  resolves against, and — for a location crossing a reference — the host that
 *  follows it. Without one a location stays inside the resource. */
export interface ValueSchemaSiteContext {
  /** The declarations a named type resolves against. */
  readonly types: DeclarationRequests;
  readonly valueSchemaHost?: ValueSchemaHost;
}

/** A host for a caller holding no module scope: no path is a reference site, so
 *  a location is read off the resource alone. */
function resourceLocalHost(types: DeclarationRequests): ValueSchemaHost {
  return {
    scope: {
      resolveManifest: () => undefined,
      resolveDefinition: () => undefined,
      referenceSlots: () => [],
      conditions: judgeWithoutShapes,
    },
    typeSchemaOf: (value, holder) => resolveTypeFieldToSchema(value, types, holder),
    ...(types.shapes ? { shapes: types.shapes } : {}),
  };
}

/** Every `x-telo-value-schema-from` slot, with each type its locations name. A
 *  location naming no type opts out. */
export function valueSchemaSites(
  manifest: Record<string, any>,
  defSchema: Record<string, any> | undefined,
  ctx: ValueSchemaSiteContext,
): ValueSchemaSite[] {
  if (!defSchema) return [];
  const host = ctx.valueSchemaHost ?? resourceLocalHost(ctx.types);
  return valueSchemaSlots(defSchema).flatMap((slot) => slotValueSites(manifest, slot, valueSchemaTypes(manifest, slot.from, host)));
}

/** The values `manifest` holds at `slot`, each held to each of `types`. */
export function slotValueSites(
  manifest: Record<string, any>,
  slot: ValueSchemaSlot,
  types: readonly ValueSchemaReach[],
): ValueSchemaSite[] {
  const out: ValueSchemaSite[] = [];
  const { scope } = slot;
  const label = describeValueSchemaLocation(slot.from);
  for (const { schema: type, member, memberName, askedAt } of types) {
    const keyedMaps = new Set<string>();
    // An absolute member names one property per reached type, read off its holder.
    const absolute = member && "absolute" in member ? memberTypeOf(type, memberName!) : undefined;
    for (const { path, value } of resolveScopeValues(manifest, scope)) {
      if (!member) {
        out.push({ path, value, schema: type, from: label, askedAt });
        continue;
      }
      if ("absolute" in member) {
        if (absolute) out.push({ path, value, schema: absolute, from: label, askedAt });
        continue;
      }
      // A map keyed by the type's properties refuses a key naming none.
      const keyed = keyedMapAt(slot, path, member);
      if (keyed && !keyedMaps.has(keyed.path)) {
        keyedMaps.add(keyed.path);
        const map = navigateConcretePath(manifest, keyed.path);
        const keys = keyedMapSchema(type, keyed.map.node, keyed.map.pattern, () => ({}));
        if (keys && isWrittenMap(map)) out.push({ path: keyed.path, value: map, schema: keys, from: label, askedAt });
      }
      // A key the kind's schema fixes, and the type does not declare,
      // contributes nothing.
      const name = memberNameAt(manifest, path, member);
      const schema = name === undefined ? undefined : memberTypeOf(type, name);
      if (schema) out.push({ path, value, schema, from: label, askedAt });
    }
  }
  return out;
}

/** A map written as one, never an expression standing for one. */
function isWrittenMap(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !isTaggedSentinel(value) &&
    !isCompiledValue(value)
  );
}

/**
 * Every derived slot of ONE resource, for a host that decodes rather than
 * reports: the kernel, at creation. The same enumerators the checks run, over
 * the same resource, in the same scope.
 */
export function derivedSlotsOf(
  resource: ResourceManifest,
  ctx: DerivedSlotContext,
): DerivedSlot[] {
  const manifest = resource as unknown as Record<string, any>;
  const moduleScope = moduleAliasScope(resource.metadata, ctx.aliases, ctx.aliasesByModule);
  const resolvedKind = moduleScope.resolveKind(resource.kind);
  const definition =
    ctx.defs.resolve(resource.kind) ?? (resolvedKind ? ctx.defs.resolve(resolvedKind) : undefined);
  // The author-facing schema, inheritance resolved — the one `telo check` types
  // the resource against, so a slot a parent declares is found on its child.
  const schema = ctx.defs.effectiveSchemaOf(definition) as Record<string, any> | undefined;
  const out: DerivedSlot[] = [];
  const at = (path: string, value: unknown, schema: Record<string, any>) =>
    out.push({ path, value, schema, replace: (next) => assignConcretePath(manifest, path, next) });

  const calls: CallSite[] = [
    ...(schema ? stepCallSites(manifest, schema, ctx) : []),
    ...slotCallSites(
      manifest,
      ctx.defs.referenceSites(resource, ctx.aliases, ctx.aliasesByModule),
      ctx,
    ),
  ];
  const template = templateCallSite(manifest, ctx);
  if (template) calls.push(template);
  // An omitted map is judged as its default, never written into the manifest.
  for (const call of calls) {
    if (call.contract && !call.omitted) at(call.path, call.values, call.contract.schema);
  }
  const valueSchemaHost = valueSchemaHostOf(contractScopeOf(ctx));
  for (const site of valueSchemaSites(manifest, schema, {
    types: ctx.types,
    valueSchemaHost,
  })) {
    at(site.path, site.value, site.schema);
  }
  visitManifest(
    [resource],
    ctx.defs,
    {
      onSchemaFrom: (e) => {
        const slot = { fieldPath: e.fieldPath, path: e.concretePath, value: e.value, holder: e.holder };
        for (const site of schemaFromSites(manifest, slot, e.entry.schemaFrom, ctx)) {
          if (isSchemaFromSite(site)) at(site.path, site.value, site.schema);
        }
      },
    },
    {
      aliases: ctx.aliases,
      aliasesByModule: ctx.aliasesByModule,
      skip: isKindDocument,
    },
  );
  return out;
}
