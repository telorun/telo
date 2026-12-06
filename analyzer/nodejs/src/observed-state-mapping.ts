import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { OBSERVED_STATE_KEY } from "@telorun/sdk";
import { celExpressionsOf, expansionBody, expansionTagOf, INDEX_SEGMENT, isRefSentinel } from "@telorun/templating";
import { accessChains } from "./cel-access-chains.js";
import { declarationReferences, type ReferencePlace } from "./call-graph.js";
import type { AliasResolver } from "./alias-resolver.js";
import type { DefinitionLookup } from "./definition-registry.js";
import { observedStateOf, reportingCapabilities } from "./capability-roster.js";
import {
  effectiveStatusSchema,
  hasOwnControllerOrTemplate,
  inheritedCapability,
  resolveParent,
  type DefResolver,
} from "./extends-resolution.js";
import { localRefName } from "./ref-sentinel-target.js";
import { transfersControl } from "./ref-slot.js";
import { isResolvedReference } from "./resolved-reference.js";
import { walkOwnCelExpressions } from "./scope-members.js";
import { dispatchTargetOf, templateBodyEntries } from "./template-body.js";
import { templateTargetsOf } from "./template-targets.js";

/**
 * `observed:` — a templated kind's observed state, derived from what its body's
 * entries report. One reader of the key for both halves: which body entries it
 * reads, which entries the kind's dispatch reaches, and the refusals a kind
 * document is judged by when it registers — `status:` on a kind whose role
 * never reports observed state among them.
 *
 * Browser-safe.
 */

/** The `Telo.Definition` key holding the mapping. */
export const OBSERVED_MAPPING_FIELD = "observed";

