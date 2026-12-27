import { localRefName, refSentinelTarget } from "./ref-sentinel-target.js";
import { concretePathBelow, type ResourceDefinition, type ResourceManifest } from "@telorun/sdk";
import { scopeOfEvalPath } from "./eval-paths.js";
import { isRefSentinel } from "@telorun/templating";
import type { AliasResolver } from "./alias-resolver.js";
import type { DefinitionRegistry, DefinitionLookup } from "./definition-registry.js";
import type { ModuleScopes } from "./alias-resolver.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { isResolvedReference, referenceBindingOf } from "./resolved-reference.js";

/**
 * A `Telo.Definition`'s `resources:` entries — the bodies a kind writes for
 * ANOTHER kind — read as what they are: declarations of that other kind.
 *
 * The consequence is the whole point. CEL inside such a body used to be typed in
 * the ENCLOSING definition's scope, against one fixed permissive context
 * (`self`, plus open `request` / `result` / `steps` / `error`). So `inputs` and
 * `item` were undefined wherever the nested kind declares them, while `error`
 * was offered everywhere regardless of whether a `catch:` was in scope — a body
 * of more than one dispatch was unwritable, which is why no standard-library
 * template has one.
 *
 * Resolving through the nested kind's OWN annotations — its `x-telo-context`
 * regions, its step body, its error branches — makes a nested declaration answer
 * exactly as the same declaration written at the top level does, with `self`
 * merged in from the enclosing definition's `schema:`.
 *
 * Browser-safe.
 */
export interface TemplateBody {
  /** Concrete path prefix of this entry (`resources[0]`), as CEL sites are
   *  addressed. */
  prefix: string;
  /** JSONPath prefix for context scopes (`$.resources[0]`). */
  scopePrefix: string;
  manifest: ResourceManifest;
  definition: ResourceDefinition | undefined;
}

/** A `resources:` entry of a template body, before its kind is resolved. */
export interface TemplateBodyEntry {
  index: number;
  /** Concrete path prefix of this entry (`resources[0]`). */
  prefix: string;
  manifest: ResourceManifest;
  /** The kind as written, in the declaring module's alias scope. */
  kind: string;
}

/** The `resources:` entries a manifest declares as a template body — empty for
 *  anything that is not a `Telo.Definition` with a `resources:` array. */
export function templateBodyEntries(m: ResourceManifest): TemplateBodyEntry[] {
  if (m.kind !== "Telo.Definition") return [];
  const bodies = (m as Record<string, unknown>).resources;
  if (!Array.isArray(bodies)) return [];
  const out: TemplateBodyEntry[] = [];
  for (let i = 0; i < bodies.length; i++) {
    const entry = bodyEntryAt(bodies, i);
    if (entry) out.push(entry);
  }
  return out;
}

function bodyEntryAt(bodies: readonly unknown[], index: number): TemplateBodyEntry | undefined {
  const body = bodies[index];
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const kind = (body as { kind?: unknown }).kind;
  return typeof kind === "string" ? { index, prefix: `resources[${index}]`, manifest: body as ResourceManifest, kind } : undefined;
}

