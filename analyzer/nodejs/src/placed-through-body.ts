/**
 * WHERE A KIND PLACES WHAT ITS SLOT IS GIVEN: every place of the bodies and
 * `base:` mappings a kind is made of, nested ones included, that a bare
 * `self.<path>` hands the value at one of its own fields to. What a template
 * body writes in the slot of a templated kind stands there once the resource is
 * created, so the calls on the way decide what it is called with — read in the
 * body's own check as a consumer's forward views read it.
 *
 * A body is read as the declaration standing in the slot decides it where the
 * reading at hand does ({@link BodyAs}); a place a construct left undecided
 * decides is none.
 *
 * Browser-safe: no Node built-ins.
 */
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { isExpansionSentinel } from "@telorun/templating";
import { moduleScopedDefResolver, type ModuleScopes } from "./alias-resolver.js";
import { hasOwnControllerOrTemplate, holdsMappingResources, resolveParent } from "./extends-resolution.js";
import { mappingDefinitionOf, withDrawnBody, type MappingBodyScope } from "./mapping-body.js";
import { templateBodies } from "./template-body.js";
import { formatPath, templateForwardsOf } from "./template-forward.js";

type Keys = readonly (string | number)[];

/** One place in an entry of a body. */
export interface BodyPlace {
  /** The definition writing the body or mapping, its inline declarations drawn out. */
  readonly body: ResourceDefinition;
  /** The entry's path prefix in it (`resources[0]`). */
  readonly prefix: string;
  /** The place in the entry. */
  readonly path: string;
}

/** The body `runner` runs for `entry`, a declaration another body writes, each
 *  choice of it decided; undefined where it holds none, or one nothing here
 *  decides. */
export type BodyAs = (entry: ResourceManifest, runner: ResourceDefinition) => ResourceDefinition | undefined;

/** Every place `definition`, the kind of `entry`, or a kind it places its value
 *  in, hands the value at `keys` of it to. */
export function placesThroughBody(
  definition: ResourceDefinition,
  entry: ResourceManifest,
  keys: Keys,
  scope: MappingBodyScope,
  scopes: ModuleScopes,
  bodyAs?: BodyAs,
): BodyPlace[] {
  const { defs, aliases } = scope;
  const resolveDef = moduleScopedDefResolver<ResourceDefinition>(defs, aliases, scopes);
  const out: BodyPlace[] = [];
  const visit = (kind: ResourceDefinition, held: ResourceManifest, at: Keys, chain: ReadonlySet<ResourceDefinition>): void => {
    if (kind.kind !== "Telo.Definition") return;
    const own = hasOwnControllerOrTemplate(kind);
    const maps = !own && (kind as { base?: unknown }).base != null;
    const body = own ? withDrawnBody(bodyAs?.(held, kind) ?? kind, scope) : maps ? mappingDefinitionOf(kind, resolveDef, scope) : undefined;
    if (!own && !(body && holdsMappingResources(body))) {
      const parent = resolveParent(kind, resolveDef);
      if (!parent || chain.has(parent)) return;
      const { base } = kind as { base?: unknown };
      const handed = maps ? handedOn(base, at) : [at];
      const next = maps ? readGivenBy(held, { ...held, ...(base as object) } as ResourceManifest) : held;
      for (const each of handed) visit(parent, next, each, new Set([...chain, parent]));
      return;
    }
    for (const { manifest, prefix, definition: entryKind } of templateBodies(body as unknown as ResourceManifest, defs, aliases, scopes)) {
      for (const place of handedOn(manifest, at)) {
        out.push({ body: body!, prefix, path: formatPath(place) });
        if (entryKind && !chain.has(entryKind)) visit(entryKind, givenBy(held, manifest), place, new Set([...chain, entryKind]));
      }
    }
  };
  visit(definition, entry, keys, new Set([definition]));
  return out;
}

const given = new WeakMap<ResourceManifest, WeakMap<ResourceManifest, ResourceManifest>>();

/** `written`, an entry of the body `holder` runs, with what the holder's own
 *  values give the fields it hands on, in the holder's module. */
function givenBy(holder: ResourceManifest, written: ResourceManifest): ResourceManifest {
  let byEntry = given.get(holder);
  if (!byEntry) given.set(holder, (byEntry = new WeakMap()));
  let known = byEntry.get(written);
  if (!known) byEntry.set(written, (known = readGivenBy(holder, written)));
  return known;
}

function readGivenBy(holder: ResourceManifest, written: ResourceManifest): ResourceManifest {
  const out = { ...written, metadata: { ...written.metadata, module: holder.metadata?.module } } as unknown as Record<string, unknown>;
  for (const { at, self, consumer, route } of templateForwardsOf(written)) {
    if (consumer !== undefined || route.length > 0 || at.length !== 1) continue;
    let value: unknown = holder;
    for (const key of self) value = value !== null && typeof value === "object" ? (value as Record<string | number, unknown>)[key] : undefined;
    if (value !== undefined) out[at[0] as string] = value;
  }
  return out as unknown as ResourceManifest;
}

/** The places of `written` a bare `self.<path>` hands the value at `keys` to. */
function handedOn(written: unknown, keys: Keys): Keys[] {
  return templateForwardsOf(written).flatMap(({ at, self, consumer, route }) =>
    consumer === undefined &&
    route.length === 0 &&
    self.length <= keys.length &&
    self.every((key, i) => String(key) === String(keys[i])) &&
    !withinConstruct(written, at)
      ? [[...at, ...keys.slice(self.length)]]
      : [],
  );
}

/** Whether the place at `at` of `value` stands inside a construct left as written. */
function withinConstruct(value: unknown, at: Keys): boolean {
  let node = value;
  for (const key of at) {
    if (isExpansionSentinel(node)) return true;
    node = node !== null && typeof node === "object" ? (node as Record<string | number, unknown>)[key] : undefined;
  }
  return false;
}
