import type { CompiledValue, ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { isCompiledValue } from "@telorun/sdk";
import {
  createConsumerExpander,
  emittedIdentity,
  emittedInlineName,
  isResolvedReference,
  isShapeReadInPlace,
  manifestModuleOf,
  parseKeys,
  pathText,
  readSettled,
  readsOnlyInputs,
  resolvedReference,
  writtenInlineName,
  type ConsumerExpansionEnvironment,
  type ExpansionSite,
  type LoopInstance,
  type ReachSite,
  type TemplateBodyExpansion,
} from "@telorun/analyzer";
import { isExpansionSentinel, isTaggedSentinel } from "@telorun/templating";
import { celSelfView } from "../../evaluation-context.js";
import { declarationScopeOf } from "../../declaration-scope.js";
import { declarationOfInstance, outermostDeclarationOf } from "../../instance-declaration.js";
import type { ModuleContext } from "../../module-context.js";
import { refuseExpansionConstructs } from "../../expansion-refusals.js";
import { crossedDeclaration, crossesBorrowed, forwardedValue, type WrittenScope } from "../../reference-crossing.js";
import { writtenPlaceOf, type WrittenPlace } from "../../written-places.js";
import { refuseWrittenStamps } from "../../metadata-stamp-refusals.js";
import { handleOfInstance } from "../../resource-handle.js";

/**
 * A TEMPLATE BODY EXPANDED FOR ONE INSTANCE, at its `init()`.
 *
 * The expansion is the analyzer's (`createConsumerExpander`), the one `telo
 * check` runs for each consumer: this file supplies its seams and raises
 * what it refuses. A refusal is a consumer's value refused at creation, so it is
 * raised as `telo check` words it — one `ERR_MANIFEST_VALIDATION_FAILED`
 * carrying every refusal under its static code — and nothing here decides a
 * choice, reads a collection or fills a default.
 */

export interface InstanceExpansionInputs {
  /** The instance's resource, as it was declared. */
  readonly resource: ResourceManifest;
  /** The template definition the instance runs. */
  readonly definition: ResourceDefinition;
  /** The constructs of the body the position reader accepted. */
  readonly sites: ReadonlyMap<unknown, ExpansionSite>;
  readonly analysis: {
    readonly definitions: ConsumerExpansionEnvironment["registry"];
    readonly aliases: ConsumerExpansionEnvironment["aliases"];
    readonly aliasesByModule: ConsumerExpansionEnvironment["aliasesByModule"];
    readonly readDeclaration: ConsumerExpansionEnvironment["readDeclaration"];
  };
  /** The context that declares the kind: where the library's inputs are read. */
  readonly definingContext: ModuleContext;
  /** The context the instance is declared in. */
  readonly consumerContext: ModuleContext;
  /** Where a reference the instance's own manifest holds is resolved: the
   *  context that owns the instance. */
  readonly instanceScope: WrittenScope;
  readonly referenceSitesOf: (resource: ResourceManifest) => ReachSite[];
  /** The owner a body entry is stamped with. */
  readonly stampDeclaringModule: (entry: any) => any;
}

const bindingsOf = new WeakMap<object, () => Record<string, unknown>>();
const instancesOf = new WeakMap<object, LoopInstance>();

/** The loop bindings a compiled expression was closed over, as a CEL scope. */
export function closedBindingsOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? bindingsOf.get(value)?.() : undefined;
}

/** What a resource, a reference or an expression stands as in a binding written into an
 *  expression: a value no CEL literal spells, so a read reaching it is refused. */
class NotData {
  constructor(readonly held: unknown) {}
}

function asData(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (isResolvedReference(value) || isCompiledValue(value) || isTaggedSentinel(value) || declarationOfInstance(value) !== undefined) {
    return new NotData(value);
  }
  if (Array.isArray(value)) return value.map(asData);
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, asData(item)]));
}

/**
 * The loop bindings a compiled expression was closed over, as a delegated
 * expression has them written in: each binding's `key`, `index` and `value` as
 * data — a resource, a reference or an expression held anywhere in the value
 * left as no literal spells, never its published reading.
 */
export function writtenLoopBindingsOf(value: unknown): Record<string, Record<string, unknown>> | undefined {
  const instance = value && typeof value === "object" ? instancesOf.get(value) : undefined;
  if (!instance) return undefined;
  const out: Record<string, Record<string, unknown>> = {};
  for (const frame of instance) {
    out[frame.binding.name] = {
      ...(frame.element.key !== undefined ? { key: frame.element.key } : {}),
      index: BigInt(frame.element.index),
      value: asData(frame.element.view ?? frame.element.value),
    };
  }
  return out;
}

