/**
 * What a definition's `base:` mapping writes inline, read as a body: the
 * mapping with a reference where each inline declaration stood, and the
 * declarations — created with each instance, in the defining module, over the
 * same `self` — as `resources:` entries.
 *
 * Browser-safe.
 */
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { contextRegionsOf, firstSegment, keyStep } from "./eval-paths.js";
import {
  ancestorChain,
  controllerBearingAncestor,
  effectiveAuthorSchema,
  holdsMappingResources,
  resolveParent,
  type DefResolver,
} from "./extends-resolution.js";
import { mappedEntry, normalizeInlineResources } from "./normalize-inline-resources.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { isResolvedReference } from "./resolved-reference.js";
import { templateForwardsOf } from "./template-forward.js";

/** What a definition is read through. */
export interface MappingBodyScope {
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
}

interface Drawn {
  readonly generation: number;
  readonly definition: ResourceDefinition;
}

const drawn = new WeakMap<DefinitionRegistry, WeakMap<ResourceDefinition, Drawn>>();

/** `definition` with what its `base:` writes inline drawn out of it; itself
 *  where it writes none. */
export function withDrawnMapping(definition: ResourceDefinition, { defs, aliases, aliasesByModule }: MappingBodyScope): ResourceDefinition {
  if ((definition as { base?: unknown }).base == null || holdsMappingResources(definition)) return definition;
  let known = drawn.get(defs);
  if (!known) drawn.set(defs, (known = new WeakMap()));
  const held = known.get(definition);
  if (held?.generation === defs.generation) return held.definition;
  const [normalized] = normalizeInlineResources([definition as unknown as ResourceManifest], defs, aliases, aliasesByModule);
  const out = holdsMappingResources(normalized as unknown as ResourceDefinition) ? (normalized as unknown as ResourceDefinition) : definition;
  known.set(definition, { generation: defs.generation, definition: out });
  return out;
}

/** The definitions whose `base:` maps the configuration a resource of
 *  `definition` is created with, its own first — up to the ancestor whose
 *  controller creates it — each as {@link withDrawnMapping} reads it, one
 *  whose mapping hands a consumer's value, or a reference, to a slot of its
 *  parent that binds or withholds roots read as a body too: its one entry is
 *  what the mapping builds, so the value, or what the reference names, is
 *  judged in that slot. */
export function mappingDefinitions(
  definition: ResourceDefinition,
  resolveDef: DefResolver,
  scope: MappingBodyScope,
): ResourceDefinition[] {
  const controlling = controllerBearingAncestor(definition, resolveDef);
  if (!controlling) return [];
  const out: ResourceDefinition[] = [];
  for (const def of [definition, ...ancestorChain(definition, resolveDef)]) {
    if (def === controlling) break;
    if ((def as { base?: unknown }).base == null) continue;
    out.push(mappingDefinitionOf(def, resolveDef, scope));
  }
  return out;
}

/** `definition`, whose `base:` is a mapping, as {@link mappingDefinitions}
 *  reads it. */
export function mappingDefinitionOf(definition: ResourceDefinition, resolveDef: DefResolver, scope: MappingBodyScope): ResourceDefinition {
  const mapper = withDrawnMapping(definition, scope);
  return holdsMappingResources(mapper) ? mapper : withMappedPlacement(mapper, resolveDef, scope);
}

const drawnBodies = new WeakMap<DefinitionRegistry, WeakMap<ResourceDefinition, Drawn>>();

/** `definition` with what its body writes inline drawn out of its entries, as
 *  its own check reads it. */
export function withDrawnBody(definition: ResourceDefinition, { defs, aliases, aliasesByModule }: MappingBodyScope): ResourceDefinition {
  let known = drawnBodies.get(defs);
  if (!known) drawnBodies.set(defs, (known = new WeakMap()));
  const held = known.get(definition);
  if (held?.generation === defs.generation) return held.definition;
  const [normalized] = normalizeInlineResources([definition as unknown as ResourceManifest], defs, aliases, aliasesByModule);
  const out = normalized as unknown as ResourceDefinition;
  known.set(definition, { generation: defs.generation, definition: out });
  return out;
}

const placed = new WeakMap<DefinitionRegistry, WeakMap<ResourceDefinition, Drawn>>();

/** `definition` with its mapping as its one entry where the mapping forwards a
 *  value, or writes a reference, into a field of its parent holding a context
 *  region; itself where it does neither there. */
function withMappedPlacement(definition: ResourceDefinition, resolveDef: DefResolver, { defs }: MappingBodyScope): ResourceDefinition {
  let known = placed.get(defs);
  if (!known) placed.set(defs, (known = new WeakMap()));
  const held = known.get(definition);
  if (held?.generation === defs.generation) return held.definition;
  const { base, extends: parent } = definition as unknown as { base: Record<string, unknown>; extends: string };
  const out = placesIntoRegion(definition, resolveDef, defs)
    ? ({ ...definition, resources: [mappedEntry(definition as unknown as ResourceManifest, { ...base, kind: parent })] } as unknown as ResourceDefinition)
    : definition;
  known.set(definition, { generation: defs.generation, definition: out });
  return out;
}

/** Whether `value` is a reference or holds one. */
function holdsReference(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  return refSentinelTarget(value) !== undefined || isResolvedReference(value) || Object.values(value).some(holdsReference);
}

function placesIntoRegion(definition: ResourceDefinition, resolveDef: DefResolver, defs: DefinitionRegistry): boolean {
  const { base, extends: parentKind } = definition as { base?: unknown; extends?: unknown };
  if (!base || typeof base !== "object" || Array.isArray(base) || typeof parentKind !== "string") return false;
  const fields = new Set([
    ...templateForwardsOf(base).map((forward) => keyStep(String(forward.at[0]))),
    ...Object.entries(base).flatMap(([field, value]) => (holdsReference(value) ? [keyStep(field)] : [])),
  ]);
  const parent = fields.size > 0 ? resolveParent(definition, resolveDef) : undefined;
  if (!parent) return false;
  const shapes = defs.shapeLookup;
  return contextRegionsOf(effectiveAuthorSchema(parent, resolveDef, shapes), shapes, "").some(({ scope }) => {
    const field = firstSegment(scope);
    return field === ".*" || fields.has(field);
  });
}