/** True for a path at or beneath a definition's `observed:`. */
export function isObservedMappingPath(path: string): boolean {
  return path.split(/[.[]/, 1)[0] === OBSERVED_MAPPING_FIELD;
}

/** True when a definition runs a template body: no controller of its own, and a
 *  `resources:` block or a dispatch slot. */
export function hasTemplateBody(def: ResourceDefinition | undefined): boolean {
  const controllers = (def as { controllers?: unknown } | undefined)?.controllers;
  return !(Array.isArray(controllers) && controllers.length > 0) && hasOwnControllerOrTemplate(def);
}

/** A read of a body entry inside `observed:`. */
export interface ObservedEntryRead {
  /** The entry's name — a family's for a read through its index. */
  readonly name: string;
  /** Whether the read goes through the entry's observed-state segment. */
  readonly status: boolean;
  /** Where the expression is written, under `observed`. */
  readonly path: string;
}

/** Every `resources.<entry>` read the expressions of `observed` make. */
export function observedEntryReads(observed: unknown): ObservedEntryRead[] {
  const reads: ObservedEntryRead[] = [];
  walkOwnCelExpressions(observed, OBSERVED_MAPPING_FIELD, (source, path, engine) => {
    for (const expression of celExpressionsOf(engine, source)) {
      for (const written of accessChains(expression)) {
        const chain = written.filter((segment) => segment !== INDEX_SEGMENT);
        if (chain[0] !== "resources" || typeof chain[1] !== "string") continue;
        reads.push({ name: chain[1], status: chain[2] === OBSERVED_STATE_KEY, path });
      }
    }
  });
  return reads;
}

/** What a definition's `status:` and `observed:` say together that is refused. */
export interface ObservedStateMappingProblem {
  readonly code: "OBSERVED_STATE_UNREPORTED" | "OBSERVED_STATE_UNDECLARED";
  readonly path: string;
  readonly message: string;
}

/**
 * The refusal a definition's `observed:` and `status:` earn together, or none:
 * a templated kind declaring observed state (its own or inherited) with nothing
 * mapping it, which nothing would ever report; and a mapping with no `status:`
 * anywhere along `extends` to publish against. `effectiveStatus` is the
 * definition's `status:` folded along `extends`.
 */
export function observedStateMappingProblem(
  definition: ResourceDefinition,
  effectiveStatus: Record<string, any> | undefined,
  label: string,
): ObservedStateMappingProblem | undefined {
  const written = definition as unknown as Record<string, unknown>;
  const observed = written[OBSERVED_MAPPING_FIELD];
  if (observed !== undefined && observed !== null) {
    if (effectiveStatus) return undefined;
    return {
      code: "OBSERVED_STATE_UNDECLARED",
      path: OBSERVED_MAPPING_FIELD,
      message:
        `${label}: 'observed:' maps observed state, but neither this kind nor a kind it extends declares ` +
        `'status:', so there is nothing to publish it against. Declare 'status:' with the fields 'observed:' produces.`,
    };
  }
  if (!effectiveStatus || !hasTemplateBody(definition)) return undefined;
  const own = written.status !== undefined;
  return {
    code: "OBSERVED_STATE_UNREPORTED",
    path: own ? "status" : "extends",
    message:
      `${label}: declares observed state ('status:'${own ? "" : `, through 'extends: ${String(written.extends)}'`}) ` +
      `but runs a template body, which has no controller to report it, and declares no 'observed:'. ` +
      `Map what its 'resources:' entries report onto it, e.g. 'observed: !cel "resources.<entry>.status"'.`,
  };
}

/** What a kind document's observed state is judged against: its effective
 *  capability and `status:` along `extends`, and its parent's. */
export interface ObservedStateFacts {
  readonly capability: string | undefined;
  readonly status: Record<string, any> | undefined;
  readonly parent?: { readonly capability: string | undefined; readonly status: Record<string, any> | undefined };
}

/** {@link ObservedStateFacts} for `definition`, every hop resolved by `resolve`. */
export function observedStateFactsOf(definition: ResourceDefinition, resolve: DefResolver): ObservedStateFacts {
  const parent = resolveParent(definition, resolve);
  return {
    capability: inheritedCapability(definition, resolve),
    status: effectiveStatusSchema(definition, resolve),
    ...(parent
      ? { parent: { capability: inheritedCapability(parent, resolve), status: effectiveStatusSchema(parent, resolve) } }
      : {}),
  };
}

/** True when a kind of `capability` declaring `status` is one whose observed
 *  state nothing could ever report. */
function unreportable(capability: string | undefined, status: unknown): boolean {
  return status !== undefined && status !== null && observedStateOf(capability) === "none";
}

/**
 * The refusal a kind document's observed state earns, or none. A role whose
 * `observedState` is `none` is never dispatched by the kernel, so a `status:` on
 * such a kind — its own, or inherited where no ancestor already holds the pair —
 * is refused, and is then the only refusal; otherwise a templated kind's
 * `observed:` is held to its `status:` ({@link observedStateMappingProblem}).
 */
export function observedStateProblem(
  definition: ResourceDefinition,
  facts: ObservedStateFacts,
  label: string,
): ObservedStateMappingProblem | undefined {
  if (unreportable(facts.capability, facts.status)) {
    const own = (definition as unknown as Record<string, unknown>).status !== undefined;
    if (!own && facts.parent && unreportable(facts.parent.capability, facts.parent.status)) return undefined;
    return {
      code: "OBSERVED_STATE_UNREPORTED",
      path: own ? "status" : "extends",
      message:
        `${label}: declares observed state ('status:'), but a ${facts.capability} is never dispatched by the ` +
        `kernel, so it never starts and nothing could report it. Drop the block; a kind that reports observed ` +
        `state is one of ${reportingCapabilities().join(", ")}.`,
    };
  }
  return observedStateMappingProblem(definition, facts.status, label);
}

/** Every sibling name a reference or inline declaration anywhere in `value`
 *  names: what a construct may start once expanded. */
function namesWithin(value: unknown, out: Set<string>): void {
  if (isRefSentinel(value)) {
    out.add(baseName(localRefName(value)));
    return;
  }
  if (isResolvedReference(value)) {
    if (value.alias === undefined) out.add(value.name);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) namesWithin(item, out);
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const member of Object.values(value)) namesWithin(member, out);
  }
}