/** The body entry of `m` holding `path`, or undefined for a path outside every one. */
export function templateBodyEntryHolding(m: ResourceManifest, path: string): TemplateBodyEntry | undefined {
  const bodies = m.kind === "Telo.Definition" ? (m as Record<string, unknown>).resources : undefined;
  const index = /^resources\[(\d+)\](?:$|[.[])/.exec(path)?.[1];
  return Array.isArray(bodies) && index !== undefined ? bodyEntryAt(bodies, Number(index)) : undefined;
}

/** The template bodies a manifest declares — empty for anything that is not a
 *  `Telo.Definition` with a `resources:` array. */
export function templateBodies(
  m: ResourceManifest,
  registry: DefinitionLookup,
  aliases: AliasResolver | undefined,
  scopes: ModuleScopes | undefined,
): TemplateBody[] {
  const entries = templateBodyEntries(m);
  if (entries.length === 0) return [];

  // A nested kind is written through the alias scope of the module that DECLARED
  // the definition, never the consumer's — the same rule every other kind
  // resolution in a forwarded manifest follows.
  const scope = moduleAliasScope(m.metadata, aliases, scopes?.aliasesByModule);

  return entries.map(({ index, prefix, manifest, kind }) => {
    const canonical = scope?.resolveKind(kind);
    const definition = registry.resolve(kind) ?? (canonical ? registry.resolve(canonical) : undefined);
    return { prefix, scopePrefix: `$.resources[${index}]`, manifest, definition };
  });
}

/** The sibling entry a value at a reference slot of a body entry names: a
 *  `!ref <entry>` (or `Self.<entry>`), or the resolved reference an inline
 *  declaration's extraction left there — never a bound reference, which names
 *  a declaration of the module. */
function siblingNamed(value: unknown): string | undefined {
  const target = refSentinelTarget(value);
  if (target) {
    return (target.alias === undefined || target.alias === "Self") && target.indexes.length === 0
      ? target.name
      : undefined;
  }
  return isResolvedReference(value) && value.alias === undefined && value.indexes.length === 0 && !referenceBindingOf(value)
    ? value.name
    : undefined;
}

/**
 * Every reference slot of `m`'s body entries, by the name of the sibling entry
 * it names — the body's referrers of each of its own entries, as the template's
 * child context resolves them, sibling first. Each comes with the body holding
 * it and the slot's path within that entry; an entry naming itself is no
 * referrer of its own.
 */
export function bodyReferrersOf(
  m: ResourceManifest,
  registry: DefinitionRegistry,
  aliases: AliasResolver | undefined,
  scopes: ModuleScopes | undefined,
): ReadonlyMap<string, readonly { readonly body: TemplateBody; readonly path: string }[]> {
  const module = (m.metadata as { module?: string } | undefined)?.module;
  const out = new Map<string, { body: TemplateBody; path: string }[]>();
  for (const body of templateBodies(m, registry, aliases, scopes)) {
    // Read in the defining module, where the body's kinds are written.
    const view = {
      ...body.manifest,
      metadata: { ...(body.manifest.metadata ?? {}), module },
    } as ResourceManifest;
    for (const site of registry.referenceSites(view, aliases, scopes?.aliasesByModule, body.manifest)) {
      const name = site.refs.length > 0 ? siblingNamed(site.data) : undefined;
      if (name === undefined || name === body.manifest.metadata?.name) continue;
      const held = out.get(name);
      if (held) held.push({ body, path: site.path });
      else out.set(name, [{ body, path: site.path }]);
    }
  }
  return out;
}

/** What a definition's dispatch slot names: the `resources:` entry a `!ref` at
 *  `slot` (`invoke` / `provide` / `run` / `mount`) resolves to, with its kind.
 *  The entry is matched by its LITERAL `metadata.name`; a slot holding anything
 *  but a `!ref`, or naming no entry, resolves to nothing — `validate-template-body`
 *  is what reports either. `Self.<entry>` is the explicit self-qualifier. */
export function dispatchTargetOf(
  definition: Record<string, any>,
  slot: string,
): { entry: Record<string, any> | undefined; kind: string; name: string } | undefined {
  const value = definition[slot];
  if (!isRefSentinel(value)) return undefined;
  const name = localRefName(value);
  const bodies = definition.resources;
  if (!Array.isArray(bodies)) return undefined;
  for (const body of bodies) {
    if (!body || typeof body !== "object") continue;
    const entry = body as Record<string, any>;
    if (entry.metadata?.name !== name || typeof entry.kind !== "string") continue;
    return { entry, kind: entry.kind, name };
  }
  return undefined;
}

/** The part of `path` below the body at `prefix`, which holds it. */
export function pathBelowBody(path: string, prefix: string): string {
  if (path === prefix) return "";
  const below = concretePathBelow(path, prefix);
  if (below === undefined) throw new Error(`'${path}' is not inside the template body entry at '${prefix}'`);
  return below;
}

/** A body's scope (`$.resources[0].x`) as the entry kind's own (`$.x`), or
 *  undefined for one outside the body. */
export function scopeBelowBody(scope: string, scopePrefix: string): string | undefined {
  if (scope === scopePrefix) return "$";
  const below = concretePathBelow(scope, scopePrefix);
  return below === undefined ? undefined : scopeOfEvalPath(below);
}

const bodiesByPrefix = new WeakMap<readonly { prefix: string }[], ReadonlyMap<string, { prefix: string }>>();

/** The body a CEL path belongs to, or undefined for a path in the definition's
 *  own fields. Generic over what the caller keyed to each body — the resolver
 *  carries a step context and an error map, the visitor carries the schema. */
export function bodyForPath<T extends { prefix: string }>(
  bodies: readonly T[],
  path: string,
): T | undefined {
  // An entry's prefix ends at its index (`resources[0]`): no scan of them all.
  const end = path.indexOf("]");
  let byPrefix = bodiesByPrefix.get(bodies);
  if (!byPrefix) bodiesByPrefix.set(bodies, (byPrefix = new Map(bodies.map((body) => [body.prefix, body]))));
  return byPrefix.get(path.slice(0, end + 1)) as T | undefined;
}

/** `self` is in scope throughout a template body — it is how the body reaches
 *  the configuration its enclosing kind was given — so it is merged into every
 *  context the nested kind declares, which knows nothing about it. Merged UNDER
 *  the nested kind's own properties: a name the nested kind declares wins, since
 *  that is what its controller will bind. */
export function withTemplateSelf(contextSchema: Record<string, any>): Record<string, any> {
  return {
    ...contextSchema,
    properties: {
      self: { "x-telo-context-from-root": "schema" },
      ...(contextSchema.properties ?? {}),
    },
  };
}