/**
 * `value` with the loop bindings of `instance` bound into every evaluation, the
 * way `withSelfBound` binds `self`: the child that evaluates it later has no
 * `hook` of its own.
 */
function closeOverBindings(value: CompiledValue, instance: LoopInstance): CompiledValue {
  let scope: Record<string, unknown> | undefined;
  const get = () => (scope ??= liveBindings(instance));
  const closed: CompiledValue = {
    ...value,
    call: (activation: Record<string, unknown>) => {
      const bound = get();
      const previous = new Map<string, PropertyDescriptor | undefined>();
      for (const [name, view] of Object.entries(bound)) {
        previous.set(name, Object.getOwnPropertyDescriptor(activation, name));
        Object.defineProperty(activation, name, {
          value: view,
          configurable: true,
          enumerable: true,
          writable: true,
        });
      }
      try {
        return value.call(activation);
      } finally {
        for (const [name, descriptor] of previous) {
          if (descriptor) Object.defineProperty(activation, name, descriptor);
          else delete activation[name];
        }
      }
    },
  };
  bindingsOf.set(closed, get);
  instancesOf.set(closed, instance);
  return closed;
}

/** The bindings of `instance` as an expression evaluated later reads them. */
function liveBindings(instance: LoopInstance): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const frame of instance) {
    out[frame.binding.name] = {
      ...(frame.element.key !== undefined ? { key: frame.element.key } : {}),
      index: BigInt(frame.element.index),
      value: celSelfView({ value: frame.element.view ?? frame.element.value }).value,
    };
  }
  return out;
}

/** A body expanded for one instance. */
export interface InstanceExpansion extends TemplateBodyExpansion {
  /** Where each value a loop's binding forwarded into it was written. */
  readonly forwarded: ReadonlyMap<unknown, WrittenPlace>;
}

export function expandTemplateInstance(inputs: InstanceExpansionInputs): InstanceExpansion {
  const { resource, definition, definingContext, consumerContext } = inputs;
  const { readDeclaration } = inputs.analysis;
  const writtenAt = (place: WrittenPlace) => writtenPlaceOf(place.holder, place.keys, inputs.instanceScope, readDeclaration);
  const forwarded = new Map<unknown, WrittenPlace>();
  const expander = createConsumerExpander({
    registry: inputs.analysis.definitions,
    aliases: inputs.analysis.aliases,
    aliasesByModule: inputs.analysis.aliasesByModule,
    readDeclaration,
    declarationAt: (value, at) => {
      const reference = isResolvedReference(value);
      if (!reference && declarationOfInstance(value) === undefined) return undefined;
      const { holder } = writtenAt(at);
      const declaration = reference
        ? crossedDeclaration(value, holder, inputs.instanceScope)
        : (outermostDeclarationOf(value) ?? declarationOfInstance(value));
      if (!declaration) return { declaration, module: undefined };
      return {
        declaration,
        module: manifestModuleOf(declaration),
        writer: { module: manifestModuleOf(holder) },
        ...(crossesBorrowed(value, holder, inputs.instanceScope) ? { borrowed: true as const } : {}),
      };
    },
    emitted: (value, instance, forward) => {
      if (forward) {
        const handed = forwardedValue(forward.holder, forward.keys, inputs.instanceScope, readDeclaration, forward.holder);
        if (handed !== null && typeof handed === "object") forwarded.set(handed, forward);
        return handed;
      }
      return isCompiledValue(value) ? closeOverBindings(value, instance) : value;
    },
    decidedValue: (holder, source, node, keys) => {
      // Computed from its writer's inputs, read where it was written.
      if (!isCompiledValue(node) || !readsOnlyInputs(source)) return undefined;
      const writer = writtenAt({ holder, keys: keys ?? [] }).holder;
      return { value: (declarationScopeOf(writer) ?? consumerContext).expandWith(node, {}) };
    },
    decidedRead: (runner, read) => readSettled(definingContext as unknown as Record<string, unknown>, read),
    judgesTargets: () => true,
  });
  const result = expander.expand(resource, definition, inputs.sites);
  refuseExpansionConstructs(expander.records.diagnostics);
  return { ...withExtractedInlines(result.expansion, inputs, forwarded), forwarded };
}

/** An inline declaration is not a reference, nor a live resource. */
function isInline(value: unknown): value is Record<string, unknown> & { kind: string } {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !handleOfInstance(value) &&
    typeof (value as { kind?: unknown }).kind === "string" &&
    !isResolvedReference(value) &&
    !isTaggedSentinel(value) &&
    !isCompiledValue(value)
  );
}

/** A copy of `value` the extraction may rewrite in place, sharing compiled
 *  expressions and live instances; a copied forward stays recorded in
 *  `forwarded`. */