/** A name written with family indexes (`crons[each.key]`), as the family. */
function baseName(name: string): string {
  const at = name.indexOf("[");
  return at < 0 ? name : name.slice(0, at);
}

/** The local sibling a reference place names, or undefined for one crossing an
 *  import or reaching no control. */
function controlTarget(place: ReferencePlace): string | undefined {
  if (place.alias !== undefined) return undefined;
  if (place.use.length > 0 && !place.use.some(transfersControl)) return undefined;
  const written = place.toName.startsWith("Self.") ? place.toName.slice("Self.".length) : place.toName;
  return baseName(written);
}

/**
 * The names of the body entries a definition's dispatch reaches: what its
 * dispatch slots and `targets:` name, then everything a reached entry hands
 * control to — a reference slot that transfers control, a step's `invoke:`, a
 * scope member's own. A construct (an `!if` / `!switch` / `!for-each` the body
 * writes) reaches every sibling it names in any option, since only an
 * expansion decides which.
 */
export function observedEntriesReached(
  definition: ResourceManifest,
  registry: DefinitionLookup,
  options: { aliases?: AliasResolver; aliasesByModule?: Map<string, AliasResolver> },
): ReadonlySet<string> {
  const written = definition as unknown as Record<string, unknown>;
  const module = (definition.metadata as { module?: string } | undefined)?.module;
  const entries = new Map<string, ResourceManifest>();
  for (const entry of templateBodyEntries(definition)) {
    const name = entry.manifest.metadata?.name;
    if (typeof name === "string") entries.set(name, entry.manifest);
  }
  const constructs = new Map<string, unknown>();
  for (const entry of Array.isArray(written.resources) ? written.resources : []) {
    if (!expansionTagOf(entry)) continue;
    const name = (expansionBody(entry as never).metadata as { name?: unknown } | undefined)?.name;
    if (typeof name === "string") constructs.set(name, entry);
  }

  const reached = new Set<string>();
  const queue: string[] = [];
  const reach = (name: string) => {
    if (reached.has(name)) return;
    reached.add(name);
    queue.push(name);
  };
  for (const slot of ["invoke", "provide", "run", "mount"]) {
    const target = dispatchTargetOf(written, slot);
    if (target) reach(target.name);
  }
  const plainTargets = new Set(templateTargetsOf(written).map((target) => target.index));
  for (const target of templateTargetsOf(written)) reach(target.name);
  if (Array.isArray(written.targets)) {
    written.targets.forEach((item, index) => {
      if (plainTargets.has(index)) return;
      const names = new Set<string>();
      namesWithin(item, names);
      for (const name of names) reach(name);
    });
  }

  while (queue.length > 0) {
    const name = queue.pop()!;
    const construct = constructs.get(name);
    if (construct !== undefined) {
      const names = new Set<string>();
      namesWithin(construct, names);
      for (const found of names) reach(found);
      continue;
    }
    const entry = entries.get(name);
    if (!entry) continue;
    const view = { ...entry, metadata: { ...(entry.metadata ?? {}), module } } as ResourceManifest;
    const references = declarationReferences(view, registry, options);
    const places: ReferencePlace[] = [
      ...references.visit.flatMap((site) => (site.place ? [site.place] : [])),
      ...references.stepPlaces,
    ];
    const members = [...references.members];
    while (members.length > 0) {
      const scope = members.pop()!;
      for (const member of scope.members) {
        places.push(...member.places, ...member.stepPlaces);
        members.push(...member.members);
      }
    }
    for (const place of places) {
      const target = controlTarget(place);
      if (target !== undefined) reach(target);
    }
  }
  return reached;
}