function cloneForRewrite(value: unknown, forwarded: Map<unknown, WrittenPlace>): unknown {
  if (value === null || typeof value !== "object" || isCompiledValue(value)) return value;
  // A live instance a controller built as a plain object is shared, not copied.
  if (handleOfInstance(value)) return value;
  const proto = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) return value;
  const copy = Array.isArray(value)
    ? value.map((item) => cloneForRewrite(item, forwarded))
    : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cloneForRewrite(v, forwarded)]));
  const from = forwarded.get(value);
  if (from) forwarded.set(copy, from);
  return copy;
}

/** Whether the place `keys` of `definition` is written inside a construct: a
 *  choice's branch, or a repeat's `emit:`. */
function isInsideConstruct(definition: ResourceDefinition, keys: readonly (string | number)[]): boolean {
  let at: unknown = definition;
  for (const key of keys) {
    if (isExpansionSentinel(at)) return true;
    if (at === null || typeof at !== "object") return false;
    at = (at as Record<string | number, unknown>)[key];
  }
  return false;
}

/**
 * An inline declaration a construct wrote at a reference slot becomes a
 * `resources:` entry of its own, and the slot its reference — at any depth, an
 * inline declaration an extracted one holds included. One an EMITTED item holds
 * is named by the place it is written and the element it was emitted for
 * (`emittedIdentity`, the name the analysis keys it on); one a choice's branch
 * holds by the name its author gave it, else by the place it is written. One
 * written outside every construct was extracted when the definition loaded.
 */
function withExtractedInlines(
  expansion: TemplateBodyExpansion,
  inputs: InstanceExpansionInputs,
  forwarded: Map<unknown, WrittenPlace>,
): TemplateBodyExpansion {
  const resources = (expansion.definition as { resources?: unknown }).resources;
  if (!Array.isArray(resources)) return expansion;
  const constructed = new Set<number>();
  for (const item of expansion.emitted) {
    if (item.at[0] === "resources" && typeof item.at[1] === "number") constructed.add(item.at[1]);
  }
  for (const { from, to } of expansion.mappings) {
    const [field, entry] = from;
    if (field !== "resources" || typeof entry !== "number" || constructed.has(entry)) continue;
    if (isInsideConstruct(inputs.definition, to)) constructed.add(entry);
  }
  if (constructed.size === 0) return expansion;

  const entries = [...resources];
  // Each entry to read, with the place in the expanded body it is written at.
  const queue: { at: number; written: (string | number)[] }[] = [...constructed].map((at) => ({ at, written: ["resources", at] }));
  for (let q = 0; q < queue.length; q++) {
    const { at, written } = queue[q]!;
    const entry = inputs.stampDeclaringModule(cloneForRewrite(entries[at], forwarded)) as ResourceManifest;
    let rewritten = false;
    for (const site of inputs.referenceSitesOf(entry)) {
      if (site.refs.length === 0 || !site.holder || site.key === undefined) continue;
      if (!isInline(site.data)) continue;
      const { definitions, aliases, aliasesByModule } = inputs.analysis;
      const uses = site.refs.flatMap((ref) => ref.slot.uses);
      if (isShapeReadInPlace(uses, site.data, entry.metadata, definitions, aliases, aliasesByModule)) continue;
      const inline = site.data;
      const place = [...written, ...site.keys];
      const emitted = emittedInlineName(expansion, place);
      const writtenAt = emitted === undefined ? parseKeys(expansion.relocate(pathText(place))) : undefined;
      if (writtenAt && !isInsideConstruct(inputs.definition, writtenAt)) continue;
      const given = writtenAt ? writtenInlineName(inline) : undefined;
      const name = emitted ?? given ?? emittedIdentity(writtenAt!, []);
      refuseWrittenStamps(inline, `the inline ${inline.kind} at '${pathText(place)}'`);
      (site.holder as Record<string | number, unknown>)[site.key] = resolvedReference(inline.kind, name);
      entries.push(
        inputs.stampDeclaringModule({
          ...inline,
          metadata: {
            ...((inline.metadata as object | undefined) ?? {}),
            name,
            xTeloOrigin: {
              parentKind: entry.kind,
              parentName: (entry.metadata as { name?: string } | undefined)?.name,
              pathFromParent: pathText(site.keys),
              keysFromParent: site.keys,
              ...(given !== undefined ? { named: true } : {}),
            },
          },
        }),
      );
      queue.push({ at: entries.length - 1, written: place });
      rewritten = true;
    }
    if (rewritten) entries[at] = entry;
  }
  if (entries.length === resources.length) return expansion;
  return {
    ...expansion,
    definition: { ...(expansion.definition as unknown as Record<string, unknown>), resources: entries } as unknown as ResourceManifest,
  };
}
